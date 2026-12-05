/**
 * The live tools the public page no longer shows (slot finder, week view, "who can help").
 * The page script still supports them, so the tests that exercise them add these ids to the
 * page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["care-condition", "care-form", "care-result", "slot-date", "slot-doctor", "slot-form", "slot-result", "slot-type", "week-doctor", "week-grid", "week-label", "week-next", "week-prev"];

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"></i>`).join("");
  }
}
