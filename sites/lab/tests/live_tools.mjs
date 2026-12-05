/**
 * The live tools the public page no longer shows (preparation guide, slot finder, visit finder).
 * The page script still supports them, so the tests that exercise them add these ids to the
 * page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["info-form", "info-result", "info-test", "insurer-link", "place-home", "place-site", "slot-area", "slot-area-field", "slot-date", "slot-error", "slot-form", "slot-place", "slot-result", "slot-site", "slot-site-field", "slot-test", "slot-window", "visit-caption", "visit-chips", "visit-date", "visit-error", "visit-form", "visit-pick", "visit-test"];

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"></i>`).join("");
  }
}
