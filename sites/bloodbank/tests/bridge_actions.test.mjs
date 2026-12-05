// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/bloodbank/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";

// The page's actions need a page; the bridge's must not.
globalThis.document = StubDocument.fromHtml(await readFile(new URL("../index.html", import.meta.url), "utf8"), "http://localhost:8080/");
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

test("the bridge shares the two reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_centre_state", "check_availability", "reserve_units"]);
  for (const [name, shared] of bridge) {
    if (name === "reserve_units") {
      continue;
    }
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
  }
  // The page's staff reservation stays on the page; partners get the mesh one (below).
  assert.notDeepEqual(bridge.get("reserve_units").inputSchema, page.get("reserve_units").inputSchema);
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  for (const name of bridge.keys()) {
    assert.ok(manifest.actions.agentTools.includes(name));
  }
});

test("the shared reads give the same answers as the page's, without the page's own reservation", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const pageState = await page.get("get_centre_state").execute({});
  const sharedState = await bridge.get("get_centre_state").execute({});
  const {latestReservationOnThisPage, ...publicState} = pageState;
  assert.deepEqual(sharedState, publicState);
  const args = {recipientGroup: "AB+", component: "platelets", units: 2, urgency: "emergency"};
  assert.deepEqual(await bridge.get("check_availability").execute(args), await page.get("check_availability").execute(args));
  // Nothing in the shared state names a hospital's request or a patient.
  assert.ok(!JSON.stringify(sharedState).includes("AGH-"));
});

// Agent mesh: a reservation changes stock, so it is shared only with the verified hospital
// and clinic, and the bridge re-checks the caller with the registry before it acts.
test("reserve_units is shared only with the hospital and the clinic, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const answers = {
    "https://hospital.care.example.invalid": {verified: true, provider: {status: "verified"}},
    "https://clinic.care.example.invalid": {verified: false, provider: {status: "suspended"}},
  };
  PartnerGate.cache.clear();
  PartnerGate.fetchFn = async (url) => ({ok: true, status: 200, json: async () => answers[new URL(url).searchParams.get("origin")] || {verified: false, provider: null}});
  const reserve = (await definitions(registerBridge)).get("reserve_units");
  assert.equal(reserve.availability, "bridge");
  assert.deepEqual(reserve.callerOrigins, ["https://hospital.care.example.invalid", "https://clinic.care.example.invalid"]);
  assert.ok(!("hospitalId" in reserve.inputSchema.properties), "The caller's origin decides the site, not the request.");
  const args = {recipientGroup: "O+", unitGroup: "O+", component: "red_cells", units: 1, urgency: "urgent", ref: "REF-AB12CD"};
  const outsider = await reserve.execute(args, {callerOrigin: "https://donors.care.example.invalid"});
  assert.equal(outsider.ok, false);
  assert.match(outsider.reason, /^Only the verified partner organisations/);
  const suspended = await reserve.execute(args, {callerOrigin: "https://clinic.care.example.invalid"});
  assert.equal(suspended.reason, "Blocked: suspended by Alderbrook Care Registry. Nothing was reserved.");
  const patientId = await reserve.execute({...args, ref: "CR-1001"}, {callerOrigin: "https://hospital.care.example.invalid"});
  assert.equal(patientId.ok, false);
  // A verified relation reaches the store; in Node it is the demo store, which reserves nothing.
  const verified = await reserve.execute(args, {callerOrigin: "https://hospital.care.example.invalid"});
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /^Reserving for a partner needs the centre's live server/);
});
