// Agent mesh actions (this site's own copy): the reservation the blood centre shares only
// with verified partner organisations, through its bridge.
import { BloodData } from "./blood-data.js";
import { BloodRules } from "./blood-rules.js";
import { PartnerGate } from "./partner-gate.js";

/**
 * A partner's reservation carries only a non-personal REF code made by the partner's
 * page for a verified patient's case, never a name, patient ID or booking code. The
 * registered site is the calling organisation, taken from the bridge's caller origin,
 * never from the request.
 */
export class MeshActions {
  /** The verified relations that may reserve units, and the registered site each one is. */
  static RESERVE_SITES = {
    "https://carerelay-hospital.vercel.app": "alderbrook-general",
    "https://carerelay-clinic.vercel.app": "willow-street-clinic",
  };

  static RESERVE_CALLERS = Object.keys(MeshActions.RESERVE_SITES);

  /** :return: The bridge's reservation definition (without execute). */
  static reserveSchema() {
    return {
      name: "reserve_units",
      effect: "irreversible",
      description: "Verified hospital and clinic only: reserve units for the calling organisation, taken out of stock and held for it. Give the recipient's group, a compatible unit group with stock from check_availability, the component, units, urgency and the caller's REF- code; never a name, patient ID or booking code. Returns the reservation code, or ok false with the reason.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["recipientGroup", "unitGroup", "component", "units", "urgency", "ref"],
        properties: {
          recipientGroup: {type: "string", enum: BloodData.GROUPS},
          unitGroup: {type: "string", enum: BloodData.GROUPS},
          component: {type: "string", enum: Object.keys(BloodData.COMPONENTS)},
          units: {type: "integer", minimum: 1, maximum: 50},
          urgency: {type: "string", enum: Object.keys(BloodData.URGENCY)},
          ref: {type: "string", minLength: 10, maxLength: 10, description: "REF-XXXXXX: REF- and 6 capitals or digits."},
        },
      },
    };
  }

  /**
   * The bridge's reservation: re-check the caller with the registry, then reserve on the
   * centre's live server, which checks everything again in one transaction.
   *
   * :param store: The bridge's store.
   * :param args: The validated request.
   * :param context: The bridge's context, with callerOrigin.
   * :return: A promise of the receipt, or {ok: false, reason}.
   */
  static async reserve(store, args, context) {
    const caller = context && context.callerOrigin;
    const refusal = await PartnerGate.refuseCaller(caller, MeshActions.RESERVE_CALLERS);
    if (refusal) {
      return {ok: false, reason: refusal.reason.replace("Nothing was held.", "Nothing was reserved.")};
    }
    if (!/^REF-[A-Z0-9]{6}$/.test(String(args.ref))) {
      return {ok: false, reason: "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", field: "ref"};
    }
    const snapshot = await store.snapshot();
    if (store.mode !== "live") {
      return {ok: false, reason: "Reserving for a partner needs the centre's live server, which is not reachable now. Nothing was reserved."};
    }
    const request = {hospitalId: MeshActions.RESERVE_SITES[caller], requestReference: args.ref, recipientGroup: args.recipientGroup,
      unitGroup: args.unitGroup, component: args.component, units: args.units, urgency: args.urgency, expectedVersion: snapshot.version};
    const check = BloodRules.checkReservation(snapshot, request);
    if (!check.ok) {
      return check;
    }
    const {expectedVersion, ...record} = request;
    const stored = await store.reserve(record, expectedVersion);
    return stored.ok === false ? stored : {ok: true, code: stored.code, ...check.summary};
  }
}
