// Checks LiveCircleStore: the server when it answers, the demo fallback when it does not.
// Run: node --test "sites/donors/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { CircleBoard } from "../js/circle-board.js";
import { DemoCircleStore, LiveCircleStore } from "../js/circle-store.js";

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, options) => {
    calls.push({url: url, method: options.method, headers: options.headers, body: options.body ? JSON.parse(options.body) : undefined});
    const answer = await handler(url, options);
    return new Response(answer.text ?? JSON.stringify(answer.json), {status: answer.status, headers: {"content-type": answer.type ?? "application/json"}});
  };
  fn.calls = calls;
  return fn;
}

const BOARD = CircleBoard.empty();
BOARD.byGroup["AB-"] = 5;
BOARD.total = 5;

test("reads, sign-ups and answers go to the server when it answers", async () => {
  const fetchFn = fakeFetch((url, options) => {
    if (url === "/donors/api/state") {
      return {status: 200, json: {ok: true, today: "2026-11-24", board: BOARD, openCalls: [], volunteersRegistered: 41}};
    }
    if (url === "/donors/api/volunteers") {
      return {status: 201, json: {ok: true, volunteerId: "DC-ABC", manageCode: "MC-AAAA-BBBB"}};
    }
    if (url === "/donors/api/invitations/INV-AAAAAAAA/respond") {
      return {status: 409, json: {ok: false, reason: "You already answered this invitation."}};
    }
    if (url === "/donors/api/staff/requests") {
      return {status: 403, json: {ok: false, reason: "That staff code is not right."}};
    }
    return {status: 404, json: {ok: false, reason: "Not found."}};
  });
  const store = new LiveCircleStore("/donors/api/", new DemoCircleStore(), fetchFn);
  assert.equal((await store.state()).board.byGroup["AB-"], 5);
  assert.equal(store.mode, "live");
  assert.equal(store.notice, "");
  assert.equal((await store.signUp({bloodGroup: "AB-"})).volunteerId, "DC-ABC");
  assert.equal((await store.respond("INV-AAAAAAAA", "X", true)).ok, false);
  assert.equal((await store.staffRequests("bad")).reason, "That staff code is not right.");
  assert.equal(fetchFn.calls.at(-1).headers["x-staff-code"], "bad");
});

test("when the server cannot be reached, reads fall back to labelled demo data and private calls refuse", async () => {
  const fetchFn = fakeFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  const store = new LiveCircleStore("/donors/api", new DemoCircleStore(), fetchFn);
  const state = await store.state();
  assert.equal(store.mode, "demo");
  assert.equal(state.board.byGroup["AB-"], 2);
  assert.equal(store.notice, LiveCircleStore.DEMO_NOTICE);
  assert.ok((await store.sessions()).length > 0);
  assert.equal((await store.signUp({})).ok, false);
  assert.equal(fetchFn.calls.length, 1, "Demo mode makes no further calls.");
});

test("a sign-up that gets no answer from a live server throws: it may have happened", async () => {
  let up = true;
  const fetchFn = fakeFetch((url) => {
    if (up) {
      up = false;
      return {status: 200, json: {ok: true, today: "2026-11-24", board: BOARD, openCalls: []}};
    }
    return {status: 502, text: "Bad gateway", type: "text/html"};
  });
  const store = new LiveCircleStore("/donors/api", new DemoCircleStore(), fetchFn);
  await store.state();
  await assert.rejects(store.signUp({}), /without JSON/);
});
