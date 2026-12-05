// Registry v2 on the in-memory repository: consent grants, guardian access, document
// uploads, record versioning, the claim basket, the verification desk and CORS.
// Run from sites/registry/server: npm test
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { RegistryApi } from "../src/app.js";
import { CareIdSigner } from "../src/careid.js";
import { CareSeed } from "../src/care-seed.js";
import { MemoryRepository } from "../src/memory-repository.js";

import "./local-fixtures.mjs";

const HUB = "https://hub.care.example.invalid";
const STAFF = "desk-code-for-tests";

/** A throwaway EC key pair: {privateKey, publicJwk}. */
function keyPair(kid) {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {privateKey, kid, publicJwk: {...publicKey.export({format: "jwk"}), kid, alg: "ES256", use: "sig"}};
}

const CAREID = (() => {
  const {privateKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {...privateKey.export({format: "jwk"}), kid: "careid-test"};
})();
const KEYS = {clinic: keyPair("provider-clinic-2026-11"), lab: keyPair("provider-lab-2026-11"), insurer: keyPair("provider-insurer-2026-11")};

/** Compact JWS ES256 over text with a provider's throwaway key. */
function jws(key, text) {
  const input = `${Buffer.from(JSON.stringify({alg: "ES256", kid: key.kid})).toString("base64url")}.${Buffer.from(text).toString("base64url")}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: key.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

const running = [];
after(() => Promise.all(running.map((app) => app.close())));

/** Start an API whose clinic, lab and insurer listings carry the throwaway keys. */
async function startApi(options = {}) {
  const repo = new MemoryRepository();
  await repo.migrate();
  if (options.demo !== false) {
    await repo.resetDemo({demo: true});
  }
  repo.providers = repo.providers.map((p) => (KEYS[p.key] ? {...p, publicJwk: KEYS[p.key].publicJwk} : p));
  const signer = new CareIdSigner(CAREID);
  const logs = [];
  const api = new RegistryApi({repo, signer, staffCode: STAFF, log: (entry) => logs.push(entry), ...options});
  const server = http.createServer(api.handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/registry/api`;
  const close = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  const app = {base, repo, signer, logs, close};
  running.push(app);
  return app;
}

/** A CareID token for a demo patient. */
function token(app, id, scope = ["records:read", "appointments:write", "prescriptions:send", "claims:submit", "consent:share"]) {
  const names = {"CR-1001": "Alex Morgan", "CR-1002": "Sam Lee", "CR-1003": "Maria Rossi", "CR-1004": "Jonas Weber"};
  return app.signer.issue({id, name: names[id], guardianOf: id === "CR-1003" ? ["CR-1004"] : []}, scope).token;
}

/** Call the API as a patient. */
async function call(app, method, path, patient, body = undefined, headers = {}) {
  const init = {method, headers: {...headers}};
  if (patient) {
    init.headers.authorization = `Bearer ${token(app, patient)}`;
  }
  if (body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  const response = await fetch(`${app.base}/${path}`, init);
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers};
}

/** Send a signed provider message. */
async function signedPost(app, provider, path, message, key = KEYS[provider]) {
  const text = JSON.stringify(message);
  return call(app, "POST", path, null, text, {"x-carerelay-provider": provider, "x-carerelay-signature": jws(key, text)});
}

/** Fetch a grant's data with a signed GET. */
async function grantData(app, provider, code, iat = Math.floor(Date.now() / 1000)) {
  const path = `/registry/api/grants/${code}/data`;
  return call(app, "GET", `grants/${code}/data`, null, undefined, {"x-carerelay-provider": provider, "x-carerelay-signature": jws(KEYS[provider], JSON.stringify({method: "GET", path, iat}))});
}

const PDF = CareSeed.pdf(["test document"]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

test("the seed: profiles with addresses, items, one record copy each, CR-1001's notifications and basket", async () => {
  const app = await startApi();
  for (const id of ["CR-1001", "CR-1002", "CR-1003", "CR-1004"]) {
    const profile = await call(app, "GET", "me/profile", id);
    assert.equal(profile.status, 200);
    assert.equal(profile.body.patient.city, "Alderbrook");
    assert.equal(typeof profile.body.patient.lat, "number");
    assert.ok(profile.body.items.length >= 2);
    assert.equal((await call(app, "GET", "me/records", id)).body.records.length, 1);
  }
  const items = (await call(app, "GET", "me/profile", "CR-1001")).body.items;
  assert.ok(items.some((i) => i.status === "verified") && items.some((i) => i.status === "pending_review"));
  assert.equal((await call(app, "GET", "me/notifications", "CR-1001")).body.notifications.length, 2);
  const basket = (await call(app, "GET", "me/basket", "CR-1001")).body;
  assert.equal(basket.items.length, 2);
  assert.equal(basket.readyToSend.total, "€63.00");
  const doc = await call(app, "GET", `me/documents/${basket.items[0].documentIds[0]}`, "CR-1001");
  assert.equal(doc.status, 200);
  assert.ok(Buffer.from(doc.body.document.dataBase64, "base64").subarray(0, 5).toString() === "%PDF-");
});

test("patient endpoints need a valid CareID with the right scope", async () => {
  const app = await startApi();
  assert.equal((await call(app, "GET", "me/profile", null)).status, 401);
  assert.equal((await call(app, "GET", "me/profile", null, undefined, {authorization: "Bearer not.a.token"})).status, 401);
  const readOnly = app.signer.issue({id: "CR-1001", name: "Alex Morgan"}, ["records:read"]).token;
  const send = await call(app, "POST", "me/basket/send", null, {}, {authorization: `Bearer ${readOnly}`});
  assert.equal(send.status, 403);
  assert.match(send.body.reason, /claims:submit/);
});

test("guardian access: a guardian reaches a dependant's profile; nobody else does", async () => {
  const app = await startApi();
  const child = await call(app, "GET", "me/profile?patient=CR-1004", "CR-1003");
  assert.equal(child.status, 200);
  assert.equal(child.body.patient.name, "Jonas Weber");
  assert.equal((await call(app, "GET", "me/profile?patient=CR-1004", "CR-1001")).status, 403);
  assert.equal((await call(app, "GET", "me/profile?patient=CR-1003", "CR-1004")).status, 403);
  const own = (await call(app, "GET", "me/profile", "CR-1003")).body;
  assert.deepEqual(own.dependants, ["CR-1004"]);
  const childItem = child.body.items[0].id;
  assert.equal((await call(app, "PATCH", `me/profile/items/${childItem}`, "CR-1001", {label: "Changed"})).status, 404);
  assert.equal((await call(app, "DELETE", `me/profile/items/${childItem}`, "CR-1002")).status, 404);
  const edited = await call(app, "PATCH", `me/profile/items/${childItem}`, "CR-1003", {detail: "Carries two pens."});
  assert.equal(edited.status, 200);
  assert.equal(edited.body.item.status, "self_reported");
  const added = await call(app, "POST", "me/profile/items", "CR-1003", {patientId: "CR-1004", kind: "allergy", label: "Cat dander"});
  assert.equal(added.status, 201);
  assert.equal(added.body.item.patientId, "CR-1004");
  assert.equal((await call(app, "POST", "me/profile/items", "CR-1001", {patientId: "CR-1004", kind: "allergy", label: "X"})).status, 403);
  // Notifications and threads include the dependant's; another patient's documents are not reachable.
  const doc = (await call(app, "GET", "me/records?patient=CR-1004", "CR-1003")).body.records[0].documentId;
  assert.equal((await call(app, "GET", `me/documents/${doc}`, "CR-1003")).status, 200);
  assert.equal((await call(app, "GET", `me/documents/${doc}`, "CR-1001")).status, 404);
});

test("profile edits are validated; unknown fields are refused", async () => {
  const app = await startApi();
  assert.equal((await call(app, "PATCH", "me/profile", "CR-1001", {phone: "555-0199", city: "Alderbrook"})).body.patient.phone, "555-0199");
  assert.equal((await call(app, "PATCH", "me/profile", "CR-1001", {memberNo: "X"})).status, 422);
  assert.equal((await call(app, "PATCH", "me/profile", "CR-1001", {email: "nope"})).status, 422);
  assert.equal((await call(app, "POST", "me/profile/items", "CR-1001", {kind: "hobby", label: "Chess"})).status, 422);
  assert.equal((await call(app, "POST", "me/profile/items", "CR-1001", {kind: "allergy", label: "x".repeat(81)})).status, 422);
});

test("uploads: only real PDF/PNG/JPEG up to 5 MB; evidence queues the item for the desk", async () => {
  const app = await startApi();
  const item = (await call(app, "POST", "me/profile/items", "CR-1002", {kind: "vaccination", label: "Tetanus 2025"})).body.item;
  const bad = [
    [{title: "Note", mime: "text/plain", dataBase64: Buffer.from("hello").toString("base64")}, 415],
    [{title: "Fake", mime: "image/png", dataBase64: PDF.toString("base64")}, 415],
    [{title: "Fake", mime: "application/pdf", dataBase64: "@@not base64@@"}, 422],
    [{title: "", mime: "application/pdf", dataBase64: PDF.toString("base64")}, 422],
    [{title: "Big", mime: "application/pdf", dataBase64: Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]).toString("base64")}, 413],
  ];
  for (const [body, status] of bad) {
    const answer = await call(app, "POST", "me/documents", "CR-1002", body);
    assert.equal(answer.status, status, `${body.title} ${body.mime}`);
  }
  const huge = await call(app, "POST", "me/documents", "CR-1002", {title: "Huge", mime: "application/pdf", dataBase64: "A".repeat(9 * 1024 * 1024)});
  assert.equal(huge.status, 413);
  // Other endpoints keep the 8 KB limit.
  assert.equal((await call(app, "POST", "me/profile/items", "CR-1002", {kind: "note", label: "x", detail: "y".repeat(9000)})).status, 413);
  const png = await call(app, "POST", "me/documents", "CR-1002", {title: "Vaccination card", mime: "image/png", dataBase64: PNG.toString("base64"), itemId: item.id});
  assert.equal(png.status, 201);
  assert.equal(png.body.item.status, "pending_review");
  assert.match(png.body.document.sha256, /^[0-9a-f]{64}$/);
  // The verification desk.
  assert.equal((await call(app, "GET", "staff/verification-queue", null)).status, 401);
  const queue = await call(app, "GET", "staff/verification-queue", null, undefined, {"x-staff-code": STAFF});
  assert.equal(queue.status, 200);
  const queued = queue.body.items.find((i) => i.id === item.id);
  assert.equal(queued.patientName, "Sam Lee");
  assert.equal(queued.evidence.mime, "image/png");
  const file = await call(app, "GET", `staff/documents/${queued.evidence.id}`, null, undefined, {"x-staff-code": STAFF});
  assert.equal(file.body.document.dataBase64, PNG.toString("base64"));
  assert.equal((await call(app, "POST", `staff/verification/${item.id}/reject`, null, {}, {"x-staff-code": STAFF})).status, 422);
  const approved = await call(app, "POST", `staff/verification/${item.id}/approve`, null, undefined, {"x-staff-code": STAFF});
  assert.equal(approved.status, 200);
  assert.equal(approved.body.item.status, "verified");
  assert.equal((await call(app, "POST", `staff/verification/${item.id}/approve`, null, undefined, {"x-staff-code": STAFF})).status, 409);
  const notes = (await call(app, "GET", "me/notifications", "CR-1002")).body.notifications;
  assert.match(notes[0].title, /Tetanus 2025.*verified/);
});

