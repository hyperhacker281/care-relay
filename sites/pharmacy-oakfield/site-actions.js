// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/oakfield-page.js), so the
// assistant and the page's own forms share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { ListCheck } from "./js/list-check.js";

/**
 * Describes Oakfield 24h Pharmacy's operations as actions the agents can call. The
 * runtime validates arguments before execute runs, and asks the visitor to confirm the
 * ward courier.
 */
class SiteActions {
  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.pharmacyState(), execute: () => App.page.getState()});
    actions.register({...ActionSchemas.findMedicine(), execute: (args) => App.page.findMedicine(args)});
    actions.register({...ActionSchemas.checkList(), execute: (args) => ListCheck.run(args)});
    actions.register({...ActionSchemas.emergencySupply(), execute: (args) => App.page.checkEmergencySupply(args)});
    actions.register({...ActionSchemas.requestCourier(), execute: (args) => App.page.requestCourier(args)});
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
