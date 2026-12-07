import { CoverageRules } from "./coverage-rules.js";
import { PlanData } from "./plan-data.js";

/**
 * The claims desk's decisions, as plain functions over plain records: receiving a claim,
 * asking for pre-approval and deciding one. The server's Postgres repository runs them
 * inside its transactions; InsurerLedger below runs them in memory.
 */
export class ClaimDesk {
  /** Longest note on a pre-approval request or decision. */
  static MAX_NOTE = 280;

  /** The last day of the plan year, until which an approved pre-approval holds. */
  static VALID_UNTIL = `${PlanData.PLAN_YEAR}-12-31`;

  /**
   * The public reference data: plans, rules by plan and code, and the network.
   *
   * :return: A fresh copy from PlanData.
   */
  static referenceData() {
    return structuredClone({plans: PlanData.PLANS, rules: PlanData.RULES, network: PlanData.NETWORK});
  }

  /**
   * The codes a member has approved pre-approvals for.
   *
   * :param preApprovals: The member's pre-approval records.
   * :param serviceDate: The care's date (YYYY-MM-DD), or null.
   * :return: A Set of service codes.
   */
  static approvedCodes(preApprovals, serviceDate = null) {
    const codes = new Set();
    for (const record of preApprovals) {
      if (record.status === "approved" && (!serviceDate || serviceDate <= record.validUntil)) {
        codes.add(record.serviceCode);
      }
    }
    return codes;
  }

  /**
   * The content of a claim that must match when a provider sends the same claim code
   * again: same content is a harmless retry, other content is a conflict.
   *
   * :param claim: The normalised claim.
   * :return: A string.
   */
  static fingerprint(claim) {
    return JSON.stringify([claim.provider, claim.patientId, claim.memberNumber, claim.serviceDate, claim.emergency,
      claim.lines.map((line) => [line.code, line.quantity, line.amountCents])]);
  }

  /**
   * Decide a newly received claim and make the record to store.
   *
   * :param input: {reference, member (or null), preApprovals (the member's), claim
   *   (normalised), verification, receivedAt (ISO)}.
   * :return: {record, usage}: the claim record and the member's new usage (null when
   *   unchanged).
   */
  static receive(input) {
    const claim = input.claim;
    const inNetwork = Object.hasOwn(input.reference.network, claim.provider);
    const decided = CoverageRules.adjudicate({
      member: input.member,
      claim: claim,
      approvals: ClaimDesk.approvedCodes(input.preApprovals || [], claim.serviceDate),
      inNetwork: inNetwork,
      plans: input.reference.plans,
      rules: input.reference.rules,
    });
    const provider = input.reference.network[claim.provider];
    const record = {
      claimCode: claim.claimCode,
      provider: claim.provider,
      providerName: provider ? provider.name : claim.provider,
      inNetwork: inNetwork,
      patientId: claim.patientId,
      memberNumber: claim.memberNumber,
      serviceDate: claim.serviceDate,
      emergency: claim.emergency,
      receivedAt: input.receivedAt,
      decidedAt: input.receivedAt,
      status: decided.status,
      insurerCents: decided.insurerCents,
      patientCents: decided.patientCents,
      reason: decided.reason,
      lines: decided.lines,
      verification: input.verification,
      fingerprint: ClaimDesk.fingerprint(claim),
    };
    if (input.hold) {
      // A required document is missing: hold every line, pay nothing and use no deductible yet.
      Object.assign(record, {status: "needs documents", insurerCents: 0, patientCents: 0, reason: input.hold,
        lines: record.lines.map((line) => ({...line, insurerCents: 0, patientCents: 0, outcome: "held", reason: "Waiting for documents."}))});
      return {record: record, usage: null};
    }
    return {record: record, usage: decided.usage};
  }

