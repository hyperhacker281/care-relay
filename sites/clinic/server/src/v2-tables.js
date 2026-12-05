import { ClinicData } from "../../js/clinic-data.js";
import { ClinicV2 } from "../../js/clinic-v2.js";
import { Pins } from "./pins.js";

/**
 * The clinic's v2 tables (docs/care-v2.md §4 "clinic"). Every statement is idempotent
 * (CREATE ... IF NOT EXISTS, ADD COLUMN IF NOT EXISTS), so it runs safely on the live DB
 * after the v1 schema, on every start.
 */
export class V2Tables {
  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS clinic_info (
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
    CREATE TABLE IF NOT EXISTS specialities (
      code         text PRIMARY KEY,
      name         text NOT NULL,
      conditions   text[] NOT NULL,
      service_code text NOT NULL
    );
    CREATE TABLE IF NOT EXISTS needs (
      speciality_code text NOT NULL REFERENCES specialities (code),
      item_kind       text NOT NULL CHECK (item_kind IN ('allergy', 'condition', 'medicine', 'vaccination', 'note')),
      PRIMARY KEY (speciality_code, item_kind)
    );
    ALTER TABLE doctors ADD COLUMN IF NOT EXISTS speciality_code text REFERENCES specialities (code);
    ALTER TABLE doctors ADD COLUMN IF NOT EXISTS bio text;
    ALTER TABLE doctors ADD COLUMN IF NOT EXISTS staff_pin_hash text;
    CREATE TABLE IF NOT EXISTS slots (
      id         text PRIMARY KEY,
      doctor_id  text NOT NULL REFERENCES doctors (id),
      starts_at  timestamptz NOT NULL,
      minutes    smallint NOT NULL DEFAULT 30,
      mode       text NOT NULL CHECK (mode IN ('in-person', 'video', 'phone')),
      status     text NOT NULL CHECK (status IN ('open', 'held', 'booked', 'blocked')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (doctor_id, starts_at)
    );
    CREATE INDEX IF NOT EXISTS slots_open ON slots (starts_at) WHERE status = 'open';
    CREATE TABLE IF NOT EXISTS appointments (
      code       text PRIMARY KEY CHECK (code ~ '^APT-[A-Z0-9]{4,8}$'),
      slot_id    text NOT NULL REFERENCES slots (id),
      patient_id text NOT NULL REFERENCES patients (patient_id),
      doctor_id  text NOT NULL REFERENCES doctors (id),
      reason     text NOT NULL DEFAULT '',
      status     text NOT NULL CHECK (status IN ('booked', 'checked_in', 'done', 'cancelled', 'no_show')),
      grant_code text,
      booked_by  text NOT NULL CHECK (booked_by IN ('patient', 'doctor')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE UNIQUE INDEX IF NOT EXISTS appointments_one_per_slot ON appointments (slot_id) WHERE status <> 'cancelled';
    CREATE INDEX IF NOT EXISTS appointments_patient ON appointments (patient_id);
    CREATE INDEX IF NOT EXISTS appointments_doctor ON appointments (doctor_id);
    CREATE TABLE IF NOT EXISTS visit_notes (
      id               bigserial PRIMARY KEY,
      appointment_code text NOT NULL REFERENCES appointments (code),
      doctor_id        text NOT NULL REFERENCES doctors (id),
      summary          text NOT NULL,
      diagnosis        text NOT NULL DEFAULT '',
      version          integer NOT NULL CHECK (version > 0),
      pushed_at        timestamptz,
      created_at       timestamptz NOT NULL DEFAULT now(),
      UNIQUE (appointment_code, version)
    );
    ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS appointment_code text REFERENCES appointments (code);
    ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS mode text CHECK (mode IN ('doctor_booked', 'patient_arranges'));
    ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS lab_key text;
    ALTER TABLE lab_orders ADD COLUMN IF NOT EXISTS lab_booking_ref text;
    ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS appointment_code text REFERENCES appointments (code);
    ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
    ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS suggested_pharmacy text;
    CREATE TABLE IF NOT EXISTS referrals (
      code             text PRIMARY KEY,
      from_appointment text NOT NULL REFERENCES appointments (code),
      patient_id       text NOT NULL REFERENCES patients (patient_id),
      to_key           text NOT NULL,
      speciality       text NOT NULL,
      urgency          text NOT NULL CHECK (urgency IN ('routine', 'soon', 'urgent')),
      note             text NOT NULL,
      status           text NOT NULL,
      created_at       timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS invoices (
      code             text PRIMARY KEY,
      appointment_code text NOT NULL UNIQUE REFERENCES appointments (code),
      patient_id       text NOT NULL REFERENCES patients (patient_id),
      lines            jsonb NOT NULL,
      total_cents      integer NOT NULL CHECK (total_cents >= 0),
      pdf              bytea NOT NULL,
      version          integer NOT NULL DEFAULT 1,
      created_at       timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS blood_requests (
      code             text PRIMARY KEY,
      patient_id       text NOT NULL REFERENCES patients (patient_id),
      doctor_id        text NOT NULL REFERENCES doctors (id),
      appointment_code text REFERENCES appointments (code),
      blood_group      text NOT NULL,
      component        text NOT NULL,
      units            integer NOT NULL CHECK (units BETWEEN 1 AND 20),
      urgency          text NOT NULL CHECK (urgency IN ('normal', 'emergency')),
      status           text NOT NULL,
      created_at       timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE outbound_messages DROP CONSTRAINT IF EXISTS outbound_messages_kind_check;
    ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_kind_check CHECK (kind IN
      ('prescription', 'lab_order', 'claim', 'record_push', 'notify', 'basket_add', 'grant_request', 'referral', 'blood_request'));
    -- Agent mesh: a verified partner's 30-minute hold on a free slot, under a non-personal REF code.
    CREATE TABLE IF NOT EXISTS slot_holds (
      slot_id text PRIMARY KEY, ref text NOT NULL CHECK (ref ~ '^REF-[A-Z0-9]{6}$'),
      held_until timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    );
  `;

  /**
   * Create the v2 tables and fill the reference data (clinic info, specialities, needs,
   * doctors' speciality and bio, demo PIN hashes where none is set).
   *
   * :param client: A pg client inside the migration's lock.
   */
  static async migrate(client) {
    await client.query(V2Tables.SCHEMA);
    const info = ClinicV2.INFO;
    await client.query(`INSERT INTO clinic_info (id, name, address, city, lat, lon, phone, opening_hours) VALUES (1, $1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET name = $1, address = $2, city = $3, lat = $4, lon = $5, phone = $6, opening_hours = $7, updated_at = now()`,
    [info.name, info.address, info.city, info.lat, info.lon, info.phone, JSON.stringify(ClinicData.OPENING_HOURS)]);
    for (const item of ClinicV2.SPECIALITIES) {
      await client.query(`INSERT INTO specialities (code, name, conditions, service_code) VALUES ($1, $2, $3, $4)
        ON CONFLICT (code) DO UPDATE SET name = $2, conditions = $3, service_code = $4`, [item.code, item.name, item.conditions, item.serviceCode]);
      await client.query("DELETE FROM needs WHERE speciality_code = $1 AND NOT (item_kind = ANY($2))", [item.code, item.needs]);
      for (const kind of item.needs) {
        await client.query("INSERT INTO needs (speciality_code, item_kind) VALUES ($1, $2) ON CONFLICT DO NOTHING", [item.code, kind]);
      }
    }
    const doctorPins = JSON.parse(process.env.CARERELAY_DOCTOR_PINS || "{}");
    for (const doctor of ClinicData.DOCTORS) {
      await client.query("UPDATE doctors SET speciality_code = $2, bio = $3 WHERE id = $1", [doctor.id, doctor.speciality, doctor.bio]);
      const pin = doctorPins[doctor.id];
      if (typeof pin === "string" && /^[0-9]{6,12}$/.test(pin)) {
        await client.query("UPDATE doctors SET staff_pin_hash = $2 WHERE id = $1", [doctor.id, Pins.hash(pin)]);
      }
    }
  }
}
