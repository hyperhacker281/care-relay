// Checks the registry's API on the in-memory repository, without Postgres, with a
// throwaway signing key.
// Run from sites/registry/server: npm test
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { RegistryApi } from "../src/app.js";
import { CareIdSigner } from "../src/careid.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Seed } from "../src/seed.js";

import "./local-fixtures.mjs";

const ORIGIN = "https://registry.care.example.invalid";
const HUB = "https://hub.care.example.invalid";

/** A throwaway private JWK. */
function throwawayJwk(kid = "careid-test") {
  const {privateKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {...privateKey.export({format: "jwk"}), kid: kid};
}

const JWK = throwawayJwk();
const running = [];
after(() => Promise.all(running.map((app) => app.close())));

/**
 * Start an API on a free port.
 *
 * :param options: Extra RegistryApi options.
 * :return: A promise of {base, api, repo, logs, close}.
 */
async function startApi(options = {}) {
  const repo = options.repo ?? new MemoryRepository();
  await repo.migrate();
  if (options.demo !== false && !options.repo) {
    await repo.resetDemo({demo: true});
  }
  const logs = [];
  const signer = options.signer ?? new CareIdSigner(JWK);
  const api = new RegistryApi({repo: repo, signer: signer, log: (entry) => logs.push(entry), ...options});
  const server = http.createServer(api.handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/registry/api`;
  const close = () => new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(resolve);
    server.closeAllConnections();
  });
  const app = {base, api, repo, logs, close, signer};
  running.push(app);
  return app;
}

/** POST JSON and parse the answer. */
async function post(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {"content-type": "application/json", ...headers},
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers};
}

/** GET and parse the answer. */
async function get(url, headers = {}) {
  const response = await fetch(url, {headers});
  return {status: response.status, body: await response.json(), headers: response.headers};
}

/** Decode a token part. */
function part(text) {
  return JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
}

test("health answers 200 when the database answers, 503 when it does not", async () => {
  const ok = await startApi();
  assert.deepEqual((await get(`${ok.base}/health`)).body, {ok: true, service: "alderbrook-care-registry-api"});
  const repo = new MemoryRepository();
  repo.ping = async () => {
    throw new Error("connection refused at 172.31.1.2");
  };
  const down = await startApi({repo});
  const answer = await get(`${down.base}/health`);
  assert.equal(answer.status, 503);
  assert.ok(!JSON.stringify(answer.body).includes("10.250"), "No error details in answers.");
});

test("providers lists all ten listings with keys, all verified, as a plain list", async () => {
  const app = await startApi();
  const answer = await get(`${app.base}/providers`, {origin: "https://anyone.example"});
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("access-control-allow-origin"), "*");
  assert.ok(Array.isArray(answer.body));
  assert.equal(answer.body.length, 10);
  const keys = Seed.keys();
  for (const listing of answer.body) {
    assert.equal(listing.status, "verified");
    assert.deepEqual(listing.publicJwk, keys[listing.key]);
    assert.equal(listing.origin, `https://${listing.key}.care.example.invalid`);
    assert.equal(listing.apiBase, `https://api.care.example.invalid/${listing.key}/api`);
    assert.match(listing.licenceId, /^ACR-[A-Z]{2}-\d{4}$/);
    assert.ok(listing.networkUrl.startsWith(`${listing.origin}/`));
    for (const field of ["name", "type", "verifiedSince", "kid"]) {
      assert.ok(listing[field], field);
    }
  }
  assert.equal(answer.body.filter((listing) => listing.type === "registry").length, 1);
  assert.equal(answer.body.find((l) => l.key === "pharmacy-linden").licenceId, "ACR-PH-0417");
  assert.equal(answer.body.find((l) => l.key === "hospital").networkUrl, "https://hospital.care.example.invalid/alderbrook_general_hospital");
  const log = await get(`${app.base}/changelog`);
  assert.equal(log.status, 200);
  assert.ok(log.body.length >= 6 && log.body.every((entry) => entry.date && entry.decision));
});

