// Checks the clinic's v2 API (docs/care-v2.md step 2) on the in-memory repository:
// search by condition, slots, booking with a share grant, the consent-gated doctor
// portal and the signed pushes to the registry. Run from sites/clinic/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { ClinicApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Formulary } from "../src/formulary.js";
import { Jws, ProviderSigner } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";

// 2026-11-24 is a Tuesday. Dr Raman, Claire Dubois and Dr Hale work today and have the
// seeded demo appointments.
const CLOCK = () => new Date("2026-11-24T10:00:00Z");
const STAFF = "test-staff-code";
const running = [];
after(() => Promise.all(running.map((close) => close())));

function keyPair(kid) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {privateJwk: {...privateKey.export({format: "jwk"}), kid}, publicJwk: {...publicKey.export({format: "jwk"}), kid, alg: "ES256", use: "sig"}, privateKey};
}

const REGISTRY = keyPair("careid-test");
const CLINIC = keyPair("provider-clinic-2026-11");

function token(sub, scope) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: CareIdVerifier.ISSUER, sub, name: "Test", scope, aud: "carerelay", iat: now, exp: now + 900, jti: "t"};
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

/**
 * The public API host: records every request; GET grants/:code/data answers like the
 * registry (approved → the shared items, anything else → 403).
 */
async function apiHost() {
  const host = {received: [], grants: {}};
  host.url = await listen(async (request, response) => {
    let body = "";
    for await (const chunk of request) {
      body += chunk;
    }
    host.received.push({method: request.method, path: request.url, headers: request.headers, body});
    const grant = /^\/registry\/api\/grants\/(GR-[A-Z0-9]+)\/data$/.exec(request.url);
    let status = 202;
    let answer = {ok: true};
    if (grant) {
      const state = host.grants[grant[1]];
      if (state === "approved") {
        answer = {ok: true, grant: {code: grant[1]}, patient: {id: "CR-1001", name: "Alex Morgan"}, items: [{id: 1, kind: "allergy", label: "Penicillin", detail: "rash", status: "verified"}], records: []};
        status = 200;
      } else {
        answer = {ok: false, reason: `The patient has not shared this (grant is ${state || "unknown"}).`};
        status = state ? 403 : 404;
      }
    }
    response.writeHead(status, {"content-type": "application/json"});
    response.end(JSON.stringify(answer));
  });
  return host;
}

async function startApi(limits = {}) {
  const repo = new MemoryRepository();
  const host = await apiHost();
  const outbox = new Outbox({repo, signer: new ProviderSigner(CLINIC.privateJwk)});
  const api = new ClinicApi({
    repo, outbox, apiHost: host.url, clock: CLOCK, staffCode: STAFF, log: () => undefined, limits,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
  });
  const base = `${await listen(api.handle)}/clinic/api`;
  assert.equal((await call(`${base}/demo/load`, {method: "POST", body: {}})).status, 200);
  return {base, repo, host};
}

