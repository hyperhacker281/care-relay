import { CirclePage } from "./circle-page.js";
import { LiveCircleStore } from "./circle-store.js";
import { StaffDesk } from "./staff-page.js";

/**
 * Starts the donor circle's page. index.html loads this module.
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
   * :return: The running page. Its board fills in once the store answers.
   */
  static start(doc) {
    const store = LiveCircleStore.create();
    const page = new CirclePage(doc, store);
    page.ready = page.start();
    page.staff = new StaffDesk(doc, store).start();
    return page;
  }
}

App.page = App.start(document);
