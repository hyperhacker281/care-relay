// Checks LiveShopStore: the page's store when Harbourside's own server is reachable, and
// its fallback to the in-browser demo data when it is not.
// Run: node --test "sites/pharmacy-harbour/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { HarbourCatalogue } from "../js/harbour-catalogue.js";
import { LiveShopStore, ShopStore } from "../js/shop-store.js";

/**
 * :param handler: Called with (url, options); returns {status, json} or throws.
 * :return: A fake fetch, with its calls in .calls.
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

const SHOP = {stock: {"HS-2001": 70}, held: {"HS-2001": 2}, lockersInUse: {station: 3}, windowsBooked: {"2026-11-25@10-12": 1}, version: 5};
const RECORD = {items: [{sku: "HS-2001", packs: 2}], collection: "locker", lockerId: "station", totalCents: 258};

test("reads, orders and dispensing go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url === "/pharmacy-harbour/api/state") {
      return {status: 200, json: {ok: true, shop: SHOP}};
    }
    if (url.endsWith("/orders")) {
      return {status: 201, json: {ok: true, code: "HSC-K2Q7AB", pin: "4821", version: 6}};
    }
    return {status: 401, json: {ok: false, reason: "The staff code is not right."}};
  });
  const store = new LiveShopStore("/pharmacy-harbour/api/", new ShopStore(), fetchFn);
  assert.deepEqual(await store.snapshot(), SHOP);
  assert.deepEqual(await store.placeOrder(RECORD), {code: "HSC-K2Q7AB", pin: "4821", version: 6});
  // The server gets the items and the collection, never a total to trust.
  assert.deepEqual(fetchFn.calls[1].body, {items: RECORD.items, collection: "locker", lockerId: "station"});
  assert.equal((await store.dispense("WS-RX-7F3K", "wrong")).reason, "The staff code is not right.");
  assert.equal(await store.order("HSC-K2Q7AB"), null);
});

test("an order that gets no answer throws, so nobody retries it", async () => {
  const fallback = new ShopStore();
  const store = new LiveShopStore("/pharmacy-harbour/api", fallback, fakeFetch((url) => {
    if (url.endsWith("/state")) {
      return {status: 200, json: {ok: true, shop: SHOP}};
    }
    throw new TypeError("network down");
  }));
  await store.snapshot();
  await assert.rejects(store.placeOrder(RECORD), /network down/);
  assert.equal(fallback.data.orders.length, 0);
});

test("when the server cannot be reached, the store uses the demo data and says so", async () => {
  for (const handler of [() => {
    throw new TypeError("Failed to fetch");
  }, () => ({status: 502, json: {ok: false}}), () => ({status: 200, json: {ok: true}})]) {
    const fallback = new ShopStore();
    const store = new LiveShopStore("/pharmacy-harbour/api", fallback, fakeFetch(handler));
    assert.deepEqual((await store.snapshot()).stock, HarbourCatalogue.SEED_STOCK);
    assert.equal(store.mode, "demo");
    assert.equal(store.notice, LiveShopStore.DEMO_NOTICE);
    const placed = await store.placeOrder(RECORD);
    assert.match(placed.code, /^HSC-/);
    assert.match(placed.pin, /^\d{4}$/);
    assert.equal((await store.snapshot()).held["HS-2001"], 2);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveShopStore.canUse(), false);
  assert.ok(ShopStore.forPage() instanceof ShopStore);
  assert.ok(ShopStore.forBridge() instanceof ShopStore);
});
