/**
 * The live tools the public page no longer shows (the eligibility quiz and the sign-up form).
 * The page script still supports them, so the tests that exercise them add these ids to the
 * page's markup: the stand-in document only knows the ids it is given.
 */
export class LiveTools {
  /** The ids of the removed tools' elements. */
  static IDS = ["check-age", "check-form", "check-last", "check-result", "check-weight", "join-area", "join-availability", "join-birth-year", "join-consent", "join-contact", "join-error", "join-form", "join-group", "join-last", "join-method", "join-result", "quiz-back-2", "quiz-back-3", "quiz-dot-1", "quiz-dot-2", "quiz-dot-3", "quiz-next-1", "quiz-next-2", "quiz-restart", "quiz-step-1", "quiz-step-2", "quiz-step-3"];

  /** The ids that started hidden in the old markup. */
  static HIDDEN = new Set(["join-result", "quiz-restart"]);

  /**
   * :param html: The text of index.html.
   * :return: The same markup with an empty element for each removed tool id.
   */
  static addTo(html) {
    return html + LiveTools.IDS.map((id) => `<i id="${id}"${LiveTools.HIDDEN.has(id) ? " hidden" : ""}></i>`).join("");
  }
}
