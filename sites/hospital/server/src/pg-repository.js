import pg from "pg";
import { HospitalData } from "../../js/hospital-data.js";
import { V2Tables } from "./v2-tables.js";

/**
 * The hospital's own Postgres database. Only this site's API uses it.
 *
 * Public tables: departments, specialists, wards (beds by state), er_status, amenities,
 * insurers, slots. Private tables: patient_registrations, appointments, claims (the
 * claims sent log, also the outbox) and blood_requests (also the donor outbox).
 */
export class PgRepository {
  static MIGRATION_LOCK = 4227002;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS departments (
      id text PRIMARY KEY, name text NOT NULL, location text NOT NULL, about text NOT NULL,
      bookable boolean NOT NULL, sort smallint NOT NULL
    );
    CREATE TABLE IF NOT EXISTS specialists (
      id text PRIMARY KEY, name text NOT NULL, department_id text NOT NULL REFERENCES departments(id),
      languages text[] NOT NULL, clinic_days text[] NOT NULL, sort smallint NOT NULL
    );
    CREATE TABLE IF NOT EXISTS wards (
      id text PRIMARY KEY, name text NOT NULL,
      bed_type text NOT NULL CHECK (bed_type IN ('general', 'maternity', 'paediatric', 'icu', 'isolation')),
      department_id text NOT NULL REFERENCES departments(id),
      beds_total integer NOT NULL CHECK (beds_total >= 0),
      beds_occupied integer NOT NULL CHECK (beds_occupied >= 0),
      beds_cleaning integer NOT NULL CHECK (beds_cleaning >= 0),
      visiting_hours text NOT NULL, sort smallint NOT NULL,
      CHECK (beds_occupied + beds_cleaning <= beds_total)
    );
    CREATE TABLE IF NOT EXISTS er_status (
      id smallint PRIMARY KEY CHECK (id = 1),
      wait_minutes integer NOT NULL CHECK (wait_minutes >= 0),
      patients_waiting integer NOT NULL CHECK (patients_waiting >= 0),
      updated_at timestamptz
    );
    CREATE TABLE IF NOT EXISTS amenities (
      key text PRIMARY KEY, name text NOT NULL, summary text NOT NULL, data jsonb NOT NULL, sort smallint NOT NULL
    );
    CREATE TABLE IF NOT EXISTS insurers (
      key text PRIMARY KEY, name text NOT NULL, plans text[] NOT NULL, direct_billing boolean NOT NULL
    );
    CREATE TABLE IF NOT EXISTS patient_registrations (
      patient_id text PRIMARY KEY, insurer_key text REFERENCES insurers(key), plan text,
      member_number text, guardian_id text
    );
    CREATE TABLE IF NOT EXISTS slots (
      id text PRIMARY KEY, specialist_id text NOT NULL REFERENCES specialists(id),
      department_id text NOT NULL REFERENCES departments(id),
      slot_date date NOT NULL, start_time text NOT NULL, minutes smallint NOT NULL
    );
    CREATE INDEX IF NOT EXISTS slots_by_department_date ON slots (department_id, slot_date);
    CREATE TABLE IF NOT EXISTS appointments (
      id text PRIMARY KEY, patient_id text NOT NULL, slot_id text NOT NULL REFERENCES slots(id),
      status text NOT NULL CHECK (status IN ('booked', 'completed', 'cancelled')),
      booked_by text NOT NULL, claims_consent boolean NOT NULL,
      created_at timestamptz NOT NULL, completed_at timestamptz, cancelled_at timestamptz, claim_note text
    );
    CREATE UNIQUE INDEX IF NOT EXISTS appointments_one_per_slot ON appointments (slot_id) WHERE status <> 'cancelled';
    CREATE INDEX IF NOT EXISTS appointments_by_patient ON appointments (patient_id);
    CREATE TABLE IF NOT EXISTS claims (
      code text PRIMARY KEY, appointment_id text NOT NULL UNIQUE REFERENCES appointments(id),
      patient_id text NOT NULL, insurer_key text NOT NULL REFERENCES insurers(key), member_number text NOT NULL,
      services jsonb NOT NULL, total_cents integer NOT NULL CHECK (total_cents >= 0), service_date date NOT NULL,
      payload text NOT NULL,
      status text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts integer NOT NULL DEFAULT 0, last_error text, next_attempt_at timestamptz, sent_at timestamptz,
      created_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blood_requests (
      ref text PRIMARY KEY, blood_group text NOT NULL, component text NOT NULL,
      units integer NOT NULL CHECK (units BETWEEN 1 AND 20),
      urgency text NOT NULL CHECK (urgency IN ('emergency', 'urgent', 'routine')),
      ward_id text REFERENCES wards(id), needed_by timestamptz NOT NULL,
      donors_status text NOT NULL CHECK (donors_status IN ('not_needed', 'queued', 'sent', 'failed')),
      payload text, attempts integer NOT NULL DEFAULT 0, last_error text, next_attempt_at timestamptz,
      sent_at timestamptz, created_at timestamptz NOT NULL
    );
  `;

  /** The appointment columns, joined with slot and claim, in the shape the service reads. */
  static APPOINTMENT_SELECT = `
    SELECT a.id, a.patient_id AS "patientId", a.slot_id AS "slotId", a.status, a.booked_by AS "bookedBy",
           a.claims_consent AS "claimsConsent", a.created_at AS "createdAt", a.completed_at AS "completedAt",
           a.cancelled_at AS "cancelledAt", a.claim_note AS "claimNote",
           to_char(s.slot_date, 'YYYY-MM-DD') AS date, s.start_time AS time,
           s.specialist_id AS "specialistId", s.department_id AS "departmentId",
           c.code AS "claimCode", c.status AS "claimStatus", c.total_cents AS "claimTotalCents"
      FROM appointments a JOIN slots s ON s.id = a.slot_id LEFT JOIN claims c ON c.appointment_id = a.id`;

  static CLAIM_SELECT = `
    SELECT code, appointment_id AS "appointmentId", patient_id AS "patientId", insurer_key AS "insurerKey",
           member_number AS "memberNumber", services, total_cents AS "totalCents",
           to_char(service_date, 'YYYY-MM-DD') AS "serviceDate", payload, status, attempts,
           last_error AS "lastError", next_attempt_at AS "nextAttemptAt", sent_at AS "sentAt", created_at AS "createdAt"
      FROM claims`;

  static BLOOD_SELECT = `
    SELECT ref, blood_group AS "bloodGroup", component, units, urgency, ward_id AS "wardId",
           needed_by AS "neededBy", donors_status AS "donorsStatus", payload, attempts,
           last_error AS "lastError", next_attempt_at AS "nextAttemptAt", sent_at AS "sentAt", created_at AS "createdAt"
      FROM blood_requests`;

  /**
   * :param config: pg Pool settings.
   */
  constructor(config) {
    // Dates come back as text (to_char), timestamps as ISO strings.
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * :param row: A row with Date values.
   * :return: The row with timestamps as ISO strings.
   */
  static iso(row) {
    for (const [key, value] of Object.entries(row)) {
      if (value instanceof Date) {
        row[key] = value.toISOString();
      }
    }
    return row;
  }

  /**
   * Create the tables and seed the organisation's fixed data, once. Safe on every start.
   * Patient data (registrations, appointments) only comes with demo/load.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      await client.query(V2Tables.SCHEMA);
      const seed = async (sql, rows) => {
        for (const row of rows) {
          await client.query(sql, row);
        }
      };
      await seed("INSERT INTO departments VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        HospitalData.DEPARTMENTS.map((d, i) => [d.id, d.name, d.location, d.about, d.bookable, i]));
      await seed("INSERT INTO specialists VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        HospitalData.SPECIALISTS.map((s, i) => [s.id, s.name, s.departmentId, s.languages, s.clinicDays, i]));
      await seed("INSERT INTO wards VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING",
        HospitalData.WARDS.map((w, i) => [w.id, w.name, w.type, w.departmentId, w.total, w.occupied, w.cleaning, w.visiting, i]));
      await client.query("INSERT INTO er_status VALUES (1, $1, $2, NULL) ON CONFLICT DO NOTHING", [HospitalData.ER_SEED.waitMinutes, HospitalData.ER_SEED.patientsWaiting]);
      await seed("INSERT INTO amenities VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
        HospitalData.AMENITIES.map((a, i) => [a.key, a.name, a.summary, JSON.stringify(a.data), i]));
      await seed("INSERT INTO insurers VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
        HospitalData.INSURERS.map((x) => [x.key, x.name, x.plans, x.directBilling]));
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  async v2Insert(name, row) {
    return V2Tables.insert(this.pool, name, row);
  }

  async v2Rows(name, where) {
    return V2Tables.rows(this.pool, name, where);
  }

  async v2Update(name, key, fields) {
    return V2Tables.update(this.pool, name, key, fields);
  }

  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  async snapshot() {
    const [departments, specialists, wards, er, amenities, insurers] = await Promise.all([
      this.pool.query("SELECT id, name, location, about, bookable FROM departments ORDER BY sort"),
      this.pool.query(`SELECT id, name, department_id AS "departmentId", languages, clinic_days AS "clinicDays" FROM specialists ORDER BY sort`),
      this.pool.query(`SELECT id, name, bed_type AS type, department_id AS "departmentId", beds_total AS total,
                              beds_occupied AS occupied, beds_cleaning AS cleaning, visiting_hours AS visiting FROM wards ORDER BY sort`),
      this.pool.query(`SELECT wait_minutes AS "waitMinutes", patients_waiting AS "patientsWaiting", updated_at AS "updatedAt" FROM er_status WHERE id = 1`),
      this.pool.query("SELECT key, name, summary, data FROM amenities ORDER BY sort"),
      this.pool.query(`SELECT key, name, plans, direct_billing AS "directBilling" FROM insurers ORDER BY name`),
    ]);
    return {
      departments: departments.rows,
      specialists: specialists.rows,
      wards: wards.rows,
      er: PgRepository.iso(er.rows[0]),
      amenities: amenities.rows,
      insurers: insurers.rows,
    };
  }

  async ensureSlots(rows) {
    await PgRepository.insertSlots(this.pool, rows);
  }

  /**
   * :param db: The pool or a client inside a transaction.
   * :param rows: Slot rows from HospitalRules.slotRows().
   */
  static async insertSlots(db, rows) {
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const values = [];
      const params = [];
      chunk.forEach((row, n) => {
        values.push(`($${n * 6 + 1},$${n * 6 + 2},$${n * 6 + 3},$${n * 6 + 4},$${n * 6 + 5},$${n * 6 + 6})`);
        params.push(row.id, row.specialistId, row.departmentId, row.date, row.time, row.minutes);
      });
      await db.query(`INSERT INTO slots VALUES ${values.join(",")} ON CONFLICT DO NOTHING`, params);
    }
  }

  /**
   * Put this site's own tables back to the demo's start in one transaction: clear the
   * outbox (claims, blood requests) and appointments, recreate the slots, restore wards,
   * the ER wait and amenities, and store the seeded appointments.
   *
   * :param slots: Slot rows to recreate.
   * :param appointments: Seeded appointment records (none for the clean default).
   * :param demo: True to add the demo patients' registrations.
   */
  async resetDemo(slots, appointments, demo = false) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE appointments, claims, blood_requests IN EXCLUSIVE MODE");
      await V2Tables.reset(client);
      await client.query("DELETE FROM claims");
      await client.query("DELETE FROM blood_requests");
      await client.query("DELETE FROM appointments");
      await client.query("DELETE FROM patient_registrations");
      if (demo) {
        for (const p of HospitalData.PATIENTS) {
          await client.query("INSERT INTO patient_registrations VALUES ($1,$2,$3,$4,$5)", [p.patientId, p.insurerKey, p.plan, p.memberNumber, p.guardianId]);
        }
      }
      await client.query("DELETE FROM slots");
      await PgRepository.insertSlots(client, slots);
      for (const ward of HospitalData.WARDS) {
        await client.query("UPDATE wards SET beds_total = $2, beds_occupied = $3, beds_cleaning = $4, visiting_hours = $5 WHERE id = $1",
          [ward.id, ward.total, ward.occupied, ward.cleaning, ward.visiting]);
      }
      await client.query("UPDATE er_status SET wait_minutes = $1, patients_waiting = $2, updated_at = NULL WHERE id = 1",
        [HospitalData.ER_SEED.waitMinutes, HospitalData.ER_SEED.patientsWaiting]);
      for (const amenity of HospitalData.AMENITIES) {
        await client.query("UPDATE amenities SET data = $2 WHERE key = $1", [amenity.key, JSON.stringify(amenity.data)]);
      }
      for (const record of appointments) {
        await client.query(
          `INSERT INTO appointments (id, patient_id, slot_id, status, booked_by, claims_consent, created_at)
           VALUES ($1,$2,$3,'booked',$4,$5,$6)`,
          [record.id, record.patientId, record.slotId, record.bookedBy, record.claimsConsent, record.createdAt],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async countAppointments() {
    const result = await this.pool.query("SELECT count(*)::int AS n FROM appointments");
    return result.rows[0].n;
  }

  static SLOT_SELECT = `SELECT s.id, s.specialist_id AS "specialistId", s.department_id AS "departmentId",
    to_char(s.slot_date, 'YYYY-MM-DD') AS date, s.start_time AS time, s.minutes FROM slots s`;

  async freeSlots(from, to) {
    const result = await this.pool.query(`${PgRepository.SLOT_SELECT}
      WHERE s.slot_date BETWEEN $1 AND $2
        AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status <> 'cancelled')`, [from, to]);
    return result.rows;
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
    const result = await this.pool.query(`${PgRepository.SLOT_SELECT} WHERE s.id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  static REGISTRATION_SELECT = `SELECT patient_id AS "patientId", insurer_key AS "insurerKey", plan,
    member_number AS "memberNumber", guardian_id AS "guardianId" FROM patient_registrations`;

