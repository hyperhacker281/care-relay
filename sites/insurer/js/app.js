import { InsurerPage } from "./insurer-page.js";
import { InsurerStore } from "./insurer-store.js";

/**
 * Starts the Meridian Health Mutual page. index.html loads this module.
 *
 * It keeps the one running page in App.page. The assistant's actions (site-actions.js)
 * import this module by the same URL, so they share its state.
 */
export class App {
  /** The running page, or null before the module has started it. */
  static page = null;

  /**
   * :param doc: The page's document.
   * :return: The running page. Its plans and network fill in once the store answers.
   */
  static start(doc) {
    const page = new InsurerPage(doc, InsurerStore.forPage());
    page.ready = page.start();
    return page;
  }
}

App.page = App.start(document);
