import { CoverageRules } from "./coverage-rules.js";
import { PlanData } from "./plan-data.js";

/**
 * The public view of the insurer that the page, the assistant, the action bridge and the
 * server's GET /insurer/api/state all give: plans, coverage, network and facts. It never
 * holds a member's data.
 */
export class InsurerView {
  /**
   * Build the public state from reference data.
   *
   * :param reference: {plans, rules, network}, from the server or PlanData.
   * :param dataSource: Where the reference data comes from.
   * :return: Plain JSON data.
   */
  static stateOf(reference, dataSource) {
    return {
      dataSource: dataSource,
      insurer: {name: "Meridian Health Mutual", ...PlanData.FACTS},
      links: {...PlanData.LINKS},
      planYear: PlanData.PLAN_YEAR,
      plans: Object.entries(reference.plans).map(([key, plan]) => ({
        key: key,
        name: plan.name,
        monthlyPremium: CoverageRules.money(plan.monthlyPremiumCents),
        annualDeductible: CoverageRules.money(plan.deductibleCents),
        outOfPocketMax: CoverageRules.money(plan.outOfPocketMaxCents),
        summary: plan.summary,
      })),
      coverage: CoverageRules.comparison(reference.plans, reference.rules),
      outOfNetwork: `Non-emergency care outside the network: ${PlanData.OUT_OF_NETWORK_PCT}% after the deductible, no fixed fees. Emergencies are paid as in network.`,
      network: Object.entries(reference.network).map(([key, provider]) => ({key: key, ...provider})),
    };
  }
}
