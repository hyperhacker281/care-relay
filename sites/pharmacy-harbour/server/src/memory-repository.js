import { HarbourCatalogue } from "../../js/harbour-catalogue.js";
import { HarbourService } from "./harbour-service.js";
import { HarbourV2 } from "./v2-list.js";

/**
 * Harbourside's data in memory, with the same interface as PgRepository. Used by the tests,
 * which run without Postgres. Writes run one at a time, like the database's row lock.
 */
export class MemoryRepository {
  constructor() {
    this.version = 0;
    this.itemHolds = [];
    this.seedRecords(false);
    this.queue = Promise.resolve();
  }

  /**
   * The seeded stock and prescriptions, and no orders, reservations or claims. With demo, also the demo patients' register and seeded
   * prescriptions; without (the clean default), no patient data.
   *
   * :param demo: True for the patient demo data.
   */
  seedRecords(demo) {
    this.patients = new Map(demo ? HarbourService.PATIENTS.map((patient) => [patient.patientId, {...patient}]) : []);
    this.stock = {...HarbourCatalogue.SEED_STOCK};
    this.orders = [];
    this.rxs = new Map();
    this.claimRows = new Map();
    this.invoiceRows = [];
    this.outbound = [];
    for (const seed of demo ? HarbourService.SEED_PRESCRIPTIONS : []) {
      this.rxs.set(seed.code, MemoryRepository.fresh({...seed, items: seed.items.map(HarbourService.matchItem)}));
    }
  }

  /**
   * Put this site's own records back to a clean start (or with demo to the demo's
   * start), as one write.
   *
   * :param options: {demo}: true for the patient demo data.
   */
  resetDemo({demo = false} = {}) {
    return this.serial(async () => {
      this.itemHolds = [];
      this.seedRecords(demo);
      this.version += 1;
    });
  }

  /**
   * Mark an order collected in one step: its packs leave the shelf, its locker box frees.
   *
   * :param code: The order code.
   * :return: A promise of {ok: true, order} or {ok: false, status, reason}.
   */
  collectOrder(code) {
    return this.serial(async () => {
      const order = this.orders.find((item) => item.code === code);
      if (!order) {
        return {ok: false, status: 404, reason: "No order with that code at Harbourside."};
      }
      if (order.status !== "awaiting_collection") {
        return {ok: false, status: 409, reason: "This order has already been collected."};
      }
      for (const item of order.items) {
        this.stock[item.sku] -= item.packs;
      }
      order.status = "collected";
      this.version += 1;
      return {ok: true, order: {code: code, collection: order.collection, lockerId: order.lockerId ?? null, items: structuredClone(order.items)}};
    });
  }

  /**
   * :param rx: A prescription as the service gives it.
   * :return: A stored copy with the columns only the repository fills.
   */
  static fresh(rx) {
    return {...structuredClone(rx), receivedAt: new Date().toISOString(), collection: null, dispensedAt: null};
  }

  async migrate() {}

  async ping() {
    return true;
  }

  async close() {}

  /**
   * Run one write at a time.
   *
   * :param run: An async function.
   * :return: A promise of its result.
   */
  serial(run) {
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /**
   * Open orders and reserved prescriptions hold their packs, locker boxes and delivery
   * places.
   *
   * :return: A promise of a copy of {stock, held, lockersInUse, windowsBooked, version}.
   */
  async snapshot() {
    const held = {};
    const lockersInUse = {};
    const windowsBooked = {};
    const hold = (sku, packs) => {
      held[sku] = (held[sku] || 0) + packs;
    };
    for (const order of this.orders.filter((item) => item.status === "awaiting_collection")) {
      order.items.forEach((item) => hold(item.sku, item.packs));
      if (order.lockerId) {
        lockersInUse[order.lockerId] = (lockersInUse[order.lockerId] || 0) + 1;
      }
    }
    for (const rx of this.rxs.values()) {
      if (rx.status !== "reserved") {
        continue;
      }
      rx.items.forEach((item) => hold(item.productId, item.packs));
      if (rx.collection.lockerId) {
        lockersInUse[rx.collection.lockerId] = (lockersInUse[rx.collection.lockerId] || 0) + 1;
      }
      if (rx.collection.slotId) {
        windowsBooked[rx.collection.slotId] = (windowsBooked[rx.collection.slotId] || 0) + 1;
      }
    }
    for (const hold of this.itemHolds) {
      held[hold.sku] = (held[hold.sku] || 0) + hold.packs;
    }
    return structuredClone({stock: this.stock, held: held, lockersInUse: lockersInUse, windowsBooked: windowsBooked, version: this.version});
  }

  /**
   * Check and keep an order in one step.
   *
   * :param decide: Called with the snapshot; returns a refusal or {ok, record, summary}.
   * :param makeCode: Makes a new order code.
   * :param makePin: Makes a locker PIN.
   * :return: A promise of the refusal or {ok, code, pin, version, summary}.
   */
  placeOrder(decide, makeCode, makePin) {
    return this.serial(async () => {
      const decision = decide(await this.snapshot());
      if (!decision.ok) {
        return decision;
      }
      const code = makeCode();
      const pin = decision.record.lockerId ? makePin() : null;
      this.orders.push({code: code, pin: pin, status: "awaiting_collection", ...structuredClone(decision.record)});
      this.version += 1;
      return {ok: true, code: code, pin: pin, version: this.version, summary: decision.summary};
    });
  }

  /**
   * :param rx: The new prescription.
   * :return: A promise of {inserted, existing}.
   */
  insertPrescription(rx) {
    return this.serial(async () => {
      const existing = this.rxs.get(rx.code);
      if (existing) {
        return {inserted: false, existing: structuredClone(existing)};
      }
      this.rxs.set(rx.code, MemoryRepository.fresh(rx));
      return {inserted: true, existing: null};
    });
  }

  /**
   * :param rx: A stored prescription.
   * :return: A copy with its claim's code, status and total.
   */
  withClaim(rx) {
    const claim = [...this.claimRows.values()].find((row) => row.reference === rx.code);
    return {...structuredClone(rx), claim: claim ? {code: claim.code, status: claim.status, totalCents: claim.totalCents} : null};
  }

  /**
   * :param patientIds: The patients, or null for all.
   * :return: A promise of their prescriptions, newest first.
   */
  async prescriptions(patientIds) {
    return [...this.rxs.values()]
      .filter((rx) => patientIds === null || patientIds.includes(rx.patientId))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || b.code.localeCompare(a.code))
      .map((rx) => this.withClaim(rx));
  }

