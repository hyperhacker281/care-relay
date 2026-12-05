import { ClinicPage } from "./clinic-page.js";
import { ClinicStore } from "./clinic-store.js";

/**
 * Starts the clinic page. index.html loads this module.
 *
 * It keeps the one running page in App.page. The assistant's actions (site-actions.js)
 * and site.js import this module by the same URL, so they share its state.
 */
export class App {
  /** The running page, or null before the module has started it. */
  static page = null;

  /**
   * Create the store and connect it to the page.
   *
   * :param doc: The page's document.
   * :return: The running page; page.ready settles once the store has answered.
   */
  static start(doc) {
    const page = new ClinicPage(doc, ClinicStore.forPage());
    page.ready = page.start();
    return page;
  }
}

App.page = App.start(document);
