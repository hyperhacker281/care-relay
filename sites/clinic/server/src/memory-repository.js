import { ClinicData } from "../../js/clinic-data.js";
import { ClinicRules } from "../../js/clinic-rules.js";
import { ClinicV2 } from "../../js/clinic-v2.js";
import { PgRepository } from "./pg-repository.js";
import { Pins } from "./pins.js";

/** Demo PIN hashes, made once per process (scrypt is slow on purpose). */
const PIN_HASHES = new Map();

/**
 * The clinic's data in memory, with the same interface as PgRepository. Used by the
 * tests, which run without Postgres. Each change runs in one synchronous step, like a
 * database transaction.
 */
export class MemoryRepository {
  constructor() {
    this.seedRecords(false);
  }

  /**
   * The patient register and records: with demo, the seeded patients, visits,
   * prescriptions, lab orders and repeat requests; without, only CR-1001 and no records.
   *
   * :param demo: True for the patient demo data.
   */
  seedRecords(demo) {
    const seeded = (rows) => (demo ? structuredClone(rows) : []);
    this.patients = PgRepository.patients(demo);
    this.visits = seeded(ClinicData.SEED_VISITS);
    this.prescriptions = seeded(ClinicData.SEED_PRESCRIPTIONS);
    this.labOrders = seeded(ClinicData.SEED_LAB_ORDERS);
    this.repeatRequests = seeded(ClinicData.SEED_REPEAT_REQUESTS);
    this.outbound = [];
    this.nextId = 1;
    this.holds = new Map();
    this.slots = new Map();
    this.appointments = [];
    this.notes = [];
    this.referrals = [];
    this.invoices = [];
    this.bloodRequests = [];
  }

  async migrate() {}

  async resetDemo({demo = false} = {}) {
    this.seedRecords(demo);
  }

  async ping() {
    return true;
  }

  async close() {}

  async takenSlots(date) {
    const visits = this.visits.filter((visit) => visit.date === date && visit.status !== "cancelled")
      .map((visit) => `${visit.date}-${visit.time.replace(":", "")}-${visit.doctorId}`);
    // v2 slots booked or held count as taken for the older visit booking too.
    const v2 = [...this.slots.values()].filter((slot) => slot.status !== "open" && slot.startsAt.startsWith(date)).map((slot) => slot.id);
    return [...visits, ...v2];
  }

  // ---- v2 ------------------------------------------------------------------------------

  async ensureSlots(slots, seeded) {
    for (const slot of slots) {
      if (!this.slots.has(slot.id)) {
        this.slots.set(slot.id, structuredClone(slot));
      }
    }
    if (!this.appointments.length) {
      for (const appt of seeded) {
        const slot = this.slots.get(appt.slotId);
        if (slot) {
          slot.status = "booked";
          this.appointments.push(structuredClone(appt));
        }
      }
    }
  }

  oldVisitHolds(slotId) {
    return this.visits.some((visit) => visit.status !== "cancelled" && ClinicRules.slotId(visit.date, visit.time, visit.doctorId) === slotId);
  }

