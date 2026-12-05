// Meridian Health Mutual's business operations on its own database. The rules are the
// same modules the page and the agents use (../../js/), so the server and the page always
// agree. In the container, the Dockerfile copies those files to /app/js/.
import { timingSafeEqual } from "node:crypto";
import { ClaimDesk } from "../../js/claim-desk.js";
import { CoverageRules } from "../../js/coverage-rules.js";
import { InsurerView } from "../../js/insurer-view.js";
import { InsurerV2 } from "./v2-service.js";

/**
 * Validates requests, checks who is asking, and runs the operations on a repository
 * (PgRepository or MemoryRepository). Every method returns {status, body}.
 */
export class InsurerService {
  static DATA_SOURCE = "live plans and rules from Meridian's server";

  /** The estimate's fields and JSON types. Nothing else is accepted. */
  static ESTIMATE_FIELDS = {
    plan: "string",
    serviceCode: "string",
    amount: "number?",
    quantity: "integer?",
    inNetwork: "boolean?",
    emergency: "boolean?",
    deductibleMet: "boolean?",
  };

  static PRE_APPROVAL_FIELDS = {
    serviceCode: "string",
    provider: "string",
    note: "string?",
    patientId: "string?",
  };

  /**
   * :param options: repo, senders (SenderVerifier), careId (CareIdVerifier), staffCode,
   *   now (ms clock), log.
   */
  constructor(options) {
    this.repo = options.repo;
    this.senders = options.senders;
    this.careId = options.careId;
    this.staffCode = options.staffCode || "";
    this.now = options.now || Date.now;
    this.log = options.log || (() => undefined);
    this.v2 = new InsurerV2(this, options);
  }

  /** :return: The current time as ISO text. */
  iso() {
    return new Date(this.now()).toISOString();
  }

  /**
   * The public state: plans, coverage rules, network and facts, plus the raw reference
   * data the page computes estimates from. No member data.
   */
  async state() {
    const reference = await this.repo.reference();
    return {status: 200, body: {ok: true, ...InsurerView.stateOf(reference, InsurerService.DATA_SOURCE), reference: reference}};
  }

  /**
   * Estimate a plan's payment for one service. Read only, no personal data.
   *
   * :param body: The parsed body.
   */
  async estimate(body) {
    const invalid = InsurerService.validate(body, InsurerService.ESTIMATE_FIELDS);
    if (invalid) {
      return {status: 400, body: invalid};
    }
    const reference = await this.repo.reference();
    const answer = CoverageRules.estimate(reference.plans, reference.rules, body);
    if (!answer.ok) {
      return {status: 422, body: answer};
    }
    return {status: 200, body: {...answer, dataSource: InsurerService.DATA_SOURCE}};
  }

  /**
   * Receive a signed claim from a provider and decide it at once.
   *
   * :param headers: The request headers.
   * :param text: The exact body.
   */
  async inbox(headers, text) {
    const at = this.iso();
    const sender = String(headers["x-carerelay-provider"] || "").slice(0, 40);
    if (sender === "registry") {
      // v2: the patient's claim basket, sent by the registry.
      const refused = await this.v2.fromRegistry(headers, text);
      if (refused) {
        await this.repo.logInbox({at: at, provider: sender, result: "refused", detail: refused.body.reason, claimCode: null});
        return refused;
      }
      return this.v2.claimSubmit(text);
    }
    // Docs/care-v2.md rule 4: nothing reaches the insurer from a provider. A claim comes only
    // from the patient's claim basket, signed by the registry; a clinic, hospital, laboratory,
    // pharmacy or blood bank that posts one here is refused and the attempt is logged.
    const reason = "Providers never send claims to the insurer. The patient sends them from the claim basket at the registry.";
    await this.repo.logInbox({at: at, provider: sender, result: "refused", detail: reason, claimCode: null});
    this.log({level: "warn", msg: "direct provider claim refused", provider: sender});
    return {status: 403, body: {ok: false, reason: reason}};
  }

