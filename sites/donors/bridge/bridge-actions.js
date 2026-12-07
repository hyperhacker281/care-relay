// The actions this site shares with other agent sites, through its action bridge.
// The build names this file in bridge/agent-manifest.json. When another site's assistant
// calls this site, the bridge loads it in a hidden frame on this site's origin, which has
// no page. Only the names in the manifest's "actions.agentTools" reach a partner's agents.
import { ActionSchemas } from "../js/action-schemas.js";
import { CirclePage } from "../js/circle-page.js";
import { LiveCircleStore } from "../js/circle-store.js";
import { EligibilityRules } from "../js/eligibility-rules.js";
import { MeshActions } from "../js/mesh-actions.js";

/**
 * Shares the circle's three reads with every site that calls its network: the board of
 * counts and the circle's facts, the eligibility check, and the sessions. All are public
 * facts the page itself shows, and none names a volunteer.
 *
 * Each read runs here, in a hidden frame on this site's origin, with this site's own
 * code. The store reads the circle's own server, so partners see the live counts; when the
 * server cannot be reached, they get the demo board, labelled.
 */
class BridgeActions {
  /** The sites allowed to call these reads: every site, since the board is public. */
  static CALLERS = ["*"];

  /**
   * Register the shared reads.
   *
   * :param actions: The runtime registry facade with a register(definition) method.
   */
  static registerActions(actions) {
    const shared = {availability: "bridge", callerOrigins: BridgeActions.CALLERS};
    actions.register({...ActionSchemas.circleState(), ...shared, execute: BridgeActions.readState});
    actions.register({...ActionSchemas.checkEligibility(), ...shared, execute: BridgeActions.checkEligibility});
    actions.register({...ActionSchemas.findSessions(), ...shared, execute: BridgeActions.findSessions});
    // Agent mesh: a request invites volunteers, so only the verified hospital and clinic get
    // it, and MeshActions.post re-checks the caller with the registry before it acts.
    actions.register({...MeshActions.postSchema(), availability: "bridge", callerOrigins: MeshActions.POST_CALLERS,
      execute: (args, context) => MeshActions.post(LiveCircleStore.create(), args || {}, context)});
  }

  /**
   * Read the circle's facts and board, as the page's read gives them, without the page's
   * own latest sign-up.
   *
   * :return: A promise of the state.
   */
  static async readState() {
    const store = LiveCircleStore.create();
    return CirclePage.stateOf(await store.state(), store.dataSource);
  }

  /**
   * Check eligibility with the circle's own rules. Stores nothing.
   *
   * :param args: The validated answers.
   * :return: A promise of the answer.
   */
  static async checkEligibility(args) {
    return EligibilityRules.check(args, EligibilityRules.today());
  }

  /**
   * List the upcoming sessions from the circle's server, else the session pattern.
   *
   * :param args: The validated filters.
   * :return: A promise of the answer.
   */
  static async findSessions(args) {
    const store = LiveCircleStore.create();
    return CirclePage.pickSessions(await store.sessions(), args, EligibilityRules.today(), store.dataSource);
  }
}

export const registerActions = BridgeActions.registerActions;
