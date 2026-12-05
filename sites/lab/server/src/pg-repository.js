import pg from "pg";
import { LabData } from "../../js/lab-data.js";
import { Seed } from "./seed.js";
import { V2Tables } from "./v2-tables.js";

/**
 * Clearpath Diagnostics' own Postgres database. Only this site's API uses it.
 *
 * Catalogue tables (tests, collection_sites, home_areas) are written from js/lab-data.js
 * on every start, so the database always describes what the page shows. Orders (the
 * signed inbox), bookings, reports and claims (the claims sent log and outbox) are the
 * lab's records; patients' data never leaves them except through CareID-checked reads.
 */
export class PgRepository {
  static MIGRATION_LOCK = 4227009;
  static WRITE_LOCK = 4227019;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS tests (
      code text PRIMARY KEY, name text NOT NULL, service text NOT NULL, sample text NOT NULL,
      preparation text NOT NULL, fasting_hours text, turnaround text NOT NULL,
      price_cents integer NOT NULL CHECK (price_cents >= 0), home_collection boolean NOT NULL,
      referral_required boolean NOT NULL, pre_approval text, claimable boolean NOT NULL,
      analytes jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS collection_sites (
      id text PRIMARY KEY, name text NOT NULL, address text NOT NULL, note text NOT NULL,
      hours jsonb NOT NULL
    );
    CREATE TABLE IF NOT EXISTS home_areas (
      id text PRIMARY KEY, name text NOT NULL, days jsonb NOT NULL, windows jsonb NOT NULL,
      capacity integer NOT NULL CHECK (capacity > 0)
    );
    CREATE TABLE IF NOT EXISTS orders (
      code text PRIMARY KEY, patient_id text NOT NULL, tests jsonb NOT NULL,
      sender text NOT NULL, sender_name text NOT NULL, note text NOT NULL DEFAULT '',
      ordered_by jsonb, sent_at text, received_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_patient ON orders (patient_id);
    CREATE TABLE IF NOT EXISTS bookings (
      id text PRIMARY KEY, order_code text NOT NULL REFERENCES orders (code),
      patient_id text NOT NULL, tests jsonb NOT NULL, slot_id text NOT NULL,
      place text NOT NULL CHECK (place IN ('site', 'home')), site_id text, area_id text,
      service text NOT NULL, date date NOT NULL, time text NOT NULL, "end" text NOT NULL,
      status text NOT NULL CHECK (status IN ('booked', 'collected', 'cancelled')),
      claims_consent boolean NOT NULL, created_at timestamptz NOT NULL, collected_at timestamptz
    );
    CREATE INDEX IF NOT EXISTS bookings_order ON bookings (order_code);
    CREATE INDEX IF NOT EXISTS bookings_date ON bookings (date);
    CREATE TABLE IF NOT EXISTS reports (
      id text PRIMARY KEY, order_code text NOT NULL REFERENCES orders (code),
      patient_id text NOT NULL, test_code text NOT NULL, "values" jsonb NOT NULL,
      released_at timestamptz NOT NULL, claim_code text,
      UNIQUE (order_code, test_code)
    );
    CREATE INDEX IF NOT EXISTS reports_patient ON reports (patient_id);
    CREATE TABLE IF NOT EXISTS claims (
      code text PRIMARY KEY, report_id text NOT NULL, order_code text NOT NULL,
      patient_id text NOT NULL, member_number text, service_code text NOT NULL,
      amount_cents integer NOT NULL, service_date date NOT NULL,
      status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'not_sent')),
      reason text, attempts integer NOT NULL DEFAULT 0, next_attempt_at timestamptz,
      last_error text, sent_at timestamptz, payload text, created_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claims_due ON claims (next_attempt_at) WHERE status = 'queued';
  `;

  /** Each record table: its columns by record field, and the jsonb and date fields. */
  static TABLES = {
    orders: {key: "code", cols: {code: "code", patientId: "patient_id", tests: "tests", sender: "sender", senderName: "sender_name", note: "note", orderedBy: "ordered_by", sentAt: "sent_at", receivedAt: "received_at"}, json: ["tests", "orderedBy"]},
    bookings: {key: "id", cols: {id: "id", orderCode: "order_code", patientId: "patient_id", tests: "tests", slotId: "slot_id", place: "place", siteId: "site_id", areaId: "area_id", service: "service", date: "date", time: "time", end: '"end"', status: "status", claimsConsent: "claims_consent", createdAt: "created_at", collectedAt: "collected_at"}, json: ["tests"]},
    reports: {key: "id", cols: {id: "id", orderCode: "order_code", patientId: "patient_id", testCode: "test_code", values: '"values"', releasedAt: "released_at", claimCode: "claim_code"}, json: ["values"]},
    claims: {key: "code", cols: {code: "code", reportId: "report_id", orderCode: "order_code", patientId: "patient_id", memberNumber: "member_number", serviceCode: "service_code", amountCents: "amount_cents", serviceDate: "service_date", status: "status", reason: "reason", attempts: "attempts", nextAttemptAt: "next_attempt_at", lastError: "last_error", sentAt: "sent_at", payload: "payload", createdAt: "created_at"}, json: []},
  };

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
    // Return dates and timestamps as text, as the records keep them.
    this.data = new PgData(this.pool);
    return new Proxy(this, {
      get(target, name) {
        return name in target ? target[name] : target.data[name];
      },
    });
  }

  /**
   * Create the tables and write the catalogue, sites and areas. Safe on every start.
   * Patient records are never seeded here (the clean default has none; demo/load adds
   * them), and a live database's records are kept.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      for (const [code, t] of Object.entries(LabData.TESTS)) {
        await client.query(
          `INSERT INTO tests VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
           ON CONFLICT (code) DO UPDATE SET name=$2, service=$3, sample=$4, preparation=$5, fasting_hours=$6, turnaround=$7,
           price_cents=$8, home_collection=$9, referral_required=$10, pre_approval=$11, claimable=$12, analytes=$13`,
          [code, t.name, t.service, t.sample, t.preparation, t.fastingHours, t.turnaround, t.priceCents, t.homeCollection, t.referralRequired, t.preApproval, t.claimable, JSON.stringify(t.analytes)],
        );
      }
      for (const [id, s] of Object.entries(LabData.SITES)) {
        await client.query("INSERT INTO collection_sites VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET name=$2, address=$3, note=$4, hours=$5",
          [id, s.name, s.address, s.note, JSON.stringify(s.hours)]);
      }
      for (const [id, a] of Object.entries(LabData.HOME_AREAS)) {
        await client.query("INSERT INTO home_areas VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET name=$2, days=$3, windows=$4, capacity=$5",
          [id, a.name, JSON.stringify(a.days), JSON.stringify(a.windows), a.capacity]);
      }
      await V2Tables.migrate(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /**
   * Put this site's own records back to a clean start in one transaction: clear the
   * claims log, reports, bookings, orders and v2 records; with demo, store the seeded
   * ones again. The catalogue, sites and areas stay as they are.
   *
   * :param options: {demo}: true for the patient demo data.
   */
  async resetDemo({demo = false} = {}) {
    await this.withLock(async (data) => {
      await data.db.query("LOCK TABLE claims, reports, bookings, orders IN EXCLUSIVE MODE");
      for (const table of ["claims", "reports", "bookings", "orders"]) {
        await data.db.query(`DELETE FROM ${table}`);
      }
      for (const [table, records] of demo ? [["orders", Seed.ORDERS], ["bookings", Seed.BOOKINGS], ["reports", Seed.REPORTS], ["claims", Seed.claims()]] : []) {
        for (const record of records) {
          await data.insert(table, record);
        }
      }
      await V2Tables.reset(data.db, demo);
    });
  }

  // ---- v2 (see v2-tables.js) --------------------------------------------------------------

  static BOOKING_SELECT = `SELECT b.code, b.slot_id, b.patient_id, b.order_code, b.tests, b.booked_by, b.requested_by, b.note, b.grant_code, b.status, b.created_at, s.starts_at
    FROM lab_bookings b JOIN slots s ON s.id = b.slot_id`;

  static iso(value) {
    return value instanceof Date ? value.toISOString() : value;
  }

  static slotRow(row) {
    return {id: row.id, startsAt: PgRepository.iso(row.starts_at), minutes: row.minutes, status: row.status};
  }

  static bookingRow(row) {
    return row ? {
      code: row.code, slotId: row.slot_id, patientId: row.patient_id, orderCode: row.order_code, tests: row.tests, bookedBy: row.booked_by, requestedBy: row.requested_by,
      note: row.note, grantCode: row.grant_code, status: row.status, createdAt: PgRepository.iso(row.created_at), startsAt: PgRepository.iso(row.starts_at),
    } : null;
  }

  static reportRow(row) {
    return {
      code: row.code, version: row.version, bookingCode: row.booking_code, patientId: row.patient_id, tests: row.tests, results: row.results, summary: row.summary, note: row.note,
      file: row.file, mime: row.mime, fileName: row.file_name, sha256: row.sha256, releasedAt: PgRepository.iso(row.released_at),
    };
  }

  static messageRow(row) {
    return {
      id: Number(row.id), kind: row.kind, ref: row.ref, target: row.target, url: row.url, payload: row.payload, status: row.status, attempts: row.attempts,
      lastError: row.last_error, nextAttemptAt: PgRepository.iso(row.next_attempt_at), sentAt: PgRepository.iso(row.sent_at), createdAt: PgRepository.iso(row.created_at),
    };
  }

  /** Run fn(client) in one transaction. */
  async tx(fn) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query(result && result.ok === false ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async ensureSlots(slots, seeded = []) {
    await this.tx(async (client) => {
      for (let i = 0; i < slots.length; i += 200) {
        const part = slots.slice(i, i + 200);
        await client.query(`INSERT INTO slots (id, starts_at, minutes, status) SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::smallint[], $4::text[]) ON CONFLICT DO NOTHING`,
          [part.map((s) => s.id), part.map((s) => s.startsAt), part.map((s) => s.minutes), part.map((s) => s.status)]);
      }
      for (const b of seeded) {
        const taken = await client.query("UPDATE slots SET status = 'booked', updated_at = now() WHERE id = $1 AND status = 'open' RETURNING id", [b.slotId]);
        if (taken.rowCount) {
          await client.query(`INSERT INTO lab_bookings (code, slot_id, patient_id, order_code, tests, booked_by, requested_by, note, grant_code, status, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING`, [b.code, b.slotId, b.patientId, b.orderCode, b.tests, b.bookedBy, b.requestedBy, b.note, b.grantCode, b.status, b.createdAt]);
        }
      }
      return {ok: true};
    });
  }

  async openSlots(fromIso, toIso) {
    const result = await this.pool.query("SELECT * FROM slots WHERE status = 'open' AND starts_at BETWEEN $1 AND $2 ORDER BY starts_at", [fromIso, toIso]);
    return result.rows.map(PgRepository.slotRow);
  }

  /** Agent mesh: the slot IDs a verified partner holds now (30-minute holds). */
  async activeHolds(nowIso) {
    const result = await this.pool.query("SELECT slot_id FROM slot_holds WHERE held_until > $1", [nowIso]);
    return new Set(result.rows.map((row) => row.slot_id));
  }

  /** Agent mesh: the REF code an active hold on this slot carries, or null. */
  async holdRef(slotId, nowIso) {
    const result = await this.pool.query("SELECT ref FROM slot_holds WHERE slot_id = $1 AND held_until > $2", [slotId, nowIso]);
    return result.rows[0] ? result.rows[0].ref : null;
  }

  /** Agent mesh: drop a slot's hold once the patient booked it. */
  async releaseHold(slotId) {
    await this.pool.query("DELETE FROM slot_holds WHERE slot_id = $1", [slotId]);
  }

  /** :return: A promise of true when the slot was not held yet and now is. */
  async addHold(slotId, ref, untilIso, nowIso) {
    await this.pool.query("DELETE FROM slot_holds WHERE held_until <= $1", [nowIso]);
    const result = await this.pool.query("INSERT INTO slot_holds (slot_id, ref, held_until) VALUES ($1, $2, $3) ON CONFLICT (slot_id) DO NOTHING RETURNING slot_id", [slotId, ref, untilIso]);
    return result.rowCount === 1;
  }

  async slot(id) {
    const result = await this.pool.query("SELECT * FROM slots WHERE id = $1", [id]);
    return result.rows[0] ? PgRepository.slotRow(result.rows[0]) : null;
  }

  async v2Booking(code) {
    const result = await this.pool.query(`${PgRepository.BOOKING_SELECT} WHERE b.code = $1`, [code]);
    return PgRepository.bookingRow(result.rows[0]);
  }

  async v2BookingByOrder(orderCode, requestedBy) {
    const result = await this.pool.query(`${PgRepository.BOOKING_SELECT} WHERE b.order_code = $1 AND b.requested_by = $2`, [orderCode, requestedBy]);
    return PgRepository.bookingRow(result.rows[0]);
  }

  async v2BookingsFor(patientIds) {
    const result = await this.pool.query(`${PgRepository.BOOKING_SELECT} WHERE b.patient_id = ANY($1) ORDER BY s.starts_at DESC LIMIT 200`, [patientIds]);
    return result.rows.map(PgRepository.bookingRow);
  }

  async v2BookingsOn(date) {
    const result = await this.pool.query(`${PgRepository.BOOKING_SELECT} WHERE s.starts_at >= $1::date AND s.starts_at < $1::date + 1 ORDER BY s.starts_at`, [date]);
    return result.rows.map(PgRepository.bookingRow);
  }

  static async storeMessages(client, messages) {
    const stored = [];
    for (const m of messages) {
      const result = await client.query(`INSERT INTO outbound_messages (kind, ref, target, url, payload, status, attempts, next_attempt_at, created_at)
        VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $7) RETURNING *`, [m.kind, m.ref, m.target, m.url, m.payload, m.nextAttemptAt, m.createdAt]);
      stored.push(PgRepository.messageRow(result.rows[0]));
    }
    return stored;
  }

  async createV2Booking(b, slotStatus, messages = []) {
    return this.tx(async (client) => {
      const taken = await client.query("UPDATE slots SET status = $2, updated_at = now() WHERE id = $1 AND status = 'open' RETURNING id", [b.slotId, slotStatus]);
      if (!taken.rowCount) {
        return {ok: false};
      }
      const inserted = await client.query(`INSERT INTO lab_bookings (code, slot_id, patient_id, order_code, tests, booked_by, requested_by, note, grant_code, status, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING RETURNING code`,
      [b.code, b.slotId, b.patientId, b.orderCode, b.tests, b.bookedBy, b.requestedBy, b.note, b.grantCode, b.status, b.createdAt]);
      if (!inserted.rowCount) {
        return {ok: false};
      }
      return {ok: true, messages: await PgRepository.storeMessages(client, messages)};
    });
  }

  async updateV2Booking(code, patch, from) {
    return this.tx(async (client) => {
      const sets = [];
      const params = [code, from];
      for (const [field, column] of [["grantCode", "grant_code"], ["status", "status"]]) {
        if (field in patch) {
          params.push(patch[field]);
          sets.push(`${column} = $${params.length}`);
        }
      }
      const result = await client.query(`UPDATE lab_bookings SET ${sets.join(", ")}, updated_at = now() WHERE code = $1 AND status = ANY($2) RETURNING slot_id`, params);
      if (!result.rowCount) {
        return {ok: false};
      }
      if (patch.status === "cancelled" || patch.status === "booked") {
        await client.query("UPDATE slots SET status = $2, updated_at = now() WHERE id = $1", [result.rows[0].slot_id, patch.status === "cancelled" ? "open" : "booked"]);
      }
      return {ok: true};
    });
  }

  async v2Reports(filter) {
    const result = filter.code
      ? await this.pool.query("SELECT * FROM lab_reports WHERE code = $1 ORDER BY version DESC", [filter.code])
      : filter.bookingCode
      ? await this.pool.query("SELECT * FROM lab_reports WHERE booking_code = $1 ORDER BY released_at DESC, version DESC", [filter.bookingCode])
      : await this.pool.query("SELECT * FROM lab_reports WHERE patient_id = ANY($1) ORDER BY released_at DESC, version DESC LIMIT 200", [filter.patientIds]);
    return result.rows.map(PgRepository.reportRow);
  }

  async v2Invoice(bookingCode) {
    const result = await this.pool.query("SELECT * FROM invoices WHERE booking_code = $1", [bookingCode]);
    const row = result.rows[0];
    return row ? {code: row.code, bookingCode: row.booking_code, patientId: row.patient_id, lines: row.lines, totalCents: row.total_cents, pdf: row.pdf, version: row.version} : null;
  }

  async releaseV2(r, invoice, messages) {
    return this.tx(async (client) => {
      const inserted = await client.query(`INSERT INTO lab_reports (code, version, booking_code, patient_id, tests, results, summary, note, file, mime, file_name, sha256, released_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT DO NOTHING RETURNING code`,
      [r.code, r.version, r.bookingCode, r.patientId, r.tests, JSON.stringify(r.results), r.summary, r.note, r.file, r.mime, r.fileName, r.sha256, r.releasedAt]);
      if (!inserted.rowCount) {
        return {ok: false};
      }
      if (invoice) {
        const added = await client.query(`INSERT INTO invoices (code, booking_code, patient_id, lines, total_cents, pdf, version) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING RETURNING code`,
          [invoice.code, invoice.bookingCode, invoice.patientId, JSON.stringify(invoice.lines), invoice.totalCents, invoice.pdf, invoice.version]);
        if (!added.rowCount) {
          return {ok: false};
        }
      }
      await client.query("UPDATE lab_bookings SET status = 'done', updated_at = now() WHERE code = $1", [r.bookingCode]);
      return {ok: true, messages: await PgRepository.storeMessages(client, messages)};
    });
  }

  async v2Messages(limit = 50) {
    const result = await this.pool.query("SELECT * FROM outbound_messages ORDER BY id DESC LIMIT $1", [limit]);
    return result.rows.map(PgRepository.messageRow);
  }

  async recordDelivery(kind, key, fields) {
    if (kind === "claim") {
      return this.data.update("claims", key, fields);
    }
    await this.pool.query("UPDATE outbound_messages SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE id = $1",
      [key, fields.status, fields.attempts, fields.lastError, fields.nextAttemptAt, fields.sentAt]);
  }

  async dueMessages(nowIso) {
    const claims = await this.data.dueMessages(nowIso);
    const result = await this.pool.query("SELECT * FROM outbound_messages WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY id LIMIT 50", [nowIso]);
    return [...claims, ...result.rows.map(PgRepository.messageRow).map((m) => ({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}))];
  }

  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  /**
   * Run fn in one transaction, alone: an advisory lock serialises every write, so two
   * bookings never take the last place of a slot.
   *
   * :param fn: Called with a PgData on the transaction's client.
   * :return: A promise of fn's result.
   */
  async withLock(fn) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [PgRepository.WRITE_LOCK]);
      const result = await fn(new PgData(client));
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}

/**
 * The record reads and writes, on a pool or on one transaction's client.
 */
export class PgData {
  /**
   * :param db: A pg pool or client.
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Turn a row into a record: camelCase fields, dates as YYYY-MM-DD, times as ISO text.
   */
  static record(table, row) {
    if (!row) {
      return null;
    }
    const spec = PgRepository.TABLES[table];
    const record = {};
    for (const [field, column] of Object.entries(spec.cols)) {
      let value = row[column.replaceAll('"', "")];
      if (value instanceof Date) {
        value = ["date", "serviceDate"].includes(field) ? PgData.day(value) : value.toISOString();
      }
      record[field] = value ?? null;
    }
    return record;
  }

  static day(date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  async insert(table, record, ignoreConflict = false) {
    const spec = PgRepository.TABLES[table];
    const fields = Object.keys(spec.cols);
    const values = fields.map((field) => spec.json.includes(field) && record[field] !== null && record[field] !== undefined ? JSON.stringify(record[field]) : (record[field] ?? null));
    await this.db.query(
      `INSERT INTO ${table} (${fields.map((field) => spec.cols[field]).join(", ")}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(", ")})${ignoreConflict ? " ON CONFLICT DO NOTHING" : ""}`,
      values,
    );
  }

  async update(table, key, patch) {
    const spec = PgRepository.TABLES[table];
    const fields = Object.keys(patch);
    await this.db.query(
      `UPDATE ${table} SET ${fields.map((field, i) => `${spec.cols[field]} = $${i + 2}`).join(", ")} WHERE ${spec.cols[spec.key]} = $1`,
      [key, ...fields.map((field) => patch[field])],
    );
  }

  async select(table, where = "", params = [], order = "") {
    const result = await this.db.query(`SELECT * FROM ${table} ${where} ${order}`, params);
    return result.rows.map((row) => PgData.record(table, row));
  }

  async getOrder(code) {
    return (await this.select("orders", "WHERE code = $1", [code]))[0] ?? null;
  }

  insertOrder(order) {
    return this.insert("orders", order);
  }

  listOrders(patients) {
    return patients
      ? this.select("orders", "WHERE patient_id = ANY($1)", [patients], "ORDER BY received_at DESC")
      : this.select("orders", "", [], "ORDER BY received_at DESC LIMIT 200");
  }

  async getBooking(id) {
    return (await this.select("bookings", "WHERE id = $1", [id]))[0] ?? null;
  }

  insertBooking(booking) {
    return this.insert("bookings", booking);
  }

  updateBooking(id, patch) {
    return this.update("bookings", id, patch);
  }

  listBookings(filter) {
    return filter.orderCode
      ? this.select("bookings", "WHERE order_code = $1", [filter.orderCode], "ORDER BY date DESC, time DESC")
      : this.select("bookings", "", [], "ORDER BY date DESC, time DESC LIMIT 200");
  }

  async bookedCounts(from, to) {
    const result = await this.db.query(
      "SELECT slot_id, count(*)::int AS n FROM bookings WHERE status <> 'cancelled' AND date BETWEEN $1 AND $2 GROUP BY slot_id",
      [from, to],
    );
    return Object.fromEntries(result.rows.map((row) => [row.slot_id, row.n]));
  }

  insertReport(report) {
    return this.insert("reports", report);
  }

  async getReportById(id) {
    return (await this.select("reports", "WHERE id = $1", [id]))[0] ?? null;
  }

  listReports(patients, orderCode = null) {
    if (orderCode) {
      return this.select("reports", "WHERE order_code = $1", [orderCode], "ORDER BY released_at DESC");
    }
    return patients
      ? this.select("reports", "WHERE patient_id = ANY($1)", [patients], "ORDER BY released_at DESC")
      : this.select("reports", "", [], "ORDER BY released_at DESC LIMIT 200");
  }

  insertClaim(claim) {
    return this.insert("claims", claim);
  }

  async getClaim(code) {
    return (await this.select("claims", "WHERE code = $1", [code]))[0] ?? null;
  }

  listClaims() {
    return this.select("claims", "", [], "ORDER BY created_at DESC LIMIT 200");
  }

  recordDelivery(kind, key, fields) {
    return this.update("claims", key, fields);
  }

  async dueMessages(nowIso) {
    const due = await this.select("claims", "WHERE status = 'queued' AND payload IS NOT NULL AND next_attempt_at <= $1", [nowIso], "ORDER BY next_attempt_at LIMIT 50");
    return due.map((claim) => ({kind: "claim", key: claim.code, payload: claim.payload, attempts: claim.attempts}));
  }
}
