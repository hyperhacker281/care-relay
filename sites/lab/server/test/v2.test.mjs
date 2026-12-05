// Checks Clearpath's v2 API (docs/care-v2.md step 3) on the in-memory repository: public
// catalogue and slots, patient bookings with a share grant, the doctor-booked visit that
// waits for the patient's consent, the consent-gated staff desk, versioned reports with a
// file pushed to the registry, invoices to the claim basket. Run from sites/lab/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { LabRules } from "../../js/lab-rules.js";
import { LabApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";

// Tuesday 2026-11-24, 09:00.
LabRules.now = () => new Date(2026, 10, 24, 9, 0, 0);

const STAFF = {"x-staff-code": "test-staff-code"};
const running = [];
after(() => Promise.all(running.map((close) => close())));

function keyPair(kid) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {privateJwk: {...privateKey.export({format: "jwk"}), kid}, publicJwk: {...publicKey.export({format: "jwk"}), kid, alg: "ES256", use: "sig"}, privateKey};
}

const REGISTRY = keyPair("careid-test");
const CLINIC = keyPair("provider-clinic-2026-11");
const PHARMACY = keyPair("provider-pharmacy-linden-2026-11");
const LAB = keyPair("provider-lab-2026-11");
const PROVIDERS = [
  {key: "clinic", name: "Willow Street Family Clinic", type: "clinic", status: "verified", kid: CLINIC.publicJwk.kid, publicJwk: CLINIC.publicJwk},
  {key: "pharmacy-linden", name: "Linden Pharmacy", type: "pharmacy", status: "verified", kid: PHARMACY.publicJwk.kid, publicJwk: PHARMACY.publicJwk},
];

