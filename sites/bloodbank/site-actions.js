// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/centre-page.js), so the
// assistant and the page's own forms share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { BloodData } from "./js/blood-data.js";

/**
 * Describes the blood centre's operations as actions the agents can call.
 *
 * The runtime validates arguments against inputSchema before execute runs, and asks the
 * visitor to confirm the irreversible reservation first.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.centreState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.checkAvailability(), execute: SiteActions.checkAvailability});
    actions.register(SiteActions.reserveUnitsAction());
  }

  /**
   * Return a fresh copy of the page state.
   *
   * :return: A promise of the page state as plain JSON data.
   */
  static readState() {
    return App.page.getState();
  }

  /**
   * Check availability through the page's own operation.
   *
   * :param args: The validated request.
   * :return: A promise of the answer.
   */
  static checkAvailability(args) {
    return App.page.checkAvailability(args);
  }

  /**
   * Describe the irreversible reservation that the visitor must confirm.
   *
   * :return: The action definition.
   */
  static reserveUnitsAction() {
    return {
      name: "reserve_units",
      description: "Reserve units for a registered hospital: takes them out of stock and holds them for that hospital. Only for hospital staff. First ask for the hospital, the hospital's request reference (never a patient's name), the recipient's group, the component, the units and the urgency, and pick a unit group with stock from website_check_availability. In the turn you call it, first call website_get_centre_state and wait for its result: this needs its current version, and results from earlier turns are not kept. The browser asks the visitor to confirm. Returns the reservation code, or ok false with the site's reason.",
      effect: "irreversible",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["hospitalId", "requestReference", "recipientGroup", "unitGroup", "component", "units", "urgency", "expectedVersion"],
        properties: {
          hospitalId: {
            type: "string",
            enum: Object.keys(BloodData.HOSPITALS),
            description: "The registered hospital's id, from website_get_centre_state.",
          },
          requestReference: {
            type: "string",
            minLength: 1,
            maxLength: 40,
            description: "The hospital's request reference from the visitor, such as AGH-2231. Never a patient's name.",
          },
          recipientGroup: {
            type: "string",
            enum: BloodData.GROUPS,
            description: "The recipient's blood group, from the visitor.",
          },
          unitGroup: {
            type: "string",
            enum: BloodData.GROUPS,
            description: "The blood group of the units to reserve: a compatible group with stock, from website_check_availability.",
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
            description: "Units to reserve, from the visitor.",
          },
          urgency: {
            type: "string",
            enum: Object.keys(BloodData.URGENCY),
            description: "emergency, urgent or routine, from the visitor.",
          },
          expectedVersion: {
            type: "integer",
            minimum: 0,
            description: "The stock version from website_get_centre_state in this turn.",
          },
        },
      },
      execute: SiteActions.reserveUnits,
    };
  }

  /**
   * Reserve through the same operation the page's own form uses.
   *
   * :param args: The validated, visitor-confirmed arguments.
   * :return: A promise of the receipt, or of {ok: false, reason} when the site refuses.
   */
  static reserveUnits(args) {
    return App.page.reserveUnits(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
