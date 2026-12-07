// Checks LiveInsurerStore: the server when it answers, the demo data when it does not.
// Run: node --test "sites/insurer/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { ClaimDesk } from "../js/claim-desk.js";
import { InsurerStore, LiveInsurerStore } from "../js/insurer-store.js";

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

const LIVE = ClaimDesk.referenceData();
LIVE.plans.gold.monthlyPremiumCents = 24000;

test("reads and the staff desk go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url, options) => {
    if (url === "/insurer/api/state") {
      return {status: 200, json: {ok: true, reference: LIVE}};
    }
    if (url === "/insurer/api/staff/claims") {
      return options.headers["x-staff-code"] === "alderbrook-staff-demo"
        ? {status: 200, json: {ok: true, claims: [], preApprovals: [], inbox: []}}
        : {status: 401, json: {ok: false, reason: "That staff code is not right."}};
    }
    if (url === "/insurer/api/staff/pre-approvals/PA-26-0041/decide") {
      return {status: 200, json: {ok: true, preApproval: {id: "PA-26-0041", status: "approved"}, claims: []}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveInsurerStore("/insurer/api/", new InsurerStore(), fetchFn);
  assert.equal((await store.reference()).plans.gold.monthlyPremiumCents, 24000);
  assert.equal(store.mode, "live");
  assert.equal(store.notice, "");
  assert.equal((await store.staffQueue("alderbrook-staff-demo")).ok, true);
  assert.deepEqual(await store.staffQueue("nope"), {ok: false, reason: "That staff code is not right."});
  const decided = await store.decide("alderbrook-staff-demo", "PA-26-0041", "approved", "ok");
  assert.equal(decided.preApproval.status, "approved");
  assert.deepEqual(fetchFn.calls.at(-1).body, {decision: "approved", note: "ok"});
});

test("when the server cannot be reached, the store uses the demo data and says so", async () => {
  const cases = [
    () => {
      throw new TypeError("Failed to fetch");
    },
    () => ({status: 404, text: "<!doctype html>", type: "text/html"}),
    () => ({status: 502, json: {ok: false}}),
    () => ({status: 200, json: {ok: true}}),
  ];
  for (const handler of cases) {
    const store = new LiveInsurerStore("/insurer/api", new InsurerStore(), fakeFetch(handler));
    assert.deepEqual(await store.reference(), ClaimDesk.referenceData());
    assert.equal(store.mode, "demo");
    assert.equal(store.notice, LiveInsurerStore.DEMO_NOTICE);
    assert.match(store.dataSource, /demo data/);
    // The demo desk works in the browser with the demo code shown on the page.
    assert.equal((await store.staffQueue("alderbrook-staff-demo")).claims.length, 13);
  }
});

test("in Node there is no page, so the stores are the in-memory one", () => {
  assert.equal(LiveInsurerStore.canUse(), false);
  assert.ok(InsurerStore.forPage() instanceof InsurerStore);
  assert.ok(InsurerStore.forBridge() instanceof InsurerStore);
});

test("asking for a document sends askParty patient only, and a provider is never asked", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url === "/insurer/api/state") {
      return {status: 200, json: {ok: true, reference: LIVE}};
    }
    return {status: 201, json: {ok: true, request: {id: 7}}};
  });
  const store = new LiveInsurerStore("/insurer/api/", new InsurerStore(), fetchFn);
  await store.reference();
  const answer = await store.askDocument("alderbrook-staff-demo", "CLM-LAB-26-1104", "Please send the itemised bill.");
  assert.equal(answer.ok, true);
  const call = fetchFn.calls.at(-1);
  assert.equal(call.url, "/insurer/api/staff/claims/CLM-LAB-26-1104/doc-requests");
  assert.deepEqual(call.body, {askParty: "patient", text: "Please send the itemised bill."});
});
