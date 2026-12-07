import { LindenData } from "./linden-data.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute.
 */
export class ActionSchemas {
  /**
   * The read of the pharmacy's facts, stock, batches, open slots and compounding list.
   *
   * :return: The definition without execute.
   */
  static pharmacyState() {
    return {
      name: "get_pharmacy_state",
      description: "Read Linden Pharmacy: address, hours, services, partner pharmacies with links, every medicine with price, packs in stock and supply notes, stock batches with expiry dates, the pharmacist's open counselling and medicine-use review slots, and the compounding formulas with price and ready date. Changes nothing. Call it in each turn that needs these facts.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * The medicine search.
   *
   * :return: The definition without execute.
   */
  static findMedicine() {
    return {
      name: "find_medicine",
      description: "Search Linden's medicines by name or generic name, with an optional strength: products, strengths, packs in stock, prices, supply notes, other strengths or forms of the same generic medicine in stock, and what Linden can compound instead. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: {
            type: "string",
            minLength: 3,
            maxLength: 60,
            description: "Medicine or generic name, optionally with strength and form, such as \"atorvastatin 20 mg\" or \"amoxicillin oral suspension\".",
          },
          strength: {
            type: "string",
            maxLength: 30,
            description: "Optional strength, such as \"20 mg\".",
          },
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
      description: "Check a list of medicines (such as a prescription) against Linden's live stock in one call: per item, in stock or not, a quantity band (none, low, ok), the price for the quantity, and an alternative when out. Changes nothing.",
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

  /**
   * The booking with the pharmacist.
   *
   * :return: The definition without execute.
   */
  static bookAppointment() {
    return {
      name: "book_pharmacist_appointment",
      description: "Book a private counselling appointment or a medicine-use review with Linden's pharmacist, in an open slot. Takes no name or contact details, never ask for them: the visitor gets a code to give at the counter. In the turn you call it, first call website_get_pharmacy_state and pick a slot from its openSlots for that service. The browser asks the visitor to confirm. Returns the code, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["service", "slotStart", "topic"],
        properties: {
          service: {
            type: "string",
            enum: Object.keys(LindenData.SERVICES),
            description: "counselling or medicine_use_review.",
          },
          slotStart: {
            type: "string",
            minLength: 16,
            maxLength: 16,
            description: "An open slot's slotStart, such as 2026-11-26T14:00.",
          },
          topic: {
            type: "string",
            enum: Object.keys(LindenData.TOPICS),
            description: "What it is about, from the visitor.",
          },
        },
      },
    };
  }

  /**
   * The compounding request.
   *
   * :return: The definition without execute.
   */
  static requestCompounding() {
    return {
      name: "request_compounding",
      description: "Ask Linden's compounding room to make one of its formulas, such as an oral liquid when a medicine is short. Needs a prescription. Takes no name or contact details, never ask for them. Ask the visitor which formula, how many, the date they need it by and whether they have a prescription; ready dates and prices are in website_get_pharmacy_state. The browser asks the visitor to confirm. Returns a code, the price and the ready date, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["formulaId", "quantity", "neededBy", "hasPrescription"],
        properties: {
          formulaId: {
            type: "string",
            enum: Object.keys(LindenData.FORMULAS),
            description: "The formula's id from compoundingFormulas.",
          },
          quantity: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description: "Bottles or tubes, from the visitor.",
          },
          neededBy: {
            type: "string",
            minLength: 10,
            maxLength: 10,
            description: "The date it is needed by, YYYY-MM-DD, from the visitor.",
          },
          hasPrescription: {
            type: "boolean",
            description: "True only if the visitor says they have a prescription for it.",
          },
        },
      },
    };
  }
}
