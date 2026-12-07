import { HarbourCatalogue } from "./harbour-catalogue.js";

/**
 * The in-browser shop: the seed stock and this browser's click and collect orders, kept
 * in memory and, on the page, saved to the browser's storage, best-effort.
 *
 * It is the fallback when Harbourside's own server cannot be reached, and the store the
 * Node tests use. LiveShopStore below reads and writes the server through the same async
 * methods.
 */
export class ShopStore {
  static KEY = "harbourside-chemist-v1";
  static CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  /**
   * :param storage: An object with getItem and setItem, or null to keep nothing.
   */
  constructor(storage = null) {
    this.storage = storage;
    this.data = {stock: {...HarbourCatalogue.SEED_STOCK}, orders: [], version: 0};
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
    const local = new ShopStore(storage);
    return LiveShopStore.canUse() ? new LiveShopStore(LiveShopStore.API, local) : local;
  }

  /** :return: The store the action bridge uses: the server, else fresh seed data. */
  static forBridge() {
    const local = new ShopStore();
    return LiveShopStore.canUse() ? new LiveShopStore(LiveShopStore.API, local) : local;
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
      const saved = JSON.parse(this.storage.getItem(ShopStore.KEY) || "null");
      if (saved && saved.stock && Array.isArray(saved.orders) && Number.isInteger(saved.version)) {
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
      this.storage.setItem(ShopStore.KEY, JSON.stringify(this.data));
    } catch (error) {
      // Storage full or blocked: the page still works for this visit.
    }
  }

  /**
   * Orders hold their packs and lockers until they are collected.
   *
   * :return: A promise of a copy of {stock, held, lockersInUse, windowsBooked, version}.
   */
  async snapshot() {
    const held = {};
    const lockersInUse = {};
    for (const order of this.data.orders) {
      for (const item of order.items) {
        held[item.sku] = (held[item.sku] || 0) + item.packs;
      }
      if (order.lockerId) {
        lockersInUse[order.lockerId] = (lockersInUse[order.lockerId] || 0) + 1;
      }
    }
    return structuredClone({stock: this.data.stock, held: held, lockersInUse: lockersInUse, windowsBooked: {}, version: this.data.version});
  }

  /**
   * Keep an order, already checked, under a new code; a locker order also gets a PIN.
   *
   * :param record: {items, collection, lockerId, totalCents}.
   * :return: A promise of {code, pin, version}.
   */
  async placeOrder(record) {
    let code;
    do {
      code = `HSC-${this.letters(6)}`;
    } while (this.data.orders.some((order) => order.code === code));
    const pin = record.lockerId ? String(1000 + Math.floor(Math.random() * 9000)) : null;
    this.data.orders.push({code: code, ...structuredClone(record)});
    this.data.version += 1;
    this.save();
    return {code: code, pin: pin, version: this.data.version};
  }

  /**
   * :param code: An order code.
   * :return: A promise of a copy of the order, or null.
   */
  async order(code) {
    const found = this.data.orders.find((order) => order.code === code);
    return found ? structuredClone(found) : null;
  }

  /**
   * Put this browser's demo records back to the start: seeded stock, no orders. The
   * server is not reached, so only this browser changes.
   *
   * :return: A promise of {ok: true, local: true, reset}.
   */
  async resetDemo() {
    this.data = {stock: {...HarbourCatalogue.SEED_STOCK}, orders: [], version: this.data.version + 1};
    this.save();
    return {ok: true, local: true, reset: {skus: Object.keys(this.data.stock).length}};
  }

  /**
   * Mark one of this browser's orders collected: its packs leave the shelf.
   *
   * :param code: The order code.
   * :return: A promise of {ok: true, local: true, collected} or {ok: false, reason}.
   */
  async collectOrder(code) {
    const index = this.data.orders.findIndex((order) => order.code === code);
    if (index < 0) {
      return {ok: false, reason: "No order with that code in this browser."};
    }
    const [order] = this.data.orders.splice(index, 1);
    for (const item of order.items) {
      this.data.stock[item.sku] -= item.packs;
    }
    this.data.version += 1;
    this.save();
    return {ok: true, local: true, collected: {code: code, items: order.items}};
  }