  /**
   * Check a member's pre-approval request and make the record to store.
   *
   * :param input: {reference, member, preApprovals (the member's), body, id, now}.
   * :return: {ok: true, record} or {ok: false, reason, field, conflict?}.
   */
  static requestPreApproval(input) {
    const body = input.body;
    const member = input.member;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send a JSON object.", field: null};
    }
    const rule = input.reference.rules[member.plan][body.serviceCode];
    if (typeof body.serviceCode !== "string" || !rule) {
      return {ok: false, reason: "Choose a CareRelay service code, such as LAB-MRI-KNEE.", field: "serviceCode"};
    }
    if (rule.kind === "excluded") {
      return {ok: false, reason: `${input.reference.plans[member.plan].name} does not cover ${body.serviceCode}, so there is nothing to pre-approve.`, field: "serviceCode"};
    }
    if (!rule.preApproval) {
      return {ok: false, reason: `${body.serviceCode} needs no pre-approval on ${input.reference.plans[member.plan].name}.`, field: "serviceCode"};
    }
    if (typeof body.provider !== "string" || !Object.hasOwn(input.reference.network, body.provider)) {
      return {ok: false, reason: `Choose a provider in the network: ${Object.keys(input.reference.network).join(", ")}.`, field: "provider"};
    }
    const note = body.note === undefined ? "" : body.note;
    if (typeof note !== "string" || note.trim().length > ClaimDesk.MAX_NOTE) {
      return {ok: false, reason: `The note can be at most ${ClaimDesk.MAX_NOTE} characters.`, field: "note"};
    }
    const open = (input.preApprovals || []).find((record) => record.serviceCode === body.serviceCode
      && (record.status === "pending" || record.status === "approved"));
    if (open) {
      return {ok: false, reason: `There is already a ${open.status} request ${open.id} for ${body.serviceCode}.`, field: "serviceCode", conflict: true};
    }
    return {
      ok: true,
      record: {
        id: input.id,
        patientId: member.patientId,
        serviceCode: body.serviceCode,
        provider: body.provider,
        note: note.trim(),
        status: "pending",
        requestedAt: input.now,
        decidedAt: null,
        decisionNote: null,
        validUntil: null,
      },
    };
  }

  /**
   * Check a staff decision.
   *
   * :param body: {decision: "approved"|"denied", note?}.
   * :return: {ok: true, decision, note} or {ok: false, reason, field}.
   */
  static checkDecision(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send a JSON object.", field: null};
    }
    for (const key of Object.keys(body)) {
      if (!["decision", "note"].includes(key)) {
        return {ok: false, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)};
      }
    }
    if (!["approved", "denied"].includes(body.decision)) {
      return {ok: false, reason: "decision must be approved or denied.", field: "decision"};
    }
    const note = body.note === undefined ? "" : body.note;
    if (typeof note !== "string" || note.trim().length > ClaimDesk.MAX_NOTE) {
      return {ok: false, reason: `The note can be at most ${ClaimDesk.MAX_NOTE} characters.`, field: "note"};
    }
    return {ok: true, decision: body.decision, note: note.trim()};
  }

  /**
   * Apply a decision to a pending request and, when approved, decide again the held lines
   * of the member's claims.
   *
   * :param input: {reference, member, request (pending), preApprovals (the member's,
   *   including request), heldClaims (the member's claims that need pre-approval),
   *   decision, note, now}.
   * :return: {request, claims (changed records), usage (null when unchanged)}.
   */
  static decide(input) {
    const request = {
      ...input.request,
      status: input.decision,
      decidedAt: input.now,
      decisionNote: input.note || null,
      validUntil: input.decision === "approved" ? ClaimDesk.VALID_UNTIL : null,
    };
    if (input.decision !== "approved" || !input.member) {
      return {request: request, claims: [], usage: null};
    }
    const others = input.preApprovals.filter((record) => record.id !== request.id);
    let member = input.member;
    const changed = [];
    for (const claim of input.heldClaims) {
      const approvals = ClaimDesk.approvedCodes([...others, request], claim.serviceDate);
      const decided = CoverageRules.readjudicate({
        member: member,
        claim: claim,
        approvals: approvals,
        inNetwork: claim.inNetwork,
        plans: input.reference.plans,
        rules: input.reference.rules,
      });
      if (!decided.changed) {
        continue;
      }
      member = {...member, ...decided.usage};
      changed.push({
        ...claim,
        status: decided.status,
        insurerCents: decided.insurerCents,
        patientCents: decided.patientCents,
        reason: decided.reason,
        lines: decided.lines,
        decidedAt: input.now,
      });
    }
    const usage = changed.length
      ? {deductibleUsedCents: member.deductibleUsedCents, oopUsedCents: member.oopUsedCents, visits: member.visits}
      : null;
    return {request: request, claims: changed, usage: usage};
  }

  /**
   * A member's plan and usage, as the member (or their guardian) sees it.
   *
   * :param reference: The reference data.
   * :param member: The member record.
   * :return: Plain data with amounts as euro text and cents.
   */
  static memberView(reference, member) {
    const plan = reference.plans[member.plan];
    const visits = [];
    for (const [code, rule] of Object.entries(reference.rules[member.plan])) {
      if (rule.annualLimit) {
        visits.push({code: code, service: PlanData.SERVICES[code].name, used: member.visits[code] || 0, limit: rule.annualLimit});
      }
    }
    return {
      patientId: member.patientId,
      memberNumber: member.memberNumber,
      plan: member.plan,
      planName: plan.name,
      planYear: PlanData.PLAN_YEAR,
      monthlyPremium: CoverageRules.money(plan.monthlyPremiumCents),
      deductible: CoverageRules.money(plan.deductibleCents),
      deductibleUsed: CoverageRules.money(member.deductibleUsedCents),
      deductibleLeft: CoverageRules.money(Math.max(0, plan.deductibleCents - member.deductibleUsedCents)),
      outOfPocketMax: CoverageRules.money(plan.outOfPocketMaxCents),
      outOfPocketUsed: CoverageRules.money(member.oopUsedCents),
      outOfPocketLeft: CoverageRules.money(Math.max(0, plan.outOfPocketMaxCents - member.oopUsedCents)),
      deductibleUsedCents: member.deductibleUsedCents,
      oopUsedCents: member.oopUsedCents,
      visitLimits: visits,
      guardianPatientId: member.guardianPatientId,
    };
  }

  /**
   * A claim as members and staff see it, with euro text next to the cents.
   *
   * :param record: The stored claim.
   * :return: Plain data.
   */
  /** :return: A stored claim back as the rules' claim input. */
  static inputOf(record) {
    return {claimCode: record.claimCode, patientId: record.patientId, memberNumber: record.memberNumber, provider: record.provider, serviceDate: record.serviceDate,
      emergency: record.emergency, lines: record.lines.map((line) => ({code: line.code, quantity: line.quantity, amountCents: line.amountCents}))};
  }

  static claimView(record) {
    return {
      ...structuredClone(record),
      insurerPays: CoverageRules.money(record.insurerCents),
      patientPays: CoverageRules.money(record.patientCents),
      lines: record.lines.map((line) => ({
        ...line,
        amount: CoverageRules.money(line.amountCents),
        insurerPays: CoverageRules.money(line.insurerCents),
        patientPays: CoverageRules.money(line.patientCents),
      })),
    };
  }
}

