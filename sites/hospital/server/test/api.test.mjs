// Checks the hospital's API on the in-memory repository, without Postgres. CareID
// tokens, the hospital's provider key and the insurer / Donor Circle inboxes are all
// test stand-ins made here.
// Run from sites/hospital/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import { Readable } from "node:stream";
import test, { after } from "node:test";
import { HospitalApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { Formulary } from "../src/formulary.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";
import { ProviderThreads } from "../src/threads.js";
import { HospitalService } from "../src/hospital-service.js";
import { HospitalV2 } from "../../js/hospital-v2.js";

const STAFF = "test-staff-code";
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
const HOSPITAL = keyPair("provider-hospital-2026-11");
const CLINIC = keyPair("provider-clinic-2026-11");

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

/** Start the hospital API with test stand-ins. */
async function startApi(options = {}) {
  const repo = new MemoryRepository();
  const insurer = await inbox();
  const donors = await inbox();
  const registry = await inbox();
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(HOSPITAL.privateJwk),
    urls: {claim: insurer.url, donors: donors.url, record_push: registry.url, notify: registry.url, basket_add: registry.url}});
  await new HospitalService({repo: repo, outbox: outbox}).prepare();
  const api = new HospitalApi({
    repo: repo,
    outbox: outbox,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
    senders: new SenderVerifier({providers: async () => [{key: "clinic", name: "Willow Street Clinic", type: "clinic", status: "verified", kid: CLINIC.publicJwk.kid, publicJwk: CLINIC.publicJwk}]}),
    staffCode: STAFF,
    log: () => undefined,
    ...options,
  });
  const base = `${await listen(api.handle)}/hospital/api`;
  if (options.demo !== false) {
    const loaded = await call(`${base}/demo/load`, {method: "POST", body: {}});
    assert.equal(loaded.status, 200);
  }
  return {base, repo, outbox, insurer, donors, registry};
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

/** The first free slot in a department, from the public API. */
async function freeSlot(app, department) {
  const answer = await call(`${app.base}/slots?department=${department}`);
  assert.equal(answer.status, 200);
  return answer.body.slots[0].slotId;
}

test("health and the public state: beds, ER wait, amenities, insurers, no patients", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "alderbrook-general-hospital-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.equal(state.body.er.waitMinutes, 45);
  assert.deepEqual(state.body.beds.map((row) => row.type), ["general", "maternity", "paediatric", "icu", "isolation"]);
  // ICU: 12 beds, 10 occupied, 0 cleaning.
  assert.equal(state.body.beds.find((row) => row.type === "icu").free, 2);
  assert.equal(state.body.insurers[0].name, "Meridian Health Mutual");
  assert.equal(state.body.amenities.find((item) => item.key === "parking").spacesFree, 63);
  const text = JSON.stringify(state.body);
  for (const secret of ["CR-100", "MHM-", "APT-"]) {
    assert.ok(!text.includes(secret), `The public state contains ${secret}.`);
  }
});

test("slots: filtered by department and language, refused for Emergency and bad dates; booked ones disappear", async () => {
  const app = await startApi();
  const answer = await call(`${app.base}/slots?department=cardiology&language=polish`);
  assert.equal(answer.status, 200);
  assert.ok(answer.body.slots.length > 0);
  assert.ok(answer.body.slots.every((slot) => slot.specialist === "Dr Tomasz Nowak"));
  assert.equal((await call(`${app.base}/slots?department=emergency`)).status, 422);
  assert.equal((await call(`${app.base}/slots?department=cardiology&date=2020-01-01`)).status, 422);
  assert.equal((await call(`${app.base}/slots?department=cardiology&date=26-11-2026`)).body.field, "date");
  const slotId = await freeSlot(app, "radiology");
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId}, headers: bearer("CR-1002", ["appointments:write"])});
  assert.equal(booked.status, 201);
  const after = await call(`${app.base}/slots?department=radiology`);
  assert.ok(!after.body.slots.some((slot) => slot.slotId === slotId));
});

