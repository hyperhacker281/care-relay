import { Seed } from "./seed.js";
import { V2Seed } from "./v2-seed.js";

/**
 * The lab's data in memory, with the same interface as PgRepository. Used by the tests,
 * which run without Postgres. withLock runs one operation at a time, like the database's
 * advisory lock.
 */
export class MemoryRepository {
  constructor() {
    this.seedRecords(false);
    this.queue = Promise.resolve();
  }

  /**
   * The patient records: with demo, the seeded orders, bookings, reports, claims log and
   * v2 records; without, none (the clean default).
   *
   * :param demo: True for the patient demo data.
   */
  seedRecords(demo) {
    this.orders = demo ? structuredClone(Seed.ORDERS) : [];
    this.bookings = demo ? structuredClone(Seed.BOOKINGS) : [];
    this.reports = demo ? Seed.REPORTS.map((report) => structuredClone(report)) : [];
    this.claims = demo ? Seed.claims() : [];
    // v2: stored slots, visit bookings, versioned reports, invoices, the signed-message outbox.
    this.holds = new Map();
    this.slots = new Map(demo ? [[V2Seed.SLOT.id, {...V2Seed.SLOT}]] : []);
    this.labBookings = demo ? [{...structuredClone(V2Seed.BOOKING)}] : [];
    this.labReports = demo ? [V2Seed.report()] : [];
    this.invoices = demo ? [V2Seed.invoice()] : [];
    this.outbound = [];
    this.nextMessageId = 1;
  }

  /**
   * Put this site's own records back to a clean start, or with demo to the demo's start,
   * as one write.
   *
   * :param options: {demo}: true for the patient demo data.
   */
  resetDemo({demo = false} = {}) {
    return this.withLock(async () => {
      this.seedRecords(demo);
    });
  }

  async migrate() {}

  async ping() {
    return true;
  }

  async close() {}

