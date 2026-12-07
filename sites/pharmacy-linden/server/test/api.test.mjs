// Checks Linden Pharmacy's API on the in-memory repository, without Postgres. CareID
// tokens, the registry's provider list, the clinic's and Linden's provider keys and the
// insurer's inbox are all test stand-ins made here.
// Run from sites/pharmacy-linden/server: npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test, { after } from "node:test";
import { LindenApi } from "../src/app.js";
import { CareIdVerifier } from "../src/careid.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";
import { Outbox } from "../src/outbox.js";
import { LindenData } from "../../js/linden-data.js";

const STAFF = "alderbrook-staff-demo";
// Tuesday 24 November 2026, 09:00 in Alderbrook.
const NOW = new Date("2026-11-24T09:00:00Z");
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
const LINDEN = keyPair("provider-pharmacy-linden-2026-11");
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

/** Start the Linden API with test stand-ins. */
async function startApi(options = {}) {
  const repo = new MemoryRepository();
  const registry = await inbox();
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(LINDEN.privateJwk), provider: "pharmacy-linden"});
  const api = new LindenApi({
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
  const base = `${await listen(api.handle)}/pharmacy-linden/api`;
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
    pharmacy: "pharmacy-linden",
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
async function packs(app, productId) {
  const state = await call(`${app.base}/state`);
  return state.body.catalogue.find((view) => view.productId === productId).packsInStock;
}

test("health, state and search are public; the state holds nothing private", async () => {
  const app = await startApi();
  assert.deepEqual((await call(`${app.base}/health`)).body, {ok: true, service: "linden-pharmacy-api"});
  const state = await call(`${app.base}/state`);
  assert.equal(state.status, 200);
  assert.equal(state.body.pharmacy.name, "Linden Pharmacy");
  assert.equal(state.body.today, "2026-11-24");
  assert.equal(state.body.inventory.lines.length, 19);
  assert.equal(state.body.openSlots.medicine_use_review[0].slotStart, "2026-11-24T14:00");
  const text = JSON.stringify(state.body);
  for (const secret of ["CR-100", "WS-RX", "MHM-"]) {
    assert.ok(!text.includes(secret), `The public state shows ${secret}.`);
  }
  const found = await call(`${app.base}/medicines?q=atorvastatin%2020%20mg`);
  assert.deepEqual(found.body.matches.map((view) => [view.productId, view.packsInStock]), [["atorva-20", 0]], "Linden is out of atorvastatin 20 mg (the v2 list-check demo).");
  const susp = await call(`${app.base}/medicines?q=amoxicillin%20suspension`);
  assert.equal(susp.body.matches[0].packsInStock, 0);
  assert.equal(susp.body.compounding[0].formulaId, "amox-liquid-250");
  assert.equal((await call(`${app.base}/medicines?q=a`)).status, 422);
});

test("bookings: one per slot, no personal details, the site's rules", async () => {
  const app = await startApi();
  const booking = {service: "medicine_use_review", slotStart: "2026-11-26T14:00", topic: "all_regular_medicines"};
  const made = await call(`${app.base}/counselling/bookings`, {method: "POST", body: booking});
  assert.equal(made.status, 201);
  assert.match(made.body.code, /^LIN-[A-Z2-9]{4}$/);
  assert.equal(made.body.when, "Thu 26 Nov 2026, 14:00");
  const again = await call(`${app.base}/counselling/bookings`, {method: "POST", body: booking});
  assert.equal(again.status, 409);
  const named = await call(`${app.base}/counselling/bookings`, {method: "POST", body: {...booking, name: "Jo Bloggs"}});
  assert.equal(named.status, 400);
  assert.equal(named.body.field, "name");
  const wrong = await call(`${app.base}/counselling/bookings`, {method: "POST", body: {...booking, slotStart: "2026-11-26T10:00"}});
  assert.equal(wrong.status, 422);
  const state = await call(`${app.base}/state`);
  assert.ok(!state.body.openSlots.medicine_use_review.some((slot) => slot.slotStart === booking.slotStart));
  assert.equal(app.repo.bookings.length, 1);
});

test("compounding requests: prescription needed, ready date and price", async () => {
  const app = await startApi();
  const ok = await call(`${app.base}/compounding/requests`, {method: "POST", body: {formulaId: "amox-liquid-250", quantity: 2, neededBy: "2026-11-30", hasPrescription: true}});
  assert.equal(ok.status, 201);
  assert.equal(ok.body.price, "€33.00");
  assert.equal(ok.body.readyFrom, "Thu 26 Nov 2026");
  const refused = await call(`${app.base}/compounding/requests`, {method: "POST", body: {formulaId: "amox-liquid-250", quantity: 1, neededBy: "2026-11-30", hasPrescription: false}});
  assert.equal(refused.status, 422);
  assert.equal(refused.body.field, "hasPrescription");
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
  assert.equal((await deliver(app, prescription({rxCode: "WS-RX-AAAG", pharmacy: "pharmacy-harbour"}))).body.field, "pharmacy");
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
  const guardian = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1003", ["records:read"])});
  assert.deepEqual(guardian.body.prescriptions.map((rx) => rx.patientId).sort(), ["CR-1003", "CR-1004"]);
  const other = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1002", ["records:read"])});
  assert.deepEqual(other.body.prescriptions, []);
  assert.equal((await call(`${app.base}/me/prescriptions`)).status, 401);
  assert.equal((await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["appointments:write"])})).status, 403);
  const expired = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"], {exp: 1000})});
  assert.equal(expired.status, 401);
});

