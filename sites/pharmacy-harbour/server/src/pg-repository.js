import pg from "pg";
import { HarbourCatalogue } from "../../js/harbour-catalogue.js";
import { HarbourService } from "./harbour-service.js";
import { HarbourV2 } from "./v2-list.js";

/**
 * Harbourside Chemist's own Postgres database. Only this site's API uses it.
 *
 * Tables: stock (packs per SKU; the catalogue itself is in js/harbour-catalogue.js),
 * shop_version (one row, locked by every write), orders + order_items (click and collect,
 * with locker and PIN), patients (Harbourside's register: plan, member number, claims
 * consent), prescriptions + prescription_items (received from prescribers, with the matched
 * SKU and packs; collection holds the counter, locker or delivery choice), and claims (the
 * RX-DISPENSE claims log and outbox).
 */
export class PgRepository {
  /** A fixed key for the advisory lock that serialises migrations. */
  static MIGRATION_LOCK = 4227007;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS stock (
      sku   text    PRIMARY KEY,
      packs integer NOT NULL CHECK (packs >= 0)
    );
    CREATE TABLE IF NOT EXISTS shop_version (
      id      smallint PRIMARY KEY CHECK (id = 1),
      version integer  NOT NULL CHECK (version >= 0)
    );
    CREATE TABLE IF NOT EXISTS orders (
      code        text        PRIMARY KEY,
      collection  text        NOT NULL CHECK (collection IN ('store', 'locker')),
      locker_id   text,
      pin         text,
      total_cents integer     NOT NULL CHECK (total_cents >= 0),
      status      text        NOT NULL DEFAULT 'awaiting_collection',
      created_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS order_items (
      order_code text    NOT NULL REFERENCES orders(code),
      sku        text    NOT NULL REFERENCES stock(sku),
      packs      integer NOT NULL CHECK (packs > 0),
      PRIMARY KEY (order_code, sku)
    );
    CREATE TABLE IF NOT EXISTS patients (
      patient_id     text    PRIMARY KEY CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      plan           text,
      member_number  text,
      claims_consent boolean NOT NULL DEFAULT false
    );
    CREATE TABLE IF NOT EXISTS prescriptions (
      code            text        PRIMARY KEY,
      patient_id      text        NOT NULL CHECK (patient_id ~ '^CR-[0-9]{4}$'),
      sender          text        NOT NULL,
      prescriber_name text        NOT NULL,
      issued          date,
      valid_until     date        NOT NULL,
      status          text        NOT NULL CHECK (status IN ('received', 'reserved', 'dispensed')),
      collection      jsonb,
      received_at     timestamptz NOT NULL DEFAULT now(),
      dispensed_at    timestamptz
    );
    CREATE INDEX IF NOT EXISTS prescriptions_patient ON prescriptions (patient_id);
    CREATE TABLE IF NOT EXISTS prescription_items (
      rx_code     text    NOT NULL REFERENCES prescriptions(code),
      line        integer NOT NULL,
      name        text    NOT NULL,
      strength    text    NOT NULL,
      form        text    NOT NULL,
      quantity    integer NOT NULL CHECK (quantity > 0),
      dosage_text text    NOT NULL,
      sku         text    REFERENCES stock(sku),
      packs       integer NOT NULL CHECK (packs >= 0),
      PRIMARY KEY (rx_code, line)
    );
    CREATE TABLE IF NOT EXISTS claims (
      code            text        PRIMARY KEY,
      reference       text        NOT NULL REFERENCES prescriptions(code),
      payload         text        NOT NULL,
      total_cents     integer     NOT NULL,
      status          text        NOT NULL CHECK (status IN ('queued', 'sent', 'failed')),
      attempts        integer     NOT NULL DEFAULT 0,
      last_error      text,
      next_attempt_at timestamptz,
      sent_at         timestamptz,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS claims_due ON claims (next_attempt_at) WHERE status = 'queued';
  `;

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * Create the tables and seed them, once. Safe to run on every start.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      await client.query("INSERT INTO shop_version (id, version) VALUES (1, 0) ON CONFLICT DO NOTHING");
      for (const [sku, packs] of Object.entries(HarbourCatalogue.SEED_STOCK)) {
        // New SKUs join with their seed stock; existing ones keep theirs.
        await client.query("INSERT INTO stock (sku, packs) VALUES ($1, $2) ON CONFLICT DO NOTHING", [sku, packs]);
      }
      await HarbourV2.migrate(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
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

  /**
   * Run a function in a transaction that holds the inventory lock.
   *
   * :param run: Async function of the client.
   * :return: A promise of its result; a result with ok false rolls back.
   */
  async locked(run) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT version FROM shop_version WHERE id = 1 FOR UPDATE");
      const result = await run(client);
      await client.query(result && result.ok === false ? "ROLLBACK" : "COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * :param db: A client or the pool.
   * :return: A promise of {stock, held, lockersInUse, windowsBooked, version}.
   */
  static async read(db) {
    const stock = await db.query("SELECT sku, packs FROM stock");
    const held = await db.query(
      `SELECT sku, SUM(packs)::int AS packs FROM (
         SELECT i.sku, i.packs FROM order_items i JOIN orders o ON o.code = i.order_code WHERE o.status = 'awaiting_collection'
         UNION ALL
         SELECT i.sku, i.packs FROM prescription_items i JOIN prescriptions p ON p.code = i.rx_code WHERE p.status = 'reserved' AND i.sku IS NOT NULL
       ) AS holds GROUP BY sku`,
    );
    const itemHolds = await db.query("SELECT sku, SUM(packs)::int AS packs FROM item_holds WHERE held_until > now() GROUP BY sku");
    const lockers = await db.query(
      `SELECT locker_id, COUNT(*)::int AS boxes FROM (
         SELECT locker_id FROM orders WHERE status = 'awaiting_collection' AND locker_id IS NOT NULL
         UNION ALL
         SELECT collection->>'lockerId' AS locker_id FROM prescriptions WHERE status = 'reserved' AND collection->>'lockerId' IS NOT NULL
       ) AS used GROUP BY locker_id`,
    );
    const windows = await db.query(
      "SELECT collection->>'slotId' AS slot_id, COUNT(*)::int AS places FROM prescriptions WHERE status = 'reserved' AND collection->>'slotId' IS NOT NULL GROUP BY collection->>'slotId'",
    );
    const version = await db.query("SELECT version FROM shop_version WHERE id = 1");
    return {
      stock: Object.fromEntries(stock.rows.map((row) => [row.sku, row.packs])),
      held: HarbourV2.withItemHolds(Object.fromEntries(held.rows.map((row) => [row.sku, row.packs])), itemHolds.rows),
      lockersInUse: Object.fromEntries(lockers.rows.map((row) => [row.locker_id, row.boxes])),
      windowsBooked: Object.fromEntries(windows.rows.map((row) => [row.slot_id, row.places])),
      version: version.rows[0].version,
    };
  }

  async snapshot() {
    return PgRepository.read(this.pool);
  }

  /**
   * :param client: A client in the transaction.
   * :return: A promise of the new version.
   */
  static async bump(client) {
    const version = await client.query("UPDATE shop_version SET version = version + 1 WHERE id = 1 RETURNING version");
    return version.rows[0].version;
  }

  /**
   * :param decide: Called with the snapshot.
   * :param makeCode: Makes an order code.
   * :param makePin: Makes a locker PIN.
   * :return: A promise of the refusal or {ok, code, pin, version, summary}.
   */
  placeOrder(decide, makeCode, makePin) {
    return this.locked(async (client) => {
      const decision = decide(await PgRepository.read(client));
      if (!decision.ok) {
        return decision;
      }
      const record = decision.record;
      const code = makeCode();
      const pin = record.lockerId ? makePin() : null;
      await client.query("INSERT INTO orders (code, collection, locker_id, pin, total_cents) VALUES ($1, $2, $3, $4, $5)",
        [code, record.collection, record.lockerId, pin, record.totalCents]);
      for (const item of record.items) {
        await client.query("INSERT INTO order_items (order_code, sku, packs) VALUES ($1, $2, $3)", [code, item.sku, item.packs]);
      }
      return {ok: true, code: code, pin: pin, version: await PgRepository.bump(client), summary: decision.summary};
    });
  }

  /**
   * Put this site's own records back to the demo's start in one transaction: clear the
   * claims outbox, prescriptions (inbox and reservations, which hold delivery places and
   * locker boxes) and orders, set every SKU's stock back to its seed, store the seeded
   * prescriptions again and move the shop version on. The patient register is emptied (with demo:
   * the demo patients and seeded prescriptions are stored again).
   */
  async resetDemo({demo = false} = {}) {
    await this.locked(async (client) => {
      await client.query("LOCK TABLE stock, orders, order_items, prescriptions, prescription_items, claims IN EXCLUSIVE MODE");
      for (const table of ["claims", "prescription_items", "prescriptions", "order_items", "orders"]) {
        await client.query(`DELETE FROM ${table}`);
      }
      for (const [sku, packs] of Object.entries(HarbourCatalogue.SEED_STOCK)) {
        await client.query("INSERT INTO stock (sku, packs) VALUES ($1, $2) ON CONFLICT (sku) DO UPDATE SET packs = EXCLUDED.packs", [sku, packs]);
      }
      await client.query("DELETE FROM patients");
      for (const patient of demo ? HarbourService.PATIENTS : []) {
        await client.query("INSERT INTO patients (patient_id, plan, member_number, claims_consent) VALUES ($1, $2, $3, $4)",
          [patient.patientId, patient.plan, patient.memberNumber, patient.claimsConsent]);
      }
      for (const seed of demo ? HarbourService.SEED_PRESCRIPTIONS : []) {
        await PgRepository.insertRx(client, {...seed, items: seed.items.map(HarbourService.matchItem)});
      }
      await HarbourV2.reset(client);
      await PgRepository.bump(client);
      return {ok: true};
    });
  }

  /**
   * Mark an order collected in one transaction: take its packs off the shelf and free
   * its locker box.
   *
   * :param code: The order code.
   * :return: A promise of {ok: true, order} or {ok: false, status, reason}.
   */
  collectOrder(code) {
    return this.locked(async (client) => {
      const found = await client.query("SELECT code, collection, locker_id, status FROM orders WHERE code = $1", [code]);
      if (found.rowCount === 0) {
        return {ok: false, status: 404, reason: "No order with that code at Harbourside."};
      }
      if (found.rows[0].status !== "awaiting_collection") {
        return {ok: false, status: 409, reason: "This order has already been collected."};
      }
      const items = await client.query("SELECT sku, packs FROM order_items WHERE order_code = $1 ORDER BY sku", [code]);
      for (const item of items.rows) {
        await client.query("UPDATE stock SET packs = packs - $2 WHERE sku = $1", [item.sku, item.packs]);
      }
      await client.query("UPDATE orders SET status = 'collected' WHERE code = $1", [code]);
      await PgRepository.bump(client);
      const row = found.rows[0];
      return {ok: true, order: {code: row.code, collection: row.collection, lockerId: row.locker_id, items: items.rows.map((item) => ({sku: item.sku, packs: item.packs}))}};
    });
  }

  /**
   * :param client: A client.
   * :param rx: The prescription with items.
   * :return: A promise of true when inserted, false when the code exists.
   */
  static async insertRx(client, rx) {
    const exists = await client.query("SELECT 1 FROM prescriptions WHERE code = $1", [rx.code]);
    if (exists.rowCount > 0) {
      return false;
    }
    // Two copies of one message at once: the primary key refuses the second.
    await client.query(
      `INSERT INTO prescriptions (code, patient_id, sender, prescriber_name, issued, valid_until, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [rx.code, rx.patientId, rx.sender, rx.prescriberName, rx.issued, rx.validUntil, rx.status],
    );
    let line = 0;
    for (const item of rx.items) {
      line += 1;
      await client.query(
        `INSERT INTO prescription_items (rx_code, line, name, strength, form, quantity, dosage_text, sku, packs)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [rx.code, line, item.name, item.strength, item.form, item.quantity, item.dosageText, item.productId, item.packs],
      );
    }
    return true;
  }

  /**
   * :param rx: The new prescription.
   * :return: A promise of {inserted, existing}.
   */
  async insertPrescription(rx) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await PgRepository.insertRx(client, rx);
      await client.query("COMMIT");
      if (inserted) {
        return {inserted: true, existing: null};
      }
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (error.code !== "23505") {
        throw error;
      }
    } finally {
      client.release();
    }
    return {inserted: false, existing: (await this.load(this.pool, "p.code = $1", [rx.code]))[0]};
  }

  /**
   * Read prescriptions with their items and claim.
   *
   * :param db: A client or the pool.
   * :param where: A SQL condition on p.
   * :param params: Its parameters.
   * :return: A promise of a list of prescriptions.
   */
  async load(db, where, params) {
    const rows = await db.query(
      `SELECT p.code, p.patient_id, p.sender, p.prescriber_name, to_char(p.issued, 'YYYY-MM-DD') AS issued,
              to_char(p.valid_until, 'YYYY-MM-DD') AS valid_until, p.status, p.collection, p.received_at, p.dispensed_at,
              c.code AS claim_code, c.status AS claim_status, c.total_cents AS claim_total
       FROM prescriptions p LEFT JOIN claims c ON c.reference = p.code
       WHERE ${where} ORDER BY p.received_at DESC, p.code DESC LIMIT 200`,
      params,
    );
    if (!rows.rows.length) {
      return [];
    }
    const items = await db.query(
      "SELECT rx_code, name, strength, form, quantity, dosage_text, sku, packs FROM prescription_items WHERE rx_code = ANY($1::text[]) ORDER BY rx_code, line",
      [rows.rows.map((row) => row.code)],
    );
    return rows.rows.map((row) => ({
      code: row.code,
      patientId: row.patient_id,
      sender: row.sender,
      prescriberName: row.prescriber_name,
      issued: row.issued,
      validUntil: row.valid_until,
      status: row.status,
      collection: row.collection,
      receivedAt: row.received_at.toISOString(),
      dispensedAt: row.dispensed_at ? row.dispensed_at.toISOString() : null,
      claim: row.claim_code ? {code: row.claim_code, status: row.claim_status, totalCents: row.claim_total} : null,
      items: items.rows.filter((item) => item.rx_code === row.code).map((item) => ({
        name: item.name, strength: item.strength, form: item.form, quantity: item.quantity,
        dosageText: item.dosage_text, productId: item.sku, packs: item.packs,
      })),
    }));
  }

  /**
   * :param patientIds: The patients, or null for all.
   * :return: A promise of their prescriptions.
   */
  async prescriptions(patientIds) {
    return patientIds === null ? this.load(this.pool, "true", []) : this.load(this.pool, "p.patient_id = ANY($1::text[])", [patientIds]);
  }

  /**
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null).
   * :return: A promise of the refusal or {ok, rx}.
   */
  reserve(code, decide) {
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      const decision = decide(await PgRepository.read(client), rx ?? null);
      if (!decision.ok) {
        return decision;
      }
      await client.query("UPDATE prescriptions SET status = 'reserved', collection = $2 WHERE code = $1", [code, JSON.stringify(decision.collection)]);
      await PgRepository.bump(client);
      return {ok: true, rx: {...rx, status: "reserved", collection: decision.collection}};
    });
  }

  /**
   * :param code: The prescription code.
   * :param decide: Called with (snapshot, rx or null, patient or null).
   * :return: A promise of the refusal or the decision.
   */
  dispense(code, decide) {
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      let patient = null;
      if (rx) {
        const found = await client.query("SELECT plan, member_number, claims_consent FROM patients WHERE patient_id = $1", [rx.patientId]);
        if (found.rowCount === 1) {
          patient = {patientId: rx.patientId, plan: found.rows[0].plan, memberNumber: found.rows[0].member_number, claimsConsent: found.rows[0].claims_consent};
        }
      }
      const decision = decide(await PgRepository.read(client), rx ?? null, patient);
      if (!decision.ok) {
        return decision;
      }
      for (const take of decision.takes) {
        const taken = await client.query("UPDATE stock SET packs = packs - $2 WHERE sku = $1 AND packs >= $2", [take.sku, take.packs]);
        if (taken.rowCount !== 1) {
          throw new Error("A stock row changed under the lock.");
        }
      }
      await client.query("UPDATE prescriptions SET status = 'dispensed', dispensed_at = $2 WHERE code = $1", [code, decision.dispensedAt]);
      await HarbourV2.storeDispense(client, decision);
      await PgRepository.bump(client);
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
    return this.locked(async (client) => {
      const [rx] = await this.load(client, "p.code = $1", [code]);
      if (!rx) {
        return {ok: false, status: 404, reason: "No prescription with that code here."};
      }
      if (rx.status === "dispensed") {
        return {ok: false, status: 409, reason: "A dispensed prescription is a record and cannot be deleted."};
      }
      await client.query("DELETE FROM prescription_items WHERE rx_code = $1", [code]);
      await client.query("DELETE FROM prescriptions WHERE code = $1", [code]);
      await PgRepository.bump(client);
      return {ok: true};
    });
  }

  /**
   * :param patientId: The patient who agreed to claims.
   */
  async recordConsent(patientId) {
    await this.pool.query("UPDATE patients SET claims_consent = true WHERE patient_id = $1", [patientId]);
  }

  /**
   * :param nowIso: The current time.
   * :return: A promise of the claims due for another try.
   */
  async dueMessages(nowIso) {
    const rows = await this.pool.query("SELECT * FROM outbound_messages WHERE status = 'queued' AND next_attempt_at <= $1 ORDER BY id LIMIT 50", [nowIso]);
    return rows.rows.map(HarbourV2.messageRow).map((m) => ({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}));
  }

  /**
   * :param kind: The message kind (old "claim" rows are no longer sent).
   * :param key: The message id (the claim code for an old claim row).
   * :param update: {status, attempts, lastError, nextAttemptAt, sentAt}.
   */
  async recordDelivery(kind, key, update) {
    const values = [key, update.status, update.attempts, update.lastError, update.nextAttemptAt, update.sentAt];
    if (kind === "claim") {
      await this.pool.query("UPDATE claims SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE code = $1", values);
    } else {
      await this.pool.query("UPDATE outbound_messages SET status = $2, attempts = $3, last_error = $4, next_attempt_at = $5, sent_at = $6 WHERE id = $1", values);
    }
  }

  /** :return: A promise of the pharmacy's v2 info row. */
  async info() {
    const rows = await this.pool.query("SELECT * FROM pharmacy_info WHERE id = 1");
    const r = rows.rows[0];
    return r ? {name: r.name, address: r.address, lat: Number(r.lat), lon: Number(r.lon), phone: r.phone, hours: r.opening_hours, delivery: r.delivery} : null;
  }

  /** :return: A promise of the list-check rows, from the same stock the staff dispense from. */
  async shelf() {
    return HarbourV2.shelfFrom(await this.snapshot());
  }

  /** :return: A promise of the latest outbound messages, without bodies. */
  async v2Messages(limit = 50) {
    const rows = await this.pool.query("SELECT * FROM outbound_messages ORDER BY id DESC LIMIT $1", [limit]);
    return rows.rows.map(HarbourV2.messageRow).map(({payload, url, ...m}) => m);
  }

  /** :return: A promise of the invoices. */
  async invoices() {
    const rows = await this.pool.query("SELECT code, rx_code, patient_id, lines, total_cents, created_at FROM invoices ORDER BY created_at DESC LIMIT 200");
    return rows.rows.map((r) => ({code: r.code, rxCode: r.rx_code, patientId: r.patient_id, lines: r.lines, totalCents: r.total_cents, createdAt: r.created_at}));
  }

  /**
   * :return: A promise of the claims log, without the bodies.
   */
  async claims() {
    const rows = await this.pool.query("SELECT code, reference, total_cents, status, attempts, last_error, next_attempt_at, sent_at FROM claims ORDER BY created_at DESC LIMIT 200");
    return rows.rows.map((row) => ({
      code: row.code, reference: row.reference, totalCents: row.total_cents, status: row.status, attempts: row.attempts,
      lastError: row.last_error, nextAttemptAt: row.next_attempt_at, sentAt: row.sent_at,
    }));
  }

  /**
   * Agent mesh: hold packs under a REF code until untilIso. Expired holds are dropped here.
   *
   * :return: A promise of false when the REF already holds items or too many holds are open.
   */
  async addItemHolds(ref, lines, untilIso, nowIso) {
    await this.pool.query("DELETE FROM item_holds WHERE held_until <= $1", [nowIso]);
    const open = await this.pool.query("SELECT count(DISTINCT ref)::int AS refs, coalesce(bool_or(ref = $1), false) AS taken FROM item_holds", [ref]);
    if (open.rows[0].taken || open.rows[0].refs >= HarbourV2.MAX_HOLDS) {
      return false;
    }
    await this.pool.query(
      "INSERT INTO item_holds (ref, sku, packs, held_until) SELECT $1, l.sku, l.packs, $3 FROM jsonb_to_recordset($2::jsonb) AS l(sku text, packs integer)",
      [ref, JSON.stringify(lines), untilIso],
    );
    return true;
  }
}
