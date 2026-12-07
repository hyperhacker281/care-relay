import { LindenData } from "../../js/linden-data.js";
import { newCode } from "./codes.js";

/**
 * Linden Pharmacy v2 (docs/care-v2.md §4 "pharmacy"): where the shop is, the list stock
 * check the patient hub asks (`check_list`), and the invoice a dispense makes. Invoices go
 * to the patient's profile and claim basket at the registry (record.push + basket.add +
 * notify), signed and queued in `outbound_messages`. Nothing is sent to the insurer.
 */
export class LindenV2 {
  static API_HOST = "https://carerelay-api.ritechy.com";

  static INBOX = {
    record_push: "/registry/api/records/inbox",
    notify: "/registry/api/notifications/inbox",
    basket_add: "/registry/api/basket/inbox",
  };

  /** The nearest of the three to the demo patients (about 0.2 km from 7 Mill Lane). */
  static INFO = {
    name: "Linden Pharmacy",
    address: "3 Linden Row, Alderbrook",
    lat: 52.0442,
    lon: -1.2875,
    phone: "555-0140",
    delivery: false,
    hours: {mon: "08:30-18:00", tue: "08:30-18:00", wed: "08:30-18:00", thu: "08:30-18:00", fri: "08:30-18:00", sat: "09:00-13:00", sun: null},
  };

  /**
   * The list check reads the same stock the staff dispense from (the batch / pack stock,
   * less packs held for reservations), one row per catalogue product, qty in units. When a
   * product is out, its expected restock date comes from here. The demo prescription list
   * (atorvastatin 20 mg, salbutamol inhaler, amlodipine 5 mg) finds Linden without
   * atorvastatin 20 mg, Harbourside with only the atorvastatin, and Oakfield with all three.
   */
  static RESTOCK = {"atorva-20": "2026-12-02"};

  /** One list-check row. */
  static row(sku, generic, strength, form, packSize, priceCents, rxOnly, packs) {
    const words = String(generic).replace(/_/g, " ");
    const qty = Math.max(0, packs) * packSize;
    return {sku, name: words.charAt(0).toUpperCase() + words.slice(1), generic: words, strength, form, packSize, priceCents, rxOnly, qty,
      restockDate: qty ? null : LindenV2.RESTOCK[sku] ?? null};
  }