test("verify answers by origin, URL, host or key; refuses bad input; unknown is not verified", async () => {
  const app = await startApi();
  const check = (query) => get(`${app.base}/providers/verify?${query}`);
  let answer = await check("origin=https://clinic.care.example.invalid");
  assert.equal(answer.body.verified, true);
  assert.equal(answer.body.provider.key, "clinic");
  assert.ok(answer.body.provider.publicJwk);
  answer = await check(`origin=${encodeURIComponent("https://LAB.care.example.invalid/clearpath_diagnostics")}`);
  assert.equal(answer.body.verified, true);
  assert.equal(answer.body.provider.key, "lab");
  answer = await check("origin=insurer.care.example.invalid");
  assert.equal(answer.body.verified, true);
  for (const lookalike of ["https://hospital.care.example.invalid.evil.example", "http://hospital.care.example.invalid", "https://hospital.care.example.invalid:8443"]) {
    answer = await check(`origin=${encodeURIComponent(lookalike)}`);
    assert.equal(answer.status, 200);
    assert.deepEqual([answer.body.verified, answer.body.provider], [false, null], lookalike);
  }
  answer = await check(`origin=${encodeURIComponent(HUB)}`);
  assert.equal(answer.body.verified, false);
  assert.match(answer.body.note, /patient hub/);
  answer = await check("key=pharmacy-harbour");
  assert.equal(answer.body.verified, true);
  answer = await check("key=nobody");
  assert.deepEqual([answer.body.verified, answer.body.provider], [false, null]);
  for (const bad of ["", "origin=ftp://x.example", `origin=${"a".repeat(201)}`, "origin=a&key=b", "origin=https://user:pw@lab.care.example.invalid"]) {
    answer = await check(bad);
    assert.equal(answer.status, 422, bad);
    assert.equal(answer.body.ok, false);
  }
});

test("a suspended listing is listed but not verified", async () => {
  const repo = new MemoryRepository();
  repo.providers.find((p) => p.key === "donors").status = "suspended";
  const app = await startApi({repo});
  const answer = await get(`${app.base}/providers/verify?origin=https://donors.care.example.invalid`);
  assert.equal(answer.body.verified, false);
  assert.equal(answer.body.provider.status, "suspended");
});

test("jwks gives the signing key's public half only", async () => {
  const app = await startApi();
  const answer = await get(`${app.base}/jwks`);
  assert.equal(answer.headers.get("access-control-allow-origin"), "*");
  assert.equal(answer.body.keys.length, 1);
  const key = answer.body.keys[0];
  assert.deepEqual(Object.keys(key).sort(), ["alg", "crv", "kid", "kty", "use", "x", "y"]);
  assert.equal(key.kid, "careid-test");
  assert.equal(key.x, JWK.x);
});

test("login issues an ES256 CareID token that verifies against the JWKS", async () => {
  const app = await startApi();
  const before = Math.floor(Date.now() / 1000);
  const answer = await post(`${app.base}/careid/login`, {patientId: "CR-1001", password: "fixture-alpha"}, {origin: ORIGIN});
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get("access-control-allow-origin"), ORIGIN);
  assert.deepEqual(answer.body.patient, {id: "CR-1001", name: "Alex Morgan"});
  assert.deepEqual(answer.body.scope, ["records:read", "appointments:write", "prescriptions:send", "claims:submit", "consent:share"]);
  const [h, p, s] = answer.body.token.split(".");
  const header = part(h);
  const claims = part(p);
  assert.deepEqual(header, {alg: "ES256", typ: "JWT", kid: "careid-test"});
  assert.equal(claims.iss, "https://registry.care.example.invalid");
  assert.equal(claims.aud, "carerelay");
  assert.equal(claims.sub, "CR-1001");
  assert.equal(claims.name, "Alex Morgan");
  assert.ok(claims.iat >= before && claims.exp - claims.iat === 28800);
  assert.match(claims.jti, /^[0-9a-f-]{36}$/);
  assert.equal(claims.guardian_of, undefined);
  assert.equal(answer.body.expiresAt, new Date(claims.exp * 1000).toISOString());
  // A provider checks it with Node crypto against the JWKS, as the contract says.
  const jwk = (await get(`${app.base}/jwks`)).body.keys.find((key) => key.kid === header.kid);
  const publicKey = createPublicKey({key: jwk, format: "jwk"});
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), {key: publicKey, dsaEncoding: "ieee-p1363"}, Buffer.from(s, "base64url")));
  assert.ok(!JSON.stringify(claims).includes("1984"), "No date of birth in the token.");
  // The audit keeps the outcome and a hashed address, never the password.
  const last = app.repo.audit.at(-1);
  assert.deepEqual([last.patientId, last.ok], ["CR-1001", true]);
  assert.match(last.ipHash, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(app.repo.audit).includes("fixture-alpha"));
});

