import { ClinicData } from "./clinic-data.js";
import { ClinicRecords } from "./clinic-records.js";
import { ClinicRules } from "./clinic-rules.js";
import { ClinicV2 } from "./clinic-v2.js";

/**
 * The in-browser clinic: the seed records kept in memory for this visit. It is the
 * fallback when the clinic's own server (server/, with its own database) cannot be
 * reached, and the store the Node tests use. LiveClinicStore below reads the server
 * instead, through the same async methods.
 *
 * In this store nothing leaves the browser: completing a visit logs its bill as
 * "not sent", because only the clinic's server holds the signing key.
 */
export class ClinicStore {
  constructor() {
    this.data = {
      patients: structuredClone(ClinicData.SEED_PATIENTS),
      visits: structuredClone(ClinicData.SEED_VISITS),
      prescriptions: structuredClone(ClinicData.SEED_PRESCRIPTIONS),
      labOrders: structuredClone(ClinicData.SEED_LAB_ORDERS),
      repeatRequests: structuredClone(ClinicData.SEED_REPEAT_REQUESTS),
      outbound: [],
    };
  }

  /**
   * Make the store the page uses: the server when the page can reach one, else this one.
   *
   * :return: The store.
   */
  static forPage() {
    const local = new ClinicStore();
    return LiveClinicStore.canUse() ? new LiveClinicStore(LiveClinicStore.API, local) : local;
  }

  /**
   * Make the store the action bridge uses. Same as the page's: the bridge frame is a
   * fresh page on this site's origin.
   *
   * :return: The store.
   */
  static forBridge() {
    return ClinicStore.forPage();
  }

  /** :return: Where this store's data comes from. */
  /**
   * Agent mesh: a verified partner holds a free slot for 30 minutes. Needs the live
   * server, so the demo data holds nothing.
   *
   * :return: A promise of a refusal.
   */
  async holdSlot() {
    return {ok: false, reason: "Holding a slot needs the clinic's live server, which is not reachable now. Nothing was held."};
  }


  get dataSource() {
    return "demo data in this browser";
  }

  /** :return: The note the page shows about the data, or "". */
  get notice() {
    return "";
  }

  /**
   * :return: A promise of the clinic's public facts.
   */
  async state() {
    return ClinicRules.publicState(this.dataSource);
  }

  /**
   * :param args: {date, type?, doctorId?}.
   * :return: A promise of the free slots, or of {ok: false, reason, field}.
   */
  async findSlots(args) {
    const taken = this.data.visits.filter((visit) => visit.status !== "cancelled")
      .map((visit) => ClinicRules.slotId(visit.date, visit.time, visit.doctorId));
    return ClinicRules.freeSlots(args, taken);
  }

  // ---- v2: care by condition and stored slots (same rules as the server) -------------

