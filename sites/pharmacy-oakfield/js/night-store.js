import { OakfieldFormulary } from "./oakfield-formulary.js";

/**
 * The in-browser dispensary: the seed packs on hand and this browser's courier requests,
 * kept in memory and, on the page, saved to the browser's storage, best-effort.
 *
 * It is the fallback when Oakfield's own server cannot be reached, and the store the Node
 * tests use. LiveNightStore below reads and writes the server through the same async
 * methods.
 */
export class NightStore {
  static KEY = "oakfield-24h-pharmacy-v1";
  static CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  /**
   * :param storage: An object with getItem and setItem, or null to keep nothing.
   */
  constructor(storage = null) {
    this.storage = storage;
    this.data = {onHand: {...OakfieldFormulary.SEED_ON_HAND}, couriers: [], version: 0};
    this.load();
  }

  /** :return: The store the page uses. */
  static forPage() {
    let storage = null;
    try {
      storage = typeof localStorage === "undefined" ? null : localStorage;
    } catch (error) {
      storage = null;
    }
    const local = new NightStore(storage);
    return LiveNightStore.canUse() ? new LiveNightStore(LiveNightStore.API, local) : local;
  }

  /** :return: The store the action bridge uses: the server, else fresh seed data. */
  static forBridge() {
    const local = new NightStore();
    return LiveNightStore.canUse() ? new LiveNightStore(LiveNightStore.API, local) : local;
  }

  get dataSource() {
    return "demo data in this browser";
  }

  get notice() {
    return "";
  }

  load() {
    if (!this.storage) {
      return;
    }
    try {
      const saved = JSON.parse(this.storage.getItem(NightStore.KEY) || "null");
      if (saved && saved.onHand && Array.isArray(saved.couriers) && Number.isInteger(saved.version)) {
        this.data = saved;
      }
    } catch (error) {
      // Unreadable data: start from the seed data.
    }
  }

  save() {
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(NightStore.KEY, JSON.stringify(this.data));
    } catch (error) {
      // Storage full or blocked: the page still works for this visit.
    }
  }

  /**
   * :return: A promise of a copy of {onHand, held, version}. Only the server holds
   *   reserved prescriptions, so nothing is held here.
   */
  async snapshot() {
    return structuredClone({onHand: this.data.onHand, held: {}, version: this.data.version});
  }

  /**
   * Send a courier, already checked: the packs leave the shelf.
   *
   * :param record: {wardId, wardReference, lineCode, packs, urgency}.
   * :return: A promise of {code, version}.
   */
  async dispatchCourier(record) {
    let code;
    do {
      code = `OAK-C-${this.letters(4)}`;
    } while (this.data.couriers.some((courier) => courier.code === code));
    this.data.onHand[record.lineCode] -= record.packs;
    this.data.couriers.push({code: code, ...structuredClone(record)});
    this.data.version += 1;
    this.save();
    return {code: code, version: this.data.version};
  }

  /**
   * :param code: A courier code.
   * :return: A promise of a copy of the request, or null.
   */
  async courier(code) {
    const found = this.data.couriers.find((courier) => courier.code === code);
    return found ? structuredClone(found) : null;
  }

  /** Dispensing needs the prescriptions, which only the server holds. */
  /**
   * Put this browser's demo records back to the start: seeded packs, no couriers. The
   * server is not reached, so only this browser changes.
   *
   * :return: A promise of {ok: true, local: true, reset}.
   */
  async resetDemo() {
    this.data = {onHand: {...OakfieldFormulary.SEED_ON_HAND}, couriers: [], version: this.data.version + 1};
    this.save();
    return {ok: true, local: true, reset: {lines: Object.keys(this.data.onHand).length, prescriptions: 0, shortages: OakfieldFormulary.SHORTAGES.length}};
  }

  /**
   * The staff overview needs the prescriptions, which only the server holds.
   *
   * :return: A promise of a refusal.
   */
  async staffOverview() {
    return {ok: false, reason: "The staff desk works only with the pharmacy's live server, which cannot be reached now."};
  }

  async dispense() {
    return {ok: false, reason: "The staff desk works only with the pharmacy's live server, which cannot be reached now."};
  }

  /**
   * :param count: How many.
   * :return: Random code letters.
   */
  letters(count) {
    let text = "";
    for (let i = 0; i < count; i += 1) {
      text += NightStore.CODE_LETTERS[Math.floor(Math.random() * NightStore.CODE_LETTERS.length)];
    }
    return text;
  }
}

