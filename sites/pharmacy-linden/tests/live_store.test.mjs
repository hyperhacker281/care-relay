// Checks LiveDispensaryStore: the page's store when Linden's own server is reachable,
// and its fallback to the in-browser demo data when it is not.
// Run: node --test "sites/pharmacy-linden/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { LindenData } from "../js/linden-data.js";
import { DispensaryStore, LiveDispensaryStore } from "../js/dispensary-store.js";

/**
 * A fake fetch that answers from a handler and records the calls.
 *
 * :param handler: Called with (url, options); returns {status, json} or throws.
 * :return: The fetch function, with its calls in .calls.
 */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : undefined});
    const answer = await handler(url, options);
    return new Response(answer.text ?? JSON.stringify(answer.json), {status: answer.status, headers: {"content-type": answer.type ?? "application/json"}});
  };
  fn.calls = calls;
  return fn;
}

const INVENTORY = {lines: [{productId: "atorva-20", batch: "B1", expiry: "2028-01-01", packs: 40}], held: {"atorva-20": 2}, booked: ["2026-11-26T14:00"], version: 7};
const BOOKING = {service: "medicine_use_review", slotStart: "2026-11-26T14:30", topic: "other"};

test("reads, bookings, requests and dispensing go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url, options) => {
    if (url === "/pharmacy-linden/api/state") {
      return {status: 200, json: {ok: true, inventory: INVENTORY}};
    }
    if (url.endsWith("/counselling/bookings")) {
      return {status: 201, json: {ok: true, code: "LIN-K2Q7", version: 8}};
    }
    if (url.endsWith("/compounding/requests")) {
      return {status: 422, json: {ok: false, reason: "Not now.", field: "quantity"}};
    }
    if (url.endsWith("/prescriptions/WS-RX-7F3K/dispense")) {
      return {status: 200, json: {ok: true, rxCode: "WS-RX-7F3K", claim: {status: "sent"}}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveDispensaryStore("/pharmacy-linden/api/", new DispensaryStore(), fetchFn);
  assert.deepEqual(await store.snapshot(), INVENTORY);
  assert.equal(store.mode, "live");
  assert.equal(store.notice, "");
  assert.deepEqual(await store.book(BOOKING), {code: "LIN-K2Q7", version: 8});
  assert.deepEqual(fetchFn.calls[1].body, BOOKING);
  assert.deepEqual(await store.requestCompounding({formulaId: "amox-liquid-250", quantity: 1, neededBy: "2026-11-30", readyBy: "2026-11-26", priceCents: 1650}), {ok: false, reason: "Not now.", field: "quantity"});
  assert.deepEqual(fetchFn.calls[2].body, {formulaId: "amox-liquid-250", quantity: 1, neededBy: "2026-11-30", hasPrescription: true});
  const dispensed = await store.dispense("WS-RX-7F3K", "alderbrook-staff-demo");
  assert.equal(dispensed.claim.status, "sent");
  assert.equal(fetchFn.calls[3].headers["x-staff-code"], "alderbrook-staff-demo");
  // The server keeps bookings private.
  assert.equal(await store.booking("LIN-K2Q7"), null);
});

test("a write that gets no answer throws, so nobody retries it", async () => {
  const fallback = new DispensaryStore();
  const store = new LiveDispensaryStore("/pharmacy-linden/api", fallback, fakeFetch((url) => {
    if (url.endsWith("/state")) {
      return {status: 200, json: {ok: true, inventory: INVENTORY}};
    }
    throw new TypeError("network down");
  }));
  await store.snapshot();
  await assert.rejects(store.book(BOOKING), /network down/);
  assert.equal(fallback.data.bookings.length, 0);
});

test("when the server cannot be reached, the store uses the demo data and says so", async () => {
  const cases = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => ({status: 404, text: "<!doctype html>", type: "text/html"}),
    () => ({status: 502, json: {ok: false, reason: "Bad gateway"}}),
    () => ({status: 200, json: {ok: true}}),
  ];
  for (const handler of cases) {
    const fallback = new DispensaryStore();
    const store = new LiveDispensaryStore("/pharmacy-linden/api", fallback, fakeFetch(handler));
    const snapshot = await store.snapshot();
    assert.equal(store.mode, "demo");
    assert.deepEqual(snapshot.lines, LindenData.SEED_STOCK_LINES);
    assert.equal(store.notice, LiveDispensaryStore.DEMO_NOTICE);
    assert.match(store.dataSource, /demo data/);
    assert.match((await store.book(BOOKING)).code, /^LIN-/);
    assert.equal(fallback.data.bookings.length, 1);
    assert.equal((await store.dispense("WS-RX-7F3K", "x")).ok, false);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveDispensaryStore.canUse(), false);
  assert.ok(DispensaryStore.forPage() instanceof DispensaryStore);
  assert.ok(DispensaryStore.forBridge() instanceof DispensaryStore);
});
