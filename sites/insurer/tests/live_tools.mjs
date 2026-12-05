/**
 * The live tools the public page no longer shows (cost calculator, journey replay, hero
 * counters). The page script still supports them, so the tests that exercise them add these ids
 * to the page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["est-add-line", "est-amount", "est-deductible-met", "est-emergency", "est-extra-lines", "est-in-network", "est-plan", "est-quantity", "est-service", "estimate", "estimate-empty", "estimate-error", "estimate-form", "estimate-result", "fact-year", "intro-network", "journey", "journey-play", "stat-network"];

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"></i>`).join("");
  }
}
