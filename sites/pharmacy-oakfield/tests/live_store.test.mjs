// Checks LiveNightStore: the page's store when Oakfield's own server is reachable, and
// its fallback to the in-browser demo data when it is not.
// Run: node --test "sites/pharmacy-oakfield/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { OakfieldFormulary } from "../js/oakfield-formulary.js";
import { LiveNightStore, NightStore } from "../js/night-store.js";

/**
 * :param handler: Called with (url, options); returns {status, json} or throws.
 * :return: A fake fetch, with its calls in .calls.
 */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method, body: options.body ? JSON.parse(options.body) : undefined});
    const answer = await handler(url, options);
    return new Response(answer.text ?? JSON.stringify(answer.json), {status: answer.status, headers: {"content-type": answer.type ?? "application/json"}});
  };
  fn.calls = calls;
  return fn;
}

const STOCK = {onHand: {"OAK-SAL100": 12}, held: {"OAK-SAL100": 1}, version: 4};
const RECORD = {wardId: "agh-ward-4b", wardReference: "W4B-0193", lineCode: "OAK-SAL100", packs: 2, urgency: "stat"};

test("reads and couriers go to the server when it answers, in the action's shape", async () => {
  const fetchFn = fakeFetch((url) => url === "/pharmacy-oakfield/api/state"
    ? {status: 200, json: {ok: true, stock: STOCK}}
    : {status: 201, json: {ok: true, code: "OAK-C-K2Q7", version: 5}});
  const store = new LiveNightStore("/pharmacy-oakfield/api/", new NightStore(), fetchFn);
  assert.deepEqual(await store.snapshot(), STOCK);
  assert.deepEqual(await store.dispatchCourier(RECORD, 4), {code: "OAK-C-K2Q7", version: 5});
  assert.deepEqual(fetchFn.calls[1].body, {wardId: "agh-ward-4b", wardReference: "W4B-0193", code: "OAK-SAL100", packs: 2, urgency: "stat", expectedVersion: 4});
  assert.equal(await store.courier("OAK-C-K2Q7"), null);
});

test("a courier that gets no answer throws, so nobody retries it", async () => {
  const fallback = new NightStore();
  const store = new LiveNightStore("/pharmacy-oakfield/api", fallback, fakeFetch((url) => {
    if (url.endsWith("/state")) {
      return {status: 200, json: {ok: true, stock: STOCK}};
    }
    throw new TypeError("network down");
  }));
  await store.snapshot();
  await assert.rejects(store.dispatchCourier(RECORD, 4), /network down/);
  assert.equal(fallback.data.couriers.length, 0);
});

test("when the server cannot be reached, the store uses the demo data and says so", async () => {
  for (const handler of [() => {
    throw new TypeError("Failed to fetch");
  }, () => ({status: 502, json: {ok: false}}), () => ({status: 200, json: {ok: true}})]) {
    const fallback = new NightStore();
    const store = new LiveNightStore("/pharmacy-oakfield/api", fallback, fakeFetch(handler));
    assert.deepEqual((await store.snapshot()).onHand, OakfieldFormulary.SEED_ON_HAND);
    assert.equal(store.mode, "demo");
    assert.equal(store.notice, LiveNightStore.DEMO_NOTICE);
    assert.match((await store.dispatchCourier(RECORD, 0)).code, /^OAK-C-/);
    assert.equal((await store.snapshot()).onHand["OAK-SAL100"], OakfieldFormulary.SEED_ON_HAND["OAK-SAL100"] - 2);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveNightStore.canUse(), false);
  assert.ok(NightStore.forPage() instanceof NightStore);
  assert.ok(NightStore.forBridge() instanceof NightStore);
});