function token(sub, scope, extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {iss: CareIdVerifier.ISSUER, sub, name: "Test", scope, aud: "carerelay", iat: now, exp: now + 900, jti: "t", ...extra};
  const input = `${Jws.b64(JSON.stringify({alg: "ES256", typ: "JWT", kid: "careid-test"}))}.${Jws.b64(JSON.stringify(claims))}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: REGISTRY.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

const ALL = ["records:read", "appointments:write", "consent:share"];
const bearer = (sub, extra) => ({authorization: `Bearer ${token(sub, ALL, extra)}`});

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  running.push(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

/** The public API host: records every request; grants/:code/data answers like the registry. */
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
      status = state === "approved" ? 200 : state ? 403 : 404;
      answer = state === "approved"
        ? {ok: true, grant: {code: grant[1]}, patient: {id: "CR-1001", name: "Alex Morgan"}, items: [{id: 1, kind: "medicine", label: "Salbutamol inhaler", detail: "", status: "self_reported"}], records: []}
        : {ok: false, reason: `The patient has not shared this (grant is ${state || "unknown"}).`};
    }
    response.writeHead(status, {"content-type": "application/json"});
    response.end(JSON.stringify(answer));
  });
  return host;
}

async function startApi() {
  const repo = new MemoryRepository();
  const host = await apiHost();
  const outbox = new Outbox({repo, signer: new ProviderSigner(LAB.privateJwk)});
  const api = new LabApi({
    repo, outbox, apiHost: host.url, staffCode: "test-staff-code", log: () => undefined,
    verifier: new CareIdVerifier({jwks: async () => ({keys: [REGISTRY.publicJwk]})}),
    senders: new SenderVerifier({providers: async () => PROVIDERS}),
  });
  const base = `${await listen(api.handle)}/lab/api`;
  assert.equal((await call(`${base}/demo/load`, {method: "POST", body: {}})).status, 200);
  return {base, repo, host};
}

async function call(url, {method = "GET", body, headers = {}} = {}) {
  const response = await fetch(url, {
    method, headers: body === undefined ? headers : {"content-type": "application/json", ...headers},
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)),
  });
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null};
}

/** Check a signed message as the registry would and return its parsed body. */
function signed(received) {
  assert.equal(received.headers["x-carerelay-provider"], "lab");
  const parsed = Jws.parse(received.headers["x-carerelay-signature"]);
  assert.equal(parsed.header.kid, "provider-lab-2026-11");
  assert.equal(parsed.payloadText, received.body);
  assert.ok(Jws.verifyWith(parsed, LAB.publicJwk));
  return JSON.parse(received.body);
}

const sentTo = (app, path) => app.host.received.filter((r) => r.path === path).map(signed);

function labBooking(overrides = {}) {
  return {
    type: "lab.booking", bookingCode: "CPB-DOC123", orderCode: "WS-LAB-7Q2M", provider: "clinic", providerName: "Willow Street Family Clinic",
    patientId: "CR-1001", tests: ["LAB-CBC"], clinicalNote: "Check eosinophils.", orderedBy: {id: "dr-osei", name: "Dr Kwame Osei", role: "Respiratory"},
    sentAt: "2026-11-24T08:30:00.000Z", ...overrides,
  };
}

function sendSigned(app, body, {key = CLINIC, provider = "clinic"} = {}) {
  const text = JSON.stringify(body);
  return call(`${app.base}/bookings/inbox`, {method: "POST", body: text, headers: {"x-carerelay-signature": new ProviderSigner(key.privateJwk).sign(text), "x-carerelay-provider": provider}});
}

async function bookCbc(app, patient = "CR-1001", extra = {}) {
  const earliest = await call(`${app.base}/slots/earliest?test=LAB-CBC&count=1`);
  return call(`${app.base}/me/bookings`, {method: "POST", headers: bearer(patient, extra.token), body: {slotId: earliest.body.slots[0].slotId, tests: ["LAB-CBC"], ...extra.body}});
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);
const CBC = {haemoglobin: 11.0, wbc: 6.2, platelets: 248, mcv: 88};

test("public: lab info, tests by name, earliest slots (fasting only early), a date, a date/time check", async () => {
  const app = await startApi();
  const info = await call(`${app.base}/info`);
  assert.equal(info.body.lab.city, "Alderbrook");
  assert.ok(Math.abs(info.body.lab.lat - 52.04) < 0.05);
  assert.ok(info.body.tests.every((t) => t.code && t.price && t.prep && t.turnaroundHours > 0));
  const found = await call(`${app.base}/tests?q=cholesterol`);
  assert.equal(found.body.tests[0].code, "LAB-LIPID");
  assert.equal((await call(`${app.base}/tests?q=x`)).status, 422);
  const fasting = await call(`${app.base}/slots/earliest?test=LAB-LIPID&count=12`);
  assert.equal(fasting.status, 200);
  assert.ok(fasting.body.slots.length > 0);
  assert.ok(fasting.body.slots.every((s) => s.time <= "10:30" && `${s.date}T${s.time}` > "2026-11-24T09:00"));
  const day = await call(`${app.base}/slots/day?date=2026-11-25`);
  assert.ok(day.body.count > 5);
  assert.ok(day.body.slots.some((s) => s.time > "12:00"));
  const taken = day.body.slots[0].time;
  const check = await call(`${app.base}/slots/check?date=2026-11-25&time=${taken}`);
  assert.equal(check.body.free, true);
  const closed = await call(`${app.base}/slots/check?date=2026-11-25&time=19:00`);
  assert.equal(closed.body.free, false);
  assert.ok(closed.body.alternatives.length > 0);
  assert.equal((await call(`${app.base}/slots/day?date=2027-03-01`)).status, 422);
  assert.equal((await call(`${app.base}/slots/earliest?test=LAB-NOPE`)).status, 422);
});

test("patient booking: needs and share, slot taken once, fasting, guardian, grant code, cancel", async () => {
  const app = await startApi();
  const booked = await bookCbc(app, "CR-1001", {body: {orderCode: "WS-LAB-3Q8M"}});
  assert.equal(booked.status, 201);
  const code = booked.body.booking.code;
  assert.match(code, /^CPB-[A-Z0-9]{6}$/);
  assert.equal(booked.body.booking.status, "booked");
  assert.equal(booked.body.booking.orderCode, "WS-LAB-3Q8M");
  assert.deepEqual(booked.body.needs, ["medicine", "allergy", "condition"]);
  assert.deepEqual({key: booked.body.share.granteeKey, ref: booked.body.share.appointmentRef}, {key: "lab", ref: code});
  const again = await call(`${app.base}/me/bookings`, {method: "POST", headers: bearer("CR-1002"), body: {slotId: booked.body.booking.slotId, tests: ["LAB-CBC"]}});
  assert.equal(again.status, 409);
  const late = (await call(`${app.base}/slots/day?date=2026-11-25`)).body.slots.find((s) => s.time > "12:00");
  assert.equal((await call(`${app.base}/me/bookings`, {method: "POST", headers: bearer("CR-1002"), body: {slotId: late.slotId, tests: ["LAB-LIPID"]}})).status, 422);
  assert.equal((await call(`${app.base}/me/bookings`, {method: "POST", headers: bearer("CR-1002"), body: {slotId: late.slotId, tests: ["LAB-CBC"], patientId: "CR-1001"}})).status, 403);
  const child = await call(`${app.base}/me/bookings`, {method: "POST", headers: bearer("CR-1003", {guardian_of: ["CR-1004"]}), body: {slotId: late.slotId, tests: ["LAB-CBC"], patientId: "CR-1004"}});
  assert.equal(child.status, 201);
  assert.equal((await call(`${app.base}/me/bookings`, {method: "POST", headers: {authorization: `Bearer ${token("CR-1001", ["records:read"])}`}, body: {slotId: late.slotId, tests: ["LAB-CBC"]}})).status, 403);

  const granted = await call(`${app.base}/me/bookings/${code}`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "GR-7K2Q9M"}});
  assert.equal(granted.body.booking.grantCode, "GR-7K2Q9M");
  assert.equal((await call(`${app.base}/me/bookings/${code}`, {method: "PATCH", headers: bearer("CR-1002"), body: {grantCode: "GR-7K2Q9M"}})).status, 404);
  const mine = await call(`${app.base}/me/bookings`, {headers: bearer("CR-1001")});
  assert.ok(mine.body.bookings.some((b) => b.code === code));
  assert.ok(mine.body.bookings.some((b) => b.code === "CPB-2M7D4Q" && b.status === "done"));
  const cancelled = await call(`${app.base}/me/bookings/${code}/cancel`, {method: "POST", headers: bearer("CR-1001")});
  assert.equal(cancelled.body.booking.status, "cancelled");
  const free = await call(`${app.base}/slots/day?date=${booked.body.booking.date}`);
  assert.ok(free.body.slots.some((s) => s.slotId === booked.body.booking.slotId));
  assert.equal((await call(`${app.base}/me/bookings/${code}/cancel`, {method: "POST", headers: bearer("CR-1001")})).status, 409);
});

test("seeded report: CR-1001's released CBC with its PDF; nobody else sees it", async () => {
  const app = await startApi();
  const reports = await call(`${app.base}/me/reports`, {headers: bearer("CR-1001")});
  const cbc = reports.body.reports.find((r) => r.code === "CPR-4F8K2N");
  assert.equal(cbc.tests[0].code, "LAB-CBC");
  assert.equal(cbc.file.mime, "application/pdf");
  const file = await call(`${app.base}/me/reports/CPR-4F8K2N/file`, {headers: bearer("CR-1001")});
  assert.equal(Buffer.from(file.body.dataBase64, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.equal((await call(`${app.base}/me/reports/CPR-4F8K2N/file`, {headers: bearer("CR-1002")})).status, 404);
  assert.equal((await call(`${app.base}/me/reports`, {headers: bearer("CR-1002")})).body.reports.length, 0);
  assert.equal((await call(`${app.base}/me/reports`)).status, 401);
});

test("doctor-booked: signed inbox → awaiting_patient + grant.request; the hub's grant code → booked", async () => {
  const app = await startApi();
  const sent = await sendSigned(app, labBooking());
  assert.equal(sent.status, 201);
  assert.equal(sent.body.booking.code, "CPB-DOC123");
  assert.equal(sent.body.booking.status, "awaiting_patient");
  assert.equal(sent.body.booking.bookedBy, "doctor");
  assert.ok(sent.body.booking.date >= "2026-11-25");
  const [request] = sentTo(app, "/registry/api/grants/request");
  assert.equal(request.type, "grant.request");
  assert.equal(request.appointmentRef, "CPB-DOC123");
  assert.match(request.purpose, /Willow Street Family Clinic booked Clearpath for you/);
  assert.deepEqual(request.itemKinds, ["medicine", "allergy", "condition"]);
  const dup = await sendSigned(app, labBooking({bookingCode: "CPB-OTHER1"}));
  assert.equal(dup.status, 200);
  assert.equal(dup.body.duplicate, true);
  assert.equal(sentTo(app, "/registry/api/grants/request").length, 1);
  assert.equal((await sendSigned(app, labBooking({orderCode: "WS-LAB-0001"}), {key: PHARMACY, provider: "pharmacy-linden"})).status >= 400, true);
  assert.equal((await sendSigned(app, labBooking({orderCode: "WS-LAB-0002"}), {key: LAB})).status, 401);
  assert.equal((await sendSigned(app, labBooking({orderCode: "WS-LAB-0003", tests: ["LAB-NOPE"]}))).status, 422);
  // The slot is held while the patient decides.
  const day = await call(`${app.base}/slots/day?date=${sent.body.booking.date}`);
  assert.ok(!day.body.slots.some((s) => s.slotId === sent.body.booking.slotId));
  // Staff cannot release for a visit the patient has not confirmed.
  assert.equal((await call(`${app.base}/staff/bookings/CPB-DOC123/report`, {method: "POST", headers: STAFF, body: {results: {"LAB-CBC": CBC}}})).status, 409);
  const approved = await call(`${app.base}/me/bookings/CPB-DOC123`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "GR-DOC9QX"}});
  assert.equal(approved.body.booking.status, "booked");
  assert.equal(approved.body.booking.grantCode, "GR-DOC9QX");
});

test("staff desk: today's list, shared data only with an approved grant", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/desk`)).status, 401);
  const desk = await call(`${app.base}/staff/desk`, {headers: STAFF});
  assert.equal(desk.body.date, "2026-11-24");
  assert.deepEqual(desk.body.bookings.map((b) => b.patientId), ["CR-1002", "CR-1003"]);
  const code = desk.body.bookings[0].code;
  const none = await call(`${app.base}/staff/bookings/${code}`, {headers: STAFF});
  assert.equal(none.body.shared.status, "none");
  assert.ok(!app.host.received.some((r) => r.path.includes("/grants/")));
  const booked = (await bookCbc(app)).body.booking;
  await call(`${app.base}/me/bookings/${booked.code}`, {method: "PATCH", headers: bearer("CR-1001"), body: {grantCode: "GR-PEND01"}});
  app.host.grants["GR-PEND01"] = "pending";
  const pending = await call(`${app.base}/staff/bookings/${booked.code}`, {headers: STAFF});
  assert.equal(pending.body.shared.status, "not_shared");
  assert.equal(pending.body.shared.items, undefined);
  app.host.grants["GR-PEND01"] = "approved";
  const shared = await call(`${app.base}/staff/bookings/${booked.code}`, {headers: STAFF});
  assert.equal(shared.body.shared.status, "approved");
  assert.equal(shared.body.shared.items[0].label, "Salbutamol inhaler");
  const asked = app.host.received.filter((r) => r.path === "/registry/api/grants/GR-PEND01/data");
  const parsed = Jws.parse(asked[0].headers["x-carerelay-signature"]);
  assert.equal(JSON.parse(parsed.payloadText).path, "/registry/api/grants/GR-PEND01/data");
  assert.ok(Jws.verifyWith(parsed, LAB.publicJwk));
});

