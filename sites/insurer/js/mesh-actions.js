// Agent mesh actions (this site's own copy): the coverage rules every site may read, so a
// clinic, hospital or lab can tell a patient what a plan covers and which documents a
// claim needs. Non-personal: plan rules only, never a member.
import { CoverageRules } from "./coverage-rules.js";
import { PlanData } from "./plan-data.js";

export class MeshActions {
  /** What a claim line needs besides the itemised invoice with its service code. */
  static DOCUMENTS = {
    "SPEC-VISIT": ["GP referral letter"],
    "ADMIT-DAY": ["Discharge summary"],
    "ICU-DAY": ["Discharge summary"],
    "LAB-CBC": ["Test order from the prescriber"],
    "LAB-LIPID": ["Test order from the prescriber"],
    "LAB-HBA1C": ["Test order from the prescriber"],
    "LAB-XRAY-CHEST": ["Test order from the prescriber"],
    "LAB-MRI-KNEE": ["Test order from the prescriber"],
    "RX-DISPENSE": ["Prescription code"],
  };

  /** :return: The coverage_rules definition (without execute). */
  static coverageRulesSchema() {
    return {
      name: "coverage_rules",
      effect: "read",
      description: "Read one plan's coverage rules for CareRelay service codes (all codes when none are given): covered % or fixed fee, annual limit, whether pre-approval is needed, and the documents a claim needs. Plan rules only, no member data. Changes nothing.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["plan"],
        properties: {
          plan: {type: "string", enum: Object.keys(PlanData.PLANS), description: "basic, silver or gold."},
          serviceCodes: {type: "array", maxItems: 12, items: {type: "string", enum: Object.keys(PlanData.SERVICES)}, description: "The CareRelay service codes; leave out for all."},
        },
      },
    };
  }

  /**
   * :param reference: The plans and rules (the store's reference data).
   * :param args: {plan, serviceCodes?}.
   * :return: The rules, or {ok: false, reason}.
   */
  static coverageRules(reference, args) {
    const plan = reference.plans[args.plan];
    const rules = reference.rules[args.plan];
    if (!plan || !rules) {
      return {ok: false, reason: "Choose basic, silver or gold.", field: "plan"};
    }
    const codes = Array.isArray(args.serviceCodes) && args.serviceCodes.length ? [...new Set(args.serviceCodes)] : Object.keys(PlanData.SERVICES);
    const unknown = codes.find((code) => !Object.hasOwn(PlanData.SERVICES, code));
    if (unknown) {
      return {ok: false, reason: `${String(unknown).slice(0, 20)} is not a CareRelay service code.`, field: "serviceCodes"};
    }
    return {
      ok: true,
      plan: plan.name,
      deductible: CoverageRules.money(plan.deductibleCents),
      rules: codes.map((code) => {
        const rule = rules[code] || {kind: "excluded"};
        const preApproval = rule.kind === "excluded" ? null : rule.preApproval || null;
        const documents = ["Itemised invoice with the service code", ...(MeshActions.DOCUMENTS[code] || [])];
        if (preApproval) {
          documents.push("Pre-approval reference");
        }
        return {
          code: code,
          service: PlanData.SERVICES[code].name,
          covered: CoverageRules.ruleText(rule),
          coveredPct: rule.kind === "excluded" ? 0 : rule.kind === "coinsurance" ? rule.coveredPct : rule.copayCents === 0 ? 100 : null,
          fixedFee: rule.kind === "copay" && rule.copayCents ? CoverageRules.money(rule.copayCents) : null,
          annualLimit: rule.annualLimit || null,
          needsPreApproval: preApproval === "always" ? "yes" : preApproval === "unless-emergency" ? "yes, unless an emergency" : "no",
          documentsRequired: documents,
        };
      }),
      note: "Plan rules, not a promise: the claim is decided when it arrives.",
    };
  }
}
