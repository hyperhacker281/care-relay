/**
 * The live tools the public page no longer shows (the delivery window picker with its places
 * left). The page script still supports them, so the tests that exercise them add these ids to
 * the page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["window-note", "windows-list"];

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"></i>`).join("");
  }
}
