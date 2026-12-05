// Checks the blood centre's API on the in-memory repository, without Postgres.
// Run from sites/bloodbank/server: npm test
import assert from "node:assert/strict";
import http from "node:http";
import test, { after } from "node:test";
import { CentreApi } from "../src/app.js";
import { MemoryRepository } from "../src/memory-repository.js";

const ORIGIN = "https://bloodbank.care.example.invalid";

// Every API a test starts, so a failed test cannot leave one running.
const running = [];
after(() => Promise.all(running.map((app) => app.close())));

/**
 * Start an API on a free port.
 *
 * :param options: Extra CentreApi options, such as limits or a repo.
 * :return: A promise of {base, api, repo, logs, close}.
 */
async function startApi(options = {}) {
  const repo = options.repo ?? new MemoryRepository();
  const logs = [];
  const api = new CentreApi({repo: repo, log: (entry) => logs.push(entry), ...options});
  const server = http.createServer(api.handle);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/bloodbank/api`;
  const close = () => new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(resolve);
    // fetch keeps connections open; close them so the server can stop.
    server.closeAllConnections();
  });
  const app = {base: base, api: api, repo: repo, logs: logs, close: close};
  running.push(app);
  return app;
}

/**
 * POST JSON.
 *
 * :param url: The URL.
 * :param body: The body, sent as JSON.
 * :param headers: Extra headers.
 * :return: A promise of {status, body, headers}.
 */
async function post(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {"content-type": "application/json", ...headers},
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null, headers: response.headers};
}

/** A valid reservation for the seed stock (A+ red cells: 26 in stock). */
function reservation(overrides = {}) {
  return {
    hospitalId: "alderbrook-general",
    requestReference: "AGH-2231",
    recipientGroup: "A+",
    unitGroup: "A+",
    component: "red_cells",
    units: 2,
    urgency: "urgent",
    expectedVersion: 0,
    ...overrides,
  };
}

test("health answers when the database answers, 503 when it does not", async () => {
  const ok = await startApi();
  const response = await fetch(`${ok.base}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {ok: true, service: "alderbrook-blood-centre-api"});
  await ok.close();

  const repo = new MemoryRepository();
  repo.ping = async () => {
    throw new Error("connection refused at 10.0.0.5");
  };
  const down = await startApi({repo: repo});
  const failed = await fetch(`${down.base}/health`);
  assert.equal(failed.status, 503);
  const body = await failed.json();
  assert.equal(body.ok, false);
  assert.ok(!JSON.stringify(body).includes("10.0.0.5"), "No internal detail in the answer.");
  await down.close();
});

