// Checks Meridian's API on the in-memory repository, without Postgres, with throwaway
// provider and CareID keys and a stand-in registry. Run from sites/insurer/server: npm test
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { InsurerApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";

const ORIGIN = "https://carerelay-insurer.vercel.app";
const STAFF = "alderbrook-staff-demo";

/** A throwaway P-256 key pair as JWKs. */
function keyPair(kid) {
  const {publicKey, privateKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  return {
    privateJwk: {...privateKey.export({format: "jwk"}), kid: kid},
    publicJwk: {...publicKey.export({format: "jwk"}), kid: kid, alg: "ES256", use: "sig"},
  };
}

// The registry's provider list, as GET /registry/api/providers gives it (a plain array).
const KEYS = {};
const REGISTRY = [];
for (const [key, type, status] of [
  ["hospital", "hospital", "verified"],
  ["clinic", "clinic", "verified"],
  ["lab", "laboratory", "verified"],
  ["pharmacy-linden", "pharmacy", "verified"],
  ["pharmacy-harbour", "pharmacy", "verified"],
  ["pharmacy-oakfield", "pharmacy", "verified"],
  ["bloodbank", "blood_centre", "verified"],
  ["rogue-clinic", "clinic", "suspended"],
]) {
  KEYS[key] = keyPair(`provider-${key}-2026-11`);
  REGISTRY.push({key: key, name: `Test ${key}`, type: type, status: status, publicJwk: KEYS[key].publicJwk});
}
const CAREID = keyPair("careid-registry-2026-11");

/** Make a CareID token signed with the throwaway registry key. */
function careId(sub, scope = ["records:read", "claims:submit"], extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({alg: "ES256", kid: CAREID.privateJwk.kid})).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: "https://carerelay-registry.vercel.app", aud: "carerelay", sub: sub, name: "Test", scope: scope,
    iat: now, exp: now + 900, jti: "t", ...extra,
  })).toString("base64url");
  const signature = sign("sha256", Buffer.from(`${header}.${payload}`), {key: createPrivateKey({key: CAREID.privateJwk, format: "jwk"}), dsaEncoding: "ieee-p1363"});
  return `${header}.${payload}.${signature.toString("base64url")}`;
}

const running = [];
after(() => Promise.all(running.map((app) => app.close())));

