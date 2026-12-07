// Linden Pharmacy's business operations on its own database. The rules are the same
// modules the page and the agents use (../../js/), so the server and the page always
// agree. In the container, the Dockerfile copies those files to /app/js/.
import { LindenClock } from "../../js/linden-clock.js";
import { LindenData } from "../../js/linden-data.js";
import { LindenPage } from "../../js/linden-page.js";
import { LindenRules } from "../../js/linden-rules.js";
import { newCode } from "./codes.js";
import { LindenV2 } from "./v2-list.js";

/**
 * Validates requests and runs them on a repository (PgRepository or MemoryRepository).
 * Every method returns {status, body}.
 */
export class LindenService {
  static PROVIDER = "pharmacy-linden";
  static NAME = "Linden Pharmacy";
  static DATA_SOURCE = "live stock from Linden Pharmacy's server";
  static INSURER = "Meridian Health Mutual";
  /** The dispensing fee of the shared RX-DISPENSE service code, in cents. */
  static DISPENSING_FEE_CENTS = 450;
  /** How long the first registry sends may hold the staff answer. */
  static INLINE_SEND_MS = 6000;
  /** Who may send prescriptions here: registry provider types. */
  static PRESCRIBERS = ["clinic", "hospital"];

  /**
   * Linden's own register of the patients it serves: insurer plan, member number, and
   * a legacy consent flag (kept for old data; Linden never claims from the insurer:
   * every bill goes to the patient's claim basket and the patient chooses what to send).
   */
  static PATIENTS = [
    {patientId: "CR-1001", plan: "Meridian Silver", memberNumber: "MHM-55102", claimsConsent: true},
    {patientId: "CR-1002", plan: "Meridian Gold", memberNumber: "MHM-55217", claimsConsent: false},
    {patientId: "CR-1003", plan: "Meridian Basic", memberNumber: "MHM-55388", claimsConsent: true},
    {patientId: "CR-1004", plan: "Meridian Gold", memberNumber: "MHM-55401", claimsConsent: true},
  ];

  /** Guardians in Linden's register: CR-1003 collects for CR-1004. */
  static GUARDIANS = {"CR-1003": ["CR-1004"]};

  /** Prescriptions on file when the demo starts (as if received from the clinic earlier). */
  static SEED_PRESCRIPTIONS = [
    {
      code: "WS-RX-L3V9", patientId: "CR-1003", sender: "clinic", prescriberName: "Dr Amara Okafor",
      issued: "2026-11-20", validUntil: "2027-02-20", status: "received",
      items: [
        {name: "Levothyroxine", strength: "50 micrograms", form: "tablets", quantity: 28, dosageText: "One tablet each morning."},
        {name: "Amlodipine", strength: "5 mg", form: "tablets", quantity: 28, dosageText: "One tablet daily."},
      ],
    },
    {
      code: "WS-RX-J4S2", patientId: "CR-1004", sender: "clinic", prescriberName: "Dr Amara Okafor",
      issued: "2026-11-10", validUntil: "2027-05-10", status: "received",
      items: [
        {name: "Salbutamol", strength: "100 micrograms/dose", form: "inhaler", quantity: 1, dosageText: "Two puffs when needed for wheeze."},
      ],
    },
  ];

