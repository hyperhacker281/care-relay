/**
 * The list stock check (`check_list`) for the page and the bridge: one call to Harbourside's
 * server, which answers per item: in stock, a qty band (none/low/ok), the price and an
 * alternative when out. The page has no offline copy of this list, so a failure says so.
 */
export class ListCheck {
  static API = "/pharmacy-harbour/api/check_list";

  /**
   * :param args: {items: [{name, strength?, qty?}]}.
   * :param fetchFn: The fetch function, for tests.
   * :return: A promise of the server's answer, or {ok: false, reason}.
   */
  static async run(args, fetchFn = typeof fetch === "function" ? fetch : null) {
    if (!fetchFn || typeof location === "undefined" || !/^https?:$/.test(location.protocol)) {
      return {ok: false, reason: "The list check needs Harbourside's live server, which this page cannot reach. Use find_medicine for one medicine."};
    }
    try {
      const response = await fetchFn(ListCheck.API, {
        method: "POST",
        headers: {accept: "application/json", "content-type": "application/json"},
        body: JSON.stringify({items: args.items}),
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined,
      });
      const answer = await response.json();
      return answer && typeof answer === "object" ? answer : {ok: false, reason: "Harbourside's server gave no answer."};
    } catch (error) {
      return {ok: false, reason: "Harbourside's server could not be reached. Try again shortly."};
    }
  }
}
