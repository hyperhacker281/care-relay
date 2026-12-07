// Registers this website's operations with the agent runtime.
// agent-manifest.json loads this module through "actions.module". Only the names in
// "actions.agentTools" become model tools, called website_<name>.
// Each action wraps an operation of the running page (js/lab-page.js), so the assistant
// and the page's own forms share one set of rules. All only read: free visit times come
// from the v2 slot tools, whose slotIds the hub's website_book_slot books (one booking
// path), and results never reach an agent.
import { App } from "./js/app.js";
import { ActionSchemas } from "./js/action-schemas.js";
import { MeshActions } from "./js/mesh-actions.js";
import { LabPage } from "./js/lab-page.js";

/**
 * Describes the lab's operations as actions the agents can call.
 *
 * The runtime validates arguments against inputSchema before execute runs.
 */
class SiteActions {
  /**
   * Register every site action with the runtime.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    actions.register({...ActionSchemas.labState(), execute: SiteActions.readState});
    actions.register({...ActionSchemas.testInfo(), execute: SiteActions.testInfo});
    for (const schema of ActionSchemas.v2()) {
      const method = LabPage.V2_METHODS[schema.name];
      actions.register({...schema, execute: (args) => App.page[method](args)});
    }
    // Agent mesh: the desk's case (verified patient only), for asking partner agents.
    for (const definition of MeshActions.pageSchemas()) {
      actions.register({...definition, execute: () => MeshActions.getDeskCase(App.page)});
    }
  }

  /**
   * :return: A promise of the page state as plain JSON data.
   */
  static readState() {
    return App.page.getState();
  }

  /**
   * :param args: The validated {testCode}.
   * :return: A promise of the test's details.
   */
  static testInfo(args) {
    return App.page.getTestInfo(args);
  }
}

// The runtime calls the module's registerActions export.
export const registerActions = SiteActions.registerActions;