/**
 * The dispensary on Oakfield's own server, at the same-origin path /pharmacy-oakfield/api/.
 * The first read decides the mode: "live" when the server answers, else "demo" (the
 * in-browser fallback) for the rest of the visit. A write with no answer throws: it may
 * have happened, so nobody retries it.
 */
export class LiveNightStore {
  static API = "/pharmacy-oakfield/api";
  static TIMEOUT_MS = 8000;
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Courier requests made now stay in this browser.";

  /**
   * :param api: The server's base path or URL.
   * :param fallback: The in-browser store.
   * :param fetchFn: The fetch function, for tests.
   */
  constructor(api, fallback, fetchFn = null) {
    this.api = api.replace(/\/$/, "");
    this.fallback = fallback;
    this.fetchFn = fetchFn;
    this.mode = "pending";
  }

  static canUse() {
    return typeof window !== "undefined" && typeof fetch === "function"
      && typeof location !== "undefined" && /^https?:$/.test(location.protocol);
  }

  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (Oakfield's server could not be reached)"
      : "live stock from Oakfield 24h Pharmacy's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveNightStore.DEMO_NOTICE : "";
  }

  async snapshot() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        const stock = state && state.stock;
        if (!stock || typeof stock.onHand !== "object" || !Number.isInteger(stock.version)) {
          throw new Error("The server's answer has no stock.");
        }
        this.mode = "live";
        return {onHand: stock.onHand, held: stock.held || {}, version: stock.version};
      } catch (error) {
        console.warn("Oakfield's server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.snapshot();
  }

  async ensureMode() {
    if (this.mode === "pending") {
      await this.snapshot();
    }
  }

  /**
   * :param record: {wardId, wardReference, lineCode, packs, urgency}.
   * :param expectedVersion: The stock version the caller checked.
   * :return: A promise of {code, version} or {ok: false, reason, field}.
   */
  async dispatchCourier(record, expectedVersion) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.dispatchCourier(record);
    }
    const body = {wardId: record.wardId, wardReference: record.wardReference, code: record.lineCode, packs: record.packs, urgency: record.urgency, expectedVersion: expectedVersion};
    const answer = await this.request("POST", "couriers", body, true);
    if (answer.ok === false) {
      return {ok: false, reason: answer.reason, field: answer.field};
    }
    return {code: answer.code, version: answer.version};
  }

  /** The server keeps courier requests private, so only the fallback can answer. */
  async courier(code) {
    return this.mode === "demo" ? this.fallback.courier(code) : null;
  }

  /**
   * Staff delete a prescription that has not been dispensed.
   *
   * :param rxCode: The prescription code.
   * :param staffCode: The staff code.
   * :return: A promise of the server's answer.
   */
  async removePrescription(rxCode, staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return {ok: false, reason: "Deleting needs the live server."};
    }
    return this.request("POST", `prescriptions/${encodeURIComponent(rxCode)}/remove`, {}, true, {"x-staff-code": staffCode});
  }

  /**
   * :param rxCode: The prescription code.
   * :param staffCode: The staff code.
   * :return: A promise of the server's answer.
   */
  async dispense(rxCode, staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.dispense();
    }
    return this.request("POST", `prescriptions/${encodeURIComponent(rxCode)}/dispense`, {}, true, {"x-staff-code": staffCode});
  }

  /**
   * Call the server.
   *
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  /**
   * The staff overview: the prescriptions on file and the bills log. It also checks the staff
   * code, which is how the staff sign-in works.
   *
   * :param staffCode: The staff code the pharmacist typed.
   * :return: A promise of the server's answer, or of {ok: false, reason}.
   */
  async staffOverview(staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.staffOverview();
    }
    return this.request("GET", "staff/overview", undefined, true, {"x-staff-code": staffCode});
  }

  /**
   * Reset the demo data (staff). On the server this re-seeds Oakfield's own records in
   * one transaction; in demo mode it resets this browser's copy.
   *
   * :param staffCode: The staff code.
   * :return: A promise of the answer with {reset}, or of {ok: false, reason}.
   */
  async resetDemo(staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.resetDemo();
    }
    return this.request("POST", "staff/reset-demo", {}, true, {"x-staff-code": staffCode});
  }

  async request(method, path, body = undefined, refusals = false, headers = {}) {
    const fetchFn = this.fetchFn || fetch;
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: body === undefined ? {accept: "application/json", ...headers} : {accept: "application/json", "content-type": "application/json", ...headers},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveNightStore.TIMEOUT_MS) : undefined,
    });
    if (!(response.headers.get("content-type") || "").includes("application/json")) {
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