async function call(url, {method = "GET", body, headers = {}} = {}) {
  const response = await fetch(url, {
    method, headers: body === undefined ? headers : {"content-type": "application/json", ...headers},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null};
}

const ALL = ["records:read", "appointments:write", "prescriptions:send", "claims:submit", "consent:share"];
const bearer = (sub) => ({authorization: `Bearer ${token(sub, ALL)}`});
const doc = (id, pin) => ({"x-doctor-id": id, "x-doctor-pin": pin});
const OSEI = doc("dr-osei", "2407");
const RAMAN = doc("dr-raman", "2403");

/** Check a signed message as a receiver would and return its parsed body. */
function signed(received) {
  assert.equal(received.headers["x-carerelay-provider"], "clinic");
  const parsed = Jws.parse(received.headers["x-carerelay-signature"]);
  assert.equal(parsed.header.kid, "provider-clinic-2026-11");
  assert.equal(parsed.payloadText, received.body);
  assert.ok(Jws.verifyWith(parsed, CLINIC.publicJwk));
  return JSON.parse(received.body);
}

/** Book Dr Osei's earliest slot for a patient; return the booking answer. */
async function bookOsei(app, patient = "CR-1001") {
  const earliest = await call(`${app.base}/slots/earliest?doctor=dr-osei&count=1`);
  return call(`${app.base}/appointments`, {method: "POST", headers: bearer(patient), body: {slotId: earliest.body.doctors[0].slots[0].slotId, reason: "Wheeze at night"}});
}

/** Book Dr Osei for CR-1001 and return url(what) for that appointment's doctor endpoints. */
async function visitFor(app) {
  const code = (await bookOsei(app)).body.appointment.code;
  return (what) => `${app.base}/doctor/appointments/${code}/${what}`;
}

test("public: catalog, find by condition, earliest slots, slots on a date, a date/time check", async () => {
  const app = await startApi();
  const catalog = await call(`${app.base}/catalog`);
  assert.equal(catalog.body.specialities.length, 6);
  assert.equal(catalog.body.doctors.length, 7);
  assert.equal(typeof catalog.body.clinic.lat, "number");
  assert.deepEqual(catalog.body.specialities.find((s) => s.code === "dermatology").needs, ["allergy", "medicine"]);
  const asthma = await call(`${app.base}/find?condition=asthma`);
  assert.equal(asthma.body.specialities[0].code, "respiratory");
  assert.equal(asthma.body.specialities[0].doctors[0].id, "dr-osei");
  const child = await call(`${app.base}/find?condition=${encodeURIComponent("my child has a rash")}`);
  assert.deepEqual(child.body.specialities.map((s) => s.code).sort(), ["dermatology", "paediatrics"]);
  assert.equal((await call(`${app.base}/find?condition=${encodeURIComponent("chest pain")}`)).body.emergency, true);
  assert.equal((await call(`${app.base}/find?condition=x`)).status, 422);
  const earliest = await call(`${app.base}/slots/earliest?speciality=respiratory`);
  const slots = earliest.body.doctors[0].slots;
  assert.equal(slots.length, 3);
  assert.ok(slots.every((slot) => `${slot.date}T${slot.time}` > "2026-11-24T10:00"));
  const day = await call(`${app.base}/slots/day?date=2026-11-26&doctor=dr-brandt`);
  assert.ok(day.body.slots.length > 0 && day.body.slots.every((slot) => slot.date === "2026-11-26" && slot.doctorId === "dr-brandt"));
  assert.equal((await call(`${app.base}/slots/day?date=2026-12-20`)).status, 422);
  const free = day.body.slots[0];
  const check = await call(`${app.base}/slots/check?date=2026-11-26&time=${free.time}&doctor=dr-brandt`);
  assert.equal(check.body.free, true);
  const busy = await call(`${app.base}/slots/check?date=2026-11-26&time=07:00&doctor=dr-brandt`);
  assert.equal(busy.body.free, false);
  assert.ok(busy.body.alternatives.length > 0);
});

test("booking: hold → booked, needs list, no double booking, guardian, grant code, cancel frees the slot", async () => {
  const app = await startApi();
  const earliest = await call(`${app.base}/slots/earliest?doctor=dr-osei&count=1`);
  const slotId = earliest.body.doctors[0].slots[0].slotId;
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", body: {slotId}})).status, 401);
  const booked = await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1001"), body: {slotId, reason: "Wheeze at night"}});
  assert.equal(booked.status, 201);
  assert.match(booked.body.appointment.code, /^APT-[A-Z0-9]{6}$/);
  assert.deepEqual(booked.body.needs, ["allergy", "medicine", "condition", "vaccination"]);
  assert.equal(booked.body.share.granteeKey, "clinic");
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1002"), body: {slotId}})).status, 409);
  const after = await call(`${app.base}/slots/earliest?doctor=dr-osei&count=1`);
  assert.notEqual(after.body.doctors[0].slots[0].slotId, slotId);
  // The older visit booking sees the v2 booking as taken.
  const old = await call(`${app.base}/slots?date=${slotId.slice(0, 10)}&doctor=dr-osei`);
  assert.ok(!(old.body.slots || []).some((slot) => slot.slotId === slotId));
  // Guardian books for the child; a stranger cannot.
  const other = (await call(`${app.base}/slots/earliest?doctor=dr-lindqvist&count=2`)).body.doctors[0].slots;
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1003"), body: {slotId: other[0].slotId, patientId: "CR-1004"}})).status, 201);
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1002"), body: {slotId: other[1].slotId, patientId: "CR-1004"}})).status, 403);
  const code = booked.body.appointment.code;
  assert.equal((await call(`${app.base}/appointments/${code}`, {method: "PATCH", headers: bearer("CR-1002"), body: {grantCode: "GR-AAAA22"}})).status, 404);
  assert.equal((await call(`${app.base}/appointments/${code}`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "nope"}})).status, 422);
  const patched = await call(`${app.base}/appointments/${code}`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "GR-AAAA22"}});
  assert.equal(patched.body.appointment.grantCode, "GR-AAAA22");
  const mine = await call(`${app.base}/me/appointments`, {headers: bearer("CR-1001")});
  assert.ok(mine.body.appointments.some((a) => a.code === code));
  assert.equal((await call(`${app.base}/appointments/${code}/cancel`, {method: "POST", headers: bearer("CR-1001")})).body.appointment.status, "cancelled");
  assert.equal((await call(`${app.base}/slots/earliest?doctor=dr-osei&count=1`)).body.doctors[0].slots[0].slotId, slotId);
});

