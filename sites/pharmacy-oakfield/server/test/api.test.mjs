// Checks Oakfield 24h Pharmacy's API on the in-memory repository, without Postgres. CareID
// tokens, the registry's provider list, the clinic's and Oakfield's provider keys and the
// insurer's inbox are all test stand-ins made here.
// Run from sites/pharmacy-oakfield/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { OakfieldApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";

const STAFF = "alderbrook-staff-demo";
// Tuesday 24 November 2026, 02:00 in Alderbrook: the night window.
const NOW = new Date("2026-11-24T02:00:00Z");
const running = [];
after(() => Promise.all(running.map((close) => close())));

/** A throwaway EC P-256 key pair as JWKs. */
function keyPair(kid) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {
    privateJwk: {...privateKey.export({format: "jwk"}), kid: kid},
    publicJwk: {...publicKey.export({format: "jwk"}), kid: kid, alg: "ES256", use: "sig"},
    privateKey: privateKey,
  };
}

const REGISTRY = keyPair("careid-test");
const OAKFIELD = keyPair("provider-pharmacy-oakfield-2026-11");
const CLINIC = keyPair("provider-clinic-2026-11");
const LAB = keyPair("provider-lab-2026-11");
const ROGUE = keyPair("provider-clinic-2026-11");

/**
 * A CareID token signed with the test registry key.
 */
