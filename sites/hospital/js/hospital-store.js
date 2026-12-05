import { HospitalData } from "./hospital-data.js";
import { HospitalRules } from "./hospital-rules.js";
import { HospitalV2 } from "./hospital-v2.js";

/**
 * The hospital's public data in the browser, from the seed: departments, beds, the
 * emergency wait, amenities and every clinic slot, none booked.
 *
 * It is the fallback when the hospital's own server (server/, with its own database)
 * cannot be reached, and the store the Node tests use. LiveHospitalStore below reads the
 * server instead, through the same async methods.
 */
export class HospitalStore {
  /**
   * :param now: The clock, for tests.
   */
  constructor(now = () => new Date()) {
    this.now = now;
    this.snapshot = HospitalRules.seedSnapshot();
  }

  /**
   * Make the store the page and the bridge use: the server when the page can reach one,
   * else the seed.
   *
   * :return: The store.
   */
  static create() {
    const local = new HospitalStore();
    return LiveHospitalStore.canUse() ? new LiveHospitalStore(LiveHospitalStore.API, local) : local;
  }

  /** Where this store's data comes from, for the agents and the page. */
  /**
   * Agent mesh: a verified partner holds a free slot for 30 minutes. Needs the live
   * server, so the demo data holds nothing.
   *
   * :return: A promise of a refusal.
   */
  async holdSlot() {
    return {ok: false, reason: "Holding a slot needs the hospital's live server, which is not reachable now. Nothing was held."};
  }


  get dataSource() {
    return "demo data in this browser";
  }

  /** The note the page shows about the data, or "" for none. */
  get notice() {
    return "";
  }

  /** True when the hospital's server answers, so the staff view can work. */
  get live() {
    return false;
  }

  /**
   * :return: A promise of the public state, as the server's GET state gives it.
   */
  async state() {
    return HospitalRules.publicState(this.snapshot, this.now());
  }

  /**
   * Find free clinic slots. Nothing is booked in the seed.
   *
   * :param args: department, and optional date and language.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findSlots(args) {
    const now = this.now();
    const today = HospitalRules.today(now).date;
    const rows = HospitalRules.slotRows(today, HospitalRules.addDays(today, HospitalData.BOOKING_DAYS - 1), this.snapshot.specialists);
    return HospitalRules.findSlots(rows, this.snapshot.specialists, args, now);
  }

  /**
   * The v2 public reads (who treats what, slots in the clinic's shape, wards), worked out
   * here from the demo data.
   *
   * :param kind: "find", "slots" or "wards".
   * :param args: {condition} | {speciality?, doctorId?, date?, time?} | {}.
   */
  async v2(kind, args) {
    if (kind === "find") {
      return HospitalV2.findCare(args.condition, this.dataSource);
    }
    if (kind === "wards") {
      return HospitalV2.wards(this.snapshot.wards, [], this.dataSource);
    }
    const now = HospitalRules.today(this.now());
    const open = HospitalRules.slotRows(now.date, HospitalRules.addDays(now.date, HospitalV2.WINDOW_DAYS - 1), this.snapshot.specialists)
      .filter((row) => row.date > now.date || row.time > now.time);
    if (!args.date) {
      return HospitalV2.earliest(open, args, this.dataSource);
    }
    const bad = HospitalV2.checkDate(args.date, this.now());
    return bad || (args.time ? HospitalV2.checkTime(open, args, this.dataSource) : HospitalV2.onDate(open, args, this.dataSource));
  }

  /**
   * The staff view needs the server.
   *
   * :return: A promise of a refusal.
   */
  async staff() {
    return {ok: false, reason: "The staff view needs the hospital's server, which cannot be reached now."};
  }
}

/**
 * The hospital's data on its own server, reached at the same-origin path /hospital/api/
 * (the hosting forwards it to the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, every read goes to it
 * ("live"). When it cannot be reached, the store uses the seed for the rest of the visit
 * ("demo") and the page says so. Staff requests go only to the server.
 */
export class LiveHospitalStore {
  /** The server's path, on this site's own origin. */
  static API = "/hospital/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Beds, waits and slots below are the demo's starting values.";