test("CareID: tokens are checked for signature, scope and expiry", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/appointments`)).status, 401);
  assert.equal((await call(`${app.base}/appointments`, {headers: {authorization: "Bearer abc.def.ghi"}})).status, 401);
  assert.equal((await call(`${app.base}/appointments`, {headers: bearer("CR-1001", ["appointments:write"])})).status, 403);
  const expired = bearer("CR-1001", ["records:read"], {exp: Math.floor(Date.now() / 1000) - 120});
  assert.equal((await call(`${app.base}/appointments`, {headers: expired})).status, 401);
  const wrongIssuer = bearer("CR-1001", ["records:read"], {iss: "https://evil.example"});
  assert.equal((await call(`${app.base}/appointments`, {headers: wrongIssuer})).status, 401);
  // A token signed by another key with the registry's kid.
  const forged = token("CR-1001", ["records:read"]).split(".");
  forged[2] = Buffer.alloc(64, 1).toString("base64url");
  assert.equal((await call(`${app.base}/appointments`, {headers: {authorization: `Bearer ${forged.join(".")}`}})).status, 401);
});

test("patients book, list and cancel only their own and their dependants' appointments", async () => {
  const app = await startApi();
  const slotId = await freeSlot(app, "oncology");
  const write = ["appointments:write", "records:read"];
  // Maria Rossi (CR-1003) books for her son Jonas (CR-1004).
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId, patientId: "CR-1004"}, headers: bearer("CR-1003", write)});
  assert.equal(booked.status, 201);
  assert.equal(booked.body.appointment.patientId, "CR-1004");
  assert.equal(booked.body.appointment.status, "booked");
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId}, headers: bearer("CR-1002", write)})).status, 409);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId, patientId: "CR-1004"}, headers: bearer("CR-1001", write)})).status, 403);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId: "nope"}, headers: bearer("CR-1001", write)})).status, 422);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId, extra: 1}, headers: bearer("CR-1001", write)})).status, 422);
  const mine = await call(`${app.base}/appointments/mine`, {headers: bearer("CR-1003", ["records:read"])});
  assert.ok(mine.body.appointments.some((item) => item.id === booked.body.appointment.id));
  assert.ok(mine.body.appointments.every((item) => ["CR-1003", "CR-1004"].includes(item.patientId)));
  const others = await call(`${app.base}/appointments`, {headers: bearer("CR-1001", ["records:read"])});
  assert.ok(others.body.appointments.every((item) => item.patientId === "CR-1001"));
  const id = booked.body.appointment.id;
  assert.equal((await call(`${app.base}/appointments/${id}/cancel`, {method: "POST", headers: bearer("CR-1001", write)})).status, 404);
  const cancelled = await call(`${app.base}/appointments/${id}/cancel`, {method: "POST", headers: bearer("CR-1003", write)});
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.appointment.status, "cancelled");
  assert.equal((await call(`${app.base}/appointments/${id}/cancel`, {method: "POST", headers: bearer("CR-1003", write)})).status, 409);
});

test("staff complete a visit: discharge summary and invoice pushed to the registry, lines to the claim basket, nothing to the insurer", async () => {
  const app = await startApi();
  const slotId = await freeSlot(app, "orthopaedics");
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId, reason: "Knee pain"}, headers: bearer("CR-1001", ["appointments:write"])});
  assert.deepEqual(booked.body.share.granteeKey, "hospital");
  assert.ok(booked.body.needs.includes("condition"));
  const id = booked.body.appointment.code;
  assert.equal((await call(`${app.base}/appointments/${id}/complete`, {method: "POST", body: {}})).status, 401);
  assert.equal((await call(`${app.base}/appointments/${id}/complete`, {method: "POST", body: {admitDays: -1}, headers: staff})).status, 422);
  const done = await call(`${app.base}/appointments/${id}/complete`, {method: "POST", body: {admitDays: 2, summary: "Arthroscopy, home with crutches.", diagnosis: "Torn meniscus"}, headers: staff});
  assert.equal(done.status, 200);
  assert.equal(done.body.appointment.status, "completed");
  assert.equal(done.body.claim, null);
  assert.equal(done.body.record.kind, "discharge");
  // SPEC-VISIT €90 + 2 × ADMIT-DAY €420 = €930.
  assert.equal(done.body.invoice.total, "€930.00");
  assert.deepEqual(done.body.delivery.map((item) => item.status), ["sent", "sent", "sent", "sent"]);
  assert.equal(app.insurer.received.length, 0, "No claim goes straight to the insurer.");
  const sent = app.registry.received.map((item) => JSON.parse(item.body));
  assert.deepEqual(sent.map((item) => item.type), ["record.push", "record.push", "basket.add", "basket.add"]);
  assert.equal(sent[0].kind, "discharge");
  assert.equal(sent[0].document.mime, "application/pdf");
  assert.equal(sent[1].kind, "invoice");
  assert.deepEqual(sent.slice(2).map((item) => [item.serviceCode, item.amountCents]), [["SPEC-VISIT", 9000], ["ADMIT-DAY", 84000]]);
  assert.deepEqual(sent[2].recordRefs, [done.body.invoice.code, done.body.record.ref]);
  const jws = Jws.parse(app.registry.received[0].headers["x-carerelay-signature"]);
  assert.equal(jws.payloadText, app.registry.received[0].body, "The signature covers the exact body.");
  assert.ok(Jws.verifyWith(jws, HOSPITAL.publicJwk));
  assert.equal((await call(`${app.base}/appointments/${id}/complete`, {method: "POST", body: {}, headers: staff})).status, 409);
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.visits[0].invoiceCode, done.body.invoice.code);
});

test("an ER visit is billed as ER-VISIT; an unreachable registry leaves the pushes queued and the outbox retries them", async () => {
  const app = await startApi();
  app.registry.status = 503;
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId: await freeSlot(app, "radiology")}, headers: bearer("CR-1002", ["appointments:write"])});
  const done = await call(`${app.base}/appointments/${booked.body.appointment.id}/complete`, {method: "POST", body: {viaEmergency: true, icuDays: 1}, headers: staff});
  assert.equal(done.body.invoice.total, "€1,610.00");
  assert.equal(done.body.record.kind, "discharge");
  assert.ok(done.body.delivery.every((item) => item.status === "queued"));
  const tried = app.registry.received.length;
  await app.outbox.runDue();
  assert.equal(app.registry.received.length, tried, "Not due yet.");
  app.registry.status = 202;
  app.outbox.now = () => Date.now() + 5 * 60000;
  await app.outbox.runDue();
  const rows = await app.repo.v2Rows("outbound");
  assert.ok(rows.every((row) => row.status === "sent"));
  assert.deepEqual(rows.filter((row) => row.kind === "basket_add").map((row) => JSON.parse(row.payload).serviceCode), ["ER-VISIT", "ICU-DAY"]);
});

test("v2 reads: who treats what, slots in the clinic's shape, wards; bookings of slots, beds and amenities with grants", async () => {
  const app = await startApi();
  const knee = await call(`${app.base}/find?condition=${encodeURIComponent("knee injury")}`);
  assert.equal(knee.body.specialities[0].code, "orthopaedics");
  assert.equal(knee.body.clinic.city, "Alderbrook");
  const chest = await call(`${app.base}/find?condition=chest%20pain`);
  assert.equal(chest.body.emergency, true);
  assert.equal(chest.body.specialities[0].code, "emergency");
  assert.equal((await call(`${app.base}/find?condition=x`)).status, 422);
  const earliest = await call(`${app.base}/slots/earliest?speciality=oncology`);
  assert.equal(earliest.status, 200);
  const slot = earliest.body.doctors.flatMap((doctor) => doctor.slots)[0];
  assert.equal(slot.speciality, "oncology");
  const day = await call(`${app.base}/slots/day?speciality=oncology&date=${slot.date}`);
  assert.ok(day.body.slots.some((item) => item.slotId === slot.slotId));
  const check = await call(`${app.base}/slots/check?doctor=${slot.doctorId}&date=${slot.date}&time=${slot.time}`);
  assert.equal(check.body.free, true);
  const who = bearer("CR-1001", ["appointments:write", "records:read"]);
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId: slot.slotId}, headers: who});
  const grant = await call(`${app.base}/appointments/${booked.body.appointment.code}`, {method: "PATCH", body: {grantCode: "GR-ABC123"}, headers: who});
  assert.equal(grant.body.appointment.grantCode, "GR-ABC123");
  assert.equal((await call(`${app.base}/appointments/${booked.body.appointment.code}`, {method: "PATCH", body: {grantCode: "GR-ABC123"}, headers: bearer("CR-1002", ["appointments:write"])})).status, 404);
  const wards = await call(`${app.base}/wards`);
  const birch = wards.body.wards.find((ward) => ward.id === "birch");
  assert.equal(birch.free, 4);
  const bed = await call(`${app.base}/bed-bookings`, {method: "POST", body: {wardId: "birch", fromDate: slot.date, reason: "Planned knee surgery"}, headers: who});
  assert.equal(bed.status, 201);
  assert.equal(bed.body.share.appointmentRef, bed.body.booking.code);
  assert.equal((await call(`${app.base}/wards`)).body.wards.find((ward) => ward.id === "birch").free, 3);
  assert.equal((await call(`${app.base}/bed-bookings`, {method: "POST", body: {wardId: "icu", fromDate: slot.date}, headers: who})).status, 422);
  assert.equal((await call(`${app.base}/bed-bookings/${bed.body.booking.code}`, {method: "PATCH", body: {grantCode: "GR-BED123"}, headers: who})).body.booking.grantCode, "GR-BED123");
  const parking = await call(`${app.base}/amenity-bookings`, {method: "POST", body: {amenity: "parking-day", date: slot.date}, headers: who});
  assert.equal(parking.status, 201);
  assert.equal(parking.body.invoice.total, "€12.00");
  assert.deepEqual(app.registry.received.map((item) => JSON.parse(item.body).type), ["record.push", "basket.add"]);
  const free = await call(`${app.base}/amenity-bookings`, {method: "POST", body: {amenity: "interpreter", date: slot.date}, headers: who});
  assert.equal(free.body.invoice, null);
  // The patient can read their own stays back, and nobody else can.
  const stays = await call(`${app.base}/me/stays`, {headers: who});
  assert.equal(stays.status, 200);
  assert.equal(stays.body.beds.length, 1);
  assert.equal(stays.body.beds[0].wardName, "Birch Ward");
  assert.equal(stays.body.amenities.length, 2);
  assert.equal((await call(`${app.base}/me/stays`, {headers: bearer("CR-1002", ["records:read"])})).body.beds.length, 0);
  assert.equal((await call(`${app.base}/me/stays`)).status, 401);
  const mine = await call(`${app.base}/appointments`, {headers: who});
  assert.deepEqual([mine.body.beds.length, mine.body.amenities.length], [1, 2]);
});

test("referrals in: only a verified clinic's signed message is taken, once, and the patient is told through the registry", async () => {
  const app = await startApi();
  const message = JSON.stringify({type: "carerelay.referral", referralCode: "WS-REF-ABC123", provider: "clinic", providerName: "Willow Street Clinic", patientId: "CR-1001",
    speciality: "Cardiology", urgency: "soon", note: "Palpitations, ECG abnormal.", referredBy: "Dr Ana Ruiz", fromAppointment: "APT-ABCDEF", sentAt: new Date().toISOString()});
  const signedBy = (key) => ({"content-type": "application/json", "x-carerelay-provider": "clinic", "x-carerelay-signature": new ProviderSigner(key.privateJwk).sign(message)});
  assert.equal((await call(`${app.base}/referrals/inbox`, {method: "POST", body: message, headers: signedBy(HOSPITAL)})).status, 401);
  const first = await call(`${app.base}/referrals/inbox`, {method: "POST", body: message, headers: signedBy(CLINIC)});
  assert.equal(first.status, 201);
  assert.equal(first.body.referral.department, "cardiology");
  const notify = JSON.parse(app.registry.received[0].body);
  assert.equal(notify.type, "notify");
  assert.match(notify.title, /Willow Street Clinic referred you to Alderbrook General Hospital \(Cardiology\)/);
  const again = await call(`${app.base}/referrals/inbox`, {method: "POST", body: message, headers: signedBy(CLINIC)});
  assert.equal(again.body.duplicate, true);
  assert.equal(app.registry.received.length, 1);
  assert.equal((await call(`${app.base}/staff/overview`, {headers: staff})).body.referrals.length, 1);
});

test("blood requests: urgent ones go signed to the Donor Circle, routine ones do not", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/blood-requests`, {method: "POST", body: {bloodGroup: "O-"}, headers: {"x-staff-code": "wrong"}})).status, 401);
  assert.equal((await call(`${app.base}/blood-requests`, {method: "POST", body: {bloodGroup: "Q", component: "red_cells", units: 2, urgency: "urgent"}, headers: staff})).status, 422);
  const urgent = await call(`${app.base}/blood-requests`, {method: "POST", body: {bloodGroup: "O-", component: "red_cells", units: 4, urgency: "emergency", wardId: "icu"}, headers: staff});
  assert.equal(urgent.status, 201);
  assert.equal(urgent.body.request.donorsStatus, "sent");
  const sent = app.donors.received[0];
  assert.ok(Jws.verifyWith(Jws.parse(sent.headers["x-carerelay-signature"]), HOSPITAL.publicJwk));
  const message = JSON.parse(sent.body);
  assert.deepEqual([message.requestRef, message.bloodGroup, message.units, message.area], [urgent.body.request.ref, "O-", 4, "Alderbrook"]);
  assert.ok(Date.parse(message.neededBy) > Date.now());
  const routine = await call(`${app.base}/blood-requests`, {method: "POST", body: {bloodGroup: "A+", component: "plasma", units: 1, urgency: "routine"}, headers: staff});
  assert.equal(routine.body.request.donorsStatus, "not_needed");
  assert.equal(app.donors.received.length, 1);
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(overview.body.bloodRequests.length, 2);
});

