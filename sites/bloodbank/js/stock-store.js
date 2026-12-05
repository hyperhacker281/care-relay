import { BloodData } from "./blood-data.js";

/**
 * The in-browser stock: the seed stock, kept in memory and, on the page, saved to the
 * browser's storage, best-effort, so a reload keeps the demo's changes.
 *
 * It is the fallback when the centre's own server (server/, with its own database) cannot
 * be reached, and the store the Node tests use. LiveStockStore below reads and writes the
 * server instead, through the same async methods.
 */
export class StockStore {
  /** The browser storage key. */
  static STORAGE_NAME = "alderbrook-blood-centre-v1";

  /** Letters for reservation codes, without ones that are easy to misread. */
  static CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  /**
   * Create a store from the seed stock, or from saved data.
   *
   * :param storage: An object with getItem and setItem, or null to keep nothing.
   */
  constructor(storage = null) {
    this.storage = storage;
    this.data = {
      stock: structuredClone(BloodData.SEED_STOCK),
      reservations: [],
      // Counts stock changes, so a reservation can refuse stock the visitor has not seen.
      version: 0,
    };
    this.load();
  }

  /**
   * Make the store the page uses, with the browser's storage when it can be used.
   *
   * :return: The store.
   */
  static forPage() {
    let storage = null;
    try {
      storage = typeof localStorage === "undefined" ? null : localStorage;
    } catch (error) {
      storage = null;
    }
    const local = new StockStore(storage);
    return LiveStockStore.canUse() ? new LiveStockStore(LiveStockStore.API, local) : local;
  }

  /**
   * Make the store the action bridge uses: the server when it can be reached, else a
   * fresh seed store with nothing saved.
   *
   * :return: The store.
   */
  static forBridge() {
    const local = new StockStore();
    return LiveStockStore.canUse() ? new LiveStockStore(LiveStockStore.API, local) : local;
  }

  /**
   * Where this store's data comes from, for the agents and the page.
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
   * Read saved data, if there is any and it is readable.
   */
  load() {
    if (!this.storage) {
      return;
    }
    try {
      const saved = JSON.parse(this.storage.getItem(StockStore.STORAGE_NAME) || "null");
      if (saved && saved.stock && Array.isArray(saved.reservations) && Number.isInteger(saved.version)) {
        this.data = saved;
      }
    } catch (error) {
      // Unreadable data: start from the seed stock.
    }
  }

  /**
   * Save the data, best-effort.
   */
  save() {
    if (!this.storage) {
      return;
    }
    try {
      this.storage.setItem(StockStore.STORAGE_NAME, JSON.stringify(this.data));
    } catch (error) {
      // Storage full or blocked: the page still works for this visit.
    }
  }

  /**
   * Read the stock and its version.
   *
   * :return: A promise of {stock: {component: {group: units}}, version}, a copy.
   */
  async snapshot() {
    return structuredClone({stock: this.data.stock, version: this.data.version});
  }

  /**
   * Take units out of stock and keep the reservation, under a new code.
   *
   * :param record: The reservation without a code: hospitalId, requestReference,
   *   recipientGroup, unitGroup, component, units and urgency.
   * :param expectedVersion: The stock version the caller checked. The page checks it
   *   before calling, so this store does not use it; the server checks it again.
   * :return: A promise of {code, version}.
   * :raises Error: When the stock no longer has the units. Callers check first.
   */
  async reserve(record, expectedVersion) {
    if (this.data.stock[record.component][record.unitGroup] < record.units) {
      throw new Error("The stock no longer has these units.");
    }
    const code = this.newCode();
    this.data.stock[record.component][record.unitGroup] -= record.units;
    this.data.reservations.push({code: code, ...structuredClone(record)});
    this.data.version += 1;
    this.save();
    return {code: code, version: this.data.version};
  }

  /**
   * Read one stored reservation by code.
   *
   * :param code: The reservation code.
   * :return: A promise of a copy of the record, or null.
   */
  async reservation(code) {
    const found = this.data.reservations.find((record) => record.code === code);
    return found ? structuredClone(found) : null;
  }

  /**
   * The reservations kept in this browser, oldest first.
   *
   * :return: A promise of copies of the records.
   */
  async localReservations() {
    return structuredClone(this.data.reservations);
  }

  /**
   * Put the demo back as it started: seed stock, no reservations, version 0.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, reset: true} or {ok: false, reason}.
   */
  async resetDemo(code) {
    if (code !== BloodData.STAFF_DEMO_CODE) {
      return {ok: false, reason: "That staff code is not right."};
    }
    this.data = {stock: structuredClone(BloodData.SEED_STOCK), reservations: [], version: 0};
    this.save();
    return {ok: true, reset: true};
  }

