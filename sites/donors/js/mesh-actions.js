// Agent mesh actions (this site's own copy): the blood request the donor circle shares only
// with verified partner organisations, through its bridge.
import { CircleData } from "./circle-data.js";
import { PartnerGate } from "./partner-gate.js";

/**
 * A partner's request carries only a non-personal REF code made by the partner's page for
 * a verified patient's case, never a name, patient ID or booking code. The sender is the
 * calling organisation, taken from the bridge's caller origin, never from the request.
 * The server creates the same request the signed inbox creates.
 */
export class MeshActions {
  /** The verified relations that may post a request, and the provider key each one is. */
  static POST_SENDERS = {
    "https://hospital.care.example.invalid": "hospital",
    "https://clinic.care.example.invalid": "clinic",
  };

  static POST_CALLERS = Object.keys(MeshActions.POST_SENDERS);

  /** :return: The bridge's post_request definition (without execute). */
  static postSchema() {
    return {
      name: "post_request",
      effect: "write",
      description: "Verified hospital and clinic only: post a blood request to the circle, which invites ready volunteers of that group (nearest area first). Give the group, units, optional area, neededBy (date or date-time), urgency and the caller's REF- code; never a name, patient ID or booking code. Returns how many were invited.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["group", "units", "neededBy", "urgency", "ref"],
        properties: {
          group: {type: "string", enum: CircleData.GROUPS},
          units: {type: "integer", minimum: 1, maximum: 20},
          area: {type: "string", maxLength: 60, description: "A district name, or leave out for the whole town."},
          neededBy: {type: "string", maxLength: 30, description: "ISO date or date-time."},
          urgency: {type: "string", enum: Object.keys(CircleData.URGENCY)},
          ref: {type: "string", minLength: 10, maxLength: 10, description: "REF-XXXXXX: REF- and 6 capitals or digits."},
        },
      },
    };
  }

  /**
   * The bridge's request: re-check the caller with the registry, then post it.
   *
   * :param store: The bridge's store.
   * :param args: The validated request.
   * :param context: The bridge's context, with callerOrigin.
   * :return: A promise of the receipt, or {ok: false, reason}.
   */
  static async post(store, args, context) {
    const caller = context && context.callerOrigin;
    const refusal = await PartnerGate.refuseCaller(caller, MeshActions.POST_CALLERS);
    if (refusal) {
      return {ok: false, reason: refusal.reason.replace("Nothing was held.", "Nothing was posted.")};
    }
    if (!/^REF-[A-Z0-9]{6}$/.test(String(args.ref))) {
      return {ok: false, reason: "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", field: "ref"};
    }
    const request = {from: MeshActions.POST_SENDERS[caller], group: args.group, units: args.units, neededBy: args.neededBy, urgency: args.urgency, ref: args.ref};
    if (args.area) {
      request.area = args.area;
    }
    return store.postRequest(request);
  }
}
