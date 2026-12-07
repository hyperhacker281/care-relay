/**
 * The live tools the public page no longer shows (slot finder, emergency wait, beds board).
 * The page script still supports them, so the tests that exercise them add these ids to the
 * page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["bed-board", "beds-free-note", "beds-free-total", "beds-summary", "booking-note", "building", "er-arc", "er-card", "er-patients", "er-updated", "er-wait", "slot-date", "slot-department", "slot-form", "slot-language", "slot-result", "ward-rows"];

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"></i>`).join("");
  }
}
