import { CircleService } from "./circle-service.js";
import { seedVolunteers } from "./seed.js";

/**
 * The circle's data in memory, with the same interface as PgRepository. Used by the
 * tests, which run without Postgres.
 */
export class MemoryRepository {
  /**
   * :param today: The seeding day, "YYYY-MM-DD".
   */
  constructor(today = new Date().toISOString().slice(0, 10)) {
    this.volunteerRows = new Map();
    for (const seed of seedVolunteers(today)) {
      const {manageCode, ...record} = seed;
      this.volunteerRows.set(record.id, {...record, manageHash: CircleService.hash(manageCode)});
    }
    this.sessionRows = new Map();
    this.requestRows = new Map();
    this.invitationRows = new Map();
  }

  async migrate() {}

  /**
   * Put the demo back as it started, all at once: seed volunteers and sessions, no
   * requests, invitations or contact releases.
   *
   * :param volunteers: The seed volunteers, with their manage codes.
   * :param sessions: The planned sessions.
   */
  async resetDemo(volunteers, sessions) {
    this.volunteerRows = new Map();
    for (const seed of volunteers) {
      const {manageCode, ...record} = seed;
      this.volunteerRows.set(record.id, {...structuredClone(record), manageHash: CircleService.hash(manageCode)});
    }
    this.sessionRows = new Map();
    this.requestRows = new Map();
    this.invitationRows = new Map();
    await this.ensureSessions(sessions);
  }

  async ping() {
    return true;
  }

  async close() {}

  /** :return: A promise of copies of every volunteer, private fields included. */
  async volunteers() {
    return structuredClone([...this.volunteerRows.values()]);
  }

  /**
   * :param id: The volunteer code.
   * :return: A promise of a copy, or null.
   */
  async volunteer(id) {
    const found = this.volunteerRows.get(id);
    return found ? structuredClone(found) : null;
  }

  /**
   * :param record: The cleaned sign-up.
   * :param manageHash: The manage code's hash.
   * :param newId: Makes a candidate volunteer code.
   * :return: A promise of the new code.
   */
  async addVolunteer(record, manageHash, newId) {
    let id;
    do {
      id = newId();
    } while (this.volunteerRows.has(id));
    this.volunteerRows.set(id, {id: id, ...structuredClone(record), manageHash: manageHash});
    return id;
  }

  /** :param sessions: Planned sessions to add when missing. */
  async ensureSessions(sessions) {
    for (const session of sessions) {
      if (!this.sessionRows.has(session.id)) {
        this.sessionRows.set(session.id, {...session, slotsLeft: session.slots});
      }
    }
  }

  /**
   * :param from: First date.
   * :param to: Last date (exclusive).
   * :return: A promise of the sessions in that range.
   */
  async sessions(from, to) {
    return [...this.sessionRows.values()]
      .filter((session) => session.date >= from && session.date < to)
      .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
      .map((session) => ({...session}));
  }

  /** :return: A promise of every request, newest first. */
  async requests() {
    return structuredClone([...this.requestRows.values()].reverse());
  }

  /**
   * :param ref: The request reference.
   * :return: A promise of a copy, or null.
   */
  async request(ref) {
    const found = this.requestRows.get(ref);
    return found ? structuredClone(found) : null;
  }

  /**
   * :param request: The request.
   * :param invitations: [{id, volunteerId, invitedAt}].
   * :return: A promise of the stored request, or null when the ref exists.
   */
  async createRequest(request, invitations) {
    if (this.requestRows.has(request.ref)) {
      return null;
    }
    this.requestRows.set(request.ref, structuredClone(request));
    for (const invitation of invitations) {
      this.invitationRows.set(invitation.id, {...invitation, requestRef: request.ref, status: "invited", answeredAt: null, releasedTo: null});
    }
    return structuredClone(request);
  }

  /** :return: A promise of a request's invitations. */
  async invitationsForRequest(ref) {
    return structuredClone([...this.invitationRows.values()].filter((row) => row.requestRef === ref));
  }

  /** :return: A promise of a volunteer's invitations, newest first. */
  async invitationsForVolunteer(id) {
    return structuredClone([...this.invitationRows.values()].filter((row) => row.volunteerId === id).reverse());
  }

  /** :return: A promise of one invitation, or null. */
  async invitation(id) {
    const found = this.invitationRows.get(id);
    return found ? structuredClone(found) : null;
  }

  /**
   * Answer an invitation that is still "invited".
   *
   * :return: A promise of the updated invitation, or null.
   */
  async answerInvitation(id, status, at) {
    const row = this.invitationRows.get(id);
    if (!row || row.status !== "invited") {
      return null;
    }
    row.status = status;
    row.answeredAt = at;
    return structuredClone(row);
  }

  /** Note that these invitations' contacts went to a provider (first time only). */
  async recordReleases(ids, providerKey, at) {
    for (const id of ids) {
      const row = this.invitationRows.get(id);
      if (row && !row.releasedTo) {
        row.releasedTo = providerKey;
        row.releasedAt = at;
      }
    }
  }
}