test("staff update the ER wait and a ward's beds, within the ward's size", async () => {
  const app = await startApi();
  const er = await call(`${app.base}/staff/er`, {method: "POST", body: {waitMinutes: 80, patientsWaiting: 20}, headers: staff});
  assert.equal(er.body.er.waitLabel, "about 1 h 20 min");
  const ward = await call(`${app.base}/staff/wards/icu`, {method: "POST", body: {occupied: 12, cleaning: 0}, headers: staff});
  assert.equal(ward.body.beds.find((row) => row.type === "icu").free, 0);
  assert.equal((await call(`${app.base}/staff/wards/icu`, {method: "POST", body: {occupied: 12, cleaning: 1}, headers: staff})).status, 422);
  assert.equal((await call(`${app.base}/staff/wards/nope`, {method: "POST", body: {occupied: 1, cleaning: 0}, headers: staff})).status, 404);
});

test("limits: 8 KB bodies, JSON only, CORS allow-list, rate limits, no staff code configured", async () => {
  const app = await startApi({limits: {perMinute: 1000, staffFailuresPerMinute: 2}});
  const big = await call(`${app.base}/blood-requests`, {method: "POST", body: "x".repeat(9000), headers: staff});
  assert.equal(big.status, 413);
  const notJson = await call(`${app.base}/blood-requests`, {method: "POST", body: "{", headers: staff});
  assert.equal(notJson.status, 400);
  const hub = await fetch(`${app.base}/appointments`, {method: "OPTIONS", headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(hub.status, 204);
  assert.equal(hub.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
  assert.match(hub.headers.get("access-control-allow-headers"), /authorization/);
  assert.equal((await fetch(`${app.base}/state`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  for (let i = 0; i < 2; i += 1) {
    assert.equal((await call(`${app.base}/staff/overview`, {headers: {"x-staff-code": "guess"}})).status, 401);
  }
  assert.equal((await call(`${app.base}/staff/overview`, {headers: {"x-staff-code": "guess"}})).status, 429);
  assert.equal((await call(`${app.base}/nothing`)).status, 404);
  const closed = await startApi({staffCode: ""});
  assert.equal((await call(`${closed.base}/staff/overview`, {headers: staff})).status, 503);
  const limited = await startApi({limits: {perMinute: 2}});
  await call(`${limited.base}/state`);
  await call(`${limited.base}/state`);
  assert.equal((await call(`${limited.base}/state`)).status, 429);
});

test("seed appointments exist for the demo patients", async () => {
  const app = await startApi();
  const overview = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.deepEqual(overview.body.appointments.map((item) => item.patientId).sort(), ["CR-1001", "CR-1002", "CR-1004"]);
});

test("staff reset-demo clears to the clean default; demo/load brings the seeded appointments back", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId: await freeSlot(app, "oncology")}, headers: bearer("CR-1001", ["appointments:write", "claims:submit"])});
  assert.equal(booked.status, 201);
  await call(`${app.base}/appointments/${booked.body.appointment.id}/complete`, {method: "POST", body: {}, headers: staff});
  await call(`${app.base}/blood-requests`, {method: "POST", body: {bloodGroup: "O-", component: "red_cells", units: 2, urgency: "routine"}, headers: staff});
  await call(`${app.base}/staff/er`, {method: "POST", body: {waitMinutes: 200, patientsWaiting: 40}, headers: staff});
  await call(`${app.base}/staff/wards/icu`, {method: "POST", body: {occupied: 12, cleaning: 0}, headers: staff});
  const before = await call(`${app.base}/staff/overview`, {headers: staff});
  assert.equal(before.body.appointments.length, 4);
  assert.ok(before.body.visits.length >= 1 && before.body.bloodRequests.length === 1);
  const reset = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: staff});
  assert.equal(reset.status, 200);
  assert.equal(reset.body.reset.appointments, 0);
  assert.deepEqual([reset.body.appointments.length, app.repo.registrations.length], [0, 0]);
  const loaded = await call(`${app.base}/demo/load`, {method: "POST", body: {}, headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(loaded.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
  assert.equal(loaded.body.counts.appointments, 3);
  assert.deepEqual((await call(`${app.base}/staff/overview`, {headers: staff})).body.appointments.map((item) => [item.patientId, item.status]).sort(), [["CR-1001", "booked"], ["CR-1002", "booked"], ["CR-1004", "booked"]]);
  assert.deepEqual([reset.body.visits.length, reset.body.outbound.length, reset.body.bloodRequests.length], [0, 0, 0]);
  assert.equal(app.repo.registrations.length, 4);
  assert.deepEqual(await app.repo.dueMessages("9999-12-31T00:00:00.000Z"), []);
  const state = await call(`${app.base}/state`);
  assert.equal(state.body.er.waitMinutes, 45);
  assert.equal(state.body.bedsFree, 24);
  assert.ok((await freeSlot(app, "oncology")).length > 0);
});

test("doctors' portal: PIN sign-in, own list, versioned notes, doctor-booked lab order to Clearpath, rx, blood, invoice to the basket", async () => {
  const lab = await inbox();
  const app = await startApi();
  app.outbox.urls.lab_order = lab.url;
  const slotId = await freeSlot(app, "orthopaedics");
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId, reason: "Knee pain"}, headers: bearer("CR-1001", ["appointments:write"])});
  const id = booked.body.appointment ? booked.body.appointment.code : assert.fail(JSON.stringify(booked.body));
  const doctorId = (await app.repo.appointment(id)).specialistId;
  const pin = HospitalV2.DEMO_PINS[doctorId];
  assert.ok(Number(pin) >= 2501);
  const as = {"x-doctor-id": doctorId, "x-doctor-pin": pin};
  assert.equal((await call(`${app.base}/doctor/me`, {headers: {...as, "x-doctor-pin": "0000"}})).status, 401);
  assert.equal((await call(`${app.base}/doctor/me`, {headers: as})).body.doctor.id, doctorId);
  const day = await call(`${app.base}/doctor/today?date=${booked.body.appointment.date}`, {headers: as});
  assert.ok(day.body.appointments.some((row) => row.code === id));
  const other = {"x-doctor-id": "marsh", "x-doctor-pin": "2501"};
  assert.equal((await call(`${app.base}/doctor/appointments/${id}`, {headers: other})).status, 404);
  const opened = await call(`${app.base}/doctor/appointments/${id}`, {headers: as});
  assert.equal(opened.body.shared.status, "none");
  for (const version of [1, 2]) {
    const note = await call(`${app.base}/doctor/appointments/${id}/note`, {method: "POST", body: {summary: `Seen, v${version}.`, diagnosis: "Ectopic beats"}, headers: as});
    assert.equal(note.status, 201);
    assert.equal(note.body.note.version, version);
  }
  const order = await call(`${app.base}/doctor/appointments/${id}/lab-orders`, {method: "POST", body: {tests: ["LAB-CBC"], mode: "doctor_booked"}, headers: as});
  assert.equal(order.status, 201);
  const booking = JSON.parse(lab.received[0].body);
  assert.equal(booking.type, "lab.booking");
  assert.equal(booking.provider, "hospital");
  const rx = await call(`${app.base}/doctor/appointments/${id}/prescriptions`, {method: "POST", body: {items: [{medicine: "Bisoprolol", strength: "2.5 mg", form: "tablets", doseCode: "OD-AM", unitsPerDose: 1, days: 28}]}, headers: as});
  assert.equal(rx.status, 201);
  assert.deepEqual(rx.body.prescription.items, [{medicine: "Bisoprolol", strength: "2.5 mg", form: "tablets", qty: 28, dosage: "One tablet, once a day in the morning for 28 days."}]);
  const blood = await call(`${app.base}/doctor/appointments/${id}/blood-requests`, {method: "POST", body: {bloodGroup: "O-", component: "red_cells", units: 2, urgency: "urgent"}, headers: as});
  assert.equal(blood.status, 201);
  assert.equal(app.donors.received.length, 1);
  const invoice = await call(`${app.base}/doctor/appointments/${id}/invoice`, {method: "POST", headers: as});
  assert.equal(invoice.status, 201);
  const sent = app.registry.received.map((item) => JSON.parse(item.body));
  assert.ok(sent.some((item) => item.type === "basket.add"));
  assert.deepEqual(sent.filter((item) => item.issuerRef === `${id}-NOTE`).map((item) => item.version), [1, 2]);
  const after = await call(`${app.base}/doctor/appointments/${id}`, {headers: as});
  assert.equal(after.body.notes.length, 2);
  assert.equal(after.body.invoice.code, invoice.body.invoice.code);
  assert.equal(after.body.appointment.status, "completed");
});

