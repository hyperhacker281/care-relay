// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { RegistryPage } from "../js/registry-page.js";
import { RegistryStore } from "../js/registry-store.js";

/**
 * Shares all three registry reads with every site that calls its network: the registry
 * state, the directory search and the check of one site. The registry is public by
 * design: any site or agent may ask whether an origin is a verified provider.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the registry's server (RegistryStore.forBridge); when it cannot
 * be reached, partners get the published snapshot, labelled as such.
 */
class BridgeActions {
  /** The sites allowed to call these reads: every site, as the page is public. */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.registryState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.findProviders(), ...shared, execute: BridgeActions.findProviders});
    actions.register({...ActionSchemas.verifyOrigin(), ...shared, execute: BridgeActions.verifyOrigin});
  }

  /**
   * Read the registry: from its server, else the published snapshot.
   *
   * :return: A promise of the state, as the page's read gives it, without what the page
   *   itself shows (its filter and its latest check).
   */
  static async readState() {
    const store = RegistryStore.forBridge();
    const [listings, changelog] = await Promise.all([store.listings(), store.changelog()]);
    return RegistryPage.stateOf(listings, changelog, store.dataSource);
  }

  /**
   * Search the directory with the registry's own rules.
   *
   * :param args: The validated search.
   * :return: A promise of the answer.
   */
  static async findProviders(args) {
    const store = RegistryStore.forBridge();
    return RegistryPage.findOf(await store.listings(), args, store.dataSource);
  }

  /**
   * Check one site with the registry's own rules.
   *
   * :param args: The validated address.
   * :return: A promise of the answer.
   */
  static async verifyOrigin(args) {
    const store = RegistryStore.forBridge();
    return RegistryPage.verifyOf(await store.listings(), args, store.dataSource);
  }
}

export const registerActions = BridgeActions.registerActions;
