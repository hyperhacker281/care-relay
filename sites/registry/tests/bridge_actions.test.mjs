// Checks the reads the bridge shares with other agent sites.
// Run: node --test "sites/registry/tests/*.test.mjs"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";

globalThis.document = StubDocument.fromHtml(await readFile(new URL("../index.html", import.meta.url), "utf8"), "http://localhost:8080/");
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

test("the bridge shares all three reads, with the page's names and input, with every site", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  assert.deepEqual([...bridge.keys()], ["get_registry_state", "find_providers", "verify_origin"]);
  for (const [name, shared] of bridge) {
    assert.equal(shared.effect, "read");
    assert.equal(shared.availability, "bridge");
    assert.deepEqual(shared.callerOrigins, ["*"]);
    assert.equal(shared.description, page.get(name).description);
    assert.deepEqual(shared.inputSchema, page.get(name).inputSchema);
  }
  const manifest = JSON.parse(await readFile(new URL("../agent-manifest.json", import.meta.url), "utf8"));
  assert.deepEqual([...bridge.keys()], manifest.actions.agentTools);
  const generated = JSON.parse(await readFile(new URL("../bridge/agent-manifest.json", import.meta.url), "utf8"));
  assert.equal(generated.actions.module, "./bridge-actions.js");
});

test("the shared reads give the page's answers, without what the page itself shows", async () => {
  const page = await definitions(registerPage);
  const bridge = await definitions(registerBridge);
  document.getElementById("check-origin").value = "https://lab.care.example.invalid";
  await App.page.onCheck({preventDefault() {}});
  const {directoryFilterOnPage, latestCheckOnThisPage, ...publicState} = await page.get("get_registry_state").execute({});
  assert.ok(latestCheckOnThisPage);
  assert.deepEqual(await bridge.get("get_registry_state").execute({}), publicState);
  for (const args of [{type: "pharmacy"}, {name: "meridian"}, {}]) {
    assert.deepEqual(await bridge.get("find_providers").execute(args), await page.get("find_providers").execute(args));
  }
  for (const origin of ["https://donors.care.example.invalid", "evil.example", "ftp://x"]) {
    assert.deepEqual(await bridge.get("verify_origin").execute({origin}), await page.get("verify_origin").execute({origin}));
  }
});

// Agent mesh: every site's gate and agent ask the registry whether an origin is verified and
// what type it is; the registry is the verifier, so it shares the read with every site.
test("verify_origin answers every site with verified, type and status", async () => {
  const bridge = await definitions(registerBridge);
  const verify = bridge.get("verify_origin");
  assert.deepEqual(verify.callerOrigins, ["*"]);
  const known = await verify.execute({origin: "https://donors.care.example.invalid"});
  assert.equal(typeof known.verified, "boolean");
  assert.ok(known.provider && known.provider.type && known.provider.status);
  const unknown = await verify.execute({origin: "https://rogue-pharmacy.example"});
  assert.equal(unknown.verified, false);
  assert.equal(unknown.provider, null);
});
