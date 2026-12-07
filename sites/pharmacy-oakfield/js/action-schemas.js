import { OakfieldFormulary } from "./oakfield-formulary.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share. Each caller adds its own execute.
 */
export class ActionSchemas {
  /** :return: The read of the pharmacy, without execute. */
  static pharmacyState() {
    return {
      name: "get_pharmacy_state",
      description: "Read Oakfield 24h Pharmacy: open now or night window, address, partner pharmacies with links, every formulary line with price, packs on hand, reorder level and shortage, the shortage register with expected restock and alternatives, emergency supply conditions, hospital wards and courier speeds, and the stock version. Changes nothing. Call it in each turn that needs these facts.",
      effect: "read",
      inputSchema: {type: "object", properties: {}, additionalProperties: false},
    };
  }

  /** :return: The formulary search, without execute. */
  static findMedicine() {
    return {
      name: "find_medicine",
      description: "Search Oakfield's formulary by medicine or generic name, with an optional strength: lines with packs on hand and price, the same medicine in other strengths or forms on hand, shortage register entries, and the emergency supply rule. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: {type: "string", minLength: 3, maxLength: 60, description: "Medicine or generic name, optionally with strength and form, such as \"amoxicillin oral suspension\"."},
          strength: {type: "string", maxLength: 30, description: "Optional strength, such as \"20 mg\"."},
        },
      },
    };
  }

  /**
   * The list stock check, for a whole prescription at once.
   *
   * :return: The definition without execute.
   */
  static checkList() {
    return {
      name: "check_list",
      description: "Check a list of medicines (such as a prescription) against Oakfield's live stock in one call: per item, in stock or not, a quantity band (none, low, ok), the price for the quantity, and an alternative when out. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items"],
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: 12,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["name"],
              properties: {
                name: {type: "string", minLength: 2, maxLength: 80, description: "Medicine name, such as \"Atorvastatin\"."},
                strength: {type: "string", maxLength: 40, description: "Optional strength, such as \"20 mg\"."},
                qty: {type: "integer", minimum: 1, maximum: 1000, description: "Optional number of units (tablets, inhalers)."},
              },
            },
          },
        },
      },
    };
  }

  /** :return: The emergency supply check, without execute. */
  static emergencySupply() {
    return {
      name: "check_emergency_supply",
      description: "Check whether Oakfield's pharmacist can supply a medicine without a prescription in an emergency, the most it can supply, the conditions, and what is on hand now. Changes nothing; the pharmacist decides at the counter.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["medicine"],
        properties: {
          medicine: {type: "string", minLength: 3, maxLength: 60, description: "The medicine's name, from the visitor."},
        },
      },
    };
  }

  /** :return: The ward courier, without execute. */
  static requestCourier() {
    return {
      name: "request_ward_courier",
      description: "Send Oakfield's courier with medicine to an Alderbrook General Hospital ward. Only for hospital ward staff. Ask for the ward, the ward's request reference (never a patient's name), the formulary line, packs and speed. In the turn you call it, first call website_get_pharmacy_state: this needs its current version. The browser asks the visitor to confirm. Returns the courier code and delivery promise, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["wardId", "wardReference", "code", "packs", "urgency", "expectedVersion"],
        properties: {
          wardId: {type: "string", enum: Object.keys(OakfieldFormulary.WARDS), description: "The ward's id from website_get_pharmacy_state."},
          wardReference: {type: "string", minLength: 1, maxLength: 40, description: "The ward's request reference, such as W4B-0193. Never a patient's name."},
          code: {type: "string", enum: OakfieldFormulary.LINES.map((line) => line.code), description: "The formulary line's code."},
          packs: {type: "integer", minimum: 1, maximum: 10, description: "Packs to send, from the visitor."},
          urgency: {type: "string", enum: Object.keys(OakfieldFormulary.COURIER), description: "stat, urgent or scheduled, from the visitor."},
          expectedVersion: {type: "integer", minimum: 0, description: "The stock version from website_get_pharmacy_state in this turn."},
        },
      },
    };
  }
}
