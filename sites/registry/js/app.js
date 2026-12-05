import { RegistryPage } from "./registry-page.js";
import { RegistryStore } from "./registry-store.js";

/**
 * Starts the registry's directory page. index.html loads this module.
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
   * :return: The running page. Its directory fills in once the store answers.
   */
  static start(doc) {
    const page = new RegistryPage(doc, RegistryStore.forPage());
    page.ready = page.start();
    return page;
  }
}

App.page = App.start(document);
