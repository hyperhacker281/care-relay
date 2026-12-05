import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { CircleBoard } from "../../js/circle-board.js";
import { CircleData } from "../../js/circle-data.js";
import { EligibilityRules } from "../../js/eligibility-rules.js";
import { SignupRules } from "../../js/signup-rules.js";
import { Jws } from "./jws.js";
import { seedVolunteers } from "./seed.js";

/** Letters for codes, without ones that are easy to misread. */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * The donor circle's rules on top of a repository (PgRepository or MemoryRepository).
 * Every method returns {status, body}. Contacts leave this class only in the answer to
 * the signed status request of the hospital that asked, for volunteers who said yes.
 */
export class CircleService {
  /** Components a hospital may name; a whole-blood donation gives all three. */
  static COMPONENTS = ["red_cells", "platelets", "plasma"];

  /** The fields of the hospital's blood-request message (sites/hospital/README.md). */
  static REQUEST_FIELDS = ["type", "requestRef", "provider", "providerName", "bloodGroup", "component", "units", "urgency", "area", "neededBy", "sentAt", "alsoAccept"];

  /** Provider types that may send a blood request (and read its status): hospitals and clinics. */
  static SENDER_TYPES = ["hospital", "clinic"];

  /** Most invitations one request sends. */
  static MAX_INVITES = 20;

  /** How old a signed status request may be, in seconds. */
  static STATUS_MAX_AGE_S = 300;

  /**
   * :param repo: The repository.
   * :param options: now (ms clock), random (function of n giving 0..n-1), verifier
   *   (SenderVerifier), signer (ProviderSigner or null).
   */
  constructor(repo, options = {}) {
    this.repo = repo;
    this.now = options.now || Date.now;
    this.random = options.random || randomInt;
    this.verifier = options.verifier;
    this.signer = options.signer || null;
  }

