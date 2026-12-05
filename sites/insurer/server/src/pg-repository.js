import pg from "pg";
import { ClaimDesk, InsurerLedger } from "../../js/claim-desk.js";
import { PlanData } from "../../js/plan-data.js";

/**
 * Meridian Health Mutual's own Postgres database. Only this site's API uses it.
 *
 * Reference tables: plans, services, coverage_rules, network_providers.
 * Member tables: members (usage this plan year), member_visit_counts.
 * Claims: claims + claim_lines (decided automatically), pre_approvals, inbox_log.
 * Every claim and decision runs in a transaction that locks the member's row first, so
 * two claims for one member never both use the same deductible.
 */
export class PgRepository {
  static MIGRATION_LOCK = 4227010;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS plans (
      key                    text    PRIMARY KEY,
      name                   text    NOT NULL,
      monthly_premium_cents  integer NOT NULL CHECK (monthly_premium_cents >= 0),
      deductible_cents       integer NOT NULL CHECK (deductible_cents >= 0),
      out_of_pocket_max_cents integer NOT NULL CHECK (out_of_pocket_max_cents >= 0),
      summary                text    NOT NULL
    );
    CREATE TABLE IF NOT EXISTS services (
      code        text    PRIMARY KEY,
      name        text    NOT NULL,
      price_cents integer CHECK (price_cents >= 0),
      per_unit    text    NOT NULL
    );
    CREATE TABLE IF NOT EXISTS coverage_rules (
      plan          text    NOT NULL REFERENCES plans(key),
      service_code  text    NOT NULL REFERENCES services(code),
      kind          text    NOT NULL CHECK (kind IN ('copay','coinsurance','excluded')),
      covered_pct   integer CHECK (covered_pct BETWEEN 0 AND 100),
      copay_cents   integer CHECK (copay_cents >= 0),
      annual_limit  integer CHECK (annual_limit > 0),
      pre_approval  text    CHECK (pre_approval IN ('always','unless-emergency')),
      note          text,
      PRIMARY KEY (plan, service_code)
    );
    CREATE TABLE IF NOT EXISTS network_providers (
      key   text PRIMARY KEY,
      name  text NOT NULL,
      type  text NOT NULL,
      bills text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      patient_id            text    PRIMARY KEY,
      member_number         text    NOT NULL UNIQUE,
      plan                  text    NOT NULL REFERENCES plans(key),
      guardian_patient_id   text    REFERENCES members(patient_id),
      plan_year             integer NOT NULL,
      deductible_used_cents integer NOT NULL DEFAULT 0 CHECK (deductible_used_cents >= 0),
      oop_used_cents        integer NOT NULL DEFAULT 0 CHECK (oop_used_cents >= 0)
    );
    CREATE TABLE IF NOT EXISTS member_visit_counts (
      patient_id   text    NOT NULL REFERENCES members(patient_id),
      service_code text    NOT NULL REFERENCES services(code),
      used         integer NOT NULL CHECK (used >= 0),
      PRIMARY KEY (patient_id, service_code)
    );
    CREATE TABLE IF NOT EXISTS claims (
      claim_code     text        PRIMARY KEY,
      provider_key   text        NOT NULL,
      provider_name  text        NOT NULL,
      in_network     boolean     NOT NULL,
      patient_id     text        NOT NULL,
      member_number  text        NOT NULL,
      service_date   date,
      emergency      boolean     NOT NULL DEFAULT false,
      received_at    timestamptz NOT NULL,
      decided_at     timestamptz NOT NULL,
      status         text        NOT NULL CHECK (status IN ('received','approved','partly approved','denied','needs pre-approval')),
      insurer_cents  integer     NOT NULL CHECK (insurer_cents >= 0),
      patient_cents  integer     NOT NULL CHECK (patient_cents >= 0),
      reason         text        NOT NULL,
      verification   jsonb       NOT NULL,
      fingerprint    text        NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claims_patient ON claims (patient_id, received_at DESC);
    CREATE INDEX IF NOT EXISTS claims_received ON claims (received_at DESC);
    CREATE TABLE IF NOT EXISTS claim_lines (
      claim_code    text    NOT NULL REFERENCES claims(claim_code),
      line_no       integer NOT NULL,
      service_code  text    NOT NULL,
      name          text    NOT NULL,
      quantity      integer NOT NULL CHECK (quantity > 0),
      amount_cents  integer NOT NULL CHECK (amount_cents >= 0),
      insurer_cents integer NOT NULL CHECK (insurer_cents >= 0),
      patient_cents integer NOT NULL CHECK (patient_cents >= 0),
      outcome       text    NOT NULL CHECK (outcome IN ('covered','partly covered','not covered','held')),
      reason        text    NOT NULL,
      PRIMARY KEY (claim_code, line_no)
    );
    CREATE SEQUENCE IF NOT EXISTS pre_approval_seq START 42;
    CREATE TABLE IF NOT EXISTS pre_approvals (
      id            text        PRIMARY KEY,
      patient_id    text        NOT NULL REFERENCES members(patient_id),
      service_code  text        NOT NULL REFERENCES services(code),
      provider_key  text        NOT NULL,
      note          text        NOT NULL DEFAULT '',
      status        text        NOT NULL CHECK (status IN ('pending','approved','denied')),
      requested_at  timestamptz NOT NULL,
      decided_at    timestamptz,
      decision_note text,
      valid_until   date
    );
    CREATE INDEX IF NOT EXISTS pre_approvals_patient ON pre_approvals (patient_id);
    CREATE TABLE IF NOT EXISTS inbox_log (
      id         bigserial   PRIMARY KEY,
      at         timestamptz NOT NULL,
      provider   text        NOT NULL,
      result     text        NOT NULL,
      detail     text        NOT NULL,
      claim_code text
    );
  `;

  /** v2 (docs/care-v2.md §4 "insurer"): idempotent, runs after SCHEMA on every start. */
  static SCHEMA_V2 = `
    ALTER TABLE claims DROP CONSTRAINT IF EXISTS claims_status_check;
    ALTER TABLE claims ADD CONSTRAINT claims_status_check CHECK (status IN ('received','approved','partly approved','denied','needs pre-approval','needs documents'));
    CREATE TABLE IF NOT EXISTS claim_items (
      claim_code text PRIMARY KEY REFERENCES claims(claim_code) ON DELETE CASCADE,
      items      jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS claim_documents (
      id         bigserial   PRIMARY KEY,
      claim_code text        NOT NULL REFERENCES claims(claim_code) ON DELETE CASCADE,
      title      text        NOT NULL,
      mime       text        NOT NULL CHECK (mime IN ('application/pdf','image/png','image/jpeg')),
      sha256     text        NOT NULL,
      data       bytea       NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (claim_code, sha256)
    );
    CREATE TABLE IF NOT EXISTS doc_requests (
      id          bigserial   PRIMARY KEY,
      claim_code  text        NOT NULL REFERENCES claims(claim_code) ON DELETE CASCADE,
      patient_id  text        NOT NULL,
      ask_party   text        NOT NULL CHECK (ask_party IN ('patient','provider')),
      party_key   text        NOT NULL,
      text        text        NOT NULL,
      status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
      answer      text,
      delivery    text,
      created_at  timestamptz NOT NULL DEFAULT now(),
      answered_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS doc_requests_claim ON doc_requests (claim_code);
  `;

  /**
   * :param config: pg Pool settings.
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * Create the tables and write the reference data. No members or claims are made here:
   * the clean default has none (demo/load adds the demo members and their history), and
   * a live database's members and claims are kept.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      await client.query(PgRepository.SCHEMA_V2);
      await client.query("BEGIN");
      for (const [key, plan] of Object.entries(PlanData.PLANS)) {
        await client.query(
          `INSERT INTO plans VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
          [key, plan.name, plan.monthlyPremiumCents, plan.deductibleCents, plan.outOfPocketMaxCents, plan.summary],
        );
      }
      for (const [code, service] of Object.entries(PlanData.SERVICES)) {
        await client.query("INSERT INTO services VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [code, service.name, service.priceCents, service.perUnit]);
      }
      for (const [plan, rules] of Object.entries(PlanData.RULES)) {
        for (const [code, rule] of Object.entries(rules)) {
          await client.query(
            "INSERT INTO coverage_rules VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
            [plan, code, rule.kind, rule.coveredPct ?? null, rule.copayCents ?? null, rule.annualLimit ?? null, rule.preApproval ?? null, rule.note ?? null],
          );
        }
      }
      for (const [key, provider] of Object.entries(PlanData.NETWORK)) {
        await client.query("INSERT INTO network_providers VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [key, provider.name, provider.type, provider.bills]);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /**
   * Write the demo members, claims and pre-approvals, decided in memory by the rules.
   *
   * :param client: A client inside a transaction.
   */
  static async seed(client) {
    const ledger = InsurerLedger.seeded();
    // Guardians last, so the reference to the guardian exists.
    const members = [...ledger.members.values()].sort((a, b) => Number(Boolean(a.guardianPatientId)) - Number(Boolean(b.guardianPatientId)));
    for (const member of members) {
      await client.query(
        "INSERT INTO members VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [member.patientId, member.memberNumber, member.plan, member.guardianPatientId, PlanData.PLAN_YEAR, member.deductibleUsedCents, member.oopUsedCents],
      );
      await PgRepository.writeVisits(client, member.patientId, member.visits);
    }
    for (const claim of ledger.claims) {
      await PgRepository.insertClaim(client, claim);
    }
    for (const request of ledger.preApprovals) {
      await PgRepository.writePreApproval(client, request);
    }
  }

  /**
   * Empty this site's patient data in one transaction: members and their usage, claims
   * and their lines, pre-approvals (the ID sequence restarts at 42) and the inbox log;
   * with demo, write the demo members and history again. Reference data (plans,
   * services, rules, network) stays.
   *
   * :param options: {demo}: true for the patient demo data.
   * :return: A promise of {claims, preApprovals, members}: how many were written.
   */
  async resetDemo({demo = false} = {}) {
    return this.transaction(async (client) => {
      await client.query("LOCK TABLE doc_requests, claim_documents, claim_items, members, claims, claim_lines, pre_approvals, member_visit_counts, inbox_log IN EXCLUSIVE MODE");
      for (const table of ["doc_requests", "claim_documents", "claim_items"]) {
        await client.query(`DELETE FROM ${table}`);
      }
      await client.query("DELETE FROM claim_lines");
      await client.query("DELETE FROM claims");
      await client.query("DELETE FROM pre_approvals");
      await client.query("DELETE FROM member_visit_counts");
      await client.query("DELETE FROM members");
      await client.query("DELETE FROM inbox_log");
      await client.query("SELECT setval('pre_approval_seq', 42, false)");
      if (demo) {
        await PgRepository.seed(client);
      }
      const count = async (table) => (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
      return {claims: await count("claims"), preApprovals: await count("pre_approvals"), members: await count("members")};
    });
  }

  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  /**
   * Run work in a transaction.
   *
   * :param work: Called with the client.
   * :return: A promise of its result.
   */
  async transaction(work) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** :return: A promise of {plans, rules, network}, read from the database. */
  async reference() {
    return PgRepository.readReference(this.pool);
  }

  static async readReference(db) {
    const plans = {};
    for (const row of (await db.query("SELECT * FROM plans ORDER BY monthly_premium_cents")).rows) {
      plans[row.key] = {name: row.name, monthlyPremiumCents: row.monthly_premium_cents, deductibleCents: row.deductible_cents, outOfPocketMaxCents: row.out_of_pocket_max_cents, summary: row.summary};
    }
    const rules = {};
    for (const row of (await db.query("SELECT * FROM coverage_rules")).rows) {
      const rule = {kind: row.kind};
      if (row.covered_pct !== null) rule.coveredPct = row.covered_pct;
      if (row.copay_cents !== null) rule.copayCents = row.copay_cents;
      if (row.annual_limit !== null) rule.annualLimit = row.annual_limit;
      if (row.pre_approval !== null) rule.preApproval = row.pre_approval;
      if (row.note !== null) rule.note = row.note;
      rules[row.plan] ??= {};
      rules[row.plan][row.service_code] = rule;
    }
    const network = {};
    for (const row of (await db.query("SELECT * FROM network_providers ORDER BY key")).rows) {
      network[row.key] = {name: row.name, type: row.type, bills: row.bills};
    }
    return {plans: plans, rules: rules, network: network};
  }

  /**
   * Read a member with usage, optionally locking the row.
   */
  static async readMember(db, patientId, lock = false) {
    const found = await db.query(`SELECT * FROM members WHERE patient_id = $1${lock ? " FOR UPDATE" : ""}`, [patientId]);
    if (!found.rows.length) {
      return null;
    }
    const row = found.rows[0];
    const visits = {};
    for (const visit of (await db.query("SELECT service_code, used FROM member_visit_counts WHERE patient_id = $1", [patientId])).rows) {
      visits[visit.service_code] = visit.used;
    }
    return {
      patientId: row.patient_id,
      memberNumber: row.member_number,
      plan: row.plan,
      guardianPatientId: row.guardian_patient_id,
      deductibleUsedCents: row.deductible_used_cents,
      oopUsedCents: row.oop_used_cents,
      visits: visits,
    };
  }

  static async writeVisits(db, patientId, visits) {
    for (const [code, used] of Object.entries(visits)) {
      await db.query(
        `INSERT INTO member_visit_counts VALUES ($1,$2,$3)
         ON CONFLICT (patient_id, service_code) DO UPDATE SET used = EXCLUDED.used`,
        [patientId, code, used],
      );
    }
  }

  static async writeUsage(db, patientId, usage) {
    await db.query("UPDATE members SET deductible_used_cents = $2, oop_used_cents = $3 WHERE patient_id = $1", [patientId, usage.deductibleUsedCents, usage.oopUsedCents]);
    await PgRepository.writeVisits(db, patientId, usage.visits);
  }

  static async insertClaim(db, claim) {
    await db.query(
      `INSERT INTO claims VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [claim.claimCode, claim.provider, claim.providerName, claim.inNetwork, claim.patientId, claim.memberNumber, claim.serviceDate, claim.emergency,
        claim.receivedAt, claim.decidedAt, claim.status, claim.insurerCents, claim.patientCents, claim.reason, JSON.stringify(claim.verification), claim.fingerprint],
    );
    await PgRepository.writeLines(db, claim);
  }

  static async writeLines(db, claim) {
    for (const [index, line] of claim.lines.entries()) {
      await db.query(
        `INSERT INTO claim_lines VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (claim_code, line_no) DO UPDATE SET insurer_cents = EXCLUDED.insurer_cents,
           patient_cents = EXCLUDED.patient_cents, outcome = EXCLUDED.outcome, reason = EXCLUDED.reason`,
        [claim.claimCode, index + 1, line.code, line.name, line.quantity, line.amountCents, line.insurerCents, line.patientCents, line.outcome, line.reason],
      );
    }
  }

  static async writePreApproval(db, record) {
    await db.query(
      `INSERT INTO pre_approvals VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, decided_at = EXCLUDED.decided_at,
         decision_note = EXCLUDED.decision_note, valid_until = EXCLUDED.valid_until`,
      [record.id, record.patientId, record.serviceCode, record.provider, record.note, record.status, record.requestedAt, record.decidedAt, record.decisionNote, record.validUntil],
    );
  }

  static iso(value) {
    return value instanceof Date ? value.toISOString() : value;
  }

  static day(value) {
    if (value instanceof Date) {
      // A date column comes back as local midnight; read its local parts.
      return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
    }
    return value;
  }

  /**
   * Read claims with their lines.
   *
   * :param db: A client or pool.
   * :param where: SQL after WHERE (or "TRUE").
   * :param params: Its parameters.
   * :param tail: ORDER BY / LIMIT text.
   */
  static async readClaims(db, where, params, tail) {
    const rows = (await db.query(`SELECT * FROM claims WHERE ${where} ${tail}`, params)).rows;
    if (!rows.length) {
      return [];
    }
    const codes = rows.map((row) => row.claim_code);
    const lines = (await db.query("SELECT * FROM claim_lines WHERE claim_code = ANY($1) ORDER BY claim_code, line_no", [codes])).rows;
    return rows.map((row) => ({
      claimCode: row.claim_code,
      provider: row.provider_key,
      providerName: row.provider_name,
      inNetwork: row.in_network,
      patientId: row.patient_id,
      memberNumber: row.member_number,
      serviceDate: PgRepository.day(row.service_date),
      emergency: row.emergency,
      receivedAt: PgRepository.iso(row.received_at),
      decidedAt: PgRepository.iso(row.decided_at),
      status: row.status,
      insurerCents: row.insurer_cents,
      patientCents: row.patient_cents,
      reason: row.reason,
      verification: row.verification,
      fingerprint: row.fingerprint,
      lines: lines.filter((line) => line.claim_code === row.claim_code).map((line) => ({
        code: line.service_code, name: line.name, quantity: line.quantity, amountCents: line.amount_cents,
        insurerCents: line.insurer_cents, patientCents: line.patient_cents, outcome: line.outcome, reason: line.reason,
      })),
    }));
  }

  static async readPreApprovals(db, where, params, tail = "") {
    return (await db.query(`SELECT * FROM pre_approvals WHERE ${where} ${tail}`, params)).rows.map((row) => ({
      id: row.id,
      patientId: row.patient_id,
      serviceCode: row.service_code,
      provider: row.provider_key,
      note: row.note,
      status: row.status,
      requestedAt: PgRepository.iso(row.requested_at),
      decidedAt: row.decided_at ? PgRepository.iso(row.decided_at) : null,
      decisionNote: row.decision_note,
      validUntil: row.valid_until ? PgRepository.day(row.valid_until) : null,
    }));
  }

  /**
   * Receive a claim once per claim code and decide it, in one transaction.
   */
  async receiveClaim(claim, verification, receivedAt, hold = null) {
    return this.transaction(async (client) => {
      // Serialise claims with the same code, and claims for the same member.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [claim.claimCode]);
      const existing = await PgRepository.readClaims(client, "claim_code = $1", [claim.claimCode], "");
      if (existing.length) {
        const same = existing[0].fingerprint === ClaimDesk.fingerprint(claim);
        return {status: same ? "duplicate" : "conflict", claim: existing[0]};
      }
      const member = await PgRepository.readMember(client, claim.patientId, true);
      const preApprovals = member ? await PgRepository.readPreApprovals(client, "patient_id = $1", [claim.patientId]) : [];
      const reference = await PgRepository.readReference(client);
      const {record, usage} = ClaimDesk.receive({reference, member, preApprovals, claim, verification, receivedAt, hold});
      await PgRepository.insertClaim(client, record);
      if (usage) {
        await PgRepository.writeUsage(client, claim.patientId, usage);
      }
      return {status: "created", claim: record};
    });
  }

  // ---- v2: claim items, documents, document requests -----------------------------------

  async addClaimV2(claimCode, items, documents) {
    await this.pool.query("INSERT INTO claim_items VALUES ($1, $2) ON CONFLICT DO NOTHING", [claimCode, JSON.stringify(items)]);
    for (const doc of documents) {
      await this.addDocument(claimCode, doc);
    }
  }

  async claimItems(claimCode) {
    return (await this.pool.query("SELECT items FROM claim_items WHERE claim_code = $1", [claimCode])).rows[0]?.items || [];
  }

  async addDocument(claimCode, doc) {
    const result = await this.pool.query(`INSERT INTO claim_documents (claim_code, title, mime, sha256, data) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT DO NOTHING RETURNING id`, [claimCode, doc.title, doc.mime, doc.sha256, doc.data]);
    return result.rows[0] ? {id: Number(result.rows[0].id)} : null;
  }

  static DOC_SELECT = `SELECT id, claim_code AS "claimCode", title, mime, sha256, length(data) AS bytes, created_at AS "createdAt" FROM claim_documents`;

  async documents(claimCode) {
    const result = claimCode === undefined
      ? await this.pool.query(`${PgRepository.DOC_SELECT} ORDER BY id DESC LIMIT 200`)
      : await this.pool.query(`${PgRepository.DOC_SELECT} WHERE claim_code = $1 ORDER BY id`, [claimCode]);
    return result.rows.map((row) => ({...row, id: Number(row.id), createdAt: PgRepository.iso(row.createdAt)}));
  }

  async document(id) {
    const row = (await this.pool.query(`SELECT id, claim_code AS "claimCode", title, mime, sha256, data FROM claim_documents WHERE id = $1`, [id])).rows[0];
    return row ? {...row, id: Number(row.id)} : null;
  }

  static REQUEST_SELECT = `SELECT id, claim_code AS "claimCode", patient_id AS "patientId", ask_party AS "askParty", party_key AS "partyKey", text, status, answer, delivery,
    created_at AS "createdAt", answered_at AS "answeredAt" FROM doc_requests`;

  async addDocRequest(row) {
    const result = await this.pool.query(`INSERT INTO doc_requests (claim_code, patient_id, ask_party, party_key, text) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [row.claimCode, row.patientId, row.askParty, row.partyKey, row.text]);
    return (await this.docRequests({id: Number(result.rows[0].id)}))[0];
  }

  async docRequests(where = {}) {
    const columns = {id: "id", claimCode: "claim_code", status: "status"};
    const keys = Object.keys(where).filter((key) => columns[key]);
    const sql = `${PgRepository.REQUEST_SELECT}${keys.length ? ` WHERE ${keys.map((key, i) => `${columns[key]} = $${i + 1}`).join(" AND ")}` : ""} ORDER BY id DESC LIMIT 200`;
    return (await this.pool.query(sql, keys.map((key) => where[key]))).rows.map((row) => ({
      ...row, id: Number(row.id), createdAt: PgRepository.iso(row.createdAt), answeredAt: row.answeredAt ? PgRepository.iso(row.answeredAt) : null,
    }));
  }

  async updateDocRequest(id, fields) {
    const columns = {status: "status", answer: "answer", delivery: "delivery", answeredAt: "answered_at"};
    const keys = Object.keys(fields).filter((key) => columns[key]);
    await this.pool.query(`UPDATE doc_requests SET ${keys.map((key, i) => `${columns[key]} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...keys.map((key) => fields[key])]);
    return (await this.docRequests({id}))[0] || null;
  }

  /** Decide a claim held for documents, in one transaction. */
  async reevaluate(claimCode, now) {
    return this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [claimCode]);
      const held = (await PgRepository.readClaims(client, "claim_code = $1", [claimCode], ""))[0];
      if (!held || held.status !== "needs documents") {
        return null;
      }
      const member = await PgRepository.readMember(client, held.patientId, true);
      const preApprovals = member ? await PgRepository.readPreApprovals(client, "patient_id = $1", [held.patientId]) : [];
      const reference = await PgRepository.readReference(client);
      const {record, usage} = ClaimDesk.receive({reference, member, preApprovals, claim: ClaimDesk.inputOf(held), verification: held.verification, receivedAt: held.receivedAt});
      await client.query("UPDATE claims SET status = $2, insurer_cents = $3, patient_cents = $4, reason = $5, decided_at = $6 WHERE claim_code = $1",
        [claimCode, record.status, record.insurerCents, record.patientCents, record.reason, now]);
      await PgRepository.writeLines(client, record);
      if (usage) {
        await PgRepository.writeUsage(client, held.patientId, usage);
      }
      return {...record, decidedAt: now};
    });
  }

  /** Note one inbox attempt and keep the newest 200. */
  async logInbox(entry) {
    await this.pool.query(
      "INSERT INTO inbox_log (at, provider, result, detail, claim_code) VALUES ($1,$2,$3,$4,$5)",
      [entry.at, entry.provider || "", entry.result, String(entry.detail).slice(0, 300), entry.claimCode],
    );
    await this.pool.query("DELETE FROM inbox_log WHERE id <= (SELECT max(id) - 200 FROM inbox_log)");
  }

  async member(patientId) {
    return PgRepository.readMember(this.pool, patientId);
  }

  async dependantsOf(patientId) {
    return (await this.pool.query("SELECT patient_id FROM members WHERE guardian_patient_id = $1 ORDER BY patient_id", [patientId])).rows.map((row) => row.patient_id);
  }

  async claimsFor(patientId) {
    return PgRepository.readClaims(this.pool, "patient_id = $1", [patientId], "ORDER BY received_at DESC LIMIT 100");
  }

  async preApprovalsFor(patientId) {
    return PgRepository.readPreApprovals(this.pool, "patient_id = $1", [patientId], "ORDER BY requested_at DESC");
  }

  async requestPreApproval(patientId, body, now) {
    return this.transaction(async (client) => {
      const member = await PgRepository.readMember(client, patientId, true);
      if (!member) {
        return {ok: false, reason: "Not a Meridian member.", field: null};
      }
      const preApprovals = await PgRepository.readPreApprovals(client, "patient_id = $1", [patientId]);
      const next = (await client.query("SELECT nextval('pre_approval_seq') AS n")).rows[0].n;
      const result = ClaimDesk.requestPreApproval({
        reference: await PgRepository.readReference(client),
        member: member,
        preApprovals: preApprovals,
        body: body,
        id: `PA-${String(PlanData.PLAN_YEAR).slice(2)}-${String(next).padStart(4, "0")}`,
        now: now,
      });
      if (!result.ok) {
        return result;
      }
      await PgRepository.writePreApproval(client, result.record);
      return {ok: true, preApproval: result.record};
    });
  }

  async decidePreApproval(id, decision, note, now) {
    return this.transaction(async (client) => {
      const found = await PgRepository.readPreApprovals(client, "id = $1", [id]);
      if (!found.length) {
        return {ok: false, reason: "No pre-approval request has that ID.", notFound: true};
      }
      const member = await PgRepository.readMember(client, found[0].patientId, true);
      const preApprovals = await PgRepository.readPreApprovals(client, "patient_id = $1 FOR UPDATE", [found[0].patientId]);
      const request = preApprovals.find((record) => record.id === id);
      if (request.status !== "pending") {
        return {ok: false, reason: `This request was already ${request.status}.`, conflict: true};
      }
      const heldClaims = await PgRepository.readClaims(client, "patient_id = $1 AND status = 'needs pre-approval'", [request.patientId], "ORDER BY received_at FOR UPDATE");
      const result = ClaimDesk.decide({
        reference: await PgRepository.readReference(client),
        member, request, preApprovals, heldClaims, decision, note, now,
      });
      await PgRepository.writePreApproval(client, result.request);
      for (const claim of result.claims) {
        await client.query(
          "UPDATE claims SET status = $2, insurer_cents = $3, patient_cents = $4, reason = $5, decided_at = $6 WHERE claim_code = $1",
          [claim.claimCode, claim.status, claim.insurerCents, claim.patientCents, claim.reason, claim.decidedAt],
        );
        await PgRepository.writeLines(client, claim);
      }
      if (result.usage) {
        await PgRepository.writeUsage(client, request.patientId, result.usage);
      }
      return {ok: true, preApproval: result.request, claims: result.claims};
    });
  }

  async staffQueue() {
    const claims = await PgRepository.readClaims(this.pool, "TRUE", [], "ORDER BY received_at DESC LIMIT 50");
    const preApprovals = await PgRepository.readPreApprovals(this.pool, "TRUE", [], "ORDER BY (status = 'pending') DESC, requested_at DESC LIMIT 50");
    const inbox = (await this.pool.query("SELECT * FROM inbox_log ORDER BY id DESC LIMIT 30")).rows.map((row) => ({
      at: PgRepository.iso(row.at), provider: row.provider, result: row.result, detail: row.detail, claimCode: row.claim_code,
    }));
    return {claims, preApprovals, inbox};
  }
}