  /**
   * Reserve a prescription for collection in one step.
   *
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null).
   * :return: A promise of the refusal or {ok, rx}.
   */
  reserve(code, decide) {
    return this.serial(async () => {
      const rx = this.rxs.get(code);
      const decision = decide(await this.snapshot(), rx ? structuredClone(rx) : null);
      if (!decision.ok) {
        return decision;
      }
      rx.status = "reserved";
      rx.collection = decision.collection;
      this.version += 1;
      return {ok: true, rx: this.withClaim(rx)};
    });
  }

  /**
   * Dispense in one step: take the packs, mark it dispensed, store the claim.
   *
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null, patient or null).
   * :return: A promise of the refusal or {ok, takes, claim, totalCents}.
   */
  dispense(code, decide) {
    return this.serial(async () => {
      const rx = this.rxs.get(code);
      const patient = rx ? this.patients.get(rx.patientId) ?? null : null;
      const decision = decide(await this.snapshot(), rx ? structuredClone(rx) : null, patient ? {...patient} : null);
      if (!decision.ok) {
        return decision;
      }
      for (const take of decision.takes) {
        this.stock[take.sku] -= take.packs;
      }
      rx.status = "dispensed";
      rx.dispensedAt = decision.dispensedAt;
      this.storeDispense(decision);
      this.version += 1;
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
    return this.serial(async () => {
      const rx = this.rxs.get(code);
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code here."};
      }
      if (rx.status === "dispensed") {
        return {ok: false, status: 409, reason: "A dispensed prescription is a record and cannot be deleted."};
      }
      this.rxs.delete(code);
      this.version += 1;
      return {ok: true};
    });
  }

  /**
   * Record that a patient agreed to claims (a CareID token with claims:submit).
   *
   * :param patientId: The patient.
   */
  async recordConsent(patientId) {
    const patient = this.patients.get(patientId);
    if (patient) {
      patient.claimsConsent = true;
    }
  }

  /** The v2 part of a dispense: the invoice and its queued messages. */
  storeDispense(decision) {
    this.invoiceRows.unshift({...decision.invoice, createdAt: new Date().toISOString()});
    decision.messages = decision.messages.map((m) => {
      const row = {...m, id: String(this.outbound.length + 1), status: "queued", attempts: 0, lastError: null, nextAttemptAt: m.createdAt, sentAt: null};
      this.outbound.push(row);
      return {...row};
    });
  }

  async dueMessages(nowIso) {
    return this.outbound.filter((m) => m.status === "queued" && m.nextAttemptAt <= nowIso)
      .map((m) => ({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}));
  }

  async recordDelivery(kind, key, update) {
    Object.assign(kind === "claim" ? this.claimRows.get(key) : this.outbound.find((m) => m.id === key), update);
  }

  async info() {
    return structuredClone(HarbourV2.INFO);
  }

  async shelf() {
    return HarbourV2.shelfFrom(await this.snapshot());
  }

  async v2Messages(limit = 50) {
    return this.outbound.slice(-limit).reverse().map(({payload, url, ...m}) => ({...m}));
  }

  async invoices() {
    return structuredClone(this.invoiceRows);
  }

  /**
   * :return: A promise of the claims log, without the bodies.
   */
  async claims() {
    return [...this.claimRows.values()].map(({payload, ...row}) => ({...row}));
  }

  /**
   * Agent mesh: hold packs under a REF code until untilIso. Expired holds are dropped here.
   *
   * :return: A promise of false when the REF already holds items or too many holds are open.
   */
  async addItemHolds(ref, lines, untilIso, nowIso) {
    this.itemHolds = this.itemHolds.filter((hold) => hold.until > nowIso);
    if (this.itemHolds.some((hold) => hold.ref === ref) || new Set(this.itemHolds.map((hold) => hold.ref)).size >= HarbourV2.MAX_HOLDS) {
      return false;
    }
    for (const line of lines) {
      this.itemHolds.push({ref, sku: line.sku, packs: line.packs, until: untilIso});
    }
    return true;
  }
}
