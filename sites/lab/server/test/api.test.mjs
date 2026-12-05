// Checks Clearpath Diagnostics' API on the in-memory repository, without Postgres. CareID
// tokens, the registry's provider list, the clinic's and the lab's keys and the insurer's
// inbox are all test stand-ins made here.
// Run from sites/lab/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { LabRules } from "../../js/lab-rules.js";
import { LabApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";
import { ProviderThreads } from "../src/threads.js";

// Today is Tuesday 2026-11-24, so the bookable days run from Wed 25 Nov to Tue 15 Dec.
LabRules.now = () => new Date(2026, 10, 24, 9, 0, 0);

const STAFF = "test-staff-code";
const running = [];
after(() => Promise.all(running.map((close) => close())));

function keyPair(kid) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {
    privateJwk: {...privateKey.export({format: "jwk"}), kid: kid},
    publicJwk: {...publicKey.export({format: "jwk"}), kid: kid, alg: "ES256", use: "sig"},
    privateKey: privateKey,
  };
}

const REGISTRY = keyPair("careid-test");
const CLINIC = keyPair("provider-clinic-2026-11");
const PHARMACY = keyPair("provider-pharmacy-linden-2026-11");
const LAB = keyPair("provider-lab-2026-11");

const PROVIDERS = [
  {key: "clinic", name: "Willow Street Family Clinic", type: "clinic", status: "verified", kid: CLINIC.publicJwk.kid, publicJwk: CLINIC.publicJwk},
  {key: "pharmacy-linden", name: "Linden Pharmacy", type: "pharmacy", status: "verified", kid: PHARMACY.publicJwk.kid, publicJwk: PHARMACY.publicJwk},
  {key: "hospital", name: "Alderbrook General Hospital", type: "hospital", status: "suspended", publicJwk: keyPair("h").publicJwk},
];