test("every demo account signs in; the guardian's token names the dependant; scope can be narrowed", async () => {
  const app = await startApi();
  for (const [id, password] of [["CR-1002", "fixture-beta"], ["CR-1003", "fixture-gamma"], ["cr-1004 ", "fixture-delta"]]) {
    const answer = await post(`${app.base}/careid/login`, {patientId: id, password}, {"x-forwarded-for": `198.51.100.${id.length}${password.length}`});
    assert.equal(answer.status, 200, id);
    const claims = part(answer.body.token.split(".")[1]);
    assert.equal(claims.sub, id.trim().toUpperCase());
    if (id === "CR-1003") {
      assert.deepEqual(claims.guardian_of, ["CR-1004"]);
    }
  }
  const narrow = await post(`${app.base}/careid/login`, {patientId: "CR-1002", password: "fixture-beta", scope: ["consent:share", "records:read"]}, {"x-forwarded-for": "198.51.100.77"});
  assert.deepEqual(narrow.body.scope, ["records:read", "consent:share"]);
  for (const scope of [[], ["admin"], ["records:read", "records:read"], "records:read"]) {
    const refused = await post(`${app.base}/careid/login`, {patientId: "CR-1002", password: "fixture-beta", scope}, {"x-forwarded-for": "198.51.100.78"});
    assert.equal(refused.status, 422, JSON.stringify(scope));
  }
});

test("a wrong password and an unknown patient get the same generic refusal", async () => {
  const app = await startApi();
  const answers = [];
  for (const [i, body] of [{patientId: "CR-1001", password: "fixture-beta"}, {patientId: "CR-9999", password: "fixture-alpha"}, {patientId: "Alex Morgan", password: "x"}, {patientId: "CR-1001", password: "FIXTURE-ALPHA"}].entries()) {
    const answer = await post(`${app.base}/careid/login`, body, {"x-forwarded-for": `203.0.113.${i}`});
    answers.push(answer);
    assert.equal(answer.status, 401);
    assert.equal(answer.body.token, undefined);
  }
  assert.equal(new Set(answers.map((answer) => JSON.stringify(answer.body))).size, 1);
  assert.equal(app.repo.audit.filter((entry) => !entry.ok).length, 4);
  assert.equal(app.repo.audit[2].patientId, null, "A malformed ID is not stored.");
});

test("login refuses bad bodies: unknown fields, wrong types, not JSON, too large, wrong type", async () => {
  const app = await startApi({limits: {loginsPerMinute: 100}});
  const url = `${app.base}/careid/login`;
  for (const body of [{patientId: "CR-1001", password: "fixture-alpha", admin: true}, {patientId: 1001, password: "x"}, {patientId: "CR-1001"}, [1, 2], {patientId: "CR-1001", password: "x".repeat(129)}]) {
    assert.equal((await post(url, body)).status, 422, JSON.stringify(body));
  }
  assert.equal((await post(url, "{not json")).status, 400);
  assert.equal((await post(url, JSON.stringify({patientId: "CR-1001", password: "x".repeat(9000)}))).status, 413);
  const plain = await fetch(url, {method: "POST", headers: {"content-type": "text/plain"}, body: "x"});
  assert.equal(plain.status, 415);
  assert.equal((await get(`${app.base}/careid/login`)).status, 405);
  assert.equal((await get(`${app.base}/patients`)).status, 404);
});

test("correct sign-ins to the shared demo account never use up the per-patient limit", async () => {
  const app = await startApi({limits: {loginsPerMinute: 3, loginsPerPatient: 4, loginsPerMinuteTotal: 100}});
  const url = `${app.base}/careid/login`;
  const statuses = [];
  for (let i = 0; i < 10; i += 1) {
    statuses.push((await post(url, {patientId: "CR-1001", password: "fixture-alpha"}, {"x-forwarded-for": `203.0.113.${i}`})).status);
  }
  assert.deepEqual(statuses, Array(10).fill(200));
  const wrong = [];
  for (let i = 0; i < 5; i += 1) {
    wrong.push((await post(url, {patientId: "CR-1001", password: "nope"}, {"x-forwarded-for": `203.0.113.${50 + i}`})).status);
  }
  assert.deepEqual(wrong, [401, 401, 401, 401, 429]);
  await app.close();
});

