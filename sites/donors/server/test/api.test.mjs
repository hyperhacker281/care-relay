// API tests on the in-memory repository, with throwaway keys and a stand-in registry.
// Run: cd sites/donors/server && npm test
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import http from "node:http";
import test from "node:test";
import { CircleApi } from "../src/app.js";
import { Jws, ProviderSigner, SenderVerifier } from "../src/jws.js";
import { MemoryRepository } from "../src/memory-repository.js";

const NOW = Date.parse("2026-11-24T10:00:00Z");
const STAFF = "alderbrook-staff-demo";

/** A provider key pair with its registry record. */
function provider(key, type, status = "verified") {
  const {privateKey, publicKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  const kid = `provider-${key}-2026-11`;
  return {
    privateKey: privateKey,
    record: {key: key, name: `${key} demo`, type: type, status: status, publicJwk: {...publicKey.export({format: "jwk"}), kid: kid}},
    kid: kid,
  };
}

/** Sign text as a compact JWS (embedded payload). */
function jws(who, text) {
  const input = `${Jws.b64(JSON.stringify({alg: "ES256", kid: who.kid}))}.${Jws.b64(text)}`;
  return `${input}.${sign("sha256", Buffer.from(input), {key: who.privateKey, dsaEncoding: "ieee-p1363"}).toString("base64url")}`;
}

const hospital = provider("hospital", "hospital");
const clinic = provider("clinic", "clinic");
const suspended = provider("suspended-hosp", "hospital", "suspended");
const impostor = provider("hospital", "hospital");
const donorsKey = generateKeyPairSync("ec", {namedCurve: "P-256"});

/** Start an API on a random port. */
async function start(options = {}) {
  let clock = NOW;
  let rolls = 0;
  const api = new CircleApi({
    repo: new MemoryRepository("2026-11-24"),
    verifier: new SenderVerifier({providers: async () => [hospital.record, clinic.record, suspended.record], now: () => clock}),
    signer: new ProviderSigner({...donorsKey.privateKey.export({format: "jwk"}), kid: "provider-donors-2026-11"}),
    staffCode: STAFF,
    log: () => undefined,
    now: () => clock,
    // Deterministic dice: codes cycle through letters, replies alternate yes, yes, no.
    random: (n) => (rolls++) % n,
    limits: {writesPerMinute: 100},
    ...options,
  });
  const server = http.createServer(api.handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/donors/api`;
  return {
    base: base,
    close: () => new Promise((resolve) => server.close(resolve)),
    tick: (ms) => { clock += ms; },
    now: () => clock,
  };
}

/** Call the API. */
async function call(ctx, method, path, body, headers = {}) {
  const text = body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body));
  const response = await fetch(`${ctx.base}/${path}`, {
    method: method,
    headers: {...(text === undefined ? {} : {"content-type": "application/json"}), ...headers},
    body: text,
  });
  return {status: response.status, body: await response.json(), headers: response.headers};
}

/** The hospital's message, as sites/hospital sends it. */
function bloodRequest(ref, overrides = {}) {
  return JSON.stringify({
    type: "carerelay.blood-request", requestRef: ref, provider: "hospital", providerName: "Alderbrook General Hospital",
    bloodGroup: "AB-", component: "red_cells", units: 2, urgency: "urgent", area: "Alderbrook",
    neededBy: "2026-11-25T10:00:00.000Z", sentAt: "2026-11-24T10:00:00.000Z", ...overrides,
  });
}

/** Send a signed request to the inbox. */
function sendInbox(ctx, text, who = hospital, key = "hospital") {
  return call(ctx, "POST", "requests/inbox", text, {"x-carerelay-provider": key, "x-carerelay-signature": jws(who, text)});
}

/** Read a request's status as a signed GET. */
function readStatus(ctx, ref, who = hospital, key = "hospital", claims = {}) {
  const path = `/donors/api/requests/${ref}/status`;
  const payload = JSON.stringify({method: "GET", path: path, iat: Math.floor(ctx.now() / 1000), ...claims});
  return call(ctx, "GET", `requests/${ref}/status`, undefined, {"x-carerelay-provider": key, "x-carerelay-signature": jws(who, payload)});
}

test("health, state and sessions are public and hold counts only", async () => {
  const ctx = await start();
  try {
    assert.deepEqual((await call(ctx, "GET", "health")).body, {ok: true, service: "alderbrook-donor-circle-api"});
    const state = await call(ctx, "GET", "state");
    assert.equal(state.status, 200);
    assert.equal(state.body.board.byGroup["AB-"], 2);
    assert.equal(state.body.board.byGroup["O-"], 3);
    assert.equal(state.body.board.total, 24);
    assert.equal(state.body.volunteersRegistered, 40);
    const text = JSON.stringify(state.body);
    assert.ok(!/DC-|example\.org|\+99/.test(text), "The public state names a volunteer or a contact.");
    const sessions = await call(ctx, "GET", "sessions");
    assert.ok(sessions.body.sessions.length >= 8);
    assert.equal(sessions.body.sessions[0].date, "2026-11-24");
    assert.equal(sessions.body.sessions[0].day, "Tue, Nov 24, 2026");
    assert.equal(sessions.body.sessions[0].slotsLeft, 24);
  } finally {
    await ctx.close();
  }
});

test("sign-up returns a code and manage code once, refuses bad input, and counts on the board", async () => {
  const ctx = await start();
  try {
    const good = {bloodGroup: "AB-", area: "riverside", birthYear: 1990, lastDonationDate: "", availability: ["weekends"], contactMethod: "email", contact: " me@example.net ", consent: true};
    for (const [field, value] of [["birthYear", 2010], ["birthYear", 1950], ["contact", "not-an-email"], ["consent", false], ["availability", []], ["area", "mars"], ["lastDonationDate", "2026-12-01"]]) {
      const refused = await call(ctx, "POST", "volunteers", {...good, [field]: value});
      assert.equal(refused.status, 422, `${field}=${value}`);
      assert.equal(refused.body.field, field);
    }
    assert.equal((await call(ctx, "POST", "volunteers", {...good, extra: 1})).status, 422);
    const joined = await call(ctx, "POST", "volunteers", good);
    assert.equal(joined.status, 201);
    assert.match(joined.body.volunteerId, /^DC-[A-Z0-9]{3}$/);
    assert.match(joined.body.manageCode, /^MC-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(joined.body.eligibleNow, true);
    assert.ok(!JSON.stringify(joined.body).includes("example.net"));
    assert.equal((await call(ctx, "GET", "state")).body.board.byGroup["AB-"], 3);
    const mine = await call(ctx, "POST", "volunteers/invitations", {volunteerId: joined.body.volunteerId, manageCode: joined.body.manageCode});
    assert.equal(mine.status, 200);
    assert.deepEqual(mine.body.invitations, []);
    assert.equal((await call(ctx, "POST", "volunteers/invitations", {volunteerId: joined.body.volunteerId, manageCode: "MC-AAAA-AAAA"})).status, 401);
  } finally {
    await ctx.close();
  }
});

test("the inbox takes the hospital's signed request, invites eligible donors, and is idempotent", async () => {
  const ctx = await start();
  try {
    const text = bloodRequest("AGH-BR-K2Q7A");
    const created = await sendInbox(ctx, text);
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.invited, 2, "Only the 2 eligible AB- volunteers are invited.");
    assert.equal((await sendInbox(ctx, text)).status, 200);
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-K2Q7A", {units: 3}))).status, 409);
    // With O- accepted too, the 3 eligible O- donors join.
    const wider = await sendInbox(ctx, bloodRequest("AGH-BR-W9", {alsoAccept: ["O-"]}));
    assert.equal(wider.body.invited, 5);
    const state = await call(ctx, "GET", "state");
    assert.equal(state.body.openCalls.length, 2);
    assert.ok(!JSON.stringify(state.body).includes("AGH-"), "Public state shows a request reference.");
  } finally {
    await ctx.close();
  }
});

test("the inbox refuses unsigned, forged, unverified, wrong-type and malformed messages", async () => {
  const ctx = await start();
  try {
    const text = bloodRequest("AGH-BR-X1");
    assert.equal((await call(ctx, "POST", "requests/inbox", text)).status, 401);
    assert.equal((await sendInbox(ctx, text, impostor)).status, 401, "A key the registry does not hold.");
    assert.equal((await call(ctx, "POST", "requests/inbox", text, {"x-carerelay-provider": "hospital", "x-carerelay-signature": jws(hospital, `${text} `)})).status, 401, "Signature over another body.");
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-X2", {provider: "clinic"}), clinic, "clinic")).status, 201, "A clinic may ask too.");
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-X3", {provider: "suspended-hosp"}), suspended, "suspended-hosp")).status, 401);
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-X4", {provider: "clinic"}))).status, 422);
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-X5", {bloodGroup: "Z+"}))).status, 422);
    assert.equal((await sendInbox(ctx, bloodRequest("AGH-BR-X6", {patientName: "Alex"}))).status, 422);
    // A detached JWS is accepted too.
    const detached = jws(hospital, text).split(".");
    const answer = await call(ctx, "POST", "requests/inbox", text, {"x-carerelay-provider": "hospital", "x-carerelay-signature": `${detached[0]}..${detached[2]}`});
    assert.equal(answer.status, 201);
  } finally {
    await ctx.close();
  }
});

test("a volunteer answers; only the requesting hospital gets accepted contacts, by a signed status read", async () => {
  const ctx = await start();
  try {
    await sendInbox(ctx, bloodRequest("AGH-BR-S1"));
    // DC-7XA's demo manage code.
    const mine = await call(ctx, "POST", "volunteers/invitations", {volunteerId: "dc-7xa", manageCode: "demo-7xa"});
    assert.equal(mine.status, 200);
    assert.equal(mine.body.invitations.length, 1);
    const invitation = mine.body.invitations[0];
    assert.equal(invitation.status, "invited");
    assert.equal(invitation.requester, "Alderbrook General Hospital");
    let status = await readStatus(ctx, "AGH-BR-S1");
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.deepEqual(status.body.released, []);
    assert.equal(status.body.counts.pending, 2);
    assert.equal((await call(ctx, "POST", `invitations/${invitation.id}/respond`, {manageCode: "DEMO-Q5D", accept: true})).status, 404, "Another volunteer's code.");
    const yes = await call(ctx, "POST", `invitations/${invitation.id}/respond`, {manageCode: "DEMO-7XA", accept: true});
    assert.equal(yes.status, 200);
    assert.equal(yes.body.invitation.status, "accepted");
    assert.equal((await call(ctx, "POST", `invitations/${invitation.id}/respond`, {manageCode: "DEMO-7XA", accept: false})).status, 409);
    status = await readStatus(ctx, "AGH-BR-S1");
    assert.equal(status.body.counts.accepted, 1);
    assert.equal(status.body.released.length, 1);
    assert.equal(status.body.released[0].volunteerId, "DC-7XA");
    assert.match(status.body.released[0].contact, /^\+99 555/);
    // The answer is signed by the circle.
    const parsed = Jws.parse(status.headers.get("x-carerelay-signature"));
    assert.ok(Jws.verifyWith(parsed, donorsKey.publicKey.export({format: "jwk"})));
    // Refusals: another provider, an old or replayed-elsewhere signature, no signature.
    const otherHospital = provider("hospital-b", "hospital");
    assert.equal((await readStatus(ctx, "AGH-BR-S1", clinic, "clinic")).status, 404, "Only the provider that asked reads the status.");
    assert.equal((await readStatus(ctx, "AGH-BR-S1", hospital, "hospital", {iat: Math.floor(NOW / 1000) - 3600})).status, 401);
    assert.equal((await readStatus(ctx, "AGH-BR-S1", hospital, "hospital", {path: "/donors/api/requests/OTHER/status"})).status, 401);
    assert.equal((await call(ctx, "GET", "requests/AGH-BR-S1/status")).status, 401);
    assert.equal((await readStatus(ctx, "AGH-BR-S1", otherHospital, "hospital-b")).status, 401);
    // The staff view shows who got the contact, by code only.
    const staff = await call(ctx, "GET", "staff/requests", undefined, {"x-staff-code": STAFF});
    assert.equal(staff.body.requests[0].replies.find((reply) => reply.volunteerId === "DC-7XA").releasedTo, "hospital");
    assert.ok(!/\+99|example\.org/.test(JSON.stringify(staff.body)));
  } finally {
    await ctx.close();
  }
});

test("staff endpoints need the staff code; simulate-replies answers the pending invitations", async () => {
  const ctx = await start();
  try {
    await sendInbox(ctx, bloodRequest("AGH-BR-D1", {bloodGroup: "O+", units: 2}));
    assert.equal((await call(ctx, "GET", "staff/requests")).status, 403);
    assert.equal((await call(ctx, "POST", "requests/AGH-BR-D1/simulate-replies", {}, {"x-staff-code": "nope"})).status, 403);
    const simulated = await call(ctx, "POST", "requests/AGH-BR-D1/simulate-replies", {}, {"x-staff-code": STAFF});
    assert.equal(simulated.status, 200);
    assert.equal(simulated.body.accepted + simulated.body.declined, 6);
    const staff = await call(ctx, "GET", "staff/requests", undefined, {"x-staff-code": STAFF});
    assert.equal(staff.body.requests[0].counts.pending, 0);
    assert.equal((await call(ctx, "POST", "requests/NOPE-1/simulate-replies", {}, {"x-staff-code": STAFF})).status, 404);
    // Once needed-by passes, the call closes for volunteers.
    await sendInbox(ctx, bloodRequest("AGH-BR-D2", {bloodGroup: "B-"}));
    ctx.tick(3 * 24 * 3600 * 1000);
    const mine = await call(ctx, "POST", "volunteers/invitations", {volunteerId: "DC-T5J", manageCode: "DEMO-T5J"});
    assert.equal(mine.body.invitations[0].status, "expired");
    assert.equal((await call(ctx, "POST", `invitations/${mine.body.invitations[0].id}/respond`, {manageCode: "DEMO-T5J", accept: true})).status, 409);
  } finally {
    await ctx.close();
  }
});

test("staff reset-demo needs the code and re-seeds volunteers, sessions, requests and invitations", async () => {
  const ctx = await start();
  try {
    const before = await call(ctx, "GET", "state");
    const joined = await call(ctx, "POST", "volunteers", {bloodGroup: "O-", area: "riverside", birthYear: 1990, lastDonationDate: "", availability: ["weekends"], contactMethod: "email", contact: "new@example.net", consent: true});
    assert.equal(joined.status, 201);
    await sendInbox(ctx, bloodRequest("AGH-BR-R1", {bloodGroup: "O+", units: 2}));
    await call(ctx, "POST", "requests/AGH-BR-R1/simulate-replies", {}, {"x-staff-code": STAFF});
    assert.equal((await call(ctx, "POST", "staff/reset-demo", {})).status, 403);
    assert.equal((await call(ctx, "POST", "staff/reset-demo", {}, {"x-staff-code": "nope"})).status, 403);
    const reset = await call(ctx, "POST", "staff/reset-demo", {}, {"x-staff-code": STAFF});
    assert.equal(reset.status, 200);
    assert.equal(reset.body.ok, true);
    assert.equal(reset.body.volunteers, before.body.volunteersRegistered);
    assert.ok(reset.body.sessions > 0);
    const after = await call(ctx, "GET", "state");
    assert.equal(after.body.volunteersRegistered, before.body.volunteersRegistered);
    assert.deepEqual(after.body.board, before.body.board);
    assert.deepEqual(after.body.openCalls, []);
    const staff = await call(ctx, "GET", "staff/requests", undefined, {"x-staff-code": STAFF});
    assert.deepEqual(staff.body.requests, []);
    const mine = await call(ctx, "POST", "volunteers/invitations", {volunteerId: joined.body.volunteerId, manageCode: joined.body.manageCode});
    assert.notEqual(mine.status, 200);
    assert.ok((await call(ctx, "GET", "sessions")).body.sessions.length > 0);
  } finally {
    await ctx.close();
  }
});

test("without STAFF_CODE the staff view is off; limits, CORS and errors", async () => {
  const ctx = await start({staffCode: "", limits: {writesPerMinute: 2}});
  try {
    assert.equal((await call(ctx, "GET", "staff/requests", undefined, {"x-staff-code": ""})).status, 503);
    assert.equal((await call(ctx, "POST", "volunteers", "{bad")).status, 400);
    assert.equal((await call(ctx, "POST", "volunteers", JSON.stringify({contact: "x".repeat(9000)}))).status, 413);
    assert.equal((await call(ctx, "POST", "volunteers", {})).status, 429, "Third write in a minute.");
    const allowed = await fetch(`${ctx.base}/state`, {headers: {origin: "https://carerelay-hub.vercel.app"}});
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
    const other = await fetch(`${ctx.base}/state`, {headers: {origin: "https://evil.example"}});
    assert.equal(other.headers.get("access-control-allow-origin"), null);
    assert.equal((await fetch(`${ctx.base}/state`, {method: "OPTIONS", headers: {origin: "https://evil.example"}})).status, 403);
    assert.equal((await call(ctx, "GET", "nope")).status, 404);
    assert.equal((await call(ctx, "POST", "state", {})).status, 405);
  } finally {
    await ctx.close();
  }
});

test("agent mesh: a verified partner's request through the bridge creates the same request as the signed inbox, REF code only", async () => {
  const ctx = await start();
  try {
    const good = {from: "clinic", group: "AB-", units: 2, area: "Alderbrook", neededBy: "2026-11-25T10:00:00.000Z", urgency: "urgent", ref: "REF-AB12CD"};
    assert.equal((await call(ctx, "POST", "mesh/requests", {...good, ref: "CR-1001"})).status, 422);
    assert.equal((await call(ctx, "POST", "mesh/requests", {...good, from: "bloodbank"})).status, 422);
    assert.equal((await call(ctx, "POST", "mesh/requests", {...good, patientId: "CR-1001"})).status, 422);
    const posted = await call(ctx, "POST", "mesh/requests", good);
    assert.equal(posted.status, 201);
    assert.equal(posted.body.requestRef, "REF-AB12CD");
    const signed = await sendInbox(ctx, bloodRequest("AGH-0001"));
    assert.equal(posted.body.invited, signed.body.invited);
    assert.equal((await call(ctx, "POST", "mesh/requests", {...good, units: 3})).status, 409);
    assert.equal((await readStatus(ctx, "REF-AB12CD", clinic, "clinic")).status, 200);
  } finally {
    await ctx.close();
  }
});

test("demo/load and demo/clear are public: the seed volunteers and sessions, no requests; the hub may call them; rate limited", async () => {
  const ctx = await start();
  try {
    const loaded = await call(ctx, "POST", "demo/load", {}, {origin: "https://carerelay-hub.vercel.app"});
    assert.equal(loaded.status, 200);
    assert.equal(loaded.headers.get("access-control-allow-origin"), "https://carerelay-hub.vercel.app");
    assert.ok(loaded.body.counts.volunteers > 0);
    assert.equal((await call(ctx, "POST", "demo/clear", "{")).status, 400);
    assert.equal((await call(ctx, "POST", "demo/clear", {})).status, 200);
    assert.equal((await call(ctx, "GET", "staff/requests", undefined, {"x-staff-code": STAFF})).body.requests.length, 0);
    await call(ctx, "POST", "demo/clear", {});
    await call(ctx, "POST", "demo/clear", {});
    assert.equal((await call(ctx, "POST", "demo/clear", {})).status, 429);
  } finally {
    await ctx.close();
  }
});