test("state gives the raw stock, the board, the version and the facts, and no reservations", async () => {
  const app = await startApi();
  await post(`${app.base}/reservations`, reservation());
  const response = await fetch(`${app.base}/state`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const state = await response.json();
  assert.equal(state.ok, true);
  assert.equal(state.version, 1);
  assert.equal(state.stock.red_cells["A+"], 24);
  assert.equal(state.stock.platelets["O-"], 1);
  assert.equal(state.board.length, 8);
  assert.equal(state.centre.name, "Alderbrook Blood Centre");
  assert.equal(state.dataSource, "live stock from the centre's server");
  assert.ok(!JSON.stringify(state).includes("AGH-2231"), "Reservations stay private.");
  await app.close();
});

test("check answers with the site's rules and changes nothing", async () => {
  const app = await startApi();
  const answer = await post(`${app.base}/check`, {recipientGroup: "AB-", component: "red_cells", units: 3, urgency: "emergency"});
  assert.equal(answer.status, 200);
  assert.equal(answer.body.ok, true);
  assert.deepEqual(answer.body.options.map((option) => option.group), ["AB-", "A-", "B-", "O-"]);
  assert.equal(answer.body.compatibleUnitsInStock, 2 + 7 + 3 + 4);
  assert.equal(answer.body.dispatch, "Leaves by blue-light courier within 45 minutes.");
  assert.equal((await app.repo.snapshot()).version, 0);

  const refused = await post(`${app.base}/check`, {recipientGroup: "C+", component: "red_cells", units: 1, urgency: "urgent"});
  assert.equal(refused.status, 422);
  assert.equal(refused.body.field, "recipientGroup");
  const tooMany = await post(`${app.base}/check`, {recipientGroup: "O+", component: "red_cells", units: 11, urgency: "urgent"});
  assert.equal(tooMany.status, 422);
  assert.equal(tooMany.body.field, "units");
  await app.close();
});

test("requests with unknown, missing or mistyped fields are refused before the rules", async () => {
  const app = await startApi();
  const cases = [
    [{recipientGroup: "O+", component: "red_cells", units: 1, urgency: "urgent", patientName: "Jo Bloggs"}, "patientName"],
    [{recipientGroup: "O+", component: "red_cells", urgency: "urgent"}, "units"],
    [{recipientGroup: "O+", component: "red_cells", units: "2", urgency: "urgent"}, "units"],
    [{recipientGroup: "O+", component: "red_cells", units: 1.5, urgency: "urgent"}, "units"],
    [{recipientGroup: "O+".repeat(40), component: "red_cells", units: 1, urgency: "urgent"}, "recipientGroup"],
  ];
  for (const [body, field] of cases) {
    const answer = await post(`${app.base}/check`, body);
    assert.equal(answer.status, 400, JSON.stringify(body));
    assert.equal(answer.body.field, field);
  }
  assert.equal((await post(`${app.base}/check`, [1, 2])).status, 400);
  assert.equal((await post(`${app.base}/check`, "{not json")).status, 400);
  await app.close();
});

test("a reservation takes the units, bumps the version and returns a code", async () => {
  const app = await startApi();
  const answer = await post(`${app.base}/reservations`, reservation({requestReference: "  AGH-2231  ", units: 3}));
  assert.equal(answer.status, 201);
  assert.equal(answer.body.ok, true);
  assert.match(answer.body.code, /^ABC-[A-Z2-9]{4}$/);
  assert.equal(answer.body.version, 1);
  assert.equal(answer.body.requestReference, "AGH-2231");
  assert.equal(answer.body.hospital, "Alderbrook General Hospital");
  const snapshot = await app.repo.snapshot();
  assert.equal(snapshot.stock.red_cells["A+"], 23);
  assert.equal(snapshot.version, 1);
  assert.equal(app.repo.reservations.length, 1);
  assert.equal(app.repo.reservations[0].requestReference, "AGH-2231");
  await app.close();
});

test("each rule refuses a reservation and changes nothing", async () => {
  const app = await startApi();
  const cases = [
    [{hospitalId: "somewhere-else"}, 422, "hospitalId"],
    [{requestReference: "Jane Smith"}, 422, "requestReference"],
    [{requestReference: "ABCD"}, 422, "requestReference"],
    [{unitGroup: "B+"}, 422, "unitGroup"],
    [{recipientGroup: "AB-", unitGroup: "AB-", units: 3}, 409, "units"],
    [{units: 11}, 422, "units"],
    [{expectedVersion: 5}, 409, "expectedVersion"],
    [{urgency: "whenever"}, 422, "urgency"],
  ];
  for (const [overrides, status, field] of cases) {
    const answer = await post(`${app.base}/reservations`, reservation(overrides));
    assert.equal(answer.status, status, JSON.stringify(overrides));
    assert.equal(answer.body.ok, false);
    assert.equal(answer.body.field, field, JSON.stringify(overrides));
  }
  const snapshot = await app.repo.snapshot();
  assert.equal(snapshot.version, 0);
  assert.equal(app.repo.reservations.length, 0);
  await app.close();
});

test("two reservations for the last units: only one succeeds", async () => {
  const app = await startApi();
  // AB- red cells: 2 in stock. Both ask for 2 with the same version.
  const both = await Promise.all([
    post(`${app.base}/reservations`, reservation({recipientGroup: "AB-", unitGroup: "AB-", units: 2})),
    post(`${app.base}/reservations`, reservation({recipientGroup: "AB-", unitGroup: "AB-", units: 2, requestReference: "AGH-2232"})),
  ]);
  assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409]);
  assert.equal((await app.repo.snapshot()).stock.red_cells["AB-"], 0);
  await app.close();
});

test("bodies over 8 KB, other content types and wrong methods are refused", async () => {
  const app = await startApi();
  const big = await post(`${app.base}/check`, JSON.stringify({pad: "x".repeat(9000)}));
  assert.equal(big.status, 413);
  const text = await fetch(`${app.base}/check`, {method: "POST", headers: {"content-type": "text/plain"}, body: "{}"});
  assert.equal(text.status, 415);
  const wrong = await fetch(`${app.base}/state`, {method: "DELETE"});
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET");
  const missing = await fetch(`${app.base}/reservations/ABC-1234`);
  assert.equal(missing.status, 404);
  const outside = await fetch(app.base.replace("/bloodbank/api", "/pharmacy/api/state"));
  assert.equal(outside.status, 404);
  await app.close();
});

test("CORS: only the site's own origin gets the header and a preflight", async () => {
  const app = await startApi();
  const own = await fetch(`${app.base}/state`, {headers: {origin: ORIGIN}});
  assert.equal(own.headers.get("access-control-allow-origin"), ORIGIN);
  const other = await fetch(`${app.base}/state`, {headers: {origin: "https://evil.example"}});
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  const preflight = await fetch(`${app.base}/reservations`, {method: "OPTIONS", headers: {origin: ORIGIN}});
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("access-control-allow-methods"), /POST/);
  const refused = await fetch(`${app.base}/reservations`, {method: "OPTIONS", headers: {origin: "https://evil.example"}});
  assert.equal(refused.status, 403);
  await app.close();
});

