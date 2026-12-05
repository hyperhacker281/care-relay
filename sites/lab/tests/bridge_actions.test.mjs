// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/lab/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";

// The page's actions need a page; the bridge's must not.
globalThis.document = StubDocument.fromHtml(LiveTools.addTo(await readFile(new URL("../index.html", import.meta.url), "utf8")), "http://localhost:8080/");
globalThis.Option = StubOption;
const { LabRules } = await import("../js/lab-rules.js");
LabRules.now = () => new Date(2026, 10, 24, 9, 0, 0);
const { registerActions: registerPage } = await import("../site-actions.js");
const { registerActions: registerBridge } = await import("../bridge/bridge-actions.js");
const { App } = await import("../js/app.js");
await App.page.ready;

async function definitions(register) {
  const list = [];
  await register({register: list.push.bind(list)});
  return new Map(list.map((definition) => [definition.name, definition]));
}

test("the bridge shares the reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_lab_state", "get_test_info", "find_tests", "earliest_slots", "slots_on_date", "check_slot", "hold_slot"]);
  for (const [name, shared] of bridge) {
    if (name === "hold_slot") {
      continue;
    }
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
  }
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.actions.agentTools.filter((name) => name !== "get_desk_case"), [...bridge.keys()], "Everything but the desk case (staff only, page only) is shared.");
});

test("the shared reads give the same answers as the page's, without the page's own panels", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const {slotSearchOnThisPage, testShownInGuide, ...publicState} = await page.get("get_lab_state").execute({});
  assert.deepEqual(await bridge.get("get_lab_state").execute({}), publicState);
  assert.equal(bridge.has("find_slots"), false, "The v1 find_slots tool is still shared.");
  assert.deepEqual(await bridge.get("get_test_info").execute({testCode: "LAB-HBA1C"}), await page.get("get_test_info").execute({testCode: "LAB-HBA1C"}));
});

// Agent mesh: the hold changes something, so it is shared only with the verified relations,
// and the bridge re-checks the caller with the registry before it acts.
test("hold_slot is shared only with its verified relations, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const callers = ["https://clinic.care.example.invalid", "https://hospital.care.example.invalid"];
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
  assert.match(verified.reason, /^Holding a slot needs the lab's live server/);
});
