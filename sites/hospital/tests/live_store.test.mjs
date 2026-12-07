// Checks LiveHospitalStore: the page's store when the hospital's own server answers,
// and its fallback to the seed data, with a note, when it does not.
// Run: node --test "sites/hospital/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { HospitalRules } from "../js/hospital-rules.js";
import { HospitalStore, LiveHospitalStore } from "../js/hospital-store.js";

/**
 * :param handler: Called with (url, options); returns {status, json} or throws.
 * :return: A fake fetch with its calls in .calls.
 */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method, headers: options.headers});
    const answer = await handler(url, options);
    return new Response(answer.text ?? JSON.stringify(answer.json), {
      status: answer.status,
      headers: {"content-type": answer.type ?? "application/json"},
    });
  };
  fn.calls = calls;
  return fn;
}

const LIVE = HospitalRules.publicState(HospitalRules.seedSnapshot());
LIVE.er.waitMinutes = 95;

test("reads and slot searches go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url === "/hospital/api/state") {
      return {status: 200, json: {ok: true, ...LIVE}};
    }
    if (url.startsWith("/hospital/api/slots?")) {
      return url.includes("date=2020")
        ? {status: 422, json: {ok: false, reason: "That date has passed.", field: "date"}}
        : {status: 200, json: {ok: true, slots: [], count: 0}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveHospitalStore("/hospital/api/", new HospitalStore(), fetchFn);
  assert.equal((await store.state()).er.waitMinutes, 95);
  assert.equal(store.mode, "live");
  assert.equal(store.notice, "");
  assert.equal((await store.findSlots({department: "cardiology", language: "Polish"})).ok, true);
  assert.equal(fetchFn.calls.at(-1).url, "/hospital/api/slots?department=cardiology&language=Polish");
  assert.deepEqual(await store.findSlots({department: "cardiology", date: "2020-01-01"}), {ok: false, reason: "That date has passed.", field: "date"});
  const refused = await store.staff("code", "GET", "staff/overview");
  assert.equal(refused.ok, false);
  assert.equal(fetchFn.calls.at(-1).headers["x-staff-code"], "code");
});

test("an unreachable server falls back to the seed, with a note, and no staff view", async () => {
  const fetchFn = fakeFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  const store = new LiveHospitalStore("/hospital/api", new HospitalStore(), fetchFn);
  const state = await store.state();
  assert.equal(state.er.waitMinutes, 45);
  assert.equal(store.mode, "demo");
  assert.match(store.notice, /Live data unavailable, showing demo data/);
  assert.match(store.dataSource, /could not be reached/);
  assert.equal((await store.findSlots({department: "oncology"})).ok, true);
  assert.match((await store.staff("code", "GET", "staff/overview")).reason, /needs the hospital's server/);
  // After the first failure, reads stay on the seed for the visit.
  assert.equal(fetchFn.calls.length, 1);
});

test("an answer without JSON counts as unreachable", async () => {
  const store = new LiveHospitalStore("/hospital/api", new HospitalStore(), fakeFetch(() => ({status: 200, text: "<html>", type: "text/html"})));
  await store.state();
  assert.equal(store.mode, "demo");
});
