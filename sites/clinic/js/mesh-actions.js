// Agent mesh actions (this site's own copy): the doctor-side reads and form fills the
// clinic's assistant uses before it asks partner agents, and the slot hold the clinic
// shares only with verified partner organisations.
import { ClinicData } from "./clinic-data.js";
import { DoctorPortal } from "./doctor-portal.js";
import { PartnerGate } from "./partner-gate.js";

/**
 * Person-specific work needs a verified person: a clinician signed in to the doctors'
 * portal with a patient's booked appointment open (the patient booked it with CareID).
 * Partner requests carry only the non-personal REF code made here, never the patient.
 */
export class MeshActions {
  /** The verified relations that may hold a clinic slot (follow-up after a stay or a result). */
  static HOLD_CALLERS = ["https://carerelay-hospital.vercel.app", "https://carerelay-lab.vercel.app"];

  static NO_PERSON = "No verified patient here: a clinician must sign in to the doctors' portal and open a patient's booked appointment. Nothing was asked.";

  /** appointment code -> REF code, for this tab only. */
  static refs = new Map();

  /** :return: A new non-personal REF code. */
  static newRef() {
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    return `REF-${Array.from(bytes, (byte) => letters[byte % letters.length]).join("")}`;
  }

  /**
   * :param page: The clinic page.
   * :return: The open appointment of a verified patient, or null.
   */
  static verifiedCase(page) {
    const portal = page && page.portal;
    const appointment = portal && portal.doctor && portal.current && portal.current.appointment;
    if (!appointment || !/^CR-\d{4}$/.test(String(appointment.patientId)) || appointment.status === "cancelled") {
      return null;
    }
    return appointment;
  }

  /** :return: The definitions (without execute) of the page's mesh actions. */
  static pageSchemas() {
    return [
      {name: "get_doctor_case", effect: "read",
        description: "Signed-in clinician only: the open appointment's speciality, the medicines typed in the prescription form, the ticked lab tests, and a REF code to give partners. No patient name or ID. Refuses when no verified patient is open.",
        inputSchema: {type: "object", additionalProperties: false, properties: {}}},
      {name: "suggest_pharmacy", effect: "write",
        description: "Signed-in clinician only: pick the suggested pharmacy in the prescription form (the clinician still issues it). Call it only when the visitor asks, after the pharmacies said they have the medicines.",
        inputSchema: {type: "object", additionalProperties: false, required: ["pharmacy"], properties: {pharmacy: {type: "string", enum: ClinicData.PHARMACIES}}}},
    ];
  }

  /** :return: The bridge's hold definition (without execute). */
  static holdSchema() {
    return {
      name: "hold_slot", effect: "write",
      description: "Verified partner organisations only: hold one free clinic slot for 30 minutes while a follow-up is arranged. Give slotId and date from a slot read and the caller's REF- code; never a name, patient ID or booking code.",
      inputSchema: {type: "object", additionalProperties: false, required: ["slotId", "date", "ref"], properties: {
        slotId: {type: "string", maxLength: 80}, date: {type: "string", format: "date"}, ref: {type: "string", minLength: 10, maxLength: 10, description: "REF-XXXXXX: REF- and 6 capitals or digits."}}},
    };
  }

  /**
   * :param page: The clinic page.
   * :return: The case, or {ok: false, reason}.
   */
  static getDoctorCase(page) {
    const appointment = MeshActions.verifiedCase(page);
    if (!appointment) {
      return {ok: false, reason: MeshActions.NO_PERSON};
    }
    if (!MeshActions.refs.has(appointment.code)) {
      MeshActions.refs.set(appointment.code, MeshActions.newRef());
    }
    const rx = DoctorPortal.rxItems(page.byId("pf-rx-items").value || "").map(({medicine, strength, qty}) => ({medicine, strength, qty}));
    return {ok: true, ref: MeshActions.refs.get(appointment.code), speciality: appointment.speciality, mode: appointment.mode,
      rxItems: rx, labTests: page.portal.checked("pf-lab-tests")};
  }

  /**
   * :param page: The clinic page.
   * :param args: {pharmacy}.
   * :return: What was picked, or {ok: false, reason}.
   */
  static suggestPharmacy(page, args) {
    if (!MeshActions.verifiedCase(page)) {
      return {ok: false, reason: MeshActions.NO_PERSON};
    }
    if (!ClinicData.PHARMACIES.includes(args.pharmacy)) {
      return {ok: false, reason: "Pick one of the clinic's three partner pharmacies.", field: "pharmacy"};
    }
    page.byId("pf-rx-pharmacy").value = args.pharmacy;
    return {ok: true, pharmacy: ClinicData.PARTNERS[args.pharmacy].name, note: "Picked in the prescription form; the clinician issues it."};
  }

  /**
   * The bridge's hold: re-check the caller with the registry, then ask the server.
   *
   * :param store: The bridge's store.
   * :param args: {slotId, date, ref}.
   * :param context: The bridge's context, with callerOrigin.
   * :return: A promise of the hold, or {ok: false, reason}.
   */
  static async hold(store, args, context) {
    const refusal = await PartnerGate.refuseCaller(context && context.callerOrigin, MeshActions.HOLD_CALLERS);
    return refusal || store.holdSlot(args);
  }
}
