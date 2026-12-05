import { LindenData } from "./linden-data.js";

/**
 * The in-browser dispensary: the seed stock lines, kept in memory and, on the page,
 * saved to the browser's storage, best-effort, so a reload keeps the demo's changes.
 *
 * It is the fallback when Linden's own server (server/, with its own database) cannot be
 * reached, and the store the Node tests use. LiveDispensaryStore below reads and writes
 * the server instead, through the same async methods.
 */
export class DispensaryStore {
  /** The browser storage key. */
  static STORAGE_NAME = "linden-pharmacy-v1";

  /** Letters for codes, without ones that are easy to misread. */
  static CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  /**
   * Create a store from the seed data, or from saved data.
   *
   * :param storage: An object with getItem and setItem, or null to keep nothing.
   */
  constructor(storage = null) {
    this.storage = storage;
    this.data = {
      lines: structuredClone(LindenData.SEED_STOCK_LINES),
      // Packs set aside for reserved prescriptions. Only the server has prescriptions.
      held: {},
      bookings: [],
      compounding: [],
      // Counts changes, so readers can tell that something moved.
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
    const local = new DispensaryStore(storage);
    return LiveDispensaryStore.canUse() ? new LiveDispensaryStore(LiveDispensaryStore.API, local) : local;
  }

  /**
   * Make the store the action bridge uses: the server when it can be reached, else a
   * fresh seed store with nothing saved.
   *
   * :return: The store.
   */
  static forBridge() {
    const local = new DispensaryStore();
    return LiveDispensaryStore.canUse() ? new LiveDispensaryStore(LiveDispensaryStore.API, local) : local;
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
   * Read saved data, if there is any and it is readable.
   */
  load() {
    if (!this.storage) {
      return;
    }
    try {
      const saved = JSON.parse(this.storage.getItem(DispensaryStore.STORAGE_NAME) || "null");
      if (saved && Array.isArray(saved.lines) && Array.isArray(saved.bookings) && Array.isArray(saved.compounding) && Number.isInteger(saved.version)) {
        this.data = {held: {}, ...saved};
      }
    } catch (error) {
      // Unreadable data: start from the seed data.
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
      this.storage.setItem(DispensaryStore.STORAGE_NAME, JSON.stringify(this.data));
    } catch (error) {
      // Storage full or blocked: the page still works for this visit.
    }
  }

  /**
   * Read the stock lines, held packs, booked slots and the version.
   *
   * :return: A promise of a copy of {lines, held, booked, version}.
   */
  async snapshot() {
    return structuredClone({
      lines: this.data.lines,
      held: this.data.held,
      booked: this.data.bookings.map((booking) => booking.slotStart),
      version: this.data.version,
    });
  }

  /**
   * Keep a booking with the pharmacist, under a new code.
   *
   * :param record: {service, slotStart, topic}, already checked.
   * :return: A promise of {code, version}.
   * :raises Error: When the slot is taken. Callers check first.
   */
  async book(record) {
    if (this.data.bookings.some((booking) => booking.slotStart === record.slotStart)) {
      throw new Error("That slot is already booked.");
    }
    const code = this.newCode("LIN-", this.data.bookings);
    this.data.bookings.push({code: code, ...structuredClone(record)});
    this.data.version += 1;
    this.save();
    return {code: code, version: this.data.version};
  }

  /**
   * Keep a compounding request, under a new code.
   *
   * :param record: {formulaId, quantity, neededBy, readyBy, priceCents}, already checked.
   * :return: A promise of {code, version}.
   */
  async requestCompounding(record) {
    const code = this.newCode("LCX-", this.data.compounding);
    this.data.compounding.push({code: code, ...structuredClone(record)});
    this.data.version += 1;
    this.save();
    return {code: code, version: this.data.version};
  }

  /**
   * :param code: A booking code.
   * :return: A promise of a copy of the booking, or null.
   */
  async booking(code) {
    const found = this.data.bookings.find((record) => record.code === code);
    return found ? structuredClone(found) : null;
  }

  /**
   * :param code: A compounding request code.
   * :return: A promise of a copy of the request, or null.
   */
  async compoundingRequest(code) {
    const found = this.data.compounding.find((record) => record.code === code);
    return found ? structuredClone(found) : null;
  }

  /**
   * The staff overview needs the prescriptions, which only the server holds.
   *
   * :return: A promise of a refusal.
   */
  async staffOverview() {
    return {ok: false, reason: "The staff desk works only with the pharmacy's live server, which cannot be reached now."};
  }

  /**
   * Dispensing needs the prescriptions, which only the server holds.
   *
   * :return: A promise of a refusal.
   */
  async dispense() {
    return {ok: false, reason: "The staff desk works only with the pharmacy's live server, which cannot be reached now."};
  }

  /**
   * Put this browser's demo records back to the start: seeded stock, no bookings or
   * compounding requests. The server is not reached, so only this browser changes.
   *
   * :return: A promise of {ok: true, local: true, reset}.
   */
  async resetDemo() {
    this.data = {...this.data, lines: structuredClone(LindenData.SEED_STOCK_LINES), held: {}, bookings: [], compounding: [], version: this.data.version + 1};
    this.save();
    return {ok: true, local: true, reset: {stockLines: this.data.lines.length}};
  }

  /**
   * Make a code with a prefix, such as LIN-7K2Q, that no record in the list uses yet.
   *
   * :param prefix: The code's prefix.
   * :param records: The records whose codes it must not repeat.
   * :return: The code.
   */
  newCode(prefix, records) {
    let code;
    do {
      code = prefix;
      for (let i = 0; i < 4; i += 1) {
        code += DispensaryStore.CODE_LETTERS[Math.floor(Math.random() * DispensaryStore.CODE_LETTERS.length)];
      }
    } while (records.some((record) => record.code === code));
    return code;
  }
}

/**
 * The dispensary on Linden's own server, reached at the same-origin path
 * /pharmacy-linden/api/ (the hosting forwards it to the server, which has its own
 * database).
 *
 * The first read decides the mode. When the server answers, every read and write goes to
 * it ("live"). When it cannot be reached, the store switches to the in-browser fallback
 * for the rest of the visit ("demo") and the page says so. A write sent to the server
 * that gets no answer throws: it may have happened, so nobody retries it.
 */
export class LiveDispensaryStore {
  /** The server's path, on this site's own origin. */
  static API = "/pharmacy-linden/api";

  /** How long to wait for the server, in milliseconds. */
  static TIMEOUT_MS = 8000;

  /** What the page shows when the server cannot be reached. */
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Bookings and requests made now stay in this browser.";

  /**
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
   * :return: True on an http or https page with fetch.
   */
  static canUse() {
    return typeof window !== "undefined"
      && typeof fetch === "function"
      && typeof location !== "undefined"
      && /^https?:$/.test(location.protocol);
  }

  /** :return: Where this store's data comes from, for the agents and the page. */
  get dataSource() {
    return this.mode === "demo"
      ? "demo data in this browser (Linden's server could not be reached)"
      : "live stock from Linden Pharmacy's server";
  }

  /** :return: The note the page shows about the data, or "" for none. */
  get notice() {
    return this.mode === "demo" ? LiveDispensaryStore.DEMO_NOTICE : "";
  }

  /**
   * Read the inventory snapshot.
   *
   * :return: A promise of {lines, held, booked, version}.
   */
  async snapshot() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        const inventory = state && state.inventory;
        if (!inventory || !Array.isArray(inventory.lines) || !Array.isArray(inventory.booked) || !Number.isInteger(inventory.version)) {
          throw new Error("The server's answer has no inventory.");
        }
        this.mode = "live";
        return {lines: inventory.lines, held: inventory.held || {}, booked: inventory.booked, version: inventory.version};
      } catch (error) {
        // Reads fall back for the rest of the visit, so the page keeps working.
        console.warn("Linden's server unavailable; using demo data.", error);
        this.mode = "demo";
      }
    }
    return this.fallback.snapshot();
  }

  /**
   * Find out whether the server answers, once.
   *
   * :return: A promise that settles once the mode is known.
   */
  async ensureMode() {
    if (this.mode === "pending") {
      await this.snapshot();
    }
  }

  /**
   * :param record: {service, slotStart, topic}.
   * :return: A promise of {code, version}, or of {ok: false, reason, field}.
   */
  async book(record) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.book(record);
    }
    return this.write("counselling/bookings", record);
  }

  /**
   * :param record: {formulaId, quantity, neededBy, hasPrescription}.
   * :return: A promise of {code, version}, or of {ok: false, reason, field}.
   */
  async requestCompounding(record) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.requestCompounding(record);
    }
    return this.write("compounding/requests", {formulaId: record.formulaId, quantity: record.quantity, neededBy: record.neededBy, hasPrescription: true});
  }

  /** The server keeps bookings private, so only the in-browser fallback can answer. */
  async booking(code) {
    return this.mode === "demo" ? this.fallback.booking(code) : null;
  }

  /** The server keeps requests private, so only the in-browser fallback can answer. */
  async compoundingRequest(code) {
    return this.mode === "demo" ? this.fallback.compoundingRequest(code) : null;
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
   * Dispense a prescription at the staff desk, on the server only.
   *
   * :param rxCode: The prescription code.
   * :param staffCode: The staff code the pharmacist typed.
   * :return: A promise of the server's answer, or of {ok: false, reason}.
   */
  async dispense(rxCode, staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.dispense(rxCode, staffCode);
    }
    return this.request("POST", `prescriptions/${encodeURIComponent(rxCode)}/dispense`, {}, true, {"x-staff-code": staffCode});
  }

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
   * Reset the demo data (staff). On the server this re-seeds Linden's own records in one
   * transaction; in demo mode it resets this browser's copy.
   *
   * :param staffCode: The staff code the pharmacist typed.
   * :return: A promise of the answer with {reset}, or of {ok: false, reason}.
   */
  async resetDemo(staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.resetDemo();
    }
    return this.request("POST", "staff/reset-demo", {}, true, {"x-staff-code": staffCode});
  }

  /**
   * Send a write and keep the server's refusal as data.
   *
   * :param path: The path after the API base.
   * :param body: The JSON body.
   * :return: A promise of {code, version} or {ok: false, reason, field}.
   */
  async write(path, body) {
    const answer = await this.request("POST", path, body, true);
    if (answer.ok === false) {
      return {ok: false, reason: answer.reason, field: answer.field};
    }
    return {code: answer.code, version: answer.version};
  }

  /**
   * Call the server.
   *
   * :param method: GET or POST.
   * :param path: The path after the API base.
   * :param body: The JSON body, for POST.
   * :param refusals: When true, a 4xx answer with {ok: false} is returned, not thrown.
   * :param headers: Extra headers.
   * :return: A promise of the parsed JSON answer.
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, refusals = false, headers = {}) {
    const fetchFn = this.fetchFn || fetch;
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: body === undefined ? {accept: "application/json", ...headers} : {accept: "application/json", "content-type": "application/json", ...headers},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveDispensaryStore.TIMEOUT_MS) : undefined,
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