  /** :return: Today's date by this service's clock. */
  today() {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  /**
   * :param text: A code.
   * :return: Its SHA-256, hex. Manage codes are random, so a plain hash is enough.
   */
  static hash(text) {
    return createHash("sha256").update(String(text)).digest("hex");
  }

  /**
   * Compare a given code with a stored hash in constant time.
   *
   * :param code: The code given.
   * :param hash: The stored hash.
   * :return: True when they match.
   */
  static matches(code, hash) {
    if (typeof code !== "string" || typeof hash !== "string" || code.length > 64) {
      return false;
    }
    const given = Buffer.from(CircleService.hash(code.trim().toUpperCase()), "hex");
    const stored = Buffer.from(hash, "hex");
    return given.length === stored.length && timingSafeEqual(given, stored);
  }

  /**
   * :param prefix: The code's prefix.
   * :param length: How many random letters.
   * :return: A random code.
   */
  code(prefix, length) {
    let code = prefix;
    for (let i = 0; i < length; i += 1) {
      code += LETTERS[this.random(LETTERS.length)];
    }
    return code;
  }

  /**
   * The open requests, as the public may see them: no reference, no hospital, no person.
   *
   * :return: A promise of the list.
   */
  async openCalls() {
    const today = this.today();
    const calls = [];
    for (const request of await this.repo.requests()) {
      if (request.neededBy.slice(0, 10) < today) {
        continue;
      }
      const counts = CircleService.counts(await this.repo.invitationsForRequest(request.ref), request, today);
      calls.push({
        bloodGroup: request.bloodGroup,
        units: request.units,
        area: request.areaId || "any",
        neededBy: request.neededBy.slice(0, 10),
        urgency: request.urgency,
        invited: counts.invited,
        accepted: counts.accepted,
      });
    }
    return calls;
  }

  /** :return: A promise of the public board answer. */
  async state() {
    const today = this.today();
    const volunteers = await this.repo.volunteers();
    return {
      status: 200,
      body: {
        ok: true,
        today: today,
        board: CircleBoard.count(volunteers, today),
        openCalls: await this.openCalls(),
        volunteersRegistered: volunteers.length,
      },
    };
  }

  /** :return: A promise of the upcoming sessions. */
  async sessions() {
    const today = this.today();
    await this.repo.ensureSessions(CircleBoard.plannedSessions(today));
    const sessions = await this.repo.sessions(today, EligibilityRules.addDays(today, CircleData.SESSION_DAYS_AHEAD));
    return {status: 200, body: {ok: true, today: today, sessions: CircleBoard.describeSessions(sessions)}};
  }

  /**
   * Sign a volunteer up.
   *
   * :param body: The sign-up fields.
   * :return: A promise of the answer with the volunteer code and manage code (once).
   */
  async signUp(body) {
    const today = this.today();
    const check = SignupRules.check(body, today);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    const manageCode = `${this.code("MC-", 4)}-${this.code("", 4)}`;
    const record = {...check.record, deferredUntil: null};
    const id = await this.repo.addVolunteer(record, CircleService.hash(manageCode), () => this.code("DC-", 3));
    const status = EligibilityRules.volunteerStatus(record, today);
    return {
      status: 201,
      body: {
        ok: true,
        volunteerId: id,
        manageCode: manageCode,
        eligibleNow: record.bloodGroup !== SignupRules.UNKNOWN_GROUP && status.eligible,
        nextEligibleDate: record.bloodGroup === SignupRules.UNKNOWN_GROUP ? null : status.nextEligibleDate,
      },
    };
  }

  /**
   * Check a volunteer's code and manage code.
   *
   * :param volunteerId: The volunteer code.
   * :param manageCode: The manage code.
   * :return: A promise of the volunteer, or null.
   */
  async signedIn(volunteerId, manageCode) {
    if (typeof volunteerId !== "string" || !/^DC-[A-Z0-9]{3}$/.test(volunteerId.trim().toUpperCase())) {
      return null;
    }
    const volunteer = await this.repo.volunteer(volunteerId.trim().toUpperCase());
    return volunteer && CircleService.matches(manageCode, volunteer.manageHash) ? volunteer : null;
  }

  /**
   * A volunteer's own invitations.
   *
   * :param body: {volunteerId, manageCode}.
   * :return: A promise of the answer.
   */
  async myInvitations(body) {
    const volunteer = await this.signedIn(body && body.volunteerId, body && body.manageCode);
    if (!volunteer) {
      return {status: 401, body: {ok: false, reason: "That volunteer code and manage code do not match."}};
    }
    const today = this.today();
    const list = [];
    for (const invitation of await this.repo.invitationsForVolunteer(volunteer.id)) {
      const request = await this.repo.request(invitation.requestRef);
      list.push(CircleService.describeInvitation(invitation, request, today));
    }
    const status = EligibilityRules.volunteerStatus(volunteer, today);
    return {
      status: 200,
      body: {
        ok: true,
        volunteerId: volunteer.id,
        bloodGroup: volunteer.bloodGroup,
        area: CircleData.AREAS[volunteer.area] || volunteer.area,
        eligibleNow: status.eligible,
        nextEligibleDate: status.nextEligibleDate,
        invitations: list,
      },
    };
  }

  /**
   * An invitation as its volunteer sees it.
   *
   * :param invitation: The invitation.
   * :param request: Its request.
   * :param today: Today's date.
   * :return: Plain data.
   */
  static describeInvitation(invitation, request, today) {
    return {
      id: invitation.id,
      status: CircleService.statusOf(invitation, request, today),
      requester: request.providerName,
      bloodGroup: request.bloodGroup,
      units: request.units,
      urgency: request.urgency,
      area: request.areaId ? CircleData.AREAS[request.areaId] : "Anywhere in Alderbrook",
      neededBy: request.neededBy,
      invitedAt: invitation.invitedAt,
      answeredAt: invitation.answeredAt,
    };
  }

  /**
   * :param invitation: The invitation.
   * :param request: Its request.
   * :param today: Today's date.
   * :return: invited, accepted, declined or expired.
   */
  static statusOf(invitation, request, today) {
    if (invitation.status === "invited" && request.neededBy.slice(0, 10) < today) {
      return "expired";
    }
    return invitation.status;
  }

  /**
   * Count a request's invitations by status.
   *
   * :param invitations: Its invitations.
   * :param request: The request.
   * :param today: Today's date.
   * :return: {invited, pending, accepted, declined, expired}.
   */
  static counts(invitations, request, today) {
    const counts = {invited: invitations.length, pending: 0, accepted: 0, declined: 0, expired: 0};
    for (const invitation of invitations) {
      const status = CircleService.statusOf(invitation, request, today);
      counts[status === "invited" ? "pending" : status] += 1;
    }
    return counts;
  }

  /**
   * A volunteer answers an invitation.
   *
   * :param id: The invitation id.
   * :param body: {manageCode, accept}.
   * :return: A promise of the answer.
   */
  async respond(id, body) {
    if (!body || typeof body.accept !== "boolean" || typeof body.manageCode !== "string") {
      return {status: 422, body: {ok: false, reason: "Send manageCode and accept (true or false).", field: "accept"}};
    }
    const invitation = await this.repo.invitation(id);
    const volunteer = invitation ? await this.repo.volunteer(invitation.volunteerId) : null;
    if (!volunteer || !CircleService.matches(body.manageCode, volunteer.manageHash)) {
      return {status: 404, body: {ok: false, reason: "No such invitation for that manage code."}};
    }
    const request = await this.repo.request(invitation.requestRef);
    const today = this.today();
    const status = CircleService.statusOf(invitation, request, today);
    if (status !== "invited") {
      return {status: 409, body: {ok: false, reason: status === "expired" ? "This call has closed." : "You already answered this invitation."}};
    }
    const answered = await this.repo.answerInvitation(id, body.accept ? "accepted" : "declined", new Date(this.now()).toISOString());
    if (!answered) {
      return {status: 409, body: {ok: false, reason: "You already answered this invitation."}};
    }
    return {
      status: 200,
      body: {
        ok: true,
        invitation: CircleService.describeInvitation(answered, request, today),
        note: body.accept
          ? `Thank you. ${request.providerName} gets your chosen contact the next time it checks this call, and will be in touch.`
          : "Thank you for letting us know. Nothing is passed on.",
      },
    };
  }

  /**
   * Check a hospital's blood-request message.
   *
   * :param body: The parsed message.
   * :param sender: The provider key that signed it.
   * :return: {ok: true, request} or {ok: false, reason, field}.
   */
  static checkRequest(body, sender) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send the request as a JSON object.", field: ""};
    }
    for (const key of Object.keys(body)) {
      if (!CircleService.REQUEST_FIELDS.includes(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    if (body.type !== "carerelay.blood-request") {
      return {ok: false, reason: "type must be carerelay.blood-request.", field: "type"};
    }
    if (typeof body.requestRef !== "string" || !/^[A-Za-z0-9-]{3,40}$/.test(body.requestRef)) {
      return {ok: false, reason: "requestRef must be 3 to 40 letters, digits or dashes.", field: "requestRef"};
    }
    if (body.provider !== sender) {
      return {ok: false, reason: "provider must be the signing provider.", field: "provider"};
    }
    if (typeof body.providerName !== "string" || !body.providerName.trim() || body.providerName.length > 120) {
      return {ok: false, reason: "providerName is required.", field: "providerName"};
    }
    if (!CircleData.GROUPS.includes(body.bloodGroup)) {
      return {ok: false, reason: "bloodGroup must be an ABO/RhD group such as O-.", field: "bloodGroup"};
    }
    const alsoAccept = body.alsoAccept === undefined ? [] : body.alsoAccept;
    if (!Array.isArray(alsoAccept) || alsoAccept.length > 7 || alsoAccept.some((group) => !CircleData.GROUPS.includes(group))) {
      return {ok: false, reason: "alsoAccept must be a list of blood groups.", field: "alsoAccept"};
    }
    if (body.component !== undefined && !CircleService.COMPONENTS.includes(body.component)) {
      return {ok: false, reason: "component must be red_cells, platelets or plasma.", field: "component"};
    }
    if (!Number.isInteger(body.units) || body.units < 1 || body.units > 20) {
      return {ok: false, reason: "units must be a whole number from 1 to 20.", field: "units"};
    }
    if (!Object.hasOwn(CircleData.URGENCY, body.urgency)) {
      return {ok: false, reason: "urgency must be routine, urgent or emergency.", field: "urgency"};
    }
    if (body.area !== undefined && (typeof body.area !== "string" || body.area.length > 60)) {
      return {ok: false, reason: "area must be a short text.", field: "area"};
    }
    if (typeof body.neededBy !== "string" || Number.isNaN(Date.parse(body.neededBy)) || !EligibilityRules.isDate(body.neededBy.slice(0, 10))) {
      return {ok: false, reason: "neededBy must be an ISO date or date-time.", field: "neededBy"};
    }
    return {
      ok: true,
      request: {
        ref: body.requestRef,
        providerKey: sender,
        providerName: body.providerName.trim(),
        bloodGroup: body.bloodGroup,
        alsoAccept: [...new Set(alsoAccept.filter((group) => group !== body.bloodGroup))],
        component: body.component || "red_cells",
        units: body.units,
        urgency: body.urgency,
        areaId: CircleService.areaId(body.area),
        neededBy: new Date(Date.parse(body.neededBy)).toISOString(),
      },
    };
  }

  /**
   * Map a message's area to one of the circle's districts, or null for the whole town
   * (such as the hospital's "Alderbrook").
   *
   * :param area: The area text.
   * :return: A district id or null.
   */
  static areaId(area) {
    const text = String(area || "").trim().toLowerCase();
    for (const [id, name] of Object.entries(CircleData.AREAS)) {
      if (text === id || text === name.toLowerCase()) {
        return id;
      }
    }
    return null;
  }

  /**
   * Take a verified hospital's blood request and invite the volunteers who can give now:
   * the requested group (and any alsoAccept groups), in the request's district first,
   * at least three per unit up to MAX_INVITES.
   *
   * :param bodyText: The exact body received.
   * :param sender: The verified sender's provider record.
   * :return: A promise of the answer: 201 new, 200 the same message again, 409 the same
   *   requestRef with other content.
   */
  async receiveRequest(bodyText, sender) {
    let body;
    try {
      body = JSON.parse(bodyText);
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    const check = CircleService.checkRequest(body, sender.key);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    const request = {...check.request, payload: bodyText};
    const existing = await this.repo.request(request.ref);
    if (existing) {
      if (existing.providerKey === sender.key && existing.payload === bodyText) {
        return {status: 200, body: await this.receipt(existing, false)};
      }
      return {status: 409, body: {ok: false, reason: "This requestRef was already used for another request."}};
    }
    const today = this.today();
    const groups = [request.bloodGroup, ...request.alsoAccept];
    const ready = (await this.repo.volunteers()).filter((volunteer) => groups.includes(volunteer.bloodGroup)
      && EligibilityRules.volunteerStatus(volunteer, today).eligible);
    const near = ready.filter((volunteer) => request.areaId && volunteer.area === request.areaId);
    const rest = ready.filter((volunteer) => !near.includes(volunteer));
    const wanted = Math.min(CircleService.MAX_INVITES, Math.max(near.length, request.units * 3));
    const chosen = [...near, ...rest].slice(0, wanted);
    const at = new Date(this.now()).toISOString();
    const created = await this.repo.createRequest({...request, receivedAt: at}, chosen.map((volunteer) => ({
      id: this.code("INV-", 8),
      volunteerId: volunteer.id,
      invitedAt: at,
    })));
    if (!created) {
      // Another delivery of the same ref won the race; answer as for a repeat.
      return this.receiveRequest(bodyText, sender);
    }
    return {status: 201, body: await this.receipt(created, true)};
  }

  /** Agent mesh: the verified organisations that may post a request through the circle's bridge. */
  static MESH_SENDERS = {hospital: "Alderbrook General Hospital", clinic: "Willow Street Family Clinic"};

  static MESH_FIELDS = ["from", "group", "units", "area", "neededBy", "urgency", "ref"];

  /**
   * Agent mesh: a verified hospital's or clinic's request posted by its agent through the
   * circle's bridge (the bridge re-checked the caller with the registry). It carries only a
   * non-personal REF code, and creates the same request the signed inbox creates.
   *
   * :param body: {from, group, units, area, neededBy, urgency, ref}.
   * :return: A promise of the answer, as for the inbox.
   */
  async meshRequest(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 422, body: {ok: false, reason: "Send the request as a JSON object.", field: ""}};
    }
    const unknown = Object.keys(body).find((key) => !CircleService.MESH_FIELDS.includes(key));
    if (unknown) {
      return {status: 422, body: {ok: false, reason: `Unknown field: ${unknown.slice(0, 40)}.`, field: unknown.slice(0, 40)}};
    }
    if (!Object.hasOwn(CircleService.MESH_SENDERS, body.from)) {
      return {status: 422, body: {ok: false, reason: "Only the verified hospital and clinic may post a request here.", field: "from"}};
    }
    if (typeof body.ref !== "string" || !/^REF-[A-Z0-9]{6}$/.test(body.ref)) {
      return {status: 422, body: {ok: false, reason: "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", field: "ref"}};
    }
    const message = {type: "carerelay.blood-request", requestRef: body.ref, provider: body.from, providerName: CircleService.MESH_SENDERS[body.from],
      bloodGroup: body.group, units: body.units, urgency: body.urgency, neededBy: body.neededBy};
    if (body.area !== undefined) {
      message.area = body.area;
    }
    return this.receiveRequest(JSON.stringify(message), {key: body.from});
  }

  /**
   * :param request: The stored request.
   * :param isNew: Whether this delivery created it.
   * :return: A promise of the receipt (counts only).
   */
  async receipt(request, isNew) {
    const counts = CircleService.counts(await this.repo.invitationsForRequest(request.ref), request, this.today());
    return {ok: true, requestRef: request.ref, received: isNew ? "new" : "already received", invited: counts.invited, statusPath: `/donors/api/requests/${request.ref}/status`};
  }

  /**
   * Check the signed status request of a hospital: X-CareRelay-Signature is a compact JWS
   * whose payload is {"method":"GET","path":<the request path>,"iat":<unix seconds>}.
   *
   * :param headers: The request's headers.
   * :param path: The path asked for.
   * :return: A promise of {ok: true, provider} or {ok: false, status, reason}.
   */
  async verifyStatusRequest(headers, path) {
    const parsed = Jws.parse(String(headers["x-carerelay-signature"] || ""));
    let claims = null;
    try {
      claims = parsed ? JSON.parse(parsed.payloadText) : null;
    } catch (error) {
      claims = null;
    }
    const nowS = Math.floor(this.now() / 1000);
    if (!claims || claims.method !== "GET" || claims.path !== path || !Number.isInteger(claims.iat)
      || Math.abs(nowS - claims.iat) > CircleService.STATUS_MAX_AGE_S) {
      return {ok: false, status: 401, reason: "Sign {\"method\":\"GET\",\"path\":<this path>,\"iat\":<now, unix seconds>} as the JWS payload."};
    }
    return this.verifier.verify(headers, parsed.payloadText, CircleService.SENDER_TYPES);
  }

  /**
   * The status of a request, for the hospital that sent it: counts, and the contacts of
   * volunteers who said yes (released now, and recorded as released to that hospital).
   *
   * :param ref: The request reference.
   * :param sender: The verified sender's provider record.
   * :return: A promise of the answer.
   */
  async requestStatus(ref, sender) {
    const request = await this.repo.request(ref);
    if (!request || request.providerKey !== sender.key) {
      return {status: 404, body: {ok: false, reason: "No such request from this provider."}};
    }
    const today = this.today();
    const invitations = await this.repo.invitationsForRequest(ref);
    const accepted = invitations.filter((invitation) => invitation.status === "accepted");
    await this.repo.recordReleases(accepted.map((invitation) => invitation.id), sender.key, new Date(this.now()).toISOString());
    const released = [];
    for (const invitation of accepted) {
      const volunteer = await this.repo.volunteer(invitation.volunteerId);
      released.push({
        volunteerId: volunteer.id,
        bloodGroup: volunteer.bloodGroup,
        area: CircleData.AREAS[volunteer.area] || volunteer.area,
        availability: volunteer.availability.map((window) => CircleData.AVAILABILITY[window] || window),
        contactMethod: volunteer.contactMethod,
        contact: volunteer.contact,
        acceptedAt: invitation.answeredAt,
      });
    }
    return {
      status: 200,
      body: {
        ok: true,
        requestRef: ref,
        bloodGroup: request.bloodGroup,
        units: request.units,
        neededBy: request.neededBy,
        counts: CircleService.counts(invitations, request, today),
        released: released,
        note: "Contacts are released only to the hospital that asked, only for volunteers who said yes. Use them only for this request.",
      },
    };
  }

  /**
   * The staff view: every request with its replies, by volunteer code only.
   *
   * :return: A promise of the answer.
   */
  async staffRequests() {
    const today = this.today();
    const list = [];
    for (const request of await this.repo.requests()) {
      const invitations = await this.repo.invitationsForRequest(request.ref);
      list.push({
        requestRef: request.ref,
        requester: request.providerName,
        bloodGroup: request.bloodGroup,
        alsoAccept: request.alsoAccept,
        units: request.units,
        urgency: request.urgency,
        area: request.areaId ? CircleData.AREAS[request.areaId] : "Anywhere in Alderbrook",
        neededBy: request.neededBy,
        receivedAt: request.receivedAt,
        counts: CircleService.counts(invitations, request, today),
        replies: invitations.map((invitation) => ({
          volunteerId: invitation.volunteerId,
          status: CircleService.statusOf(invitation, request, today),
          answeredAt: invitation.answeredAt,
          releasedTo: invitation.releasedTo || null,
        })),
      });
    }
    return {status: 200, body: {ok: true, today: today, requests: list}};
  }

  /**
   * Demo for the video: each volunteer still invited on a request answers at random,
   * about two in three saying yes.
   *
   * :param ref: The request reference.
   * :return: A promise of the answer.
   */
  async simulateReplies(ref) {
    const request = await this.repo.request(ref);
    if (!request) {
      return {status: 404, body: {ok: false, reason: "No such request."}};
    }
    const today = this.today();
    const at = new Date(this.now()).toISOString();
    let accepted = 0;
    let declined = 0;
    for (const invitation of await this.repo.invitationsForRequest(ref)) {
      if (CircleService.statusOf(invitation, request, today) !== "invited") {
        continue;
      }
      const yes = this.random(3) < 2;
      if (await this.repo.answerInvitation(invitation.id, yes ? "accepted" : "declined", at)) {
        yes ? (accepted += 1) : (declined += 1);
      }
    }
    return {status: 200, body: {ok: true, requestRef: ref, accepted: accepted, declined: declined}};
  }

  /**
   * Staff: put the demo back as it started (seed volunteers and sessions; no requests,
   * invitations or contact releases), in one transaction.
   *
   * :return: A promise of the answer, with counts only.
   */
  async resetDemo() {
    const today = this.today();
    const volunteers = seedVolunteers(today);
    const sessions = CircleBoard.plannedSessions(today);
    await this.repo.resetDemo(volunteers, sessions);
    return {status: 200, body: {ok: true, reset: true, today: today, volunteers: volunteers.length, sessions: sessions.length}};
  }
}
