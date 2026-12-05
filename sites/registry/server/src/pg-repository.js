import pg from "pg";
import { CareSeed } from "./care-seed.js";
import { CareTables } from "./care-tables.js";
import { Passwords } from "./passwords.js";
import { Seed } from "./seed.js";

// Dates stay "YYYY-MM-DD" text, numerics become numbers (lat, lon).
pg.types.setTypeParser(1082, (value) => value);
pg.types.setTypeParser(1700, (value) => (value === null ? null : Number(value)));

/**
 * The registry's own Postgres database. Only this site's API uses it.
 *
 * Tables: providers (the listings, with public keys), patients (CareID accounts with
 * scrypt password hashes; private, never returned), login_audit (patient ID tried, time,
 * outcome, hashed client address; private) and changelog (public registry decisions).
 * v2 (docs/care-v2.md): patient profile columns plus documents, profile_items,
 * record_copies, share_grants, notifications, basket_items, threads and thread_messages
 * (CareTables.SCHEMA), read and written through the generic table methods below.
 */
export class PgRepository {
  /** A fixed key for the advisory lock that serialises migrations. */
  static MIGRATION_LOCK = 4227101;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS providers (
      key            text        PRIMARY KEY,
      name           text        NOT NULL,
      type           text        NOT NULL CHECK (type IN ('registry','hospital','clinic','blood_centre','donor_network','pharmacy','laboratory','insurer')),
      origin         text        NOT NULL UNIQUE,
      network_url    text        NOT NULL,
      api_base       text        NOT NULL,
      licence_id     text        NOT NULL UNIQUE,
      status         text        NOT NULL CHECK (status IN ('verified','suspended')),
      kid            text        NOT NULL UNIQUE,
      public_jwk     jsonb       NOT NULL,
      verified_since date        NOT NULL,
      sort_order     integer     NOT NULL
    );
    CREATE TABLE IF NOT EXISTS patients (
      id            text   PRIMARY KEY CHECK (id ~ '^CR-[0-9]{4}$'),
      name          text   NOT NULL,
      dob           date   NOT NULL,
      password_hash text   NOT NULL,
      guardian_of   text[] NOT NULL DEFAULT '{}'
    );
    CREATE TABLE IF NOT EXISTS login_audit (
      id         bigserial   PRIMARY KEY,
      patient_id text,
      at         timestamptz NOT NULL DEFAULT now(),
      ok         boolean     NOT NULL,
      ip_hash    text        NOT NULL
    );
    CREATE INDEX IF NOT EXISTS login_audit_at ON login_audit (at);
    CREATE TABLE IF NOT EXISTS changelog (
      id         serial PRIMARY KEY,
      decided_on date   NOT NULL,
      decision   text   NOT NULL,
      UNIQUE (decided_on, decision)
    );
  `;

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
    // Where the generic table methods send their queries: the pool, or one client.
    this.db = this.pool;
  }

  /**
   * :param client: A connected client (inside a transaction).
   * :return: This repository with its generic table methods bound to that client.
   */
  bound(client) {
    const view = Object.create(this);
    view.db = client;
    return view;
  }

  /**
   * Create the tables; add missing listings and changelog entries; with no accounts yet,
   * create the clean default (one empty CR-1001 account). A live database's patients
   * and their data are never touched here; keep later registry decisions. Drop audit rows
   * older than 30 days. Safe to run on every start.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      await client.query(CareTables.SCHEMA);
      const accounts = await client.query("SELECT count(*)::int AS n FROM patients");
      await PgRepository.insertSeed(client, accounts.rows[0].n === 0 ? Seed.patientsFor(false) : []);
      await client.query("DELETE FROM login_audit WHERE at < now() - interval '30 days'");
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /**
   * Insert the seed rows. Existing rows are kept (ON CONFLICT DO NOTHING).
   *
   * :param client: A connected pg client (inside a transaction when resetting).
   * :param patients: Patients to add; passwordHash already computed, or demoPassword to
   *   hash here.
   */
  static async insertSeed(client, patients) {
    let order = 0;
    for (const p of Seed.providers()) {
      order += 1;
      await client.query(
        `INSERT INTO providers (key, name, type, origin, network_url, api_base, licence_id, status, kid, public_jwk, verified_since, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT (key) DO NOTHING`,
        [p.key, p.name, p.type, p.origin, p.networkUrl, p.apiBase, p.licenceId, p.status, p.kid, JSON.stringify(p.publicJwk), p.verifiedSince, order],
      );
    }
    for (const patient of patients) {
      await client.query(
        "INSERT INTO patients (id, name, dob, password_hash, guardian_of) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING",
        [patient.id, patient.name, patient.dob, patient.passwordHash ?? await Passwords.hash(patient.demoPassword), patient.guardianOf],
      );
    }
    for (const entry of Seed.changelog()) {
      await client.query("INSERT INTO changelog (decided_on, decision) VALUES ($1,$2) ON CONFLICT DO NOTHING", [entry.date, entry.decision]);
    }
  }

  /**
   * Put this site's own tables back to a seed in one transaction: providers, patients
   * and changelog re-seeded, login_audit emptied. Passwords are hashed first, so the
   * transaction stays short.
   *
   * :param options: {demo}: true for the full demo seed (four patients and their v2
   *   data), false (default) for the clean default (one empty account).
   * :return: A promise of {providers, patients, changelog} row counts.
   */
  async resetDemo({demo = false} = {}) {
    const hashed = [];
    for (const patient of Seed.patientsFor(demo)) {
      hashed.push({...patient, passwordHash: await Passwords.hash(patient.demoPassword)});
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`TRUNCATE providers, patients, changelog, login_audit, ${CareTables.RESET_ORDER.map((name) => CareTables.def(name).table).join(", ")} RESTART IDENTITY`);
      await PgRepository.insertSeed(client, hashed);
      if (demo) {
        await CareSeed.write(this.bound(client));
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return {providers: Seed.providers().length, patients: hashed.length, changelog: Seed.changelog().length};
  }

  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  /** :return: A promise of every listing, in directory order. */
  async listProviders() {
    const result = await this.pool.query(
      `SELECT key, name, type, origin, network_url, api_base, licence_id, status, kid, public_jwk,
              to_char(verified_since, 'YYYY-MM-DD') AS verified_since
       FROM providers ORDER BY sort_order, key`,
    );
    return result.rows.map((row) => ({
      key: row.key, name: row.name, type: row.type, origin: row.origin, networkUrl: row.network_url,
      apiBase: row.api_base, licenceId: row.licence_id, status: row.status, kid: row.kid,
      publicJwk: row.public_jwk, verifiedSince: row.verified_since,
    }));
  }

  /** :return: A promise of the changelog, oldest first. */
  async changelog() {
    const result = await this.pool.query("SELECT to_char(decided_on, 'YYYY-MM-DD') AS date, decision FROM changelog ORDER BY decided_on, id");
    return result.rows.map((row) => ({date: row.date, decision: row.decision}));
  }

  /**
   * :param id: A patient ID.
   * :return: A promise of {id, name, guardianOf, passwordHash}, or null.
   */
  async findPatient(id) {
    const result = await this.pool.query("SELECT id, name, guardian_of, password_hash FROM patients WHERE id = $1", [id]);
    const row = result.rows[0];
    return row ? {id: row.id, name: row.name, guardianOf: row.guardian_of, passwordHash: row.password_hash} : null;
  }

  /**
   * :param entry: {patientId, ok, ipHash}.
   */
  async recordLogin(entry) {
    await this.pool.query("INSERT INTO login_audit (patient_id, ok, ip_hash) VALUES ($1,$2,$3)", [entry.patientId, entry.ok, entry.ipHash]);
  }

  // ---- generic v2 table access (same interface as MemoryRepository) --------------------
  // Table and column names come only from CareTables.DEFS, never from a request; every
  // value is a query parameter.

  /**
   * :param name: The table.
   * :param omit: Fields to leave out.
   * :return: The SELECT list.
   */
  static selectList(name, omit = []) {
    return CareTables.def(name).fields.filter((field) => !omit.includes(field)).map((field) => `${CareTables.column(field)} AS "${field}"`).join(", ");
  }

  /**
   * :param row: A row as Postgres returned it.
   * :return: The row with timestamps as ISO text.
   */
  static fromDb(row) {
    if (!row) {
      return null;
    }
    const out = {...row};
    for (const [field, value] of Object.entries(out)) {
      if (value instanceof Date) {
        out[field] = value.toISOString();
      }
    }
    return out;
  }

  /**
   * :param name: The table.
   * :param field: A field.
   * :param value: Its value.
   * :return: The value as a query parameter (JSON fields as text).
   */
  static toDb(name, field, value) {
    if ((CareTables.def(name).json || []).includes(field) && value !== null && value !== undefined) {
      return JSON.stringify(value);
    }
    return value === undefined ? null : value;
  }

  /**
   * :param name: The table.
   * :param values: Fields to check.
   * :raises Error: For a field the table does not have (a programming error).
   */
  static checkFields(name, values) {
    const fields = CareTables.def(name).fields;
    for (const field of Object.keys(values)) {
      if (!fields.includes(field)) {
        throw new Error(`Unknown field ${field} for ${name}.`);
      }
    }
  }

  /**
   * :param name: The table.
   * :param where: Field equalities.
   * :param options: {omit: [fields]}.
   * :return: A promise of the matching rows, by key.
   */
  async rows(name, where = {}, options = {}) {
    PgRepository.checkFields(name, where);
    const def = CareTables.def(name);
    const entries = Object.entries(where);
    const clause = entries.length ? ` WHERE ${entries.map(([field], i) => `${CareTables.column(field)} = $${i + 1}`).join(" AND ")}` : "";
    const result = await this.db.query(
      `SELECT ${PgRepository.selectList(name, options.omit)} FROM ${def.table}${clause} ORDER BY ${CareTables.column(def.key)}`,
      entries.map(([field, value]) => PgRepository.toDb(name, field, value)),
    );
    return result.rows.map((row) => PgRepository.fromDb(row));
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :return: A promise of the row, or null.
   */
  async row(name, key) {
    const def = CareTables.def(name);
    const result = await this.db.query(`SELECT ${PgRepository.selectList(name)} FROM ${def.table} WHERE ${CareTables.column(def.key)} = $1`, [key]);
    return PgRepository.fromDb(result.rows[0]);
  }

  /**
   * :param name: The table.
   * :param values: The fields to set (a serial key is left to Postgres).
   * :return: A promise of the new row.
   */
  async insert(name, values) {
    PgRepository.checkFields(name, values);
    const def = CareTables.def(name);
    const entries = Object.entries(values).filter(([field]) => !(def.serial && field === def.key));
    const result = await this.db.query(
      `INSERT INTO ${def.table} (${entries.map(([field]) => CareTables.column(field)).join(", ")})
       VALUES (${entries.map((entry, i) => `$${i + 1}`).join(", ")}) RETURNING ${PgRepository.selectList(name)}`,
      entries.map(([field, value]) => PgRepository.toDb(name, field, value)),
    );
    return PgRepository.fromDb(result.rows[0]);
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :param values: The fields to change.
   * :return: A promise of the changed row, or null when there is none.
   */
  async update(name, key, values) {
    PgRepository.checkFields(name, values);
    const def = CareTables.def(name);
    const entries = Object.entries(values).filter(([field]) => field !== def.key);
    const sets = entries.map(([field], i) => `${CareTables.column(field)} = $${i + 2}`);
    if (def.fields.includes("updatedAt") && !Object.hasOwn(values, "updatedAt")) {
      sets.push("updated_at = now()");
    }
    if (!sets.length) {
      return this.row(name, key);
    }
    const result = await this.db.query(
      `UPDATE ${def.table} SET ${sets.join(", ")} WHERE ${CareTables.column(def.key)} = $1 RETURNING ${PgRepository.selectList(name)}`,
      [key, ...entries.map(([field, value]) => PgRepository.toDb(name, field, value))],
    );
    return PgRepository.fromDb(result.rows[0]);
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :return: A promise of true when a row was removed.
   */
  async remove(name, key) {
    const def = CareTables.def(name);
    const result = await this.db.query(`DELETE FROM ${def.table} WHERE ${CareTables.column(def.key)} = $1`, [key]);
    return result.rowCount > 0;
  }
}