  async registration(patientId) {
    const result = await this.pool.query(`${PgRepository.REGISTRATION_SELECT} WHERE patient_id = $1`, [patientId]);
    return result.rows[0] ?? null;
  }

  async dependantsOf(patientId) {
    const result = await this.pool.query(`${PgRepository.REGISTRATION_SELECT} WHERE guardian_id = $1`, [patientId]);
    return result.rows;
  }

  async activeAppointments(patientId) {
    const result = await this.pool.query(`${PgRepository.APPOINTMENT_SELECT} WHERE a.patient_id = $1 AND a.status = 'booked'`, [patientId]);
    return result.rows.map(PgRepository.iso);
  }

  async createAppointment(record) {
    try {
      await this.pool.query(
        `INSERT INTO appointments (id, patient_id, slot_id, status, booked_by, claims_consent, created_at)
         VALUES ($1, $2, $3, 'booked', $4, $5, $6)`,
        [record.id, record.patientId, record.slotId, record.bookedBy, record.claimsConsent, record.createdAt],
      );
      return true;
    } catch (error) {
      if (error.code === "23505") {
        return false;
      }
      throw error;
    }
  }

  async appointment(id) {
    const result = await this.pool.query(`${PgRepository.APPOINTMENT_SELECT} WHERE a.id = $1`, [id]);
    return result.rows[0] ? PgRepository.iso(result.rows[0]) : null;
  }