test("rate limits: per client, and on reservations", async () => {
  const app = await startApi({limits: {perMinute: 5, reservationsPerMinute: 2, reservationsPerMinuteTotal: 100}});
  const visitor = {"x-forwarded-for": "203.0.113.7, 76.76.21.1"};
  for (let i = 0; i < 2; i += 1) {
    const ok = await post(`${app.base}/reservations`, reservation({expectedVersion: i, requestReference: `AGH-10${i}`}), visitor);
    assert.equal(ok.status, 201);
  }
  const limited = await post(`${app.base}/reservations`, reservation({expectedVersion: 2}), visitor);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.ok, false);
  assert.ok(Number(limited.headers.get("retry-after")) >= 1);
  // Another visitor still gets through.
  const other = await post(`${app.base}/reservations`, reservation({expectedVersion: 2}), {"x-forwarded-for": "198.51.100.9"});
  assert.equal(other.status, 201);
  for (let i = 0; i < 2; i += 1) {
    await fetch(`${app.base}/state`, {headers: visitor});
  }
  const blocked = await fetch(`${app.base}/state`, {headers: visitor});
  assert.equal(blocked.status, 429);
  await app.close();
});

test("an unexpected failure answers 500 without details, and is logged as JSON", async () => {
  const repo = new MemoryRepository();
  repo.snapshot = async () => {
    throw new Error("relation \"stock\" does not exist at /app/server/src/pg-repository.js:88");
  };
  const app = await startApi({repo: repo});
  const response = await fetch(`${app.base}/state`);
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.ok(!text.includes("relation"), "No error text in the answer.");
  assert.ok(!text.includes("pg-repository"), "No stack in the answer.");
  assert.ok(app.logs.some((entry) => entry.level === "error" && entry.error.includes("relation")));
  assert.ok(app.logs.some((entry) => entry.msg === "request" && entry.status === 500));
  await app.close();
});

test("staff reset-demo needs the code and re-seeds stock, reservations and version", async () => {
  const off = await startApi();
  assert.equal((await post(`${off.base}/staff/reset-demo`, {}, {"x-staff-code": "anything"})).status, 503);
  await off.close();
  const app = await startApi({staffCode: "staff-test-code"});
  const seeded = await app.repo.snapshot();
  assert.equal((await post(`${app.base}/reservations`, reservation({units: 3}))).status, 201);
  assert.equal((await app.repo.snapshot()).stock.red_cells["A+"], seeded.stock.red_cells["A+"] - 3);
  assert.equal((await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": "wrong"})).status, 401);
  assert.equal((await post(`${app.base}/staff/reset-demo`, {})).status, 401);
  assert.equal((await fetch(`${app.base}/staff/reset-demo`)).status, 405);
  assert.equal(app.repo.reservations.length, 1, "Refused resets change nothing.");
  const reset = await post(`${app.base}/staff/reset-demo`, {}, {"x-staff-code": "staff-test-code"});
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.body, {ok: true, reset: true, stockLines: 24, version: 0});
  assert.deepEqual(await app.repo.snapshot(), seeded);
  assert.equal(app.repo.reservations.length, 0);
  assert.ok(app.logs.some((entry) => entry.msg === "demo data reset"));
  assert.ok(!JSON.stringify(app.logs).includes("staff-test-code"), "The code is never logged.");
  // The version is 0 again, so a reservation read from the seed stock goes through.
  assert.equal((await post(`${app.base}/reservations`, reservation())).status, 201);
  await app.close();
});

test("agent mesh: the clinic is a registered site and a partner's non-personal REF code is a request reference", async () => {
  const app = await startApi();
  const answer = await post(`${app.base}/reservations`, reservation({hospitalId: "willow-street-clinic", requestReference: "REF-ABCDEF", units: 1}));
  assert.equal(answer.status, 201);
  assert.equal(answer.body.hospital, "Willow Street Family Clinic");
  assert.equal(app.repo.reservations.at(-1).requestReference, "REF-ABCDEF");
  assert.equal((await post(`${app.base}/reservations`, reservation({requestReference: "REF-abc"}))).status, 422);
  await app.close();
});

test("demo/load and demo/clear are public: seed stock back, no reservations; the hub may call them; rate limited", async () => {
  const app = await startApi();
  const reserved = await post(`${app.base}/reservations`, {hospital: "hospital", component: "red_cells", bloodGroup: "O+", units: 1, urgency: "routine"});
  const loaded = await post(`${app.base}/demo/load`, {}, {origin: "https://hub.care.example.invalid"});
  assert.equal(loaded.status, 200, JSON.stringify(reserved.body));
  assert.equal(loaded.headers.get("access-control-allow-origin"), "https://hub.care.example.invalid");
  assert.equal((await app.repo.snapshot()).version, 0);
  assert.equal(app.repo.reservations.length, 0);
  const cleared = await post(`${app.base}/demo/clear`, {});
  assert.equal(cleared.status, 200);
  const other = await post(`${app.base}/check`, {component: "red_cells", bloodGroup: "O+", units: 1}, {origin: "https://hub.care.example.invalid"});
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  for (let i = 0; i < 3; i += 1) {
    await post(`${app.base}/demo/clear`, {});
  }
  assert.equal((await post(`${app.base}/demo/clear`, {})).status, 429);
});