  /** :return: The demo's free v2 slots from now: the seed minus demo appointments and visits. */
  openSlots() {
    const now = ClinicRules.now();
    const today = now.toISOString().slice(0, 10);
    const slots = ClinicV2.generate(today);
    const held = new Set([
      ...ClinicV2.seedAppointments(slots, today).map((appt) => appt.slotId),
      ...this.data.visits.filter((visit) => visit.status !== "cancelled").map((visit) => ClinicRules.slotId(visit.date, visit.time, visit.doctorId)),
    ]);
    const nowIso = now.toISOString();
    return slots.filter((slot) => slot.status === "open" && slot.startsAt > nowIso && !held.has(slot.id))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  async catalog() {
    return ClinicV2.catalog(this.dataSource);
  }

  /** The doctor portal works only with the clinic's server. */
  async doctor() {
    return {ok: false, reason: "The doctor portal needs the clinic's server, which cannot be reached from here (demo data)."};
  }

  async findCare(args) {
    return ClinicV2.findCare(args.condition, this.dataSource);
  }

  async earliestSlots(args) {
    return ClinicV2.earliest(this.openSlots(), args, this.dataSource);
  }

  async slotsOnDate(args) {
    return ClinicV2.checkDate(args.date, ClinicRules.now()) || ClinicV2.onDate(this.openSlots(), args, this.dataSource);
  }

  async checkTime(args) {
    return ClinicV2.checkDate(args.date, ClinicRules.now()) || ClinicV2.checkTime(this.openSlots(), args, this.dataSource);
  }

  /**
   * :param code: The staff code typed on the page.
   * :return: A refusal, or null when the code is right.
   */
  static checkCode(code) {
    return code === ClinicData.DEMO_STAFF_CODE ? null : {ok: false, reason: "That staff code is not right."};
  }

  /**
   * :param code: The staff code.
   * :return: A promise of the staff view, or of {ok: false, reason}.
   */
  async staffOverview(code) {
    return ClinicStore.checkCode(code) || ClinicRecords.overview(this.data);
  }

  /**
   * Complete a booked visit. Its claim is logged, not sent: only the server signs.
   *
   * :param code: The staff code.
   * :param visitId: The visit's id.
   * :param patientNotes: Notes the patient will see, or "".
   * :return: A promise of {ok: true, visit, claim} or {ok: false, reason}.
   */
  async completeVisit(code, visitId, patientNotes) {
    const refusal = ClinicStore.checkCode(code);
    if (refusal) {
      return refusal;
    }
    const visit = this.data.visits.find((candidate) => candidate.id === visitId);
    if (!visit) {
      return {ok: false, reason: "No visit has that id."};
    }
    if (visit.status !== "booked") {
      return {ok: false, reason: `This visit is ${visit.status}, not booked.`};
    }
    visit.status = "completed";
    visit.patientNotes = patientNotes || visit.patientNotes;
    // The bill goes to the patient's claim basket at the registry (logged, not sent here).
    visit.claimCode = `WS-CL-${visit.id.slice(-4)}`;
    const claim = {
      id: this.data.outbound.length + 1,
      kind: "basket_add",
      ref: visit.claimCode,
      target: "registry",
      status: "not sent (demo data)",
      attempts: 0,
      lastError: "Demo data: only the clinic's server sends signed messages.",
      createdAt: ClinicRules.now().toISOString(),
    };
    this.data.outbound.unshift(claim);
    return {ok: true, visit: {id: visit.id, status: visit.status}, claim: claim ? ClinicRecords.outboundRow(claim) : null};
  }

  /**
   * Retry a message. The demo store sends nothing.
   *
   * :return: A promise of a refusal.
   */
  async retryMessage() {
    return {ok: false, reason: "Demo data: only the clinic's server sends messages."};
  }

  /**
   * Put the demo records back to the start (staff).
   *
   * :param code: The staff code.
   * :return: A promise of the new staff view with {reset}, or of {ok: false, reason}.
   */
  async resetDemo(code) {
    const refusal = ClinicStore.checkCode(code);
    if (refusal) {
      return refusal;
    }
    this.data = new ClinicStore().data;
    return {...ClinicRecords.overview(this.data), reset: {visits: this.data.visits.length}};
  }
}

/**
 * The clinic's own server, reached at the same-origin path /clinic/api/ (the hosting
 * forwards it to the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, everything goes to it
 * ("live"). When it cannot be reached, the store switches to the in-browser fallback for
 * the rest of the visit ("demo") and the page says so. A change sent to the server that
 * gets no answer throws: it may have happened, so nobody retries it.
 */
export class LiveClinicStore {
  static API = "/clinic/api";

  static TIMEOUT_MS = 8000;

  static DEMO_NOTICE = "Live data unavailable, showing demo data. Nothing you do here now is sent anywhere.";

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

  /** :return: True on an http or https page with fetch. */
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
    return this.request("POST", "holds", {slotId: args.slotId, date: args.date, ref: args.ref}, true);
  }
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (the clinic's server could not be reached)"
      : "live data from the clinic's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveClinicStore.DEMO_NOTICE : "";
  }

