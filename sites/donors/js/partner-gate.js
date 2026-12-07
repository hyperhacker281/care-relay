// The verification gate (agent mesh). This site's own copy: no site imports another's.
// Before any partner call the page asks the Alderbrook Care Registry whether the partner's
// origin is a verified provider, and a bridge write re-checks its caller the same way.
// Answers are cached for 10 minutes; a failed lookup is never cached.

/**
 * Looks organisations up in the registry: GET /registry/api/providers/verify?origin=...
 */
export class PartnerGate {
  static VERIFY_URL = "https://carerelay-api.ritechy.com/registry/api/providers/verify";

  static TTL_MS = 10 * 60 * 1000;

  /** fetch and the clock, replaceable in tests. */
  static fetchFn = null;

  static now = () => Date.now();

  /** origin -> {at, answer}. */
  static cache = new Map();

  /**
   * :param value: An origin ("https://host") or a host, as the consent card gives it.
   * :return: The origin, or null.
   */
  static originOf(value) {
    try {
      return new URL(/^https?:\/\//.test(String(value)) ? String(value) : `https://${value}`).origin;
    } catch (error) {
      return null;
    }
  }

  /**
   * :param value: The partner's origin or host.
   * :return: A promise of {verified: true, provider} or {verified: false, reason}.
   */
  static async check(value) {
    const origin = PartnerGate.originOf(value);
    if (!origin) {
      return {verified: false, reason: "Blocked: not verified by Alderbrook Care Registry."};
    }
    const cached = PartnerGate.cache.get(origin);
    if (cached && PartnerGate.now() - cached.at < PartnerGate.TTL_MS) {
      return cached.answer;
    }
    let body;
    try {
      const response = await (PartnerGate.fetchFn || fetch)(`${PartnerGate.VERIFY_URL}?origin=${encodeURIComponent(origin)}`, {headers: {accept: "application/json"}, credentials: "omit"});
      body = await response.json();
      if (!response.ok && response.status !== 422) {
        throw new Error(`The registry answered ${response.status}.`);
      }
    } catch (error) {
      return {verified: false, reason: "Blocked: the Alderbrook Care Registry could not be reached to check this organisation."};
    }
    const provider = body && body.provider;
    const answer = body && body.verified === true && provider && provider.status === "verified"
      ? {verified: true, provider: provider}
      : {verified: false, reason: provider && provider.status === "suspended" ? "Blocked: suspended by Alderbrook Care Registry." : "Blocked: not verified by Alderbrook Care Registry."};
    PartnerGate.cache.set(origin, {at: PartnerGate.now(), answer: answer});
    return answer;
  }

  /**
   * Re-check a bridge caller before a shared write acts.
   *
   * :param callerOrigin: The origin the bridge reports.
   * :param allowed: The write's static callerOrigins.
   * :return: A promise of null when it may act, or {ok: false, reason}.
   */
  static async refuseCaller(callerOrigin, allowed) {
    if (!allowed.includes(callerOrigin)) {
      return {ok: false, reason: "Only the verified partner organisations listed for this action may ask for it."};
    }
    const check = await PartnerGate.check(callerOrigin);
    return check.verified ? null : {ok: false, reason: `${check.reason} Nothing was held.`};
  }
}
