/**
 * The hospital's v2 tables (docs/care-v2.md §4 "hospital"): appointment extras (reason,
 * share grant), visit records with their invoice, bed and amenity bookings, referrals in
 * from clinics, and the outbox of signed messages to the registry. Every statement is
 * idempotent, so it runs on the live database after the v1 schema on every start.
 *
 * Both repositories keep these through the same small interface: v2Insert, v2Rows,
 * v2Update (see MemoryRepository and PgRepository).
 */
export class V2Tables {
  /** name: {table, key, fields}; fields in camelCase, columns are their snake_case. */
  static DEFS = {
    extras: {table: "appointment_extras", key: "appointmentId", fields: ["appointmentId", "reason", "grantCode"]},
    visits: {table: "visit_records", key: "appointmentId", fields: ["appointmentId", "patientId", "kind", "noteRef", "summary", "diagnosis", "invoiceCode", "lines", "totalCents", "createdAt"]},
    beds: {table: "bed_bookings", key: "code", fields: ["code", "patientId", "wardId", "fromDate", "toDate", "reason", "status", "grantCode", "createdAt"]},
    amenityBookings: {table: "amenity_bookings", key: "code", fields: ["code", "patientId", "amenityCode", "onDate", "status", "priceCents", "createdAt"]},
    referrals: {table: "referrals_in", key: "code", fields: ["code", "fromKey", "patientId", "speciality", "department", "urgency", "note", "referredBy", "status", "receivedAt"]},
    doctorRecords: {table: "doctor_records", key: "code", fields: ["code", "appointmentId", "doctorId", "kind", "version", "payload", "createdAt"]},
    outbound: {table: "outbound_messages", key: "id", fields: ["id", "kind", "ref", "payload", "status", "attempts", "lastError", "nextAttemptAt", "sentAt", "createdAt"]},
  };

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS appointment_extras (
      appointment_id text PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
      reason text, grant_code text
    );
    CREATE TABLE IF NOT EXISTS visit_records (
      appointment_id text PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
      patient_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('visit_note', 'discharge')),
      note_ref text NOT NULL UNIQUE, summary text NOT NULL, diagnosis text NOT NULL DEFAULT '',
      invoice_code text NOT NULL UNIQUE, lines jsonb NOT NULL, total_cents integer NOT NULL CHECK (total_cents >= 0),
      created_at text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bed_bookings (
      code text PRIMARY KEY, patient_id text NOT NULL, ward_id text NOT NULL REFERENCES wards(id),
      from_date text NOT NULL, to_date text NOT NULL, reason text NOT NULL DEFAULT '',
      status text NOT NULL CHECK (status IN ('reserved', 'admitted', 'cancelled', 'done')),
      grant_code text, created_at text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bed_bookings_patient ON bed_bookings (patient_id);
    CREATE TABLE IF NOT EXISTS amenity_bookings (
      code text PRIMARY KEY, patient_id text NOT NULL, amenity_code text NOT NULL, on_date text NOT NULL,
      status text NOT NULL CHECK (status IN ('booked', 'cancelled')), price_cents integer NOT NULL CHECK (price_cents >= 0),
      created_at text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS amenity_bookings_patient ON amenity_bookings (patient_id);
    CREATE TABLE IF NOT EXISTS referrals_in (
      code text PRIMARY KEY, from_key text NOT NULL, patient_id text NOT NULL, speciality text NOT NULL,
      department text, urgency text NOT NULL CHECK (urgency IN ('routine', 'soon', 'urgent')), note text NOT NULL,
      referred_by text NOT NULL DEFAULT '', status text NOT NULL CHECK (status IN ('received', 'booked', 'closed')),
      received_at text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('record_push', 'notify', 'basket_add', 'lab_order')), ref text NOT NULL,
      payload text NOT NULL, status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts integer NOT NULL DEFAULT 0, last_error text, next_attempt_at text, sent_at text, created_at text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS outbound_due ON outbound_messages (next_attempt_at) WHERE status = 'queued';
    ALTER TABLE outbound_messages DROP CONSTRAINT IF EXISTS outbound_messages_kind_check;
    ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_kind_check CHECK (kind IN ('record_push', 'notify', 'basket_add', 'lab_order'));
    CREATE TABLE IF NOT EXISTS doctor_records (
      code text PRIMARY KEY, appointment_id text NOT NULL REFERENCES appointments(id) ON DELETE CASCADE, doctor_id text NOT NULL,
      kind text NOT NULL CHECK (kind IN ('note', 'lab', 'rx', 'blood')), version integer NOT NULL DEFAULT 1 CHECK (version > 0),
      payload text NOT NULL, created_at text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS doctor_records_appointment ON doctor_records (appointment_id);
    -- Agent mesh: a verified partner's 30-minute hold on a free slot, under a non-personal REF code.
    CREATE TABLE IF NOT EXISTS slot_holds (
      slot_id text PRIMARY KEY, ref text NOT NULL CHECK (ref ~ '^REF-[A-Z0-9]{6}$'),
      held_until timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
  `;

  /** Emptied by reset-demo, children first. */
  static RESET_ORDER = ["outbound", "doctorRecords", "visits", "extras", "beds", "amenityBookings", "referrals"];

  static def(name) {
    const def = V2Tables.DEFS[name];
    if (!def) {
      throw new Error(`Unknown v2 table ${name}.`);
    }
    return def;
  }

  static column(field) {
    return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  }

  /** :return: A database row as {camelCase: value}. */
  static fromRow(def, row) {
    return Object.fromEntries(def.fields.map((field) => [field, row[V2Tables.column(field)] ?? null]));
  }

  // ---- Postgres ----------------------------------------------------------------------

  static async insert(db, name, row) {
    const def = V2Tables.def(name);
    const fields = def.fields.filter((field) => row[field] !== undefined);
    const values = fields.map((field) => (field === "lines" ? JSON.stringify(row[field]) : row[field]));
    const result = await db.query(`INSERT INTO ${def.table} (${fields.map(V2Tables.column).join(", ")}) VALUES (${fields.map((_, i) => `$${i + 1}`).join(", ")})
      ON CONFLICT DO NOTHING RETURNING *`, values);
    return result.rows[0] ? V2Tables.fromRow(def, result.rows[0]) : null;
  }

  static async rows(db, name, where = {}) {
    const def = V2Tables.def(name);
    const keys = Object.keys(where).filter((field) => def.fields.includes(field));
    const sql = `SELECT * FROM ${def.table}${keys.length ? ` WHERE ${keys.map((field, i) => `${V2Tables.column(field)} = $${i + 1}`).join(" AND ")}` : ""} ORDER BY ${V2Tables.column(def.fields.includes("createdAt") ? "createdAt" : def.key)} LIMIT 500`;
    return (await db.query(sql, keys.map((field) => where[field]))).rows.map((row) => V2Tables.fromRow(def, row));
  }

  static async update(db, name, key, fields) {
    const def = V2Tables.def(name);
    const names = Object.keys(fields).filter((field) => def.fields.includes(field) && field !== def.key);
    const result = await db.query(`UPDATE ${def.table} SET ${names.map((field, i) => `${V2Tables.column(field)} = $${i + 2}`).join(", ")} WHERE ${V2Tables.column(def.key)} = $1 RETURNING *`,
      [key, ...names.map((field) => (field === "lines" ? JSON.stringify(fields[field]) : fields[field]))]);
    return result.rows[0] ? V2Tables.fromRow(def, result.rows[0]) : null;
  }

  static async reset(db) {
    for (const name of V2Tables.RESET_ORDER) {
      await db.query(`DELETE FROM ${V2Tables.def(name).table}`);
    }
  }
}

/** The same three operations in memory, for MemoryRepository. */
export class MemoryTables {
  constructor() {
    this.tables = Object.fromEntries(Object.keys(V2Tables.DEFS).map((name) => [name, []]));
  }

  insert(name, row) {
    const def = V2Tables.def(name);
    if (this.tables[name].some((item) => item[def.key] === row[def.key])) {
      return null;
    }
    const stored = Object.fromEntries(def.fields.map((field) => [field, row[field] ?? null]));
    this.tables[name].push(stored);
    return structuredClone(stored);
  }

  rows(name, where = {}) {
    return structuredClone(this.tables[name].filter((row) => Object.entries(where).every(([field, value]) => row[field] === value)));
  }

  update(name, key, fields) {
    const def = V2Tables.def(name);
    const row = this.tables[name].find((item) => item[def.key] === key);
    if (!row) {
      return null;
    }
    for (const [field, value] of Object.entries(fields)) {
      if (def.fields.includes(field) && field !== def.key) {
        row[field] = value;
      }
    }
    return structuredClone(row);
  }

  reset() {
    for (const name of Object.keys(this.tables)) {
      this.tables[name] = [];
    }
  }
}
