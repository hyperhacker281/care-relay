import { LabPage } from "./lab-page.js";
import { LabStore } from "./lab-store.js";
import { LabDesk } from "./lab-desk.js";
import { StaffView } from "./staff-view.js";
import { VisitFinder } from "./visit-finder.js";

/**
 * Starts the Clearpath Diagnostics page. index.html loads this module.
 *
 * It keeps the one running page in App.page. The assistant's actions (site-actions.js)
 * and site.js import this module by the same URL, so they share its state.
 */
export class App {
  /** The running page, or null before the module has started it. */
  static page = null;

  /**
   * Create the store and connect it to the page and the staff view.
   *
   * :param doc: The page's document.
   * :return: The running page. page.ready settles once the store knows its data source.
   */
  static start(doc) {
    const store = LabStore.forPage();
    const page = new LabPage(doc, store);
    page.staff = new StaffView(page, store);
    page.staff.desk = new LabDesk(page, store, page.staff);
    page.visits = new VisitFinder(page);
    page.ready = page.start().then(() => page.visits.start());
    page.staff.start();
    page.staff.desk.start();
    return page;
  }
}

App.page = App.start(document);
