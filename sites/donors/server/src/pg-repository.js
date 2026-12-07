import pg from "pg";
import { CircleService } from "./circle-service.js";
import { seedVolunteers } from "./seed.js";

/**
 * The circle's own Postgres database. Only this site's API uses it.
 *
 * Tables: volunteers (private: contact and manage-code hash never leave the API except a
 * released contact), sessions, requests (hospital calls), invitations (request ↔ volunteer
 * with status), contact_releases (which accepted contact went to which provider, when).
 */
export class PgRepository {
  static MIGRATION_LOCK = 4227005;

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS volunteers (
      id             text PRIMARY KEY,
      blood_group    text NOT NULL,
      area           text NOT NULL,
      birth_year     integer NOT NULL,
      last_donation  date,
      deferred_until date,
      availability   text[] NOT NULL,
      contact_method text NOT NULL,
      contact        text NOT NULL,
      manage_hash    text NOT NULL,
      created_at     timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id     text PRIMARY KEY,
      date   date NOT NULL,
      start_time text NOT NULL,
      end_time   text NOT NULL,
      place  text NOT NULL,
      area   text NOT NULL,
      slots  integer NOT NULL CHECK (slots >= 0),
      slots_left integer NOT NULL CHECK (slots_left >= 0)
    );
    CREATE TABLE IF NOT EXISTS requests (
      ref           text PRIMARY KEY,
      provider_key  text NOT NULL,
      provider_name text NOT NULL,
      blood_group   text NOT NULL,
      also_accept   text[] NOT NULL DEFAULT '{}',
      component     text NOT NULL,
      units         integer NOT NULL CHECK (units > 0),
      urgency       text NOT NULL,
      area_id       text,
      needed_by     timestamptz NOT NULL,
      payload       text NOT NULL,
      received_at   timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS invitations (
      id           text PRIMARY KEY,
      request_ref  text NOT NULL REFERENCES requests(ref),
      volunteer_id text NOT NULL REFERENCES volunteers(id),
      status       text NOT NULL CHECK (status IN ('invited', 'accepted', 'declined')),
      invited_at   timestamptz NOT NULL,
      answered_at  timestamptz,
      UNIQUE (request_ref, volunteer_id)
    );
    CREATE INDEX IF NOT EXISTS invitations_volunteer ON invitations (volunteer_id);
    CREATE TABLE IF NOT EXISTS contact_releases (
      invitation_id text PRIMARY KEY REFERENCES invitations(id),
      provider_key  text NOT NULL,
      released_at   timestamptz NOT NULL
    );
  `;

  static VOLUNTEER = `SELECT id, blood_group AS "bloodGroup", area, birth_year AS "birthYear",
    to_char(last_donation, 'YYYY-MM-DD') AS "lastDonation", to_char(deferred_until, 'YYYY-MM-DD') AS "deferredUntil",
    availability, contact_method AS "contactMethod", contact, manage_hash AS "manageHash" FROM volunteers`;

  static REQUEST = `SELECT ref, provider_key AS "providerKey", provider_name AS "providerName",
    blood_group AS "bloodGroup", also_accept AS "alsoAccept", component, units, urgency, area_id AS "areaId",
    to_char(needed_by AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "neededBy", payload,
    to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "receivedAt" FROM requests`;

  static INVITATION = `SELECT i.id, i.request_ref AS "requestRef", i.volunteer_id AS "volunteerId", i.status,
    i.invited_at AS "invitedAt", i.answered_at AS "answeredAt", r.provider_key AS "releasedTo"
    FROM invitations i LEFT JOIN contact_releases r ON r.invitation_id = i.id`;

  /** :param config: pg Pool settings. */
  constructor(config) {
    this.pool = new pg.Pool({max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000, ...config});
  }

  /** Create the tables and seed the volunteers, once. Safe on every start. */
  async migrate() {
    const client = await this.pool.connect();
    try {
      await client.query("SELECT pg_advisory_lock($1)", [PgRepository.MIGRATION_LOCK]);
      await client.query(PgRepository.SCHEMA);
      const today = new Date().toISOString().slice(0, 10);
      for (const v of seedVolunteers(today)) {
        await client.query(
          `INSERT INTO volunteers (id, blood_group, area, birth_year, last_donation, deferred_until, availability, contact_method, contact, manage_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
          [v.id, v.bloodGroup, v.area, v.birthYear, v.lastDonation, v.deferredUntil, v.availability, v.contactMethod, v.contact, CircleService.hash(v.manageCode)],
        );
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [PgRepository.MIGRATION_LOCK]).catch(() => undefined);
      client.release();
    }
  }

  /**
   * Put the demo back as it started in one transaction: seed volunteers and sessions,
   * no requests, invitations or contact releases.
   *
   * :param volunteers: The seed volunteers, with their manage codes.
   * :param sessions: The planned sessions.
   */
  async resetDemo(volunteers, sessions) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM contact_releases");
      await client.query("DELETE FROM invitations");
      await client.query("DELETE FROM requests");
      await client.query("DELETE FROM sessions");
      await client.query("DELETE FROM volunteers");
      for (const v of volunteers) {
        await client.query(
          `INSERT INTO volunteers (id, blood_group, area, birth_year, last_donation, deferred_until, availability, contact_method, contact, manage_hash)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [v.id, v.bloodGroup, v.area, v.birthYear, v.lastDonation, v.deferredUntil, v.availability, v.contactMethod, v.contact, CircleService.hash(v.manageCode)],
        );
      }
      for (const s of sessions) {
        await client.query(
          `INSERT INTO sessions (id, date, start_time, end_time, place, area, slots, slots_left)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
          [s.id, s.date, s.start, s.end, s.place, s.area, s.slots],
        );
      }
      await client.query("COMMIT");
    } catch (failure) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw failure;
    } finally {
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

  async volunteers() {
    return (await this.pool.query(PgRepository.VOLUNTEER)).rows;
  }

  async volunteer(id) {
    return (await this.pool.query(`${PgRepository.VOLUNTEER} WHERE id = $1`, [id])).rows[0] || null;
  }

  async addVolunteer(record, manageHash, newId) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const id = newId();
      const result = await this.pool.query(
        `INSERT INTO volunteers (id, blood_group, area, birth_year, last_donation, availability, contact_method, contact, manage_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
        [id, record.bloodGroup, record.area, record.birthYear, record.lastDonation, record.availability, record.contactMethod, record.contact, manageHash],
      );
      if (result.rowCount === 1) {
        return id;
      }
    }
    throw new Error("Could not find a free volunteer code.");
  }

  async ensureSessions(sessions) {
    for (const s of sessions) {
      await this.pool.query(
        `INSERT INTO sessions (id, date, start_time, end_time, place, area, slots, slots_left)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT DO NOTHING`,
        [s.id, s.date, s.start, s.end, s.place, s.area, s.slots],
      );
    }
  }

  async sessions(from, to) {
    const result = await this.pool.query(
      `SELECT id, to_char(date, 'YYYY-MM-DD') AS date, start_time AS start, end_time AS "end", place, area, slots, slots_left AS "slotsLeft"
       FROM sessions WHERE date >= $1 AND date < $2 ORDER BY date, start_time`,
      [from, to],
    );
    return result.rows;
  }

  async requests() {
    return (await this.pool.query(`${PgRepository.REQUEST} ORDER BY received_at DESC LIMIT 200`)).rows;
  }

  async request(ref) {
    return (await this.pool.query(`${PgRepository.REQUEST} WHERE ref = $1`, [ref])).rows[0] || null;
  }

  async createRequest(request, invitations) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query(
        `INSERT INTO requests (ref, provider_key, provider_name, blood_group, also_accept, component, units, urgency, area_id, needed_by, payload, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
        [request.ref, request.providerKey, request.providerName, request.bloodGroup, request.alsoAccept, request.component,
          request.units, request.urgency, request.areaId, request.neededBy, request.payload, request.receivedAt],
      );
      if (inserted.rowCount !== 1) {
        await client.query("ROLLBACK");
        return null;
      }
      for (const invitation of invitations) {
        await client.query(
          "INSERT INTO invitations (id, request_ref, volunteer_id, status, invited_at) VALUES ($1, $2, $3, 'invited', $4)",
          [invitation.id, request.ref, invitation.volunteerId, invitation.invitedAt],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return this.request(request.ref);
  }

  async invitationsForRequest(ref) {
    return (await this.pool.query(`${PgRepository.INVITATION} WHERE i.request_ref = $1 ORDER BY i.invited_at, i.id`, [ref])).rows.map(PgRepository.dates);
  }

  async invitationsForVolunteer(id) {
    return (await this.pool.query(`${PgRepository.INVITATION} WHERE i.volunteer_id = $1 ORDER BY i.invited_at DESC LIMIT 50`, [id])).rows.map(PgRepository.dates);
  }

  async invitation(id) {
    const row = (await this.pool.query(`${PgRepository.INVITATION} WHERE i.id = $1`, [id])).rows[0];
    return row ? PgRepository.dates(row) : null;
  }

  async answerInvitation(id, status, at) {
    const result = await this.pool.query(
      "UPDATE invitations SET status = $2, answered_at = $3 WHERE id = $1 AND status = 'invited'",
      [id, status, at],
    );
    return result.rowCount === 1 ? this.invitation(id) : null;
  }

  async recordReleases(ids, providerKey, at) {
    for (const id of ids) {
      await this.pool.query(
        "INSERT INTO contact_releases (invitation_id, provider_key, released_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
        [id, providerKey, at],
      );
    }
  }

  /**
   * :param row: An invitation row.
   * :return: The row with ISO date strings.
   */
  static dates(row) {
    return {
      ...row,
      invitedAt: row.invitedAt instanceof Date ? row.invitedAt.toISOString() : row.invitedAt,
      answeredAt: row.answeredAt instanceof Date ? row.answeredAt.toISOString() : row.answeredAt,
    };
  }
}