/**
 * The whole insurer in memory: members with their usage, claims, pre-approvals and the
 * claims inbox log. The server's tests use it through MemoryRepository, and the page
 * uses it when the server cannot be reached.
 */
export class InsurerLedger {
  /** Most inbox log entries kept. */
  static MAX_LOG = 200;

  constructor() {
    this.reference = ClaimDesk.referenceData();
    this.members = new Map();
    for (const member of PlanData.MEMBERS) {
      this.members.set(member.patientId, {...member, deductibleUsedCents: 0, oopUsedCents: 0, visits: {}});
    }
    this.claims = [];
    this.preApprovals = [];
    this.inbox = [];
    this.nextPreApproval = 42;
  }

  /**
   * A ledger with the demo history: the seed pre-approvals, then each seed claim decided
   * by the rules in order.
   *
   * :return: The ledger.
   */
  static seeded() {
    const ledger = new InsurerLedger();
    for (const seed of PlanData.SEED_PRE_APPROVALS) {
      ledger.preApprovals.push({...seed, status: "pending", decidedAt: null, decisionNote: null, validUntil: null});
    }
    for (const seed of PlanData.SEED_CLAIMS) {
      const {receivedAt, ...claim} = seed;
      ledger.receiveClaim({emergency: false, ...claim}, {...PlanData.SEED_VERIFICATION, provider: claim.provider}, receivedAt);
    }
    return ledger;
  }

  /**
   * :param patientId: A patient ID.
   * :return: A copy of the member record, or null.
   */
  member(patientId) {
    const member = this.members.get(patientId);
    return member ? structuredClone(member) : null;
  }

  /**
   * :param patientId: The guardian's patient ID.
   * :return: The patient IDs this person is guardian of.
   */
  dependantsOf(patientId) {
    return [...this.members.values()].filter((member) => member.guardianPatientId === patientId).map((member) => member.patientId);
  }

  /**
   * Receive a claim, once per claim code.
   *
   * :param claim: The normalised claim.
   * :param verification: How the sender was checked.
   * :param receivedAt: ISO time.
   * :return: {status: "created"|"duplicate"|"conflict", claim}.
   */
  receiveClaim(claim, verification, receivedAt, hold = null) {
    const existing = this.claims.find((record) => record.claimCode === claim.claimCode);
    if (existing) {
      const same = existing.fingerprint === ClaimDesk.fingerprint(claim);
      return {status: same ? "duplicate" : "conflict", claim: structuredClone(existing)};
    }
    const member = this.members.get(claim.patientId) || null;
    const {record, usage} = ClaimDesk.receive({
      reference: this.reference,
      member: member,
      preApprovals: this.preApprovals.filter((item) => item.patientId === claim.patientId),
      claim: claim,
      verification: verification,
      receivedAt: receivedAt,
      hold: hold,
    });
    if (usage) {
      Object.assign(member, usage);
    }
    this.claims.push(record);
    return {status: "created", claim: structuredClone(record)};
  }