  /**
   * :param options: repo, outbox (or null), now (function returning a Date).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox ?? null;
    this.now = options.now ?? LindenClock.now;
    this.apiHost = (options.apiHost || LindenV2.API_HOST).replace(/\/$/, "");
  }

  /** Public: where Linden is, its hours, and whether it delivers. */
  async info() {
    return {status: 200, body: {ok: true, provider: LindenService.PROVIDER, ...(await this.repo.info())}};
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
    const read = LindenV2.readHold(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: read.field}};
    }
    const plan = LindenV2.holdLines(await this.repo.shelf(), read.items);
    if (plan.reason) {
      return {status: 409, body: {ok: false, reason: plan.reason, field: "items"}};
    }
    const now = new Date(this.now());
    const until = new Date(now.getTime() + LindenV2.HOLD_HOURS * 3600000).toISOString();
    if (!(await this.repo.addItemHolds(read.ref, plan.lines.map(({sku, packs}) => ({sku, packs})), until, now.toISOString()))) {
      return {status: 409, body: {ok: false, reason: "That reference already holds items here, or too many holds are open. Nothing was held.", field: "ref"}};
    }
    return {status: 201, body: {ok: true, hold: {ref: read.ref, heldUntil: until, items: plan.lines.map(({product, packs}) => ({product, packs}))}}};
  }

  async checkList(body) {
    const read = LindenV2.readItems(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: "items"}};
    }
    const items = LindenV2.checkList(await this.repo.shelf(), read.items);
    const info = await this.repo.info();
    return {status: 200, body: {ok: true, provider: LindenService.PROVIDER, pharmacy: info.name, address: info.address, lat: info.lat, lon: info.lon,
      allInStock: items.every((item) => item.inStock), items, dataSource: LindenService.DATA_SOURCE}};
  }

  /**
   * Make the item fields the dispensary keeps: the matched product and packs needed.
   *
   * :param item: {name, strength, form, quantity, dosageText}.
   * :return: The item with productId and packs (null and 0 when Linden does not stock it).
   */
  static matchItem(item) {
    const product = LindenRules.matchPrescribed({name: `${item.name} ${item.form || ""}`, strength: item.strength});
    return {...item, productId: product ? product.id : null, packs: product ? LindenRules.packsFor(product, item.quantity) : 0};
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
    return {status: 200, body: {ok: true, ...LindenPage.stateOf(snapshot, LindenService.DATA_SOURCE, this.now()), inventory: snapshot}};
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
    const answer = LindenRules.findMedicine(await this.repo.snapshot(), args, LindenClock.local(this.now()).date);
    return answer.ok
      ? {status: 200, body: {...answer, dataSource: LindenService.DATA_SOURCE}}
      : LindenService.refuse(answer);
  }

  /**
   * Book the pharmacist. Takes no personal details.
   *
   * :param body: {service, slotStart, topic}.
   * :return: A promise of the answer.
   */
  async book(body) {
    const bad = LindenService.shape(body, {service: "string", slotStart: "string", topic: "string"});
    if (bad) {
      return bad;
    }
    const now = this.now();
    const result = await this.repo.book((snapshot) => LindenRules.checkBooking(snapshot, body, now), () => newCode("LIN-", 4));
    if (!result.ok) {
      return LindenService.refuse(result, result.field === "slotStart" && /booked/.test(result.reason) ? 409 : 422);
    }
    return {status: 201, body: {ok: true, code: result.code, version: result.version, ...result.summary}};
  }

  /**
   * Take a compounding request. Takes no personal details.
   *
   * :param body: {formulaId, quantity, neededBy, hasPrescription}.
   * :return: A promise of the answer.
   */
  async compound(body) {
    const bad = LindenService.shape(body, {formulaId: "string", quantity: "integer", neededBy: "string", hasPrescription: "boolean"});
    if (bad) {
      return bad;
    }
    const today = LindenClock.local(this.now()).date;
    const result = await this.repo.compound((snapshot) => LindenRules.checkCompounding(snapshot, body, today), () => newCode("LCX-", 4));
    if (!result.ok) {
      return LindenService.refuse(result);
    }
    return {status: 201, body: {ok: true, code: result.code, version: result.version, ...result.summary}};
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
    const bad = LindenService.shape(body, {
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
    if (body.pharmacy !== LindenService.PROVIDER) {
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
    if (!LindenClock.isDate(body.validUntil) || (body.issued !== undefined && (!LindenClock.isDate(body.issued) || body.issued > body.validUntil))) {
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
      items.push(LindenService.matchItem({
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
    const today = LindenClock.local(this.now()).date;
    return {status: 201, body: {
      ok: true,
      rxCode: rx.code,
      status: "received",
      pharmacy: LindenService.NAME,
      items: items.map((item) => ({
        name: item.name,
        strength: item.strength,
        stockedHere: Boolean(item.productId),
        inStockNow: Boolean(item.productId) && LindenRules.freePacks(snapshot, item.productId, today) >= item.packs,
      })),
    }};
  }

  /**
   * The patient IDs a CareID identity may act for: itself, and dependants from the
   * token's guardian_of or Linden's own register.
   *
   * :param identity: {sub, guardianOf}.
   * :return: A list of patient IDs.
   */
  static actsFor(identity) {
    return [...new Set([identity.sub, ...identity.guardianOf, ...(LindenService.GUARDIANS[identity.sub] || [])])];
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
      pharmacy: LindenService.NAME,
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
      claim: rx.claim ? {code: rx.claim.code, status: rx.claim.status, total: LindenRules.euro(rx.claim.totalCents)} : null,
    };
  }

  /**
   * The signed-in patient's (and dependants') prescriptions at Linden.
   *
   * :param identity: The verified CareID identity.
   * :return: A promise of the answer.
   */
  async mine(identity) {
    const today = LindenClock.local(this.now()).date;
    const list = await this.repo.prescriptions(LindenService.actsFor(identity));
    return {status: 200, body: {ok: true, pharmacy: LindenService.NAME, prescriptions: list.map((rx) => LindenService.view(rx, today))}};
  }

  /**
   * When a reserved prescription can be collected: an hour from now, in opening hours.
   *
   * :param now: The current instant.
   * :return: A readable time, such as "Tue 24 Nov 2026, from 10:15".
   */
  static readyFrom(now) {
    const local = LindenClock.local(now);
    const soonest = Math.ceil((local.minutes + 60) / 15) * 15;
    for (let day = 0; day < 8; day += 1) {
      const date = LindenClock.addDays(local.date, day);
      const hours = LindenData.OPENING[LindenClock.weekday(date)];
      if (!hours) {
        continue;
      }
      const opens = LindenClock.minutes(hours[0]);
      const closes = LindenClock.minutes(hours[1]);
      const at = day === 0 ? Math.max(soonest, opens) : opens;
      if (at < closes) {
        const time = `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
        return `${LindenClock.dateLabel(date)}, from ${time}`;
      }
    }
    return "Ask the shop";
  }

  /**
   * Reserve a prescription for collection (click and collect). Linden does not deliver.
   * Sets the packs aside, so nobody else takes them.
   *
   * :param identity: The verified CareID identity (scope prescriptions:send).
   * :param body: {rxCode, mode}.
   * :return: A promise of the answer.
   */
  async reserve(identity, body) {
    const bad = LindenService.shape(body, {rxCode: "string", mode: "string"});
    if (bad) {
      return bad;
    }
    if (body.mode === "delivery") {
      return {status: 422, body: {ok: false, reason: "Linden Pharmacy does not deliver. Choose collection, or send the prescription to Harbourside Chemist, which delivers.", field: "mode"}};
    }
    if (body.mode !== "collect") {
      return {status: 422, body: {ok: false, reason: "mode must be collect.", field: "mode"}};
    }
    const allowed = LindenService.actsFor(identity);
    const now = this.now();
    const today = LindenClock.local(now).date;
    const result = await this.repo.reserve(body.rxCode, (snapshot, rx) => {
      if (!rx || !allowed.includes(rx.patientId)) {
        return {ok: false, status: 404, reason: "No prescription with that code for you at Linden.", field: "rxCode"};
      }
      if (rx.status !== "received") {
        return {ok: false, status: 409, reason: `This prescription is already ${rx.status}.`, field: "rxCode"};
      }
      if (rx.validUntil < today) {
        return {ok: false, status: 422, reason: "This prescription has expired. Ask the prescriber for a new one.", field: "rxCode"};
      }
      for (const item of rx.items) {
        if (!item.productId) {
          return {ok: false, status: 422, reason: `Linden does not stock ${item.name} ${item.strength}. Send it to another pharmacy.`, field: "rxCode"};
        }
        if (LindenRules.freePacks(snapshot, item.productId, today) < item.packs) {
          return {ok: false, status: 409, reason: `Linden does not have enough ${item.name} ${item.strength} in stock now.`, field: "rxCode"};
        }
      }
      return {ok: true, collection: {mode: "collect", code: newCode("LRC-", 4), readyFrom: LindenService.readyFrom(now), where: "Linden Pharmacy, 3 Linden Row"}};
    });
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason, field: result.field}};
    }
    if (identity.scope.includes("claims:submit")) {
      await this.repo.recordConsent(result.rx.patientId);
    }
    return {status: 201, body: {ok: true, ...LindenService.view(result.rx, today)}};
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
   * Dispense a prescription (staff): takes the packs off the shelf, first expiry first,
   * and makes the invoice: a record.push (kind invoice), one basket.add per line and a
   * "dispensed" notify, signed and queued for the registry. Never a claim to the insurer.
   *
   * :param code: The prescription code.
   * :return: A promise of the answer.
   */
  async dispense(code) {
    const now = this.now();
    const today = LindenClock.local(now).date;
    const result = await this.repo.dispense(code, (snapshot, rx, patient) => {
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code at Linden."};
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
          return {ok: false, status: 422, reason: `Linden does not stock ${item.name} ${item.strength}.`};
        }
        if (LindenRules.freePacks(view, item.productId, today) < item.packs) {
          return {ok: false, status: 409, reason: `Not enough ${item.name} ${item.strength} on the shelf.`};
        }
        let left = item.packs;
        for (const line of LindenRules.usableLines(view, item.productId, today)) {
          const take = Math.min(left, line.packs);
          if (take > 0) {
            takes.push({productId: item.productId, batch: line.batch, packs: take});
            left -= take;
          }
        }
        const product = LindenRules.PRODUCTS.get(item.productId);
        const medicineCents = product.priceCents * item.packs;
        totalCents += LindenService.DISPENSING_FEE_CENTS + medicineCents;
        lines.push({
          code: "RX-DISPENSE",
          quantity: 1,
          unitCents: LindenService.DISPENSING_FEE_CENTS + medicineCents,
          amountCents: LindenService.DISPENSING_FEE_CENTS + medicineCents,
          feeCents: LindenService.DISPENSING_FEE_CENTS,
          medicineCents: medicineCents,
          description: `${product.name} × ${item.packs}`,
        });
      }
      const {invoice, messages} = LindenV2.invoiceFor(rx, lines.map((line) => ({serviceCode: line.code, description: line.description, amountCents: line.amountCents})), today, this.apiHost);
      const shelfItems = rx.items.filter((item) => item.productId).map((item) => {
        const product = LindenRules.PRODUCTS.get(item.productId);
        return {name: product.generic, strength: product.strength, units: product.unitsPerPack * item.packs};
      });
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
      batches: result.takes,
      total: LindenRules.euro(result.totalCents),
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
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, LindenService.INLINE_SEND_MS).unref())]);
    return messages.map((m, i) => ({kind: m.kind, ref: m.ref, status: results[i] || "queued"}));
  }

  /**
   * The staff overview: prescriptions on file and the claims log.
   *
   * :return: A promise of the answer.
   */
  async overview() {
    const today = LindenClock.local(this.now()).date;
    const list = await this.repo.prescriptions(null);
    return {status: 200, body: {ok: true, prescriptions: list.map((rx) => LindenService.view(rx, today)), claims: await this.repo.claims(),
      invoices: await this.repo.invoices(), messages: await this.repo.v2Messages(20)}};
  }

  /**
   * Staff: put this site's own records back to the demo's start (seeded stock and
   * batches, seeded prescriptions, no reservations, bookings, compounding requests or
   * claims). One transaction in the repository.
   *
   * Without demo (the default, staff reset-demo and demo/clear) no patient data is left.
   *
   * :param options: {demo}: true for the patient demo data (demo/load).
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    await this.repo.resetDemo({demo});
    const overview = await this.overview();
    const snapshot = await this.repo.snapshot();
    return {status: 200, body: {...overview.body, reset: {stockLines: snapshot.lines.length, prescriptions: overview.body.prescriptions.length}}};
  }
}