  /**
   * Run a read on the server, or on the fallback once the server failed.
   *
   * :param read: Returns a promise of the server's answer.
   * :param fallback: Returns a promise of the fallback's answer.
   * :return: A promise of the answer.
   */
  async read(read, fallback) {
    if (this.mode !== "demo") {
      try {
        const answer = await read();
        this.mode = "live";
        return answer;
      } catch (error) {
        console.warn("Clinic server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return fallback();
  }

  async state() {
    return this.read(async () => {
      const state = await this.request("GET", "state");
      if (!state || !Array.isArray(state.doctors) || !Array.isArray(state.openingHours)) {
        throw new Error("The server's answer has no clinic facts.");
      }
      return {...state, dataSource: "live data from the clinic's server"};
    }, () => this.fallback.state());
  }

  async findSlots(args) {
    const query = new URLSearchParams();
    for (const [key, name] of [["date", "date"], ["type", "type"], ["doctorId", "doctor"]]) {
      if (args[key]) {
        query.set(name, args[key]);
      }
    }
    return this.read(async () => {
      const answer = await this.request("GET", `slots?${query}`, undefined, true);
      if (!answer || (answer.ok !== false && !Array.isArray(answer.slots))) {
        throw new Error("The server's answer has no slots.");
      }
      return answer;
    }, () => this.fallback.findSlots(args));
  }

  /**
   * A v2 public read on the server, with the in-browser answer as the fallback.
   *
   * :param path: The path and query.
   * :param fallback: Returns the fallback's answer.
   */
  async readV2(path, fallback) {
    return this.read(async () => {
      const answer = await this.request("GET", path, undefined, true);
      if (!answer || typeof answer.ok !== "boolean") {
        throw new Error("The server's answer is not a clinic answer.");
      }
      return answer;
    }, fallback);
  }

  static query(args, names) {
    const query = new URLSearchParams();
    for (const [key, name] of names) {
      if (args[key] !== undefined && args[key] !== null && args[key] !== "") {
        query.set(name, String(args[key]));
      }
    }
    return query.toString();
  }

  async catalog() {
    return this.readV2("catalog", () => this.fallback.catalog());
  }

  async findCare(args) {
    return this.readV2(`find?${LiveClinicStore.query(args, [["condition", "condition"]])}`, () => this.fallback.findCare(args));
  }

  async earliestSlots(args) {
    return this.readV2(`slots/earliest?${LiveClinicStore.query(args, [["doctorId", "doctor"], ["speciality", "speciality"], ["count", "count"]])}`, () => this.fallback.earliestSlots(args));
  }

  async slotsOnDate(args) {
    return this.readV2(`slots/day?${LiveClinicStore.query(args, [["date", "date"], ["doctorId", "doctor"], ["speciality", "speciality"]])}`, () => this.fallback.slotsOnDate(args));
  }

  async checkTime(args) {
    return this.readV2(`slots/check?${LiveClinicStore.query(args, [["date", "date"], ["time", "time"], ["doctorId", "doctor"], ["speciality", "speciality"]])}`, () => this.fallback.checkTime(args));
  }

  /**
   * A doctor portal call. Needs the clinic's server: there is no demo fallback.
   *
   * :param doctor: {id, pin}.
   * :param method: GET, POST or PUT.
   * :param path: After "doctor/".
   * :param body: JSON body or undefined.
   */
  async doctor(doctor, method, path, body = undefined) {
    if (this.mode === "demo") {
      return this.fallback.doctor();
    }
    try {
      return await this.request(method, `doctor/${path}`, body, true, {"x-doctor-id": doctor.id, "x-doctor-pin": doctor.pin});
    } catch (error) {
      return {ok: false, reason: "The clinic's server could not be reached. Try again shortly."};
    }
  }

  async staffOverview(code) {
    if (this.mode === "pending") {
      await this.state();
    }
    if (this.mode === "demo") {
      return this.fallback.staffOverview(code);
    }
    return this.request("GET", "staff/overview", undefined, true, {"x-staff-code": code});
  }

  async completeVisit(code, visitId, patientNotes) {
    if (this.mode === "demo") {
      return this.fallback.completeVisit(code, visitId, patientNotes);
    }
    const body = patientNotes ? {patientNotes: patientNotes} : {};
    return this.request("POST", `visits/${encodeURIComponent(visitId)}/complete`, body, true, {"x-staff-code": code});
  }

  async resetDemo(code) {
    if (this.mode === "demo") {
      return this.fallback.resetDemo(code);
    }
    return this.request("POST", "staff/reset-demo", {}, true, {"x-staff-code": code});
  }

  async retryMessage(code, id) {
    if (this.mode === "demo") {
      return this.fallback.retryMessage(code, id);
    }
    return this.request("POST", `outbound/${encodeURIComponent(id)}/retry`, {}, true, {"x-staff-code": code});
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param refusals: When true, a 4xx answer with {ok: false, reason} is returned.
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
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveClinicStore.TIMEOUT_MS) : undefined,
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