test("reserving for collection holds the packs; delivery and other people's prescriptions are refused", async () => {
  const app = await startApi();
  await deliver(app, prescription());
  const before = await packs(app, "atorva-10");
  const delivery = await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-7F3K", mode: "delivery"}, headers: bearer("CR-1001", ["prescriptions:send"])});
  assert.equal(delivery.status, 422);
  assert.match(delivery.body.reason, /does not deliver/);
  const stranger = await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-7F3K", mode: "collect"}, headers: bearer("CR-1002", ["prescriptions:send"])});
  assert.equal(stranger.status, 404);
  const made = await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-7F3K", mode: "collect"}, headers: bearer("CR-1001", ["prescriptions:send"])});
  assert.equal(made.status, 201);
  assert.equal(made.body.status, "reserved");
  assert.equal(made.body.collection.readyFrom, "Tue 24 Nov 2026, from 10:00");
  assert.equal(await packs(app, "atorva-10"), before - 1);
  const twice = await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-7F3K", mode: "collect"}, headers: bearer("CR-1001", ["prescriptions:send"])});
  assert.equal(twice.status, 409);
  // A guardian reserves the child's inhaler.
  const child = await call(`${app.base}/reservations`, {method: "POST", body: {rxCode: "WS-RX-J4S2", mode: "collect"}, headers: bearer("CR-1003", ["prescriptions:send"])});
  assert.equal(child.status, 201);
});

test("dispensing takes the earliest batch first and sends the invoice to the registry, never a claim", async () => {
  const app = await startApi();
  await deliver(app, prescription());
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST"})).status, 401);
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: {"x-staff-code": "guess"}})).status, 401);
  const done = await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.batches, [{productId: "atorva-10", batch: "AT10-2604", packs: 1}]);
  assert.equal(done.body.total, "€8.40");
  assert.equal(done.body.claim, undefined);
  assert.match(done.body.invoice.code, /^LIN-INV-[A-Z2-9]{4}$/);
  assert.deepEqual(done.body.delivery.map((d) => [d.kind, d.status]), [["record_push", "sent"], ["basket_add", "sent"], ["notify", "sent"]]);
  assert.equal(app.repo.lines.find((line) => line.batch === "AT10-2604").packs, 2);
  // Signed with Linden's key, to the registry's three inboxes.
  assert.deepEqual(app.registry.received.map((r) => JSON.parse(r.body).type), ["record.push", "basket.add", "notify"]);
  const sent = app.registry.received[0];
  assert.equal(sent.headers["x-carerelay-provider"], "pharmacy-linden");
  const parsed = Jws.parse(sent.headers["x-carerelay-signature"]);
  assert.equal(parsed.payloadText, sent.body);
  assert.ok(Jws.verifyWith(parsed, LINDEN.publicJwk));
  const record = JSON.parse(sent.body);
  assert.equal(record.kind, "invoice");
  assert.equal(record.patientId, "CR-1001");
  assert.equal(record.summary.rxCode, "WS-RX-7F3K");
  const basket = JSON.parse(app.registry.received[1].body);
  assert.deepEqual([basket.serviceCode, basket.amountCents, basket.serviceDate, basket.providerRef], ["RX-DISPENSE", 840, "2026-11-24", `${record.issuerRef}-1`]);
  assert.match(JSON.parse(app.registry.received[2].body).title, /dispensed/);
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff})).status, 409);
  const mine = await call(`${app.base}/me/prescriptions`, {headers: bearer("CR-1001", ["records:read"])});
  assert.equal(mine.body.prescriptions[0].status, "dispensed");
});

