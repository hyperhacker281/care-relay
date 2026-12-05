// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { LabPage } from "../js/lab-page.js";
import { LabRules } from "../js/lab-rules.js";
import { LabStore } from "../js/lab-store.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares the lab's reads with every site that calls its network: the facts and
 * catalogue, one test's details, and the free slots. All are public facts the page shows.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. Slots come from the lab's server when it answers, else from the demo data,
 * labelled. No patient data is ever read here.
 */
class BridgeActions {
  /** The catalogue, hours and free slots are public, like the page: every site may read them. */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.labState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.testInfo(), ...shared, execute: BridgeActions.testInfo});
    // v2: tests by name, earliest visit slots, slots on a date, a date/time check.
    for (const schema of ActionSchemas.v2()) {
      const method = LabPage.V2_METHODS[schema.name];
      actions.register({...schema, ...shared, execute: (args) => new LabPage(null, LabStore.forBridge())[method](args)});
    }
    // Agent mesh: a hold changes something, so only the verified relations listed here get
    // it, and MeshActions.hold re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.holdSchema(), availability: "bridge", callerOrigins: MeshActions.HOLD_CALLERS,
      execute: (args, context) => MeshActions.hold(LabStore.forBridge(), args, context)});
  }

  /**
   * :return: A promise of the lab's state, without what this site's own page shows.
   */
  static async readState() {
    const store = LabStore.forBridge();
    await store.probe();
    return LabPage.stateOf(store.dataSource);
  }

  /**
   * :param args: The validated {testCode}.
   * :return: A promise of the test's details.
   */
  static async testInfo(args) {
    return LabRules.testInfo(args.testCode);
  }
}

export const registerActions = BridgeActions.registerActions;
