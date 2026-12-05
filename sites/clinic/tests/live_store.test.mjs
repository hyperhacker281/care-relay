// Checks LiveClinicStore: the page's store when the clinic's own server is reachable,
// and its fallback to the in-browser demo data when it is not.
// Run: node --test "sites/clinic/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { ClinicRules } from "../js/clinic-rules.js";
import { ClinicStore, LiveClinicStore } from "../js/clinic-store.js";

ClinicRules.now = () => new Date("2026-11-24T10:00:00Z");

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

const LIVE_STATE = {...ClinicRules.publicState("server"), ok: true};

test("reads and staff calls go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url, options) => {
    if (url === "/clinic/api/state") {
      return {status: 200, json: LIVE_STATE};
    }
    if (url.startsWith("/clinic/api/slots?")) {
      return {status: 200, json: {ok: true, date: "2026-11-25", count: 0, slots: []}};
    }
    if (url === "/clinic/api/staff/overview") {
      return options.headers["x-staff-code"] === "right" ? {status: 200, json: {ok: true, visits: []}} : {status: 401, json: {ok: false, reason: "That staff code is not right."}};
    }
    if (url === "/clinic/api/visits/WS-V-3H8T/complete") {
      return {status: 200, json: {ok: true, visit: {id: "WS-V-3H8T"}, claim: null}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveClinicStore("/clinic/api/", new ClinicStore(), fetchFn);
  const state = await store.state();
  assert.equal(store.mode, "live");
  assert.equal(state.dataSource, "live data from the clinic's server");
  assert.equal(store.notice, "");
  const slots = await store.findSlots({date: "2026-11-25", type: "video", doctorId: "dr-okafor"});
  assert.equal(slots.count, 0);
  assert.equal(fetchFn.calls[1].url, "/clinic/api/slots?date=2026-11-25&type=video&doctor=dr-okafor");
  assert.deepEqual(await store.staffOverview("wrong"), {ok: false, reason: "That staff code is not right."});
  assert.equal((await store.staffOverview("right")).ok, true);
  assert.equal((await store.completeVisit("right", "WS-V-3H8T", "")).ok, true);
  assert.deepEqual(fetchFn.calls.at(-1).body, {});
});

test("a server refusal of a slot search comes back as ok false", async () => {
  const fetchFn = fakeFetch((url) => url.endsWith("/state")
    ? {status: 200, json: LIVE_STATE}
    : {status: 422, json: {ok: false, reason: "Give the date as YYYY-MM-DD, such as 2026-12-02.", field: "date"}});
  const store = new LiveClinicStore("/clinic/api", new ClinicStore(), fetchFn);
  await store.state();
  assert.equal((await store.findSlots({date: "x"})).field, "date");
  assert.equal(store.mode, "live");
});

test("completing a visit that gets no answer throws, so nobody retries it", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url.endsWith("/state")) {
      return {status: 200, json: LIVE_STATE};
    }
    throw new TypeError("network down");
  });
  const fallback = new ClinicStore();
  const store = new LiveClinicStore("/clinic/api", fallback, fetchFn);
  await store.state();
  await assert.rejects(store.completeVisit("right", "WS-V-3H8T", ""), /network down/);
  assert.equal(fallback.data.visits.find((visit) => visit.id === "WS-V-3H8T").status, "booked");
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
    const store = new LiveClinicStore("/clinic/api", new ClinicStore(), fakeFetch(handler));
    const state = await store.state();
    assert.equal(store.mode, "demo");
    assert.match(state.dataSource, /demo data/);
    assert.equal(store.notice, LiveClinicStore.DEMO_NOTICE);
    assert.equal((await store.findSlots({date: "2026-11-25"})).count, 46);
    assert.match((await store.retryMessage("x", 1)).reason, /Demo data/);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveClinicStore.canUse(), false);
  assert.ok(ClinicStore.forPage() instanceof ClinicStore);
  assert.ok(ClinicStore.forBridge() instanceof ClinicStore);
});
