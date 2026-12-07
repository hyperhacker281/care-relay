import { BloodData } from "./blood-data.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute.
 */
export class ActionSchemas {
  /**
   * The read of the centre's facts and stock.
   *
   * :return: The definition without execute.
   */
  static centreState() {
    return {
      name: "get_centre_state",
      description: "Read the Alderbrook Blood Centre's stock of red cells, platelets and plasma for each blood group with its level, the stock version, the registered hospitals, dispatch times by urgency and the centre's facts: address, phone, opening hours, who can reserve, privacy and donating. Changes nothing. Call it before answering about stock or the centre, and again in each turn that needs it.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * The availability check.
   *
   * :return: The definition without execute.
   */
  static checkAvailability() {
    return {
      name: "check_availability",
      description: "Check whether the centre can supply a number of units of one component for a recipient's blood group: the same group first, then each compatible group with units in stock, plus the dispatch time for the urgency. Changes nothing and reserves nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["recipientGroup", "component", "units", "urgency"],
        properties: {
          recipientGroup: {
            type: "string",
            enum: BloodData.GROUPS,
            description: "The recipient's ABO/RhD blood group, from the visitor.",
          },
          component: {
            type: "string",
            enum: Object.keys(BloodData.COMPONENTS),
            description: "red_cells, platelets or plasma.",
          },
          units: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            description: "Units needed, from the visitor.",
          },
          urgency: {
            type: "string",
            enum: Object.keys(BloodData.URGENCY),
            description: "emergency, urgent or routine, from the visitor. Use urgent if they did not say.",
          },
        },
      },
    };
  }
}
