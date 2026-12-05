import { CircleBoard } from "./circle-board.js";
import { EligibilityRules } from "./eligibility-rules.js";

/**
 * The fallback when the circle's own server cannot be reached, and the store the Node
 * tests use: a fixed demo board (counts only), the session pattern, and no volunteers.
 *
 * It cannot sign anyone up or show invitations, because volunteers live only in the
 * circle's database. Those operations refuse with a reason and save nothing.
 */
export class DemoCircleStore {
  /** The demo board: the counts the server's seed gives on its first day. */
  static DEMO_COUNTS = {
    "old-town": {"O-": 1, "O+": 1, "A+": 1, "B-": 1},
    "riverside": {"O-": 1, "O+": 1, "A+": 1, "B+": 1},
    "northgate": {"O+": 1, "A+": 1, "B+": 1, "AB-": 1, "AB+": 1},
    "millbrook": {"O+": 1, "A+": 1, "B-": 1, "AB-": 1},
    "eastfield": {"O+": 1, "A-": 1},
    "harbour": {"O-": 1, "O+": 1, "A-": 1, "A+": 1, "B+": 1},
  };

  /** Why the offline store refuses operations that need the circle's database. */
  static OFFLINE = "The circle's server cannot be reached right now, so this cannot be done. Nothing was saved. Please try again later.";

  /**
   * Where this store's data comes from.
   *
   * :return: A short description.
   */
  get dataSource() {
    return "demo data in this browser";
  }

  /**
   * The note the page shows about the data, or "" for none.
   *
   * :return: The note.
   */
  get notice() {
    return "";
  }

  /**
   * Read the public board.
   *
   * :return: A promise of {today, board, openCalls, volunteersRegistered}.
   */
  async state() {
    const board = CircleBoard.empty();
    for (const [area, counts] of Object.entries(DemoCircleStore.DEMO_COUNTS)) {
      for (const [group, count] of Object.entries(counts)) {
        board.byArea[area][group] += count;
        board.byGroup[group] += count;
        board.total += count;
      }
    }
    return {today: EligibilityRules.today(), board: board, openCalls: [], volunteersRegistered: 40};
  }

  /**
   * Read the upcoming sessions, from the weekly pattern.
   *
   * :return: A promise of the sessions, each with slotsLeft.
   */
  async sessions() {
    return CircleBoard.plannedSessions(EligibilityRules.today()).map((session) => ({...session, slotsLeft: session.slots}));
  }

  /**
   * Sign-up needs the database.
   *
   * :return: A promise of the refusal.
   */
  async signUp() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** :return: A promise of the refusal. */
  async invitations() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** :return: A promise of the refusal. */
  async respond() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** :return: A promise of the refusal. */
  async staffRequests() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** :return: A promise of the refusal. */
  async simulateReplies() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** :return: A promise of the refusal: the demo board is fixed and keeps nothing. */
  async resetDemo() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }

  /** Agent mesh: a partner's request needs the database. :return: A promise of the refusal. */
  async postRequest() {
    return {ok: false, reason: DemoCircleStore.OFFLINE};
  }
}

/**
 * The circle's own server, reached at the same-origin path /donors/api/ (Vercel forwards
 * it to the server, which has its own database).
 *
 * The first public read decides the mode. When the server answers, everything goes to it
 * ("live"). When it cannot be reached, the public reads switch to the demo fallback for
 * the rest of the visit ("demo") and the page says so. A sign-up or an answer sent to the
 * server that gets no answer throws: it may have happened, so nobody retries it.
 */
export class LiveCircleStore {
  /** The server's path, on this site's own origin. */
  static API = "/donors/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Sign-ups and invitations need the live server.";

  /**
   * :param api: The server's base path or URL.
   * :param fallback: The store to use when the server cannot be reached.
   * :param fetchFn: The fetch function, for tests.
   */
  constructor(api, fallback, fetchFn = null) {
    this.api = api.replace(/\/$/, "");
    this.fallback = fallback;
    this.fetchFn = fetchFn;
    // "pending" until the first read, then "live" or "demo".
    this.mode = "pending";
  }

  /**
   * Make the store a page or the bridge uses: the server when this is a web page, else
   * the demo store.
   *
   * :return: The store.
   */
  static create() {
    const fallback = new DemoCircleStore();
    return LiveCircleStore.canUse() ? new LiveCircleStore(LiveCircleStore.API, fallback) : fallback;
  }

  /**
   * Say whether this browser page can reach a same-origin server at all.
   *
   * :return: True on an http or https page with fetch.
   */
  static canUse() {
    return typeof window !== "undefined"
      && typeof fetch === "function"
      && typeof location !== "undefined"
      && /^https?:$/.test(location.protocol);
  }

  /** :return: Where the data comes from. */
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (the circle's server could not be reached)"
      : "live counts from the circle's server";
  }