test("agent mesh: a partner's 30-minute hold takes a free slot off every read, REF code only", async () => {
  const app = await startApi();
  const slot = (await call(`${app.base}/slots/earliest?speciality=oncology`)).body.doctors.flatMap((doctor) => doctor.slots)[0];
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: slot.slotId, date: slot.date, ref: "CR-1001"}})).status, 422);
  const held = await call(`${app.base}/holds`, {method: "POST", body: {slotId: slot.slotId, date: slot.date, ref: "REF-AB12CD"}});
  assert.equal(held.status, 201);
  const day = await call(`${app.base}/slots/day?speciality=oncology&date=${slot.date}`);
  assert.ok(!day.body.slots.some((item) => item.slotId === slot.slotId));
  // One booking path: the older GET slots lists the same slotIds as v2, never a held one.
  const old = await call(`${app.base}/slots?department=oncology&date=${slot.date}`);
  assert.ok(old.body.slots.length && !old.body.slots.some((item) => item.slotId === slot.slotId), "GET slots lists a held slot.");
  const v2ids = day.body.slots.map((item) => item.slotId);
  assert.ok(old.body.slots.every((item) => v2ids.includes(item.slotId)), "GET slots lists a slot v2 does not.");
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: slot.slotId, date: slot.date, ref: "REF-ZZ99ZZ"}})).status, 409);
  // The patient turns the hold into a booking with its REF code; anyone else is refused.
  const patient = bearer("CR-1002", ["appointments:write"]);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId: slot.slotId}, headers: patient})).status, 409);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId: slot.slotId, ref: "REF-ZZ99ZZ"}, headers: patient})).status, 409);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId: slot.slotId, ref: "REF-AB12CD"}, headers: patient})).status, 201);
});