test("login is rate limited per client, per patient and overall", async () => {
  const app = await startApi({limits: {loginsPerMinute: 3, loginsPerPatient: 4, loginsPerMinuteTotal: 100}});
  const url = `${app.base}/careid/login`;
  const statuses = [];
  for (let i = 0; i < 4; i += 1) {
    statuses.push((await post(url, {patientId: "CR-1002", password: "wrong"}, {"x-forwarded-for": "192.0.2.1"})).status);
  }
  assert.deepEqual(statuses, [401, 401, 401, 429]);
  // Another client tries the same patient: the per-patient limit (4 in 15 min) stops it.
  const other = [];
  for (let i = 0; i < 2; i += 1) {
    other.push((await post(url, {patientId: "CR-1002", password: "wrong"}, {"x-forwarded-for": `192.0.2.${10 + i}`})).status);
  }
  assert.deepEqual(other, [401, 429]);
  const answer = await post(url, {patientId: "CR-1002", password: "fixture-beta"}, {"x-forwarded-for": "192.0.2.50"});
  assert.equal(answer.status, 429);
  assert.ok(Number(answer.headers.get("retry-after")) >= 1);
});

test("CareID endpoints allow only the registry and the hub from a browser", async () => {
  const app = await startApi();
  const url = `${app.base}/careid/login`;
  const evil = await post(url, {patientId: "CR-1001", password: "fixture-alpha"}, {origin: "https://evil.example"});
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get("access-control-allow-origin"), null);
  const hub = await post(url, {patientId: "CR-1001", password: "fixture-alpha"}, {origin: HUB, "x-forwarded-for": "198.51.100.200"});
  assert.equal(hub.status, 200);
  assert.equal(hub.headers.get("access-control-allow-origin"), HUB);
  const preflight = await fetch(url, {method: "OPTIONS", headers: {origin: HUB}});
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), HUB);
  assert.equal((await fetch(url, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  // Server-to-server calls carry no Origin header and are allowed.
  assert.equal((await post(`${app.base}/careid/introspect`, {token: "x"})).status, 200);
});

test("refresh swaps a valid token for a fresh one for the same person, and refuses a missing or bad token", async () => {
  const app = await startApi({demo: false});
  const login = await post(`${app.base}/careid/login`, {patientId: "CR-1001", password: "fixture-alpha"});
  const auth = {authorization: `Bearer ${login.body.token}`};
  const fresh = await post(`${app.base}/careid/refresh`, {}, auth);
  assert.equal(fresh.status, 200);
  assert.notEqual(fresh.body.token, login.body.token);
  assert.equal(fresh.body.patient.id, "CR-1001");
  assert.deepEqual(fresh.body.scope, login.body.scope);
  assert.equal((await post(`${app.base}/careid/refresh`, {})).status, 401);
  assert.equal((await post(`${app.base}/careid/refresh`, {}, {authorization: "Bearer not.a.token-at-all-xxxxxxxx"})).status, 401);
});

test("introspect: active for a fresh token; inactive when tampered, foreign, expired or malformed", async () => {
  let now = Math.floor(Date.now() / 1000);
  const signer = new CareIdSigner(JWK, {now: () => now});
  const app = await startApi({signer});
  const login = await post(`${app.base}/careid/login`, {patientId: "CR-1003", password: "fixture-gamma"});
  const token = login.body.token;
  const active = await post(`${app.base}/careid/introspect`, {token});
  const claims = part(token.split(".")[1]);
  assert.deepEqual(active.body, {active: true, sub: "CR-1003", scope: login.body.scope, exp: claims.exp, guardian_of: ["CR-1004"]});
  const [h, p, s] = token.split(".");
  const forged = Buffer.from(JSON.stringify({...claims, sub: "CR-1001"})).toString("base64url");
  const foreign = new CareIdSigner({...throwawayJwk(), kid: "careid-test"}).issue({id: "CR-1001", name: "Alex Morgan"}, ["records:read"]).token;
  for (const bad of [`${h}.${forged}.${s}`, foreign, "a.b", "", `${h}.${p}.${s.slice(0, -4)}AAAA`]) {
    assert.deepEqual((await post(`${app.base}/careid/introspect`, {token: bad})).body, {active: false});
  }
  now += 28801;
  assert.deepEqual((await post(`${app.base}/careid/introspect`, {token})).body, {active: false});
  assert.equal((await post(`${app.base}/careid/introspect`, {token, extra: 1})).status, 422);
});

test("the signer refuses unusable keys without echoing them", () => {
  for (const bad of ["{", JSON.stringify({kty: "EC", crv: "P-256", x: "a", y: "b"}), JSON.stringify({...JWK, kid: ""}), JSON.stringify({...JWK, d: "AAAA"})]) {
    assert.throws(() => new CareIdSigner(bad), (error) => !error.message.includes(JWK.d));
  }
});

test("the seed matches the network's published keys", () => {
  const providers = Seed.providers();
  assert.equal(providers.length, 10);
  assert.equal(Seed.careIdKey().kid, "careid-registry-2026-11");
  assert.equal(providers.find((p) => p.type === "registry").publicJwk.kid, "careid-registry-2026-11");
  assert.deepEqual(Seed.patients().map((p) => p.id), ["CR-1001", "CR-1002", "CR-1003", "CR-1004"]);
});

test("staff reset-demo: 503 without STAFF_CODE, 401 for a wrong code, clears to the clean default with the right one", async () => {
  const off = await startApi();
  assert.equal((await post(`${off.base}/staff/reset-demo`, {})).status, 503);

  const repo = new MemoryRepository();
  const app = await startApi({repo, staffCode: "staff-secret"});
  assert.equal((await post(`${app.base}/staff/reset-demo`, {})).status, 401);
  assert.equal((await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": "wrong"})).status, 401);

  repo.providers.find((p) => p.key === "donors").status = "suspended";
  repo.log.push({date: "2026-11-30", decision: "Test decision."});
  repo.patients.delete("CR-1001");
  await post(`${app.base}/careid/login`, {patientId: "CR-9999", password: "nope-nope"});
  assert.ok(repo.audit.length > 0);

  const answer = await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": "staff-secret"});
  assert.equal(answer.status, 200);
  assert.equal(answer.body.ok, true);
  assert.deepEqual(answer.body.reset, {providers: Seed.providers().length, patients: 1, changelog: Seed.changelog().length});
  assert.ok(repo.providers.every((p) => p.status === "verified"));
  assert.deepEqual(repo.log, Seed.changelog());
  assert.equal(repo.audit.length, 0);
  assert.ok(repo.patients.has("CR-1001"));
  assert.equal((await get(`${app.base}/providers/verify?origin=https://donors.care.example.invalid`)).body.verified, true);
});

test("default state: one empty CR-1001 account; demo/load adds the four demo patients, demo/clear removes them", async () => {
  const app = await startApi({demo: false});
  assert.deepEqual([...app.repo.patients.keys()], ["CR-1001"]);
  const login = await post(`${app.base}/careid/login`, {patientId: "CR-1001", password: "fixture-alpha"});
  assert.equal(login.status, 200);
  assert.equal((await post(`${app.base}/careid/login`, {patientId: "CR-1002", password: "fixture-beta"})).status, 401);
  assert.equal((await post(`${app.base}/demo/load`, "{", {origin: HUB})).status, 400);
  const loaded = await post(`${app.base}/demo/load`, {}, {origin: HUB});
  assert.equal(loaded.status, 200);
  assert.equal(loaded.body.counts.patients, 4);
  assert.equal((await post(`${app.base}/careid/login`, {patientId: "CR-1002", password: "fixture-beta"})).status, 200);
  assert.equal((await post(`${app.base}/demo/load`, {}, {origin: "https://evil.example"})).status, 403);
  const cleared = await post(`${app.base}/demo/clear`, {}, {origin: ORIGIN});
  assert.equal(cleared.status, 200);
  assert.deepEqual([...app.repo.patients.keys()], ["CR-1001"]);
  assert.equal(app.repo.tables.profileItems.size, 0);
  await post(`${app.base}/demo/clear`, {});
  await post(`${app.base}/demo/clear`, {});
  assert.equal((await post(`${app.base}/demo/clear`, {})).status, 429);
});
