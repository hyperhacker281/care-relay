import { HarbourCatalogue } from "./harbour-catalogue.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share. Each caller adds its own execute.
 */
export class ActionSchemas {
  /** :return: The read of the shop, without execute. */
  static pharmacyState() {
    return {
      name: "get_pharmacy_state",
      description: "Read Harbourside Chemist: address, opening hours, partner pharmacies with links, every product by SKU with category, active ingredient, price, packs in stock and supply notes, the click and collect lockers with free boxes and ready times, home delivery zones with fees and open delivery windows, the visitor's basket and latest order here. Changes nothing. Call it in each turn that needs these facts.",
      effect: "read",
      inputSchema: {type: "object", properties: {}, additionalProperties: false},
    };
  }

  /** :return: The catalogue search, without execute. */
  static findMedicine() {
    return {
      name: "find_medicine",
      description: "Search Harbourside's catalogue by product, medicine, active ingredient or aisle name, with an optional strength: products by SKU with price, packs in stock, prescription only or not, supply notes, and generic equivalents (same active ingredient, other strengths or forms) in stock. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: {type: "string", minLength: 3, maxLength: 60, description: "Name, active ingredient or aisle, optionally with strength and form, such as \"atorvastatin 20 mg\"."},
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
      description: "Check a list of medicines (such as a prescription) against Harbourside's live stock in one call: per item, in stock or not, a quantity band (none, low, ok), the price for the quantity, and an alternative when out. Changes nothing.",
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

  /** :return: The basket add, without execute. */
  static addToBasket() {
    return {
      name: "add_to_basket",
      description: "Add packs of an over-the-counter product to the visitor's click and collect basket on this page. Call it only when the visitor asks. Prescription-only products are refused. Returns the basket.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sku", "quantity"],
        properties: {
          sku: {type: "string", enum: HarbourCatalogue.PRODUCTS.filter((product) => !product.rx).map((product) => product.sku), description: "The product's SKU from the catalogue."},
          quantity: {type: "integer", minimum: 1, maximum: 4, description: "Packs to add, from the visitor."},
        },
      },
    };
  }

  /** :return: The basket remove, without execute. */
  static removeFromBasket() {
    return {
      name: "remove_from_basket",
      description: "Take a product out of the visitor's basket on this page. Call it only when the visitor asks. Returns the basket.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["sku"],
        properties: {
          sku: {type: "string", minLength: 7, maxLength: 7, description: "The SKU of a product in the basket."},
        },
      },
    };
  }

  /** :return: The order, without execute. */
  static placeOrder() {
    return {
      name: "place_order",
      description: "Place the visitor's basket as a click and collect order, to collect at the counter or from a locker; paid on collection. Takes no name or contact details, never ask for them. In the turn you call it, first call website_get_pharmacy_state and use its basket.version. The browser asks the visitor to confirm. Returns the order code, the locker PIN, the total and when it is ready, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["collection", "expectedBasketVersion"],
        properties: {
          collection: {type: "string", enum: ["store", "locker"], description: "store (the counter) or locker, from the visitor."},
          lockerId: {type: "string", enum: Object.keys(HarbourCatalogue.LOCKERS), description: "For a locker: quay-street or station, from the visitor."},
          expectedBasketVersion: {type: "integer", minimum: 0, description: "basket.version from website_get_pharmacy_state in this turn."},
        },
      },
    };
  }
}
