// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { HospitalPage } from "../js/hospital-page.js";
import { HospitalStore } from "../js/hospital-store.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares the hospital's three reads with every site that calls its network: the state,
 * the free-slot search and the amenities. All are public facts the page itself shows;
 * none holds a patient or an appointment.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the site's own server, so partners see the live beds and slots;
 * when the server cannot be reached, they get the seed data, labelled.
 */
class BridgeActions {
  /** The sites allowed to call these reads: every site, like the public page. */
  static CALLERS = ["*"];

  /**
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.hospitalState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.amenities(), ...shared, execute: BridgeActions.amenities});
    // v2 public reads, shared with every site (the patient hub's assistant among them).
    const kinds = {find_care: "find", list_free_times: "slots", get_wards: "wards"};
    for (const definition of ActionSchemas.v2()) {
      actions.register({...definition, ...shared, execute: async (args) => {
        const store = HospitalStore.create();
        const answer = await store.v2(kinds[definition.name], args || {});
        return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
      }});
    }
    // Agent mesh: a hold changes something, so only the verified relations listed here get
    // it, and MeshActions.hold re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.holdSchema(), availability: "bridge", callerOrigins: MeshActions.HOLD_CALLERS,
      execute: (args, context) => MeshActions.hold(HospitalStore.create(), args, context)});
  }

  /**
   * :return: A promise of the hospital's state, as the page's read gives it.
   */
  static async readState() {
    const store = HospitalStore.create();
    return HospitalPage.hospitalStateOf(await store.state(), store.dataSource);
  }

  /**
   * :return: A promise of the amenities and visiting hours.
   */
  static async amenities() {
    const store = HospitalStore.create();
    return HospitalPage.amenitiesOf(await store.state(), store.dataSource);
  }
}

export const registerActions = BridgeActions.registerActions;