test("clean default: no patient data on start; demo/load and demo/clear are public, need JSON and are rate limited", async () => {
  const app = await startApi({demo: false});
  assert.equal((await call(`${app.base}/staff/overview`, {headers: staff})).body.appointments.length, 0);
  assert.deepEqual((await call(`${app.base}/appointments`, {headers: bearer("CR-1001", ["records:read"])})).body.appointments, []);
  assert.ok((await freeSlot(app, "cardiology")).length > 0);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: "{"})).status, 400);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).body.counts.appointments, 3);
  const cleared = await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  assert.deepEqual([cleared.status, cleared.body.counts.appointments], [200, 0]);
  assert.equal((await call(`${app.base}/staff/overview`, {headers: staff})).body.appointments.length, 0);
  await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  await call(`${app.base}/demo/clear`, {method: "POST", body: {}});
  assert.equal((await call(`${app.base}/demo/clear`, {method: "POST", body: {}})).status, 429);
});

// ---- the formulary: doctors choose, the server computes ------------------------------------

/** Book an orthopaedics visit and return {id, as} (the appointment code and its doctor's headers). */
async function bookedDoctor(app) {
  const booked = await call(`${app.base}/appointments`, {method: "POST", body: {slotId: await freeSlot(app, "orthopaedics"), reason: "Knee pain"}, headers: bearer("CR-1001", ["appointments:write"])});
  const id = booked.body.appointment.code;
  const doctorId = (await app.repo.appointment(id)).specialistId;
  return {id, as: {"x-doctor-id": doctorId, "x-doctor-pin": HospitalV2.DEMO_PINS[doctorId]}};
}

