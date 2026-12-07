// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/hospital/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";

// The page's actions need a page; the bridge's must not.
globalThis.document = StubDocument.fromHtml(LiveTools.addTo(await readFile(new URL("../index.html", import.meta.url), "utf8")), "http://localhost:8080/");
globalThis.Option = StubOption;
const { registerActions: registerPage } = await import("../site-actions.js");
const { registerActions: registerBridge } = await import("../bridge/bridge-actions.js");
const { App } = await import("../js/app.js");
await App.page.ready;

/**
 * :param register: An actions module's registerActions.
 * :return: A promise of a map of name to definition.
 */
async function definitions(register) {
  const list = [];
  await register({register: list.push.bind(list)});
  return new Map(list.map((definition) => [definition.name, definition]));
}

test("the bridge shares the six reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_hospital_state", "get_amenities", "find_care", "list_free_times", "get_wards", "hold_slot"]);
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  for (const [name, shared] of bridge) {
    if (name === "hold_slot") {
      continue;
    }
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
    assert.ok(manifest.actions.agentTools.includes(name));
  }
});

test("the shared reads give the same answers as the page's", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual(await bridge.get("get_hospital_state").execute({}), await page.get("get_hospital_state").execute({}));
  assert.deepEqual(await bridge.get("get_amenities").execute({}), await page.get("get_amenities").execute({}));
  assert.equal(bridge.has("find_slots"), false, "The v1 find_slots tool is still shared.");
});

test("the v2 reads work on demo data: who treats a knee injury, earliest free times, wards", async () => {
  const bridge = await definitions(registerBridge);
  const care = await bridge.get("find_care").execute({condition: "knee injury"});
  assert.equal(care.specialities[0].code, "orthopaedics");
  const times = await bridge.get("list_free_times").execute({speciality: "cardiology"});
  assert.ok(times.doctors.every((doctor) => doctor.speciality === "cardiology") && times.doctors[0].slots.length > 0);
  const wards = await bridge.get("get_wards").execute({});
  assert.equal(wards.wards.find((ward) => ward.id === "icu").bookable, false);
});

// Agent mesh: the hold changes something, so it is shared only with the verified relations,
// and the bridge re-checks the caller with the registry before it acts.
test("hold_slot is shared only with its verified relations, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const callers = ["https://carerelay-clinic.vercel.app", "https://carerelay-lab.vercel.app"];
  const answers = {[callers[0]]: {verified: true, provider: {status: "verified"}}, [callers[1]]: {verified: false, provider: {status: "suspended"}}};
  PartnerGate.cache.clear();
  PartnerGate.fetchFn = async (url) => ({ok: true, status: 200, json: async () => answers[new URL(url).searchParams.get("origin")] || {verified: false, provider: null}});
  const hold = (await definitions(registerBridge)).get("hold_slot");
  assert.equal(hold.effect, "write");
  assert.equal(hold.availability, "bridge");
  assert.deepEqual(hold.callerOrigins, callers);
  assert.ok(!(await definitions(registerPage)).has("hold_slot"), "Only the bridge shares hold_slot.");
  const args = {slotId: "slot-1", date: "2026-11-26", ref: "REF-AB12CD"};
  const outsider = await hold.execute(args, {callerOrigin: "https://rogue.example"});
  assert.equal(outsider.ok, false);
  assert.match(outsider.reason, /^Only the verified partner organisations/);
  const suspended = await hold.execute(args, {callerOrigin: callers[1]});
  assert.match(suspended.reason, /^Blocked: suspended by Alderbrook Care Registry\. Nothing was held\.$/);
  // A verified relation reaches the store; in Node it is the demo store, which holds nothing.
  const verified = await hold.execute(args, {callerOrigin: callers[0]});
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /^Holding a slot needs the hospital's live server/);
});
