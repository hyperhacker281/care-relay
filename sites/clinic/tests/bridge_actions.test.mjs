// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/clinic/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";

const { ClinicRules } = await import("../js/clinic-rules.js");
ClinicRules.now = () => new Date("2026-11-24T10:00:00Z");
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

test("the bridge shares the reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_clinic_state", "find_care", "list_doctors", "earliest_slots", "slots_on_date", "check_time", "hold_slot"]);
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

test("the shared reads give the same answers as the page's, with no patient record", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const state = await bridge.get("get_clinic_state").execute({});
  assert.deepEqual(state, await page.get("get_clinic_state").execute({}));
  assert.equal(bridge.has("find_slots"), false, "The v1 find_slots tool is still shared.");
  assert.ok(!JSON.stringify(state).includes("CR-10"));
  for (const [name, args] of [["find_care", {condition: "eczema"}], ["list_doctors", {speciality: "respiratory"}], ["earliest_slots", {speciality: "dermatology"}]]) {
    const answer = await bridge.get(name).execute(args);
    assert.equal(answer.ok, true, name);
    assert.deepEqual(answer, await page.get(name).execute(args), name);
    assert.ok(!JSON.stringify(answer).includes("CR-10"));
  }
});

// Agent mesh: the hold changes something, so it is shared only with the verified relations,
// and the bridge re-checks the caller with the registry before it acts.
test("hold_slot is shared only with the hospital and the lab, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const answers = {
    "https://hospital.care.example.invalid": {verified: true, provider: {status: "verified"}},
    "https://lab.care.example.invalid": {verified: false, provider: {status: "suspended"}},
  };
  PartnerGate.cache.clear();
  PartnerGate.fetchFn = async (url) => ({ok: true, status: 200, json: async () => answers[new URL(url).searchParams.get("origin")] || {verified: false, provider: null}});
  const hold = (await definitions(registerBridge)).get("hold_slot");
  assert.equal(hold.effect, "write");
  assert.equal(hold.availability, "bridge");
  assert.deepEqual(hold.callerOrigins, ["https://hospital.care.example.invalid", "https://lab.care.example.invalid"]);
  assert.ok(!(await definitions(registerPage)).has("hold_slot"), "Only the bridge shares hold_slot.");
  const args = {slotId: "dr-osei-2026-11-26-0900", date: "2026-11-26", ref: "REF-AB12CD"};
  const outsider = await hold.execute(args, {callerOrigin: "https://rogue.example"});
  assert.equal(outsider.ok, false);
  assert.match(outsider.reason, /^Only the verified partner organisations/);
  const suspended = await hold.execute(args, {callerOrigin: "https://lab.care.example.invalid"});
  assert.match(suspended.reason, /^Blocked: suspended by Alderbrook Care Registry\. Nothing was held\.$/);
  // A verified relation reaches the store; in Node it is the demo store, which holds nothing.
  const verified = await hold.execute(args, {callerOrigin: "https://hospital.care.example.invalid"});
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /^Holding a slot needs the clinic's live server/);
});