  /** :return: The note the page shows, or "". */
  get notice() {
    return this.mode === "demo" ? LiveCircleStore.DEMO_NOTICE : "";
  }

  /**
   * Run a public read on the server, or on the fallback once the server failed.
   *
   * :param read: Called with no argument; reads the server and checks the answer.
   * :param fallback: Called when the server cannot be used.
   * :return: A promise of the answer.
   */
  async publicRead(read, fallback) {
    if (this.mode !== "demo") {
      try {
        const answer = await read();
        this.mode = "live";
        return answer;
      } catch (error) {
        console.warn("Donor circle server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return fallback();
  }

  /** :return: A promise of the public board. */
  state() {
    return this.publicRead(async () => {
      const state = await this.request("GET", "state");
      if (!state || !state.board || typeof state.board.byGroup !== "object" || typeof state.today !== "string") {
        throw new Error("The server's answer has no board.");
      }
      return {today: state.today, board: state.board, openCalls: state.openCalls || [], volunteersRegistered: state.volunteersRegistered};
    }, () => this.fallback.state());
  }

  /** :return: A promise of the upcoming sessions. */
  sessions() {
    return this.publicRead(async () => {
      const answer = await this.request("GET", "sessions");
      if (!answer || !Array.isArray(answer.sessions)) {
        throw new Error("The server's answer has no sessions.");
      }
      return answer.sessions;
    }, () => this.fallback.sessions());
  }

  /**
   * Run a private operation on the server. In demo mode it refuses, like the fallback.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param headers: Extra headers, such as the staff code.
   * :return: A promise of the server's answer or refusal.
   */
  async privateCall(method, path, body, headers = {}) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode === "demo") {
      return {ok: false, reason: DemoCircleStore.OFFLINE};
    }
    return this.request(method, path, body, true, headers);
  }

  /**
   * Agent mesh: post a verified hospital's or clinic's request (REF code only).
   *
   * :param request: {from, group, units, area?, neededBy, urgency, ref}.
   * :return: A promise of the receipt (counts only) or a refusal.
   */
  postRequest(request) {
    return this.privateCall("POST", "mesh/requests", request);
  }

  /**
   * Sign a volunteer up.
   *
   * :param record: The form's fields.
   * :return: A promise of {ok, volunteerId, manageCode, ...} or a refusal.
   */
  signUp(record) {
    return this.privateCall("POST", "volunteers", record);
  }

  /**
   * A volunteer's own invitations.
   *
   * :param volunteerId: The volunteer's code, such as DC-4F7.
   * :param manageCode: Their private manage code.
   * :return: A promise of the answer or a refusal.
   */
  invitations(volunteerId, manageCode) {
    return this.privateCall("POST", "volunteers/invitations", {volunteerId: volunteerId, manageCode: manageCode});
  }

  /**
   * Answer one invitation.
   *
   * :param invitationId: The invitation's id.
   * :param manageCode: The volunteer's manage code.
   * :param accept: True for yes.
   * :return: A promise of the answer or a refusal.
   */
  respond(invitationId, manageCode, accept) {
    return this.privateCall("POST", `invitations/${encodeURIComponent(invitationId)}/respond`, {manageCode: manageCode, accept: accept});
  }

  /**
   * The staff view of requests and replies.
   *
   * :param staffCode: The staff code.
   * :return: A promise of the answer or a refusal.
   */
  staffRequests(staffCode) {
    return this.privateCall("GET", "staff/requests", undefined, {"x-staff-code": staffCode});
  }

  /**
   * Demo: let random invited volunteers answer a request.
   *
   * :param ref: The request reference.
   * :param staffCode: The staff code.
   * :return: A promise of the answer or a refusal.
   */
  simulateReplies(ref, staffCode) {
    return this.privateCall("POST", `requests/${encodeURIComponent(ref)}/simulate-replies`, {}, {"x-staff-code": staffCode});
  }

  /**
   * Staff: put the demo back as it started (seed volunteers and sessions, no requests).
   *
   * :param staffCode: The staff code.
   * :return: A promise of the answer or a refusal.
   */
  resetDemo(staffCode) {
    return this.privateCall("POST", "staff/reset-demo", {}, {"x-staff-code": staffCode});
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param refusals: When true, a 4xx answer with {ok: false} is returned, not thrown.
   * :param extra: Extra headers.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, refusals = false, extra = {}) {
    const fetchFn = this.fetchFn || fetch;
    const headers = {accept: "application/json", ...extra};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveCircleStore.TIMEOUT_MS) : undefined,
    });
    const type = response.headers.get("content-type") || "";
    if (!type.includes("application/json")) {
      throw new Error(`The server answered ${response.status} without JSON.`);
    }
    const answer = await response.json();
    if (response.ok) {
      return answer;
    }
    if (refusals && response.status >= 400 && response.status < 500 && answer && answer.ok === false && typeof answer.reason === "string") {
      return answer;
    }
    throw new Error(`The server answered ${response.status}.`);
  }
}