  /** :param snapshot: The repository's stock snapshot. :return: The list-check rows. */
  static shelfFrom(snapshot) {
    const packs = {};
    for (const line of snapshot.lines || []) {
      packs[line.productId] = (packs[line.productId] || 0) + line.packs;
    }
    return LindenData.PRODUCTS.map((p) => LindenV2.row(p.id, p.generic, p.strength, p.form, p.unitsPerPack, p.priceCents, p.prescriptionOnly,
      (packs[p.id] || 0) - ((snapshot.held || {})[p.id] || 0)));
  }

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS pharmacy_info (
      id            smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      name          text NOT NULL,
      address       text NOT NULL,
      lat           numeric(9, 6) NOT NULL,
      lon           numeric(9, 6) NOT NULL,
      phone         text NOT NULL,
      opening_hours jsonb NOT NULL,
      delivery      boolean NOT NULL DEFAULT false,
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
    DROP TABLE IF EXISTS shelf;
    CREATE TABLE IF NOT EXISTS invoices (
      code        text PRIMARY KEY,
      rx_code     text NOT NULL UNIQUE,
      patient_id  text NOT NULL,
      lines       jsonb NOT NULL,
      total_cents integer NOT NULL CHECK (total_cents >= 0),
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id              bigserial PRIMARY KEY,
      kind            text NOT NULL CHECK (kind IN ('record_push', 'notify', 'basket_add')),
      ref             text NOT NULL,
      url             text NOT NULL,
      payload         text NOT NULL,
      status          text NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts        integer NOT NULL DEFAULT 0,
      last_error      text,
      next_attempt_at timestamptz,
      sent_at         timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS outbound_due ON outbound_messages (next_attempt_at) WHERE status = 'queued';
    -- Agent mesh: packs a verified clinic or hospital holds for 2 hours under a non-personal REF code.
    CREATE TABLE IF NOT EXISTS item_holds (
      id         bigserial PRIMARY KEY,
      ref        text NOT NULL CHECK (ref ~ '^REF-[A-Z0-9]{6}$'),
      sku        text NOT NULL,
      packs      integer NOT NULL CHECK (packs > 0),
      held_until timestamptz NOT NULL
    );
  `;

  /** Create the v2 tables (idempotent) and write the info. */
  static async migrate(client) {
    await client.query(LindenV2.SCHEMA);
    const i = LindenV2.INFO;
    await client.query(`INSERT INTO pharmacy_info (id, name, address, lat, lon, phone, opening_hours, delivery) VALUES (1, $1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (id) DO UPDATE SET name = $1, address = $2, lat = $3, lon = $4, phone = $5, opening_hours = $6, delivery = $7, updated_at = now()`,
    [i.name, i.address, i.lat, i.lon, i.phone, JSON.stringify(i.hours), i.delivery]);
  }

  /** Inside reset-demo's transaction: empty the v2 records. */
  static async reset(client) {
    await client.query("LOCK TABLE outbound_messages, invoices, item_holds IN EXCLUSIVE MODE");
    for (const table of ["outbound_messages", "invoices", "item_holds"]) {
      await client.query(`DELETE FROM ${table}`);
    }
  }

  /** Inside the dispense transaction (the stock lines are taken there): store the invoice and messages. */
  static async storeDispense(client, decision) {
    const inv = decision.invoice;
    await client.query("INSERT INTO invoices (code, rx_code, patient_id, lines, total_cents) VALUES ($1, $2, $3, $4, $5)",
      [inv.code, inv.rxCode, inv.patientId, JSON.stringify(inv.lines), inv.totalCents]);
    const stored = [];
    for (const m of decision.messages) {
      const row = await client.query(`INSERT INTO outbound_messages (kind, ref, url, payload, status, attempts, next_attempt_at, created_at)
        VALUES ($1, $2, $3, $4, 'queued', 0, $5, $5) RETURNING id`, [m.kind, m.ref, m.url, m.payload, m.createdAt]);
      stored.push({...m, id: String(row.rows[0].id)});
    }
    decision.messages = stored;
  }

  static messageRow(r) {
    return {id: String(r.id), kind: r.kind, ref: r.ref, url: r.url, payload: r.payload, status: r.status, attempts: r.attempts, lastError: r.last_error,
      nextAttemptAt: r.next_attempt_at, sentAt: r.sent_at, createdAt: r.created_at};
  }

  // ---- the list check ---------------------------------------------------------------------

  static euro(cents) {
    return `€${(cents / 100).toFixed(2)}`;
  }

  /** :return: A strength compared without spaces, case or the micrograms spelling. */
  static norm(text) {
    return String(text || "").toLowerCase().replace(/micrograms?|mcg|µg/g, "mcg").replace(/per dose|\/dose|\s+/g, "");
  }

  /** Check a body {items:[{name, strength?, qty?}]}; :return: {items} or {reason}. */
  static readItems(body) {
    const items = body && Array.isArray(body.items) ? body.items : null;
    if (!items || items.length < 1 || items.length > 12 || Object.keys(body).some((k) => k !== "items")) {
      return {reason: "Send items: a list of 1 to 12 {name, strength?, qty?}."};
    }
    for (const item of items) {
      if (!item || typeof item !== "object" || Object.keys(item).some((k) => !["name", "strength", "qty"].includes(k))
        || typeof item.name !== "string" || item.name.trim().length < 2 || item.name.length > 80
        || (item.strength !== undefined && (typeof item.strength !== "string" || item.strength.length > 40))
        || (item.qty !== undefined && (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > 1000))) {
        return {reason: "Each item is {name (2 to 80 characters), strength? (text), qty? (whole number of units, 1 to 1000)}."};
      }
    }
    return {items};
  }

  /**
   * :param shelf: The shelf rows.
   * :param items: The checked items.
   * :return: One answer per item: inStock, band (none/low/ok), price, alternative.
   */
  static checkList(shelf, items) {
    return items.map((item) => {
      const name = item.name.trim().toLowerCase();
      const same = shelf.filter((s) => name.includes(s.generic) || s.name.toLowerCase().includes(name) || s.generic.includes(name));
      const wanted = item.strength ? LindenV2.norm(item.strength) : null;
      const row = wanted ? same.find((s) => LindenV2.norm(s.strength) === wanted) || null : same.find((s) => s.qty > 0) || same[0] || null;
      const asked = {name: item.name.trim(), strength: item.strength || null, qty: item.qty || null};
      if (!row) {
        const other = same.find((s) => s.qty > 0);
        return {...asked, known: false, inStock: false, band: "none", price: null, priceCents: null,
          alternative: other ? LindenV2.altOf(other) : null, note: "Linden does not stock this strength."};
      }
      const need = item.qty || row.packSize;
      const band = row.qty === 0 ? "none" : row.qty < Math.max(need, 2 * row.packSize) ? "low" : "ok";
      const inStock = row.qty >= need;
      const priceCents = Math.ceil(need / row.packSize) * row.priceCents;
      const alt = inStock ? null : same.find((s) => s !== row && s.qty > 0) || null;
      return {...asked, known: true, product: `${row.name} ${row.strength} ${row.form}`, inStock, band, priceCents, price: LindenV2.euro(priceCents),
        rxOnly: row.rxOnly, restockDate: inStock ? null : row.restockDate, alternative: alt ? LindenV2.altOf(alt) : null};
    });
  }

  static altOf(row) {
    return {product: `${row.name} ${row.strength} ${row.form}`, price: LindenV2.euro(row.priceCents), note: "A different strength: only the prescriber can agree to the change."};
  }

  // ---- agent mesh: packs held for a verified clinic or hospital -------------------------------

  static HOLD_HOURS = 2;

  static MAX_HOLDS = 20;

  /** Check a body {items, ref}; :return: {items, ref} or {reason, field}. */
  static readHold(body) {
    if (!body || typeof body !== "object" || typeof body.ref !== "string" || !/^REF-[A-Z0-9]{6}$/.test(body.ref)) {
      return {reason: "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", field: "ref"};
    }
    const {ref, ...rest} = body;
    const read = LindenV2.readItems(rest);
    return read.reason ? {reason: read.reason, field: "items"} : {ref, items: read.items};
  }

  /**
   * :param shelf: The shelf rows.
   * :param items: The checked items.
   * :return: {lines: [{sku, packs, product}]}, or {reason} when any item is not in stock.
   */
  static holdLines(shelf, items) {
    const answers = LindenV2.checkList(shelf, items);
    const missing = answers.filter((answer) => !answer.inStock);
    if (missing.length) {
      return {reason: `Not in stock to hold: ${missing.map((answer) => [answer.name, answer.strength].filter(Boolean).join(" ")).join(", ")}. Nothing was held.`};
    }
    return {lines: answers.map((answer, i) => {
      const row = shelf.find((s) => `${s.name} ${s.strength} ${s.form}` === answer.product);
      return {sku: row.sku, packs: Math.ceil((items[i].qty || row.packSize) / row.packSize), product: answer.product};
    })};
  }

  /** :return: The held packs by product, with the item holds added. */
  static withItemHolds(held, rows) {
    const all = {...held};
    for (const row of rows) {
      all[row.sku] = (all[row.sku] || 0) + row.packs;
    }
    return all;
  }

  // ---- the dispense invoice -----------------------------------------------------------------

  /**
   * The invoice and the three kinds of registry messages for a dispensed prescription.
   *
   * :param rx: The prescription (code, patientId, items with name/strength/packs).
   * :param lines: [{serviceCode, description, amountCents}].
   * :param date: The service date.
   * :param apiHost: The registry's API host.
   */
  static invoiceFor(rx, lines, date, apiHost) {
    const code = newCode("LIN-INV-", 4);
    const totalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const invoice = {code, rxCode: rx.code, patientId: rx.patientId, lines, totalCents};
    const now = new Date().toISOString();
    const message = (kind, ref, body) => ({kind, ref, url: `${apiHost}${LindenV2.INBOX[kind]}`, payload: JSON.stringify(body), createdAt: now, attempts: 0});
    const name = LindenV2.INFO.name;
    const messages = [
      message("record_push", `${code}@1`, {
        type: "record.push", patientId: rx.patientId, issuerRef: code, version: 1, kind: "invoice", title: `Invoice ${code}: ${LindenV2.euro(totalCents)}`, notify: false,
        summary: {date, pharmacy: name, rxCode: rx.code, lines, totalCents, currency: "EUR"},
      }),
      ...lines.map((line, i) => message("basket_add", `${code}-${i + 1}`, {
        type: "basket.add", patientId: rx.patientId, providerRef: `${code}-${i + 1}`, serviceCode: line.serviceCode,
        description: `${line.description}, ${name}`.slice(0, 160), amountCents: line.amountCents, serviceDate: date, recordRefs: [code],
      })),
      message("notify", `${rx.code}:dispensed`, {
        type: "notify", patientId: rx.patientId, kind: "basket", linkRef: code,
        title: `${name} dispensed your prescription ${rx.code}`,
        body: `Invoice ${code} (${LindenV2.euro(totalCents)}) is in your claim basket. You choose what to send to your insurer.`,
      }),
    ];
    return {invoice, messages};
  }
}
