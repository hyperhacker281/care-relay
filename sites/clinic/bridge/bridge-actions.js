// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { ClinicStore } from "../js/clinic-store.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares the clinic's reads with every site that calls its network: the public facts,
 * the free-slot search and the v2 reads (who treats a condition, clinicians, slots). Both are facts the public page shows; neither holds a
 * patient record.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the clinic's own server (ClinicStore.forBridge); when it cannot
 * be reached, callers get the seed data, labelled as demo data.
 */
class BridgeActions {
  /** Public facts, like the page: every site may read them. */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.clinicState(), ...shared, execute: BridgeActions.readState});
    // v2 public reads, so the patient hub's assistant (and any site) can ask who treats
    // a condition and what is free.
    const store = {find_care: "findCare", list_doctors: "catalog", earliest_slots: "earliestSlots", slots_on_date: "slotsOnDate", check_time: "checkTime"};
    for (const definition of ActionSchemas.v2()) {
      actions.register({...definition, ...shared, execute: (args) => BridgeActions.v2(store[definition.name], args || {})});
    }
    // Agent mesh: a hold changes something, so only the verified relations listed here get
    // it, and MeshActions.hold re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.holdSchema(), availability: "bridge", callerOrigins: MeshActions.HOLD_CALLERS,
      execute: (args, context) => MeshActions.hold(ClinicStore.forBridge(), args, context)});
  }

  /**
   * :param method: The store method.
   * :param args: The validated arguments.
   * :return: A promise of the answer, with where its data came from.
   */
  static async v2(method, args) {
    const store = ClinicStore.forBridge();
    const answer = await store[method](args);
    if (method === "catalog" && args.speciality) {
      answer.doctors = answer.doctors.filter((doctor) => doctor.speciality === args.speciality);
    }
    return answer.ok ? {...answer, dataSource: store.dataSource} : answer;
  }

  /**
   * :return: A promise of the clinic's public facts, from its server or the seed data.
   */
  static readState() {
    return ClinicStore.forBridge().state();
  }
}

export const registerActions = BridgeActions.registerActions;
