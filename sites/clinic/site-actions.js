// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/clinic-page.js), so the
// assistant and the page share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { MeshActions } from "./js/mesh-actions.js";

/**
 * Describes the clinic's operations as actions the agents can call. All are reads: the
 * clinic's public facts and the v2 reads (who treats a condition, the clinicians,
 * earliest slots, slots on a date, a date/time check). Their slotIds are the ones the
 * hub's website_book_slot books: one booking path. Booking, records and prescriptions are
 * private to each patient, so they happen in the patient hub with CareID, never here.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.clinicState(), execute: SiteActions.readState});
    const page = {find_care: "findCare", list_doctors: "listDoctors", earliest_slots: "earliestSlots", slots_on_date: "slotsOnDate", check_time: "checkTime"};
    for (const definition of ActionSchemas.v2()) {
      actions.register({...definition, execute: (args) => App.page[page[definition.name]](args || {})});
    }
    // Agent mesh: the signed-in clinician's case (verified patient only) and the pharmacy pick.
    const mesh = {get_doctor_case: MeshActions.getDoctorCase, suggest_pharmacy: MeshActions.suggestPharmacy};
    for (const definition of MeshActions.pageSchemas()) {
      actions.register({...definition, execute: (args) => mesh[definition.name](App.page, args || {})});
    }
  }

  /**
   * :return: A promise of the clinic's public facts.
   */
  static readState() {
    return App.page.getState();
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
