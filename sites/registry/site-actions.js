// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/registry-page.js), so the
// assistant and the page's own directory filter and "Check a site" form share one set
// of rules. All three are reads. CareID sign-in is never an action: tokens and passwords
// stay in the page's own CareID form and never reach an agent.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";

/**
 * Describes the registry's operations as actions the agents can call.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.registryState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.findProviders(), execute: SiteActions.findProviders});
    actions.register({...ActionSchemas.verifyOrigin(), execute: SiteActions.verifyOrigin});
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
   * Search the directory through the page's own operation.
   *
   * :param args: The validated search.
   * :return: A promise of the answer.
   */
  static findProviders(args) {
    return App.page.findProviders(args);
  }

  /**
   * Check a site through the page's own operation.
   *
   * :param args: The validated address.
   * :return: A promise of the answer.
   */
  static verifyOrigin(args) {
    return App.page.verifyOrigin(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
