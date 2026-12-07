// The actions this site shares with other agent sites, through its action bridge.
// The bridge loads this module in a hidden frame on this site's origin, which has no
// page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { ListCheck } from "../js/list-check.js";
import { MeshActions } from "../js/mesh-actions.js";
import { NightStore } from "../js/night-store.js";
import { OakfieldClock } from "../js/oakfield-clock.js";
import { OakfieldPage } from "../js/oakfield-page.js";
import { OakfieldRules } from "../js/oakfield-rules.js";

/**
 * Shares Oakfield's three reads with every site that calls its network: the pharmacy's
 * facts, formulary and shortage register, the formulary search, and the emergency supply
 * check. All are public facts the page shows, so the other Alderbrook pharmacies and the
 * hub can ask "who has X in stock?" at any hour. The ward courier stays on this page.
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
    actions.register({...ActionSchemas.emergencySupply(), ...shared, execute: BridgeActions.emergencySupply});
  }

  /** :return: A promise of the state, without the page's own latest courier. */
  static async readState() {
    const store = NightStore.forBridge();
    return OakfieldPage.stateOf(await store.snapshot(), store.dataSource, OakfieldClock.now());
  }

  /** :return: A promise of the search answer, on the live stock when it can be read. */
  static async findMedicine(args) {
    const store = NightStore.forBridge();
    const answer = OakfieldRules.search(await store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }

  /** :return: A promise of the emergency supply answer. */
  static async emergencySupply(args) {
    return OakfieldRules.emergencySupply(await NightStore.forBridge().snapshot(), args, OakfieldClock.now());
  }
}

export const registerActions = BridgeActions.registerActions;
