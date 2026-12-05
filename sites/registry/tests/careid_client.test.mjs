// Checks lib/careid-client.js, the module other sites copy.
// Run: node --test "sites/registry/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { CareIdClient } from "../lib/careid-client.js";

/** A sessionStorage stand-in. */
class MemoryStorage {
  constructor() {
    this.items = new Map();
  }
  getItem(key) {
    return this.items.has(key) ? this.items.get(key) : null;
  }
  setItem(key, value) {
    this.items.set(key, String(value));
  }
  removeItem(key) {
    this.items.delete(key);
  }
}

const NOW = Date.parse("2026-11-24T10:00:00Z");
const PAYLOAD = {iss: "https://registry.care.example.invalid", sub: "CR-1001", name: "Alex Morgan", scope: ["records:read"], aud: "carerelay", exp: NOW / 1000 + 900};
const TOKEN = `${Buffer.from(JSON.stringify({alg: "ES256", kid: "careid-registry-2026-11"})).toString("base64url")}.${Buffer.from(JSON.stringify(PAYLOAD)).toString("base64url")}.c2ln`;

/**
 * :param status: The answer's status.
 * :param body: The answer's JSON body.
 * :return: A fetch stand-in recording calls.
 */
function answer(status, body) {
  const fn = async (url, options) => {
    fn.calls.push({url, options});
    return new Response(JSON.stringify(body), {status, headers: {"content-type": "application/json"}});
  };
  fn.calls = [];
  return fn;
}

const OK = {ok: true, token: TOKEN, expiresAt: new Date(NOW + 900000).toISOString(), patient: {id: "CR-1001", name: "Alex Morgan"}, scope: ["records:read"]};

test("login posts to the registry, keeps the token in session storage and gives it back", async () => {
  const storage = new MemoryStorage();
  const fetchFn = answer(200, OK);
  let now = NOW;
  const client = new CareIdClient({storage, fetchFn, now: () => now});
  const result = await client.login(" CR-1001 ", "fixture-alpha");
  assert.deepEqual(result, {ok: true, patient: OK.patient, scope: OK.scope, expiresAt: OK.expiresAt});
  assert.equal(fetchFn.calls[0].url, "https://api.care.example.invalid/registry/api/careid/login");
  assert.deepEqual(JSON.parse(fetchFn.calls[0].options.body), {patientId: "CR-1001", password: "fixture-alpha"});
  assert.equal(client.getToken(), TOKEN);
  assert.deepEqual(client.authHeader(), {Authorization: `Bearer ${TOKEN}`});
  // A new client on the same tab finds it.
  assert.equal(new CareIdClient({storage, now: () => now}).getToken(), TOKEN);
  assert.deepEqual(CareIdClient.decode(client.getToken()).payload, PAYLOAD);
  // Close to expiry it is dropped.
  now = NOW + 895000;
  assert.equal(client.getToken(), null);
  assert.equal(storage.getItem("carerelay.careid"), null);
  assert.deepEqual(client.authHeader(), {});
});

test("requestToken keeps nothing; refusals and network failures come back as ok false", async () => {
  const storage = new MemoryStorage();
  const client = new CareIdClient({storage, apiBase: "/registry/api/", fetchFn: answer(200, OK), now: () => NOW});
  assert.equal((await client.requestToken("CR-1001", "fixture-alpha")).token, TOKEN);
  assert.equal(storage.items.size, 0);
  assert.equal(client.getToken(), null);
  const refused = new CareIdClient({storage, fetchFn: answer(401, {ok: false, reason: "The patient ID or password is not right."})});
  assert.deepEqual(await refused.login("CR-1001", "x"), {ok: false, reason: "The patient ID or password is not right.", status: 401});
  const offline = new CareIdClient({storage, fetchFn: async () => {
    throw new TypeError("fetch failed");
  }});
  assert.equal((await offline.login("CR-1001", "x")).ok, false);
  assert.equal(storage.items.size, 0);
  const memoryOnly = new CareIdClient({storage: null, fetchFn: answer(200, OK), now: () => NOW});
  await memoryOnly.login("CR-1001", "fixture-alpha");
  assert.equal(memoryOnly.getToken(), TOKEN);
  memoryOnly.logout();
  assert.equal(memoryOnly.getToken(), null);
  assert.equal(CareIdClient.decode("not-a-token"), null);
});
