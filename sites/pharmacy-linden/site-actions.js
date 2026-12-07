// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/linden-page.js), so the
// assistant and the page's own forms share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { ListCheck } from "./js/list-check.js";

/**
 * Describes Linden Pharmacy's operations as actions the agents can call.
 *
 * The runtime validates arguments against inputSchema before execute runs, and asks the
 * visitor to confirm the irreversible booking and compounding request first.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.pharmacyState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.findMedicine(), execute: SiteActions.findMedicine});
    actions.register({...ActionSchemas.checkList(), execute: (args) => ListCheck.run(args)});
    actions.register({...ActionSchemas.bookAppointment(), execute: SiteActions.bookAppointment});
    actions.register({...ActionSchemas.requestCompounding(), execute: SiteActions.requestCompounding});
  }

  /** :return: A promise of the page state as plain JSON data. */
  static readState() {
    return App.page.getState();
  }

  /**
   * :param args: The validated search.
   * :return: A promise of the answer.
   */
  static findMedicine(args) {
    return App.page.findMedicine(args);
  }

  /**
   * :param args: The validated, visitor-confirmed booking.
   * :return: A promise of the receipt, or of {ok: false, reason}.
   */
  static bookAppointment(args) {
    return App.page.bookAppointment(args);
  }

  /**
   * :param args: The validated, visitor-confirmed request.
   * :return: A promise of the receipt, or of {ok: false, reason}.
   */
  static requestCompounding(args) {
    return App.page.requestCompounding(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
