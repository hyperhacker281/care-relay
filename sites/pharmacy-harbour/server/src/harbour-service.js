// Harbourside Chemist's business operations on its own database. The rules are the same
// modules the page and the agents use (../../js/), so the server and the page always
// agree. In the container, the Dockerfile copies those files to /app/js/.
import { HarbourCatalogue } from "../../js/harbour-catalogue.js";
import { HarbourClock } from "../../js/harbour-clock.js";
import { HarbourPage } from "../../js/harbour-page.js";
import { HarbourRules } from "../../js/harbour-rules.js";
import { randomInt } from "node:crypto";
import { newCode } from "./codes.js";
import { HarbourV2 } from "./v2-list.js";

/**
 * Validates requests and runs them on a repository (PgRepository or MemoryRepository).
 * Every method returns {status, body}.
 */
export class HarbourService {
  static PROVIDER = "pharmacy-harbour";
  static NAME = "Harbourside Chemist";
  static DATA_SOURCE = "live stock from Harbourside Chemist's server";
  static INSURER = "Meridian Health Mutual";
  /** The dispensing fee of the shared RX-DISPENSE service code, in cents. */
  static DISPENSING_FEE_CENTS = 450;
  /** How long the first registry sends may hold the staff answer. */
  static INLINE_SEND_MS = 6000;
  /** Who may send prescriptions here: registry provider types. */
  static PRESCRIBERS = ["clinic", "hospital"];

  /**
   * Harbourside's own register of the patients it serves: insurer plan, member number, and
   * a legacy consent flag (kept for old data; Harbourside never claims from the insurer:
   * every bill goes to the patient's claim basket and the patient chooses what to send).
   */
  static PATIENTS = [
    {patientId: "CR-1001", plan: "Meridian Silver", memberNumber: "MHM-55102", claimsConsent: true},
    {patientId: "CR-1002", plan: "Meridian Gold", memberNumber: "MHM-55217", claimsConsent: false},
    {patientId: "CR-1003", plan: "Meridian Basic", memberNumber: "MHM-55388", claimsConsent: true},
    {patientId: "CR-1004", plan: "Meridian Gold", memberNumber: "MHM-55401", claimsConsent: true},
  ];

  /** Guardians in Harbourside's register: CR-1003 collects for CR-1004. */
  static GUARDIANS = {"CR-1003": ["CR-1004"]};

  /** Prescriptions on file when the demo starts (as if received from the clinic earlier). */
  static SEED_PRESCRIPTIONS = [
    {
      code: "WS-RX-H8D4", patientId: "CR-1002", sender: "clinic", prescriberName: "Dr Amara Okafor",
      issued: "2026-11-21", validUntil: "2027-05-21", status: "received",
      items: [
        {name: "Adrenaline", strength: "0.3 mg", form: "auto-injector", quantity: 2, dosageText: "Inject into the outer thigh in a severe allergic reaction. Call emergency services."},
      ],
    },
    {
      code: "WS-RX-H2M7", patientId: "CR-1001", sender: "clinic", prescriberName: "Dr Amara Okafor",
      issued: "2026-11-12", validUntil: "2027-02-12", status: "received",
      items: [
        {name: "Metformin", strength: "500 mg", form: "tablets", quantity: 84, dosageText: "One tablet three times a day with meals."},
      ],
    },
  ];

  /**
   * :param options: repo, outbox (or null), now (function returning a Date).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox ?? null;
    this.now = options.now ?? HarbourClock.now;
    this.apiHost = (options.apiHost || HarbourV2.API_HOST).replace(/\/$/, "");
  }

  /** Public: where Harbourside is, its hours, and whether it delivers. */
  async info() {
    return {status: 200, body: {ok: true, provider: HarbourService.PROVIDER, ...(await this.repo.info())}};
  }