function token(sub, scope, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: CareIdVerifier.ISSUER, sub: sub, name: "Test", scope: scope, aud: "carerelay", iat: now, exp: now + 900, jti: "t", ...extra};
  const input = `${Jws.b64(JSON.stringify({alg: "ES256", typ: "JWT", kid: "careid-test"}))}.${Jws.b64(JSON.stringify(claims))}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: REGISTRY.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  running.push(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

/** A fake insurer inbox that records each request; its status can be switched. */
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

async function startApi(options = {}) {
  const repo = new MemoryRepository();
  const insurer = await inbox();
  let clock = Date.now();
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(LAB.privateJwk), urls: {claim: insurer.url}, now: () => clock});
  const registry = {up: true};
  const api = new LabApi({
    repo: repo,
    outbox: outbox,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
    senders: new SenderVerifier({providers: async () => {
      if (!registry.up) {
        throw new Error("down");
      }
      return PROVIDERS;
    }}),
    staffCode: STAFF,
    log: () => undefined,
    ...options,
  });
  const base = `${await listen(api.handle)}/lab/api`;
  if (options.demo !== false) {
    assert.equal((await call(`${base}/demo/load`, {method: "POST", body: {}})).status, 200);
  }
  return {base, repo, outbox, insurer, registry, advance: (ms) => {
    clock += ms;
  }};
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

/** The clinic's carerelay.lab-order message, exactly as sites/clinic/README.md shows it. */
function labOrder(overrides = {}) {
  return {
    type: "carerelay.lab-order",
    orderCode: "WS-LAB-3Q8M",
    provider: "clinic",
    providerName: "Willow Street Family Clinic",
    patientId: "CR-1001",
    tests: ["LAB-LIPID"],
    clinicalNote: "Fasting lipid profile after starting atorvastatin.",
    orderedBy: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
    sentAt: "2026-11-24T10:00:00.000Z",
    ...overrides,
  };
}

/** Send a signed message to the inbox. */
function sendOrder(app, body, {key = CLINIC, provider = "clinic", tamper = false} = {}) {
  const text = JSON.stringify(body);
  const signature = new ProviderSigner(key.privateJwk).sign(text);
  return call(`${app.base}/orders/inbox`, {
    method: "POST",
    body: tamper ? text.replace("LAB-LIPID", "LAB-CBC") : text,
    headers: {"x-carerelay-signature": signature, "x-carerelay-provider": provider},
  });
}

test("health and the public state, with no patient data", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "clearpath-diagnostics-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.equal(state.body.today.date, "2026-11-24");
  assert.equal(state.body.bookableDates.first, "2026-11-25");
  assert.ok(state.body.tests.some((t) => t.code === "LAB-MRI-KNEE" && t.referralRequired && t.insurerPreApproval));
  assert.ok(!JSON.stringify(state.body).includes("CR-100"));
});

test("slots: fasting tests only early, imaging never at home, the window and parameters checked", async () => {
  const app = await startApi();
  const lipid = await call(`${app.base}/slots?test=LAB-LIPID&date=2026-11-25&home=0&site=central`);
  assert.equal(lipid.status, 200);
  assert.equal(lipid.body.slots[0].time, "07:00");
  assert.equal(lipid.body.slots.at(-1).time, "10:30");
  assert.equal(lipid.body.slots[0].placesLeft, 2);
  const cbc = await call(`${app.base}/slots?test=LAB-CBC&date=2026-11-25`);
  assert.equal(cbc.body.slots.at(-1).time, "17:15");
  const home = await call(`${app.base}/slots?test=LAB-LIPID&date=2026-11-25&home=1`);
  assert.deepEqual(home.body.slots.map((slot) => slot.slotId), ["home.north.2026-11-25.0700", "home.north.2026-11-25.0900"]);
  assert.equal((await call(`${app.base}/slots?test=LAB-MRI-KNEE&date=2026-11-25&home=1`)).status, 422);
  assert.match((await call(`${app.base}/slots?test=LAB-CBC&date=2026-11-24`)).body.reason, /Wed, Nov 25, 2026 to Tue, Dec 15, 2026/);
  assert.equal((await call(`${app.base}/slots?test=LAB-CBC&date=2026-11-25&x=1`)).status, 400);
  // Sunday: none, with the next dates offered.
  const sunday = await call(`${app.base}/slots?test=LAB-MRI-KNEE&date=2026-11-29`);
  assert.equal(sunday.body.slots.length, 0);
  assert.equal(sunday.body.nextDatesWithSlots[0].date, "2026-11-30");
});

test("the orders inbox takes the clinic's signed carerelay.lab-order, once", async () => {
  const app = await startApi();
  const first = await sendOrder(app, labOrder());
  assert.equal(first.status, 201);
  assert.equal(first.body.orderCode, "WS-LAB-3Q8M");
  assert.equal((await sendOrder(app, labOrder())).body.duplicate, true);
  assert.equal((await sendOrder(app, labOrder({tests: ["LAB-CBC"]}))).status, 409);
  const stored = await app.repo.getOrder("WS-LAB-3Q8M");
  assert.equal(stored.note, "Fasting lipid profile after starting atorvastatin.");
  assert.equal(stored.sender, "clinic");
  // Refusals.
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ1"}), {tamper: true})).status, 401);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ2"}), {key: PHARMACY})).status, 401);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ3", provider: "pharmacy-linden"}), {key: PHARMACY, provider: "pharmacy-linden"})).status, 403);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ4"}), {provider: "hospital"})).status, 401);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ5"}), {provider: "nobody"})).status, 401);
  assert.equal((await sendOrder(app, {...labOrder({orderCode: "WS-LAB-ZZZ6"}), extra: 1})).status, 400);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ7", tests: ["LAB-PET"]}))).status, 422);
  assert.equal((await sendOrder(app, labOrder({orderCode: "WS-LAB-ZZZ8", provider: "hospital"}))).status, 403);
  const unsigned = await call(`${app.base}/orders/inbox`, {method: "POST", body: labOrder({orderCode: "WS-LAB-ZZZ9"}), headers: {"x-carerelay-provider": "clinic"}});
  assert.equal(unsigned.status, 401);
  assert.equal(await app.repo.getOrder("WS-LAB-ZZZ1"), null);
  app.registry.up = false;
  const fresh = await startApi();
  fresh.registry.up = false;
  assert.equal((await sendOrder(fresh, labOrder())).status, 503);
});

test("CareID: own orders and reports only, guardians see dependants, scopes checked", async () => {
  const app = await startApi();
  await sendOrder(app, labOrder());
  assert.equal((await call(`${app.base}/my/orders`)).status, 401);
  assert.equal((await call(`${app.base}/my/orders`, {headers: {authorization: "Bearer abc.def.ghi"}})).status, 401);
  assert.equal((await call(`${app.base}/my/orders`, {headers: bearer("CR-1001", ["appointments:write"])})).status, 403);
  const expired = await call(`${app.base}/my/orders`, {headers: bearer("CR-1001", ["records:read"], {exp: 1000})});
  assert.equal(expired.status, 401);
  const wrongAud = await call(`${app.base}/my/orders`, {headers: bearer("CR-1001", ["records:read"], {aud: "other"})});
  assert.equal(wrongAud.status, 401);
  const mine = await call(`${app.base}/my/orders`, {headers: bearer("CR-1001", ["records:read"])});
  assert.deepEqual(mine.body.orders.map((order) => order.code).sort(), ["WS-LAB-2M7D", "WS-LAB-3Q8M"]);
  assert.equal(mine.body.orders.find((order) => order.code === "WS-LAB-3Q8M").tests[0].status, "ordered");
  assert.ok(!JSON.stringify(mine.body).includes("CR-1003"));
  const reports = await call(`${app.base}/my/reports`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(reports.body.reports.length, 1);
  const cbc = reports.body.reports[0];
  assert.equal(cbc.test.code, "LAB-CBC");
  assert.deepEqual(cbc.values[0], {analyte: "Haemoglobin", value: 14.1, unit: "g/dL", referenceRange: "12–17.5 g/dL", flag: null});
  assert.match(cbc.summary, /All 4 values are within their reference ranges\. .*discuss your results with your doctor/);
  const maria = await call(`${app.base}/my/reports`, {headers: bearer("CR-1003", ["records:read"])});
  assert.deepEqual(maria.body.patientIds, ["CR-1003", "CR-1004"]);
  assert.equal(maria.body.reports[0].values[0].flag, "H");
  assert.match(maria.body.reports[0].summary, /HbA1c is high \(46 mmol\/mol; reference 20–41 mmol\/mol\)/);
  // guardian_of in the token counts too.
  const sam = await call(`${app.base}/my/orders`, {headers: bearer("CR-1002", ["records:read"], {guardian_of: ["CR-1001"]})});
  assert.ok(sam.body.orders.some((order) => order.code === "WS-LAB-3Q8M"));
});

test("bookings: fasting, ownership, one booking per test, slot capacity", async () => {
  const app = await startApi();
  await sendOrder(app, labOrder());
  const alex = bearer("CR-1001", ["appointments:write", "claims:submit"]);
  const book = (headers, body) => call(`${app.base}/bookings`, {method: "POST", body: body, headers: headers});
  assert.equal((await book({}, {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-25.0700"})).status, 401);
  const late = await book(alex, {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-25.1100"});
  assert.equal(late.status, 422);
  assert.match(late.body.reason, /fasting/);
  assert.equal((await book(alex, {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-29.0700"})).status, 422);
  assert.equal((await book(bearer("CR-1002", ["appointments:write"]), {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-25.0700"})).status, 404);
  const booked = await book(alex, {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-25.0700"});
  assert.equal(booked.status, 201);
  assert.equal(booked.body.booking.claimsConsent, true);
  assert.equal(booked.body.booking.where, "Clearpath Central, 3 Lantern Row, Alderbrook");
  assert.match(booked.body.preparation[0].preparation, /10–12 hours/);
  assert.equal((await book(alex, {orderCode: "WS-LAB-3Q8M", slotId: "central.draw.2026-11-25.0715"})).status, 409);
  // Two more orders fill the slot (2 places).
  await sendOrder(app, labOrder({orderCode: "WS-LAB-0002", patientId: "CR-1002", tests: ["LAB-CBC"]}));
  await sendOrder(app, labOrder({orderCode: "WS-LAB-0003", patientId: "CR-1002", tests: ["LAB-HBA1C"]}));
  const sam = bearer("CR-1002", ["appointments:write"]);
  assert.equal((await book(sam, {orderCode: "WS-LAB-0002", slotId: "central.draw.2026-11-25.0700"})).status, 201);
  assert.equal((await book(sam, {orderCode: "WS-LAB-0003", slotId: "central.draw.2026-11-25.0700"})).status, 409);
  const slots = await call(`${app.base}/slots?test=LAB-HBA1C&date=2026-11-25&site=central`);
  assert.equal(slots.body.slots[0].time, "07:15");
  // The MRI cannot go in a blood slot, nor at home.
  const kneeOwner = bearer("CR-1002", ["appointments:write"]);
  assert.equal((await book(kneeOwner, {orderCode: "AGH-LAB-8K4N", slotId: "home.north.2026-11-25.0700"})).status, 422);
  assert.equal((await book(kneeOwner, {orderCode: "AGH-LAB-8K4N", slotId: "central.mri.2026-11-25.0800"})).status, 201);
  assert.equal((await book(alex, {orderCode: "WS-LAB-3Q8M", slotId: "nowhere.draw.2026-11-25.0700"})).status, 422);
});

test("staff: collect, release a report; no claim goes to the insurer (v2 rule 4)", async () => {
  const app = await startApi();
  await sendOrder(app, labOrder());
  const booked = await call(`${app.base}/bookings`, {method: "POST", body: {orderCode: "WS-LAB-3Q8M", slotId: "home.north.2026-11-25.0700"}, headers: bearer("CR-1001", ["appointments:write", "claims:submit"])});
  assert.equal(booked.status, 201);
  assert.equal((await call(`${app.base}/staff/overview`)).status, 401);
  assert.equal((await call(`${app.base}/staff/overview`, {headers: {"x-staff-code": "nope"}})).status, 401);
  const values = {total: 5.8, ldl: 3.9, hdl: 1.2, triglycerides: 1.5};
  const early = await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: values}, headers: staff});
  assert.equal(early.status, 409);
  const id = booked.body.booking.id;
  assert.equal((await call(`${app.base}/bookings/${id}/collected`, {method: "POST", headers: staff})).status, 200);
  assert.equal((await call(`${app.base}/bookings/${id}/collected`, {method: "POST", headers: staff})).status, 409);
  assert.equal((await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: {...values, ldl: "high"}}, headers: staff})).status, 422);
  assert.equal((await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: {...values, glucose: 5}}, headers: staff})).status, 422);
  const released = await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: values}, headers: staff});
  assert.equal(released.status, 201);
  assert.deepEqual(released.body.report.flags, ["Total cholesterol: H", "LDL cholesterol: H"]);
  // CareRelay v2: the lab never claims from the insurer itself; the bill goes to the basket.
  assert.equal(released.body.claim.status, "not_sent");
  assert.match(released.body.claim.reason, /claim basket/);
  assert.equal(app.insurer.received.length, 0);
  assert.equal((await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: values}, headers: staff})).status, 409);
  const reports = await call(`${app.base}/my/reports`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(reports.body.reports[0].test.code, "LAB-LIPID");
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.claims[0].status, "not_sent");
  assert.equal(overview.body.orders.find((order) => order.code === "WS-LAB-3Q8M").tests[0].status, "resulted");
});

test("self-pay and claimable results are both logged not_sent; nothing is queued for the insurer", async () => {
  const app = await startApi();
  await sendOrder(app, labOrder({tests: ["LAB-LIPID", "CPD-TSH"]}));
  const walk = await call(`${app.base}/orders/WS-LAB-3Q8M/walk-in`, {method: "POST", headers: staff});
  assert.equal(walk.status, 201);
  assert.deepEqual(walk.body.booking.tests, ["LAB-LIPID", "CPD-TSH"]);
  const lipid = await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: {total: 4.1, ldl: 2.2, hdl: 1.4, triglycerides: 1.0}}, headers: staff});
  assert.equal(lipid.body.claim.status, "not_sent");
  assert.match(lipid.body.report.summary, /All 4 values/);
  const tsh = await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "CPD-TSH", values: {tsh: 2.1}}, headers: staff});
  assert.equal(tsh.body.claim.status, "not_sent");
  assert.match(tsh.body.claim.reason, /Self-pay/);
  app.advance(61000);
  await app.outbox.runDue();
  assert.equal(app.insurer.received.length, 0);
});

test("no consent, no claim; body limit, CORS and staff code without config", async () => {
  const app = await startApi();
  await sendOrder(app, labOrder({orderCode: "WS-LAB-0009", patientId: "CR-1002", tests: ["LAB-CBC"]}));
  const booked = await call(`${app.base}/bookings`, {method: "POST", body: {orderCode: "WS-LAB-0009", slotId: "northgate.draw.2026-11-25.0730"}, headers: bearer("CR-1002", ["appointments:write"])});
  await call(`${app.base}/bookings/${booked.body.booking.id}/collected`, {method: "POST", headers: staff});
  const released = await call(`${app.base}/orders/WS-LAB-0009/result`, {method: "POST", body: {values: {haemoglobin: 11.2, wbc: 5, platelets: 200, mcv: 85}}, headers: staff});
  assert.equal(released.body.claim.status, "not_sent");
  assert.match(released.body.report.summary, /Haemoglobin is low/);
  assert.equal(app.insurer.received.length, 0);
  const big = await call(`${app.base}/orders/inbox`, {method: "POST", body: JSON.stringify({x: "a".repeat(9000)}), headers: {"x-carerelay-provider": "clinic"}});
  assert.equal(big.status, 413);
  const hub = await fetch(`${app.base}/my/orders`, {method: "OPTIONS", headers: {origin: "https://hub.care.example.invalid"}});
  assert.equal(hub.status, 204);
  assert.match(hub.headers.get("access-control-allow-headers"), /authorization/);
  const evil = await fetch(`${app.base}/my/orders`, {method: "OPTIONS", headers: {origin: "https://evil.example"}});
  assert.equal(evil.status, 403);
  const plain = await startApi({staffCode: ""});
  assert.equal((await call(`${plain.base}/staff/overview`, {headers: staff})).status, 503);
  const error = await call(`${app.base}/nope`);
  assert.equal(error.status, 404);
});

test("staff reset-demo clears every patient record; demo/load puts the seeded orders, bookings, reports and claims back", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  assert.equal((await call(`${app.base}/staff/reset-demo`)).status, 405);
  const start = (await call(`${app.base}/staff/overview`, {headers: staff})).body;
  await sendOrder(app, labOrder());
  const booked = await call(`${app.base}/bookings`, {method: "POST", body: {orderCode: "WS-LAB-3Q8M", slotId: "home.north.2026-11-25.0700"}, headers: bearer("CR-1001", ["appointments:write", "claims:submit"])});
  await call(`${app.base}/bookings/${booked.body.booking.id}/collected`, {method: "POST", headers: staff});
  await call(`${app.base}/orders/WS-LAB-3Q8M/result`, {method: "POST", body: {testCode: "LAB-LIPID", values: {total: 5.8, ldl: 3.9, hdl: 1.2, triglycerides: 1.5}}, headers: staff});
  assert.equal((await app.repo.listClaims()).length, 3);
  const cleared = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: staff});
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.reset, {orders: 0, bookings: 0, claims: 0});
  assert.deepEqual([app.repo.labBookings.length, app.repo.labReports.length, app.repo.invoices.length], [0, 0, 0]);
  const loaded = await call(`${app.base}/demo/load`, {method: "POST", body: {}, headers: {origin: "https://hub.care.example.invalid"}});
  assert.equal(loaded.headers.get("access-control-allow-origin"), "https://hub.care.example.invalid");
  assert.deepEqual(loaded.body.counts, {orders: 3, bookings: 2, claims: 2});
  const reset = {body: (await call(`${app.base}/staff/overview`, {headers: staff})).body};
  assert.deepEqual(reset.body.orders.map((order) => order.code).sort(), ["AGH-LAB-8K4N", "WS-LAB-2M7D", "WS-LAB-5H2C"]);
  assert.equal(await app.repo.getOrder("WS-LAB-3Q8M"), null);
  assert.deepEqual(reset.body.orders, start.orders);
  assert.deepEqual(reset.body.bookings, start.bookings);
  assert.deepEqual(reset.body.claims, start.claims);
  assert.equal((await app.repo.listReports(null)).length, 2);
  // The order can arrive again after the reset.
  assert.equal((await sendOrder(app, labOrder())).status, 201);
});

test("clean default: no patient records on start; demo/clear empties them again; both are rate limited", async () => {
  const app = await startApi({demo: false});
  const overview = (await call(`${app.base}/staff/overview`, {headers: staff})).body;
  assert.deepEqual([overview.orders.length, overview.bookings.length, overview.claims.length], [0, 0, 0]);
  assert.deepEqual((await call(`${app.base}/my/reports`, {headers: bearer("CR-1001", ["records:read"])})).body.reports, []);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
  assert.ok(app.repo.labReports.length > 0);
  assert.equal((await call(`${app.base}/demo/clear`, {method: "POST", body: {}})).status, 200);
  assert.deepEqual([app.repo.orders.length, app.repo.labReports.length, app.repo.labBookings.length], [0, 0, 0]);
  for (let i = 0; i < 3; i += 1) {
    await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  }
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
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(LAB.privateJwk),
    urls: {claim: `${insurerBase}/insurer/api/claims/inbox`, basket_add: `${insurerBase}/insurer/api/claims/inbox`}});
  const stored = [{kind: "claim", key: "OLD-CLAIM", url: `${insurerBase}/anything`}, {kind: "basket_add", key: "WRONG-URL", url: `${insurerBase}/insurer/api/claims/inbox`}];
  for (const item of stored) {
    assert.equal(await outbox.deliver({...item, payload: "{}", attempts: 0}), "failed");
  }
  assert.deepEqual(seen, [], "Nothing reached the insurer.");
  assert.equal(recorded.length, 2);
  assert.ok(recorded.every((entry) => /never sends claims/.test(entry.update.lastError)));
});

// ---- provider threads: only the patient (through the registry) asks; replies go to the registry, never the insurer ----

function registrySigned(text, key = REGISTRY) {
  const input = `${Buffer.from(JSON.stringify({alg: "ES256", kid: "careid-test"})).toString("base64url")}.${Buffer.from(text).toString("base64url")}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: key.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

