// Agent mesh actions (this site's own copy): the visit desk's case the lab's assistant
// uses before it asks partner agents, and the slot hold the lab shares only with verified
// partner organisations.
import { PartnerGate } from "./partner-gate.js";

/**
 * Person-specific work needs a verified person: lab staff unlocked on this page with a
 * patient's booked visit open at the desk (the patient booked with CareID, or a doctor
 * booked and the patient approved). Partner requests carry only the non-personal REF code
 * made here, never the patient.
 */
export class MeshActions {
  /** The verified relations that may hold a lab slot (a test a doctor orders). */
  static HOLD_CALLERS = ["https://carerelay-clinic.vercel.app", "https://carerelay-hospital.vercel.app"];

  static NO_PERSON = "No verified patient here: lab staff must unlock the staff view and open a patient's booked visit at the desk. Nothing was asked.";

  /** booking code -> REF code, for this tab only. */
  static refs = new Map();

  /** :return: A new non-personal REF code. */
  static newRef() {
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    return `REF-${Array.from(bytes, (byte) => letters[byte % letters.length]).join("")}`;
  }

  /**
   * :param page: The lab page.
   * :return: The open booking of a verified patient, or null.
   */
  static verifiedCase(page) {
    const staff = page && page.staff;
    const booking = staff && staff.code && staff.desk && staff.desk.open && staff.desk.open.booking;
    if (!booking || !/^CR-\d{4}$/.test(String(booking.patientId)) || booking.status === "cancelled") {
      return null;
    }
    return booking;
  }

  /** :return: The definitions (without execute) of the page's mesh actions. */
  static pageSchemas() {
    return [
      {name: "get_desk_case", effect: "read",
        description: "Lab staff only: the visit open at the desk: its test codes, whether a doctor ordered it, and a REF code to give partners. No patient name or ID. Refuses when no verified patient is open.",
        inputSchema: {type: "object", additionalProperties: false, properties: {}}},
    ];
  }

  /** :return: The bridge's hold definition (without execute). */
  static holdSchema() {
    return {
      name: "hold_slot", effect: "write",
      description: "Verified partner organisations only: hold one free lab slot for 30 minutes while a test order is sent. Give slotId and date from a slot read and the caller's REF- code; never a name, patient ID or booking code.",
      inputSchema: {type: "object", additionalProperties: false, required: ["slotId", "date", "ref"], properties: {
        slotId: {type: "string", maxLength: 80}, date: {type: "string", format: "date"}, ref: {type: "string", minLength: 10, maxLength: 10, description: "REF-XXXXXX: REF- and 6 capitals or digits."}}},
    };
  }

  /**
   * :param page: The lab page.
   * :return: The case, or {ok: false, reason}.
   */
  static getDeskCase(page) {
    const booking = MeshActions.verifiedCase(page);
    if (!booking) {
      return {ok: false, reason: MeshActions.NO_PERSON};
    }
    if (!MeshActions.refs.has(booking.code)) {
      MeshActions.refs.set(booking.code, MeshActions.newRef());
    }
    return {ok: true, ref: MeshActions.refs.get(booking.code), tests: (booking.tests || []).map((test) => test.code), doctorOrdered: Boolean(booking.orderCode)};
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
