// Checks the clinic's API on the in-memory repository, without Postgres. CareID tokens,
// the clinic's provider key and the pharmacy, lab and insurer inboxes are all test
// stand-ins made here.
// Run from sites/clinic/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { ClinicApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";
import { ProviderThreads } from "../src/threads.js";

const STAFF = "test-staff-code";
// 2026-11-24 is a Tuesday: online booking runs 2026-11-25 to 2026-12-22.
const CLOCK = () => new Date("2026-11-24T10:00:00Z");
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
const OTHER = keyPair("careid-test");
const CLINIC = keyPair("provider-clinic-2026-11");

/** A CareID token signed with the test registry key (or another key). */
function token(sub, scope, extra = {}, key = REGISTRY.privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: CareIdVerifier.ISSUER, sub: sub, name: "Test", scope: scope, aud: "carerelay", iat: now, exp: now + 900, jti: "t", ...extra};
  const input = `${Jws.b64(JSON.stringify({alg: "ES256", typ: "JWT", kid: "careid-test"}))}.${Jws.b64(JSON.stringify(claims))}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: key, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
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

/**
 * A stand-in for the public API host: every site's inbox, recording each request by
 * path. Its answer can be switched, to stand for an unreachable receiver.
 */
async function apiHost() {
  const host = {received: [], status: 202};
  host.url = await listen(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    host.received.push({path: request.url, headers: request.headers, body: body});
    response.writeHead(host.status, {"content-type": "application/json"});
    response.end(JSON.stringify(host.status < 300 ? {ok: true} : {ok: false, reason: "down"}));
  });
  return host;
}

async function startApi(options = {}) {
  const repo = new MemoryRepository();
  const host = await apiHost();
  const outbox = new Outbox({repo: repo, signer: options.signer === undefined ? new ProviderSigner(CLINIC.privateJwk) : options.signer, now: options.now});
  const api = new ClinicApi({
    repo: repo,
    outbox: outbox,
    apiHost: host.url,
    clock: CLOCK,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
    staffCode: STAFF,
    log: () => undefined,
    ...options.api,
  });
  const base = `${await listen(api.handle)}/clinic/api`;
  if (options.demo !== false) {
    assert.equal((await call(`${base}/demo/load`, {method: "POST", body: {}})).status, 200);
  }
  return {base, repo, outbox, host};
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

const ALL = ["records:read", "appointments:write", "prescriptions:send", "claims:submit", "consent:share"];
const bearer = (sub, scope = ALL, extra) => ({authorization: `Bearer ${token(sub, scope, extra)}`});
const staff = {"x-staff-code": STAFF};

/**
 * Check a signed message as a receiver would: the provider header, and an ES256
 * signature by the clinic's key over the exact body.
 */
function assertSigned(received) {
  assert.equal(received.headers["x-carerelay-provider"], "clinic");
  const parsed = Jws.parse(received.headers["x-carerelay-signature"]);
  assert.equal(parsed.header.kid, "provider-clinic-2026-11");
  assert.equal(parsed.payloadText, received.body);
  assert.ok(Jws.verifyWith(parsed, CLINIC.publicJwk));
  return JSON.parse(received.body);
}

test("health and the public state: doctors, services, hours, no patient", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "willow-street-clinic-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.equal(state.body.doctors.length, 7);
  assert.equal(state.body.openingHours[5].hours, "09:00–12:00, nurse clinic only");
  assert.equal(state.body.services[0].serviceCode, "GP-VISIT");
  for (const secret of ["CR-10", "MHM-", "WS-RX", "Atorvastatin"]) {
    assert.ok(!JSON.stringify(state.body).includes(secret));
  }
  const broken = await startApi();
  broken.repo.ping = async () => {
    throw new Error("down");
  };
  assert.equal((await call(`${broken.base}/health`)).status, 503);
});

test("slots: filters, booked slots left out, the booking window, bad queries", async () => {
  const app = await startApi();
  const wednesday = await call(`${app.base}/slots?date=2026-11-25&type=video`);
  assert.equal(wednesday.status, 200);
  // Only slots the v2 booking path accepts: one of the 7 video sessions is booked in the v2 seed.
  assert.equal(wednesday.body.count, 6);
  const v2day = (await call(`${app.base}/slots/day?date=2026-11-25`)).body.slots.map((slot) => slot.slotId);
  assert.ok(wednesday.body.slots.every((slot) => v2day.includes(slot.slotId)));
  const dubois = await call(`${app.base}/slots?date=2026-11-26&doctor=np-dubois`);
  assert.ok(!dubois.body.slots.some((slot) => slot.time === "10:00"));
  assert.equal((await call(`${app.base}/slots?date=2026-11-24`)).status, 422);
  assert.equal((await call(`${app.base}/slots?date=2026-12-23`)).status, 422);
  assert.equal((await call(`${app.base}/slots?date=2026-12-22`)).status, 200);
  assert.equal((await call(`${app.base}/slots?date=2026-11-25&type=home`)).body.field, "type");
  assert.equal((await call(`${app.base}/slots`)).body.field, "date");
});

test("CareID: a missing, forged, expired, wrong-audience or under-scoped token is refused", async () => {
  const app = await startApi();
  const url = `${app.base}/me/prescriptions`;
  assert.equal((await call(url)).status, 401);
  assert.equal((await call(url, {headers: {authorization: `Bearer ${token("CR-1001", ALL, {}, OTHER.privateKey)}`}})).status, 401);
  assert.equal((await call(url, {headers: bearer("CR-1001", ALL, {exp: Math.floor(Date.now() / 1000) - 120})})).status, 401);
  assert.equal((await call(url, {headers: bearer("CR-1001", ALL, {aud: "elsewhere"})})).status, 401);
  assert.equal((await call(url, {headers: bearer("CR-1001", ALL, {iss: "https://evil.example"})})).status, 401);
  const noScope = await call(url, {headers: bearer("CR-1001", ["appointments:write"])});
  assert.equal(noScope.status, 403);
  assert.match(noScope.body.reason, /records:read/);
});

test("patients see only their own records; a guardian also sees the child's", async () => {
  const app = await startApi();
  const alex = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(alex.status, 200);
  assert.deepEqual(alex.body.prescriptions.map((rx) => rx.code), ["WS-RX-7F3K"]);
  assert.deepEqual(alex.body.prescriptions[0].medicines, [{name: "Atorvastatin", strength: "20 mg", form: "tablets", quantity: 28, dosage: "One tablet, once a day at night for 28 days."}]);
  assert.equal(alex.body.prescriptions[0].status, "issued");
  const labs = await call(`${app.base}/me/lab-orders`, {headers: bearer("CR-1001", ["records:read"])});
  assert.deepEqual(labs.body.labOrders[0].tests, [{code: "LAB-LIPID", name: "Cholesterol (lipid profile)"}]);
  const sam = await call(`${app.base}/me`, {headers: bearer("CR-1002", ["records:read"])});
  assert.ok(!JSON.stringify(sam.body).includes("CR-1001"));
  assert.ok(!JSON.stringify(sam.body).includes("Atorvastatin"));
  // Maria (CR-1003) is Jonas's (CR-1004) guardian in the clinic's register.
  const maria = await call(`${app.base}/me/visits`, {headers: bearer("CR-1003", ["records:read"])});
  assert.deepEqual(maria.body.patientIds.sort(), ["CR-1003", "CR-1004"]);
  assert.ok(maria.body.visits.some((visit) => visit.id === "WS-V-9P7C" && visit.patientNotes.includes("inhaler")));
  const repeats = await call(`${app.base}/me/repeat-requests`, {headers: bearer("CR-1003", ["records:read"])});
  assert.equal(repeats.body.repeatRequests[0].id, "WS-RR-6T4P");
  const jonas = await call(`${app.base}/me/visits`, {headers: bearer("CR-1004", ["records:read"])});
  assert.deepEqual(jonas.body.patientIds, ["CR-1004"]);
  assert.ok(!JSON.stringify(jonas.body).includes("CR-1003"));
});

test("booking: a free slot for yourself or your child, never a taken slot or a stranger", async () => {
  const app = await startApi();
  const slot = (await call(`${app.base}/slots?date=2026-11-25&doctor=dr-okafor&type=video`)).body.slots[0];
  const booked = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1001", ["appointments:write", "claims:submit"]), body: {slotId: slot.slotId, reasonCategory: "test-results"}});
  assert.equal(booked.status, 201);
  assert.equal(booked.body.visit.status, "booked");
  assert.equal(booked.body.visit.type, "video");
  assert.equal(app.repo.visits.at(-1).claimsConsent, true);
  const again = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1002", ["appointments:write"]), body: {slotId: slot.slotId, reasonCategory: "check-up"}});
  assert.equal(again.status, 409);
  const after = await call(`${app.base}/slots?date=2026-11-25&doctor=dr-okafor&type=video`);
  assert.ok(!after.body.slots.some((item) => item.slotId === slot.slotId));
  const forChild = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1003", ["appointments:write"]), body: {slotId: "2026-11-27-1430-dr-lindqvist", reasonCategory: "child-health", patientId: "CR-1004"}});
  assert.equal(forChild.status, 201);
  assert.equal(app.repo.visits.at(-1).claimsConsent, false);
  const stranger = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1002", ["appointments:write"]), body: {slotId: "2026-11-27-1500-dr-lindqvist", reasonCategory: "check-up", patientId: "CR-1001"}});
  assert.equal(stranger.status, 403);
  // A token's guardian_of also counts.
  const viaToken = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1002", ["appointments:write"], {guardian_of: ["CR-1004"]}), body: {slotId: "2026-11-27-1500-dr-lindqvist", reasonCategory: "child-health", patientId: "CR-1004"}});
  assert.equal(viaToken.status, 201);
  for (const [body, field] of [
    [{slotId: "2026-11-25-0915-dr-okafor", reasonCategory: "check-up"}, "slotId"],
    [{slotId: "2026-11-29-0900-np-dubois", reasonCategory: "check-up"}, "slotId"],
    [{slotId: "2026-11-24-1600-dr-okafor", reasonCategory: "check-up"}, "slotId"],
    [{slotId: "2026-11-25-0830-dr-okafor", reasonCategory: "chat"}, "reasonCategory"],
    [{slotId: "2026-11-25-0830-dr-okafor", reasonCategory: "check-up", symptoms: "x"}, "symptoms"],
  ]) {
    const refused = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1001", ["appointments:write"]), body: body});
    assert.equal(refused.status, 422, JSON.stringify(body));
    assert.equal(refused.body.field, field);
  }
});

test("sending a prescription: a signed POST to the chosen pharmacy's inbox, once", async () => {
  const app = await startApi();
  const url = `${app.base}/prescriptions/WS-RX-7F3K/send`;
  assert.equal((await call(url, {method: "POST", headers: bearer("CR-1001", ["records:read"]), body: {pharmacy: "pharmacy-harbour"}})).status, 403);
  assert.equal((await call(url, {method: "POST", headers: bearer("CR-1002", ["prescriptions:send"]), body: {pharmacy: "pharmacy-harbour"}})).status, 404);
  assert.equal((await call(url, {method: "POST", headers: bearer("CR-1001", ["prescriptions:send"]), body: {pharmacy: "pharmacy-elsewhere"}})).status, 422);
  const sent = await call(url, {method: "POST", headers: bearer("CR-1001", ["prescriptions:send"]), body: {pharmacy: "pharmacy-harbour"}});
  assert.equal(sent.status, 200);
  assert.deepEqual(sent.body, {ok: true, rxCode: "WS-RX-7F3K", status: "sent", sentTo: "pharmacy-harbour", sentToName: "Harbourside Chemist", delivery: "sent"});
  assert.equal(app.host.received.length, 1);
  assert.equal(app.host.received[0].path, "/pharmacy-harbour/api/prescriptions/inbox");
  const message = assertSigned(app.host.received[0]);
  assert.deepEqual(message, {
    type: "carerelay.prescription",
    rxCode: "WS-RX-7F3K",
    provider: "clinic",
    providerName: "Willow Street Family Clinic",
    pharmacy: "pharmacy-harbour",
    patientId: "CR-1001",
    prescriber: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
    issued: "2026-11-18",
    validUntil: "2027-02-18",
    medicines: [{name: "Atorvastatin", strength: "20 mg", form: "tablets", quantity: 28, dosageText: "One tablet, once a day at night for 28 days."}],
    sentAt: "2026-11-24T10:00:00.000Z",
  });
  const twice = await call(url, {method: "POST", headers: bearer("CR-1001", ["prescriptions:send"]), body: {pharmacy: "pharmacy-linden"}});
  assert.equal(twice.status, 409);
  assert.match(twice.body.reason, /Harbourside Chemist/);
  const mine = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(mine.body.prescriptions[0].sentTo, "pharmacy-harbour");
  assert.equal(mine.body.prescriptions[0].delivery, "sent");
});

test("sending a lab order: a signed POST to Clearpath's inbox", async () => {
  const app = await startApi();
  const url = `${app.base}/lab-orders/WS-LAB-3Q8M/send`;
  assert.equal((await call(url, {method: "POST", headers: bearer("CR-1001", ["prescriptions:send"])})).status, 403);
  const sent = await call(url, {method: "POST", headers: bearer("CR-1001", ["consent:share"])});
  assert.equal(sent.status, 200);
  assert.equal(sent.body.delivery, "sent");
  assert.equal(app.host.received[0].path, "/lab/api/orders/inbox");
  assert.deepEqual(assertSigned(app.host.received[0]), {
    type: "carerelay.lab-order",
    orderCode: "WS-LAB-3Q8M",
    provider: "clinic",
    providerName: "Willow Street Family Clinic",
    patientId: "CR-1001",
    tests: ["LAB-LIPID"],
    clinicalNote: "Fasting lipid profile after starting atorvastatin.",
    orderedBy: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
    sentAt: "2026-11-24T10:00:00.000Z",
  });
  assert.equal((await call(url, {method: "POST", headers: bearer("CR-1001", ["consent:share"])})).status, 409);
});

test("staff: completing a visit puts its signed GP-VISIT bill in the claim basket at the registry, never straight to the insurer", async () => {
  const app = await startApi();
  const url = `${app.base}/visits/WS-V-3H8T/complete`;
  assert.equal((await call(url, {method: "POST"})).status, 401);
  assert.equal((await call(url, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  const done = await call(url, {method: "POST", headers: staff, body: {patientNotes: "Flu vaccine given, left arm."}});
  assert.equal(done.status, 200);
  assert.equal(done.body.claim.status, "sent");
  assert.equal(done.body.claim.targetName, "Alderbrook Care Registry");
  assert.equal(app.host.received[0].path, "/registry/api/basket/inbox");
  assert.ok(!app.host.received.some((item) => item.path.startsWith("/insurer/")));
  const bill = assertSigned(app.host.received[0]);
  assert.match(bill.providerRef, /^WS-CL-[A-Z0-9]{6}$/);
  assert.deepEqual({...bill, providerRef: "X"}, {
    type: "basket.add",
    patientId: "CR-1002",
    providerRef: "X",
    serviceCode: "GP-VISIT",
    description: "GP visit at Willow Street Family Clinic, 2026-11-26",
    amountCents: 4500,
    serviceDate: "2026-11-26",
  });
  assert.equal((await call(url, {method: "POST", headers: staff})).status, 409);
  const sam = await call(`${app.base}/me/visits`, {headers: bearer("CR-1002", ["records:read"])});
  assert.equal(sam.body.visits[0].patientNotes, "Flu vaccine given, left arm.");
  assert.equal(sam.body.visits[0].claimCode, bill.providerRef);
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.outbound[0].ref, bill.providerRef);
  assert.equal(overview.body.outbound[0].status, "sent");
  assert.equal(overview.body.prescriptions.find((rx) => rx.code === "WS-RX-2C9L").sentToName, "Linden Pharmacy");
  // A visit booked without claims:submit also lands in the basket: the patient decides there.
  const slot = "2026-11-25-0830-dr-okafor";
  await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1001", ["appointments:write"]), body: {slotId: slot, reasonCategory: "check-up"}});
  const id = app.repo.visits.at(-1).id;
  const second = await call(`${app.base}/visits/${id}/complete`, {method: "POST", headers: staff});
  assert.equal(second.body.claim.targetName, "Alderbrook Care Registry");
  assert.equal(app.host.received.length, 2);
});

test("an unreachable registry: the bill stays queued and is retried until it is sent", async () => {
  let now = Date.parse("2026-11-24T10:00:00Z");
  const app = await startApi({now: () => now});
  app.host.status = 503;
  const done = await call(`${app.base}/visits/WS-V-6R2N/complete`, {method: "POST", headers: staff});
  assert.equal(done.status, 200);
  assert.equal(done.body.claim.status, "queued");
  assert.match(done.body.claim.lastError, /503/);
  // Not due yet: nothing is sent.
  await app.outbox.runDue();
  assert.equal(app.host.received.length, 1);
  app.host.status = 202;
  now += 61000;
  await app.outbox.runDue();
  assert.equal(app.host.received.length, 2);
  assert.equal(app.host.received[0].body, app.host.received[1].body);
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.outbound[0].status, "sent");
  assert.equal(overview.body.outbound[0].attempts, 2);
});

test("without a signing key, messages stay queued; staff can send one again", async () => {
  const app = await startApi({signer: null});
  const sent = await call(`${app.base}/prescriptions/WS-RX-7F3K/send`, {method: "POST", headers: bearer("CR-1001"), body: {pharmacy: "pharmacy-oakfield"}});
  assert.equal(sent.body.delivery, "queued");
  assert.equal(app.host.received.length, 0);
  const id = app.repo.outbound[0].id;
  app.outbox.signer = new ProviderSigner(CLINIC.privateJwk);
  const retried = await call(`${app.base}/outbound/${id}/retry`, {method: "POST", headers: staff});
  assert.equal(retried.status, 200);
  assert.equal(retried.body.message.status, "sent");
  assert.equal(app.host.received[0].path, "/pharmacy-oakfield/api/prescriptions/inbox");
  assert.equal((await call(`${app.base}/outbound/${id}/retry`, {method: "POST", headers: staff})).status, 409);
});

test("repeat requests: for yourself or your child, with checked fields", async () => {
  const app = await startApi();
  const made = await call(`${app.base}/repeat-requests`, {method: "POST", headers: bearer("CR-1001", ["prescriptions:send"]), body: {medicine: " Atorvastatin 20 mg tablets ", fromPrescription: "WS-RX-7F3K"}});
  assert.equal(made.status, 201);
  assert.equal(made.body.repeatRequest.medicine, "Atorvastatin 20 mg tablets");
  assert.equal(made.body.repeatRequest.status, "received");
  assert.equal((await call(`${app.base}/repeat-requests`, {method: "POST", headers: bearer("CR-1002", ["prescriptions:send"]), body: {medicine: "Atorvastatin", fromPrescription: "WS-RX-7F3K"}})).status, 422);
  assert.equal((await call(`${app.base}/repeat-requests`, {method: "POST", headers: bearer("CR-1002", ["prescriptions:send"]), body: {medicine: "x".repeat(121)}})).status, 422);
  assert.equal((await call(`${app.base}/repeat-requests`, {method: "POST", headers: bearer("CR-1002", ["prescriptions:send"]), body: {medicine: "Salbutamol", patientId: "CR-1004"}})).status, 403);
});

test("safety: body limit, JSON only, CORS allow-list, staff not configured, no stack traces", async () => {
  const app = await startApi();
  const big = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1001"), body: JSON.stringify({slotId: "x".repeat(9000)})});
  assert.equal(big.status, 413);
  const notJson = await fetch(`${app.base}/visits`, {method: "POST", headers: {"content-type": "text/plain", ...bearer("CR-1001")}, body: "hello"});
  assert.equal(notJson.status, 415);
  const broken = await call(`${app.base}/visits`, {method: "POST", headers: bearer("CR-1001"), body: "{"});
  assert.equal(broken.status, 400);
  for (const origin of ["https://carerelay-clinic.vercel.app", "https://carerelay-hub.vercel.app"]) {
    const preflight = await fetch(`${app.base}/me`, {method: "OPTIONS", headers: {origin: origin}});
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin);
    assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/);
  }
  assert.equal((await fetch(`${app.base}/me`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  const plain = await fetch(`${app.base}/state`, {headers: {origin: "https://evil.example"}});
  assert.equal(plain.headers.get("access-control-allow-origin"), null);
  const noStaff = await startApi({api: {staffCode: ""}});
  assert.equal((await call(`${noStaff.base}/staff/overview`, {headers: staff})).status, 503);
  app.repo.allRecords = async () => {
    throw new Error("secret internals at line 42");
  };
  const failed = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(failed.status, 500);
  assert.ok(!JSON.stringify(failed.body).includes("secret"));
  assert.equal((await call(`${app.base}/nothing`)).status, 404);
});

test("rate limits: general requests and wrong staff codes", async () => {
  const app = await startApi({demo: false, api: {limits: {perMinute: 5, staffFailuresPerMinute: 2}}});
  const statuses = [];
  for (let i = 0; i < 6; i += 1) {
    statuses.push((await call(`${app.base}/state`)).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  const other = await startApi({api: {limits: {staffFailuresPerMinute: 2}}});
  const codes = [];
  for (let i = 0; i < 3; i += 1) {
    codes.push((await call(`${other.base}/staff/overview`, {headers: {"x-staff-code": "nope"}})).status);
  }
  assert.deepEqual(codes, [401, 401, 429]);
});

test("staff reset-demo clears every patient record; demo/load puts the seeded visits, prescriptions, lab orders and repeats back", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  const start = await call(`${app.base}/staff/overview`, {headers: staff});
  await call(`${app.base}/prescriptions/WS-RX-7F3K/send`, {method: "POST", headers: bearer("CR-1001"), body: {pharmacy: "pharmacy-harbour"}});
  await call(`${app.base}/lab-orders/WS-LAB-3Q8M/send`, {method: "POST", headers: bearer("CR-1001")});
  await call(`${app.base}/repeat-requests`, {method: "POST", headers: bearer("CR-1001"), body: {medicine: "Atorvastatin 20 mg tablets"}});
  await call(`${app.base}/visits/WS-V-3H8T/complete`, {method: "POST", headers: staff});
  const changed = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.ok(changed.body.outbound.length >= 3);
  assert.equal(changed.body.prescriptions.find((rx) => rx.code === "WS-RX-7F3K").status, "sent");
  const cleared = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: staff});
  assert.equal(cleared.status, 200);
  for (const key of ["visits", "prescriptions", "labOrders", "repeatRequests", "outbound"]) {
    assert.deepEqual(cleared.body[key], [], key);
  }
  assert.deepEqual(app.repo.patients.map((p) => [p.patientId, p.insurerPlan]), [["CR-1001", null]]);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
  const reset = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.deepEqual(reset.body.outbound, []);
  const rx = reset.body.prescriptions.find((item) => item.code === "WS-RX-7F3K");
  assert.equal(rx.status, "issued");
  assert.ok(!rx.sentToName);
  assert.equal(reset.body.labOrders.find((item) => item.code === "WS-LAB-3Q8M").status, "ordered");
  for (const key of ["visits", "prescriptions", "labOrders", "repeatRequests"]) {
    assert.deepEqual(reset.body[key], start.body[key], key);
  }
  assert.deepEqual(await app.repo.dueMessages("9999-12-31T00:00:00.000Z"), []);
});

test("clean default: CR-1001 alone and empty, can still book; demo/load and demo/clear are public and rate limited", async () => {
  const app = await startApi({demo: false});
  const mine = await call(`${app.base}/me`, {headers: bearer("CR-1001")});
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.deepEqual([mine.body.visits.length, mine.body.prescriptions.length], [0, 0]);
  assert.equal(app.repo.appointments.length, 0);
  const loaded = await call(`${app.base}/demo/load`, {method: "POST", body: {}, headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(loaded.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
  assert.ok(app.repo.appointments.length > 0 && app.repo.visits.length > 0 && app.repo.patients.length === 4);
  assert.equal((await call(`${app.base}/demo/clear`, {method: "POST", body: {}})).status, 200);
  assert.deepEqual([app.repo.appointments.length, app.repo.visits.length, app.repo.patients.length], [0, 0, 1]);
  for (let i = 0; i < 2; i += 1) {
    await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  }
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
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
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(CLINIC.privateJwk),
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
  const threads = new ProviderThreads({repo: {}, outbox: {signer: new ProviderSigner(CLINIC.privateJwk), fetchFn}, registryUrl, provider: "clinic",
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
  assert.equal(sent[0].init.headers["x-carerelay-provider"], "clinic");
  assert.ok(Jws.verifyWith(Jws.parse(sent[0].init.headers["x-carerelay-signature"]), CLINIC.publicJwk));
  // A stored thread that points at an insurer (old data) is never answered.
  await threads.insert({id: "TH-1", fromKey: "insurer", replyUrl: "https://carerelay-api.example/insurer/api/threads/inbox", ref: "DR-1", patientId: "CR-1001", subject: "Old", body: "Old", linkRef: null, status: "open", reply: null, delivery: null, receivedAt: "2026-11-24T10:00:00Z", answeredAt: null});
  const old = await staff("staff/threads/TH-1/reply", {document: {title: "bill.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4").toString("base64")}});
  assert.equal(old.status, 409);
  assert.equal(sent.length, 1, "Nothing was sent to the insurer.");
});