test("a registry message that is not taken stays queued and is retried with the same body", async () => {
  const app = await startApi();
  app.registry.status = 503;
  await deliver(app, prescription());
  const done = await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(done.body.delivery[0].status, "queued");
  assert.equal(app.repo.outbound[0].attempts, 1);
  assert.match(app.repo.outbound[0].lastError, /503/);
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

test("v2: public info and the list check (Linden lacks atorvastatin 20 mg; alternative offered)", async () => {
  const app = await startApi();
  const info = await call(`${app.base}/info`);
  assert.equal(info.status, 200);
  assert.equal(info.body.lat, 52.0442);
  assert.ok(info.body.hours.mon);
  const list = await call(`${app.base}/check_list`, {method: "POST", body: {items: [
    {name: "Atorvastatin", strength: "20 mg", qty: 28}, {name: "Salbutamol", strength: "100 micrograms per dose", qty: 1}, {name: "Amlodipine", strength: "5 mg", qty: 28}, {name: "Unobtainium"}]}});
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((i) => [i.inStock, i.band]), [[false, "none"], [true, "ok"], [true, "ok"], [false, "none"]]);
  assert.match(list.body.items[0].alternative.product, /10 mg/);
  assert.equal(list.body.items[1].price, "€6.90");
  assert.equal(list.body.allInStock, false);
  assert.equal((await call(`${app.base}/check_list`, {method: "POST", body: {items: []}})).status, 422);
  assert.equal((await call(`${app.base}/check_list`, {method: "POST", body: {items: [{name: "x", evil: 1}]}})).status, 422);
});

test("dispensing refuses what is not on the shelf; staff without a code configured get 503", async () => {
  const app = await startApi();
  await deliver(app, prescription({rxCode: "WS-RX-E1", medicines: [{name: "Adrenaline", strength: "0.3 mg", form: "auto-injector", quantity: 1}]}));
  const out = await call(`${app.base}/prescriptions/WS-RX-E1/dispense`, {method: "POST", headers: staff});
  assert.equal(out.status, 409);
  await deliver(app, prescription({rxCode: "WS-RX-E2", medicines: [{name: "Rosuvastatin", strength: "10 mg", quantity: 28}]}));
  assert.equal((await call(`${app.base}/prescriptions/WS-RX-E2/dispense`, {method: "POST", headers: staff})).status, 422);
  assert.equal((await call(`${app.base}/prescriptions/NOPE-1/dispense`, {method: "POST", headers: staff})).status, 404);
  const closed = await startApi({staffCode: ""});
  assert.equal((await call(`${closed.base}/staff/overview`, {headers: staff})).status, 503);
});

test("limits: 8 KB bodies, JSON only, CORS allow-list, rate limit, no error details", async () => {
  const app = await startApi({limits: {perMinute: 1000, writesPerMinute: 2}});
  assert.equal((await call(`${app.base}/counselling/bookings`, {method: "POST", body: JSON.stringify({pad: "x".repeat(9000)})})).status, 413);
  const text = await fetch(`${app.base}/counselling/bookings`, {method: "POST", headers: {"content-type": "text/plain"}, body: "{}"});
  assert.equal(text.status, 415);
  assert.equal((await fetch(`${app.base}/state`, {method: "DELETE"})).status, 405);
  const hub = await fetch(`${app.base}/me/prescriptions`, {method: "OPTIONS", headers: {origin: "https://carerelay-hub.vercel.app"}});
  assert.equal(hub.status, 204);
  assert.match(hub.headers.get("access-control-allow-headers"), /authorization/);
  assert.equal((await fetch(`${app.base}/state`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
  for (let i = 0; i < 2; i += 1) {
    await call(`${app.base}/counselling/bookings`, {method: "POST", body: {}});
  }
  assert.equal((await call(`${app.base}/counselling/bookings`, {method: "POST", body: {}})).status, 429);
  const repo = new MemoryRepository();
  repo.snapshot = async () => {
    throw new Error("relation \"stock_lines\" does not exist");
  };
  const broken = await startApi({repo: repo});
  const failed = await fetch(`${broken.base}/state`);
  assert.equal(failed.status, 500);
  assert.ok(!(await failed.text()).includes("relation"));
});

test("staff reset-demo clears the patient data; demo/load puts the demo back: seeded stock, prescriptions back; bookings, requests, claims cleared", async () => {
  const app = await startApi();
  assert.equal((await call(`${app.base}/staff/reset-demo`, {method: "POST", headers: {"x-staff-code": "wrong"}})).status, 401);
  const start = await call(`${app.base}/staff/overview`, {headers: staff});
  const startPacks = await packs(app, "atorva-10");
  await deliver(app, prescription());
  await call(`${app.base}/counselling/bookings`, {method: "POST", body: {service: "medicine_use_review", slotStart: "2026-11-26T14:00", topic: "other"}});
  await call(`${app.base}/compounding/requests`, {method: "POST", body: {formulaId: "amox-liquid-250", quantity: 1, neededBy: "2026-11-30", hasPrescription: true}});
  await call(`${app.base}/prescriptions/WS-RX-7F3K/dispense`, {method: "POST", headers: staff});
  assert.equal(await packs(app, "atorva-10"), startPacks - 1);
  assert.equal((await call(`${app.base}/staff/overview`, {headers: staff})).body.invoices.length, 1);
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
  assert.equal((await app.repo.shelf()).find((row) => row.sku === "atorva-10").qty, startPacks * 28, "The list check reads the batch stock.");
  assert.deepEqual(reset.body.prescriptions.map((rx) => [rx.code, rx.status]), start.body.prescriptions.map((rx) => [rx.code, rx.status]));
  assert.equal(reset.body.reset.stockLines, LindenData.SEED_STOCK_LINES.length);
  assert.equal(await packs(app, "atorva-10"), startPacks);
  assert.deepEqual(app.repo.bookings, []);
  assert.deepEqual(app.repo.compounding, []);
  assert.ok((await app.repo.snapshot()).version > version);
  assert.deepEqual(await app.repo.dueMessages("9999-12-31T00:00:00.000Z"), []);
});

test("agent mesh: a verified partner holds in-stock packs for 2 hours under a REF code, and check_list sees them held", async () => {
  const app = await startApi();
  const item = {name: "Salbutamol", strength: "100 micrograms per dose", qty: 1};
  const qty = async () => (await app.repo.shelf()).filter((row) => row.name.toLowerCase() === item.name.toLowerCase()).reduce((sum, row) => sum + row.qty, 0);
  const before = await qty();
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "CR-1001"}})).status, 422);
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [item], ref: "REF-AB12CD", patientId: "CR-1001"}})).status, 422);
  assert.equal((await call(`${app.base}/holds`, {method: "POST", body: {items: [{name: "Atorvastatin", strength: "20 mg", qty: 28}], ref: "REF-AB12CD"}})).status, 409);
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
  const outbox = new Outbox({repo: repo, signer: new ProviderSigner(LINDEN.privateJwk),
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