  /**
   * Public list check (the hub's medicine finder): per item, in stock or not, a qty band,
   * the price, and an alternative when out.
   *
   * :param body: {items: [{name, strength?, qty?}]}.
   */
  /**
   * Agent mesh: hold packs for 2 hours for a verified clinic or hospital (its agent asked
   * through this pharmacy's bridge, which re-checked it with the registry). Every item must
   * be in stock; the request carries only a non-personal REF code.
   *
   * :param body: {items: [{name, strength?, qty?}], ref}.
   */
  async holdItems(body) {
    const read = HarbourV2.readHold(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: read.field}};
    }
    const plan = HarbourV2.holdLines(await this.repo.shelf(), read.items);
    if (plan.reason) {
      return {status: 409, body: {ok: false, reason: plan.reason, field: "items"}};
    }
    const now = new Date(this.now());
    const until = new Date(now.getTime() + HarbourV2.HOLD_HOURS * 3600000).toISOString();
    if (!(await this.repo.addItemHolds(read.ref, plan.lines.map(({sku, packs}) => ({sku, packs})), until, now.toISOString()))) {
      return {status: 409, body: {ok: false, reason: "That reference already holds items here, or too many holds are open. Nothing was held.", field: "ref"}};
    }
    return {status: 201, body: {ok: true, hold: {ref: read.ref, heldUntil: until, items: plan.lines.map(({product, packs}) => ({product, packs}))}}};
  }

  async checkList(body) {
    const read = HarbourV2.readItems(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: "items"}};
    }
    const items = HarbourV2.checkList(await this.repo.shelf(), read.items);
    const info = await this.repo.info();
    return {status: 200, body: {ok: true, provider: HarbourService.PROVIDER, pharmacy: info.name, address: info.address, lat: info.lat, lon: info.lon,
      allInStock: items.every((item) => item.inStock), items, dataSource: HarbourService.DATA_SOURCE}};
  }


  /**
   * Make the item fields the dispensary keeps: the matched product and packs needed.
   *
   * :param item: {name, strength, form, quantity, dosageText}.
   * :return: The item with productId and packs (null and 0 when Harbourside does not stock it).
   */
  static matchItem(item) {
    const product = HarbourRules.matchPrescribed(item);
    return {...item, productId: product ? product.sku : null, packs: product ? HarbourRules.packsFor(product, item.quantity) : 0};
  }

  /**
   * Check that a body has exactly the allowed fields with the right JSON types.
   *
   * :param body: The parsed body.
   * :param spec: Field name to "string", "integer", "boolean", "object" or "array";
   *   a trailing "?" makes it optional.
   * :param extra: True to allow other fields (signed messages may grow).
   * :return: A 400 answer, or null when the shape is right.
   */
  static shape(body, spec, extra = false) {
    for (const key of Object.keys(body)) {
      if (!extra && !Object.hasOwn(spec, key)) {
        return {status: 400, body: {ok: false, reason: `Unknown field ${key}.`, field: key}};
      }
    }
    for (const [key, kind] of Object.entries(spec)) {
      const optional = kind.endsWith("?");
      const type = kind.replace("?", "");
      const value = body[key];
      if (value === undefined && optional) {
        continue;
      }
      const ok = type === "integer" ? Number.isInteger(value)
        : type === "array" ? Array.isArray(value)
          : type === "object" ? value !== null && typeof value === "object" && !Array.isArray(value)
            : typeof value === type && (type !== "string" || value.length <= 200);
      if (!ok) {
        return {status: 400, body: {ok: false, reason: `Give ${key} as a ${type}${type === "string" ? " of at most 200 characters" : ""}.`, field: key}};
      }
    }
    return null;
  }

  /**
   * :param refusal: {reason, field} from the rules.
   * :param status: The HTTP status.
   * :return: The answer.
   */
  static refuse(refusal, status = 422) {
    return {status: status, body: {ok: false, reason: refusal.reason, field: refusal.field}};
  }

  /**
   * The public state: facts, catalogue, batches, open slots, and the raw inventory the
   * page's store reads. No prescriptions, bookings or requests: they are private.
   *
   * :return: A promise of the answer.
   */
  async state() {
    const snapshot = await this.repo.snapshot();
    return {status: 200, body: {ok: true, ...HarbourPage.stateOf(snapshot, HarbourService.DATA_SOURCE, this.now()), shop: snapshot}};
  }

  /**
   * Search the medicines: GET medicines?q=&strength=.
   *
   * :param query: The URL's search parameters.
   * :return: A promise of the answer.
   */
  async medicines(query) {
    const args = {query: String(query.get("q") || "").slice(0, 80)};
    if (query.get("strength")) {
      args.strength = String(query.get("strength")).slice(0, 30);
    }
    const answer = HarbourRules.search(await this.repo.snapshot(), args);
    return answer.ok
      ? {status: 200, body: {...answer, dataSource: HarbourService.DATA_SOURCE}}
      : HarbourService.refuse(answer);
  }

  /**
   * Place a click and collect order of over-the-counter products. Takes no personal
   * details: the answer gives an order code and, for a locker, a PIN.
   *
   * :param body: {items: [{sku, packs}], collection, lockerId?}.
   * :return: A promise of the answer.
   */
  async order(body) {
    const bad = HarbourService.shape(body, {items: "array", collection: "string", lockerId: "string?"});
    if (bad) {
      return bad;
    }
    if (body.items.length < 1 || body.items.length > HarbourCatalogue.MAX_LINES
      || body.items.some((item) => !item || typeof item !== "object" || typeof item.sku !== "string" || !Number.isInteger(item.packs) || Object.keys(item).length !== 2)) {
      return {status: 400, body: {ok: false, reason: `Send 1 to ${HarbourCatalogue.MAX_LINES} items, each {sku, packs}.`, field: "items"}};
    }
    const now = this.now();
    const args = {collection: body.collection, lockerId: body.lockerId};
    const result = await this.repo.placeOrder((snapshot) => {
      const basket = {};
      for (const item of body.items) {
        const check = HarbourRules.checkAdd(snapshot, basket, {sku: item.sku, quantity: item.packs});
        if (!check.ok) {
          return check;
        }
        basket[item.sku] = check.quantity;
      }
      return HarbourRules.checkOrder(snapshot, basket, args, now);
    }, () => newCode("HSC-", 6), () => String(randomInt(1000, 10000)));
    if (!result.ok) {
      return HarbourService.refuse(result, result.field === "basket" || result.field === "lockerId" ? 409 : 422);
    }
    return {status: 201, body: {ok: true, code: result.code, pin: result.pin, version: result.version, ...result.summary}};
  }

  /**
   * Receive a signed prescription (type carerelay.prescription) from a verified
   * prescriber. The rx code is the idempotency key: the same message again answers 200.
   *
   * :param sender: The verified sender's registry record.
   * :param body: The parsed message.
   * :return: A promise of the answer.
   */
  async receive(sender, body) {
    const bad = HarbourService.shape(body, {
      type: "string", rxCode: "string", provider: "string", pharmacy: "string", patientId: "string",
      prescriber: "object", issued: "string?", validUntil: "string", medicines: "array",
    }, true);
    if (bad) {
      return bad;
    }
    const refuse = (reason, field) => ({status: 422, body: {ok: false, reason: reason, field: field}});
    if (body.type !== "carerelay.prescription") {
      return refuse("This inbox takes carerelay.prescription messages.", "type");
    }
    if (body.provider !== sender.key) {
      return refuse("The message's provider is not its signer.", "provider");
    }
    if (body.pharmacy !== HarbourService.PROVIDER) {
      return refuse("This prescription is addressed to another pharmacy.", "pharmacy");
    }
    if (!/^[A-Z0-9-]{4,24}$/.test(body.rxCode)) {
      return refuse("rxCode must be 4 to 24 capital letters, digits or hyphens.", "rxCode");
    }
    if (!/^CR-\d{4}$/.test(body.patientId)) {
      return refuse("patientId must look like CR-1001.", "patientId");
    }
    if (typeof body.prescriber.name !== "string" || !body.prescriber.name || body.prescriber.name.length > 80) {
      return refuse("Give the prescriber's name.", "prescriber");
    }
    if (!HarbourClock.isDate(body.validUntil) || (body.issued !== undefined && (!HarbourClock.isDate(body.issued) || body.issued > body.validUntil))) {
      return refuse("Give issued and validUntil as YYYY-MM-DD, issued first.", "validUntil");
    }
    if (body.medicines.length < 1 || body.medicines.length > 10) {
      return refuse("Send 1 to 10 medicines.", "medicines");
    }
    const items = [];
    for (const medicine of body.medicines) {
      if (!medicine || typeof medicine !== "object"
        || typeof medicine.name !== "string" || !medicine.name || medicine.name.length > 80
        || (medicine.strength !== undefined && (typeof medicine.strength !== "string" || medicine.strength.length > 40))
        || (medicine.form !== undefined && (typeof medicine.form !== "string" || medicine.form.length > 40))
        || !Number.isInteger(medicine.quantity) || medicine.quantity < 1 || medicine.quantity > 1000
        || (medicine.dosageText !== undefined && (typeof medicine.dosageText !== "string" || medicine.dosageText.length > 300))) {
        return refuse("Each medicine needs a name, an optional strength and form, a quantity of 1 to 1000 and an optional dosageText.", "medicines");
      }
      items.push(HarbourService.matchItem({
        name: medicine.name, strength: medicine.strength || "", form: medicine.form || "",
        quantity: medicine.quantity, dosageText: medicine.dosageText || "",
      }));
    }
    const rx = {
      code: body.rxCode, patientId: body.patientId, sender: sender.key, prescriberName: body.prescriber.name,
      issued: body.issued || null, validUntil: body.validUntil, status: "received", items: items,
    };
    const stored = await this.repo.insertPrescription(rx);
    if (!stored.inserted) {
      if (stored.existing.patientId !== rx.patientId || stored.existing.sender !== rx.sender) {
        return {status: 409, body: {ok: false, reason: "A different prescription already has this code.", field: "rxCode"}};
      }
      return {status: 200, body: {ok: true, duplicate: true, rxCode: rx.code, status: stored.existing.status}};
    }
    const snapshot = await this.repo.snapshot();
    return {status: 201, body: {
      ok: true,
      rxCode: rx.code,
      status: "received",
      pharmacy: HarbourService.NAME,
      items: items.map((item) => ({
        name: item.name,
        strength: item.strength,
        stockedHere: Boolean(item.productId),
        inStockNow: Boolean(item.productId) && HarbourRules.free(snapshot, item.productId) >= item.packs,
      })),
    }};
  }

  /**
   * The patient IDs a CareID identity may act for: itself, and dependants from the
   * token's guardian_of or Harbourside's own register.
   *
   * :param identity: {sub, guardianOf}.
   * :return: A list of patient IDs.
   */
  static actsFor(identity) {
    return [...new Set([identity.sub, ...identity.guardianOf, ...(HarbourService.GUARDIANS[identity.sub] || [])])];
  }

  /**
   * Describe a prescription for its patient.
   *
   * :param rx: The stored prescription.
   * :param today: "YYYY-MM-DD".
   * :return: Plain data.
   */
  static view(rx, today) {
    const expired = rx.status !== "dispensed" && rx.validUntil < today;
    return {
      rxCode: rx.code,
      patientId: rx.patientId,
      pharmacy: HarbourService.NAME,
      prescriber: rx.prescriberName,
      issued: rx.issued,
      validUntil: rx.validUntil,
      status: expired ? "expired" : rx.status,
      medicines: rx.items.map((item) => ({
        name: item.name, strength: item.strength, form: item.form, quantity: item.quantity, dosageText: item.dosageText,
        stockedHere: Boolean(item.productId),
      })),
      collection: rx.collection,
      dispensedAt: rx.dispensedAt,
      claim: rx.claim ? {code: rx.claim.code, status: rx.claim.status, total: HarbourRules.euro(rx.claim.totalCents)} : null,
    };
  }

  /**
   * The signed-in patient's (and dependants') prescriptions at Harbourside.
   *
   * :param identity: The verified CareID identity.
   * :return: A promise of the answer.
   */
  async mine(identity) {
    const today = HarbourClock.local(this.now()).date;
    const list = await this.repo.prescriptions(HarbourService.actsFor(identity));
    return {status: 200, body: {ok: true, pharmacy: HarbourService.NAME, prescriptions: list.map((rx) => HarbourService.view(rx, today))}};
  }

  /**
   * Reserve a prescription: collection at the counter, a locker, or home delivery in a
   * zone and window. Sets the packs (and the locker box or delivery place) aside.
   *
   * :param identity: The verified CareID identity (scope prescriptions:send).
   * :param body: {rxCode, mode: "collect"|"locker"|"delivery", lockerId?, zone?, slotId?, addressLine?}.
   * :return: A promise of the answer.
   */
  async reserve(identity, body) {
    const bad = HarbourService.shape(body, {rxCode: "string", mode: "string", lockerId: "string?", zone: "string?", slotId: "string?", addressLine: "string?"});
    if (bad) {
      return bad;
    }
    const refuse = (reason, field, status = 422) => ({status: status, body: {ok: false, reason: reason, field: field}});
    if (!["collect", "locker", "delivery"].includes(body.mode)) {
      return refuse("mode must be collect, locker or delivery.", "mode");
    }
    if (body.mode === "locker" && !Object.hasOwn(HarbourCatalogue.LOCKERS, body.lockerId)) {
      return refuse("Choose a locker: quay-street or station.", "lockerId");
    }
    let zone = null;
    if (body.mode === "delivery") {
      zone = HarbourCatalogue.ZONES[body.zone];
      if (!zone) {
        return refuse(`Choose a delivery zone: ${Object.keys(HarbourCatalogue.ZONES).join(", ")}.`, "zone");
      }
      if (zone.feeCents === null) {
        return refuse("Harbourside delivers only inside Alderbrook. Choose collection or a locker.", "zone");
      }
      const address = typeof body.addressLine === "string" ? body.addressLine.trim() : "";
      if (address.length < 5 || address.length > 120) {
        return refuse("Give the delivery address in 5 to 120 characters.", "addressLine");
      }
      const problem = HarbourRules.windowProblem(body.slotId, this.now());
      if (problem) {
        return refuse(problem, "slotId");
      }
    }
    const allowed = HarbourService.actsFor(identity);
    const now = this.now();
    const today = HarbourClock.local(now).date;
    const result = await this.repo.reserve(body.rxCode, (snapshot, rx) => {
      if (!rx || !allowed.includes(rx.patientId)) {
        return {ok: false, status: 404, reason: "No prescription with that code for you at Harbourside.", field: "rxCode"};
      }
      if (rx.status !== "received") {
        return {ok: false, status: 409, reason: `This prescription is already ${rx.status}.`, field: "rxCode"};
      }
      if (rx.validUntil < today) {
        return {ok: false, status: 422, reason: "This prescription has expired. Ask the prescriber for a new one.", field: "rxCode"};
      }
      for (const item of rx.items) {
        if (!item.productId) {
          return {ok: false, status: 422, reason: `Harbourside does not stock ${item.name} ${item.strength}. Send it to another pharmacy.`, field: "rxCode"};
        }
        if (HarbourRules.free(snapshot, item.productId) < item.packs) {
          return {ok: false, status: 409, reason: `Harbourside does not have enough ${item.name} ${item.strength} in stock now.`, field: "rxCode"};
        }
      }
      const code = newCode("HRC-", 4);
      if (body.mode === "locker") {
        const locker = HarbourCatalogue.LOCKERS[body.lockerId];
        if ((snapshot.lockersInUse[body.lockerId] || 0) >= locker.boxes) {
          return {ok: false, status: 409, reason: `${locker.name} are all in use. Choose the other lockers or the counter.`, field: "lockerId"};
        }
        return {ok: true, collection: {mode: "locker", code: code, lockerId: body.lockerId, where: `${locker.name}, ${locker.where}`, pin: String(randomInt(1000, 10000)), readyFrom: HarbourRules.readyAt("locker", now)}};
      }
      if (body.mode === "delivery") {
        const window = HarbourCatalogue.WINDOWS.find((item) => body.slotId.endsWith(`@${item.id}`));
        if ((snapshot.windowsBooked[body.slotId] || 0) >= window.capacity) {
          return {ok: false, status: 409, reason: "That delivery window is full. Choose another one.", field: "slotId"};
        }
        const [date] = body.slotId.split("@");
        return {ok: true, collection: {
          mode: "delivery", code: code, zone: body.zone, slotId: body.slotId, when: `${HarbourClock.dateLabel(date)}, ${window.label}`,
          fee: HarbourRules.euro(zone.feeCents), addressLine: body.addressLine.trim(),
        }};
      }
      return {ok: true, collection: {mode: "collect", code: code, where: "At the counter, 22 Quay Street", readyFrom: HarbourRules.readyAt("store", now)}};
    });
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason, field: result.field}};
    }
    if (identity.scope.includes("claims:submit")) {
      await this.repo.recordConsent(result.rx.patientId);
    }
    return {status: 201, body: {ok: true, ...HarbourService.view(result.rx, today)}};
  }

  /**
   * Staff delete a prescription that is not dispensed yet.
   *
   * :param code: The prescription code.
   * :return: {status, body}.
   */
  async removePrescription(code) {
    const result = await this.repo.removePrescription(code);
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason}};
    }
    return {status: 200, body: {ok: true, rxCode: code, removed: true}};
  }

  /**
   * Dispense a prescription (staff): takes the packs off the shelf and makes the invoice: a record.push (kind
   * invoice), one basket.add per line and a "dispensed" notify, signed and queued for the registry. Never a claim to the insurer.
   *
   * :param code: The prescription code.
   * :return: A promise of the answer.
   */
  async dispense(code) {
    const now = this.now();
    const today = HarbourClock.local(now).date;
    const result = await this.repo.dispense(code, (snapshot, rx, patient) => {
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code at Harbourside."};
      }
      if (rx.status === "dispensed") {
        return {ok: false, status: 409, reason: "This prescription has already been dispensed."};
      }
      if (rx.validUntil < today) {
        return {ok: false, status: 422, reason: "This prescription has expired."};
      }
      // A reserved prescription's own packs are held for it.
      const held = {...snapshot.held};
      if (rx.status === "reserved") {
        for (const item of rx.items) {
          held[item.productId] = (held[item.productId] || 0) - item.packs;
        }
      }
      const view = {...snapshot, held: held};
      const takes = [];
      const lines = [];
      let totalCents = 0;
      for (const item of rx.items) {
        if (!item.productId) {
          return {ok: false, status: 422, reason: `Harbourside does not stock ${item.name} ${item.strength}.`};
        }
        if (HarbourRules.free(view, item.productId) < item.packs) {
          return {ok: false, status: 409, reason: `Not enough ${item.name} ${item.strength} on the shelf.`};
        }
        takes.push({sku: item.productId, packs: item.packs});
        const product = HarbourRules.BY_SKU.get(item.productId);
        const medicineCents = product.priceCents * item.packs;
        totalCents += HarbourService.DISPENSING_FEE_CENTS + medicineCents;
        lines.push({
          code: "RX-DISPENSE",
          quantity: 1,
          unitCents: HarbourService.DISPENSING_FEE_CENTS + medicineCents,
          amountCents: HarbourService.DISPENSING_FEE_CENTS + medicineCents,
          feeCents: HarbourService.DISPENSING_FEE_CENTS,
          medicineCents: medicineCents,
          description: `${product.title} × ${item.packs}`,
        });
      }
      const {invoice, messages} = HarbourV2.invoiceFor(rx, lines.map((line) => ({serviceCode: line.code, description: line.description, amountCents: line.amountCents})), today, this.apiHost);
      const shelfItems = rx.items.filter((item) => item.productId).map((item) => ({name: item.name, strength: item.strength, units: item.quantity}));
      return {ok: true, takes, invoice, messages, shelfItems, totalCents, dispensedAt: now.toISOString()};
    });
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason}};
    }
    const delivery = await this.deliverAll(result.messages);
    return {status: 200, body: {
      ok: true,
      rxCode: code,
      status: "dispensed",
      packs: result.takes,
      total: HarbourRules.euro(result.totalCents),
      invoice: {code: result.invoice.code, totalCents: result.invoice.totalCents, lines: result.invoice.lines, sentTo: "claim basket at the registry"},
      delivery,
    }};
  }

  /** Try to deliver the stored messages in order, waiting at most a few seconds; the outbox keeps going. */
  async deliverAll(messages) {
    const results = [];
    const run = (async () => {
      for (const m of messages) {
        results.push(this.outbox ? await this.outbox.deliver({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}).catch(() => "queued") : "queued");
      }
    })();
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, HarbourService.INLINE_SEND_MS).unref())]);
    return messages.map((m, i) => ({kind: m.kind, ref: m.ref, status: results[i] || "queued"}));
  }

  /**
   * The staff overview: prescriptions on file and the claims log.
   *
   * :return: A promise of the answer.
   */
  async overview() {
    const today = HarbourClock.local(this.now()).date;
    const list = await this.repo.prescriptions(null);
    return {status: 200, body: {ok: true, prescriptions: list.map((rx) => HarbourService.view(rx, today)), claims: await this.repo.claims(),
      invoices: await this.repo.invoices(), messages: await this.repo.v2Messages(20)}};
  }

  /**
   * Staff: mark a click and collect order collected. Its packs leave the shelf.
   *
   * :param code: The order code.
   * :return: A promise of the answer.
   */
  async collect(code) {
    const result = await this.repo.collectOrder(code);
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason}};
    }
    return {status: 200, body: {ok: true, collected: result.order}};
  }

  /**
   * Staff: put this site's own records back to the demo's start (seeded stock and
   * prescriptions; no orders, reservations or claims). One transaction in the repository.
   *
   * Without demo (the default, staff reset-demo and demo/clear) no patient data is left.
   *
   * :param options: {demo}: true for the patient demo data (demo/load).
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    await this.repo.resetDemo({demo});
    const overview = await this.overview();
    return {status: 200, body: {...overview.body, reset: {skus: Object.keys(HarbourCatalogue.SEED_STOCK).length, prescriptions: overview.body.prescriptions.length}}};
  }
}