  async appointmentsFor(patientIds) {
    const result = await this.pool.query(`${PgRepository.APPOINTMENT_SELECT} WHERE a.patient_id = ANY($1) ORDER BY s.slot_date, s.start_time`, [patientIds]);
    return result.rows.map(PgRepository.iso);
  }

  async cancelAppointment(id, at) {
    const result = await this.pool.query("UPDATE appointments SET status = 'cancelled', cancelled_at = $2 WHERE id = $1 AND status = 'booked'", [id, at]);
    return result.rowCount === 1;
  }

  async completeAppointment(id, at, claim, claimNote) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const done = await client.query(
        "UPDATE appointments SET status = 'completed', completed_at = $2, claim_note = $3 WHERE id = $1 AND status = 'booked'",
        [id, at, claimNote],
      );
      if (done.rowCount !== 1) {
        await client.query("ROLLBACK");
        return false;
      }
      if (claim) {
        await client.query(
          `INSERT INTO claims (code, appointment_id, patient_id, insurer_key, member_number, services, total_cents,
                               service_date, payload, status, attempts, next_attempt_at, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',0,$10,$10)`,
          [claim.code, claim.appointmentId, claim.patientId, claim.insurerKey, claim.memberNumber,
            JSON.stringify(claim.services), claim.totalCents, claim.serviceDate, claim.payload, claim.createdAt],
        );
      }
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async claim(code) {
    const result = await this.pool.query(`${PgRepository.CLAIM_SELECT} WHERE code = $1`, [code]);
    return result.rows[0] ? PgRepository.iso(result.rows[0]) : null;
  }

