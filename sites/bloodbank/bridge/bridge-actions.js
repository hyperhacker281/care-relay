// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { BloodRules } from "../js/blood-rules.js";
import { CentrePage } from "../js/centre-page.js";
import { MeshActions } from "../js/mesh-actions.js";
import { StockStore } from "../js/stock-store.js";

/**
 * Shares the centre's two reads with every site that calls its network: the stock and
 * facts, and the availability check. Both are public facts the page itself shows.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the site's own server (StockStore.forBridge), so partners see the
 * live stock; when the server cannot be reached, they get the seed stock, labelled.
 */
class BridgeActions {
  /**
   * The sites allowed to call these reads. The stock board is public, like the page, so
   * every site may read it.
   */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.centreState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.checkAvailability(), ...shared, execute: BridgeActions.checkAvailability});
    // Agent mesh: a reservation changes stock, so only the verified hospital and clinic get
    // it, and MeshActions.reserve re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.reserveSchema(), availability: "bridge", callerOrigins: MeshActions.RESERVE_CALLERS,
      execute: (args, context) => MeshActions.reserve(StockStore.forBridge(), args || {}, context)});
  }

  /**
   * Read the centre's facts and stock: from the centre's server, else the seed stock.
   *
   * :return: A promise of the state, as the page's read gives it, without the page's
   *   own latest reservation.
   */
  static async readState() {
    const store = StockStore.forBridge();
    return CentrePage.stateOf(await store.snapshot(), store.dataSource);
  }

  /**
   * Check availability with the site's own rules on the live stock, else the seed stock.
   *
   * :param args: The validated request.
   * :return: A promise of the answer.
   */
  static async checkAvailability(args) {
    const store = StockStore.forBridge();
    const answer = BloodRules.availability(await store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }
}

export const registerActions = BridgeActions.registerActions;
