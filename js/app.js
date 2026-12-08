import { HospitalPage } from "./hospital-page.js";
import { HospitalStore } from "./hospital-store.js";

/**
 * Starts the hospital page. index.html loads this module.
 *
 * It keeps the one running page in App.page for browser checks. The store is entirely
 * local and synthetic; there is no agent runtime or network client in this demo.
 */
export class App {
  /** The running page, or null before the module has started it. */
  static page = null;

  /**
   * Create the store and connect it to the page.
   *
   * :param doc: The page's document.
   * :return: The running page. Its boards fill in once the store answers.
   */
  static start(doc) {
    const page = new HospitalPage(doc, HospitalStore.create());
    page.ready = page.start();
    return page;
  }
}

App.page = App.start(document);