  /**
   * :param fn: Called with this repository; runs alone.
   * :return: A promise of fn's result.
   */
  withLock(fn) {
    const run = () => fn(this);
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async getOrder(code) {
    return structuredClone(this.orders.find((order) => order.code === code) ?? null);
  }

  async insertOrder(order) {
    this.orders.push(structuredClone(order));
  }

  async listOrders(patients) {
    return structuredClone(this.orders.filter((order) => !patients || patients.includes(order.patientId)).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)));
  }

  async getBooking(id) {
    return structuredClone(this.bookings.find((booking) => booking.id === id) ?? null);
  }

  async insertBooking(booking) {
    this.bookings.push(structuredClone(booking));
  }

  async updateBooking(id, patch) {
    Object.assign(this.bookings.find((booking) => booking.id === id), patch);
  }

  async listBookings(filter) {
    return structuredClone(this.bookings.filter((booking) => !filter.orderCode || booking.orderCode === filter.orderCode)
      .sort((a, b) => `${b.date}${b.time}`.localeCompare(`${a.date}${a.time}`)));
  }

  async bookedCounts(from, to) {
    const counts = {};
    for (const booking of this.bookings) {
      if (booking.status !== "cancelled" && booking.date >= from && booking.date <= to) {
        counts[booking.slotId] = (counts[booking.slotId] || 0) + 1;
      }
    }
    return counts;
  }

  async insertReport(report) {
    this.reports.push(structuredClone(report));
  }

  async getReportById(id) {
    return structuredClone(this.reports.find((report) => report.id === id) ?? null);
  }

  async listReports(patients, orderCode = null) {
    return structuredClone(this.reports.filter((report) => (!patients || patients.includes(report.patientId)) && (!orderCode || report.orderCode === orderCode))
      .sort((a, b) => b.releasedAt.localeCompare(a.releasedAt)));
  }

  async insertClaim(claim) {
    this.claims.push(structuredClone(claim));
  }

  async getClaim(code) {
    return structuredClone(this.claims.find((claim) => claim.code === code) ?? null);
  }

  async listClaims() {
    return structuredClone([...this.claims].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }

  /** Outbox: store the result of one delivery try (claims log or v2 outbound message). */
  async recordDelivery(kind, key, fields) {
    if (kind === "claim") {
      Object.assign(this.claims.find((claim) => claim.code === key), fields);
      return;
    }
    Object.assign(this.outbound.find((message) => message.id === key), fields);
  }

  /** Outbox: the queued messages that are due. */
  async dueMessages(nowIso) {
    const claims = this.claims.filter((claim) => claim.status === "queued" && claim.payload && claim.nextAttemptAt <= nowIso)
      .map((claim) => ({kind: "claim", key: claim.code, payload: claim.payload, attempts: claim.attempts}));
    const messages = this.outbound.filter((message) => message.status === "queued" && message.nextAttemptAt <= nowIso)
      .map((message) => ({kind: message.kind, key: message.id, url: message.url, payload: message.payload, attempts: message.attempts}));
    return [...claims, ...messages];
  }

  // ---- v2 -------------------------------------------------------------------------------

  /** Store the given slots that are missing, and seeded bookings whose slot is still open. */
  async ensureSlots(slots, seeded = []) {
    for (const slot of slots) {
      if (!this.slots.has(slot.id)) {
        this.slots.set(slot.id, {...slot});
      }
    }
    for (const booking of seeded) {
      const slot = this.slots.get(booking.slotId);
      if (slot && slot.status === "open" && !this.labBookings.some((row) => row.code === booking.code)) {
        slot.status = "booked";
        this.labBookings.push(structuredClone(booking));
      }
    }
  }

  async openSlots(fromIso, toIso) {
    return [...this.slots.values()].filter((slot) => slot.status === "open" && slot.startsAt >= fromIso && slot.startsAt <= toIso)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map((slot) => ({...slot}));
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
    const slot = this.slots.get(id);
    return slot ? {...slot} : null;
  }

  withSlot(booking) {
    return booking ? {...structuredClone(booking), startsAt: this.slots.get(booking.slotId).startsAt} : null;
  }

  async v2Booking(code) {
    return this.withSlot(this.labBookings.find((row) => row.code === code));
  }

  async v2BookingByOrder(orderCode, requestedBy) {
    return this.withSlot(this.labBookings.find((row) => row.orderCode === orderCode && row.requestedBy === requestedBy));
  }

  async v2BookingsFor(patientIds) {
    return this.labBookings.filter((row) => patientIds.includes(row.patientId)).map((row) => this.withSlot(row)).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  }

  async v2BookingsOn(date) {
    return this.labBookings.map((row) => this.withSlot(row)).filter((row) => row.startsAt.startsWith(date)).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  store(message) {
    const stored = {...message, id: this.nextMessageId};
    this.nextMessageId += 1;
    this.outbound.push(stored);
    return {...stored};
  }

  /**
   * Book an open slot (slotStatus "booked", or "held" while the patient decides) and store
   * the messages, as one write.
   *
   * :return: {ok, messages}; ok false when the slot is not open.
   */
  async createV2Booking(booking, slotStatus, messages = []) {
    return this.withLock(async () => {
      const slot = this.slots.get(booking.slotId);
      if (!slot || slot.status !== "open") {
        return {ok: false};
      }
      slot.status = slotStatus;
      this.labBookings.push(structuredClone(booking));
      return {ok: true, messages: messages.map((message) => this.store(message))};
    });
  }

  /**
   * Change a booking if its status is one of `from`.
   *
   * :return: {ok}.
   */
  async updateV2Booking(code, patch, from) {
    return this.withLock(async () => {
      const row = this.labBookings.find((booking) => booking.code === code);
      if (!row || !from.includes(row.status)) {
        return {ok: false};
      }
      Object.assign(row, patch);
      const slot = this.slots.get(row.slotId);
      if (patch.status === "cancelled") {
        slot.status = "open";
      } else if (patch.status === "booked") {
        slot.status = "booked";
      }
      return {ok: true};
    });
  }

  async v2Reports(filter) {
    return structuredClone(this.labReports.filter((report) => (!filter.bookingCode || report.bookingCode === filter.bookingCode) && (!filter.code || report.code === filter.code) && (!filter.patientIds || filter.patientIds.includes(report.patientId))))
      .map((report) => ({...report, file: Buffer.from(report.file)})).sort((a, b) => b.releasedAt.localeCompare(a.releasedAt) || b.version - a.version);
  }

  async v2Invoice(bookingCode) {
    const found = this.invoices.find((invoice) => invoice.bookingCode === bookingCode);
    return found ? {...structuredClone(found), pdf: Buffer.from(found.pdf)} : null;
  }

  /**
   * Store a report version (and the first invoice), mark the booking done and store the
   * messages, as one write.
   *
   * :return: {ok, messages}; ok false when that version or invoice already exists.
   */
  async releaseV2(report, invoice, messages) {
    return this.withLock(async () => {
      if (this.labReports.some((row) => row.code === report.code && row.version === report.version)) {
        return {ok: false};
      }
      if (invoice && this.invoices.some((row) => row.bookingCode === invoice.bookingCode)) {
        return {ok: false};
      }
      this.labReports.push({...structuredClone(report), file: Buffer.from(report.file)});
      if (invoice) {
        this.invoices.push({...structuredClone(invoice), pdf: Buffer.from(invoice.pdf)});
      }
      this.labBookings.find((row) => row.code === report.bookingCode).status = "done";
      return {ok: true, messages: messages.map((message) => this.store(message))};
    });
  }

  async v2Messages(limit = 50) {
    return structuredClone(this.outbound.slice(-limit).reverse());
  }
}
