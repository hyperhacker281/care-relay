// Oakfield 24h Pharmacy's business operations on its own database. The rules are the same
// modules the page and the agents use (../../js/), so the server and the page always
// agree. In the container, the Dockerfile copies those files to /app/js/.
import { OakfieldClock } from "../../js/oakfield-clock.js";
import { OakfieldFormulary } from "../../js/oakfield-formulary.js";
import { OakfieldPage } from "../../js/oakfield-page.js";
import { OakfieldRules } from "../../js/oakfield-rules.js";
import { newCode } from "./codes.js";
import { OakfieldV2 } from "./v2-list.js";

/**
 * Validates requests and runs them on a repository (PgRepository or MemoryRepository).
 * Every method returns {status, body}.
 */
export class OakfieldService {
  static PROVIDER = "pharmacy-oakfield";
  static NAME = "Oakfield 24h Pharmacy";
  static DATA_SOURCE = "live stock from Oakfield 24h Pharmacy's server";
  static INSURER = "Meridian Health Mutual";
  /** The dispensing fee of the shared RX-DISPENSE service code, in cents. */
  static DISPENSING_FEE_CENTS = 450;
  /** How long the first registry sends may hold the staff answer. */
  static INLINE_SEND_MS = 6000;
  /** Who may send prescriptions here: registry provider types. */
  static PRESCRIBERS = ["clinic", "hospital"];

  /**
   * Oakfield's own register of the patients it serves: insurer plan, member number, and
   * a legacy consent flag (kept for old data; Oakfield never claims from the insurer:
   * every bill goes to the patient's claim basket and the patient chooses what to send).
   */
  static PATIENTS = [
    {patientId: "CR-1001", plan: "Meridian Silver", memberNumber: "MHM-55102", claimsConsent: true},
    {patientId: "CR-1002", plan: "Meridian Gold", memberNumber: "MHM-55217", claimsConsent: false},
    {patientId: "CR-1003", plan: "Meridian Basic", memberNumber: "MHM-55388", claimsConsent: true},
    {patientId: "CR-1004", plan: "Meridian Gold", memberNumber: "MHM-55401", claimsConsent: true},
  ];

  /** Guardians in Oakfield's register: CR-1003 collects for CR-1004. */
  static GUARDIANS = {"CR-1003": ["CR-1004"]};

  /** Prescriptions on file when the demo starts (as if received earlier). */
  static SEED_PRESCRIPTIONS = [
    {
      code: "WS-RX-N5Q8", patientId: "CR-1003", sender: "clinic", prescriberName: "Dr Amara Okafor",
      issued: "2026-11-19", validUntil: "2027-05-19", status: "received",
      items: [
        {name: "Insulin glargine", strength: "100 units/ml", form: "pre-filled pen", quantity: 5, dosageText: "18 units at bedtime, as agreed with the diabetes nurse."},
      ],
    },
    {
      code: "AGH-RX-4T7D", patientId: "CR-1004", sender: "hospital", prescriberName: "Dr Lena Park",
      issued: "2026-11-23", validUntil: "2026-12-07", status: "received",
      items: [
        {name: "Amoxicillin", strength: "250 mg/5 ml", form: "oral suspension", quantity: 100, dosageText: "5 ml three times a day for 5 days."},
      ],
    },
  ];