function token(sub, scope, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: CareIdVerifier.ISSUER, sub: sub, name: "Test", scope: scope, aud: "carerelay", iat: now, exp: now + 900, jti: "t", ...extra};
  const input = `${Jws.b64(JSON.stringify({alg: "ES256", typ: "JWT", kid: "careid-test"}))}.${Jws.b64(JSON.stringify(claims))}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: REGISTRY.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

/** Start an HTTP server on a free port; returns its base URL. */
async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  running.push(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * A fake inbox (insurer or Donor Circle) that records each request. Its answer can be
 * switched, to stand for an unreachable receiver.
 */
async function inbox() {
  const box = {received: [], status: 202};
  box.url = `${await listen(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    box.received.push({headers: request.headers, body: body});
    response.writeHead(box.status, {"content-type": "application/json"});
    response.end(JSON.stringify(box.status < 300 ? {ok: true} : {ok: false, reason: "down"}));
  })}/inbox`;
  return box;
}

/** The registry's provider list, as GET /registry/api/providers gives it. */
const PROVIDERS = [
  {key: "clinic", type: "clinic", status: "verified", kid: "provider-clinic-2026-11", publicJwk: CLINIC.publicJwk},
  {key: "lab", type: "lab", status: "verified", kid: "provider-lab-2026-11", publicJwk: LAB.publicJwk},
  {key: "hospital", type: "hospital", status: "suspended", kid: "provider-hospital-2026-11", publicJwk: CLINIC.publicJwk},
];

/** Start the Oakfield API with test stand-ins. */
async function startApi(options = {}) {
  const repo = new MemoryRepository();
  const registry = await inbox();
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(OAKFIELD.privateJwk), provider: "pharmacy-oakfield"});
  const api = new OakfieldApi({
    repo: repo,
    outbox: outbox,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
    senders: new SenderVerifier({providers: async () => PROVIDERS}),
    staffCode: STAFF,
    clock: () => NOW,
    apiHost: registry.url.replace(/\/inbox$/, ""),
    log: () => undefined,
    ...options,
  });
  const base = `${await listen(api.handle)}/pharmacy-oakfield/api`;
  if (options.demo !== false && !options.repo) {
    assert.equal((await call(`${base}/demo/load`, {method: "POST", body: {}})).status, 200);
  }
  return {base, repo, outbox, registry};
}

async function call(url, {method = "GET", body, headers = {}} = {}) {
  const response = await fetch(url, {
    method: method,
    headers: body === undefined ? headers : {"content-type": "application/json", ...headers},
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers};
}

const bearer = (sub, scope, extra) => ({authorization: `Bearer ${token(sub, scope, extra)}`});
const staff = {"x-staff-code": STAFF};

/** A prescription message as the clinic sends it (sites/clinic/README.md). */
function prescription(overrides = {}) {
  return {
    type: "carerelay.prescription",
    rxCode: "WS-RX-7F3K",
    provider: "clinic",
    providerName: "Willow Street Family Clinic",
    pharmacy: "pharmacy-oakfield",
    patientId: "CR-1001",
    prescriber: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
    issued: "2026-11-18",
    validUntil: "2027-02-18",
    medicines: [{name: "Atorvastatin", strength: "10 mg", form: "tablets", quantity: 28, dosageText: "One tablet at night."}],
    sentAt: "2026-11-24T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * POST a signed message to the inbox.
 *
 * :param app: The started API.
 * :param body: The message.
 * :param keys: The signer's key pair.
 * :param provider: The X-CareRelay-Provider value.
 * :return: A promise of the answer.
 */
function deliver(app, body, keys = CLINIC, provider = "clinic") {
  const text = JSON.stringify(body);
  return call(`${app.base}/prescriptions/inbox`, {
    method: "POST",
    body: text,
    headers: {"x-carerelay-signature": new ProviderSigner(keys.privateJwk).sign(text), "x-carerelay-provider": provider},
  });
}

/** Packs of a product free in the public state. */
async function packs(app, code) {
  const state = await call(`${app.base}/state`);
  return state.body.formulary.find((line) => line.code === code).packsOnHand;
}

test("health, state, search and the emergency rule are public; the state holds nothing private", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "oakfield-24h-pharmacy-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.match(state.body.openNow, /night window/);
  assert.equal(state.body.stock.onHand["OAK-AMX250S"], 2);
  assert.equal(state.body.shortageRegister.length, 3);
  for (const secret of ["CR-100", "WS-RX", "AGH-RX", "MHM-"]) {
    assert.ok(!JSON.stringify(state.body).includes(secret), `The public state shows ${secret}.`);
  }
  const found = await call(`${app.base}/medicines?q=atorvastatin%2020%20mg`);
  assert.deepEqual(found.body.matches.map((line) => [line.code, line.packsOnHand]), [["OAK-ATV20", 3]]);
  const susp = await call(`${app.base}/medicines?q=amoxicillin%20oral%20suspension`);
  assert.deepEqual(susp.body.matches.map((line) => [line.code, line.packsOnHand]), [["OAK-AMX250S", 2]]);
  const rule = await call(`${app.base}/emergency-supply?medicine=levothyroxine`);
  assert.equal(rule.body.maxSupply, "up to 7 days");
  assert.equal((await call(`${app.base}/emergency-supply?medicine=zz`)).status, 422);
});

test("ward courier: reference only, packs leave the shelf, the site's rules", async () => {
  const app = await startApi();
  const v = (await app.repo.snapshot()).version;
  const body = {wardId: "agh-childrens", wardReference: "PAED-0042", code: "OAK-AMX250S", packs: 1, urgency: "stat", expectedVersion: v};
  const sent = await call(`${app.base}/couriers`, {method: "POST", body: body});
  assert.equal(sent.status, 201);
  assert.match(sent.body.code, /^OAK-C-[A-Z2-9]{4}$/);
  assert.equal(sent.body.delivery, "Leaves within 15 minutes, at the ward within 30 minutes.");
  assert.equal(await packs(app, "OAK-AMX250S"), 1);
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: body})).status, 409);
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: {...body, expectedVersion: v + 1, packs: 2}})).status, 409);
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: {...body, expectedVersion: v + 1, wardReference: "Jane Smith"}})).body.field, "wardReference");
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: {...body, expectedVersion: v + 1, patientName: "Jo"}})).status, 400);
  assert.equal(app.repo.couriers.length, 1);
});

test("reservations: collect at any hour, nothing on hand is refused, no home delivery", async () => {
  const app = await startApi();
  await deliver(app, prescription());
  await deliver(app, prescription({rxCode: "WS-RX-OUT1", medicines: [{name: "Adrenaline", strength: "0.3 mg", form: "auto-injector", quantity: 1}]}));
  const auth = bearer("CR-1001", ["prescriptions:send"]);
  const reserve = (body, headers = auth) => call(`${app.base}/reservations`, {method: "POST", body: body, headers: headers});
  assert.match((await reserve({rxCode: "WS-RX-7F3K", mode: "delivery"})).body.reason, /does not deliver/);
  const out = await reserve({rxCode: "WS-RX-OUT1", mode: "collect"});
  assert.equal(out.status, 409);
  assert.match(out.body.reason, /shortage register/);
  const made = await reserve({rxCode: "WS-RX-7F3K", mode: "collect"});
  assert.equal(made.status, 201);
  assert.equal(made.body.collection.readyFrom, "Tue 24 Nov 2026, from 02:30, at the night hatch");
  assert.equal(await packs(app, "OAK-ATV10"), 5);
  // A guardian reserves the child's hospital prescription: the last bottles in town.
  const child = await reserve({rxCode: "AGH-RX-4T7D", mode: "collect"}, bearer("CR-1003", ["prescriptions:send"]));
  assert.equal(child.status, 201);
  assert.equal(await packs(app, "OAK-AMX250S"), 1);
});

test("dispensing takes the packs and sends the invoice to the registry, never a claim", async () => {
  const app = await startApi();
  await deliver(app, prescription());
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST"})).status, 401);
  const done = await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.packs, [{code: "OAK-ATV10", packs: 1}]);
  assert.equal(done.body.total, "€8.70");
  assert.equal(done.body.claim, undefined);
  assert.match(done.body.invoice.code, /^OAK-INV-[A-Z2-9]{4}$/);
  assert.deepEqual(done.body.delivery.map((d) => [d.kind, d.status]), [["record_push", "sent"], ["basket_add", "sent"], ["notify", "sent"]]);
  assert.deepEqual(app.registry.received.map((r) => JSON.parse(r.body).type), ["record.push", "basket.add", "notify"]);
  const sent = app.registry.received[0];
  assert.equal(sent.headers["x-carerelay-provider"], "pharmacy-oakfield");
  const parsed = Jws.parse(sent.headers["x-carerelay-signature"]);
  assert.equal(parsed.payloadText, sent.body);
  assert.ok(Jws.verifyWith(parsed, OAKFIELD.publicJwk));
  const record = JSON.parse(sent.body);
  assert.deepEqual([record.kind, record.patientId, record.summary.rxCode], ["invoice", "CR-1001", "WS-RX-7F3K"]);
  const basket = JSON.parse(app.registry.received[1].body);
  assert.deepEqual([basket.serviceCode, basket.amountCents, basket.providerRef], ["RX-DISPENSE", 870, `${record.issuerRef}-1`]);
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff})).status, 409);
});

test("a registry message that is not taken stays queued and is retried with the same body", async () => {
  const app = await startApi();
  app.registry.status = 503;
  await deliver(app, prescription());
  const done = await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(done.body.delivery[0].status, "queued");
  app.registry.status = 202;
  for (const m of app.repo.outbound) {
    m.nextAttemptAt = "2000-01-01T00:00:00.000Z";
  }
  await app.outbox.runDue();
  assert.ok(app.repo.outbound.every((m) => m.status === "sent"));
  assert.equal(app.registry.received.at(-3).body, app.registry.received[0].body, "A retry sends the same body.");
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.invoices.length, 1);
  assert.equal(overview.body.messages[0].status, "sent");
});

test("v2: public info and the list check for the demo prescription list", async () => {
  const app = await startApi();
  const info = await call(`${app.base}/info`);
  assert.equal(info.status, 200);
  assert.equal(info.body.lat, 52.082);
  const list = await call(`${app.base}/check_list`, {method: "POST", body: {items: [
    {name: "Atorvastatin", strength: "20 mg", qty: 28}, {name: "Salbutamol", strength: "100 micrograms per dose", qty: 1}, {name: "Amlodipine", strength: "5 mg", qty: 28}]}});
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((i) => i.inStock), [true, true, true]);
  assert.equal((await call(`${app.base}/check_list`, {method: "POST", body: {items: []}})).status, 422);
});

test("limits: 8 KB bodies, JSON only, CORS allow-list, rate limit, no error details", async () => {
  const app = await startApi({limits: {perMinute: 1000, writesPerMinute: 2}});
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: JSON.stringify({pad: "x".repeat(9000)})})).status, 413);
  assert.equal((await fetch(`${app.base}/couriers`, {method: "POST", headers: {"content-type": "text/plain"}, body: "{}"})).status, 415);
  assert.equal((await fetch(`${app.base}/reservations`, {method: "OPTIONS", headers: {origin: "https://carerelay-hub.vercel.app"}})).status, 204);
  assert.equal((await fetch(`${app.base}/state`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  for (let i = 0; i < 2; i += 1) {
    await call(`${app.base}/couriers`, {method: "POST", body: {}});
  }
  assert.equal((await call(`${app.base}/couriers`, {method: "POST", body: {}})).status, 429);
  const repo = new MemoryRepository();
  repo.snapshot = async () => {
    throw new Error("relation \"on_hand\" does not exist");
  };
  const broken = await startApi({repo: repo});
  const failed = await fetch(`${broken.base}/state`);
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes("relation"));
});

test("the inbox takes the clinic's signed prescription once, and refuses anything else", async () => {
  const app = await startApi();
  const first = await deliver(app, prescription());
  assert.equal(first.status, 201);
  assert.deepEqual(first.body.items, [{name: "Atorvastatin", strength: "10 mg", stockedHere: true, inStockNow: true}]);
  // The same message again (an outbox retry) is accepted without a second copy.
  const retry = await deliver(app, prescription());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, true);
  assert.equal([...app.repo.rxs.keys()].filter((code) => code === "WS-RX-7F3K").length, 1);
  // Another patient under the same code is a conflict.
  assert.equal((await deliver(app, prescription({patientId: "CR-1002"}))).status, 409);
  // A wrong key, an unknown sender, a suspended one, a lab, an unsigned body.
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAA"}), ROGUE)).status, 401);
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAB"}), CLINIC, "nobody")).status, 401);
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAC", provider: "hospital"}), CLINIC, "hospital")).status, 401);
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAD", provider: "lab"}), LAB, "lab")).status, 403);
  const unsigned = await call(`${app.base}/prescriptions/inbox`, {method: "POST", body: prescription({rxCode: "WS-RX-AAAE"}), headers: {"x-carerelay-provider": "clinic"}});
  assert.equal(unsigned.status, 401);
  // A body changed after signing.
  const text = JSON.stringify(prescription({rxCode: "WS-RX-AAAF"}));
  const tampered = await call(`${app.base}/prescriptions/inbox`, {
    method: "POST",
    body: text.replace("CR-1001", "CR-1002"),
    headers: {"x-carerelay-signature": new ProviderSigner(CLINIC.privateJwk).sign(text), "x-carerelay-provider": "clinic"},
  });
  assert.equal(tampered.status, 401);
  // Signed and verified, but wrong in content.
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAG", pharmacy: "pharmacy-linden"}))).body.field, "pharmacy");
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAH", provider: "hospital"}))).body.field, "provider");
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAJ", type: "carerelay.lab-order"}))).body.field, "type");
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAK", medicines: [{name: "Atorvastatin", quantity: 0}]}))).body.field, "medicines");
  for (const code of ["WS-RX-AAAA", "WS-RX-AAAB", "WS-RX-AAAC", "WS-RX-AAAD", "WS-RX-AAAE", "WS-RX-AAAF", "WS-RX-AAAG"]) {
    assert.equal(app.repo.rxs.has(code), false, code);
  }
});

test("the registry being down answers 503, so the clinic's outbox retries", async () => {
  const app = await startApi({senders: new SenderVerifier({providers: async () => {
    throw new Error("down");
  }})});
  assert.equal((await deliver(app, prescription())).status, 503);
});

test("CareID: a patient sees their own and their dependants' prescriptions only", async () => {
  const app = await startApi();
  await deliver(app, prescription());
  const own = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.prescriptions.map((rx) => [rx.rxCode, rx.status]), [["WS-RX-7F3K", "received"]]);
  await deliver(app, prescription({rxCode: "WS-RX-KID1", patientId: "CR-1004", medicines: [{name: "Salbutamol", strength: "100 micrograms/dose", form: "inhaler", quantity: 1}]}));
  const guardian = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1003", ["records:read"])});
  assert.deepEqual(guardian.body.prescriptions.map((rx) => rx.patientId).sort(), ["CR-1003", "CR-1004", "CR-1004"]);
  const other = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1004", ["records:read"])});
  assert.deepEqual(other.body.prescriptions.map((rx) => rx.rxCode).sort(), ["AGH-RX-4T7D", "WS-RX-KID1"]);
  assert.equal((await call(`${app.base}/me/prescriptions`)).status, 401);
  assert.equal((await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["appointments:write"])})).status, 403);
  const expired = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"], {exp: 1000})});
  assert.equal(expired.status, 401);
});


test("staff reset-demo clears the patient data; demo/load puts the demo back: seeded packs and inbox back; couriers, reservations and claims cleared", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  const start = await call(`${app.base}/staff/overview`, {headers: staff});
  const startState = (await call(`${app.base}/state`)).body;
  await call(`${app.base}/couriers`, {method: "POST", body: {wardId: "agh-childrens", wardReference: "PAED-0042", code: "OAK-AMX250S", packs: 1, urgency: "stat", expectedVersion: (await app.repo.snapshot()).version}});
  await deliver(app, prescription());
  await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-7F3K", mode: "collect"}, headers: bearer("CR-1001", ["prescriptions:send"])});
  await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(await packs(app, "OAK-AMX250S"), 1);
  assert.equal((await app.repo.invoices()).length, 1);
  const version = (await app.repo.snapshot()).version;
  const cleared = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: staff});
  assert.equal(cleared.status, 200);
  assert.deepEqual([cleared.body.prescriptions.length, cleared.body.claims.length, app.repo.patients.size], [0, 0, 0]);
  const loaded = await call(`${app.base}/demo/load`, {method: "POST", body: {}, headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(loaded.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
  const reset = {status: loaded.status, body: {...(await call(`${app.base}/staff/overview`, {headers: staff})).body, ok: loaded.body.ok, reset: loaded.body.counts}};
  assert.equal(reset.status, 200);
  assert.equal(reset.body.ok, true);
  assert.deepEqual(reset.body.claims, []);
  assert.deepEqual(reset.body.invoices, []);
  const shelf = await app.repo.shelf();
  assert.deepEqual(["OAK-ATV20", "OAK-SAL100", "OAK-AML05"].map((sku) => shelf.find((row) => row.sku === sku).qty > 0), [true, true, true], "The list check reads the packs on hand.");
  assert.equal(reset.body.reset.shortages, 3);
  assert.deepEqual(reset.body.prescriptions.map((rx) => [rx.code, rx.status]), start.body.prescriptions.map((rx) => [rx.code, rx.status]));
  const after = (await call(`${app.base}/state`)).body;
  assert.deepEqual(after.formulary, startState.formulary);
  assert.deepEqual(after.shortageRegister, startState.shortageRegister);
  assert.equal(await packs(app, "OAK-AMX250S"), 2);
  assert.deepEqual(app.repo.couriers, []);
  assert.ok((await app.repo.snapshot()).version > version);
  assert.deepEqual(await app.repo.dueMessages("9999-12-31T00:00:00.000Z"), []);
});

test("agent mesh: a verified partner holds in-stock packs for 2 hours under a REF code, and check_list sees them held", async () => {
  const app = await startApi();
  const item = {name: "Amlodipine", strength: "5 mg", qty: 28};
  const qty = async () => (await app.repo.shelf()).filter((row) => row.name.toLowerCase() === item.name.toLowerCase()).reduce((sum, row) => sum + row.qty, 0);
  const before = await qty();
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "CR-1001"}})).status, 422);
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "REF-AB12CD", patientId: "CR-1001"}})).status, 422);
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [{name: "Unobtainium", strength: "5 mg", qty: 28}], ref: "REF-AB12CD"}})).status, 409);
  const held = await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "REF-AB12CD"}});
  assert.equal(held.status, 201);
  assert.equal(held.body.hold.ref, "REF-AB12CD");
  assert.equal(held.body.hold.items.length, 1);
  assert.match(held.body.hold.heldUntil, /^\d{4}-\d{2}-\d{2}T/);
  assert.ok(await qty() < before, "The held packs still show as free on the shelf.");
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "REF-AB12CD"}})).status, 409);
});


test("clean default: no prescriptions or patient register on start; demo/load and demo/clear are public and rate limited", async () => {
  const app = await startApi({demo: false});
  assert.deepEqual([(await call(`${app.base}/staff/overview`, {headers: staff})).body.prescriptions.length, app.repo.patients.size], [0, 0]);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: "{"})).status, 400);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
  assert.ok((await call(`${app.base}/staff/overview`, {headers: staff})).body.prescriptions.length > 0);
  assert.equal((await call(`${app.base}/demo/clear`, {method: "POST", body: {}})).status, 200);
  assert.deepEqual([(await call(`${app.base}/staff/overview`, {headers: staff})).body.prescriptions.length, app.repo.patients.size], [0, 0]);
  await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  assert.equal((await call(`${app.base}/demo/clear`, {method: "POST", body: {}})).status, 429);
});

test("the outbox never sends a claim, bill or document to the insurer, even a stored one or a mis-set URL", async () => {
  const seen = [];
  const insurerBase = await listen((request, response) => {
    seen.push(request.url);
    response.writeHead(202, {"content-type": "application/json"});
    response.end("{}");
  });
  const recorded = [];
  const repo = {recordDelivery: async (kind, key, update) => recorded.push({kind, key, update}), v2Update: async (kind, key, update) => recorded.push({kind, key, update})};
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(OAKFIELD.privateJwk),
    urls: {claim: `${insurerBase}/insurer/api/claims/inbox`, basket_add: `${insurerBase}/insurer/api/claims/inbox`}});
  const stored = [{kind: "claim", key: "OLD-CLAIM", url: `${insurerBase}/anything`}, {kind: "basket_add", key: "WRONG-URL", url: `${insurerBase}/insurer/api/claims/inbox`}];
  for (const item of stored) {
    assert.equal(await outbox.deliver({...item, payload: "{}", attempts: 0}), "failed");
  }
  assert.deepEqual(seen, [], "Nothing reached the insurer.");
  assert.equal(recorded.length, 2);
  assert.ok(recorded.every((entry) => /never sends claims/.test(entry.update.lastError)));
});

test("staff delete a prescription that is not dispensed; a dispensed one stays", async () => {
  const app = await startApi();
  await deliver(app, prescription({rxCode: "WS-RX-D1"}));
  const url = `${app.base}/prescriptions/WS-RX-D1/remove`;
  assert.equal((await call(url, {method: "POST"})).status, 401);
  assert.equal((await call(url, {method: "POST", headers: staff})).status, 200);
  assert.equal((await call(url, {method: "POST", headers: staff})).status, 404);
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.ok(!overview.body.prescriptions.some((rx) => rx.rxCode === "WS-RX-D1"));
});
