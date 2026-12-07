// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/donors/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { LiveTools } from "./live_tools.mjs";
import { StubOption } from "./stub_option.mjs";

globalThis.document = StubDocument.fromHtml(LiveTools.addTo(await readFile(new URL("../index.html", import.meta.url), "utf8")), "http://localhost:8080/");
globalThis.Option = StubOption;
const { EligibilityRules } = await import("../js/eligibility-rules.js");
EligibilityRules.now = () => Date.parse("2026-11-24T10:00:00Z");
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
  assert.deepEqual([...bridge.keys()], ["get_circle_state", "check_eligibility", "find_sessions", "post_request"]);
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  for (const [name, shared] of bridge) {
    if (name === "post_request") {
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

test("the shared reads give the page's answers, without the page's own sign-up", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  const {latestSignupOnThisPage, ...publicState} = await page.get("get_circle_state").execute({});
  assert.deepEqual(await bridge.get("get_circle_state").execute({}), publicState);
  const args = {age: 30, weightBracket: "50kg_or_more", lastDonationDate: "2026-11-01"};
  assert.deepEqual(await bridge.get("check_eligibility").execute(args), await page.get("check_eligibility").execute(args));
  const sessions = {area: "riverside"};
  assert.deepEqual(await bridge.get("find_sessions").execute(sessions), await page.get("find_sessions").execute(sessions));
});

// Agent mesh: a request invites volunteers, so it is shared only with the verified hospital
// and clinic, and the bridge re-checks the caller with the registry before it acts.
test("post_request is shared only with the hospital and the clinic, and refuses any other or unverified caller", async () => {
  const { PartnerGate } = await import("../js/partner-gate.js");
  const answers = {
    "https://carerelay-hospital.vercel.app": {verified: true, provider: {status: "verified"}},
    "https://carerelay-clinic.vercel.app": {verified: false, provider: {status: "suspended"}},
  };
  PartnerGate.cache.clear();
  PartnerGate.fetchFn = async (url) => ({ok: true, status: 200, json: async () => answers[new URL(url).searchParams.get("origin")] || {verified: false, provider: null}});
  const post = (await definitions(registerBridge)).get("post_request");
  assert.equal(post.effect, "write");
  assert.equal(post.availability, "bridge");
  assert.deepEqual(post.callerOrigins, ["https://carerelay-hospital.vercel.app", "https://carerelay-clinic.vercel.app"]);
  assert.ok(!(await definitions(registerPage)).has("post_request"), "Only the bridge shares post_request.");
  const args = {group: "O-", units: 2, area: "Riverside", neededBy: "2026-11-26", urgency: "urgent", ref: "REF-AB12CD"};
  const outsider = await post.execute(args, {callerOrigin: "https://carerelay-bloodbank.vercel.app"});
  assert.equal(outsider.ok, false);
  assert.match(outsider.reason, /^Only the verified partner organisations/);
  const suspended = await post.execute(args, {callerOrigin: "https://carerelay-clinic.vercel.app"});
  assert.equal(suspended.reason, "Blocked: suspended by Alderbrook Care Registry. Nothing was posted.");
  // A verified relation reaches the store; in Node it is the demo store, which keeps nothing.
  const verified = await post.execute(args, {callerOrigin: "https://carerelay-hospital.vercel.app"});
  assert.equal(verified.ok, false);
  assert.match(verified.reason, /^The circle's server cannot be reached/);
});