  async createBloodRequest(record) {
    await this.pool.query(
      `INSERT INTO blood_requests (ref, blood_group, component, units, urgency, ward_id, needed_by, donors_status,
                                   payload, attempts, next_attempt_at, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$10)`,
      [record.ref, record.bloodGroup, record.component, record.units, record.urgency, record.wardId,
        record.neededBy, record.donorsStatus, record.payload, record.createdAt],
    );
  }

  async bloodRequest(ref) {
    const result = await this.pool.query(`${PgRepository.BLOOD_SELECT} WHERE ref = $1`, [ref]);
    return result.rows[0] ? PgRepository.iso(result.rows[0]) : null;
  }

  async staffOverview() {
    const [appointments, claims, blood] = await Promise.all([
      this.pool.query(`${PgRepository.APPOINTMENT_SELECT} WHERE a.status <> 'cancelled' AND s.slot_date >= current_date - 30
        ORDER BY s.slot_date, s.start_time LIMIT 100`),
      this.pool.query(`${PgRepository.CLAIM_SELECT} ORDER BY created_at DESC LIMIT 50`),
      this.pool.query(`${PgRepository.BLOOD_SELECT} ORDER BY created_at DESC LIMIT 50`),
    ]);
    return {
      appointments: appointments.rows.map(PgRepository.iso),
      claims: claims.rows.map(PgRepository.iso),
      bloodRequests: blood.rows.map(PgRepository.iso),
    };
  }

