import { StaffDesk } from "./staff-desk.js";
import { ShopStore } from "./shop-store.js";
import { HarbourPage } from "./harbour-page.js";

/**
 * Starts the Harbourside Chemist page. index.html loads this module.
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
   * :return: The running page. Its aisles fill in once the store answers.
   */
  static start(doc) {
    const page = new HarbourPage(doc, ShopStore.forPage());
    page.ready = page.start();
    page.staff = new StaffDesk(page, page.store).start();
    return page;
  }
}

App.page = App.start(document);
