// Checks LiveStockStore: the page's store when the centre's own server is reachable,
// and its fallback to the in-browser demo data when it is not.
// Run: node --test "sites/bloodbank/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { BloodData } from "../js/blood-data.js";
import { LiveStockStore, StockStore } from "../js/stock-store.js";

/**
 * A fake fetch that answers from a list of handlers and records the calls.
 *
 * :param handler: Called with (url, options); returns {status, json} or throws.
 * :return: The fetch function, with its calls in .calls.
 */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined});
    const answer = await handler(url, options);
    return new Response(answer.text ?? JSON.stringify(answer.json), {
      status: answer.status,
      headers: {"content-type": answer.type ?? "application/json"},
    });
  };
  fn.calls = calls;
  return fn;
}

const LIVE_STOCK = structuredClone(BloodData.SEED_STOCK);
LIVE_STOCK.red_cells["O-"] = 40;

const RECORD = {
  hospitalId: "alderbrook-general",
  requestReference: "AGH-2231",
  recipientGroup: "O-",
  unitGroup: "O-",
  component: "red_cells",
  units: 2,
  urgency: "urgent",
};

test("reads and reservations go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url, options) => {
    if (url === "/bloodbank/api/state") {
      return {status: 200, json: {ok: true, stock: LIVE_STOCK, version: 7, board: []}};
    }
    if (url === "/bloodbank/api/reservations" && options.method === "POST") {
      return {status: 201, json: {ok: true, code: "ABC-K2Q7", version: 8}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveStockStore("/bloodbank/api/", new StockStore(), fetchFn);
  const snapshot = await store.snapshot();
  assert.equal(store.mode, "live");
  assert.equal(snapshot.version, 7);
  assert.equal(snapshot.stock.red_cells["O-"], 40);
  assert.equal(store.notice, "");
  assert.equal(store.dataSource, "live stock from the centre's server");
  const stored = await store.reserve(RECORD, 7);
  assert.deepEqual(stored, {code: "ABC-K2Q7", version: 8});
  assert.deepEqual(fetchFn.calls[1].body, {...RECORD, expectedVersion: 7});
  // The server keeps reservations private.
  assert.equal(await store.reservation("ABC-K2Q7"), null);
});

test("a refusal from the server comes back as ok false", async () => {
  const fetchFn = fakeFetch((url) => url.endsWith("/state")
    ? {status: 200, json: {ok: true, stock: LIVE_STOCK, version: 3}}
    : {status: 409, json: {ok: false, reason: "The stock has changed since it was read.", field: "expectedVersion"}});
  const store = new LiveStockStore("/bloodbank/api", new StockStore(), fetchFn);
  await store.snapshot();
  const answer = await store.reserve(RECORD, 2);
  assert.deepEqual(answer, {ok: false, reason: "The stock has changed since it was read.", field: "expectedVersion"});
});

test("a reservation that gets no answer throws, so nobody retries it", async () => {
  let posts = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.endsWith("/state")) {
      return {status: 200, json: {ok: true, stock: LIVE_STOCK, version: 3}};
    }
    posts += 1;
    throw new TypeError("network down");
  });
  const fallback = new StockStore();
  const store = new LiveStockStore("/bloodbank/api", fallback, fetchFn);
  await store.snapshot();
  await assert.rejects(store.reserve(RECORD, 3), /network down/);
  assert.equal(posts, 1);
  // Nothing went to the in-browser store instead.
  assert.equal(fallback.data.reservations.length, 0);
  const server500 = new LiveStockStore("/bloodbank/api", new StockStore(), fakeFetch((url) => url.endsWith("/state")
    ? {status: 200, json: {ok: true, stock: LIVE_STOCK, version: 3}}
    : {status: 500, json: {ok: false, reason: "The centre's server had a problem."}}));
  await server500.snapshot();
  await assert.rejects(server500.reserve(RECORD, 3), /500/);
});

test("when the server cannot be reached, the store uses the demo data and says so", async () => {
  const cases = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => ({status: 404, text: "<!doctype html><p>Not found</p>", type: "text/html"}),
    () => ({status: 502, json: {ok: false, reason: "Bad gateway"}}),
    () => ({status: 200, json: {ok: true}}),
  ];
  for (const handler of cases) {
    const fallback = new StockStore();
    const store = new LiveStockStore("/bloodbank/api", fallback, fakeFetch(handler));
    const snapshot = await store.snapshot();
    assert.equal(store.mode, "demo");
    assert.deepEqual(snapshot, {stock: BloodData.SEED_STOCK, version: 0});
    assert.equal(store.notice, LiveStockStore.DEMO_NOTICE);
    assert.match(store.dataSource, /demo data/);
    // Reservations then stay in the browser, as the notice says.
    const stored = await store.reserve(RECORD, 0);
    assert.match(stored.code, /^ABC-/);
    assert.equal(fallback.data.reservations.length, 1);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveStockStore.canUse(), false);
  assert.ok(StockStore.forPage() instanceof StockStore);
  assert.ok(StockStore.forBridge() instanceof StockStore);
});
