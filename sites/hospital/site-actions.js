// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/hospital-page.js), so the
// assistant and the page's own forms share one set of rules.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { MeshActions } from "./js/mesh-actions.js";

/**
 * Describes the hospital's operations as actions the agents can call. All only read:
 * free times come from list_free_times, whose slotIds the hub's website_book_slot books,
 * and the staff view stays on the page, so the assistant never sees a patient or the
 * staff code.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.hospitalState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.amenities(), execute: SiteActions.amenities});
    const kinds = {find_care: "find", list_free_times: "slots", get_wards: "wards"};
    for (const definition of ActionSchemas.v2()) {
      actions.register({...definition, execute: (args) => App.page.v2(kinds[definition.name], args)});
    }
    // Agent mesh: the signed-in doctor's case (verified patient only) and the pharmacy pick.
    const mesh = {get_doctor_case: MeshActions.getDoctorCase, suggest_pharmacy: MeshActions.suggestPharmacy};
    for (const definition of MeshActions.pageSchemas()) {
      actions.register({...definition, execute: (args) => mesh[definition.name](App.page, args || {})});
    }
  }

  /**
   * :return: A promise of the hospital's state as plain JSON data.
   */
  static readState() {
    return App.page.getState();
  }

  /**
   * :return: A promise of the amenities and visiting hours.
   */
  static amenities() {
    return App.page.getAmenities();
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
