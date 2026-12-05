// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/circle-page.js), so the
// assistant and the page's own forms share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";

/**
 * Describes the donor circle's operations as actions the agents can call.
 *
 * All three only read. Signing up, answering an invitation and the staff view stay on
 * the site's own pages: they carry contacts or private codes, which never pass through
 * an agent.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.circleState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.checkEligibility(), execute: SiteActions.checkEligibility});
    actions.register({...ActionSchemas.findSessions(), execute: SiteActions.findSessions});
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
   * Check eligibility through the page's own operation.
   *
   * :param args: The validated answers.
   * :return: A promise of the answer.
   */
  static checkEligibility(args) {
    return App.page.checkEligibility(args);
  }

  /**
   * List sessions through the page's own operation.
   *
   * :param args: The validated filters.
   * :return: A promise of the answer.
   */
  static findSessions(args) {
    return App.page.findSessions(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
