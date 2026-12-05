import pg from "pg";
import { CentreService } from "./centre-service.js";
import { newCode } from "./codes.js";

/**
 * The centre's own Postgres database. Only this site's API uses it.
 *
 * Tables: stock (one row per component and group), stock_version (one row, the counter
 * a reservation checks) and reservations (private: never returned by the API).
 */
export class PgRepository {
  /** A fixed key for the advisory lock that serialises migrations. */
  static MIGRATION_LOCK = 4227001;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS stock (
      component   text    NOT NULL,
      blood_group text    NOT NULL,
      units       integer NOT NULL CHECK (units >= 0),
      PRIMARY KEY (component, blood_group)
    );
    CREATE TABLE IF NOT EXISTS stock_version (
      id      smallint PRIMARY KEY CHECK (id = 1),
      version integer  NOT NULL CHECK (version >= 0)
    );
    CREATE TABLE IF NOT EXISTS reservations (
      code            text        PRIMARY KEY,
      hospital_id     text        NOT NULL,
      request_ref     text        NOT NULL,
      recipient_group text        NOT NULL,
      unit_group      text        NOT NULL,
      component       text        NOT NULL,
      units           integer     NOT NULL CHECK (units > 0),
      urgency         text        NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now()
    );
  `;

  /**
   * :param config: pg Pool settings (host, database, user, password, port).
   */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /**
   * Create the tables and seed the stock, once. Safe to run on every start.
   */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      for (const row of CentreService.seedRows()) {
        await client.query(
          "INSERT INTO stock (component, blood_group, units) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
          [row.component, row.group, row.units],
        );
      }
      await client.query("INSERT INTO stock_version (id, version) VALUES (1, 0) ON CONFLICT DO NOTHING");
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /** :return: A promise that resolves when the database answers. */
  async ping() {
    await this.pool.query("SELECT 1");
    return true;
  }

  async close() {
    await this.pool.end();
  }

  /**
   * :return: A promise of {stock, version}.
   */
  async snapshot() {
    return PgRepository.read(this.pool);
  }

  /**
   * Read the stock and version with a client or the pool.
   *
   * :param db: A pg client or pool.
   * :return: A promise of {stock, version}.
   */
  static async read(db) {
    const rows = await db.query("SELECT component, blood_group, units FROM stock");
    const version = await db.query("SELECT version FROM stock_version WHERE id = 1");
    const stock = {};
    for (const row of rows.rows) {
      stock[row.component] ??= {};
      stock[row.component][row.blood_group] = row.units;
    }
    return {stock: stock, version: version.rows[0].version};
  }

  /**
   * Put the seed stock back, delete every reservation and set the version to 0, in one
   * transaction. The version row is locked first, like a reservation, so none runs
   * half before and half after the reset.
   *
   * :param rows: The seed rows: {component, group, units}.
   * :return: A promise of {stockLines, version}.
   */
  async resetDemo(rows) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT version FROM stock_version WHERE id = 1 FOR UPDATE");
      await client.query("DELETE FROM reservations");
      for (const row of rows) {
        await client.query(
          `INSERT INTO stock (component, blood_group, units) VALUES ($1, $2, $3)
           ON CONFLICT (component, blood_group) DO UPDATE SET units = EXCLUDED.units`,
          [row.component, row.group, row.units],
        );
      }
      await client.query("UPDATE stock_version SET version = 0 WHERE id = 1");
      await client.query("COMMIT");
      return {stockLines: rows.length, version: 0};
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Check and reserve in one transaction. The version row is locked first, so two
   * reservations never both take the last units.
   *
   * :param decide: Called with the snapshot; returns {ok: false, ...} or
   *   {ok: true, record, summary}.
   * :return: A promise of the refusal, or {ok: true, code, version, summary}.
   */
  async reserve(decide) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT version FROM stock_version WHERE id = 1 FOR UPDATE");
      const decision = decide(await PgRepository.read(client));
      if (!decision.ok) {
        await client.query("ROLLBACK");
        return decision;
      }
      const record = decision.record;
      const taken = await client.query(
        "UPDATE stock SET units = units - $1 WHERE component = $2 AND blood_group = $3 AND units >= $1",
        [record.units, record.component, record.unitGroup],
      );
      if (taken.rowCount !== 1) {
        await client.query("ROLLBACK");
        return {ok: false, reason: "The stock no longer has these units. Read it again.", field: "units"};
      }
      let code = null;
      for (let attempt = 0; attempt < 8 && !code; attempt += 1) {
        const inserted = await client.query(
          `INSERT INTO reservations (code, hospital_id, request_ref, recipient_group, unit_group, component, units, urgency)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (code) DO NOTHING RETURNING code`,
          [newCode(), record.hospitalId, record.requestReference, record.recipientGroup, record.unitGroup, record.component, record.units, record.urgency],
        );
        code = inserted.rows[0]?.code ?? null;
      }
      if (!code) {
        throw new Error("Could not make a unique reservation code.");
      }
      const version = await client.query("UPDATE stock_version SET version = version + 1 WHERE id = 1 RETURNING version");
      await client.query("COMMIT");
      return {ok: true, code: code, version: version.rows[0].version, summary: decision.summary};
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
