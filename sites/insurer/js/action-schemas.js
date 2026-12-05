import { PlanData } from "./plan-data.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute.
 */
export class ActionSchemas {
  /** :return: The read of plans, coverage, network and facts, without execute. */
  static insurerState() {
    return {
      name: "get_insurer_state",
      description: "Read Meridian Health Mutual's plans (monthly premium, annual deductible, out-of-pocket maximum), what each plan pays for every CareRelay service code (fixed fee or % after the deductible, yearly limits, pre-approval, exclusions), the out-of-network rule, the in-network providers, how claims and pre-approval work, contact facts and links. No member's data. Changes nothing.",
      effect: "read",
      inputSchema: {type: "object", properties: {}, additionalProperties: false},
    };
  }

  /** :return: The coverage estimate, without execute. */
  static estimateCoverage() {
    return {
      name: "estimate_coverage",
      description: "Estimate what one plan pays and what the member pays for one service, from the plan rules: covered or not, amounts in euros, whether pre-approval is needed. Uses no personal data; assumes no deductible paid yet this year unless deductibleMet is true. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["plan", "serviceCode"],
        properties: {
          plan: {type: "string", enum: Object.keys(PlanData.PLANS), description: "basic, silver or gold."},
          serviceCode: {type: "string", enum: Object.keys(PlanData.SERVICES), description: "The CareRelay service code."},
          amount: {type: "number", minimum: 0, maximum: 100000, description: "The bill in euros, if the visitor gave one. Needed for RX-DISPENSE (€4.50 fee plus the medicine). Leave out to use the list price."},
          quantity: {type: "integer", minimum: 1, maximum: 60, description: "Visits, days, tests or prescriptions. Default 1."},
          inNetwork: {type: "boolean", description: "False only when the visitor says the provider is outside the Meridian network."},
          emergency: {type: "boolean", description: "True when the visitor says it is an emergency."},
          deductibleMet: {type: "boolean", description: "True when the visitor says this year's deductible is already paid."},
        },
      },
    };
  }
}
