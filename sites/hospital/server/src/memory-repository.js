import { HospitalData } from "../../js/hospital-data.js";
import { HospitalRules } from "../../js/hospital-rules.js";
import { MemoryTables } from "./v2-tables.js";

/**
 * The hospital's data in memory, with the same interface as PgRepository. Used by the
 * tests, which run without Postgres.
 */
export class MemoryRepository {
  constructor() {
    this.data = HospitalRules.seedSnapshot();
    this.registrations = [];
    this.holds = new Map();
    this.slots = new Map();
    this.appointments = [];
    this.claims = [];
    this.bloodRequests = [];
    this.v2 = new MemoryTables();
  }

  async v2Insert(name, row) {
    return this.v2.insert(name, row);
  }

  async v2Rows(name, where) {
    return this.v2.rows(name, where);
  }

  async v2Update(name, key, fields) {
    return this.v2.update(name, key, fields);
  }

  async migrate() {}

  async ping() {
    return true;
  }

  async close() {}

  async snapshot() {
    return structuredClone(this.data);
  }

  async ensureSlots(rows) {
    for (const row of rows) {
      if (!this.slots.has(row.id)) {
        this.slots.set(row.id, {...row});
      }
    }
  }

  async countAppointments() {
    return this.appointments.length;
  }

  /** :return: The ids of slots held by a booked or completed appointment. */
  taken() {
    return new Set(this.appointments.filter((item) => item.status !== "cancelled").map((item) => item.slotId));
  }

  async freeSlots(from, to) {
    const taken = this.taken();
    return [...this.slots.values()].filter((row) => row.date >= from && row.date <= to && !taken.has(row.id)).map((row) => ({...row}));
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
    return this.slots.has(id) ? {...this.slots.get(id)} : null;
  }

  async registration(patientId) {
    const found = this.registrations.find((item) => item.patientId === patientId);
    return found ? {...found} : null;
  }

  async dependantsOf(patientId) {
    return this.registrations.filter((item) => item.guardianId === patientId).map((item) => ({...item}));
  }

  /**
   * :param appointment: A stored appointment.
   * :return: It joined with its slot and claim.
   */
  joined(appointment) {
    const slot = this.slots.get(appointment.slotId);
    const claim = this.claims.find((item) => item.appointmentId === appointment.id);
    return {
      ...structuredClone(appointment),
      date: slot.date,
      time: slot.time,
      specialistId: slot.specialistId,
      departmentId: slot.departmentId,
      claimCode: claim ? claim.code : null,
      claimStatus: claim ? claim.status : null,
      claimTotalCents: claim ? claim.totalCents : null,
    };
  }

  async activeAppointments(patientId) {
    return this.appointments.filter((item) => item.patientId === patientId && item.status === "booked").map(this.joined.bind(this));
  }

  async createAppointment(record) {
    if (this.taken().has(record.slotId)) {
      return false;
    }
    this.appointments.push({...record, status: "booked", completedAt: null, cancelledAt: null, claimNote: null});
    return true;
  }

  async appointment(id) {
    const found = this.appointments.find((item) => item.id === id);
    return found ? this.joined(found) : null;
  }

  static order(a, b) {
    return (a.date + a.time).localeCompare(b.date + b.time);
  }

  async appointmentsFor(patientIds) {
    return this.appointments.filter((item) => patientIds.includes(item.patientId)).map(this.joined.bind(this)).sort(MemoryRepository.order);
  }

  async cancelAppointment(id, at) {
    const found = this.appointments.find((item) => item.id === id && item.status === "booked");
    if (!found) {
      return false;
    }
    found.status = "cancelled";
    found.cancelledAt = at;
    return true;
  }

  async completeAppointment(id, at, claim, claimNote) {
    const found = this.appointments.find((item) => item.id === id && item.status === "booked");
    if (!found) {
      return false;
    }
    found.status = "completed";
    found.completedAt = at;
    found.claimNote = claimNote;
    if (claim) {
      this.claims.push({...structuredClone(claim), status: "queued", attempts: 0, lastError: null, nextAttemptAt: at, sentAt: null});
    }
    return true;
  }

  async claim(code) {
    const found = this.claims.find((item) => item.code === code);
    return found ? structuredClone(found) : null;
  }

  async createBloodRequest(record) {
    this.bloodRequests.push({...structuredClone(record), attempts: 0, lastError: null, nextAttemptAt: record.createdAt, sentAt: null});
  }

  async bloodRequest(ref) {
    const found = this.bloodRequests.find((item) => item.ref === ref);
    return found ? structuredClone(found) : null;
  }

  async staffOverview() {
    const newest = (a, b) => b.createdAt.localeCompare(a.createdAt);
    return {
      appointments: this.appointments.filter((item) => item.status !== "cancelled").map(this.joined.bind(this)).sort(MemoryRepository.order).slice(-100),
      claims: structuredClone(this.claims).sort(newest).slice(0, 50),
      bloodRequests: structuredClone(this.bloodRequests).sort(newest).slice(0, 50),
    };
  }

  async dueMessages(nowIso) {
    const due = [];
    for (const claim of this.claims) {
      if (claim.status === "queued" && claim.nextAttemptAt <= nowIso) {
        due.push({kind: "claim", key: claim.code, payload: claim.payload, attempts: claim.attempts});
      }
    }
    for (const request of this.bloodRequests) {
      if (request.donorsStatus === "queued" && request.nextAttemptAt <= nowIso) {
        due.push({kind: "donors", key: request.ref, payload: request.payload, attempts: request.attempts});
      }
    }
    return due;
  }

  async recordDelivery(kind, key, update) {
    const item = kind === "claim" ? this.claims.find((row) => row.code === key) : this.bloodRequests.find((row) => row.ref === key);
    if (!item) {
      return;
    }
    if (kind === "claim") {
      item.status = update.status;
    } else {
      item.donorsStatus = update.status;
    }
    Object.assign(item, {attempts: update.attempts, lastError: update.lastError, nextAttemptAt: update.nextAttemptAt, sentAt: update.sentAt});
  }

  async resetDemo(slots, appointments, demo = false) {
    this.data = HospitalRules.seedSnapshot();
    this.registrations = demo ? structuredClone(HospitalData.PATIENTS) : [];
    this.slots = new Map(slots.map((row) => [row.id, {...row}]));
    this.appointments = appointments.map((record) => ({...record, status: "booked", completedAt: null, cancelledAt: null, claimNote: null}));
    this.claims = [];
    this.bloodRequests = [];
    this.v2.reset();
  }

  async updateEr(er, at) {
    this.data.er = {...er, updatedAt: at};
  }

  async updateWard(id, beds) {
    const ward = this.data.wards.find((item) => item.id === id);
    Object.assign(ward, beds);
  }
}