  /**
   * Make a reservation code, such as ABC-7K2Q, that no reservation uses yet.
   *
   * :return: The code.
   */
  newCode() {
    let code;
    do {
      code = "ABC-";
      for (let i = 0; i < 4; i += 1) {
        code += StockStore.CODE_LETTERS[Math.floor(Math.random() * StockStore.CODE_LETTERS.length)];
      }
    } while (this.data.reservations.some((record) => record.code === code));
    return code;
  }
}

/**
 * The stock on the centre's own server, reached at the same-origin path /bloodbank/api/
 * (the hosting forwards it to the server, which has its own database).
 *
 * The first read decides the mode. When the server answers, every read and reservation
 * goes to it ("live"). When it cannot be reached, the store switches to the in-browser
 * fallback for the rest of the visit ("demo") and the page says so. A reservation sent to
 * the server that gets no answer throws: it may have happened, so nobody retries it.
 */
export class LiveStockStore {
  /** The server's path, on this site's own origin. */
  static API = "/bloodbank/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Reservations made now stay in this browser.";

  /**
   * Create the store.
   *
   * :param api: The server's base path or URL.
   * :param fallback: The in-browser store to use when the server cannot be reached.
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

  /**
   * Where this store's data comes from, for the agents and the page.
   *
   * :return: A short description.
   */
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (the centre's server could not be reached)"
      : "live stock from the centre's server";
  }

  /**
   * The note the page shows about the data, or "" for none.
   *
   * :return: The note.
   */
  get notice() {
    return this.mode === "demo" ? LiveStockStore.DEMO_NOTICE : "";
  }

  /**
   * Read the stock and its version.
   *
   * :return: A promise of {stock, version}.
   */
  async snapshot() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        if (!state || typeof state.stock !== "object" || !Number.isInteger(state.version)) {
          throw new Error("The server's answer has no stock.");
        }
        this.mode = "live";
        return {stock: state.stock, version: state.version};
      } catch (error) {
        // Reads fall back for the rest of the visit, so the page keeps working.
        console.warn("Blood centre server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.snapshot();
  }

  /**
   * Reserve units: on the server, which checks everything again in one transaction.
   *
   * :param record: The reservation without a code.
   * :param expectedVersion: The stock version the caller checked.
   * :return: A promise of {code, version}, or of {ok: false, reason, field} when the
   *   server refuses.
   * :raises Error: When the server gives no usable answer; the outcome is unknown.
   */
  async reserve(record, expectedVersion) {
    if (this.mode === "pending") {
      await this.snapshot();
    }
    if (this.mode === "demo") {
      return this.fallback.reserve(record, expectedVersion);
    }
    const answer = await this.request("POST", "reservations", {...record, expectedVersion: expectedVersion}, true);
    if (answer.ok === false) {
      return {ok: false, reason: answer.reason, field: answer.field};
    }
    return {code: answer.code, version: answer.version};
  }

  /**
   * Read a stored reservation. The server keeps reservations private, so only the
   * in-browser fallback can answer.
   *
   * :param code: The reservation code.
   * :return: A promise of the record, or null.
   */
  async reservation(code) {
    return this.mode === "demo" ? this.fallback.reservation(code) : null;
  }

  /**
   * The reservations kept in this browser: only in demo mode, as the server keeps its
   * own private.
   *
   * :return: A promise of a list of records.
   */
  async localReservations() {
    return this.mode === "demo" ? this.fallback.localReservations() : [];
  }

  /**
   * Re-seed the demo data on the server, or in this browser in demo mode.
   *
   * :param code: The staff code.
   * :return: A promise of {ok: true, reset: true, ...} or {ok: false, reason}.
   * :raises Error: When the server gives no usable answer.
   */
  async resetDemo(code) {
    if (this.mode === "pending") {
      await this.snapshot();
    }
    if (this.mode === "demo") {
      return this.fallback.resetDemo(code);
    }
    return this.request("POST", "staff/reset-demo", {}, true, code);
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param refusals: When true, a 4xx answer with {ok: false} is returned, not thrown.
   * :param staffCode: The X-Staff-Code to send, for staff calls.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, refusals = false, staffCode = "") {
    const fetchFn = this.fetchFn || fetch;
    const headers = body === undefined ? {accept: "application/json"} : {accept: "application/json", "content-type": "application/json"};
    if (staffCode) {
      headers["x-staff-code"] = staffCode;
    }
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveStockStore.TIMEOUT_MS) : undefined,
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