  /**
   * :param patientId: A patient ID.
   * :return: That patient's claims, newest first.
   */
  /**
   * Decide a claim held for documents now that they are here.
   *
   * :return: The decided claim, or null when it is not waiting for documents.
   */
  reevaluate(claimCode, now) {
    const index = this.claims.findIndex((record) => record.claimCode === claimCode);
    const held = this.claims[index];
    if (!held || held.status !== "needs documents") {
      return null;
    }
    const member = this.members.get(held.patientId) || null;
    const {record, usage} = ClaimDesk.receive({reference: this.reference, member, preApprovals: this.preApprovals.filter((item) => item.patientId === held.patientId),
      claim: ClaimDesk.inputOf(held), verification: held.verification, receivedAt: held.receivedAt});
    if (usage) {
      Object.assign(member, usage);
    }
    this.claims[index] = {...record, decidedAt: now};
    return structuredClone(this.claims[index]);
  }

  claimsFor(patientId) {
    return structuredClone(this.claims.filter((record) => record.patientId === patientId).reverse());
  }

  /**
   * :param patientId: A patient ID.
   * :return: That patient's pre-approvals, newest first.
   */
  preApprovalsFor(patientId) {
    return structuredClone(this.preApprovals.filter((record) => record.patientId === patientId).reverse());
  }

  /**
   * Ask for pre-approval for a member.
   *
   * :param patientId: The member's patient ID.
   * :param body: {serviceCode, provider, note?}.
   * :param now: ISO time.
   * :return: {ok: true, preApproval} or {ok: false, reason, field, conflict?}.
   */
  requestPreApproval(patientId, body, now) {
    const member = this.members.get(patientId);
    if (!member) {
      return {ok: false, reason: "Not a Meridian member.", field: null};
    }
    const result = ClaimDesk.requestPreApproval({
      reference: this.reference,
      member: member,
      preApprovals: this.preApprovals.filter((item) => item.patientId === patientId),
      body: body,
      id: `PA-${String(PlanData.PLAN_YEAR).slice(2)}-${String(this.nextPreApproval).padStart(4, "0")}`,
      now: now,
    });
    if (!result.ok) {
      return result;
    }
    this.nextPreApproval += 1;
    this.preApprovals.push(result.record);
    return {ok: true, preApproval: structuredClone(result.record)};
  }

  /**
   * Decide a pending pre-approval.
   *
   * :param id: The request ID.
   * :param decision: "approved" or "denied".
   * :param note: The staff note.
   * :param now: ISO time.
   * :return: {ok: true, preApproval, claims} or {ok: false, reason, notFound?, conflict?}.
   */
  decidePreApproval(id, decision, note, now) {
    const index = this.preApprovals.findIndex((record) => record.id === id);
    if (index < 0) {
      return {ok: false, reason: "No pre-approval request has that ID.", notFound: true};
    }
    const request = this.preApprovals[index];
    if (request.status !== "pending") {
      return {ok: false, reason: `This request was already ${request.status}.`, conflict: true};
    }
    const member = this.members.get(request.patientId) || null;
    const result = ClaimDesk.decide({
      reference: this.reference,
      member: member,
      request: request,
      preApprovals: this.preApprovals.filter((item) => item.patientId === request.patientId),
      heldClaims: this.claims.filter((record) => record.patientId === request.patientId && record.status === "needs pre-approval"),
      decision: decision,
      note: note,
      now: now,
    });
    this.preApprovals[index] = result.request;
    for (const changed of result.claims) {
      this.claims[this.claims.findIndex((record) => record.claimCode === changed.claimCode)] = changed;
    }
    if (result.usage) {
      Object.assign(member, result.usage);
    }
    return {ok: true, preApproval: structuredClone(result.request), claims: structuredClone(result.claims)};
  }

  /**
   * Note one attempt to deliver a claim, accepted or refused. Keeps the newest entries.
   *
   * :param entry: {at, provider, result, detail, claimCode}.
   */
  logInbox(entry) {
    this.inbox.push({...entry});
    if (this.inbox.length > InsurerLedger.MAX_LOG) {
      this.inbox.splice(0, this.inbox.length - InsurerLedger.MAX_LOG);
    }
  }

  /**
   * What the staff dashboard shows: the newest claims, the pre-approval requests and the
   * newest inbox attempts.
   *
   * :return: {claims, preApprovals, inbox}.
   */
  staffQueue() {
    const claims = [...this.claims].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).slice(0, 50);
    const preApprovals = [...this.preApprovals].sort((a, b) => {
      const pending = (a.status === "pending" ? 0 : 1) - (b.status === "pending" ? 0 : 1);
      return pending || b.requestedAt.localeCompare(a.requestedAt);
    }).slice(0, 50);
    return structuredClone({
      claims: claims,
      preApprovals: preApprovals,
      inbox: [...this.inbox].reverse().slice(0, 30),
    });
  }
}
