// Checks LiveLabStore: the page's store when the lab's own server is reachable, and its
// fallback to the in-browser demo data when it is not.
// Run: node --test "sites/lab/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { LabRules } from "../js/lab-rules.js";
import { LabStore, LiveLabStore } from "../js/lab-store.js";

LabRules.now = () => new Date(2026, 10, 24, 9, 0, 0);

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

const SEARCH = {testCode: "LAB-LIPID", date: "2026-11-25", place: "home", areaId: "north"};

test("slot searches and staff calls go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url === "/lab/api/state") {
      return {status: 200, json: {ok: true, tests: []}};
    }
    if (url.startsWith("/lab/api/slots?")) {
      return {status: 200, json: {ok: true, slots: [{slotId: "home.north.2026-11-25.0900"}], dataSource: "live slots from the lab's server"}};
    }
    if (url === "/lab/api/staff/overview") {
      return {status: 401, json: {ok: false, reason: "The staff code is not right."}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveLabStore("/lab/api/", new LabStore(), fetchFn);
  const answer = await store.findSlots(SEARCH);
  assert.equal(store.mode, "live");
  assert.equal(store.notice, "");
  assert.equal(answer.slots.length, 1);
  assert.equal(fetchFn.calls[1].url, "/lab/api/slots?test=LAB-LIPID&date=2026-11-25&home=1&area=north");
  const staff = await store.staff("GET", "staff/overview", undefined, "wrong");
  assert.deepEqual(staff, {ok: false, reason: "The staff code is not right."});
  assert.equal(fetchFn.calls[2].headers["x-staff-code"], "wrong");
});

test("a refusal from the server comes back as ok false", async () => {
  const store = new LiveLabStore("/lab/api", new LabStore(), fakeFetch((url) => url.endsWith("/state")
    ? {status: 200, json: {ok: true, tests: {}}}
    : {status: 422, json: {ok: false, reason: "No.", field: "date"}}));
  assert.deepEqual(await store.findSlots(SEARCH), {ok: false, reason: "No.", field: "date"});
});

test("when the server cannot be reached, the store uses demo data and says so", async () => {
  const cases = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => ({status: 404, text: "<!doctype html><p>Not found</p>", type: "text/html"}),
    () => ({status: 502, json: {ok: false, reason: "Bad gateway"}}),
    () => ({status: 200, json: {ok: true}}),
  ];
  for (const handler of cases) {
    const store = new LiveLabStore("/lab/api", new LabStore(), fakeFetch(handler));
    const answer = await store.findSlots(SEARCH);
    assert.equal(store.mode, "demo");
    assert.equal(store.notice, LiveLabStore.DEMO_NOTICE);
    assert.match(answer.dataSource, /demo data/);
    assert.deepEqual(answer.slots.map((slot) => slot.time), ["07:00", "09:00"]);
    assert.match((await store.staff("GET", "staff/overview", undefined, "x")).reason, /needs the lab's server/);
  }
});

test("in Node there is no page, so the page and bridge stores are the in-browser store", () => {
  assert.equal(LiveLabStore.canUse(), false);
  assert.ok(LabStore.forPage() instanceof LabStore);
  assert.ok(LabStore.forBridge() instanceof LabStore);
});
