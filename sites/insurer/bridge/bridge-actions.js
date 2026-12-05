// The actions this site shares with other agent sites, through its action bridge.
// When another site's assistant calls this site, the bridge loads this module in a hidden
// frame on this site's origin, which has no page.
import { ActionSchemas } from "../js/action-schemas.js";
import { CoverageRules } from "../js/coverage-rules.js";
import { InsurerStore } from "../js/insurer-store.js";
import { InsurerView } from "../js/insurer-view.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares Meridian's two reads with every site: plans, rules and network, and the coverage
 * estimate. Both are public facts the page itself shows, and neither holds member data.
 */
class BridgeActions {
  static CALLERS = ["*"];

  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.insurerState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.estimateCoverage(), ...shared, execute: BridgeActions.estimate});
    // Agent mesh: plan rules, documents and pre-approval per service code (non-personal).
    actions.register({...MeshActions.coverageRulesSchema(), ...shared,
      execute: async (args) => MeshActions.coverageRules(await InsurerStore.forBridge().reference(), args || {})});
  }

  /** :return: A promise of the public state, from the server or the demo data. */
  static async readState() {
    const store = InsurerStore.forBridge();
    return InsurerView.stateOf(await store.reference(), store.dataSource);
  }

  /**
   * :param args: The validated request.
   * :return: A promise of the estimate.
   */
  static async estimate(args) {
    const store = InsurerStore.forBridge();
    const reference = await store.reference();
    const answer = CoverageRules.estimate(reference.plans, reference.rules, args);
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }
}

export const registerActions = BridgeActions.registerActions;