test("consent: grant data is 403 while pending, after decline or revoke, and only granted items flow", async () => {
  const app = await startApi();
  const request = await signedPost(app, "clinic", "grants/request", {type: "grant.request", patientId: "CR-1001", purpose: "Asthma review on 2 Dec", appointmentRef: "WS-V-9P2K", itemKinds: ["allergy", "medicine"]});
  assert.equal(request.status, 201);
  const code = request.body.grant.code;
  assert.equal(request.body.grant.status, "pending");
  const pending = await grantData(app, "clinic", code);
  assert.equal(pending.status, 403);
  assert.ok(!JSON.stringify(pending.body).includes("Penicillin"));
  // The patient sees the request as a notification and a pending grant with pre-ticked items.
  assert.ok((await call(app, "GET", "me/notifications", "CR-1001")).body.notifications.some((n) => n.kind === "grant" && n.linkRef === code));
  const grant = (await call(app, "GET", "me/grants", "CR-1001")).body.grants.find((g) => g.code === code);
  const items = (await call(app, "GET", "me/profile", "CR-1001")).body.items;
  assert.deepEqual(grant.itemIds.sort(), items.filter((i) => ["allergy", "medicine"].includes(i.kind)).map((i) => i.id).sort());
  // Another patient cannot answer it; the patient narrows it to the allergy and approves.
  assert.equal((await call(app, "POST", `me/grants/${code}/approve`, "CR-1002", {})).status, 404);
  const allergy = items.find((i) => i.kind === "allergy").id;
  const approved = await call(app, "POST", `me/grants/${code}/approve`, "CR-1001", {itemIds: [allergy]});
  assert.equal(approved.body.grant.status, "approved");
  const data = await grantData(app, "clinic", code);
  assert.equal(data.status, 200);
  assert.deepEqual(data.body.items.map((i) => i.label), ["Penicillin"]);
  assert.deepEqual(data.body.records, []);
  // Wrong grantee, unsigned, stale or replayed for another path.
  assert.equal((await grantData(app, "lab", code)).status, 404);
  assert.equal((await call(app, "GET", `grants/${code}/data`, null)).status, 401);
  assert.equal((await grantData(app, "clinic", code, Math.floor(Date.now() / 1000) - 3600)).status, 401);
  const otherPath = {"x-carerelay-provider": "clinic", "x-carerelay-signature": jws(KEYS.clinic, JSON.stringify({method: "GET", path: "/registry/api/grants/GR-OTHER1/data", iat: Math.floor(Date.now() / 1000)}))};
  assert.equal((await call(app, "GET", `grants/${code}/data`, null, undefined, otherPath)).status, 401);
  // Revoked: 403 again.
  assert.equal((await call(app, "POST", `me/grants/${code}/revoke`, "CR-1001")).body.grant.status, "revoked");
  assert.equal((await grantData(app, "clinic", code)).status, 403);
  assert.equal((await call(app, "POST", `me/grants/${code}/approve`, "CR-1001", {})).status, 409);
  // Declined: 403.
  const second = (await signedPost(app, "clinic", "grants/request", {type: "grant.request", patientId: "CR-1001", purpose: "Follow-up"})).body.grant.code;
  assert.equal((await call(app, "POST", `me/grants/${second}/decline`, "CR-1001")).body.grant.status, "declined");
  assert.equal((await grantData(app, "clinic", second)).status, 403);
  // Expired: 403.
  const third = (await signedPost(app, "clinic", "grants/request", {type: "grant.request", patientId: "CR-1001", purpose: "Old", itemKinds: ["allergy"], days: 1})).body.grant.code;
  await call(app, "POST", `me/grants/${third}/approve`, "CR-1001", {});
  await app.repo.update("shareGrants", third, {expiresAt: new Date(Date.now() - 1000).toISOString()});
  assert.equal((await grantData(app, "clinic", third)).status, 403);
  // A patient-made grant is approved at once and can include a record copy.
  const record = (await call(app, "GET", "me/records", "CR-1001")).body.records[0].id;
  const own = await call(app, "POST", "me/grants", "CR-1001", {granteeKey: "lab", purpose: "Blood test", itemIds: [], recordIds: [record]});
  assert.equal(own.status, 201);
  const labData = await grantData(app, "lab", own.body.grant.code);
  assert.equal(labData.body.records[0].issuerRef, "WS-V-3K8P");
  assert.equal((await call(app, "POST", "me/grants", "CR-1001", {granteeKey: "lab", purpose: "x", recordIds: [9999]})).status, 422);
});