test("doctor portal: PIN sign-in, today's list, shared data only with an approved grant (signed GET)", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/doctor/me`, {headers: doc("dr-osei", "0000")})).status, 401);
  assert.equal((await call(`${app.base}/doctor/me`, {headers: OSEI})).body.doctor.id, "dr-osei");
  const today = await call(`${app.base}/doctor/today`, {headers: RAMAN});
  assert.equal(today.body.appointments.length, 2);
  assert.equal(today.body.appointments[0].patientName, "Alex Morgan");
  const seeded = today.body.appointments[0].code;
  // Another doctor cannot open it.
  assert.equal((await call(`${app.base}/doctor/appointments/${seeded}`, {headers: OSEI})).status, 404);
  const none = await call(`${app.base}/doctor/appointments/${seeded}`, {headers: RAMAN});
  assert.equal(none.body.shared.status, "none");
  assert.equal(app.host.received.length, 0);
  // Pending grant: the registry refuses, the doctor sees no data.
  const booked = await bookOsei(app);
  const code = booked.body.appointment.code;
  app.host.grants["GR-PEND22"] = "pending";
  await call(`${app.base}/appointments/${code}`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "GR-PEND22"}});
  const pending = await call(`${app.base}/doctor/appointments/${code}`, {headers: OSEI});
  assert.equal(pending.body.shared.status, "not_shared");
  assert.equal(pending.body.shared.items, undefined);
  assert.match(pending.body.shared.reason, /pending/);
  // The fetch is a signed GET over {method, path, iat}.
  const fetchReq = app.host.received.at(-1);
  assert.equal(fetchReq.method, "GET");
  const parsed = Jws.parse(fetchReq.headers["x-carerelay-signature"]);
  assert.ok(Jws.verifyWith(parsed, CLINIC.publicJwk));
  assert.deepEqual(JSON.parse(parsed.payloadText), {method: "GET", path: "/registry/api/grants/GR-PEND22/data", iat: Math.floor(CLOCK().getTime() / 1000)});
  app.host.grants["GR-PEND22"] = "approved";
  const approved = await call(`${app.base}/doctor/appointments/${code}`, {headers: OSEI});
  assert.equal(approved.body.shared.status, "approved");
  assert.equal(approved.body.shared.items[0].label, "Penicillin");
});

test("visit note: versioned, each version pushed signed to the registry", async () => {
  const app = await startApi();
  const code = (await bookOsei(app)).body.appointment.code;
  const first = await call(`${app.base}/doctor/appointments/${code}/note`, {method: "POST", headers: OSEI, body: {summary: "Night wheeze, peak flow 80%.", diagnosis: "Asthma, partly controlled"}});
  assert.equal(first.status, 201);
  assert.equal(first.body.note.version, 1);
  const second = await call(`${app.base}/doctor/appointments/${code}/note`, {method: "POST", headers: OSEI, body: {summary: "Night wheeze, peak flow 80%. Step up to preventer.", diagnosis: "Asthma, partly controlled"}});
  assert.equal(second.body.note.version, 2);
  const pushes = app.host.received.filter((r) => r.path === "/registry/api/records/inbox").map(signed);
  assert.deepEqual(pushes.map((p) => [p.type, p.issuerRef, p.version, p.kind, p.notify]), [
    ["record.push", `${code}-NOTE`, 1, "visit_note", true], ["record.push", `${code}-NOTE`, 2, "visit_note", true],
  ]);
  assert.equal(pushes[1].summary.diagnosis, "Asthma, partly controlled");
  assert.equal(pushes[1].patientId, "CR-1001");
  const view = await call(`${app.base}/doctor/appointments/${code}`, {headers: OSEI});
  assert.deepEqual(view.body.notes.map((n) => n.version), [2, 1]);
  assert.equal((await call(`${app.base}/doctor/appointments/${code}/note`, {method: "POST", headers: OSEI, body: {summary: "x"}})).status, 422);
});

test("invoice: PDF record push + basket.add at the registry, nothing to the insurer, once per visit", async () => {
  const app = await startApi();
  const code = (await bookOsei(app)).body.appointment.code;
  const inv = await call(`${app.base}/doctor/appointments/${code}/invoice`, {method: "POST", headers: OSEI, body: {lines: ["SPEC-VISIT", "LAB-CBC"]}});
  assert.equal(inv.status, 201);
  assert.equal(inv.body.invoice.totalCents, 10800);
  assert.equal(inv.body.appointment.status, "done");
  assert.ok(!app.host.received.some((r) => r.path.startsWith("/insurer/")));
  const push = signed(app.host.received.find((r) => r.path === "/registry/api/records/inbox"));
  assert.equal(push.kind, "invoice");
  assert.equal(push.document.mime, "application/pdf");
  assert.ok(Buffer.from(push.document.dataBase64, "base64").toString("latin1").startsWith("%PDF-1.4"));
  const basket = app.host.received.filter((r) => r.path === "/registry/api/basket/inbox").map(signed);
  assert.deepEqual(basket.map((b) => [b.type, b.serviceCode, b.amountCents, b.recordRefs[0]]), [
    ["basket.add", "SPEC-VISIT", 9000, inv.body.invoice.code], ["basket.add", "LAB-CBC", 1800, inv.body.invoice.code],
  ]);
  // The push reached the registry before the basket items that refer to it.
  assert.ok(app.host.received.findIndex((r) => r.path.endsWith("records/inbox")) < app.host.received.findIndex((r) => r.path.endsWith("basket/inbox")));
  assert.equal((await call(`${app.base}/doctor/appointments/${code}/invoice`, {method: "POST", headers: OSEI})).status, 409);
  const pdf = await call(`${app.base}/doctor/appointments/${code}/invoice.pdf`, {headers: OSEI});
  assert.equal(pdf.body.mime, "application/pdf");
});

test("lab orders (both modes), prescriptions (versioned, then the patient sends it), referral, blood request", async () => {
  const app = await startApi();
  const code = (await bookOsei(app)).body.appointment.code;
  const url = (what) => `${app.base}/doctor/appointments/${code}/${what}`;
  const booked = await call(url("lab-orders"), {method: "POST", headers: OSEI, body: {tests: ["LAB-CBC"], mode: "doctor_booked", note: "Check eosinophils"}});
  assert.equal(booked.status, 201);
  assert.equal(booked.body.labOrder.labKey, "lab");
  assert.match(booked.body.labOrder.labBookingRef, /^CPB-[A-Z0-9]{6}$/);
  // Lab v2: the clinic books through the lab's signed inbox; the lab asks for consent.
  const toLab = signed(app.host.received.find((r) => r.path === "/lab/api/bookings/inbox"));
  assert.deepEqual({type: toLab.type, ref: toLab.bookingCode, order: toLab.orderCode, tests: toLab.tests, patient: toLab.patientId},
    {type: "lab.booking", ref: booked.body.labOrder.labBookingRef, order: booked.body.labOrder.code, tests: ["LAB-CBC"], patient: "CR-1001"});
  assert.equal(app.host.received.filter((r) => r.path === "/registry/api/grants/request").length, 0);
  const arranges = await call(url("lab-orders"), {method: "POST", headers: OSEI, body: {tests: ["LAB-LIPID"], mode: "patient_arranges"}});
  assert.equal(arranges.body.labOrder.labKey, null);
  assert.equal(app.host.received.filter((r) => r.path === "/lab/api/bookings/inbox").length, 1);
  assert.equal(app.host.received.filter((r) => r.path === "/registry/api/records/inbox").map(signed).filter((p) => p.kind === "lab_order").length, 2);
  assert.equal((await call(url("lab-orders"), {method: "POST", headers: OSEI, body: {tests: ["LAB-X"], mode: "patient_arranges"}})).status, 422);

  const BECLO = {medicine: "Beclometasone", strength: "100 micrograms/dose", form: "inhaler", doseCode: "BD", unitsPerDose: 2, days: 28};
  const rx = await call(url("prescriptions"), {method: "POST", headers: OSEI, body: {items: [BECLO], suggestedPharmacy: "pharmacy-linden"}});
  assert.equal(rx.status, 201);
  // The server computed the quantity (4 puffs a day x 28 days = 112 puffs = 1 inhaler of 200) and the dosage text.
  assert.deepEqual(rx.body.prescription.items, [{name: "Beclometasone", strength: "100 micrograms/dose", form: "inhaler", quantity: 1, dosage: "Two puffs, twice a day for 28 days."}]);
  const rxCode = rx.body.prescription.code;
  const revised = await call(`${app.base}/doctor/prescriptions/${rxCode}`, {method: "PUT", headers: OSEI, body: {items: [{...BECLO, unitsPerDose: 1, days: 90}]}});
  assert.equal(revised.body.prescription.version, 2);
  assert.equal(revised.body.prescription.items[0].quantity, 1);
  const rxPushes = app.host.received.filter((r) => r.path === "/registry/api/records/inbox").map(signed).filter((p) => p.kind === "prescription");
  assert.deepEqual(rxPushes.map((p) => [p.issuerRef, p.version]), [[rxCode, 1], [rxCode, 2]]);
  assert.equal(rxPushes[0].summary.suggestedPharmacy, "pharmacy-linden");
  const sent = await call(`${app.base}/prescriptions/${rxCode}/send`, {method: "POST", headers: bearer("CR-1001"), body: {pharmacy: "pharmacy-harbour"}});
  assert.equal(sent.body.status, "sent");
  const toPharmacy = signed(app.host.received.find((r) => r.path === "/pharmacy-harbour/api/prescriptions/inbox"));
  assert.equal(toPharmacy.medicines[0].dosageText, "One puff, twice a day for 90 days.");
  assert.equal((await call(`${app.base}/doctor/prescriptions/${rxCode}`, {method: "PUT", headers: OSEI, body: {items: [BECLO]}})).status, 409);
  assert.equal((await call(`${app.base}/doctor/prescriptions/${rxCode}`, {method: "PUT", headers: RAMAN, body: {items: [BECLO]}})).status, 404);

  const ref = await call(url("referrals"), {method: "POST", headers: OSEI, body: {toKey: "hospital", speciality: "Respiratory medicine", urgency: "soon", note: "Poorly controlled asthma despite step-up."}});
  assert.equal(ref.status, 201);
  const toHospital = signed(app.host.received.find((r) => r.path === "/hospital/api/referrals/inbox"));
  assert.equal(toHospital.type, "carerelay.referral");
  assert.equal(toHospital.referralCode, ref.body.referral.code);
  assert.ok(app.host.received.filter((r) => r.path.endsWith("records/inbox")).map(signed).some((p) => p.kind === "referral"));

  const blood = await call(url("blood-requests"), {method: "POST", headers: OSEI, body: {bloodGroup: "AB-", component: "red_cells", units: 2, urgency: "emergency"}});
  assert.equal(blood.status, 201);
  const toDonors = signed(app.host.received.find((r) => r.path === "/donors/api/requests/inbox"));
  assert.deepEqual([toDonors.type, toDonors.provider, toDonors.bloodGroup, toDonors.urgency, toDonors.units], ["carerelay.blood-request", "clinic", "AB-", "emergency", 2]);
  assert.equal((await call(url("blood-requests"), {method: "POST", headers: OSEI, body: {bloodGroup: "Z", component: "red_cells", units: 2, urgency: "normal"}})).status, 422);
  const view = await call(`${app.base}/doctor/appointments/${code}`, {headers: OSEI});
  assert.deepEqual([view.body.labOrders.length, view.body.prescriptions.length, view.body.referrals.length, view.body.bloodRequests.length], [2, 1, 1, 1]);
});

test("reset-demo clears the v2 data; demo/load restores the seed: slots open again, only the demo appointments", async () => {
  const app = await startApi();
  const code = (await bookOsei(app)).body.appointment.code;
  await call(`${app.base}/doctor/appointments/${code}/note`, {method: "POST", headers: OSEI, body: {summary: "Seen."}});
  const reset = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": STAFF}});
  assert.equal(reset.status, 200);
  assert.equal(app.repo.appointments.length, 0);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
  assert.equal(app.repo.appointments.length, 6);
  assert.ok(app.repo.appointments.every((a) => a.code.startsWith("APT-S24")));
  assert.equal(app.repo.notes.length, 0);
  assert.equal((await call(`${app.base}/doctor/appointments/${code}`, {headers: OSEI})).status, 404);
});

test("agent mesh: a partner's 30-minute hold takes a free slot off every read, REF code only", async () => {
  const app = await startApi();
  const day = await call(`${app.base}/slots/day?date=2026-11-26&doctor=dr-brandt`);
  const free = day.body.slots[0];
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: free.date, ref: "CR-1001"}})).status, 422);
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: free.date, ref: "REF-AB12CD", name: "x"}})).status, 422);
  const held = await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: free.date, ref: "REF-AB12CD"}});
  assert.equal(held.status, 201);
  assert.equal(held.body.hold.heldUntil, "2026-11-24T10:30:00.000Z");
  const after = await call(`${app.base}/slots/day?date=2026-11-26&doctor=dr-brandt`);
  assert.ok(!after.body.slots.some((slot) => slot.slotId === free.slotId));
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: free.date, ref: "REF-ZZ99ZZ"}})).status, 409);
  // The patient turns the hold into a booking with its REF code; anyone else is refused.
  const book = (ref) => call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1001"), body: {slotId: free.slotId, ...(ref ? {ref} : {})}});
  assert.equal((await book()).status, 409);
  assert.equal((await book("REF-ZZ99ZZ")).status, 409);
  assert.equal((await book("REF-AB12CD")).status, 201);
});

test("one booking path: a v2 slot tool's slotId books with POST appointments; a held one only with its ref; GET slots never lists it", async () => {
  const app = await startApi();
  const slot = (await call(`${app.base}/slots/earliest?doctor=dr-lindqvist&count=1`)).body.doctors[0].slots[0];
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: slot.slotId, date: slot.date, ref: "REF-AB12CD"}})).status, 201);
  for (const path of [`slots/day?date=${slot.date}`, `slots?date=${slot.date}&doctor=dr-lindqvist`]) {
    assert.ok(!(await call(`${app.base}/${path}`)).body.slots.some((item) => item.slotId === slot.slotId), path);
  }
  assert.equal((await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1001"), body: {slotId: slot.slotId}})).status, 409);
  const booked = await call(`${app.base}/appointments`, {method: "POST", headers: bearer("CR-1001"), body: {slotId: slot.slotId, ref: "REF-AB12CD"}});
  assert.equal(booked.status, 201);
  assert.equal(booked.body.appointment.slotId, slot.slotId);
});

// ---- the formulary: doctors choose, the server computes ------------------------------------

const TABLET = {medicine: "Amoxicillin", strength: "500 mg", form: "capsules", doseCode: "TDS", unitsPerDose: 1, days: 7};

test("formulary endpoint is for signed-in doctors only and lists every medicine with its choices", async () => {
  const app = await startApi();
  for (const path of ["doctor/formulary", "staff/formulary"]) {
    assert.equal((await call(`${app.base}/${path}`)).status, 401);
    assert.equal((await call(`${app.base}/${path}`, {headers: {"x-doctor-id": "dr-osei", "x-doctor-pin": "0000"}})).status, 401);
    const ok = await call(`${app.base}/${path}`, {headers: OSEI});
    assert.equal(ok.status, 200);
    assert.ok(ok.body.formulary.medicines.length >= 30);
    assert.ok(ok.body.formulary.patterns.some((p) => p.code === "BD" && p.perDay === 2));
    assert.deepEqual(ok.body.formulary.durations, [3, 5, 7, 10, 14, 28, 30, 60, 90]);
    const amox = ok.body.formulary.medicines.find((m) => m.name === "Amoxicillin");
    assert.deepEqual(amox.forms.map((f) => f.form), ["capsules", "oral suspension"]);
  }
  assert.equal((await call(`${app.base}/doctor/formulary`, {method: "POST", headers: OSEI, body: {}})).status, 405);
});

test("prescribing: quantity and dosage text are computed from the formulary; unknown or free-text input is refused naming the field", async () => {
  const app = await startApi({writesPerMinute: 200});
  const url = await visitFor(app);
  const post = (body) => call(url("prescriptions"), {method: "POST", headers: OSEI, body});
  const ok = await post({items: [TABLET, {medicine: "amlodipine", strength: "5 mg", form: "tablets", doseCode: "OD-AM", unitsPerDose: 1, days: 28, note: "Take after breakfast."}]});
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.prescription.items[0], {name: "Amoxicillin", strength: "500 mg", form: "capsules", quantity: 21, dosage: "One capsule, three times a day for 7 days."});
  assert.deepEqual(ok.body.prescription.items[1], {name: "Amlodipine", strength: "5 mg", form: "tablets", quantity: 28, dosage: "One tablet, once a day in the morning for 28 days. Note: Take after breakfast."});
  const twice = await post({items: [{...TABLET, doseCode: "BD", unitsPerDose: 2, days: 5}]});
  assert.equal(twice.body.prescription.items[0].quantity, 20);
  assert.equal(twice.body.prescription.items[0].dosage, "Two capsules, twice a day for 5 days.");
  const liquid = await post({items: [{medicine: "Amoxicillin", strength: "250 mg/5 ml", form: "oral suspension", doseCode: "TDS", unitsPerDose: 5, days: 7}]});
  assert.deepEqual([liquid.body.prescription.items[0].quantity, liquid.body.prescription.items[0].dosage], [105, "5 ml, three times a day for 7 days."]);
  const prn = await post({items: [{medicine: "Paracetamol", strength: "500 mg", form: "tablets", doseCode: "PRN-6H", unitsPerDose: 2, days: 3}]});
  assert.equal(prn.body.prescription.items[0].quantity, 24, "A when-needed dose is counted at its daily maximum.");
  const pen = await post({items: [{medicine: "Adrenaline", strength: "0.3 mg", form: "auto-injector", doseCode: "EMERGENCY", unitsPerDose: 1, days: 90}]});
  assert.equal(pen.body.prescription.items[0].quantity, 2);

  const refused = async (line, field, status = 422) => {
    const answer = await post({items: [line]});
    assert.equal(answer.status, status, JSON.stringify(answer.body));
    assert.equal(answer.body.field, field, JSON.stringify(answer.body));
    return answer.body;
  };
  await refused({...TABLET, medicine: "Unobtainium"}, "items[0].medicine");
  await refused({...TABLET, strength: "1000 mg"}, "items[0].strength");
  await refused({...TABLET, form: "gel"}, "items[0].form");
  await refused({...TABLET, doseCode: "Q99"}, "items[0].doseCode");
  await refused({...TABLET, unitsPerDose: 3}, "items[0].unitsPerDose");
  await refused({...TABLET, days: 8}, "items[0].days");
  await refused({...TABLET, note: "x".repeat(121)}, "items[0].note");
  const free = await refused({...TABLET, dosage: "Take it whenever"}, "items[0].dosage");
  assert.match(free.reason, /not accepted/);
  await refused({...TABLET, qty: 99}, "items[0].qty");
  await refused({...TABLET, quantity: 99}, "items[0].quantity");
  await refused({medicine: "Atorvastatin", strength: "20 mg", form: "tablets", qty: 28, dosage: "One at night."}, "items[0].qty");
  await refused({medicine: "Paracetamol", strength: "500 mg", form: "tablets", doseCode: "PRN-6H", unitsPerDose: 2, days: 28}, "items[0].days");
  assert.equal((await post({items: [TABLET, TABLET]})).body.field, "items[1].medicine");
  assert.equal((await post({items: []})).body.field, "items");
  assert.equal((await post({items: [TABLET], dosage: "x"})).status, 422);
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