  async openSlots(fromIso, toIso) {
    const order = ClinicData.DOCTORS.map((doctor) => doctor.id);
    return [...this.slots.values()].filter((slot) => slot.status === "open" && slot.startsAt >= fromIso && slot.startsAt <= toIso && !this.oldVisitHolds(slot.id))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || order.indexOf(a.doctorId) - order.indexOf(b.doctorId)).map((slot) => structuredClone(slot));
  }

  /**
   * Agent mesh: slots a verified partner holds for 30 minutes under a REF code.
   *
   * :param nowIso: Now; expired holds are dropped.
   * :return: A promise of the held slot IDs.
   */
  async activeHolds(nowIso) {
    for (const [id, hold] of this.holds) {
      if (hold.until <= nowIso) {
        this.holds.delete(id);
      }
    }
    return new Set(this.holds.keys());
  }

  /** Agent mesh: the REF code an active hold on this slot carries, or null. */
  async holdRef(slotId, nowIso) {
    const hold = this.holds.get(slotId);
    return hold && hold.until > nowIso ? hold.ref : null;
  }

  /** Agent mesh: drop a slot's hold once the patient booked it. */
  async releaseHold(slotId) {
    this.holds.delete(slotId);
  }

  /** :return: A promise of true when the slot was not held yet and now is. */
  async addHold(slotId, ref, untilIso, nowIso) {
    if ((await this.activeHolds(nowIso)).has(slotId)) {
      return false;
    }
    this.holds.set(slotId, {ref: ref, until: untilIso});
    return true;
  }

  async slot(id) {
    return this.slots.has(id) ? structuredClone(this.slots.get(id)) : null;
  }

  async bookSlot(appt) {
    const slot = this.slots.get(appt.slotId);
    if (!slot || slot.status !== "open" || this.oldVisitHolds(slot.id)) {
      return {ok: false};
    }
    slot.status = "booked";
    this.appointments.push(structuredClone(appt));
    return {ok: true};
  }

  withSlot(appt) {
    const slot = this.slots.get(appt.slotId);
    return {...structuredClone(appt), startsAt: slot.startsAt, mode: slot.mode};
  }

  async appointment(code) {
    const found = this.appointments.find((row) => row.code === code);
    return found ? this.withSlot(found) : null;
  }

  async appointmentsFor(ids) {
    return this.appointments.filter((row) => ids.includes(row.patientId)).map((row) => this.withSlot(row)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  async appointmentsForDoctor(doctorId, date) {
    return this.appointments.filter((row) => row.doctorId === doctorId).map((row) => this.withSlot(row))
      .filter((row) => row.startsAt.startsWith(date)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  async updateAppointment(code, fields) {
    Object.assign(this.appointments.find((row) => row.code === code), fields);
  }

  async cancelAppointment(code) {
    const appt = this.appointments.find((row) => row.code === code && row.status === "booked");
    if (!appt) {
      return {ok: false};
    }
    appt.status = "cancelled";
    this.slots.get(appt.slotId).status = "open";
    return {ok: true};
  }

  async doctorPinHash(id) {
    if (!Object.hasOwn(ClinicV2.DEMO_PINS, id)) {
      return null;
    }
    if (!PIN_HASHES.has(id)) {
      PIN_HASHES.set(id, Pins.hash(ClinicV2.DEMO_PINS[id]));
    }
    return PIN_HASHES.get(id);
  }

  async v2Records(code) {
    const invoice = this.invoices.find((row) => row.appointmentCode === code);
    return structuredClone({
      notes: this.notes.filter((row) => row.appointmentCode === code).sort((a, b) => b.version - a.version),
      labOrders: this.labOrders.filter((row) => row.appointmentCode === code),
      prescriptions: this.prescriptions.filter((row) => row.appointmentCode === code),
      referrals: this.referrals.filter((row) => row.fromAppointment === code),
      bloodRequests: this.bloodRequests.filter((row) => row.appointmentCode === code),
      invoice: invoice ? {code: invoice.code, lines: invoice.lines, totalCents: invoice.totalCents, version: invoice.version, pdf: invoice.pdf} : null,
    });
  }

  /**
   * Store one v2 record with its outbound messages, in one step.
   *
   * :param kind: note, lab, rx, rxRevise, referral, invoice or blood.
   * :param row: The record.
   * :param messages: Messages without ids.
   * :return: {ok, messages} (ok false on a version clash or a second invoice).
   */
  async addV2(kind, row, messages) {
    const copy = structuredClone(row);
    if (kind === "note") {
      if (this.notes.some((note) => note.appointmentCode === row.appointmentCode && note.version === row.version)) {
        return {ok: false};
      }
      this.notes.push({id: this.notes.length + 1, ...copy});
    } else if (kind === "lab") {
      this.labOrders.push(copy);
    } else if (kind === "rx") {
      this.prescriptions.push(copy);
    } else if (kind === "rxRevise") {
      const index = this.prescriptions.findIndex((rx) => rx.code === row.code && rx.status === "issued" && (rx.version || 1) === row.version - 1);
      if (index < 0) {
        return {ok: false};
      }
      this.prescriptions[index] = copy;
    } else if (kind === "referral") {
      this.referrals.push(copy);
    } else if (kind === "invoice") {
      if (this.invoices.some((invoice) => invoice.appointmentCode === row.appointmentCode)) {
        return {ok: false};
      }
      this.invoices.push({...copy, pdf: Buffer.from(row.pdf)});
      this.appointments.find((appt) => appt.code === row.appointmentCode).status = "done";
    } else if (kind === "blood") {
      this.bloodRequests.push(copy);
    } else {
      throw new Error(`Unknown record kind ${kind}`);
    }
    return {ok: true, messages: messages.map((message) => this.store(message))};
  }

  async patient(id) {
    const found = this.patients.find((patient) => patient.patientId === id);
    return found ? structuredClone(found) : null;
  }

  async dependants(guardianId) {
    return this.patients.filter((patient) => patient.guardianId === guardianId).map((patient) => patient.patientId);
  }

  async insertVisit(visit) {
    const slot = (row) => `${row.date} ${row.time} ${row.doctorId}`;
    if (this.visits.some((row) => row.status !== "cancelled" && slot(row) === slot(visit))) {
      return {ok: false};
    }
    this.visits.push(structuredClone(visit));
    return {ok: true};
  }

  async visit(id) {
    const found = this.visits.find((visit) => visit.id === id);
    return found ? structuredClone(found) : null;
  }

  async prescription(code) {
    const found = this.prescriptions.find((rx) => rx.code === code);
    return found ? structuredClone(found) : null;
  }

  async labOrder(code) {
    const found = this.labOrders.find((order) => order.code === code);
    return found ? structuredClone(found) : null;
  }

  /**
   * Store a message and give it an id.
   *
   * :param message: The message without an id.
   * :return: A copy with its id.
   */
  store(message) {
    const stored = {...structuredClone(message), id: this.nextId};
    this.nextId += 1;
    this.outbound.push(stored);
    return structuredClone(stored);
  }

  async sendPrescription(code, pharmacy, sentAt, message) {
    const rx = this.prescriptions.find((row) => row.code === code && row.status === "issued");
    if (!rx) {
      return {ok: false};
    }
    Object.assign(rx, {status: "sent", sentTo: pharmacy, sentAt: sentAt});
    return {ok: true, message: this.store(message)};
  }

  async sendLabOrder(code, sentAt, message) {
    const order = this.labOrders.find((row) => row.code === code && row.status === "ordered");
    if (!order) {
      return {ok: false};
    }
    Object.assign(order, {status: "sent", sentTo: "lab", sentAt: sentAt});
    return {ok: true, message: this.store(message)};
  }

  async completeVisit(id, notes, claim) {
    const visit = this.visits.find((row) => row.id === id && row.status === "booked");
    if (!visit) {
      return {ok: false};
    }
    visit.status = "completed";
    if (notes) {
      visit.patientNotes = notes;
    }
    if (!claim) {
      return {ok: true, message: null};
    }
    visit.claimCode = claim.ref;
    return {ok: true, message: this.store(claim)};
  }

  async addRepeatRequest(request) {
    this.repeatRequests.push(structuredClone(request));
  }

  async message(id) {
    const found = this.outbound.find((message) => message.id === Number(id));
    return found ? structuredClone(found) : null;
  }

  async dueMessages(nowIso) {
    return this.outbound.filter((message) => message.status === "queued" && message.nextAttemptAt <= nowIso)
      .map((message) => ({kind: message.kind, key: message.id, url: message.url, payload: message.payload, attempts: message.attempts}));
  }

  async recordDelivery(kind, id, update) {
    const message = this.outbound.find((row) => row.id === Number(id));
    if (message) {
      Object.assign(message, update);
    }
  }

  async recordsFor(ids) {
    const mine = (row) => ids.includes(row.patientId);
    const prescriptions = this.prescriptions.filter(mine);
    const labOrders = this.labOrders.filter(mine);
    const refs = new Set([...prescriptions.map((rx) => rx.code), ...labOrders.map((order) => order.code)]);
    return structuredClone({
      patients: this.patients.filter(mine),
      visits: this.visits.filter(mine),
      prescriptions: prescriptions,
      labOrders: labOrders,
      repeatRequests: this.repeatRequests.filter(mine),
      outbound: this.outbound.filter((message) => refs.has(message.ref)),
    });
  }

  async allRecords() {
    return structuredClone({
      patients: this.patients,
      visits: this.visits,
      prescriptions: this.prescriptions,
      labOrders: this.labOrders,
      repeatRequests: this.repeatRequests,
      outbound: [...this.outbound].reverse().slice(0, 200),
    });
  }
}