  /**
   * Check a CareID token and pick whose records it may see: its own, or a dependant's.
   *
   * :param headers: The request headers.
   * :param scope: The scope the endpoint needs.
   * :param wanted: The patient ID asked for, or undefined for the token's own.
   * :return: A promise of {ok: true, patientId} or {ok: false, status, body}.
   */
  async patientFor(headers, scope, wanted) {
    const checked = await this.careId.verify(headers.authorization, scope);
    if (!checked.ok) {
      return {ok: false, status: checked.status, body: {ok: false, reason: checked.reason}};
    }
    const sub = checked.identity.sub;
    if (wanted === undefined || wanted === null || wanted === "" || wanted === sub) {
      return {ok: true, patientId: sub};
    }
    if (typeof wanted !== "string" || !/^CR-\d{4}$/.test(wanted)) {
      return {ok: false, status: 400, body: {ok: false, reason: "patient must look like CR-1004.", field: "patient"}};
    }
    // A guardian may act for a dependant: the token says so, or Meridian's own register.
    const dependants = new Set([...checked.identity.guardianOf, ...await this.repo.dependantsOf(sub)]);
    if (!dependants.has(wanted)) {
      return {ok: false, status: 403, body: {ok: false, reason: "You can only see your own records and your dependants'."}};
    }
    return {ok: true, patientId: wanted};
  }

  /**
   * The member's plan and usage this year.
   *
   * :param headers: The request headers.
   * :param query: The URL's search params.
   */
  async myCoverage(headers, query) {
    const who = await this.patientFor(headers, "records:read", query.get("patient") ?? undefined);
    if (!who.ok) {
      return who;
    }
    const member = await this.repo.member(who.patientId);
    if (!member) {
      return {status: 404, body: {ok: false, reason: "No Meridian membership for this patient."}};
    }
    const reference = await this.repo.reference();
    const dependants = await this.repo.dependantsOf(who.patientId);
    return {status: 200, body: {ok: true, member: ClaimDesk.memberView(reference, member), dependants: dependants}};
  }

  /**
   * The member's claims and pre-approvals, newest first.
   *
   * :param headers: The request headers.
   * :param query: The URL's search params.
   */
  async myClaims(headers, query) {
    const who = await this.patientFor(headers, "records:read", query.get("patient") ?? undefined);
    if (!who.ok) {
      return who;
    }
    const claims = (await this.repo.claimsFor(who.patientId)).map(InsurerService.memberClaim);
    const preApprovals = await this.repo.preApprovalsFor(who.patientId);
    return {status: 200, body: {ok: true, patientId: who.patientId, claims: claims, preApprovals: preApprovals}};
  }

  /**
   * Ask for pre-approval as a member (or for a dependant).
   *
   * :param headers: The request headers.
   * :param body: {serviceCode, provider, note?, patientId?}.
   */
  async requestPreApproval(headers, body) {
    const invalid = InsurerService.validate(body, InsurerService.PRE_APPROVAL_FIELDS);
    if (invalid) {
      return {status: 400, body: invalid};
    }
    const who = await this.patientFor(headers, "claims:submit", body.patientId);
    if (!who.ok) {
      return who;
    }
    const result = await this.repo.requestPreApproval(who.patientId, {serviceCode: body.serviceCode, provider: body.provider, note: body.note}, this.iso());
    if (!result.ok) {
      return {status: result.conflict ? 409 : 422, body: {ok: false, reason: result.reason, field: result.field}};
    }
    return {status: 201, body: {ok: true, preApproval: result.preApproval}};
  }