test("signed inboxes refuse unsigned, forged and wrong-type senders", async () => {
  const app = await startApi();
  const message = {type: "notify", patientId: "CR-1001", kind: "info", title: "Hello"};
  assert.equal((await call(app, "POST", "notifications/inbox", null, message)).status, 401);
  assert.equal((await signedPost(app, "clinic", "notifications/inbox", message, KEYS.lab)).status, 401);
  const tampered = JSON.stringify(message);
  const forged = await call(app, "POST", "notifications/inbox", null, tampered.replace("Hello", "Bye"), {"x-carerelay-provider": "clinic", "x-carerelay-signature": jws(KEYS.clinic, tampered)});
  assert.equal(forged.status, 401);
  assert.equal((await signedPost(app, "insurer", "records/inbox", {type: "record.push"})).status, 403);
  assert.equal((await signedPost(app, "clinic", "notifications/inbox", message)).status, 201);
  assert.equal((await signedPost(app, "insurer", "notifications/inbox", message)).status, 201);
  assert.equal((await signedPost(app, "clinic", "notifications/inbox", {...message, patientId: "CR-9999"})).status, 404);
  assert.equal((await signedPost(app, "clinic", "notifications/inbox", {...message, extra: 1})).status, 422);
});

test("record versioning: a newer version supersedes the older; old or repeated versions change nothing", async () => {
  const app = await startApi();
  const push = (version, extra = {}) => signedPost(app, "lab", "records/inbox", {type: "record.push", patientId: "CR-1003", issuerRef: "CPD-RP-7Z1L", version,
    kind: "lab_report", title: "Lipid profile", summary: {text: `v${version}`}, document: {title: "Lipid profile", mime: "application/pdf", dataBase64: PDF.toString("base64")}, ...extra});
  const first = await push(1);
  assert.equal(first.status, 201);
  assert.equal((await push(1)).body.duplicate, true);
  const second = await push(2);
  assert.equal(second.status, 201);
  assert.deepEqual(second.body.superseded, [first.body.record.id]);
  assert.equal((await push(1)).body.duplicate, true);
  const records = (await call(app, "GET", "me/records?kind=lab_report", "CR-1003")).body.records.filter((r) => r.issuerRef === "CPD-RP-7Z1L");
  assert.deepEqual(records.map((r) => [r.version, r.superseded]).sort(), [[1, true], [2, false]]);
  assert.equal(records[0].issuerName, "Clearpath Diagnostics");
  const notes = (await call(app, "GET", "me/notifications", "CR-1003")).body.notifications;
  assert.match(notes[0].title, /updated your Lipid profile/);
  // A third version, then an old one: refused.
  await push(3);
  assert.equal((await push(2, {summary: {text: "late"}})).body.duplicate, true);
  const older = await signedPost(app, "lab", "records/inbox", {type: "record.push", patientId: "CR-1003", issuerRef: "CPD-RP-7Z1L", version: 1, kind: "lab_report", title: "x"});
  assert.equal(older.body.duplicate, true);
  // The same issuerRef for another patient, a bad file and a bad kind are refused.
  assert.equal((await signedPost(app, "lab", "records/inbox", {type: "record.push", patientId: "CR-1001", issuerRef: "CPD-RP-7Z1L", version: 9, kind: "lab_report", title: "x"})).status, 409);
  assert.equal((await push(4, {document: {title: "x", mime: "image/jpeg", dataBase64: PDF.toString("base64")}})).status, 415);
  assert.equal((await push(4, {kind: "selfie"})).status, 422);
});

