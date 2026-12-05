// The actions this site shares with other agent sites, through its action bridge.
// The bridge loads this module in a hidden frame on this site's origin, which has no
// page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { ListCheck } from "../js/list-check.js";
import { MeshActions } from "../js/mesh-actions.js";
import { HarbourClock } from "../js/harbour-clock.js";
import { HarbourPage } from "../js/harbour-page.js";
import { HarbourRules } from "../js/harbour-rules.js";
import { ShopStore } from "../js/shop-store.js";

/**
 * Shares Harbourside's reads (with the list stock check) with every site that calls its network: the shop's
 * facts, stock, lockers and delivery windows, and the catalogue search. Both are public
 * facts the page shows, so the other Alderbrook pharmacies can ask "who has X in stock?".
 * The basket and orders stay on this site's own page.
 */
class BridgeActions {
  static CALLERS = ["*"];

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

  /** :return: A promise of the shop's state, without any visitor's basket or order. */
  static async readState() {
    const store = ShopStore.forBridge();
    return HarbourPage.stateOf(await store.snapshot(), store.dataSource, HarbourClock.now());
  }

  /** :return: A promise of the search answer, on the live stock when it can be read. */
  static async findMedicine(args) {
    const store = ShopStore.forBridge();
    const answer = HarbourRules.search(await store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }
}

export const registerActions = BridgeActions.registerActions;
