// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/insurer/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";

globalThis.document = StubDocument.fromHtml(LiveTools.addTo(await readFile(new URL("../index.html", import.meta.url), "utf8")), "http://localhost:8080/");
globalThis.Option = StubOption;
const { registerActions: registerPage } = await import("../site-actions.js");
const { registerActions: registerBridge } = await import("../bridge/bridge-actions.js");
const { App } = await import("../js/app.js");
await App.page.ready;

async function definitions(register) {
  const list = [];
  await register({register: list.push.bind(list)});
  return new Map(list.map((definition) => [definition.name, definition]));
}

test("the bridge shares the three reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_insurer_state", "estimate_coverage", "coverage_rules"]);
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  for (const [name, shared] of bridge) {
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
    assert.ok(manifest.actions.agentTools.includes(name));
  }
});

test("the shared reads give the same answers as the page's, with no member data", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const {latestEstimateOnThisPage, ...publicState} = await page.get("get_insurer_state").execute({});
  const shared = await bridge.get("get_insurer_state").execute({});
  assert.deepEqual(shared, publicState);
  const args = {plan: "gold", serviceCode: "ADMIT-DAY", quantity: 3, emergency: true};
  assert.deepEqual(await bridge.get("estimate_coverage").execute(args), await page.get("estimate_coverage").execute(args));
  assert.ok(!JSON.stringify(shared).includes("MHM-55"));
});

// Agent mesh: coverage_rules is a non-personal read every site may use.
test("coverage_rules gives covered %, pre-approval and documents per code, the same on the page and the bridge", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const args = {plan: "silver", serviceCodes: ["LAB-MRI-KNEE", "ADMIT-DAY", "GP-VISIT"]};
  const shared = await bridge.get("coverage_rules").execute(args);
  assert.deepEqual(shared, await page.get("coverage_rules").execute(args));
  assert.equal(shared.ok, true);
  const [mri, admit, gp] = shared.rules;
  assert.equal(mri.coveredPct, 80);
  assert.equal(mri.needsPreApproval, "yes");
  assert.ok(mri.documentsRequired.includes("Pre-approval reference"));
  assert.equal(admit.needsPreApproval, "yes, unless an emergency");
  assert.ok(admit.documentsRequired.includes("Discharge summary"));
  assert.equal(gp.fixedFee, "€15.00");
  assert.equal(gp.needsPreApproval, "no");
  assert.equal((await bridge.get("coverage_rules").execute({plan: "basic"})).rules.length, 12);
  assert.ok(!JSON.stringify(shared).includes("CR-10"));
});