test("formulary endpoint is for signed-in doctors only", async () => {
  const app = await startApi();
  const {as} = await bookedDoctor(app);
  for (const path of ["doctor/formulary", "staff/formulary"]) {
    assert.equal((await call(`${app.base}/${path}`)).status, 401);
    assert.equal((await call(`${app.base}/${path}`, {headers: staff})).status, 401, "A staff code is not a doctor sign-in.");
    assert.equal((await call(`${app.base}/${path}`, {headers: {...as, "x-doctor-pin": "0000"}})).status, 401);
    const ok = await call(`${app.base}/${path}`, {headers: as});
    assert.equal(ok.status, 200);
    assert.ok(ok.body.formulary.medicines.length >= 30);
    assert.deepEqual(ok.body.formulary.durations, [3, 5, 7, 10, 14, 28, 30, 60, 90]);
    assert.ok(ok.body.formulary.medicines.find((m) => m.name === "Bisoprolol").forms[0].strengths.includes("2.5 mg"));
  }
});

test("prescribing: the server computes qty and the dosage text; unknown medicine and free-text dosage or qty are refused naming the field", async () => {
  const app = await startApi({limits: {writesPerMinute: 200}});
  const {id, as} = await bookedDoctor(app);
  const post = (body) => call(`${app.base}/doctor/appointments/${id}/prescriptions`, {method: "POST", body, headers: as});
  const AMOX = {medicine: "Amoxicillin", strength: "500 mg", form: "capsules", doseCode: "BD", unitsPerDose: 1, days: 7};
  const ok = await post({items: [AMOX, {medicine: "paracetamol", strength: "500 mg", form: "tablets", doseCode: "PRN-6H", unitsPerDose: 2, days: 3, note: "With food."}]});
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.prescription.items[0], {medicine: "Amoxicillin", strength: "500 mg", form: "capsules", qty: 14, dosage: "One capsule, twice a day for 7 days."});
  assert.deepEqual([ok.body.prescription.items[1].qty, ok.body.prescription.items[1].dosage], [24, "Two tablets, when needed, at most every 6 hours (no more than 4 times in 24 hours) for 3 days. Note: With food."]);
  const refused = async (line, field) => {
    const answer = await post({items: [line]});
    assert.equal(answer.status, 422, JSON.stringify(answer.body));
    assert.equal(answer.body.field, field);
  };
  await refused({...AMOX, medicine: "Unobtainium"}, "items[0].medicine");
  await refused({...AMOX, strength: "5 g"}, "items[0].strength");
  await refused({...AMOX, form: "gel"}, "items[0].form");
  await refused({...AMOX, doseCode: "QDS"}, "items[0].doseCode");
  await refused({...AMOX, unitsPerDose: 5}, "items[0].unitsPerDose");
  await refused({...AMOX, days: 9}, "items[0].days");
  await refused({...AMOX, dosage: "Take it whenever"}, "items[0].dosage");
  await refused({...AMOX, qty: 99}, "items[0].qty");
  await refused({medicine: "Bisoprolol", strength: "2.5 mg", qty: 28, dosage: "One daily."}, "items[0].qty");
  await refused({...AMOX, note: "x".repeat(121)}, "items[0].note");
  assert.equal((await post({items: [AMOX, AMOX]})).body.field, "items[1].medicine");
  assert.equal((await post({items: []})).body.field, "items");
});