  /**
   * The staff overview needs the prescriptions, which only the server holds.
   *
   * :return: A promise of a refusal.
   */
  async staffOverview() {
    return {ok: false, reason: "The staff desk works only with the pharmacy's live server, which cannot be reached now."};
  }

  /** Dispensing needs the prescriptions, which only the server holds. */
  async dispense() {
    return {ok: false, reason: "The staff desk works only with the shop's live server, which cannot be reached now."};
  }

  /**
   * :param count: How many.
   * :return: Random code letters.
   */
  letters(count) {
    let text = "";
    for (let i = 0; i < count; i += 1) {
      text += ShopStore.CODE_LETTERS[Math.floor(Math.random() * ShopStore.CODE_LETTERS.length)];
    }
    return text;
  }
}

/**
 * The shop on Harbourside's own server, at the same-origin path /pharmacy-harbour/api/.
 * The first read decides the mode: "live" when the server answers, else "demo" (the
 * in-browser fallback) for the rest of the visit. A write with no answer throws: it may
 * have happened, so nobody retries it.
 */
export class LiveShopStore {
  static API = "/pharmacy-harbour/api";
  static TIMEOUT_MS = 8000;
  static DEMO_NOTICE = "Live data unavailable, showing demo data. Orders placed now stay in this browser.";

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
      ? "demo data in this browser (Harbourside's server could not be reached)"
      : "live stock from Harbourside Chemist's server";
  }

  get notice() {
    return this.mode === "demo" ? LiveShopStore.DEMO_NOTICE : "";
  }

  async snapshot() {
    if (this.mode !== "demo") {
      try {
        const state = await this.request("GET", "state");
        const shop = state && state.shop;
        if (!shop || typeof shop.stock !== "object" || !Number.isInteger(shop.version)) {
          throw new Error("The server's answer has no shop.");
        }
        this.mode = "live";
        return {stock: shop.stock, held: shop.held || {}, lockersInUse: shop.lockersInUse || {}, windowsBooked: shop.windowsBooked || {}, version: shop.version};
      } catch (error) {
        console.warn("Harbourside's server unavailable; using demo data.", error);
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
   * :param record: {items, collection, lockerId, totalCents}.
   * :return: A promise of {code, pin, version} or {ok: false, reason, field}.
   */
  async placeOrder(record) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.placeOrder(record);
    }
    const body = {items: record.items, collection: record.collection};
    if (record.lockerId) {
      body.lockerId = record.lockerId;
    }
    const answer = await this.request("POST", "orders", body, true);
    if (answer.ok === false) {
      return {ok: false, reason: answer.reason, field: answer.field};
    }
    return {code: answer.code, pin: answer.pin ?? null, version: answer.version};
  }

  /** The server keeps orders private, so only the fallback can answer. */
  async order(code) {
    return this.mode === "demo" ? this.fallback.order(code) : null;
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
   * Mark an order collected (staff). In demo mode it changes this browser's copy.
   *
   * :param code: The order code.
   * :param staffCode: The staff code.
   * :return: A promise of the server's answer.
   */
  async collectOrder(code, staffCode) {
    await this.ensureMode();
    if (this.mode === "demo") {
      return this.fallback.collectOrder(code);
    }
    return this.request("POST", `staff/orders/${encodeURIComponent(code)}/collect`, {}, true, {"x-staff-code": staffCode});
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
   * Reset the demo data (staff). On the server this re-seeds Harbourside's own records in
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

  /**
   * Call the server.
   *
   * :raises Error: On a network error, a timeout, a non-JSON answer or another status.
   */
  async request(method, path, body = undefined, refusals = false, headers = {}) {
    const fetchFn = this.fetchFn || fetch;
    const response = await fetchFn(`${this.api}/${path}`, {
      method: method,
      headers: body === undefined ? {accept: "application/json", ...headers} : {accept: "application/json", "content-type": "application/json", ...headers},
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LiveShopStore.TIMEOUT_MS) : undefined,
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
