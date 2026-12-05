import { ClaimDesk, InsurerLedger } from "./claim-desk.js";
import { PlanData } from "./plan-data.js";

/**
 * The in-browser insurer: the reference data and the demo claims desk, kept in memory.
 *
 * It is the fallback when Meridian's own server (server/, with its own database) cannot
 * be reached, and the store the Node tests use. LiveInsurerStore below reads the server
 * instead, through the same async methods.
 */
export class InsurerStore {
  constructor() {
    this.ledger = InsurerLedger.seeded();
  }

  /**
   * Make the store the page uses.
   *
   * :return: The live store in a browser page, else the in-memory one.
   */
  static forPage() {
    const local = new InsurerStore();
    return LiveInsurerStore.canUse() ? new LiveInsurerStore(LiveInsurerStore.API, local) : local;
  }

  /**
   * Make the store the action bridge uses: the server when it can be reached, else the
   * in-memory reference data.
   *
   * :return: The store.
   */
  static forBridge() {
    return InsurerStore.forPage();
  }

  /** :return: Where this store's data comes from, for the agents and the page. */
  get dataSource() {
    return "demo data in this browser";
  }

  /** :return: The note the page shows about the data, or "" for none. */
  get notice() {
    return "";
  }

  /**
   * Read the plans, rules and network.
   *
   * :return: A promise of {plans, rules, network}, a copy.
   */
  async reference() {
    return structuredClone(this.ledger.reference);
  }

  /**
   * Read the claims desk queue.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, claims, preApprovals, inbox} or {ok: false, reason}.
   */
  async staffQueue(code) {
    if (code !== PlanData.STAFF_DEMO_CODE) {
      return {ok: false, reason: "That staff code is not right."};
    }
    return {ok: true, ...this.ledger.staffQueue()};
  }

  /**
   * Decide a pending pre-approval.
   *
   * :param code: The staff code.
   * :param id: The request ID.
   * :param decision: "approved" or "denied".
   * :param note: The staff note.
   * :return: A promise of {ok: true, preApproval, claims} or {ok: false, reason}.
   */
  async decide(code, id, decision, note) {
    if (code !== PlanData.STAFF_DEMO_CODE) {
      return {ok: false, reason: "That staff code is not right."};
    }
    const checked = ClaimDesk.checkDecision({decision: decision, note: note});
    if (!checked.ok) {
      return checked;
    }
    const result = this.ledger.decidePreApproval(id, checked.decision, checked.note, new Date().toISOString());
    return result.ok ? result : {ok: false, reason: result.reason};
  }

  /**
   * Put the demo desk back as it started: claims, pre-approvals, usage and inbox log.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, reset: true} or {ok: false, reason}.
   */
  async resetDemo(code) {
    if (code !== PlanData.STAFF_DEMO_CODE) {
      return {ok: false, reason: "That staff code is not right."};
    }
    this.ledger = InsurerLedger.seeded();
    return {ok: true, reset: true};
  }
}

/**
 * Meridian's own server, reached at the same-origin path /insurer/api/ (the hosting
 * forwards it to the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, every read goes to it
 * ("live"). When it cannot be reached, the store switches to the in-browser demo data for
 * the rest of the visit ("demo") and the page says so.
 */
export class LiveInsurerStore {
  /** The server's path, on this site's own origin. */
  static API = "/insurer/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data. The claims desk below shows demo claims kept in this browser.";

  /**
   * :param api: The server's base path or URL.
   * :param fallback: The in-browser store to use when the server cannot be reached.
   * :param fetchFn: The fetch function, for tests.
   */
  constructor(api, fallback, fetchFn = null) {
    this.api = api.replace(/\/$/, "");
    this.fallback = fallback;
    this.fetchFn = fetchFn;
    this.mode = "pending";
  }

  /**
   * Say whether this page can reach a same-origin server at all.
   *
   * :return: True on an http or https page with fetch.
   */
  static canUse() {
    return typeof window !== "undefined"
      && typeof fetch === "function"
      && typeof location !== "undefined"
      && /^https?:$/.test(location.protocol);
  }

  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (Meridian's server could not be reached)"
      : "live plans and rules from Meridian's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveInsurerStore.DEMO_NOTICE : "";
  }

  /**
   * Read the plans, rules and network from the server, else the demo data.
   *
   * :return: A promise of {plans, rules, network}.
   */
  async reference() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        const reference = state && state.reference;
        if (!reference || typeof reference.plans !== "object" || typeof reference.rules !== "object" || typeof reference.network !== "object") {
          throw new Error("The server's answer has no plans.");
        }
        this.mode = "live";
        return reference;
      } catch (error) {
        console.warn("Meridian server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.reference();
  }

  /**
   * Read the claims desk queue from the server, or the demo desk in demo mode.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, claims, preApprovals, inbox} or {ok: false, reason}.
   */
  async staffQueue(code) {
    if (this.mode === "pending") {
      await this.reference();
    }
    if (this.mode === "demo") {
      return this.fallback.staffQueue(code);
    }
    return this.request("GET", "staff/claims", undefined, true, code);
  }

  /**
   * Decide a pending pre-approval on the server, or on the demo desk in demo mode.
   *
   * :param code: The staff code.
   * :param id: The request ID.
   * :param decision: "approved" or "denied".
   * :param note: The staff note.
   * :return: A promise of {ok: true, preApproval, claims} or {ok: false, reason}.
   */
  async decide(code, id, decision, note) {
    if (this.mode === "pending") {
      await this.reference();
    }
    if (this.mode === "demo") {
      return this.fallback.decide(code, id, decision, note);
    }
    return this.request("POST", `staff/pre-approvals/${encodeURIComponent(id)}/decide`, {decision: decision, note: note}, true, code);
  }

  /**
   * Re-seed this site's demo data on the server, or the demo desk in demo mode.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, reset: true, ...counts} or {ok: false, reason}.
   */
  async resetDemo(code) {
    if (this.mode === "pending") {
      await this.reference();
    }
    if (this.mode === "demo") {
      return this.fallback.resetDemo(code);
    }
    return this.request("POST", "staff/reset-demo", {}, true, code);
  }

  /**
   * Ask the patient for a document about a claim (server only). The insurer never asks a provider:
   * the patient can ask their clinic, hospital or lab through a thread and chooses what to send.
   *
   * :param code: The staff code.
   * :param claimCode: The claim's code.
   * :param text: What is needed, 5 to 600 characters.
   * :return: A promise of {ok: true, request} or {ok: false, reason}.
   */
  async askDocument(code, claimCode, text) {
    if (this.mode === "pending") {
      await this.reference();
    }
    if (this.mode === "demo") {
      return {ok: false, reason: "Document requests need the insurer's server, which cannot be reached from here (demo data)."};
    }
    return this.request("POST", `staff/claims/${encodeURIComponent(claimCode)}/doc-requests`, {askParty: "patient", text}, true, code);
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param refusals: When true, a 4xx answer with {ok: false} is returned, not thrown.
   * :param staffCode: Sent as X-Staff-Code when given.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, refusals = false, staffCode = undefined) {
    const fetchFn = this.fetchFn || fetch;
    const headers = {accept: "application/json"};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (staffCode !== undefined) {
      headers["x-staff-code"] = staffCode;
    }
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveInsurerStore.TIMEOUT_MS) : undefined,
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
