/**
 * The live tools the public page no longer shows (the counselling booking and the compounding
 * request). The page script still supports them, so the tests that exercise them add these ids
 * to the page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["book-confirmation", "book-error", "book-form", "book-service", "book-slot", "book-topic", "compound-confirmation", "compound-error", "compound-form", "compound-formula", "compound-needed", "compound-quantity", "compound-rx", "slot-grid", "week-label", "week-next", "week-prev"];

  /** The ids that started hidden in the old markup. */
  static HIDDEN = new Set(["book-confirmation", "compound-confirmation"]);

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"${LiveTools.HIDDEN.has(id) ? " hidden" : ""}></i>`).join("");
  }
}