test("the formulary covers everything the three pharmacies stock, with the same names and strengths", async () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const {HarbourCatalogue} = await import(`${root}pharmacy-harbour/js/harbour-catalogue.js`);
  const {LindenData} = await import(`${root}pharmacy-linden/js/linden-data.js`);
  const {OakfieldFormulary} = await import(`${root}pharmacy-oakfield/js/oakfield-formulary.js`);
  const stocked = [
    ...HarbourCatalogue.PRODUCTS.map((p) => [HarbourCatalogue.INGREDIENTS[p.ingredient].name, p.form, p.strength]),
    ...LindenData.PRODUCTS.map((p) => [LindenData.GENERICS[p.generic].name, p.form, p.strength]),
    ...OakfieldFormulary.LINES.map((p) => [OakfieldFormulary.DRUGS[p.drug].name, p.form, p.strength]),
  ].filter(([name]) => name !== "Plasters");
  for (const [name, form, strength] of stocked) {
    const entry = Formulary.medicine(name);
    assert.ok(entry, `${name} is not in the formulary`);
    assert.ok(entry.forms.some((f) => f.form === form && f.strengths.includes(strength)), `${name} ${strength} ${form} is not in the formulary`);
  }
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
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(HOSPITAL.privateJwk),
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
  const threads = new ProviderThreads({repo: {}, outbox: {signer: new ProviderSigner(HOSPITAL.privateJwk), fetchFn}, registryUrl, provider: "hospital",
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
  assert.equal(sent[0].init.headers["x-carerelay-provider"], "hospital");
  assert.ok(Jws.verifyWith(Jws.parse(sent[0].init.headers["x-carerelay-signature"]), HOSPITAL.publicJwk));
  // A stored thread that points at an insurer (old data) is never answered.
  await threads.insert({id: "TH-1", fromKey: "insurer", replyUrl: "https://carerelay-api.example/insurer/api/threads/inbox", ref: "DR-1", patientId: "CR-1001", subject: "Old", body: "Old", linkRef: null, status: "open", reply: null, delivery: null, receivedAt: "2026-11-24T10:00:00Z", answeredAt: null});
  const old = await staff("staff/threads/TH-1/reply", {document: {title: "bill.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4").toString("base64")}});
  assert.equal(old.status, 409);
  assert.equal(sent.length, 1, "Nothing was sent to the insurer.");
});