test("provider threads: a patient's request, relayed by the registry, opens a thread; the reply goes back to the registry only; the insurer cannot ask or be answered", async () => {
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({url, init});
    return {ok: true, status: 201};
  };
  const registryUrl = "https://registry.test/registry/api/threads/inbox";
  const threads = new ProviderThreads({repo: {}, outbox: {signer: new ProviderSigner(LAB.privateJwk), fetchFn}, registryUrl, provider: "lab",
    careId: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})})});
  const inbox = (text, headers) => threads.route(Object.assign(Readable.from([text]), {method: "POST", headers: {"content-type": "application/json", ...headers}}), "threads/inbox", () => null);
  const asked = JSON.stringify({type: "doc.request", patientId: "CR-1001", ref: "PT-7", subject: "Itemised bill", body: "Please send my itemised bill for my claim."});
  const viaRegistry = (text, key) => inbox(text, {"x-carerelay-provider": "registry", "x-carerelay-signature": registrySigned(text, key)});
  // The insurer cannot ask a provider for a document, whoever signs it.
  const insurerAsk = JSON.stringify({type: "doc.request", patientId: "CR-1001", ref: "DR-7", subject: "Claim X: document needed", body: "Send the itemised bill."});
  const asInsurer = await inbox(insurerAsk, {"x-carerelay-provider": "insurer", "x-carerelay-signature": new ProviderSigner(CLINIC.privateJwk).sign(insurerAsk)});
  assert.equal(asInsurer.status, 403);
  assert.equal((await viaRegistry(insurerAsk)).status, 422, "Even through the registry the ref must be the patient's PT- request.");
  assert.equal((await inbox(asked, {"x-carerelay-provider": "registry", "x-carerelay-signature": registrySigned(asked, {...REGISTRY, privateKey: keyPair("careid-test").privateKey})})).status, 401);
  assert.equal((await inbox(asked, {"x-carerelay-provider": "registry", "x-carerelay-signature": registrySigned(`${asked} `)})).status, 401);
  const opened = await viaRegistry(asked);
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  assert.equal((await viaRegistry(asked)).body.duplicate, true);
  const staff = (path, body) => threads.route(Object.assign(Readable.from([JSON.stringify(body ?? {})]), {method: path.endsWith("reply") ? "POST" : "GET", headers: {}}), path, () => null);
  const list = (await staff("staff/threads")).body.threads;
  assert.equal(list.length, 1);
  assert.equal(list[0].fromKey, "registry");
  assert.equal((await staff(`staff/threads/${list[0].id}/reply`, {body: "Attached."})).status, 422);
  const reply = await staff(`staff/threads/${list[0].id}/reply`, {body: "Attached.", document: {title: "bill.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4").toString("base64")}});
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, registryUrl, "The reply goes to the registry, into the patient's thread.");
  assert.equal(JSON.parse(sent[0].init.body).ref, "PT-7");
  assert.equal(sent[0].init.headers["x-carerelay-provider"], "lab");
  assert.ok(Jws.verifyWith(Jws.parse(sent[0].init.headers["x-carerelay-signature"]), LAB.publicJwk));
  // A stored thread that points at an insurer (old data) is never answered.
  await threads.insert({id: "TH-1", fromKey: "insurer", replyUrl: "https://carerelay-api.example/insurer/api/threads/inbox", ref: "DR-1", patientId: "CR-1001", subject: "Old", body: "Old", linkRef: null, status: "open", reply: null, delivery: null, receivedAt: "2026-11-24T10:00:00Z", answeredAt: null});
  const old = await staff("staff/threads/TH-1/reply", {document: {title: "bill.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4").toString("base64")}});
  assert.equal(old.status, 409);
  assert.equal(sent.length, 1, "Nothing was sent to the insurer.");
});