/** Start an API on a free port. */
async function startApi(options = {}) {
  const repo = options.repo ?? new MemoryRepository();
  const logs = [];
  const api = new InsurerApi({
    repo: repo,
    senders: new SenderVerifier({providers: async () => structuredClone(REGISTRY)}),
    careId: new CareIdVerifier({jwks: async () => ({keys: [CAREID.publicJwk]})}),
    staffCode: STAFF,
    log: (entry) => logs.push(entry),
    ...options,
  });
  const server = http.createServer(api.handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/insurer/api`;
  const close = () => new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(resolve);
    server.closeAllConnections();
  });
  const app = {base, api, repo, logs, close};
  running.push(app);
  if (options.demo !== false && !options.repo) {
    assert.equal((await post(`${base}/demo/load`, {})).status, 200);
  }
  return app;
}

async function call(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers};
}

function post(url, body, headers = {}) {
  return call(url, {method: "POST", headers: {"content-type": "application/json", ...headers}, body: typeof body === "string" ? body : JSON.stringify(body)});
}

/** Send a claim signed as a provider, the way their outboxes do. */
function sendClaim(base, provider, body, options = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const signer = new ProviderSigner(KEYS[options.signAs || provider].privateJwk);
  return call(`${base}/claims/inbox`, {
    method: "POST",
    headers: {"content-type": "application/json", "x-carerelay-provider": provider, "x-carerelay-signature": options.signature ?? signer.sign(options.signedText ?? text)},
    body: text,
  });
}

// The exact claim bodies each live provider sends (from their READMEs and code).
const SAMPLES = {
  hospital: {type: "carerelay.claim", claimCode: "CLM-AGH-7KQ2M", provider: "hospital", providerName: "Alderbrook General Hospital", patientId: "CR-1002", memberNumber: "MHM-55217", insurer: "Meridian Health Mutual", plan: "Meridian Gold", serviceDate: "2026-11-24", services: [{code: "ER-VISIT", quantity: 1, unitCents: 16000, amountCents: 16000}, {code: "ADMIT-DAY", quantity: 2, unitCents: 42000, amountCents: 84000}], totalCents: 100000, currency: "EUR", reference: "APT-7Q2K", sentAt: "2026-11-24T10:00:00.000Z"},
  clinic: {type: "carerelay.claim", claimCode: "WS-CL-4H7K2P", provider: "clinic", providerName: "Willow Street Family Clinic", patientId: "CR-1001", memberNumber: "MHM-55102", insurer: "Meridian Health Mutual", plan: "Meridian Silver", serviceDate: "2026-11-24", services: [{code: "GP-VISIT", quantity: 1, unitCents: 4500, amountCents: 4500}], totalCents: 4500, currency: "EUR", reference: "WS-V-1042", sentAt: "2026-11-24T10:01:00.000Z"},
  lab: {type: "carerelay.claim", claimCode: "CPD-CL-9M3X7Q", provider: "lab", providerName: "Clearpath Diagnostics", patientId: "CR-1003", memberNumber: "MHM-55388", insurer: "Meridian Health Mutual", plan: "Meridian Basic", serviceDate: "2026-11-24", services: [{code: "LAB-CBC", quantity: 1, unitCents: 1800, amountCents: 1800}], totalCents: 1800, currency: "EUR", reference: "WS-LO-2231", sentAt: "2026-11-24T10:02:00.000Z"},
  "pharmacy-linden": {type: "carerelay.claim", claimCode: "LIN-CL-K2P9QX", provider: "pharmacy-linden", providerName: "Linden Pharmacy", patientId: "CR-1004", memberNumber: "MHM-55401", insurer: "Meridian Health Mutual", plan: "Meridian Gold", serviceDate: "2026-11-24", services: [{code: "RX-DISPENSE", quantity: 1, unitCents: 1340, amountCents: 1340, feeCents: 450, medicineCents: 890, description: "Amoxicillin 250 mg/5 ml × 1"}], totalCents: 1340, currency: "EUR", reference: "WS-RX-5521", sentAt: "2026-11-24T10:03:00.000Z"},
  "pharmacy-harbour": {type: "carerelay.claim", claimCode: "HSC-CL-7TQ3MD", provider: "pharmacy-harbour", providerName: "Harbourside Chemist", patientId: "CR-1001", memberNumber: "MHM-55102", insurer: "Meridian Health Mutual", plan: "Meridian Silver", serviceDate: "2026-11-24", services: [{code: "RX-DISPENSE", quantity: 1, unitCents: 1650, amountCents: 1650, feeCents: 450, medicineCents: 1200, description: "Atorvastatin 20 mg × 1"}, {code: "RX-DISPENSE", quantity: 1, unitCents: 840, amountCents: 840, feeCents: 450, medicineCents: 390, description: "Paracetamol 500 mg × 1"}], totalCents: 2490, currency: "EUR", reference: "WS-RX-5530", sentAt: "2026-11-24T10:04:00.000Z"},
  "pharmacy-oakfield": {type: "carerelay.claim", claimCode: "OAK-CL-3JX8VB", provider: "pharmacy-oakfield", providerName: "Oakfield 24h Pharmacy", patientId: "CR-1003", memberNumber: "MHM-55388", insurer: "Meridian Health Mutual", plan: "Meridian Basic", serviceDate: "2026-11-24", services: [{code: "RX-DISPENSE", quantity: 1, unitCents: 1100, amountCents: 1100, feeCents: 450, medicineCents: 650, description: "Salbutamol inhaler × 1"}], totalCents: 1100, currency: "EUR", reference: "WS-RX-5544", sentAt: "2026-11-24T10:05:00.000Z"},
};

test("health, state and the public estimate", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "meridian-health-mutual-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.deepEqual(state.body.plans.map((plan) => [plan.key, plan.monthlyPremium]), [["basic", "€89.00"], ["silver", "€148.00"], ["gold", "€235.00"]]);
  assert.equal(state.body.network.length, 8);
  assert.ok(state.body.reference.rules.gold["GP-VISIT"]);
  assert.ok(!JSON.stringify(state.body).includes("MHM-55"), "No member data in the public state.");
  // Silver MRI: €310 all to the deductible, pre-approval needed.
  const mri = await post(`${app.base}/coverage/estimate`, {plan: "silver", serviceCode: "LAB-MRI-KNEE"});
  assert.equal(mri.status, 200);
  assert.equal(mri.body.patientPays, "€310.00");
  assert.equal(mri.body.preApprovalRequired, true);
  // Silver MRI with the deductible met: 80% of €310 = €248.
  const met = await post(`${app.base}/coverage/estimate`, {plan: "silver", serviceCode: "LAB-MRI-KNEE", deductibleMet: true});
  assert.equal(met.body.insurerPays, "€248.00");
  // Basic excludes MRI; Gold GP visits are free; 3 Basic GP visits at a €25 fee.
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "basic", serviceCode: "LAB-MRI-KNEE"})).body.covered, false);
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "gold", serviceCode: "GP-VISIT"})).body.patientPays, "€0.00");
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "basic", serviceCode: "GP-VISIT", quantity: 3})).body.patientPays, "€75.00");
  // Refusals.
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "platinum", serviceCode: "GP-VISIT"})).status, 422);
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "gold", serviceCode: "GP-VISIT", patientId: "CR-1001"})).status, 400);
  assert.equal((await post(`${app.base}/coverage/estimate`, {plan: "gold", serviceCode: "RX-DISPENSE"})).body.field, "amount");
});

test("no provider can send a claim: every direct claim is refused with a 403, logged, and nothing is stored or decided", async () => {
  const app = await startApi();
  const before = (await app.repo.staffQueue()).claims.length;
  const usage = await app.repo.member("CR-1002");
  for (const [provider, body] of Object.entries(SAMPLES)) {
    const answer = await sendClaim(app.base, provider, body);
    assert.equal(answer.status, 403, `${provider}: ${JSON.stringify(answer.body)}`);
    assert.match(answer.body.reason, /Providers never send claims/);
  }
  // However it is signed or who claims to send it, the answer is the same: unknown, wrong key, bad signature, blood bank.
  const cases = [
    () => sendClaim(app.base, "nobody", SAMPLES.clinic, {signAs: "clinic"}),
    () => sendClaim(app.base, "clinic", SAMPLES.clinic, {signAs: "hospital"}),
    () => sendClaim(app.base, "clinic", SAMPLES.clinic, {signature: "not-a-jws"}),
    () => sendClaim(app.base, "bloodbank", {...SAMPLES.clinic, provider: "bloodbank"}),
  ];
  for (const run of cases) {
    assert.equal((await run()).status, 403);
  }
  const queue = await app.repo.staffQueue();
  assert.equal(queue.claims.length, before, "No claim was stored.");
  assert.deepEqual(await app.repo.member("CR-1002"), usage, "No usage changed.");
  assert.equal(queue.inbox.filter((entry) => entry.result === "refused").length, Object.keys(SAMPLES).length + cases.length);
  assert.equal(queue.inbox.filter((entry) => entry.result === "accepted").length, 0);
  // The registry being down changes nothing: the insurer never looks a provider up.
  const down = await startApi({senders: new SenderVerifier({providers: async () => {
    throw new Error("down");
  }})});
  assert.equal((await sendClaim(down.base, "clinic", SAMPLES.clinic)).status, 403);
});

test("a provider cannot answer the insurer either: a signed doc.reply from a provider is refused", async () => {
  const app = await startApi();
  const text = JSON.stringify({type: "doc.reply", ref: "DR-1", patientId: "CR-1001", body: "Itemised bill.",
    document: {title: "bill.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4 bill").toString("base64")}});
  for (const provider of ["clinic", "hospital", "lab"]) {
    const answer = await call(`${app.base}/threads/inbox`, {method: "POST", body: text,
      headers: {"content-type": "application/json", "x-carerelay-provider": provider, "x-carerelay-signature": new ProviderSigner(KEYS[provider].privateJwk).sign(text)}});
    assert.equal(answer.status, 403, provider);
  }
});

test("claims for a non-member are denied; held MRI is paid after staff approve the pre-approval", async () => {
  const app = await startApi();
  const stranger = await fromRegistry(app.base, "claims/inbox", gpClaim("CLB-ZZ0001", {memberNo: "MHM-99999"}));
  assert.equal(stranger.status, 201, JSON.stringify(stranger.body));
  assert.equal(stranger.body.status, "rejected");
  // CR-1001's seeded MRI claim waits for PA-26-0041.
  let claims = await app.repo.claimsFor("CR-1001");
  assert.equal(claims.find((claim) => claim.claimCode === "CLM-LAB-26-1104").status, "needs pre-approval");
  assert.equal((await post(`${app.base}/staff/pre-approvals/PA-26-0041/decide`, {decision: "approved"}, {"x-staff-code": "wrong"})).status, 401);
  const decided = await post(`${app.base}/staff/pre-approvals/PA-26-0041/decide`, {decision: "approved", note: "Referral seen."}, {"x-staff-code": STAFF});
  assert.equal(decided.status, 200);
  assert.equal(decided.body.preApproval.validUntil, "2026-12-31");
  assert.equal(decided.body.claims[0].status, "approved");
  claims = await app.repo.claimsFor("CR-1001");
  assert.equal(claims.find((claim) => claim.claimCode === "CLM-LAB-26-1104").lines[0].outcome, "covered");
  assert.equal((await post(`${app.base}/staff/pre-approvals/PA-26-0041/decide`, {decision: "denied"}, {"x-staff-code": STAFF})).status, 409);
  assert.equal((await post(`${app.base}/staff/pre-approvals/PA-26-9999/decide`, {decision: "denied"}, {"x-staff-code": STAFF})).status, 404);
});

test("CareID: own plan and claims, a guardian's dependant, never anyone else", async () => {
  const app = await startApi();
  const own = await call(`${app.base}/me/coverage`, {headers: {authorization: `Bearer ${careId("CR-1001")}`}});
  assert.equal(own.status, 200);
  assert.equal(own.body.member.memberNumber, "MHM-55102");
  assert.equal(own.body.member.planName, "Meridian Silver");
  const claims = await call(`${app.base}/me/claims`, {headers: {authorization: `Bearer ${careId("CR-1001")}`}});
  assert.ok(claims.body.claims.length >= 5);
  assert.ok(claims.body.claims.every((claim) => claim.patientId === "CR-1001"));
  assert.ok(!JSON.stringify(claims.body).includes("fingerprint"));
  // Guardian CR-1003 reads CR-1004 (Meridian's register, or the token's guardian_of).
  const child = await call(`${app.base}/me/claims?patient=CR-1004`, {headers: {authorization: `Bearer ${careId("CR-1003")}`}});
  assert.equal(child.status, 200);
  assert.ok(child.body.claims.every((claim) => claim.patientId === "CR-1004"));
  assert.equal((await call(`${app.base}/me/claims?patient=CR-1001`, {headers: {authorization: `Bearer ${careId("CR-1003")}`}})).status, 403);
  assert.equal((await call(`${app.base}/me/claims?patient=CR-1003`, {headers: {authorization: `Bearer ${careId("CR-1004")}`}})).status, 403);
  // No token, a bad token, a foreign signature, a missing scope.
  assert.equal((await call(`${app.base}/me/claims`)).status, 401);
  assert.equal((await call(`${app.base}/me/claims`, {headers: {authorization: "Bearer abc.def.ghi"}})).status, 401);
  const forged = careId("CR-1001").split(".");
  forged[1] = Buffer.from(JSON.stringify({iss: "https://carerelay-registry.vercel.app", aud: "carerelay", sub: "CR-1002", scope: ["records:read"], exp: 9999999999})).toString("base64url");
  assert.equal((await call(`${app.base}/me/claims`, {headers: {authorization: `Bearer ${forged.join(".")}`}})).status, 401);
  assert.equal((await call(`${app.base}/me/claims`, {headers: {authorization: `Bearer ${careId("CR-1001", ["appointments:write"])}`}})).status, 403);
  const expired = careId("CR-1001", ["records:read"], {exp: Math.floor(Date.now() / 1000) - 120});
  assert.equal((await call(`${app.base}/me/claims`, {headers: {authorization: `Bearer ${expired}`}})).status, 401);
});

test("CareID pre-approval requests follow the plan's rules", async () => {
  const app = await startApi();
  const auth = (sub) => ({authorization: `Bearer ${careId(sub)}`});
  const ok = await post(`${app.base}/me/pre-approvals`, {serviceCode: "ADMIT-DAY", provider: "hospital", note: "Planned knee surgery."}, auth("CR-1002"));
  assert.equal(ok.status, 201);
  assert.equal(ok.body.preApproval.status, "pending");
  assert.match(ok.body.preApproval.id, /^PA-26-\d{4}$/);
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "ADMIT-DAY", provider: "hospital"}, auth("CR-1002"))).status, 409);
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "LAB-MRI-KNEE", provider: "lab"}, auth("CR-1003"))).status, 422, "Basic excludes MRI.");
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "GP-VISIT", provider: "clinic"}, auth("CR-1002"))).status, 422);
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "LAB-MRI-KNEE", provider: "elsewhere"}, auth("CR-1002"))).status, 422);
  const forChild = await post(`${app.base}/me/pre-approvals`, {serviceCode: "LAB-MRI-KNEE", provider: "lab", patientId: "CR-1004"}, auth("CR-1003"));
  assert.equal(forChild.status, 201);
  assert.equal(forChild.body.preApproval.patientId, "CR-1004");
  const readOnly = {authorization: `Bearer ${careId("CR-1001", ["records:read"])}`};
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "LAB-MRI-KNEE", provider: "lab"}, readOnly)).status, 403);
});

test("staff desk needs the code; limits, sizes, CORS and errors", async () => {
  const app = await startApi({limits: {perMinute: 500, writesPerMinute: 2, inboxPerMinute: 500}});
  assert.equal((await call(`${app.base}/staff/claims`)).status, 401);
  const unset = await startApi({staffCode: ""});
  assert.equal((await call(`${unset.base}/staff/claims`, {headers: {"x-staff-code": ""}})).status, 503);
  assert.equal((await post(`${app.base}/coverage/estimate`, JSON.stringify({pad: "x".repeat(9000)}))).status, 413);
  assert.equal((await call(`${app.base}/coverage/estimate`, {method: "POST", headers: {"content-type": "text/plain"}, body: "{}"})).status, 415);
  assert.equal((await call(`${app.base}/state`, {method: "DELETE"})).status, 405);
  assert.equal((await call(`${app.base}/nothing`)).status, 404);
  const own = await call(`${app.base}/state`, {headers: {origin: ORIGIN}});
  assert.equal(own.headers.get("access-control-allow-origin"), ORIGIN);
  const hub = await call(`${app.base}/me/claims`, {method: "OPTIONS", headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(hub.status, 204);
  assert.match(hub.headers.get("access-control-allow-headers"), /authorization/);
  assert.equal((await call(`${app.base}/state`, {headers: {origin: "https://evil.example"}})).headers.get("access-control-allow-origin"), null);
  const auth = {authorization: `Bearer ${careId("CR-1002")}`};
  for (let i = 0; i < 2; i += 1) {
    await post(`${app.base}/me/pre-approvals`, {serviceCode: "GP-VISIT", provider: "clinic"}, auth);
  }
  assert.equal((await post(`${app.base}/me/pre-approvals`, {serviceCode: "GP-VISIT", provider: "clinic"}, auth)).status, 429);
  const repo = new MemoryRepository();
  repo.reference = async () => {
    throw new Error("relation \"plans\" does not exist at /app/server/src/pg-repository.js:1");
  };
  const broken = await startApi({repo: repo});
  const failed = await fetch(`${broken.base}/state`);
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes("relation"));
});

test("staff reset-demo clears every member and claim; demo/load re-seeds claims, pre-approvals, usage and the inbox log", async () => {
  const app = await startApi();
  const seeded = await app.repo.staffQueue();
  const usageBefore = await app.repo.member("CR-1001");
  assert.equal((await fromRegistry(app.base, "claims/inbox", gpClaim("CLB-GP0001"))).status, 201);
  assert.equal((await post(`${app.base}/staff/pre-approvals/PA-26-0041/decide`, {decision: "approved"}, {"x-staff-code": STAFF})).status, 200);
  assert.notDeepEqual(await app.repo.member("CR-1001"), usageBefore);
  assert.equal((await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": "wrong"})).status, 401);
  assert.equal((await call(`${app.base}/staff/reset-demo`, {headers: {"x-staff-code": STAFF}})).status, 405);
  const cleared = await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": STAFF});
  assert.equal(cleared.status, 200);
  assert.deepEqual([cleared.body.claims, cleared.body.preApprovals, cleared.body.members], [0, 0, 0]);
  assert.equal(await app.repo.member("CR-1001"), null);
  const reset = await post(`${app.base}/demo/load`, {}, {origin: "https://carerelay-hub.vercel.app"});
  assert.equal(reset.status, 200);
  assert.equal(reset.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
  assert.equal(reset.body.counts.claims, seeded.claims.length);
  const after = await app.repo.staffQueue();
  assert.equal(after.claims.length, seeded.claims.length);
  assert.equal(after.claims.some((claim) => claim.claimCode === "CLB-GP0001"), false);
  assert.equal(after.preApprovals.find((request) => request.id === "PA-26-0041").status, "pending");
  assert.equal(after.inbox.length, 0);
  assert.deepEqual(await app.repo.member("CR-1001"), usageBefore);
  const again = await app.repo.requestPreApproval("CR-1003", {serviceCode: "LAB-MRI-KNEE", provider: "lab"}, new Date().toISOString());
  if (again.ok) {
    assert.equal(again.preApproval.id, "PA-26-0042");
  }
});

// ---- v2: claims from the patient's basket (claim.submit signed by the registry) ----------

/** Sign a message as the registry does: with its CareID key. */
function registrySigned(text, key = CAREID) {
  const header = Buffer.from(JSON.stringify({alg: "ES256", kid: key.privateJwk.kid})).toString("base64url");
  const input = `${header}.${Buffer.from(text).toString("base64url")}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: createPrivateKey({key: key.privateJwk, format: "jwk"}), dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

function fromRegistry(base, path, message, key = CAREID) {
  const text = JSON.stringify(message);
  return post(`${base}/${path}`, text, {"x-carerelay-provider": "registry", "x-carerelay-signature": registrySigned(text, key)});
}

const PDF64 = Buffer.from("%PDF-1.4 test").toString("base64");

/** A GP-visit claim.submit as the registry sends it from the patient's claim basket. */
function gpClaim(claimRef, patch = {}) {
  return {type: "claim.submit", claimRef, sentAt: new Date().toISOString(), submittedBy: "patient", patientId: "CR-1001", memberNo: "MHM-55102",
    items: [{basketItemId: 11, providerKey: "clinic", providerRef: "WS-INV-1-1", serviceCode: "GP-VISIT", description: "GP visit", amountCents: 4500, serviceDate: "2026-11-20", documentIds: [1]}],
    totalCents: 4500, documents: [{id: 1, title: "Invoice WS-INV-1.pdf", mime: "application/pdf", sha256: "x", dataBase64: PDF64}], ...patch};
}

test("v2: claim.submit from the registry is decided at once; a specialist visit without a visit note waits for documents, the patient's reply decides it", async () => {
  const outbound = [];
  const fetchFn = async (url, init) => {
    outbound.push({url, init});
    return {ok: true, status: 201, json: async () => ({ok: true})};
  };
  const app = await startApi({signer: new ProviderSigner(KEYS.clinic.privateJwk), registryApi: "https://registry.test/registry/api", fetchFn});
  const gp = gpClaim("CLB-GP0001");
  assert.equal((await fromRegistry(app.base, "claims/inbox", gp, KEYS.clinic)).status, 401, "Only the registry's key.");
  const done = await fromRegistry(app.base, "claims/inbox", gp);
  assert.equal(done.status, 201, JSON.stringify(done.body));
  assert.equal(done.body.claimCode, "CLB-GP0001");
  assert.ok(["approved", "part_approved"].includes(done.body.status));
  assert.equal(done.body.items[0].basketItemId, 11);
  assert.equal(done.body.items[0].status, "paid");
  assert.equal((await fromRegistry(app.base, "claims/inbox", gp)).body.duplicate, true);

  const spec = {...gp, claimRef: "CLB-SP0002", items: [{...gp.items[0], basketItemId: 12, providerKey: "hospital", serviceCode: "SPEC-VISIT", amountCents: 9000}], totalCents: 9000};
  const held = await fromRegistry(app.base, "claims/inbox", spec);
  assert.equal(held.body.status, "needs_documents");
  assert.equal(held.body.items[0].status, "sent");
  await app.api.service.v2.pending;
  const ask = outbound.find((item) => item.url === "https://registry.test/registry/api/threads/inbox");
  assert.equal(ask.init.headers["x-carerelay-provider"], "insurer");
  const message = JSON.parse(ask.init.body);
  assert.equal(message.type, "doc.request");
  assert.match(message.body, /visit note/);
  // A wrong ref or someone else's patient is refused; the right reply decides the claim.
  assert.equal((await fromRegistry(app.base, "threads/inbox", {type: "doc.reply", ref: message.ref, patientId: "CR-1002", body: "x"})).status, 404);
  const reply = await fromRegistry(app.base, "threads/inbox", {type: "doc.reply", ref: message.ref, patientId: "CR-1001", body: "Here it is.",
    document: {title: "scan.pdf", mime: "application/pdf", dataBase64: Buffer.from("%PDF-1.4 visit note").toString("base64")}});
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  assert.equal(reply.body.documentStored, true);
  assert.ok(["approved", "part_approved", "rejected"].includes(reply.body.claim.status));
  const desk = await call(`${app.base}/staff/claims`, {headers: {"x-staff-code": STAFF}});
  const claim = desk.body.claims.find((item) => item.claimCode === "CLB-SP0002");
  assert.equal(claim.documents.length, 2);
  assert.equal(claim.docRequests[0].status, "answered");
  const file = await call(`${app.base}/staff/documents/${claim.documents[1].id}`, {headers: {"x-staff-code": STAFF}});
  assert.equal(Buffer.from(file.body.document.dataBase64, "base64").toString(), "%PDF-1.4 visit note");
  // Staff can ask only the patient; asking a provider is refused (the patient may ask the provider themselves).
  const asked = await post(`${app.base}/staff/claims/CLB-SP0002/doc-requests`, {askParty: "provider", partyKey: "hospital", text: "Please send the itemised bill."}, {"x-staff-code": STAFF});
  assert.equal(asked.status, 422);
  assert.equal(asked.body.field, "askParty");
  const again = await post(`${app.base}/staff/claims/CLB-SP0002/doc-requests`, {askParty: "patient", text: "Please send the itemised bill."}, {"x-staff-code": STAFF});
  assert.equal(again.status, 201);
  assert.equal(again.body.request.askParty, "patient");
  await app.api.service.v2.pending;
  assert.ok(outbound.every((item) => item.url.startsWith("https://registry.test/")), "Every insurer request goes to the registry, for the patient.");
});

test("clean default: plans and rules only, no members or claims; demo/clear returns there; rate limited", async () => {
  const app = await startApi({demo: false});
  const queue = await app.repo.staffQueue();
  assert.deepEqual([queue.claims.length, queue.preApprovals.length, await app.repo.member("CR-1001")], [0, 0, null]);
  assert.ok(Object.keys((await app.repo.reference()).plans).length > 0);
  assert.equal((await post(`${app.base}/demo/load`, {})).body.counts.members, 4);
  assert.ok(await app.repo.member("CR-1001"));
  assert.deepEqual((await post(`${app.base}/demo/clear`, {})).body.counts, {claims: 0, preApprovals: 0, members: 0});
  for (let i = 0; i < 3; i += 1) {
    await post(`${app.base}/demo/clear`, {});
  }
  assert.equal((await post(`${app.base}/demo/clear`, {})).status, 429);
});