  async dueMessages(nowIso) {
    const [claims, blood] = await Promise.all([
      this.pool.query("SELECT code AS key, payload, attempts FROM claims WHERE status = 'queued' AND next_attempt_at <= $1 LIMIT 50", [nowIso]),
      this.pool.query("SELECT ref AS key, payload, attempts FROM blood_requests WHERE donors_status = 'queued' AND next_attempt_at <= $1 LIMIT 50", [nowIso]),
    ]);
    return [
      ...claims.rows.map((row) => ({kind: "claim", ...row})),
      ...blood.rows.map((row) => ({kind: "donors", ...row})),
    ];
  }

  async recordDelivery(kind, key, update) {
    const sql = kind === "claim"
      ? "UPDATE claims SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE code = $1"
      : "UPDATE blood_requests SET donors_status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE ref = $1";
    await this.pool.query(sql, [key, update.status, update.attempts, update.lastError, update.nextAttemptAt, update.sentAt]);
  }

  async updateEr(er, at) {
    await this.pool.query("UPDATE er_status SET wait_minutes = $1, patients_waiting = $2, updated_at = $3 WHERE id = 1", [er.waitMinutes, er.patientsWaiting, at]);
  }

  async updateWard(id, beds) {
    await this.pool.query("UPDATE wards SET beds_occupied = $2, beds_cleaning = $3 WHERE id = $1", [id, beds.occupied, beds.cleaning]);
  }
}
