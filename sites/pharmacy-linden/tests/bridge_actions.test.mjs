// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/pharmacy-linden/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";
import { LindenClock } from "../js/linden-clock.js";

LindenClock.fixed = "2026-11-24T09:00:00Z";
// The page's actions need a page; the bridge's must not.
globalThis.document = StubDocument.fromHtml(LiveTools.addTo(await readFile(new URL("../index.html", import.meta.url), "utf8")), "http://localhost:8080/");
globalThis.Option = StubOption;
const { registerActions: registerPage } = await import("../site-actions.js");
const { registerActions: registerBridge } = await import("../bridge/bridge-actions.js");
const { App } = await import("../js/app.js");
await App.page.ready;

/**
 * Collect the definitions an actions module registers, by name.
 *
 * :param register: The module's registerActions.
 * :return: A promise of a map of name to definition.
 */
async function definitions(register) {
  const list = [];
  await register({register: list.push.bind(list)});
  return new Map(list.map((definition) => [definition.name, definition]));
}

test("the bridge shares the three reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_pharmacy_state", "find_medicine", "check_list", "hold_items"]);
  for (const [name, shared] of bridge) {
    if (name === "hold_items") {
      continue;
    }
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
  }
  // Bookings and compounding requests stay on this site's own page.
  assert.equal(bridge.has("book_pharmacist_appointment"), false);
  assert.equal(bridge.has("request_compounding"), false);
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  for (const name of bridge.keys()) {
    assert.ok(manifest.actions.agentTools.includes(name));
  }
});

test("the shared reads give the same answers as the page's, without the page's own bookings", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  await page.get("book_pharmacist_appointment").execute({service: "counselling", slotStart: "2026-11-25T10:00", topic: "other"});
  const pageState = await page.get("get_pharmacy_state").execute({});
  const sharedState = await bridge.get("get_pharmacy_state").execute({});
  const {latestOnThisPage, ...publicState} = pageState;
  assert.ok(latestOnThisPage.booking.code.startsWith("LIN-"));
  // The bridge runs on a fresh store: the page's booked slot is open there.
  assert.equal(sharedState.openSlots.counselling[0].slotStart, "2026-11-25T10:00");
  assert.deepEqual({...sharedState, openSlots: null, version: 0}, {...publicState, openSlots: null, version: 0});
  for (const query of ["atorvastatin 20 mg", "amoxicillin suspension", "epipen"]) {
    assert.deepEqual(await bridge.get("find_medicine").execute({query: query}), await page.get("find_medicine").execute({query: query}));
  }
  assert.ok(!JSON.stringify(sharedState).includes("LIN-"));
});

// Agent mesh: a hold changes stock, so it is shared only with the verified clinic and
// hospital, and the bridge re-checks the caller with the registry before it acts.
test("hold_items is shared only with the clinic and the hospital, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const answers = {
    "https://clinic.care.example.invalid": {verified: true, provider: {status: "verified"}},
    "https://hospital.care.example.invalid": {verified: false, provider: {status: "suspended"}},
  };
  PartnerGate.cache.clear();
  PartnerGate.fetchFn = async (url) => ({ok: true, status: 200, json: async () => answers[new URL(url).searchParams.get("origin")] || {verified: false, provider: null}});
  const bridge = await definitions(registerBridge);
  const hold = bridge.get("hold_items");
  assert.equal(hold.effect, "write");
  assert.equal(hold.availability, "bridge");
  assert.deepEqual(hold.callerOrigins, ["https://clinic.care.example.invalid", "https://hospital.care.example.invalid"]);
  assert.deepEqual(bridge.get("check_list").callerOrigins, ["*"]);
  assert.ok(!(await definitions(registerPage)).has("hold_items"), "Only the bridge shares hold_items.");
  const args = {items: [{name: "Amlodipine", strength: "5 mg", qty: 28}], ref: "REF-AB12CD"};
  const outsider = await hold.execute(args, {callerOrigin: "https://pharmacy-rogue.care.example.invalid"});
  assert.equal(outsider.ok, false);
  assert.match(outsider.reason, /^Only the verified partner organisations/);
  const suspended = await hold.execute(args, {callerOrigin: "https://hospital.care.example.invalid"});
  assert.match(suspended.reason, /^Blocked: suspended by Alderbrook Care Registry\. Nothing was held\.$/);
  // A verified relation reaches the server; in Node there is none, so nothing is held.
  const verified = await hold.execute(args, {callerOrigin: "https://clinic.care.example.invalid"});
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /^Holding medicines needs Linden Pharmacy's live server/);
});

