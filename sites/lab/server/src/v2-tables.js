import { LabV2 } from "../../js/lab-v2.js";
import { V2Seed } from "./v2-seed.js";

/**
 * The lab's v2 tables (docs/care-v2.md §4 "lab"). Every statement is idempotent
 * (CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS), so it runs safely on the live DB
 * after the v1 schema, on every start.
 *
 * Names: the v1 tables `orders` (the signed orders inbox, = orders_in), `bookings`
 * (order-based site/home bookings) and `reports` (one test per row) stay as they are; the
 * v2 visit bookings and versioned reports with files are `lab_bookings` and `lab_reports`.
 */
export class V2Tables {
  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS lab_info (
      id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      name          text NOT NULL,
      address       text NOT NULL,
      city          text NOT NULL,
      lat           numeric(9, 6) NOT NULL,
      lon           numeric(9, 6) NOT NULL,
      phone         text NOT NULL,
      opening_hours jsonb NOT NULL,
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE tests ADD COLUMN IF NOT EXISTS turnaround_hours integer;
    CREATE TABLE IF NOT EXISTS slots (
      id         text PRIMARY KEY,
      starts_at  timestamptz NOT NULL UNIQUE,
      minutes    smallint NOT NULL DEFAULT 30,
      status     text NOT NULL CHECK (status IN ('open', 'held', 'booked', 'blocked')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS slots_open ON slots (starts_at) WHERE status = 'open';
    CREATE TABLE IF NOT EXISTS lab_bookings (
      code         text PRIMARY KEY CHECK (code ~ '^CPB-[A-Z0-9]{6}$'),
      slot_id      text NOT NULL REFERENCES slots (id),
      patient_id   text NOT NULL CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      order_code   text,
      tests        text[] NOT NULL,
      booked_by    text NOT NULL CHECK (booked_by IN ('patient', 'doctor')),
      requested_by text,
      note         text NOT NULL DEFAULT '',
      grant_code   text,
      status       text NOT NULL CHECK (status IN ('awaiting_patient', 'booked', 'done', 'cancelled')),
      created_at   timestamptz NOT NULL DEFAULT now(),
      updated_at   timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS lab_bookings_one_per_slot ON lab_bookings (slot_id) WHERE status <> 'cancelled';
    CREATE UNIQUE INDEX IF NOT EXISTS lab_bookings_order_once ON lab_bookings (requested_by, order_code) WHERE requested_by IS NOT NULL;
    CREATE INDEX IF NOT EXISTS lab_bookings_patient ON lab_bookings (patient_id);
    CREATE TABLE IF NOT EXISTS lab_reports (
      code         text NOT NULL,
      version      integer NOT NULL CHECK (version > 0),
      booking_code text NOT NULL REFERENCES lab_bookings (code),
      patient_id   text NOT NULL,
      tests        text[] NOT NULL,
      results      jsonb NOT NULL,
      summary      text NOT NULL,
      note         text NOT NULL DEFAULT '',
      file         bytea NOT NULL,
      mime         text NOT NULL CHECK (mime IN ('application/pdf', 'image/png', 'image/jpeg')),
      file_name    text NOT NULL,
      sha256       text NOT NULL,
      released_at  timestamptz NOT NULL,
      PRIMARY KEY (code, version)
    );
    CREATE INDEX IF NOT EXISTS lab_reports_booking ON lab_reports (booking_code);
    CREATE INDEX IF NOT EXISTS lab_reports_patient ON lab_reports (patient_id);
    CREATE TABLE IF NOT EXISTS invoices (
      code         text PRIMARY KEY,
      booking_code text NOT NULL UNIQUE REFERENCES lab_bookings (code),
      patient_id   text NOT NULL,
      lines        jsonb NOT NULL,
      total_cents  integer NOT NULL CHECK (total_cents >= 0),
      pdf          bytea NOT NULL,
      version      integer NOT NULL DEFAULT 1,
      created_at   timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id              bigserial PRIMARY KEY,
      kind            text NOT NULL CHECK (kind IN ('record_push', 'notify', 'basket_add', 'grant_request')),
      ref             text NOT NULL,
      target          text NOT NULL,
      url             text NOT NULL,
      payload         text NOT NULL,
      status          text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts        integer NOT NULL DEFAULT 0,
      last_error      text,
      next_attempt_at timestamptz,
      sent_at         timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS outbound_due ON outbound_messages (next_attempt_at) WHERE status = 'queued';
    -- Agent mesh: a verified partner's 30-minute hold on a free slot, under a non-personal REF code.
    CREATE TABLE IF NOT EXISTS slot_holds (
      slot_id text PRIMARY KEY, ref text NOT NULL CHECK (ref ~ '^REF-[A-Z0-9]{6}$'),
      held_until timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
  `;

  /**
   * Create the v2 tables, write the lab's info and turnaround hours. No patient records.
   *
   * :param client: A pg client inside the migration's lock.
   */
  static async migrate(client) {
    await client.query(V2Tables.SCHEMA);
    const info = LabV2.INFO;
    await client.query(`INSERT INTO lab_info (id, name, address, city, lat, lon, phone, opening_hours) VALUES (1, $1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET name = $1, address = $2, city = $3, lat = $4, lon = $5, phone = $6, opening_hours = $7, updated_at = now()`,
    [info.name, `${info.address} (${info.site})`, info.city, info.lat, info.lon, info.phone, JSON.stringify(LabV2.HOURS)]);
    for (const [code, hours] of Object.entries(LabV2.TURNAROUND_HOURS)) {
      await client.query("UPDATE tests SET turnaround_hours = $2 WHERE code = $1", [code, hours]);
    }
  }

  /** Store the v2 seed (skipping rows that exist when `ignore`). */
  static async seed(client, ignore) {
    const conflict = ignore ? " ON CONFLICT DO NOTHING" : "";
    const s = V2Seed.SLOT;
    await client.query(`INSERT INTO slots (id, starts_at, minutes, status) VALUES ($1, $2, $3, $4)${conflict}`, [s.id, s.startsAt, s.minutes, s.status]);
    const b = V2Seed.BOOKING;
    await client.query(`INSERT INTO lab_bookings (code, slot_id, patient_id, order_code, tests, booked_by, requested_by, note, grant_code, status, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)${conflict}`, [b.code, b.slotId, b.patientId, b.orderCode, b.tests, b.bookedBy, b.requestedBy, b.note, b.grantCode, b.status, b.createdAt]);
    const r = V2Seed.report();
    await client.query(`INSERT INTO lab_reports (code, version, booking_code, patient_id, tests, results, summary, note, file, mime, file_name, sha256, released_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)${conflict}`,
    [r.code, r.version, r.bookingCode, r.patientId, r.tests, JSON.stringify(r.results), r.summary, r.note, r.file, r.mime, r.fileName, r.sha256, r.releasedAt]);
    const inv = V2Seed.invoice();
    await client.query(`INSERT INTO invoices (code, booking_code, patient_id, lines, total_cents, pdf, version) VALUES ($1, $2, $3, $4, $5, $6, $7)${conflict}`,
      [inv.code, inv.bookingCode, inv.patientId, JSON.stringify(inv.lines), inv.totalCents, inv.pdf, inv.version]);
  }

  /** Empty the v2 records (inside reset-demo's transaction); with demo, store the seed again. */
  static async reset(client, demo = false) {
    await client.query("LOCK TABLE outbound_messages, invoices, lab_reports, lab_bookings, slots IN EXCLUSIVE MODE");
    for (const table of ["outbound_messages", "invoices", "lab_reports", "lab_bookings", "slots"]) {
      await client.query(`DELETE FROM ${table}`);
    }
    if (demo) {
      await V2Tables.seed(client, false);
    }
  }
}