test("report release with a file: record.push + notify + invoice push + basket.add; a correction is version 2", async () => {
  const app = await startApi();
  const booked = (await bookCbc(app)).body.booking;
  const url = `${app.base}/staff/bookings/${booked.code}/report`;
  assert.equal((await call(url, {method: "POST", headers: STAFF, body: {results: {"LAB-LIPID": {}}}})).status, 422);
  assert.equal((await call(url, {method: "POST", headers: STAFF, body: {results: {"LAB-CBC": {...CBC, wbc: "x"}}}})).status, 422);
  assert.equal((await call(url, {method: "POST", headers: STAFF, body: {results: {"LAB-CBC": CBC}, file: {mime: "image/png", dataBase64: Buffer.from("%PDF-no").toString("base64")}}})).status, 422);
  const released = await call(url, {method: "POST", headers: STAFF, body: {results: {"LAB-CBC": CBC}, file: {name: "cbc scan.png", mime: "image/png", dataBase64: PNG.toString("base64")}}});
  assert.equal(released.status, 201);
  assert.equal(released.body.report.version, 1);
  assert.equal(released.body.report.results[0].values[0].flag, "L");
  assert.equal(released.body.invoice.totalCents, 1800);
  assert.deepEqual(released.body.delivery.map((d) => [d.kind, d.status]), [["record_push", "sent"], ["notify", "sent"], ["record_push", "sent"], ["basket_add", "sent"]]);
  const pushes = sentTo(app, "/registry/api/records/inbox");
  const report = pushes.find((p) => p.kind === "lab_report");
  assert.equal(report.issuerRef, released.body.report.code);
  assert.equal(report.version, 1);
  assert.equal(report.document.mime, "image/png");
  assert.deepEqual(Buffer.from(report.document.dataBase64, "base64"), PNG);
  assert.equal(report.summary.results[0].values[0].flag, "L");
  const [notice] = sentTo(app, "/registry/api/notifications/inbox");
  assert.equal(notice.title, "Clearpath released your Full blood count report");
  const invoice = pushes.find((p) => p.kind === "invoice");
  assert.equal(invoice.issuerRef, released.body.invoice.code);
  assert.equal(Buffer.from(invoice.document.dataBase64, "base64").subarray(0, 5).toString(), "%PDF-");
  const [basket] = sentTo(app, "/registry/api/basket/inbox");
  assert.deepEqual({code: basket.serviceCode, cents: basket.amountCents, date: basket.serviceDate, refs: basket.recordRefs},
    {code: "LAB-CBC", cents: 1800, date: booked.date, refs: [released.body.invoice.code, released.body.report.code]});
  assert.ok(!app.host.received.some((r) => r.path.startsWith("/insurer/")));

  const corrected = await call(url, {method: "POST", headers: STAFF, body: {results: {"LAB-CBC": {...CBC, haemoglobin: 13.2}}, note: "Haemoglobin re-run."}});
  assert.equal(corrected.status, 201);
  assert.equal(corrected.body.report.code, released.body.report.code);
  assert.equal(corrected.body.report.version, 2);
  assert.equal(corrected.body.report.file.mime, "application/pdf");
  assert.equal(corrected.body.invoice, null);
  const v2 = sentTo(app, "/registry/api/records/inbox").filter((p) => p.kind === "lab_report");
  assert.deepEqual(v2.map((p) => p.version), [1, 2]);
  assert.equal(sentTo(app, "/registry/api/basket/inbox").length, 1);
  assert.match(sentTo(app, "/registry/api/notifications/inbox")[1].title, /corrected/);
  const mine = await call(`${app.base}/me/reports`, {headers: bearer("CR-1001")});
  const latest = mine.body.reports.find((r) => r.code === released.body.report.code);
  assert.equal(latest.version, 2);
  assert.equal(latest.versions.length, 2);
  const first = await call(`${app.base}/me/reports/${latest.code}/file?version=1`, {headers: bearer("CR-1001")});
  assert.equal(first.body.mime, "image/png");
  assert.equal((await call(`${app.base}/staff/reports/${latest.code}/file`, {headers: STAFF})).body.version, 2);
  const desk = await call(`${app.base}/staff/desk?date=${booked.date}`, {headers: STAFF});
  assert.equal(desk.body.bookings.find((b) => b.code === booked.code).status, "done");
});

