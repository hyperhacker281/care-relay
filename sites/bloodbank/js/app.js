import { CentrePage } from "./centre-page.js";
import { StaffDesk } from "./staff-desk.js";
import { StockStore } from "./stock-store.js";

/**
 * Starts the blood centre page. index.html loads this module.
 *
 * It keeps the one running page in App.page. The assistant's actions (site-actions.js)
 * and its confirmation dialog (site.js) import this module by the same URL, so they
 * share its state.
 */
export class App {
  /** The running page, or null before the module has started it. */
  static page = null;

  /**
   * Create the store and connect it to the page.
   *
   * :param doc: The page's document.
   * :return: The running page. Its stock board fills in once the store answers.
   */
  static start(doc) {
    const page = new CentrePage(doc, StockStore.forPage());
    page.ready = page.start();
    page.staff = new StaffDesk(page);
    page.staff.start();
    return page;
  }
}

App.page = App.start(document);
