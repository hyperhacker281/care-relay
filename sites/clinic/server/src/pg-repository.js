import pg from "pg";
import { ClinicData } from "../../js/clinic-data.js";
import { ClinicRules } from "../../js/clinic-rules.js";
import { V2Tables } from "./v2-tables.js";

// Dates stay YYYY-MM-DD text; timestamps become ISO strings, as in the memory repository.
pg.types.setTypeParser(1082, (value) => value);
pg.types.setTypeParser(1184, (value) => new Date(value).toISOString());

/**
 * The clinic's own Postgres database. Only this site's API uses it.
 *
 * Tables: patients (the clinic's register), doctors, doctor_sessions (weekly slots by
 * type), visits, prescriptions, prescription_items, lab_orders, repeat_requests and
 * outbound_messages (the signed-message outbox and log).
 */
export class PgRepository {
  static MIGRATION_LOCK = 4227003;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS patients (
      patient_id    text PRIMARY KEY CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      name          text NOT NULL,
      birth_date    date NOT NULL,
      guardian_id   text REFERENCES patients (patient_id),
      insurer_plan  text,
      member_number text
    );
    CREATE TABLE IF NOT EXISTS doctors (
      id        text PRIMARY KEY,
      name      text NOT NULL,
      role      text NOT NULL CHECK (role IN ('GP', 'Nurse practitioner')),
      languages text[] NOT NULL,
      days      smallint[] NOT NULL,
      interests text[] NOT NULL
    );
    CREATE TABLE IF NOT EXISTS doctor_sessions (
      doctor_id text     NOT NULL REFERENCES doctors (id),
      weekday   smallint NOT NULL CHECK (weekday BETWEEN 1 AND 6),
      slot_time text     NOT NULL CHECK (slot_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
      type      text     NOT NULL CHECK (type IN ('in-person', 'video', 'phone')),
      PRIMARY KEY (doctor_id, weekday, slot_time)
    );
    CREATE TABLE IF NOT EXISTS visits (
      id             text PRIMARY KEY,
      patient_id     text NOT NULL REFERENCES patients (patient_id),
      doctor_id      text NOT NULL REFERENCES doctors (id),
      visit_date     date NOT NULL,
      visit_time     text NOT NULL,
      type           text NOT NULL CHECK (type IN ('in-person', 'video', 'phone')),
      reason         text NOT NULL,
      status         text NOT NULL CHECK (status IN ('booked', 'completed', 'cancelled')),
      patient_notes  text NOT NULL DEFAULT '',
      claims_consent boolean NOT NULL DEFAULT false,
      claim_code     text UNIQUE,
      booked_at      timestamptz NOT NULL DEFAULT now(),
      completed_at   timestamptz
    );
    CREATE UNIQUE INDEX IF NOT EXISTS visits_one_per_slot ON visits (visit_date, visit_time, doctor_id) WHERE status <> 'cancelled';
    CREATE INDEX IF NOT EXISTS visits_patient ON visits (patient_id);
    CREATE TABLE IF NOT EXISTS prescriptions (
      code          text PRIMARY KEY CHECK (code ~ '^WS-RX-[A-Z0-9]{4,8}$'),
      patient_id    text NOT NULL REFERENCES patients (patient_id),
      prescriber_id text NOT NULL REFERENCES doctors (id),
      visit_id      text REFERENCES visits (id),
      issued        date NOT NULL,
      valid_until   date NOT NULL,
      status        text NOT NULL CHECK (status IN ('issued', 'sent', 'dispensed')),
      sent_to       text CHECK (sent_to IN ('pharmacy-linden', 'pharmacy-harbour', 'pharmacy-oakfield')),
      sent_at       timestamptz,
      CHECK ((status = 'issued') = (sent_to IS NULL))
    );
    CREATE INDEX IF NOT EXISTS prescriptions_patient ON prescriptions (patient_id);
    CREATE TABLE IF NOT EXISTS prescription_items (
      rx_code  text     NOT NULL REFERENCES prescriptions (code),
      line     smallint NOT NULL,
      name     text     NOT NULL,
      strength text     NOT NULL,
      form     text     NOT NULL,
      quantity integer  NOT NULL CHECK (quantity > 0),
      dosage   text     NOT NULL,
      PRIMARY KEY (rx_code, line)
    );
    CREATE TABLE IF NOT EXISTS lab_orders (
      code           text PRIMARY KEY,
      patient_id     text NOT NULL REFERENCES patients (patient_id),
      ordered_by_id  text NOT NULL REFERENCES doctors (id),
      visit_id       text REFERENCES visits (id),
      tests          text[] NOT NULL,
      clinical_note  text NOT NULL DEFAULT '',
      created        date NOT NULL,
      status         text NOT NULL CHECK (status IN ('ordered', 'sent')),
      sent_to        text CHECK (sent_to IN ('lab')),
      sent_at        timestamptz
    );
    CREATE INDEX IF NOT EXISTS lab_orders_patient ON lab_orders (patient_id);
    CREATE TABLE IF NOT EXISTS repeat_requests (
      id                text PRIMARY KEY,
      patient_id        text NOT NULL REFERENCES patients (patient_id),
      medicine          text NOT NULL,
      note              text NOT NULL DEFAULT '',
      from_prescription text REFERENCES prescriptions (code),
      status            text NOT NULL CHECK (status IN ('received', 'approved', 'declined')),
      created           timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id              bigserial PRIMARY KEY,
      kind            text NOT NULL CHECK (kind IN ('prescription', 'lab_order', 'claim')),
      ref             text NOT NULL,
      target          text NOT NULL,
      url             text NOT NULL,
      payload         text NOT NULL,
      status          text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts        integer NOT NULL DEFAULT 0,
      last_error      text,
      next_attempt_at timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now(),
      sent_at         timestamptz,
      UNIQUE (kind, ref)
    );
    CREATE INDEX IF NOT EXISTS outbound_due ON outbound_messages (next_attempt_at) WHERE status = 'queued';
  `;

  static VISIT_COLUMNS = `id, patient_id, doctor_id, visit_date, visit_time, type, reason, status, patient_notes, claims_consent, claim_code`;

  static MESSAGE_COLUMNS = `id, kind, ref, target, url, payload, status, attempts, last_error, next_attempt_at, created_at, sent_at`;

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * Create the tables and seed the clinic's own data (doctors, sessions), once. Safe to
   * run on every start. An empty register gets the clean default (one patient, CR-1001,
   * with no plan); patient records only come with demo/load.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      await client.query("BEGIN");
      const insert = (sql, values) => client.query(`${sql} ON CONFLICT DO NOTHING`, values);
      if (!(await client.query("SELECT 1 FROM patients LIMIT 1")).rowCount) {
        await PgRepository.insertPatients(insert, false);
      }
      for (const d of ClinicData.DOCTORS) {
        await insert("INSERT INTO doctors (id, name, role, languages, days, interests) VALUES ($1, $2, $3, $4, $5, $6)",
          [d.id, d.name, d.role, d.languages, d.days, d.interests]);
      }
      for (const s of ClinicRules.sessions()) {
        await insert("INSERT INTO doctor_sessions (doctor_id, weekday, slot_time, type) VALUES ($1, $2, $3, $4)", [s.doctorId, s.weekday, s.time, s.type]);
      }
      await client.query("COMMIT");
      await V2Tables.migrate(client);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /**
   * :param demo: True for the four demo patients with their plans, false for the clean
   *   default (CR-1001 only, no plan).
   * :return: The patient register rows, guardians first.
   */
  static patients(demo) {
    const all = [...ClinicData.SEED_PATIENTS].sort((a, b) => Number(Boolean(a.guardianId)) - Number(Boolean(b.guardianId)));
    return demo ? structuredClone(all) : all.filter((p) => p.patientId === "CR-1001").map((p) => ({...p, insurerPlan: null, memberNumber: null}));
  }

  /**
   * :param insert: (sql, values) => promise.
   * :param demo: As for patients().
   */
  static async insertPatients(insert, demo) {
    for (const p of PgRepository.patients(demo)) {
      await insert("INSERT INTO patients (patient_id, name, birth_date, guardian_id, insurer_plan, member_number) VALUES ($1, $2, $3, $4, $5, $6)",
        [p.patientId, p.name, p.birthDate, p.guardianId, p.insurerPlan, p.memberNumber]);
    }
  }

  /**
   * Insert the demo's seeded visits, prescriptions (with items), lab orders and repeat
   * requests.
   *
   * :param insert: (sql, values) => promise, on a client inside a transaction.
   */
  static async insertSeedRecords(insert) {
    for (const v of ClinicData.SEED_VISITS) {
      await insert(`INSERT INTO visits (${PgRepository.VISIT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [v.id, v.patientId, v.doctorId, v.date, v.time, v.type, v.reason, v.status, v.patientNotes, v.claimsConsent, v.claimCode]);
    }
    for (const rx of ClinicData.SEED_PRESCRIPTIONS) {
      await insert("INSERT INTO prescriptions (code, patient_id, prescriber_id, visit_id, issued, valid_until, status, sent_to, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [rx.code, rx.patientId, rx.prescriberId, rx.visitId, rx.issued, rx.validUntil, rx.status, rx.sentTo, rx.sentAt]);
      for (const [index, m] of rx.medicines.entries()) {
        await insert("INSERT INTO prescription_items (rx_code, line, name, strength, form, quantity, dosage) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [rx.code, index + 1, m.name, m.strength, m.form, m.quantity, m.dosage]);
      }
    }
    for (const o of ClinicData.SEED_LAB_ORDERS) {
      await insert("INSERT INTO lab_orders (code, patient_id, ordered_by_id, visit_id, tests, clinical_note, created, status, sent_to, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        [o.code, o.patientId, o.orderedById, o.visitId, o.tests, o.clinicalNote, o.created, o.status, o.sentTo, o.sentAt]);
    }
    for (const r of ClinicData.SEED_REPEAT_REQUESTS) {
      await insert("INSERT INTO repeat_requests (id, patient_id, medicine, note, from_prescription, status, created) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [r.id, r.patientId, r.medicine, r.note, r.fromPrescription, r.status, r.created]);
    }
  }

  /**
   * Put this site's own records back to a clean start in one transaction: clear the
   * outbound log, repeat requests, lab orders, prescriptions, visits and the v2 records,
   * and reset the patient register. With demo, store the seeded patients and records.
   * Doctors and sessions are left as they are.
   *
   * :param options: {demo}: true for the patient demo data, false (default) for none.
   */
  async resetDemo({demo = false} = {}) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("LOCK TABLE patients, visits, prescriptions, prescription_items, lab_orders, repeat_requests, outbound_messages, blood_requests, invoices, referrals, visit_notes, appointments, slots IN EXCLUSIVE MODE");
      for (const table of ["outbound_messages", "repeat_requests", "prescription_items", "prescriptions", "lab_orders", "visits", "blood_requests", "invoices", "referrals", "visit_notes", "appointments", "slots"]) {
        await client.query(`DELETE FROM ${table}`);
      }
      await client.query("DELETE FROM patients WHERE guardian_id IS NOT NULL");
      await client.query("DELETE FROM patients");
      const insert = (sql, values) => client.query(sql, values);
      await PgRepository.insertPatients(insert, demo);
      if (demo) {
        await PgRepository.insertSeedRecords(insert);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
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

  static visitRow(row) {
    return {
      id: row.id, patientId: row.patient_id, doctorId: row.doctor_id, date: row.visit_date, time: row.visit_time,
      type: row.type, reason: row.reason, status: row.status, patientNotes: row.patient_notes,
      claimsConsent: row.claims_consent, claimCode: row.claim_code,
    };
  }

  static messageRow(row) {
    return {
      id: Number(row.id), kind: row.kind, ref: row.ref, target: row.target, url: row.url, payload: row.payload,
      status: row.status, attempts: row.attempts, lastError: row.last_error, nextAttemptAt: row.next_attempt_at,
      createdAt: row.created_at, sentAt: row.sent_at,
    };
  }

  async takenSlots(date) {
    const result = await this.pool.query("SELECT visit_date, visit_time, doctor_id FROM visits WHERE visit_date = $1 AND status <> 'cancelled'", [date]);
    // v2 slots booked or held count as taken for the older visit booking too.
    const v2 = await this.pool.query("SELECT id FROM slots WHERE status <> 'open' AND starts_at >= ($1::date::timestamp AT TIME ZONE 'UTC') AND starts_at < (($1::date + 1)::timestamp AT TIME ZONE 'UTC')", [date]);
    return [...result.rows.map((row) => ClinicRules.slotId(row.visit_date, row.visit_time, row.doctor_id)), ...v2.rows.map((row) => row.id)];
  }

  async patient(id) {
    const result = await this.pool.query("SELECT * FROM patients WHERE patient_id = $1", [id]);
    const row = result.rows[0];
    return row ? {patientId: row.patient_id, name: row.name, birthDate: row.birth_date, guardianId: row.guardian_id, insurerPlan: row.insurer_plan, memberNumber: row.member_number} : null;
  }

  async dependants(guardianId) {
    const result = await this.pool.query("SELECT patient_id FROM patients WHERE guardian_id = $1", [guardianId]);
    return result.rows.map((row) => row.patient_id);
  }

  async insertVisit(v) {
    try {
      await this.pool.query(`INSERT INTO visits (${PgRepository.VISIT_COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [v.id, v.patientId, v.doctorId, v.date, v.time, v.type, v.reason, v.status, v.patientNotes, v.claimsConsent, v.claimCode]);
      return {ok: true};
    } catch (error) {
      if (error.code === "23505") {
        return {ok: false};
      }
      throw error;
    }
  }

  async visit(id) {
    const result = await this.pool.query(`SELECT ${PgRepository.VISIT_COLUMNS} FROM visits WHERE id = $1`, [id]);
    return result.rows[0] ? PgRepository.visitRow(result.rows[0]) : null;
  }

  /**
   * Read prescriptions with their medicines.
   *
   * :param where: SQL condition on prescriptions p.
   * :param values: Its values.
   * :return: A promise of the prescriptions.
   */
  async readPrescriptions(where, values) {
    const result = await this.pool.query(`SELECT p.*, coalesce(json_agg(json_build_object('name', i.name, 'strength', i.strength, 'form', i.form, 'quantity', i.quantity, 'dosage', i.dosage) ORDER BY i.line) FILTER (WHERE i.rx_code IS NOT NULL), '[]') AS medicines
      FROM prescriptions p LEFT JOIN prescription_items i ON i.rx_code = p.code WHERE ${where} GROUP BY p.code`, values);
    return result.rows.map((row) => ({
      code: row.code, patientId: row.patient_id, prescriberId: row.prescriber_id, visitId: row.visit_id, issued: row.issued,
      validUntil: row.valid_until, status: row.status, sentTo: row.sent_to, sentAt: row.sent_at, medicines: row.medicines,
      appointmentCode: row.appointment_code ?? null, version: row.version ?? 1, suggestedPharmacy: row.suggested_pharmacy ?? null,
    }));
  }

  async readLabOrders(where, values) {
    const result = await this.pool.query(`SELECT * FROM lab_orders WHERE ${where}`, values);
    return result.rows.map((row) => ({
      code: row.code, patientId: row.patient_id, orderedById: row.ordered_by_id, visitId: row.visit_id, tests: row.tests,
      clinicalNote: row.clinical_note, created: row.created, status: row.status, sentTo: row.sent_to, sentAt: row.sent_at,
      appointmentCode: row.appointment_code ?? null, mode: row.mode ?? null, labKey: row.lab_key ?? null, labBookingRef: row.lab_booking_ref ?? null,
    }));
  }

  async prescription(code) {
    return (await this.readPrescriptions("p.code = $1", [code]))[0] || null;
  }

  async labOrder(code) {
    return (await this.readLabOrders("code = $1", [code]))[0] || null;
  }

  /**
   * Change a record and store its message in one transaction.
   *
   * :param update: SQL that changes one row only when it is still in the right state.
   * :param values: Its values.
   * :param message: The message to store, or null.
   * :return: A promise of {ok, message}.
   */
  async changeWithMessage(update, values, message) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const changed = await client.query(update, values);
      if (changed.rowCount !== 1) {
        await client.query("ROLLBACK");
        return {ok: false};
      }
      let stored = null;
      if (message) {
        const result = await client.query(`INSERT INTO outbound_messages (kind, ref, target, url, payload, status, attempts, next_attempt_at, created_at)
          VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $7) RETURNING ${PgRepository.MESSAGE_COLUMNS}`,
          [message.kind, message.ref, message.target, message.url, message.payload, message.nextAttemptAt, message.createdAt]);
        stored = PgRepository.messageRow(result.rows[0]);
      }
      await client.query("COMMIT");
      return {ok: true, message: stored};
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async sendPrescription(code, pharmacy, sentAt, message) {
    return this.changeWithMessage("UPDATE prescriptions SET status = 'sent', sent_to = $2, sent_at = $3 WHERE code = $1 AND status = 'issued'", [code, pharmacy, sentAt], message);
  }

  async sendLabOrder(code, sentAt, message) {
    return this.changeWithMessage("UPDATE lab_orders SET status = 'sent', sent_to = 'lab', sent_at = $2 WHERE code = $1 AND status = 'ordered'", [code, sentAt], message);
  }

  async completeVisit(id, notes, claim) {
    return this.changeWithMessage(
      "UPDATE visits SET status = 'completed', completed_at = now(), patient_notes = coalesce($2, patient_notes), claim_code = $3 WHERE id = $1 AND status = 'booked'",
      [id, notes || null, claim ? claim.ref : null], claim);
  }

  async addRepeatRequest(r) {
    await this.pool.query("INSERT INTO repeat_requests (id, patient_id, medicine, note, from_prescription, status, created) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [r.id, r.patientId, r.medicine, r.note, r.fromPrescription, r.status, r.created]);
  }

  async message(id) {
    const result = await this.pool.query(`SELECT ${PgRepository.MESSAGE_COLUMNS} FROM outbound_messages WHERE id = $1`, [Number(id)]);
    return result.rows[0] ? PgRepository.messageRow(result.rows[0]) : null;
  }

  async dueMessages(nowIso) {
    const result = await this.pool.query(`SELECT ${PgRepository.MESSAGE_COLUMNS} FROM outbound_messages WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY id LIMIT 50`, [nowIso]);
    return result.rows.map((row) => ({kind: row.kind, key: Number(row.id), url: row.url, payload: row.payload, attempts: row.attempts}));
  }

  async recordDelivery(kind, id, update) {
    await this.pool.query("UPDATE outbound_messages SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE id = $1",
      [Number(id), update.status, update.attempts, update.lastError, update.nextAttemptAt, update.sentAt]);
  }

  async recordsFor(ids) {
    const visits = await this.pool.query(`SELECT ${PgRepository.VISIT_COLUMNS} FROM visits WHERE patient_id = ANY($1)`, [ids]);
    const prescriptions = await this.readPrescriptions("p.patient_id = ANY($1)", [ids]);
    const labOrders = await this.readLabOrders("patient_id = ANY($1)", [ids]);
    const refs = [...prescriptions.map((rx) => rx.code), ...labOrders.map((order) => order.code)];
    const outbound = await this.pool.query(`SELECT ${PgRepository.MESSAGE_COLUMNS} FROM outbound_messages WHERE ref = ANY($1) ORDER BY id`, [refs]);
    return {
      patients: (await Promise.all(ids.map((id) => this.patient(id)))).filter(Boolean),
      visits: visits.rows.map(PgRepository.visitRow),
      prescriptions: prescriptions,
      labOrders: labOrders,
      repeatRequests: await this.readRepeats("patient_id = ANY($1)", [ids]),
      outbound: outbound.rows.map(PgRepository.messageRow),
    };
  }

  async readRepeats(where, values) {
    const result = await this.pool.query(`SELECT * FROM repeat_requests WHERE ${where}`, values);
    return result.rows.map((row) => ({id: row.id, patientId: row.patient_id, medicine: row.medicine, note: row.note, fromPrescription: row.from_prescription, status: row.status, created: row.created}));
  }

  async allRecords() {
    const patients = await this.pool.query("SELECT patient_id, name FROM patients");
    const visits = await this.pool.query(`SELECT ${PgRepository.VISIT_COLUMNS} FROM visits ORDER BY visit_date DESC LIMIT 300`);
    const outbound = await this.pool.query(`SELECT ${PgRepository.MESSAGE_COLUMNS} FROM outbound_messages ORDER BY id DESC LIMIT 200`);
    return {
      patients: patients.rows.map((row) => ({patientId: row.patient_id, name: row.name})),
      visits: visits.rows.map(PgRepository.visitRow),
      prescriptions: await this.readPrescriptions("true", []),
      labOrders: await this.readLabOrders("true", []),
      repeatRequests: await this.readRepeats("true", []),
      outbound: outbound.rows.map(PgRepository.messageRow),
    };
  }

  // ---- v2 ------------------------------------------------------------------------------

  static SLOT_TAKEN_BY_VISIT = `EXISTS (SELECT 1 FROM visits v WHERE v.status <> 'cancelled' AND v.doctor_id = s.doctor_id
      AND v.visit_date = (s.starts_at AT TIME ZONE 'UTC')::date AND v.visit_time = to_char(s.starts_at AT TIME ZONE 'UTC', 'HH24:MI'))`;

  static APPT_SELECT = `SELECT a.code, a.slot_id AS "slotId", a.patient_id AS "patientId", a.doctor_id AS "doctorId", a.reason, a.status,
      a.grant_code AS "grantCode", a.booked_by AS "bookedBy", s.starts_at AS "startsAt", s.mode FROM appointments a JOIN slots s ON s.id = a.slot_id`;

  /** Run work in one transaction. */
  async tx(work) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query(result && result.ok === false ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async ensureSlots(slots, seeded) {
    await this.tx(async (client) => {
      await client.query(`INSERT INTO slots (id, doctor_id, starts_at, minutes, mode, status)
        SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::smallint[], $5::text[], $6::text[]) ON CONFLICT DO NOTHING`,
      [slots.map((s) => s.id), slots.map((s) => s.doctorId), slots.map((s) => s.startsAt), slots.map((s) => s.minutes), slots.map((s) => s.mode), slots.map((s) => s.status)]);
      const any = await client.query("SELECT 1 FROM appointments LIMIT 1");
      if (!any.rowCount) {
        for (const a of seeded) {
          const slot = await client.query("UPDATE slots SET status = 'booked', updated_at = now() WHERE id = $1 RETURNING doctor_id", [a.slotId]);
          if (slot.rowCount) {
            await client.query("INSERT INTO appointments (code, slot_id, patient_id, doctor_id, reason, status, booked_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
              [a.code, a.slotId, a.patientId, a.doctorId, a.reason, a.status, a.bookedBy]);
          }
        }
      }
      return {ok: true};
    });
  }

  static slotRow(row) {
    return {id: row.id, doctorId: row.doctor_id, startsAt: row.starts_at, minutes: row.minutes, mode: row.mode, status: row.status};
  }

  async openSlots(fromIso, toIso) {
    const result = await this.pool.query(`SELECT s.* FROM slots s WHERE s.status = 'open' AND s.starts_at >= $1 AND s.starts_at <= $2
      AND NOT ${PgRepository.SLOT_TAKEN_BY_VISIT} ORDER BY s.starts_at, array_position($3::text[], s.doctor_id) LIMIT 2000`, [fromIso, toIso, ClinicData.DOCTORS.map((d) => d.id)]);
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

  async bookSlot(a) {
    return this.tx(async (client) => {
      const slot = await client.query(`UPDATE slots s SET status = 'booked', updated_at = now() WHERE s.id = $1 AND s.status = 'open' AND NOT ${PgRepository.SLOT_TAKEN_BY_VISIT} RETURNING s.id`, [a.slotId]);
      if (slot.rowCount !== 1) {
        return {ok: false};
      }
      await client.query("INSERT INTO appointments (code, slot_id, patient_id, doctor_id, reason, status, grant_code, booked_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [a.code, a.slotId, a.patientId, a.doctorId, a.reason, a.status, a.grantCode, a.bookedBy]);
      return {ok: true};
    });
  }

  async appointment(code) {
    const result = await this.pool.query(`${PgRepository.APPT_SELECT} WHERE a.code = $1`, [code]);
    return result.rows[0] || null;
  }

  async appointmentsFor(ids) {
    return (await this.pool.query(`${PgRepository.APPT_SELECT} WHERE a.patient_id = ANY($1) ORDER BY s.starts_at`, [ids])).rows;
  }

  async appointmentsForDoctor(doctorId, date) {
    return (await this.pool.query(`${PgRepository.APPT_SELECT} WHERE a.doctor_id = $1 AND s.starts_at >= ($2::date::timestamp AT TIME ZONE 'UTC') AND s.starts_at < (($2::date + 1)::timestamp AT TIME ZONE 'UTC') ORDER BY s.starts_at`, [doctorId, date])).rows;
  }

  async updateAppointment(code, fields) {
    await this.pool.query("UPDATE appointments SET grant_code = coalesce($2, grant_code), status = coalesce($3, status), updated_at = now() WHERE code = $1",
      [code, fields.grantCode ?? null, fields.status ?? null]);
  }

  async cancelAppointment(code) {
    return this.tx(async (client) => {
      const done = await client.query("UPDATE appointments SET status = 'cancelled', updated_at = now() WHERE code = $1 AND status = 'booked' RETURNING slot_id", [code]);
      if (done.rowCount !== 1) {
        return {ok: false};
      }
      await client.query("UPDATE slots SET status = 'open', updated_at = now() WHERE id = $1", [done.rows[0].slot_id]);
      return {ok: true};
    });
  }

  async doctorPinHash(id) {
    const result = await this.pool.query("SELECT staff_pin_hash FROM doctors WHERE id = $1", [id]);
    return result.rows[0] ? result.rows[0].staff_pin_hash : null;
  }

  async v2Records(code) {
    const notes = await this.pool.query(`SELECT id, appointment_code AS "appointmentCode", doctor_id AS "doctorId", summary, diagnosis, version, pushed_at AS "pushedAt"
      FROM visit_notes WHERE appointment_code = $1 ORDER BY version DESC`, [code]);
    const referrals = await this.pool.query(`SELECT code, from_appointment AS "fromAppointment", patient_id AS "patientId", to_key AS "toKey", speciality, urgency, note, status
      FROM referrals WHERE from_appointment = $1 ORDER BY created_at`, [code]);
    const blood = await this.pool.query(`SELECT code, patient_id AS "patientId", doctor_id AS "doctorId", appointment_code AS "appointmentCode", blood_group AS "bloodGroup",
      component, units, urgency, status FROM blood_requests WHERE appointment_code = $1 ORDER BY created_at`, [code]);
    const invoice = await this.pool.query(`SELECT code, lines, total_cents AS "totalCents", version, pdf FROM invoices WHERE appointment_code = $1`, [code]);
    return {
      notes: notes.rows,
      labOrders: await this.readLabOrders("appointment_code = $1", [code]),
      prescriptions: await this.readPrescriptions("p.appointment_code = $1", [code]),
      referrals: referrals.rows,
      bloodRequests: blood.rows,
      invoice: invoice.rows[0] || null,
    };
  }

  /** Same contract as MemoryRepository.addV2. */
  async addV2(kind, r, messages) {
    return this.tx(async (client) => {
      if (kind === "note") {
        const done = await client.query(`INSERT INTO visit_notes (appointment_code, doctor_id, summary, diagnosis, version, pushed_at) VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (appointment_code, version) DO NOTHING`, [r.appointmentCode, r.doctorId, r.summary, r.diagnosis, r.version, r.pushedAt]);
        if (done.rowCount !== 1) {
          return {ok: false};
        }
      } else if (kind === "lab") {
        await client.query(`INSERT INTO lab_orders (code, patient_id, ordered_by_id, visit_id, tests, clinical_note, created, status, appointment_code, mode, lab_key, lab_booking_ref)
          VALUES ($1, $2, $3, NULL, $4, $5, $6, $7, $8, $9, $10, $11)`, [r.code, r.patientId, r.orderedById, r.tests, r.clinicalNote, r.created, r.status, r.appointmentCode, r.mode, r.labKey, r.labBookingRef]);
      } else if (kind === "rx" || kind === "rxRevise") {
        if (kind === "rx") {
          await client.query(`INSERT INTO prescriptions (code, patient_id, prescriber_id, visit_id, issued, valid_until, status, appointment_code, version, suggested_pharmacy)
            VALUES ($1, $2, $3, NULL, $4, $5, 'issued', $6, $7, $8)`, [r.code, r.patientId, r.prescriberId, r.issued, r.validUntil, r.appointmentCode, r.version, r.suggestedPharmacy]);
        } else {
          const done = await client.query(`UPDATE prescriptions SET valid_until = $2, suggested_pharmacy = $3, version = $4 WHERE code = $1 AND status = 'issued' AND version = $4 - 1`,
            [r.code, r.validUntil, r.suggestedPharmacy, r.version]);
          if (done.rowCount !== 1) {
            return {ok: false};
          }
          await client.query("DELETE FROM prescription_items WHERE rx_code = $1", [r.code]);
        }
        for (const [index, m] of r.medicines.entries()) {
          await client.query("INSERT INTO prescription_items (rx_code, line, name, strength, form, quantity, dosage) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            [r.code, index + 1, m.name, m.strength, m.form, m.quantity, m.dosage]);
        }
      } else if (kind === "referral") {
        await client.query("INSERT INTO referrals (code, from_appointment, patient_id, to_key, speciality, urgency, note, status) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
          [r.code, r.fromAppointment, r.patientId, r.toKey, r.speciality, r.urgency, r.note, r.status]);
      } else if (kind === "invoice") {
        const done = await client.query(`INSERT INTO invoices (code, appointment_code, patient_id, lines, total_cents, pdf, version) VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (appointment_code) DO NOTHING`, [r.code, r.appointmentCode, r.patientId, JSON.stringify(r.lines), r.totalCents, r.pdf, r.version]);
        if (done.rowCount !== 1) {
          return {ok: false};
        }
        await client.query("UPDATE appointments SET status = 'done', updated_at = now() WHERE code = $1", [r.appointmentCode]);
      } else if (kind === "blood") {
        await client.query(`INSERT INTO blood_requests (code, patient_id, doctor_id, appointment_code, blood_group, component, units, urgency, status)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [r.code, r.patientId, r.doctorId, r.appointmentCode, r.bloodGroup, r.component, r.units, r.urgency, r.status]);
      } else {
        throw new Error(`Unknown record kind ${kind}`);
      }
      const stored = [];
      for (const m of messages) {
        const result = await client.query(`INSERT INTO outbound_messages (kind, ref, target, url, payload, status, attempts, next_attempt_at, created_at)
          VALUES ($1, $2, $3, $4, $5, 'queued', 0, $6, $7) RETURNING ${PgRepository.MESSAGE_COLUMNS}`,
        [m.kind, m.ref, m.target, m.url, m.payload, m.nextAttemptAt, m.createdAt]);
        stored.push(PgRepository.messageRow(result.rows[0]));
      }
      return {ok: true, messages: stored};
    });
  }
}
