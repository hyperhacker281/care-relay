// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/insurer-page.js), so the
// assistant and the page's own estimator share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { MeshActions } from "./js/mesh-actions.js";

/**
 * Describes Meridian's two reads as actions the agents can call. Neither changes
 * anything, so neither needs a confirmation.
 */
class SiteActions {
  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.insurerState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.estimateCoverage(), execute: SiteActions.estimate});
    // Agent mesh: the plan rules partners ask about (non-personal), the same on the bridge.
    actions.register({...MeshActions.coverageRulesSchema(), execute: async (args) => MeshActions.coverageRules(await App.page.store.reference(), args || {})});
  }

  /** :return: A promise of the page state as plain JSON data. */
  static readState() {
    return App.page.getState();
  }

  /**
   * :param args: The validated request.
   * :return: A promise of the estimate.
   */
  static estimate(args) {
    return App.page.estimateCoverage(args);
  }
}

export const registerActions = SiteActions.registerActions;