  /**
   * Check the staff code, in constant time.
   *
   * :param headers: The request headers.
   * :return: null when allowed, else the refusal answer.
   */
  staffRefusal(headers) {
    if (!this.staffCode) {
      return {status: 503, body: {ok: false, reason: "The claims desk is not configured."}};
    }
    const given = Buffer.from(String(headers["x-staff-code"] || ""));
    const expected = Buffer.from(this.staffCode);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return {status: 401, body: {ok: false, reason: "That staff code is not right."}};
    }
    return null;
  }

  /**
   * The claims desk queue.
   *
   * :param headers: The request headers.
   */
  async staffQueue(headers) {
    const refused = this.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    const queue = await this.v2.decorate(await this.repo.staffQueue());
    queue.claims = queue.claims.map(InsurerService.memberClaim);
    return {status: 200, body: {ok: true, ...queue}};
  }

  /**
   * Staff: clear the patient data (no members, claims or pre-approvals), all in one
   * transaction.
   *
   * :param headers: The request headers.
   */
  async resetDemo(headers) {
    const refused = this.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    const counts = await this.repo.resetDemo();
    this.log({level: "info", msg: "demo data reset", ...counts});
    return {status: 200, body: {ok: true, reset: true, ...counts}};
  }

  /**
   * Public: load the demo (members' usage, claims, pre-approvals with PA-26-0041
   * pending) or clear it back to the clean default.
   *
   * :param demo: True to load, false to clear.
   */
  async demoData(demo) {
    const counts = await this.repo.resetDemo({demo});
    this.log({level: "info", msg: demo ? "demo data loaded" : "demo data cleared", ...counts});
    return {status: 200, body: {ok: true, demo, counts}};
  }

  /**
   * Decide a pre-approval request.
   *
   * :param headers: The request headers.
   * :param id: The request ID from the path.
   * :param body: {decision, note?}.
   */
  async decide(headers, id, body) {
    const refused = this.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    if (!/^PA-\d{2}-\d{4,6}$/.test(id)) {
      return {status: 404, body: {ok: false, reason: "No pre-approval request has that ID."}};
    }
    const checked = ClaimDesk.checkDecision(body);
    if (!checked.ok) {
      return {status: 400, body: checked};
    }
    const result = await this.repo.decidePreApproval(id, checked.decision, checked.note, this.iso());
    if (!result.ok) {
      return {status: result.notFound ? 404 : 409, body: {ok: false, reason: result.reason}};
    }
    return {status: 200, body: {ok: true, preApproval: result.preApproval, claims: result.claims.map(InsurerService.memberClaim)}};
  }

  /**
   * A stored claim without the internal fingerprint, with euro text.
   *
   * :param claim: The stored claim.
   * :return: The view.
   */
  static memberClaim(claim) {
    const {fingerprint, ...rest} = ClaimDesk.claimView(claim);
    return rest;
  }

  /**
   * Check a body's fields and JSON types. "?" marks an optional field.
   *
   * :param body: The parsed body.
   * :param fields: Field name to type.
   * :return: null when the shape is right, else {ok: false, reason, field}.
   */
  static validate(body, fields) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send a JSON object.", field: null};
    }
    for (const key of Object.keys(body)) {
      if (!Object.hasOwn(fields, key)) {
        return {ok: false, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)};
      }
    }
    for (const [key, spec] of Object.entries(fields)) {
      const optional = spec.endsWith("?");
      const type = spec.replace("?", "");
      const value = body[key];
      if (value === undefined) {
        if (optional) {
          continue;
        }
        return {ok: false, reason: `"${key}" is required.`, field: key};
      }
      const good = (type === "string" && typeof value === "string" && value.length <= 300)
        || (type === "integer" && Number.isInteger(value))
        || (type === "number" && typeof value === "number" && Number.isFinite(value))
        || (type === "boolean" && typeof value === "boolean");
      if (!good) {
        return {ok: false, reason: `"${key}" must be ${type === "integer" ? "a whole number" : type === "string" ? "text of at most 300 characters" : `a ${type}`}.`, field: key};
      }
    }
    return null;
  }
}
