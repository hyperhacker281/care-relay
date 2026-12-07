import { PlanData } from "./plan-data.js";

/**
 * Meridian Health Mutual's coverage rules: the coverage estimate the page and the
 * assistant give, and the automatic adjudication of claims providers send. The page, the
 * action bridge and the server all use this one module, so they always agree.
 *
 * Every amount is whole euro cents. No function here changes its arguments.
 */
export class CoverageRules {
  /** Codes that are emergency care by themselves. */
  static EMERGENCY_CODES = ["ER-VISIT", "ICU-DAY"];

  /** Largest amount one claim line or estimate may name, in cents (€100,000). */
  static MAX_AMOUNT_CENTS = 10_000_000;

  /** Most units on one claim line. */
  static MAX_QUANTITY = 60;

  /** Most lines on one claim. */
  static MAX_LINES = 20;

  /**
   * Format cents as euros, such as "€1,450.00".
   *
   * :param cents: Whole cents.
   * :return: The text.
   */
  static money(cents) {
    const sign = cents < 0 ? "-" : "";
    const whole = Math.floor(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return `${sign}€${whole}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
  }

  /**
   * Describe one coverage rule in plain words.
   *
   * :param rule: The rule.
   * :return: The text, such as "€15.00 fixed fee · 8 a year".
   */
  static ruleText(rule) {
    if (!rule || rule.kind === "excluded") {
      return rule && rule.note ? `Not covered. ${rule.note}` : "Not covered.";
    }
    const parts = [];
    if (rule.kind === "copay") {
      parts.push(rule.copayCents === 0 ? "Covered in full" : `${CoverageRules.money(rule.copayCents)} fixed fee`);
    } else {
      parts.push(`${rule.coveredPct}% after the deductible`);
    }
    if (rule.annualLimit) {
      parts.push(`${rule.annualLimit} a year`);
    }
    if (rule.preApproval === "always") {
      parts.push("pre-approval needed");
    } else if (rule.preApproval === "unless-emergency") {
      parts.push("pre-approval needed unless an emergency");
    }
    return parts.join(" · ");
  }

  /**
   * Say whether a code on a claim counts as emergency care.
   *
   * :param code: The service code.
   * :param emergency: Whether the claim says it was an emergency.
   * :param codes: Every code on the same claim.
   * :return: True for emergency care. A hospital stay after an emergency visit on the
   *   same claim is an emergency admission.
   */
  static isEmergency(code, emergency, codes) {
    if (emergency || CoverageRules.EMERGENCY_CODES.includes(code)) {
      return true;
    }
    return code === "ADMIT-DAY" && codes.includes("ER-VISIT");
  }

  /**
   * Say whether a rule needs pre-approval for this care.
   *
   * :param rule: The rule.
   * :param emergency: Whether the care is an emergency.
   * :return: True when pre-approval is needed.
   */
  static needsPreApproval(rule, emergency) {
    return Boolean(rule) && (rule.preApproval === "always" || (rule.preApproval === "unless-emergency" && !emergency));
  }

  /**
   * Decide one claim line and update the running usage.
   *
   * :param ctx: {plan, rules (this plan's), usage (mutated: deductibleUsedCents,
   *   oopUsedCents, visits), approvals (Set of codes), emergency, inNetwork}.
   * :param line: {code, quantity, amountCents}.
   * :return: The decided line.
   */
  static decideLine(ctx, line) {
    const service = PlanData.SERVICES[line.code];
    const base = {code: line.code, name: service ? service.name : "Unknown service", quantity: line.quantity, amountCents: line.amountCents};
    const rule = ctx.rules[line.code];
    if (!service || !rule) {
      return {...base, insurerCents: 0, patientCents: line.amountCents, outcome: "not covered", reason: "Not a CareRelay service code Meridian pays for."};
    }
    if (rule.kind === "excluded") {
      return {...base, insurerCents: 0, patientCents: line.amountCents, outcome: "not covered", reason: rule.note || "Not covered by this plan."};
    }
    if (CoverageRules.needsPreApproval(rule, ctx.emergency) && !ctx.approvals.has(line.code)) {
      return {...base, insurerCents: 0, patientCents: 0, outcome: "held", reason: "Needs pre-approval. Held until Meridian staff decide; nothing is owed yet."};
    }
    const usage = ctx.usage;
    let coveredQuantity = line.quantity;
    const notes = [];
    if (rule.annualLimit) {
      const used = usage.visits[line.code] || 0;
      coveredQuantity = Math.max(0, Math.min(line.quantity, rule.annualLimit - used));
      if (coveredQuantity === 0) {
        return {...base, insurerCents: 0, patientCents: line.amountCents, outcome: "not covered", reason: `The plan's limit of ${rule.annualLimit} a year is used up.`};
      }
      usage.visits[line.code] = used + coveredQuantity;
      if (coveredQuantity < line.quantity) {
        notes.push(`Only ${coveredQuantity} of ${line.quantity} fit in the plan's limit of ${rule.annualLimit} a year.`);
      }
    }
    const coveredCents = Math.round(line.amountCents * coveredQuantity / line.quantity);
    const uncoveredCents = line.amountCents - coveredCents;
    let kind = rule.kind;
    let coveredPct = rule.coveredPct;
    if (!ctx.inNetwork && !ctx.emergency) {
      kind = "coinsurance";
      coveredPct = PlanData.OUT_OF_NETWORK_PCT;
      notes.push(`Out of network: ${coveredPct}% after the deductible.`);
    }
    let share;
    if (kind === "copay") {
      share = Math.min(rule.copayCents * coveredQuantity, coveredCents);
      notes.unshift(share === 0 ? "Covered in full." : `${CoverageRules.money(share)} fixed fee.`);
    } else {
      const remaining = Math.max(0, ctx.planInfo.deductibleCents - usage.deductibleUsedCents);
      const toDeductible = Math.min(remaining, coveredCents);
      usage.deductibleUsedCents += toDeductible;
      const rest = coveredCents - toDeductible;
      const coinsurance = Math.round(rest * (100 - coveredPct) / 100);
      share = toDeductible + coinsurance;
      notes.unshift(toDeductible > 0
        ? `${CoverageRules.money(toDeductible)} to the deductible, then ${coveredPct}% paid by the plan.`
        : `${coveredPct}% paid by the plan.`);
    }
    const oopLeft = Math.max(0, ctx.planInfo.outOfPocketMaxCents - usage.oopUsedCents);
    if (share > oopLeft) {
      share = oopLeft;
      notes.push("Out-of-pocket maximum reached: the plan pays the rest.");
    }
    usage.oopUsedCents += share;
    return {
      ...base,
      insurerCents: coveredCents - share,
      patientCents: share + uncoveredCents,
      outcome: coveredQuantity < line.quantity ? "partly covered" : "covered",
      reason: notes.join(" "),
    };
  }

  /**
   * Work out a claim's status from its lines.
   *
   * :param lines: The decided lines.
   * :return: "needs pre-approval", "approved", "partly approved" or "denied".
   */
  static claimStatus(lines) {
    if (lines.some((line) => line.outcome === "held")) {
      return "needs pre-approval";
    }
    const covered = lines.filter((line) => line.outcome === "covered").length;
    if (covered === lines.length) {
      return "approved";
    }
    const none = lines.every((line) => line.outcome === "not covered");
    return none ? "denied" : "partly approved";
  }

  /**
   * Add up decided lines into a claim result.
   *
   * :param lines: The decided lines.
   * :param reason: The claim's reason, or null to describe it from the lines.
   * :return: {status, insurerCents, patientCents, lines, reason}.
   */
  static totals(lines, reason = null) {
    const status = CoverageRules.claimStatus(lines);
    const insurerCents = lines.reduce((sum, line) => sum + line.insurerCents, 0);
    const patientCents = lines.reduce((sum, line) => sum + line.patientCents, 0);
    const reasons = {
      "approved": "Covered by the plan's rules. What you pay is the fixed fee, the deductible or your share.",
      "partly approved": "Some lines are not covered; see each line.",
      "denied": "Nothing on this claim is covered; see each line.",
      "needs pre-approval": "One or more lines wait for pre-approval; the rest are decided.",
    };
    return {status: status, insurerCents: insurerCents, patientCents: patientCents, lines: lines, reason: reason || reasons[status]};
  }

  /**
   * Make a fresh usage record from a member's stored usage.
   *
   * :param member: {deductibleUsedCents, oopUsedCents, visits}.
   * :return: A copy that decideLine may change.
   */
  static usageOf(member) {
    return {
      deductibleUsedCents: member.deductibleUsedCents || 0,
      oopUsedCents: member.oopUsedCents || 0,
      visits: {...(member.visits || {})},
    };
  }

  /**
   * Decide a whole claim automatically by the member's plan.
   *
   * :param input: {member (or null), claim (normalised), approvals (Set of codes the
   *   member has approved), inNetwork, plans, rules}.
   * :return: {status, insurerCents, patientCents, lines, reason, usage}. usage is the
   *   member's new usage, or null when nothing changes.
   */
  static adjudicate(input) {
    const claim = input.claim;
    const member = input.member;
    if (!member || member.memberNumber !== claim.memberNumber) {
      const lines = claim.lines.map((line) => ({
        code: line.code,
        name: PlanData.SERVICES[line.code] ? PlanData.SERVICES[line.code].name : "Unknown service",
        quantity: line.quantity,
        amountCents: line.amountCents,
        insurerCents: 0,
        patientCents: line.amountCents,
        outcome: "not covered",
        reason: "No Meridian member matches this patient ID and member number.",
      }));
      return {...CoverageRules.totals(lines, "No Meridian member matches this patient ID and member number."), usage: null};
    }
    const usage = CoverageRules.usageOf(member);
    const codes = claim.lines.map((line) => line.code);
    const lines = claim.lines.map((line) => CoverageRules.decideLine({
      planInfo: input.plans[member.plan],
      rules: input.rules[member.plan],
      usage: usage,
      approvals: input.approvals,
      emergency: CoverageRules.isEmergency(line.code, claim.emergency, codes),
      inNetwork: input.inNetwork,
    }, line));
    return {...CoverageRules.totals(lines), usage: usage};
  }

  /**
   * Decide again the held lines of a claim after a pre-approval, keeping every other line.
   *
   * :param input: {member, claim (stored, with decided lines and emergency),
   *   approvals, inNetwork, plans, rules}.
   * :return: {status, insurerCents, patientCents, lines, reason, usage, changed}.
   */
  static readjudicate(input) {
    const claim = input.claim;
    const member = input.member;
    const usage = CoverageRules.usageOf(member);
    const codes = claim.lines.map((line) => line.code);
    let changed = false;
    const lines = claim.lines.map((line) => {
      if (line.outcome !== "held" || !input.approvals.has(line.code)) {
        return line;
      }
      changed = true;
      return CoverageRules.decideLine({
        planInfo: input.plans[member.plan],
        rules: input.rules[member.plan],
        usage: usage,
        approvals: input.approvals,
        emergency: CoverageRules.isEmergency(line.code, claim.emergency, codes),
        inNetwork: input.inNetwork,
      }, {code: line.code, quantity: line.quantity, amountCents: line.amountCents});
    });
    return {...CoverageRules.totals(lines), usage: usage, changed: changed};
  }

  /**
   * Read the first field of a body that is present under any of its names.
   *
   * :param body: The object.
   * :param names: The accepted names, preferred first.
   * :return: The value, or undefined.
   */
  static pick(body, names) {
    for (const name of names) {
      if (body[name] !== undefined && body[name] !== null) {
        return body[name];
      }
    }
    return undefined;
  }

  /**
   * Turn a euro amount into cents, refusing more than two decimals.
   *
   * :param value: A number of euros.
   * :return: Cents, or null when the value is not a usable amount.
   */
  static centsOf(value) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return null;
    }
    const cents = Math.round(value * 100);
    if (Math.abs(cents - value * 100) > 1e-6 || cents > CoverageRules.MAX_AMOUNT_CENTS) {
      return null;
    }
    return cents;
  }

  /**
   * Check and normalise a claim a provider sends. Several field names are accepted, so
   * providers built separately can all send it; the README gives the preferred ones.
   *
   * :param body: The parsed JSON body.
   * :param senderKey: The provider key from the X-CareRelay-Provider header.
   * :return: {ok: true, claim} or {ok: false, reason, field}.
   */
  static normalizeClaim(body, senderKey) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send the claim as a JSON object.", field: null};
    }
    const claimCode = CoverageRules.pick(body, ["claimCode", "code", "claimId", "claimRef"]);
    if (typeof claimCode !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/.test(claimCode)) {
      return {ok: false, reason: "claimCode must be 3 to 40 letters, digits and dashes.", field: "claimCode"};
    }
    const patientId = CoverageRules.pick(body, ["patientId", "patient"]);
    if (typeof patientId !== "string" || !/^CR-\d{4}$/.test(patientId)) {
      return {ok: false, reason: "patientId must look like CR-1001.", field: "patientId"};
    }
    const memberNumber = CoverageRules.pick(body, ["memberNumber", "memberNo", "member", "memberId"]);
    if (typeof memberNumber !== "string" || !/^MHM-\d{5}$/.test(memberNumber)) {
      return {ok: false, reason: "memberNumber must look like MHM-55102.", field: "memberNumber"};
    }
    const provider = CoverageRules.pick(body, ["provider", "providerKey", "providerId"]);
    if (provider !== undefined && provider !== senderKey) {
      return {ok: false, reason: "The claim's provider is not the provider that signed it.", field: "provider"};
    }
    const date = CoverageRules.pick(body, ["serviceDate", "date", "completedAt", "dateOfService"]);
    let serviceDate = null;
    if (date !== undefined) {
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(date) || Number.isNaN(Date.parse(date.slice(0, 10)))) {
        return {ok: false, reason: "serviceDate must be a date such as 2026-11-24.", field: "serviceDate"};
      }
      serviceDate = date.slice(0, 10);
    }
    const emergency = CoverageRules.pick(body, ["emergency"]);
    if (emergency !== undefined && typeof emergency !== "boolean") {
      return {ok: false, reason: "emergency must be true or false.", field: "emergency"};
    }
    const rawLines = CoverageRules.pick(body, ["lines", "services", "items", "serviceLines"]);
    if (!Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > CoverageRules.MAX_LINES) {
      return {ok: false, reason: `A claim needs 1 to ${CoverageRules.MAX_LINES} service lines.`, field: "lines"};
    }
    const lines = [];
    for (const [index, raw] of rawLines.entries()) {
      const line = CoverageRules.normalizeLine(raw);
      if (!line.ok) {
        return {ok: false, reason: `Line ${index + 1}: ${line.reason}`, field: "lines"};
      }
      lines.push(line.line);
    }
    return {
      ok: true,
      claim: {
        claimCode: claimCode.toUpperCase(),
        patientId: patientId,
        memberNumber: memberNumber,
        provider: senderKey,
        serviceDate: serviceDate,
        emergency: emergency === true,
        lines: lines,
      },
    };
  }

  /**
   * Check and normalise one claim line.
   *
   * :param raw: The line, such as {code, quantity, amount}.
   * :return: {ok: true, line} or {ok: false, reason}.
   */
  static normalizeLine(raw) {
    if (typeof raw === "string") {
      raw = {code: raw};
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {ok: false, reason: "each line must be an object with a service code."};
    }
    const code = CoverageRules.pick(raw, ["code", "serviceCode", "service"]);
    if (typeof code !== "string" || !/^[A-Z0-9-]{2,24}$/.test(code)) {
      return {ok: false, reason: "code must be a CareRelay service code such as GP-VISIT."};
    }
    const quantity = CoverageRules.pick(raw, ["quantity", "qty", "units", "days"]) ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > CoverageRules.MAX_QUANTITY) {
      return {ok: false, reason: `quantity must be a whole number from 1 to ${CoverageRules.MAX_QUANTITY}.`};
    }
    let amountCents = CoverageRules.pick(raw, ["amountCents"]);
    if (amountCents !== undefined) {
      if (!Number.isInteger(amountCents) || amountCents < 0 || amountCents > CoverageRules.MAX_AMOUNT_CENTS) {
        return {ok: false, reason: "amountCents must be whole cents from 0 to 10000000."};
      }
    } else {
      const amount = CoverageRules.pick(raw, ["amount", "amountEur", "total", "price"]);
      if (amount !== undefined) {
        amountCents = CoverageRules.centsOf(amount);
        if (amountCents === null) {
          return {ok: false, reason: "amount must be euros with at most 2 decimals, up to 100000."};
        }
      } else {
        const service = PlanData.SERVICES[code];
        if (!service || service.priceCents === null) {
          return {ok: false, reason: `${code} has no list price, so the line needs an amount.`};
        }
        amountCents = service.priceCents * quantity;
      }
    }
    return {ok: true, line: {code: code, quantity: quantity, amountCents: amountCents}};
  }

  /**
   * Estimate what a plan pays for one service. Uses no member's data: by default it
   * assumes no deductible has been paid yet this year and no visit limit is used.
   *
   * :param plans: The plans.
   * :param rules: The rules by plan and code.
   * :param args: {plan, serviceCode, amount? (euros), quantity?, inNetwork?, emergency?,
   *   deductibleMet?}.
   * :return: The estimate, or {ok: false, reason, field}.
   */
  static estimate(plans, rules, args) {
    if (!args || typeof args !== "object") {
      return {ok: false, reason: "Give a plan and a service code.", field: null};
    }
    if (!Object.hasOwn(plans, args.plan)) {
      return {ok: false, reason: `Choose a plan: ${Object.keys(plans).join(", ")}.`, field: "plan"};
    }
    const service = PlanData.SERVICES[args.serviceCode];
    if (!service) {
      return {ok: false, reason: "Choose a CareRelay service code, such as GP-VISIT or LAB-MRI-KNEE.", field: "serviceCode"};
    }
    const quantity = args.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > CoverageRules.MAX_QUANTITY) {
      return {ok: false, reason: `Give a quantity from 1 to ${CoverageRules.MAX_QUANTITY}.`, field: "quantity"};
    }
    let amountCents;
    let amountSource;
    if (args.amount !== undefined && args.amount !== null) {
      amountCents = CoverageRules.centsOf(args.amount);
      if (amountCents === null) {
        return {ok: false, reason: "Give the amount in euros, with at most 2 decimals, up to €100,000.", field: "amount"};
      }
      amountSource = "the amount you gave";
    } else if (service.priceCents === null) {
      return {ok: false, reason: `${args.serviceCode} has no fixed price: give the amount on the pharmacy's bill (the €4.50 fee plus the medicine).`, field: "amount"};
    } else {
      amountCents = service.priceCents * quantity;
      amountSource = `the CareRelay list price (${CoverageRules.money(service.priceCents)} per ${service.perUnit})`;
    }
    for (const flag of ["inNetwork", "emergency", "deductibleMet"]) {
      if (args[flag] !== undefined && typeof args[flag] !== "boolean") {
        return {ok: false, reason: `${flag} must be true or false.`, field: flag};
      }
    }
    const inNetwork = args.inNetwork !== false;
    const emergency = CoverageRules.isEmergency(args.serviceCode, args.emergency === true, []);
    const plan = plans[args.plan];
    const rule = rules[args.plan][args.serviceCode];
    const preApprovalRequired = CoverageRules.needsPreApproval(rule, emergency);
    const usage = {deductibleUsedCents: args.deductibleMet ? plan.deductibleCents : 0, oopUsedCents: 0, visits: {}};
    // The estimate shows what is paid once pre-approved, and says that it is needed.
    const line = CoverageRules.decideLine({
      planInfo: plan,
      rules: rules[args.plan],
      usage: usage,
      approvals: new Set([args.serviceCode]),
      emergency: emergency,
      inNetwork: inNetwork,
    }, {code: args.serviceCode, quantity: quantity, amountCents: amountCents});
    const covered = line.outcome !== "not covered";
    const answer = covered
      ? `${plan.name} pays ${CoverageRules.money(line.insurerCents)} and you pay ${CoverageRules.money(line.patientCents)} of ${CoverageRules.money(amountCents)}.`
      : `${plan.name} does not cover ${service.name.toLowerCase()}: you pay ${CoverageRules.money(line.patientCents)}.`;
    return {
      ok: true,
      plan: args.plan,
      planName: plan.name,
      serviceCode: args.serviceCode,
      service: service.name,
      quantity: quantity,
      amount: CoverageRules.money(amountCents),
      amountSource: amountSource,
      covered: covered,
      insurerPays: CoverageRules.money(line.insurerCents),
      patientPays: CoverageRules.money(line.patientCents),
      insurerPaysCents: line.insurerCents,
      patientPaysCents: line.patientCents,
      preApprovalRequired: preApprovalRequired,
      inNetwork: inNetwork,
      emergency: emergency,
      deductibleAssumed: args.deductibleMet ? "already met this year" : `none paid yet this year (${CoverageRules.money(plan.deductibleCents)} to go)`,
      rule: CoverageRules.ruleText(rule),
      answer: answer,
      how: line.reason,
      note: "An estimate from the plan rules, not a promise. The real claim uses your own deductible, out-of-pocket total and visit counts so far this year.",
    };
  }

  /**
   * The plan comparison: one row per service code with each plan's rule.
   *
   * :param plans: The plans.
   * :param rules: The rules by plan and code.
   * :return: A list of {code, service, listPrice, basic, silver, gold}.
   */
  static comparison(plans, rules) {
    return Object.entries(PlanData.SERVICES).map(([code, service]) => {
      const row = {
        code: code,
        service: service.name,
        listPrice: service.priceCents === null ? "€4.50 + medicine" : `${CoverageRules.money(service.priceCents)} per ${service.perUnit}`,
      };
      for (const plan of Object.keys(plans)) {
        row[plan] = CoverageRules.ruleText(rules[plan][code]);
      }
      return row;
    });
  }
}
