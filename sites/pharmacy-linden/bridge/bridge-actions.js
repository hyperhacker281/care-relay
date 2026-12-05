// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { DispensaryStore } from "../js/dispensary-store.js";
import { LindenClock } from "../js/linden-clock.js";
import { LindenPage } from "../js/linden-page.js";
import { LindenRules } from "../js/linden-rules.js";
import { ListCheck } from "../js/list-check.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares Linden's three reads with every site that calls its network: the pharmacy's facts
 * and stock, the medicine search and the list stock check. All are public facts the page itself shows, so
 * the other Alderbrook pharmacies can ask "who has X in stock?".
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the site's own server (DispensaryStore.forBridge), so partners
 * see the live stock; when the server cannot be reached, they get the seed stock,
 * labelled.
 */
class BridgeActions {
  /** The stock and the search are public, like the page, so every site may read them. */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.pharmacyState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.findMedicine(), ...shared, execute: BridgeActions.findMedicine});
    actions.register({...ActionSchemas.checkList(), ...shared, execute: (args) => ListCheck.run(args)});
    // Agent mesh: a hold changes stock, so only the verified clinic and hospital get it, and
    // MeshActions.hold re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.holdSchema(), availability: "bridge", callerOrigins: MeshActions.HOLD_CALLERS,
      execute: (args, context) => MeshActions.hold(args || {}, context)});
  }

  /**
   * :return: A promise of the state, as the page's read gives it, without what the
   *   page's own visitor booked.
   */
  static async readState() {
    const store = DispensaryStore.forBridge();
    return LindenPage.stateOf(await store.snapshot(), store.dataSource, LindenClock.now());
  }

  /**
   * :param args: The validated search.
   * :return: A promise of the answer.
   */
  static async findMedicine(args) {
    const store = DispensaryStore.forBridge();
    const answer = LindenRules.findMedicine(await store.snapshot(), args, LindenClock.today());
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }
}

export const registerActions = BridgeActions.registerActions;
