import { LabRules } from "./lab-rules.js";
import { LabV2 } from "./lab-v2.js";

/**
 * The lab's public data without its server: the catalogue and every slot, with no
 * bookings counted. It is the fallback when the lab's own server (server/) cannot be
 * reached, and the store the Node tests use. LiveLabStore below asks the server instead,
 * through the same async methods.
 *
 * The page never holds patients' orders or results. The staff view needs the server.
 */
export class LabStore {
  /**
   * Make the store the page uses: the server when this page can reach one, else demo data.
   *
   * :return: The store.
   */
  static forPage() {
    return LiveLabStore.canUse() ? new LiveLabStore(LiveLabStore.API, new LabStore()) : new LabStore();
  }

  /**
   * Make the store the action bridge uses. The bridge frame has no page, but it is on
   * this site's origin, so it can reach the server the same way.
   *
   * :return: The store.
   */
  static forBridge() {
    return LabStore.forPage();
  }

  /**
   * Where the slots come from, for the agents and the page.
   *
   * :return: A short description.
   */
  /**
   * Agent mesh: a verified partner holds a free slot for 30 minutes. Needs the live
   * server, so the demo data holds nothing.
   *
   * :return: A promise of a refusal.
   */
  async holdSlot() {
    return {ok: false, reason: "Holding a slot needs the lab's live server, which is not reachable now. Nothing was held."};
  }

  get dataSource() {
    return "demo data in this browser: every slot shown as free";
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
   * Say whether the staff view can work: only with the lab's server.
   *
   * :return: False here.
   */
  get live() {
    return false;
  }

  /**
   * Settle which data source the store uses. Nothing to settle here.
   */
  async probe() {}

  /**
   * Find free slots with the lab's rules.
   *
   * :param args: testCode, date, place and optionally siteId or areaId.
   * :return: A promise of the answer from LabRules.findSlots, with dataSource.
   */
  async findSlots(args) {
    const answer = LabRules.findSlots({}, args);
    return answer.ok ? {...answer, dataSource: this.dataSource} : answer;
  }

  /**
   * Call a staff endpoint. Without the server there is no staff data.
   *
   * :return: A promise of a refusal.
   */
  async staff() {
    return {ok: false, reason: "The staff view needs the lab's server, which cannot be reached now."};
  }

  /**
   * v2 visit slots at Clearpath Central without the server: every generated slot that is
   * not taken in the demo pattern and starts after now.
   *
   * :param kind: tests, earliest, day or check.
   * :param args: {q} | {tests?, count?} | {date, tests?} | {date, time, tests?}.
   * :return: A promise of the answer (LabV2), or a refusal.
   */
  async visits(kind, args) {
    return LabStore.visitsFrom(LabV2.generate(LabRules.today()), kind, args, this.dataSource);
  }

  static visitsFrom(slots, kind, args, dataSource) {
    if (kind === "tests") {
      return LabV2.findTests(args.q, dataSource);
    }
    const nowKey = LabV2.nowKey();
    const open = slots.filter((slot) => slot.status === "open" && slot.startsAt > nowKey);
    if (kind === "earliest") {
      return LabV2.earliest(open, args, dataSource);
    }
    const bad = LabV2.checkDate(args.date, LabRules.today());
    if (bad) {
      return bad;
    }
    return kind === "day" ? LabV2.onDate(open, args, dataSource) : LabV2.checkTime(open, args, dataSource);
  }
}

/**
 * The lab's own server, reached at the same-origin path /lab/api/ (Vercel forwards it to
 * the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, slot searches go to it, so
 * places already booked are left out ("live"). When it cannot be reached, the store uses
 * the in-browser fallback for the rest of the visit ("demo") and the page says so.
 */
export class LiveLabStore {
  /** The server's path, on this site's own origin. */
  static API = "/lab/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data: every slot is shown as free, and the staff view is off.";