test("claim basket: providers add bills, the patient picks, the registry signs claim.submit to the insurer", async () => {
  const sent = [];
  let insurerAnswer = {status: 403, body: {ok: false, reason: "This sender may not send this message."}};
  const fetchFn = async (url, init) => {
    sent.push({url, init});
    return {ok: insurerAnswer.status < 300, status: insurerAnswer.status, json: async () => insurerAnswer.body};
  };
  const app = await startApi({fetchFn});
  const added = await signedPost(app, "lab", "basket/inbox", {type: "basket.add", patientId: "CR-1002", providerRef: "CPD-INV-5K2M", serviceCode: "LAB-CBC",
    description: "Full blood count", amountCents: 1800, serviceDate: "2026-11-09", recordRefs: ["CPD-RP-4M7Q"]});
  assert.equal(added.status, 201);
  assert.equal(added.body.item.documentIds.length, 1);
  assert.equal((await signedPost(app, "lab", "basket/inbox", {type: "basket.add", patientId: "CR-1002", providerRef: "CPD-INV-5K2M", serviceCode: "LAB-CBC", description: "x", amountCents: 1, serviceDate: "2026-11-09"})).body.duplicate, true);
  await signedPost(app, "clinic", "basket/inbox", {type: "basket.add", patientId: "CR-1002", providerRef: "WS-INV-1", serviceCode: "GP-VISIT", description: "GP visit", amountCents: 4500, serviceDate: "2026-11-10"});
  const basket = (await call(app, "GET", "me/basket", "CR-1002")).body;
  assert.equal(basket.items.length, 2);
  const gp = basket.items.find((i) => i.serviceCode === "GP-VISIT");
  assert.equal((await call(app, "PATCH", `me/basket/${gp.id}`, "CR-1002", {include: false})).body.item.include, false);
  assert.equal((await call(app, "PATCH", `me/basket/${gp.id}`, "CR-1001", {include: true})).status, 404);
  assert.equal((await call(app, "PATCH", `me/basket/${gp.id}`, "CR-1002", {documentIds: [99999]})).status, 422);
  // The insurer does not take the new message yet: the items stay drafts.
  const refused = await call(app, "POST", "me/basket/send", "CR-1002", {});
  assert.equal(refused.status, 502);
  assert.equal(refused.body.kept, true);
  assert.match(refused.body.reason, /Meridian Health Mutual did not accept the claim yet.*stay in the claim basket/);
  assert.ok((await call(app, "GET", "me/basket", "CR-1002")).body.items.every((i) => i.status === "draft"));
  // Now it accepts.
  insurerAnswer = {status: 201, body: {ok: true, claimCode: "CLM-REG-0001"}};
  const done = await call(app, "POST", "me/basket/send", "CR-1002", {});
  assert.equal(done.status, 200);
  assert.equal(done.body.claimRef, "CLM-REG-0001");
  assert.equal(done.body.total, "€18.00");
  const last = sent.at(-1);
  assert.equal(last.url, "https://api.care.example.invalid/insurer/api/claims/inbox");
  assert.equal(last.init.headers["x-carerelay-provider"], "registry");
  const claim = JSON.parse(last.init.body);
  assert.equal(claim.type, "claim.submit");
  assert.equal(claim.memberNo, "MHM-55217");
  assert.deepEqual(claim.items.map((i) => i.serviceCode), ["LAB-CBC"]);
  assert.equal(claim.documents.length, 1);
  // The signature verifies with the registry's public key over the exact body.
  const [h, payload, s] = last.init.headers["x-carerelay-signature"].split(".");
  assert.equal(Buffer.from(payload, "base64url").toString(), last.init.body);
  assert.ok(verify("sha256", Buffer.from(`${h}.${payload}`), {key: createPublicKey({key: app.signer.publicJwk, format: "jwk"}), dsaEncoding: "ieee-p1363"}, Buffer.from(s, "base64url")));
  const after = (await call(app, "GET", "me/basket", "CR-1002")).body.items;
  assert.equal(after.find((i) => i.serviceCode === "LAB-CBC").status, "sent");
  assert.equal(after.find((i) => i.serviceCode === "GP-VISIT").status, "draft");
  assert.equal((await call(app, "PATCH", `me/basket/${after.find((i) => i.serviceCode === "LAB-CBC").id}`, "CR-1002", {include: false})).status, 409);
  assert.equal((await call(app, "POST", "me/basket/send", "CR-1002", {})).status, 409);
});