  /**
   * :param api: The server's base path or URL.
   * :param fallback: The seed store to use when the server cannot be reached.
   * :param fetchFn: The fetch function, for tests.
   */
  constructor(api, fallback, fetchFn = null) {
    this.api = api.replace(/\/$/, "");
    this.fallback = fallback;
    this.fetchFn = fetchFn;
    this.mode = "pending";
  }

  /**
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
      await this.state();
    }
    if (this.mode === "demo") {
      return this.fallback.holdSlot(args);
    }
    return this.request("POST", "holds", {slotId: args.slotId, date: args.date, ref: args.ref}, {refusals: true});
  }
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (the hospital's server could not be reached)"
      : "live data from the hospital's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveHospitalStore.DEMO_NOTICE : "";
  }

  get live() {
    return this.mode === "live";
  }

  /**
   * :return: A promise of the public state, from the server or the seed.
   */
  async state() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        if (!state || !Array.isArray(state.beds) || !state.er || !Array.isArray(state.departments)) {
          throw new Error("The server's answer has no beds.");
        }
        this.mode = "live";
        return state;
      } catch (error) {
        console.warn("Hospital server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.state();
  }

  /**
   * :param args: department, and optional date and language.
   * :return: A promise of the free slots, from the server or the seed.
   */
  async findSlots(args) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode === "live") {
      const query = new URLSearchParams({department: String(args.department ?? "")});
      if (args.date) {
        query.set("date", args.date);
      }
      if (args.language) {
        query.set("language", args.language);
      }
      try {
        return await this.request("GET", `slots?${query}`, undefined, {refusals: true});
      } catch (error) {
        console.warn("Hospital server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.findSlots(args);
  }

  async v2(kind, args) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode === "live") {
      const query = new URLSearchParams();
      for (const [key, name] of [["condition", "condition"], ["speciality", "speciality"], ["doctorId", "doctor"], ["date", "date"], ["time", "time"]]) {
        if (args[key]) {
          query.set(name, args[key]);
        }
      }
      const path = kind === "find" ? "find" : kind === "wards" ? "wards" : args.time ? "slots/check" : args.date ? "slots/day" : "slots/earliest";
      try {
        return await this.request("GET", `${path}?${query}`, undefined, {refusals: true});
      } catch (error) {
        console.warn("Hospital server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.v2(kind, args);
  }

  /**
   * A doctors' portal call (X-Doctor-Id and X-Doctor-Pin). Only the server can answer.
   */
  async doctor(doctor, method, path, body = undefined) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode !== "live") {
      return {ok: false, reason: "The doctors' portal needs the hospital's server, which cannot be reached now."};
    }
    try {
      return await this.request(method, `doctor/${path}`, body, {refusals: true, headers: {"x-doctor-id": doctor.id, "x-doctor-pin": doctor.pin}});
    } catch (error) {
      return {ok: false, reason: "The hospital's server did not answer. Try again shortly."};
    }
  }

  /**
   * Call a staff endpoint with the staff code. Only the server can answer.
   *
   * :param code: The staff code the visitor typed. Sent only to this site's server.
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :return: A promise of the answer, or of {ok: false, reason}.
   */
  async staff(code, method, path, body = undefined) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode !== "live") {
      return this.fallback.staff();
    }
    try {
      return await this.request(method, path, body, {refusals: true, headers: {"x-staff-code": code}});
    } catch (error) {
      console.warn("Staff request failed.", error);
      return {ok: false, reason: "The hospital's server did not answer. Check the list again before you retry."};
    }
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param options: refusals (return 4xx answers with {ok: false}) and extra headers.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, options = {}) {
    const fetchFn = this.fetchFn || fetch;
    const headers = {accept: "application/json", ...options.headers};
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveHospitalStore.TIMEOUT_MS) : undefined,
    });
    const type = response.headers.get("content-type") || "";
    if (!type.includes("application/json")) {
      throw new Error(`The server answered ${response.status} without JSON.`);
    }
    const answer = await response.json();
    if (response.ok) {
      return answer;
    }
    if (options.refusals && response.status >= 400 && response.status < 500 && answer && answer.ok === false && typeof answer.reason === "string") {
      return answer;
    }
    throw new Error(`The server answered ${response.status}.`);
  }
}