  /**
   * :param api: The server's base path or URL.
   * :param fallback: The in-browser store for when the server cannot be reached.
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


  /**
   * Agent mesh: hold a free slot for 30 minutes for a verified partner (REF code only).
   * A hold sent without an answer throws: it may have happened.
   *
   * :param args: {slotId, date, ref}.
   * :return: A promise of {ok, hold} or {ok: false, reason}.
   */
  async holdSlot(args) {
    if (this.mode === "pending") {
      await this.probe();
    }
    if (this.mode === "demo") {
      return this.fallback.holdSlot(args);
    }
    return this.request("POST", "holds", {slotId: args.slotId, date: args.date, ref: args.ref}, null, true);
  }
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (the lab's server could not be reached): every slot shown as free"
      : "live slots from the lab's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveLabStore.DEMO_NOTICE : "";
  }

  get live() {
    return this.mode === "live";
  }

  /**
   * Ask the server for its public state once, to decide the mode.
   */
  async probe() {
    if (this.mode !== "pending") {
      return;
    }
    try {
      const state = await this.request("GET", "state");
      if (!state || !state.ok || typeof state.tests !== "object") {
        throw new Error("The server's answer has no catalogue.");
      }
      this.mode = "live";
    } catch (error) {
      console.warn("Lab server unavailable; using demo data.", error);
      this.mode = "demo";
    }
  }

  /**
   * Find free slots on the server, which leaves out places already booked.
   *
   * :param args: testCode, date, place and optionally siteId or areaId.
   * :return: A promise of the answer, or of the server's refusal.
   */
  async findSlots(args) {
    await this.probe();
    if (this.mode === "live") {
      const query = new URLSearchParams({test: args.testCode, date: args.date, home: args.place === "home" ? "1" : "0"});
      if (args.siteId) {
        query.set("site", args.siteId);
      }
      if (args.areaId) {
        query.set("area", args.areaId);
      }
      try {
        return await this.request("GET", `slots?${query}`, undefined, null, true);
      } catch (error) {
        console.warn("Lab server stopped answering; using demo data.", error);
        this.mode = "demo";
      }
    }
    const answer = LabRules.findSlots({}, args);
    return answer.ok ? {...answer, dataSource: this.dataSource} : answer;
  }

  /**
   * v2 visit slots and tests from the server (bookings already left out), else the demo.
   *
   * :param kind: tests, earliest, day or check.
   * :param args: {q} | {tests?, count?} | {date, tests?} | {date, time, tests?}.
   * :return: A promise of the answer, or of the server's refusal.
   */
  async visits(kind, args) {
    await this.probe();
    if (this.mode === "live") {
      const query = new URLSearchParams();
      for (const [key, name] of [["q", "q"], ["date", "date"], ["time", "time"], ["count", "count"]]) {
        if (args[key] !== undefined) {
          query.set(name, String(args[key]));
        }
      }
      if (args.tests && args.tests.length) {
        query.set("test", args.tests.join(","));
      }
      const path = {tests: "tests", earliest: "slots/earliest", day: "slots/day", check: "slots/check"}[kind];
      try {
        return await this.request("GET", `${path}?${query}`, undefined, null, true);
      } catch (error) {
        console.warn("Lab server stopped answering; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.visits(kind, args).then((answer) => (answer.ok ? {...answer, dataSource: this.dataSource} : answer));
  }

  /**
   * Call a staff endpoint with the staff code.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param code: The staff code the visitor typed.
   * (v2 desk: staff/desk, staff/bookings/:code, staff/bookings/:code/report go through here too.)
   * :return: A promise of the answer, or of {ok: false, reason}.
   */
  async staff(method, path, body, code) {
    await this.probe();
    if (this.mode !== "live") {
      return this.fallback.staff();
    }
    try {
      return await this.request(method, path, body, code, true);
    } catch (error) {
      return {ok: false, reason: "The lab's server did not answer. The change may or may not have been made: reload the staff view to check."};
    }
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param staffCode: The staff code, or null.
   * :param refusals: When true, a 4xx answer with {ok: false} is returned, not thrown.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, staffCode = null, refusals = false) {
    const fetchFn = this.fetchFn || fetch;
    const headers = {accept: "application/json"};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (staffCode) {
      headers["x-staff-code"] = staffCode;
    }
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(body && JSON.stringify(body).length > 100000 ? 30000 : LiveLabStore.TIMEOUT_MS) : undefined,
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