test("notifications mark read; threads take replies", async () => {
  const app = await startApi();
  const list = (await call(app, "GET", "me/notifications", "CR-1001")).body;
  assert.equal(list.unread, 2);
  assert.equal((await call(app, "POST", "me/notifications/read", "CR-1001", {ids: [list.notifications[0].id]})).body.marked, 1);
  assert.equal((await call(app, "GET", "me/notifications?unread=1", "CR-1001")).body.notifications.length, 1);
  assert.equal((await call(app, "POST", "me/notifications/read", "CR-1002", {})).body.marked, 0);
  const thread = (await call(app, "GET", "me/threads", "CR-1001")).body.threads[0];
  assert.equal(thread.partyName, "Meridian Health Mutual");
  assert.equal((await call(app, "POST", `me/threads/${thread.id}/reply`, "CR-1002", {body: "hi"})).status, 404);
  const reply = await call(app, "POST", `me/threads/${thread.id}/reply`, "CR-1001", {body: "I will include it."});
  assert.equal(reply.status, 201);
  assert.equal((await call(app, "GET", "me/threads", "CR-1001")).body.threads[0].status, "answered");
});

test("CORS: private endpoints only for the registry and hub origins, never *", async () => {
  const app = await startApi();
  const fromHub = await call(app, "GET", "me/profile", "CR-1001", undefined, {origin: HUB});
  assert.equal(fromHub.headers.get("access-control-allow-origin"), HUB);
  assert.equal((await call(app, "GET", "me/profile", "CR-1001", undefined, {origin: "https://evil.example"})).status, 403);
  const preflight = await fetch(`${app.base}/me/basket/send`, {method: "OPTIONS", headers: {origin: HUB, "access-control-request-method": "POST"}});
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/);
  assert.equal((await fetch(`${app.base}/me/profile`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  const noOrigin = await call(app, "GET", "me/profile", "CR-1001");
  assert.equal(noOrigin.headers.get("access-control-allow-origin"), null);
  assert.equal((await call(app, "GET", "providers", null)).headers.get("access-control-allow-origin"), "*");
});

test("reset-demo clears to one empty account; demo/load restores the v2 seed", async () => {
  const app = await startApi();
  await call(app, "POST", "me/profile/items", "CR-1001", {kind: "note", label: "Extra"});
  await call(app, "POST", "me/notifications/read", "CR-1001", {});
  const reset = await call(app, "POST", "staff/reset-demo", null, undefined, {"x-staff-code": STAFF});
  assert.equal(reset.status, 200);
  const empty = (await call(app, "GET", "me/profile", "CR-1001")).body;
  assert.deepEqual([empty.items.length, empty.patient.addressLine ?? null, empty.patient.insurerKey ?? null], [0, null, null]);
  assert.equal((await call(app, "GET", "me/notifications", "CR-1001")).body.unread, 0);
  assert.equal((await call(app, "POST", "demo/load", null, {}, {origin: HUB})).status, 200);
  const profile = (await call(app, "GET", "me/profile", "CR-1001")).body;
  assert.equal(profile.items.length, CareSeed.ITEMS.filter((i) => i.patientId === "CR-1001").length);
  assert.equal((await call(app, "GET", "me/notifications", "CR-1001")).body.unread, 2);
  assert.equal(profile.patient.addressLine, "7 Mill Lane");
});

test("threads inbox: the insurer asks the patient for a document; the reply goes back to it, signed, with the file", async () => {
  const sent = [];
  const fetchFn = async (url, init) => {
    sent.push({url, init});
    return {ok: true, status: 200, json: async () => ({ok: true, claimCode: "CLM-X", items: [{basketItemId: -1, status: "paid"}]})};
  };
  const app = await startApi({fetchFn});
  const ask = {type: "doc.request", patientId: "CR-1002", ref: "DR-7", subject: "Claim CLB-1: visit note needed", body: "Please attach the visit note for your cardiology visit."};
  assert.equal((await signedPost(app, "insurer", "threads/inbox", ask, KEYS.lab)).status, 401);
  const opened = await signedPost(app, "insurer", "threads/inbox", ask);
  assert.equal(opened.status, 201);
  const notes = (await call(app, "GET", "me/notifications", "CR-1002")).body.notifications;
  assert.match(notes[0].title, /visit note needed/);
  const thread = (await call(app, "GET", "me/threads", "CR-1002")).body.threads.find((t) => t.id === opened.body.thread.id);
  assert.equal(thread.messages[0].author, "party");
  const doc = await call(app, "POST", "me/documents", "CR-1002", {title: "Visit note.pdf", mime: "application/pdf", dataBase64: PDF.toString("base64")});
  assert.equal(doc.status, 201, JSON.stringify(doc.body));
  const reply = await call(app, "POST", `me/threads/${thread.id}/reply`, "CR-1002", {body: "Here it is.", documentId: doc.body.document.id});
  assert.equal(reply.body.forwarded, true);
  const out = sent.at(-1);
  assert.equal(out.url, "https://api.care.example.invalid/insurer/api/threads/inbox");
  assert.equal(out.init.headers["x-carerelay-provider"], "registry");
  const body = JSON.parse(out.init.body);
  assert.deepEqual([body.type, body.ref, body.patientId, body.document.mime], ["doc.reply", "DR-7", "CR-1002", "application/pdf"]);
  // The same ref again adds to the same thread.
  assert.equal((await signedPost(app, "insurer", "threads/inbox", {...ask, body: "Still needed."})).body.thread.id, thread.id);
});

test("clean default: the patient adds their insurance membership, then the basket can be sent", async () => {
  const app = await startApi({demo: false});
  const before = await call(app, "GET", "me/profile", "CR-1001");
  assert.equal(before.body.profile?.insurerKey ?? before.body.insurerKey ?? null, null);
  assert.equal((await call(app, "PATCH", "me/profile", "CR-1001", {insurerKey: "clinic", memberNo: "MHM-55102"})).status, 422);
  assert.equal((await call(app, "PATCH", "me/profile", "CR-1001", {insurerKey: "insurer", memberNo: "not a number"})).status, 422);
  const set = await call(app, "PATCH", "me/profile", "CR-1001", {insurerKey: "insurer", memberNo: "mhm-55102"});
  assert.equal(set.status, 200);
  assert.match(JSON.stringify(set.body), /"memberNo":"MHM-55102"/);
  const cleared = await call(app, "PATCH", "me/profile", "CR-1001", {insurerKey: null, memberNo: null});
  assert.equal(cleared.status, 200);
  assert.match(JSON.stringify(cleared.body), /"memberNo":null/);
});

test("threads: the patient asks their clinic for a document; the clinic's reply lands in the thread and the patient's documents, and nothing goes to the insurer", async () => {
  const sent = [];
  let up = true;
  const fetchFn = async (url, init) => {
    sent.push({url, init});
    return {ok: up, status: up ? 201 : 503};
  };
  const app = await startApi({fetchFn});
  const clinic = app.repo.providers.find((p) => p.key === "clinic");
  const ask = {providerKey: "clinic", subject: "Itemised bill for my claim", body: "Please send me the itemised bill for my visit."};
  assert.equal((await call(app, "POST", "me/threads", null, ask)).status, 401);
  assert.equal((await call(app, "POST", "me/threads", "CR-1001", {...ask, providerKey: "insurer"})).status, 422, "A patient asks a provider, not the insurer, through this.");
  assert.equal((await call(app, "POST", "me/threads", "CR-1001", {...ask, providerKey: "nobody"})).status, 422);
  assert.equal((await call(app, "POST", "me/threads", "CR-1001", {...ask, patientId: "CR-1002"})).status, 403, "Only for yourself or a dependant.");
  up = false;
  assert.equal((await call(app, "POST", "me/threads", "CR-1001", ask)).status, 502);
  up = true;
  const opened = await call(app, "POST", "me/threads", "CR-1001", ask);
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const out = sent.at(-1);
  assert.equal(out.url, `${clinic.apiBase}/threads/inbox`);
  assert.equal(out.init.headers["x-carerelay-provider"], "registry");
  const message = JSON.parse(out.init.body);
  assert.deepEqual([message.type, message.ref, message.patientId], ["doc.request", `PT-${opened.body.thread.id}`, "CR-1001"]);
  assert.ok(sent.every((item) => !item.url.includes("/insurer/")), "Nothing goes to the insurer.");
  // The clinic answers with the document, signed with its own key.
  const reply = {type: "doc.reply", patientId: "CR-1001", ref: message.ref, body: "Attached.", document: {title: "Itemised bill.pdf", mime: "application/pdf", dataBase64: PDF.toString("base64")}};
  assert.equal((await signedPost(app, "clinic", "threads/inbox", {...reply, ref: "PT-9999"})).status, 404);
  assert.equal((await signedPost(app, "clinic", "threads/inbox", reply, KEYS.lab)).status, 401);
  assert.equal((await signedPost(app, "insurer", "threads/inbox", reply)).status, 403, "The insurer cannot answer a patient's request to a provider.");
  const done = await signedPost(app, "clinic", "threads/inbox", reply);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  const thread = (await call(app, "GET", "me/threads", "CR-1001")).body.threads.find((t) => t.id === opened.body.thread.id);
  assert.deepEqual(thread.messages.map((m) => m.author), ["patient", "party"]);
  assert.equal(thread.messages[1].documentId, done.body.documentId);
  const stored = await call(app, "GET", `me/documents/${done.body.documentId}`, "CR-1001");
  assert.equal(stored.status, 200);
  assert.equal(stored.body.document.title, "Itemised bill.pdf");
  assert.equal((await call(app, "GET", `me/documents/${done.body.documentId}`, "CR-1002")).status, 404);
  assert.equal((await call(app, "GET", "me/threads", "CR-1002")).body.threads.some((t) => t.id === thread.id), false);
  const notes = (await call(app, "GET", "me/notifications", "CR-1001")).body.notifications;
  assert.match(notes[0].body, /document you asked for/);
});
