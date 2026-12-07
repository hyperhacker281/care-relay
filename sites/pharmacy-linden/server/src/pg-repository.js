import pg from "pg";
import { LindenData } from "../../js/linden-data.js";
import { LindenService } from "./linden-service.js";
import { LindenV2 } from "./v2-list.js";

/**
 * Linden Pharmacy's own Postgres database. Only this site's API uses it.
 *
 * Tables: products (the catalogue), stock_lines (packs per batch, with expiry),
 * inventory_version (one row, locked by every write), patients (Linden's register:
 * plan, member number, claims consent), prescriptions + prescription_items (received
 * from prescribers, with the matched product and packs), dispensed_batches (which batch
 * each dispensing took), bookings (pharmacist appointments, one per slot),
 * compounding_requests, and claims (the RX-DISPENSE claims log and outbox).
 */
export class PgRepository {
  /** A fixed key for the advisory lock that serialises migrations. */
  static MIGRATION_LOCK = 4227006;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS products (
      id                text    PRIMARY KEY,
      generic           text    NOT NULL,
      name              text    NOT NULL,
      units_per_pack    integer NOT NULL CHECK (units_per_pack > 0),
      price_cents       integer NOT NULL CHECK (price_cents >= 0),
      prescription_only boolean NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock_lines (
      product_id text    NOT NULL REFERENCES products(id),
      batch      text    NOT NULL,
      expiry     date    NOT NULL,
      packs      integer NOT NULL CHECK (packs >= 0),
      PRIMARY KEY (product_id, batch)
    );
    CREATE TABLE IF NOT EXISTS inventory_version (
      id      smallint PRIMARY KEY CHECK (id = 1),
      version integer  NOT NULL CHECK (version >= 0)
    );
    CREATE TABLE IF NOT EXISTS patients (
      patient_id     text    PRIMARY KEY CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      plan           text,
      member_number  text,
      claims_consent boolean NOT NULL DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS prescriptions (
      code            text        PRIMARY KEY,
      patient_id      text        NOT NULL CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      sender          text        NOT NULL,
      prescriber_name text        NOT NULL,
      issued          date,
      valid_until     date        NOT NULL,
      status          text        NOT NULL CHECK (status IN ('received', 'reserved', 'dispensed')),
      collection      jsonb,
      received_at     timestamptz NOT NULL DEFAULT now(),
      dispensed_at    timestamptz
    );
    CREATE INDEX IF NOT EXISTS prescriptions_patient ON prescriptions (patient_id);
    CREATE TABLE IF NOT EXISTS prescription_items (
      rx_code     text    NOT NULL REFERENCES prescriptions(code),
      line        integer NOT NULL,
      name        text    NOT NULL,
      strength    text    NOT NULL,
      form        text    NOT NULL,
      quantity    integer NOT NULL CHECK (quantity > 0),
      dosage_text text    NOT NULL,
      product_id  text    REFERENCES products(id),
      packs       integer NOT NULL CHECK (packs >= 0),
      PRIMARY KEY (rx_code, line)
    );
    CREATE TABLE IF NOT EXISTS dispensed_batches (
      rx_code    text    NOT NULL REFERENCES prescriptions(code),
      product_id text    NOT NULL,
      batch      text    NOT NULL,
      packs      integer NOT NULL CHECK (packs > 0)
    );
    CREATE TABLE IF NOT EXISTS bookings (
      code       text        PRIMARY KEY,
      service    text        NOT NULL,
      slot_start text        NOT NULL UNIQUE,
      topic      text        NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS compounding_requests (
      code        text        PRIMARY KEY,
      formula_id  text        NOT NULL,
      quantity    integer     NOT NULL CHECK (quantity > 0),
      needed_by   date        NOT NULL,
      ready_by    date        NOT NULL,
      price_cents integer     NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS claims (
      code            text        PRIMARY KEY,
      reference       text        NOT NULL REFERENCES prescriptions(code),
      payload         text        NOT NULL,
      total_cents     integer     NOT NULL,
      status          text        NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts        integer     NOT NULL DEFAULT 0,
      last_error      text,
      next_attempt_at timestamptz,
      sent_at         timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS claims_due ON claims (next_attempt_at) WHERE status = 'queued';
  `;

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * Create the tables and seed them, once. Safe to run on every start.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      for (const product of LindenData.PRODUCTS) {
        await client.query(
          `INSERT INTO products (id, generic, name, units_per_pack, price_cents, prescription_only) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, price_cents = EXCLUDED.price_cents`,
          [product.id, product.generic, product.name, product.unitsPerPack, product.priceCents, product.prescriptionOnly],
        );
      }
      const seeded = await client.query("INSERT INTO inventory_version (id, version) VALUES (1, 0) ON CONFLICT DO NOTHING RETURNING id");
      if (seeded.rowCount === 1) {
        for (const line of LindenData.SEED_STOCK_LINES) {
          await client.query("INSERT INTO stock_lines (product_id, batch, expiry, packs) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            [line.productId, line.batch, line.expiry, line.packs]);
        }
      }
      await LindenV2.migrate(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  /**
   * Run a function in a transaction that holds the inventory lock.
   *
   * :param run: Async function of the client.
   * :return: A promise of its result; a result with ok false rolls back.
   */
  async locked(run) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT version FROM inventory_version WHERE id = 1 FOR UPDATE");
      const result = await run(client);
      await client.query(result && result.ok === false ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * :param db: A client or the pool.
   * :return: A promise of {lines, held, booked, version}.
   */
  static async read(db) {
    const lines = await db.query("SELECT product_id, batch, to_char(expiry, 'YYYY-MM-DD') AS expiry, packs FROM stock_lines ORDER BY product_id, batch");
    const held = await db.query(
      `SELECT i.product_id, SUM(i.packs)::int AS packs FROM prescription_items i JOIN prescriptions p ON p.code = i.rx_code
       WHERE p.status = 'reserved' AND i.product_id IS NOT NULL GROUP BY i.product_id`,
    );
    const itemHolds = await db.query("SELECT sku, SUM(packs)::int AS packs FROM item_holds WHERE held_until > now() GROUP BY sku");
    const booked = await db.query("SELECT slot_start FROM bookings");
    const version = await db.query("SELECT version FROM inventory_version WHERE id = 1");
    return {
      lines: lines.rows.map((row) => ({productId: row.product_id, batch: row.batch, expiry: row.expiry, packs: row.packs})),
      held: LindenV2.withItemHolds(Object.fromEntries(held.rows.map((row) => [row.product_id, row.packs])), itemHolds.rows),
      booked: booked.rows.map((row) => row.slot_start),
      version: version.rows[0].version,
    };
  }

  async snapshot() {
    return PgRepository.read(this.pool);
  }

  /**
   * :param client: A client in the transaction.
   * :return: A promise of the new version.
   */
  static async bump(client) {
    const version = await client.query("UPDATE inventory_version SET version = version + 1 WHERE id = 1 RETURNING version");
    return version.rows[0].version;
  }

  /**
   * :param decide: Called with the snapshot.
   * :param makeCode: Makes a new code.
   * :return: A promise of the refusal or {ok, code, version, summary}.
   */
  book(decide, makeCode) {
    return this.locked(async (client) => {
      const decision = decide(await PgRepository.read(client));
      if (!decision.ok) {
        return decision;
      }
      const record = decision.record;
      const code = makeCode();
      await client.query("INSERT INTO bookings (code, service, slot_start, topic) VALUES ($1, $2, $3, $4)", [code, record.service, record.slotStart, record.topic]);
      return {ok: true, code: code, version: await PgRepository.bump(client), summary: decision.summary};
    });
  }

  /**
   * :param decide: Called with the snapshot.
   * :param makeCode: Makes a new code.
   * :return: A promise of the refusal or {ok, code, version, summary}.
   */
  compound(decide, makeCode) {
    return this.locked(async (client) => {
      const decision = decide(await PgRepository.read(client));
      if (!decision.ok) {
        return decision;
      }
      const record = decision.record;
      const code = makeCode();
      await client.query("INSERT INTO compounding_requests (code, formula_id, quantity, needed_by, ready_by, price_cents) VALUES ($1, $2, $3, $4, $5, $6)",
        [code, record.formulaId, record.quantity, record.neededBy, record.readyBy, record.priceCents]);
      return {ok: true, code: code, version: await PgRepository.bump(client), summary: decision.summary};
    });
  }

  /**
   * Put this site's own records back to the demo's start in one transaction: clear the
   * claims outbox, dispensed batches, prescriptions (inbox and reservations), bookings,
   * compounding requests and stock lines, then store the seeded stock and prescriptions
   * again and move the inventory version on. Products stay; the patient register is emptied (with demo: the demo
   * patients and seeded prescriptions are stored again).
   */
  async resetDemo({demo = false} = {}) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE inventory_version, stock_lines, prescriptions, prescription_items, dispensed_batches, bookings, compounding_requests, claims IN EXCLUSIVE MODE");
      for (const table of ["claims", "dispensed_batches", "prescription_items", "prescriptions", "bookings", "compounding_requests", "stock_lines"]) {
        await client.query(`DELETE FROM ${table}`);
      }
      for (const line of LindenData.SEED_STOCK_LINES) {
        await client.query("INSERT INTO stock_lines (product_id, batch, expiry, packs) VALUES ($1, $2, $3, $4)", [line.productId, line.batch, line.expiry, line.packs]);
      }
      await client.query("DELETE FROM patients");
      for (const patient of demo ? LindenService.PATIENTS : []) {
        await client.query("INSERT INTO patients (patient_id, plan, member_number, claims_consent) VALUES ($1, $2, $3, $4)",
          [patient.patientId, patient.plan, patient.memberNumber, patient.claimsConsent]);
      }
      for (const seed of demo ? LindenService.SEED_PRESCRIPTIONS : []) {
        await PgRepository.insertRx(client, {...seed, items: seed.items.map(LindenService.matchItem)});
      }
      await LindenV2.reset(client);
      await client.query("INSERT INTO inventory_version (id, version) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET version = inventory_version.version + 1");
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * :param client: A client.
   * :param rx: The prescription with items.
   * :return: A promise of true when inserted, false when the code exists.
   */
  static async insertRx(client, rx) {
    const exists = await client.query("SELECT 1 FROM prescriptions WHERE code = $1", [rx.code]);
    if (exists.rowCount > 0) {
      return false;
    }
    // Two copies of one message at once: the primary key refuses the second.
    await client.query(
      `INSERT INTO prescriptions (code, patient_id, sender, prescriber_name, issued, valid_until, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [rx.code, rx.patientId, rx.sender, rx.prescriberName, rx.issued, rx.validUntil, rx.status],
    );
    let line = 0;
    for (const item of rx.items) {
      line += 1;
      await client.query(
        `INSERT INTO prescription_items (rx_code, line, name, strength, form, quantity, dosage_text, product_id, packs)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [rx.code, line, item.name, item.strength, item.form, item.quantity, item.dosageText, item.productId, item.packs],
      );
    }
    return true;
  }

  /**
   * :param rx: The new prescription.
   * :return: A promise of {inserted, existing}.
   */
  async insertPrescription(rx) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await PgRepository.insertRx(client, rx);
      await client.query("COMMIT");
      if (inserted) {
        return {inserted: true, existing: null};
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (error.code !== "23505") {
        throw error;
      }
    } finally {
      client.release();
    }
    return {inserted: false, existing: (await this.load(this.pool, "p.code = $1", [rx.code]))[0]};
  }

  /**
   * Read prescriptions with their items and claim.
   *
   * :param db: A client or the pool.
   * :param where: A SQL condition on p.
   * :param params: Its parameters.
   * :return: A promise of a list of prescriptions.
   */
  async load(db, where, params) {
    const rows = await db.query(
      `SELECT p.code, p.patient_id, p.sender, p.prescriber_name, to_char(p.issued, 'YYYY-MM-DD') AS issued,
              to_char(p.valid_until, 'YYYY-MM-DD') AS valid_until, p.status, p.collection, p.received_at, p.dispensed_at,
              c.code AS claim_code, c.status AS claim_status, c.total_cents AS claim_total
       FROM prescriptions p LEFT JOIN claims c ON c.reference = p.code
       WHERE ${where} ORDER BY p.received_at DESC, p.code DESC LIMIT 200`,
      params,
    );
    if (!rows.rows.length) {
      return [];
    }
    const items = await db.query(
      "SELECT rx_code, name, strength, form, quantity, dosage_text, product_id, packs FROM prescription_items WHERE rx_code = ANY($1::text[]) ORDER BY rx_code, line",
      [rows.rows.map((row) => row.code)],
    );
    return rows.rows.map((row) => ({
      code: row.code,
      patientId: row.patient_id,
      sender: row.sender,
      prescriberName: row.prescriber_name,
      issued: row.issued,
      validUntil: row.valid_until,
      status: row.status,
      collection: row.collection,
      receivedAt: row.received_at.toISOString(),
      dispensedAt: row.dispensed_at ? row.dispensed_at.toISOString() : null,
      claim: row.claim_code ? {code: row.claim_code, status: row.claim_status, totalCents: row.claim_total} : null,
      items: items.rows.filter((item) => item.rx_code === row.code).map((item) => ({
        name: item.name, strength: item.strength, form: item.form, quantity: item.quantity,
        dosageText: item.dosage_text, productId: item.product_id, packs: item.packs,
      })),
    }));
  }

  /**
   * :param patientIds: The patients, or null for all.
   * :return: A promise of their prescriptions.
   */
  async prescriptions(patientIds) {
    return patientIds === null ? this.load(this.pool, "true", []) : this.load(this.pool, "p.patient_id = ANY($1::text[])", [patientIds]);
  }

  /**
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null).
   * :return: A promise of the refusal or {ok, rx}.
   */
  reserve(code, decide) {
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      const decision = decide(await PgRepository.read(client), rx ?? null);
      if (!decision.ok) {
        return decision;
      }
      await client.query("UPDATE prescriptions SET status = 'reserved', collection = $2 WHERE code = $1", [code, JSON.stringify(decision.collection)]);
      await PgRepository.bump(client);
      return {ok: true, rx: {...rx, status: "reserved", collection: decision.collection}};
    });
  }

  /**
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null, patient or null).
   * :return: A promise of the refusal or the decision.
   */
  dispense(code, decide) {
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      let patient = null;
      if (rx) {
        const found = await client.query("SELECT plan, member_number, claims_consent FROM patients WHERE patient_id = $1", [rx.patientId]);
        if (found.rowCount === 1) {
          patient = {patientId: rx.patientId, plan: found.rows[0].plan, memberNumber: found.rows[0].member_number, claimsConsent: found.rows[0].claims_consent};
        }
      }
      const decision = decide(await PgRepository.read(client), rx ?? null, patient);
      if (!decision.ok) {
        return decision;
      }
      for (const take of decision.takes) {
        const taken = await client.query("UPDATE stock_lines SET packs = packs - $3 WHERE product_id = $1 AND batch = $2 AND packs >= $3",
          [take.productId, take.batch, take.packs]);
        if (taken.rowCount !== 1) {
          throw new Error("A stock line changed under the lock.");
        }
        await client.query("INSERT INTO dispensed_batches (rx_code, product_id, batch, packs) VALUES ($1, $2, $3, $4)", [code, take.productId, take.batch, take.packs]);
      }
      await client.query("UPDATE prescriptions SET status = 'dispensed', dispensed_at = $2 WHERE code = $1", [code, decision.dispensedAt]);
      await LindenV2.storeDispense(client, decision);
      await PgRepository.bump(client);
      return decision;
    });
  }

  /**
   * Delete a prescription that is not dispensed yet (staff: it was sent here by mistake or cannot be filled).
   *
   * :param code: The prescription code.
   * :return: A promise of {ok: true} or the refusal.
   */
  removePrescription(code) {
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code here."};
      }
      if (rx.status === "dispensed") {
        return {ok: false, status: 409, reason: "A dispensed prescription is a record and cannot be deleted."};
      }
      await client.query("DELETE FROM prescription_items WHERE rx_code = $1", [code]);
      await client.query("DELETE FROM prescriptions WHERE code = $1", [code]);
      await PgRepository.bump(client);
      return {ok: true};
    });
  }

  /**
   * :param patientId: The patient who agreed to claims.
   */
  async recordConsent(patientId) {
    await this.pool.query("UPDATE patients SET claims_consent = true WHERE patient_id = $1", [patientId]);
  }

  /**
   * :param nowIso: The current time.
   * :return: A promise of the claims due for another try.
   */
  async dueMessages(nowIso) {
    const rows = await this.pool.query("SELECT * FROM outbound_messages WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY id LIMIT 50", [nowIso]);
    return rows.rows.map(LindenV2.messageRow).map((m) => ({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}));
  }

  /**
   * :param kind: The message kind (old "claim" rows are no longer sent).
   * :param key: The message id.
   * :param update: {status, attempts, lastError, nextAttemptAt, sentAt}.
   */
  async recordDelivery(kind, key, update) {
    const values = [key, update.status, update.attempts, update.lastError, update.nextAttemptAt, update.sentAt];
    if (kind === "claim") {
      await this.pool.query("UPDATE claims SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE code = $1", values);
    } else {
      await this.pool.query("UPDATE outbound_messages SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE id = $1", values);
    }
  }

  /** :return: A promise of the pharmacy's v2 info row. */
  async info() {
    const rows = await this.pool.query("SELECT * FROM pharmacy_info WHERE id = 1");
    const r = rows.rows[0];
    return r ? {name: r.name, address: r.address, lat: Number(r.lat), lon: Number(r.lon), phone: r.phone, hours: r.opening_hours, delivery: r.delivery} : null;
  }

  /** :return: A promise of the list-check rows, from the same stock the staff dispense from. */
  async shelf() {
    return LindenV2.shelfFrom(await this.snapshot());
  }

  /** :return: A promise of the latest outbound messages, without bodies. */
  async v2Messages(limit = 50) {
    const rows = await this.pool.query("SELECT * FROM outbound_messages ORDER BY id DESC LIMIT $1", [limit]);
    return rows.rows.map(LindenV2.messageRow).map(({payload, url, ...m}) => m);
  }

  /** :return: A promise of the invoices. */
  async invoices() {
    const rows = await this.pool.query("SELECT code, rx_code, patient_id, lines, total_cents, created_at FROM invoices ORDER BY created_at DESC LIMIT 200");
    return rows.rows.map((r) => ({code: r.code, rxCode: r.rx_code, patientId: r.patient_id, lines: r.lines, totalCents: r.total_cents, createdAt: r.created_at}));
  }

  /**
   * :return: A promise of the claims log, without the bodies.
   */
  async claims() {
    const rows = await this.pool.query("SELECT code, reference, total_cents, status, attempts, last_error, next_attempt_at, sent_at FROM claims ORDER BY created_at DESC LIMIT 200");
    return rows.rows.map((row) => ({
      code: row.code, reference: row.reference, totalCents: row.total_cents, status: row.status, attempts: row.attempts,
      lastError: row.last_error, nextAttemptAt: row.next_attempt_at, sentAt: row.sent_at,
    }));
  }

  /**
   * Agent mesh: hold packs under a REF code until untilIso. Expired holds are dropped here.
   *
   * :return: A promise of false when the REF already holds items or too many holds are open.
   */
  async addItemHolds(ref, lines, untilIso, nowIso) {
    await this.pool.query("DELETE FROM item_holds WHERE held_until <= $1", [nowIso]);
    const open = await this.pool.query("SELECT count(DISTINCT ref)::int AS refs, coalesce(bool_or(ref = $1), false) AS taken FROM item_holds", [ref]);
    if (open.rows[0].taken || open.rows[0].refs >= LindenV2.MAX_HOLDS) {
      return false;
    }
    await this.pool.query(
      "INSERT INTO item_holds (ref, sku, packs, held_until) SELECT $1, l.sku, l.packs, $3 FROM jsonb_to_recordset($2::jsonb) AS l(sku text, packs integer)",
      [ref, JSON.stringify(lines), untilIso],
    );
    return true;
  }
}
