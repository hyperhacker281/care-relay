// Agent mesh actions (this site's own copy): the hold Oakfield 24h Pharmacy shares only with verified
// partner organisations, through its bridge.
import { ListCheck } from "./list-check.js";
import { PartnerGate } from "./partner-gate.js";

/**
 * A verified clinic or hospital holds packs for 2 hours while a prescription is written or
 * sent. The request carries only a non-personal REF code, never a name, patient ID or
 * prescription code.
 */
export class MeshActions {
  /** The verified relations that may hold packs. */
  static HOLD_CALLERS = ["https://carerelay-clinic.vercel.app", "https://carerelay-hospital.vercel.app"];

  static API = ListCheck.API.replace(/check_list$/, "holds");

  /** :return: The bridge's hold definition (without execute). */
  static holdSchema() {
    return {
      name: "hold_items",
      effect: "write",
      description: "Verified clinic and hospital only: hold the listed medicines for 2 hours for collection, when every item is in stock (check_list first). Give the items as for check_list and the caller's REF- code; never a name, patient ID or prescription code.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["items", "ref"],
        properties: {
          items: {type: "array", minItems: 1, maxItems: 12, items: {type: "object", additionalProperties: false, required: ["name"], properties: {
            name: {type: "string", minLength: 2, maxLength: 80}, strength: {type: "string", maxLength: 40}, qty: {type: "integer", minimum: 1, maximum: 1000}}}},
          ref: {type: "string", minLength: 10, maxLength: 10, description: "REF-XXXXXX: REF- and 6 capitals or digits."},
        },
      },
    };
  }

  /**
   * The bridge's hold: re-check the caller with the registry, then ask the server.
   *
   * :param args: {items, ref}.
   * :param context: The bridge's context, with callerOrigin.
   * :param fetchFn: fetch, replaceable in tests.
   * :return: A promise of the hold, or {ok: false, reason}.
   */
  static async hold(args, context, fetchFn = typeof fetch === "function" ? fetch : null) {
    const refusal = await PartnerGate.refuseCaller(context && context.callerOrigin, MeshActions.HOLD_CALLERS);
    if (refusal) {
      return refusal;
    }
    if (!fetchFn || typeof location === "undefined" || !/^https?:$/.test(location.protocol)) {
      return {ok: false, reason: "Holding medicines needs Oakfield 24h Pharmacy's live server, which is not reachable now. Nothing was held."};
    }
    try {
      const response = await fetchFn(MeshActions.API, {
        method: "POST",
        headers: {accept: "application/json", "content-type": "application/json"},
        body: JSON.stringify({items: args.items, ref: args.ref}),
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
      });
      const answer = await response.json();
      return answer && typeof answer === "object" ? answer : {ok: false, reason: "Oakfield 24h Pharmacy's server gave no answer. Check before asking again."};
    } catch (error) {
      return {ok: false, reason: "Oakfield 24h Pharmacy's server did not answer, so the hold may or may not have been made. Check with check_list before asking again."};
    }
  }
}
