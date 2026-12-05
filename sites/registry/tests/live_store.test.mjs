// Checks LiveRegistryStore: the page's store when the registry's own server answers, and
// its fallback to the published snapshot when it does not.
// Run: node --test "sites/registry/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { RegistryData } from "../js/registry-data.js";
import { RegistryPage } from "../js/registry-page.js";
import { LiveRegistryStore, RegistryStore } from "../js/registry-store.js";

/**
 * :param handler: Called with the URL; returns {status, json?, text?, type?} or throws.
 * :return: A fetch function recording its calls in .calls.
 */
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method});
    const answer = await handler(url);
    return new Response(answer.text ?? JSON.stringify(answer.json), {status: answer.status, headers: {"content-type": answer.type ?? "application/json"}});
  };
  fn.calls = calls;
  return fn;
}

const LIVE = RegistryData.snapshot().map((listing) => ({...listing, publicJwk: {kty: "EC", kid: listing.kid}}));
LIVE.find((listing) => listing.key === "donors").status = "suspended";

test("reads go to the server when it answers, and a suspension there shows", async () => {
  const fetchFn = fakeFetch((url) => {
    if (url === "/registry/api/providers") {
      return {status: 200, json: LIVE};
    }
    if (url === "/registry/api/changelog") {
      return {status: 200, json: [{date: "2026-11-20", decision: "Alderbrook Donor Circle suspended."}]};
    }
    return {status: 404, json: {ok: false}};
  });
  const store = new LiveRegistryStore("/registry/api/", new RegistryStore(), fetchFn);
  const answer = RegistryPage.verifyOf(await store.listings(), {origin: "https://donors.care.example.invalid"}, store.dataSource);
  assert.equal(answer.verified, false);
  assert.equal(answer.provider.status, "suspended");
  assert.equal(answer.dataSource, "the live registry");
  assert.equal(store.notice, "");
  assert.equal((await store.changelog())[0].date, "2026-11-20");
  assert.deepEqual(fetchFn.calls.map((call) => call.url), ["/registry/api/providers", "/registry/api/changelog"]);
});

test("an unreachable or broken server falls back to the snapshot, with a visible note", async () => {
  for (const handler of [() => {
    throw new TypeError("fetch failed");
  }, () => ({status: 502, text: "<html>Bad gateway</html>", type: "text/html"}), () => ({status: 200, json: {providers: "nope"}}), () => ({status: 503, json: {ok: false}})]) {
    const fetchFn = fakeFetch(handler);
    const store = new LiveRegistryStore("/registry/api", new RegistryStore(), fetchFn);
    assert.equal((await store.listings()).length, 10);
    assert.equal(store.mode, "demo");
    assert.equal(store.notice, LiveRegistryStore.DEMO_NOTICE);
    assert.match(store.dataSource, /demo data/);
    await store.changelog();
    assert.equal(fetchFn.calls.length, 1, "After the first failure, the store stops asking the server.");
  }
});