test("reset-demo clears the v2 records; demo/load restores the v2 seed without later bookings", async () => {
  const app = await startApi();
  const booked = (await bookCbc(app)).body.booking;
  const reset = await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: STAFF});
  assert.equal(reset.status, 200);
  assert.deepEqual((await call(`${app.base}/me/bookings`, {headers: bearer("CR-1001")})).body.bookings, []);
  assert.equal((await call(`${app.base}/staff/desk`, {headers: STAFF})).body.bookings.length, 0);
  assert.equal((await call(`${app.base}/demo/load`, {method: "POST", body: {}})).status, 200);
  const mine = await call(`${app.base}/me/bookings`, {headers: bearer("CR-1001")});
  assert.ok(!mine.body.bookings.some((b) => b.code === booked.code));
  assert.ok(mine.body.bookings.some((b) => b.code === "CPB-2M7D4Q"));
  assert.equal((await call(`${app.base}/staff/desk`, {headers: STAFF})).body.bookings.length, 2);
  assert.ok((await call(`${app.base}/me/reports`, {headers: bearer("CR-1001")})).body.reports.some((r) => r.code === "CPR-4F8K2N"));
});

test("agent mesh: a partner's 30-minute hold takes a free slot off every read, REF code only", async () => {
  const app = await startApi();
  const free = (await call(`${app.base}/slots/day?date=2026-11-25`)).body.slots[0];
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: "2026-11-25", ref: "CR-1001"}})).status, 422);
  const held = await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: "2026-11-25", ref: "REF-AB12CD"}});
  assert.equal(held.status, 201);
  assert.ok(!(await call(`${app.base}/slots/day?date=2026-11-25`)).body.slots.some((s) => s.slotId === free.slotId));
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {slotId: free.slotId, date: "2026-11-25", ref: "REF-ZZ99ZZ"}})).status, 409);
  // The patient turns the hold into a booking with its REF code; anyone else is refused.
  const book = (ref) => call(`${app.base}/me/bookings`, {method: "POST", headers: bearer("CR-1002"), body: {slotId: free.slotId, tests: ["LAB-CBC"], ...(ref ? {ref} : {})}});
  assert.equal((await book()).status, 409);
  assert.equal((await book("REF-ZZ99ZZ")).status, 409);
  assert.equal((await book("REF-AB12CD")).status, 201);
});