  /**
   * :param options: repo, outbox (or null), now (function returning a Date).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox ?? null;
    this.now = options.now ?? OakfieldClock.now;
    this.apiHost = (options.apiHost || OakfieldV2.API_HOST).replace(/\/$/, "");
  }

  /** Public: where Oakfield is, its hours, and whether it delivers. */
  async info() {
    return {status: 200, body: {ok: true, provider: OakfieldService.PROVIDER, ...(await this.repo.info())}};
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
    const read = OakfieldV2.readHold(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: read.field}};
    }
    const plan = OakfieldV2.holdLines(await this.repo.shelf(), read.items);
    if (plan.reason) {
      return {status: 409, body: {ok: false, reason: plan.reason, field: "items"}};
    }
    const now = new Date(this.now());
    const until = new Date(now.getTime() + OakfieldV2.HOLD_HOURS * 3600000).toISOString();
    if (!(await this.repo.addItemHolds(read.ref, plan.lines.map(({sku, packs}) => ({sku, packs})), until, now.toISOString()))) {
      return {status: 409, body: {ok: false, reason: "That reference already holds items here, or too many holds are open. Nothing was held.", field: "ref"}};
    }
    return {status: 201, body: {ok: true, hold: {ref: read.ref, heldUntil: until, items: plan.lines.map(({product, packs}) => ({product, packs}))}}};
  }

  async checkList(body) {
    const read = OakfieldV2.readItems(body);
    if (read.reason) {
      return {status: 422, body: {ok: false, reason: read.reason, field: "items"}};
    }
    const items = OakfieldV2.checkList(await this.repo.shelf(), read.items);
    const info = await this.repo.info();
    return {status: 200, body: {ok: true, provider: OakfieldService.PROVIDER, pharmacy: info.name, address: info.address, lat: info.lat, lon: info.lon,
      allInStock: items.every((item) => item.inStock), items, dataSource: OakfieldService.DATA_SOURCE}};
  }


  /**
   * Make the item fields the dispensary keeps: the matched product and packs needed.
   *
   * :param item: {name, strength, form, quantity, dosageText}.
   * :return: The item with productId and packs (null and 0 when Oakfield does not stock it).
   */
  static matchItem(item) {
    const product = OakfieldRules.matchPrescribed(item);
    return {...item, productId: product ? product.code : null, packs: product ? OakfieldRules.packsFor(product, item.quantity) : 0};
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
    return {status: 200, body: {ok: true, ...OakfieldPage.stateOf(snapshot, OakfieldService.DATA_SOURCE, this.now()), stock: snapshot}};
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
    const answer = OakfieldRules.search(await this.repo.snapshot(), args);
    return answer.ok
      ? {status: 200, body: {...answer, dataSource: OakfieldService.DATA_SOURCE}}
      : OakfieldService.refuse(answer);
  }

  /**
   * The emergency supply rule for a medicine: GET emergency-supply?medicine=.
   *
   * :param query: The URL's search parameters.
   * :return: A promise of the answer.
   */
  async emergencySupply(query) {
    const answer = OakfieldRules.emergencySupply(await this.repo.snapshot(), {medicine: String(query.get("medicine") || "").slice(0, 80)}, this.now());
    return answer.ok ? {status: 200, body: answer} : OakfieldService.refuse(answer);
  }

  /**
   * Send the courier to a hospital ward. Takes the ward's reference, never a patient's
   * name; the packs leave the shelf at once.
   *
   * :param body: {wardId, wardReference, code, packs, urgency, expectedVersion}.
   * :return: A promise of the answer.
   */
  async courier(body) {
    const bad = OakfieldService.shape(body, {wardId: "string", wardReference: "string", code: "string", packs: "integer", urgency: "string", expectedVersion: "integer"});
    if (bad) {
      return bad;
    }
    const result = await this.repo.dispatchCourier((snapshot) => OakfieldRules.checkCourier(snapshot, body), () => newCode("OAK-C-", 4));
    if (!result.ok) {
      return OakfieldService.refuse(result, result.field === "expectedVersion" || (result.field === "packs" && /on hand/.test(result.reason)) ? 409 : 422);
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
    const bad = OakfieldService.shape(body, {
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
    if (body.pharmacy !== OakfieldService.PROVIDER) {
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
    if (!OakfieldClock.isDate(body.validUntil) || (body.issued !== undefined && (!OakfieldClock.isDate(body.issued) || body.issued > body.validUntil))) {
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
      items.push(OakfieldService.matchItem({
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
      pharmacy: OakfieldService.NAME,
      items: items.map((item) => ({
        name: item.name,
        strength: item.strength,
        stockedHere: Boolean(item.productId),
        inStockNow: Boolean(item.productId) && OakfieldRules.free(snapshot, item.productId) >= item.packs,
      })),
    }};
  }

  /**
   * The patient IDs a CareID identity may act for: itself, and dependants from the
   * token's guardian_of or Oakfield's own register.
   *
   * :param identity: {sub, guardianOf}.
   * :return: A list of patient IDs.
   */
  static actsFor(identity) {
    return [...new Set([identity.sub, ...identity.guardianOf, ...(OakfieldService.GUARDIANS[identity.sub] || [])])];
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
      pharmacy: OakfieldService.NAME,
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
      claim: rx.claim ? {code: rx.claim.code, status: rx.claim.status, total: OakfieldRules.euro(rx.claim.totalCents)} : null,
    };
  }

  /**
   * The signed-in patient's (and dependants') prescriptions at Oakfield.
   *
   * :param identity: The verified CareID identity.
   * :return: A promise of the answer.
   */
  async mine(identity) {
    const today = OakfieldClock.local(this.now()).date;
    const list = await this.repo.prescriptions(OakfieldService.actsFor(identity));
    return {status: 200, body: {ok: true, pharmacy: OakfieldService.NAME, prescriptions: list.map((rx) => OakfieldService.view(rx, today))}};
  }

  /**
   * When a reserved prescription is ready: 30 minutes from now, at any hour.
   *
   * :param now: The current instant.
   * :return: A readable time, and the hatch at night.
   */
  static readyFrom(now) {
    const ready = new Date(now.getTime() + 30 * 60000);
    const local = OakfieldClock.local(ready);
    return `${OakfieldClock.dateLabel(local.date)}, from ${local.time}${OakfieldRules.isNight(ready) ? ", at the night hatch" : ""}`;
  }

  /**
   * Reserve a prescription for collection, at any hour. Oakfield does not deliver to
   * homes. Sets the packs aside.
   *
   * :param identity: The verified CareID identity (scope prescriptions:send).
   * :param body: {rxCode, mode}.
   * :return: A promise of the answer.
   */
  async reserve(identity, body) {
    const bad = OakfieldService.shape(body, {rxCode: "string", mode: "string"});
    if (bad) {
      return bad;
    }
    if (body.mode === "delivery") {
      return {status: 422, body: {ok: false, reason: "Oakfield does not deliver to homes. Collect at any hour, or send the prescription to Harbourside Chemist, which delivers.", field: "mode"}};
    }
    if (body.mode !== "collect") {
      return {status: 422, body: {ok: false, reason: "mode must be collect.", field: "mode"}};
    }
    const allowed = OakfieldService.actsFor(identity);
    const now = this.now();
    const today = OakfieldClock.local(now).date;
    const result = await this.repo.reserve(body.rxCode, (snapshot, rx) => {
      if (!rx || !allowed.includes(rx.patientId)) {
        return {ok: false, status: 404, reason: "No prescription with that code for you at Oakfield.", field: "rxCode"};
      }
      if (rx.status !== "received") {
        return {ok: false, status: 409, reason: `This prescription is already ${rx.status}.`, field: "rxCode"};
      }
      if (rx.validUntil < today) {
        return {ok: false, status: 422, reason: "This prescription has expired. Ask the prescriber for a new one.", field: "rxCode"};
      }
      for (const item of rx.items) {
        if (!item.productId) {
          return {ok: false, status: 422, reason: `Oakfield does not stock ${item.name} ${item.strength}. Send it to another pharmacy.`, field: "rxCode"};
        }
        if (OakfieldRules.free(snapshot, item.productId) < item.packs) {
          return {ok: false, status: 409, reason: `Oakfield has no ${item.name} ${item.strength} on hand now. See the shortage register, or send the prescription to another pharmacy.`, field: "rxCode"};
        }
      }
      return {ok: true, collection: {mode: "collect", code: newCode("ORC-", 4), readyFrom: OakfieldService.readyFrom(now), where: "Oakfield 24h Pharmacy, 1 Oakfield Road"}};
    });
    if (!result.ok) {
      return {status: result.status, body: {ok: false, reason: result.reason, field: result.field}};
    }
    if (identity.scope.includes("claims:submit")) {
      await this.repo.recordConsent(result.rx.patientId);
    }
    return {status: 201, body: {ok: true, ...OakfieldService.view(result.rx, today)}};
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
    const today = OakfieldClock.local(now).date;
    const result = await this.repo.dispense(code, (snapshot, rx, patient) => {
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code at Oakfield."};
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
          return {ok: false, status: 422, reason: `Oakfield does not stock ${item.name} ${item.strength}.`};
        }
        if (OakfieldRules.free(view, item.productId) < item.packs) {
          return {ok: false, status: 409, reason: `Not enough ${item.name} ${item.strength} on hand.`};
        }
        takes.push({code: item.productId, packs: item.packs});
        const product = OakfieldRules.BY_CODE.get(item.productId);
        const medicineCents = product.priceCents * item.packs;
        totalCents += OakfieldService.DISPENSING_FEE_CENTS + medicineCents;
        lines.push({
          code: "RX-DISPENSE",
          quantity: 1,
          unitCents: OakfieldService.DISPENSING_FEE_CENTS + medicineCents,
          amountCents: OakfieldService.DISPENSING_FEE_CENTS + medicineCents,
          feeCents: OakfieldService.DISPENSING_FEE_CENTS,
          medicineCents: medicineCents,
          description: `${product.presentation} × ${item.packs}`,
        });
      }
      const {invoice, messages} = OakfieldV2.invoiceFor(rx, lines.map((line) => ({serviceCode: line.code, description: line.description, amountCents: line.amountCents})), today, this.apiHost);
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
      total: OakfieldRules.euro(result.totalCents),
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
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, OakfieldService.INLINE_SEND_MS).unref())]);
    return messages.map((m, i) => ({kind: m.kind, ref: m.ref, status: results[i] || "queued"}));
  }

  /**
   * The staff overview: prescriptions on file and the claims log.
   *
   * :return: A promise of the answer.
   */
  async overview() {
    const today = OakfieldClock.local(this.now()).date;
    const list = await this.repo.prescriptions(null);
    return {status: 200, body: {ok: true, prescriptions: list.map((rx) => OakfieldService.view(rx, today)), claims: await this.repo.claims(),
      invoices: await this.repo.invoices(), messages: await this.repo.v2Messages(20)}};
  }

  /**
   * Staff: put this site's own records back to the demo's start: seeded packs on hand
   * (with the last 2 amoxicillin suspension bottles), the seeded prescriptions inbox, and
   * no reservations, couriers or claims. One transaction in the repository. The shortage
   * register is fixed data in js/oakfield-formulary.js, so it is the seed already.
   *
   * Without demo (the default, staff reset-demo and demo/clear) no patient data is left.
   *
   * :param options: {demo}: true for the patient demo data (demo/load).
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    await this.repo.resetDemo({demo});
    const overview = await this.overview();
    return {status: 200, body: {...overview.body, reset: {lines: Object.keys(OakfieldFormulary.SEED_ON_HAND).length, prescriptions: overview.body.prescriptions.length, shortages: OakfieldFormulary.SHORTAGES.length}}};
  }
}
