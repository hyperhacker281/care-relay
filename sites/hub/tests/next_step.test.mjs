// Checks Home's next-step choice, the Ask tab's suggested questions and the visit progress line.
// All pure functions: no page, no network. Run: node --test "sites/hub/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { NextStep } from "../js/next-step.js";
import { Visits } from "../js/visits.js";

const CARE = {
  clinic: {prescriptions: []},
  pharmacies: [],
  lab: {orders: []},
};
const GRANT = {status: "pending", code: "GR-1", granteeName: "Willow Street Family Clinic", purpose: "Medicine review"};
const READY = {id: "V1", status: "ready", title: "GP visit", date: "2026-12-01", readyItemIds: [6, 7]};
const DRAFT = {id: 9, status: "draft", description: "HbA1c", providerName: "Clearpath Diagnostics", amount: "€22.00"};
const RX = {code: "WS-RX-1", medicines: "Atorvastatin 20 mg tablets x28 (One at night.)", validUntil: "2027-02-01", status: "issued", sentTo: null};

test("nothing to do: Start something", () => {
  const next = NextStep.pick({care: CARE});
  assert.equal(next.kind, "start");
  assert.equal(next.action, null);
  assert.deepEqual(NextStep.START.map((t) => t.title), ["Find a clinic or hospital", "Book a test", "Find a medicine", "Donate blood"]);
});

test("no data at all is Start something too", () => {
  assert.equal(NextStep.pick({}).kind, "start");
});

test("a waiting share request comes before everything else", () => {
  const next = NextStep.pick({grants: [{status: "approved"}, GRANT], visits: [READY], basketItems: [DRAFT], care: {...CARE, clinic: {prescriptions: [RX]}}});
  assert.equal(next.kind, "grant");
  assert.equal(next.title, "Choose what the doctor may see");
  assert.equal(next.action.type, "sharing");
  assert.match(next.detail, /Willow Street Family Clinic/);
});

test("an approved or declined grant is not waiting", () => {
  assert.equal(NextStep.pick({grants: [{status: "approved"}, {status: "revoked"}]}).kind, "start");
});

test("a visit ready for a claim says Send to your insurer, and the patient chooses", () => {
  const next = NextStep.pick({visits: [{id: "V0", status: "upcoming", readyItemIds: []}, READY], basketItems: [DRAFT], care: CARE});
  assert.equal(next.kind, "claim");
  assert.equal(next.title, "Send to your insurer");
  assert.deepEqual([next.action.type, next.action.label, next.action.visitId], ["claim-visit", "Add to claim", "V1"]);
  assert.match(next.detail, /You choose what goes to your insurer/);
  assert.ok(!/doctor|clinic|provider/i.test(next.detail.replace("GP visit", "")), "A provider is named as sending.");
});

test("an unsent bill with no ready visit opens the claims", () => {
  const next = NextStep.pick({basketItems: [{...DRAFT, status: "sent"}, DRAFT, {...DRAFT, id: 10}], care: CARE});
  assert.equal(next.kind, "bill");
  assert.equal(next.action.type, "claims");
  assert.match(next.detail, /and 1 more/);
});

test("a prescription not sent to a pharmacy asks where to get the medicine", () => {
  const next = NextStep.pick({care: {...CARE, clinic: {prescriptions: [RX, {...RX, code: "OLD", status: "expired"}]}}});
  assert.equal(next.kind, "prescription");
  assert.deepEqual([next.action.type, next.action.rxCode], ["find-medicine", "WS-RX-1"]);
});

test("a prescription at a pharmacy can be reserved, once", () => {
  const shop = (rx) => ({...CARE, clinic: {prescriptions: [{...RX, sentTo: "Linden Pharmacy"}]}, pharmacies: [{pharmacy: "pharmacy-linden", name: "Linden Pharmacy", prescriptions: [rx]}]});
  const open = NextStep.pick({care: shop({rxCode: "WS-RX-1", medicines: "Atorvastatin x28", status: "received", collection: null})});
  assert.equal(open.kind, "pickup");
  assert.deepEqual([open.action.type, open.action.pharmacy, open.action.rxCode], ["reserve", "pharmacy-linden", "WS-RX-1"]);
  const reserved = NextStep.pick({care: shop({rxCode: "WS-RX-1", medicines: "Atorvastatin x28", status: "received", collection: {slot: "x"}})});
  assert.equal(reserved.kind, "start");
  const done = NextStep.pick({care: shop({rxCode: "WS-RX-1", medicines: "Atorvastatin x28", status: "dispensed", collection: null})});
  assert.equal(done.kind, "start");
});

test("a lab order with no booking asks the assistant for a time", () => {
  const care = {...CARE, lab: {orders: [{patient: "CR-1", bookings: [], tests: [{name: "Lipid profile", status: "ordered", fasting: true}]}]}};
  const next = NextStep.pick({care});
  assert.equal(next.kind, "test");
  assert.equal(next.action.type, "ask");
  assert.match(next.action.ask, /Lipid profile/);
  const booked = {...care, lab: {orders: [{bookings: [{id: "B"}], tests: [{name: "Lipid profile", status: "ordered"}]}]}};
  assert.equal(NextStep.pick({care: booked}).kind, "start");
});

test("only the chosen person's things count (mine filter)", () => {
  const care = {...CARE, clinic: {prescriptions: [{...RX, patient: "CR-2"}]}};
  assert.equal(NextStep.pick({care, mine: (item) => item.patient !== "CR-2"}).kind, "start");
  assert.equal(NextStep.pick({care}).kind, "prescription");
});

test("the Ask tab suggests three different questions that follow the next step", () => {
  assert.deepEqual(NextStep.chips(null), ["Book a GP visit next Friday at 10", "Where can I get my prescription?", "What is in my claim basket?"]);
  assert.deepEqual(NextStep.chips({kind: "start"}), NextStep.BASE_CHIPS);
  const claim = NextStep.chips({kind: "claim"});
  assert.equal(claim[0], "What is in my claim basket?");
  assert.equal(new Set(claim).size, 3);
  assert.equal(NextStep.chips({kind: "prescription"})[0], "Where can I get my prescription?");
  for (const kind of Object.keys(NextStep.KIND_CHIPS)) {
    const chips = NextStep.chips({kind});
    assert.equal(chips.length, 3, kind);
    assert.equal(new Set(chips).size, 3, kind);
  }
});

// ---- the visit card's progress line and its one button -------------------------------------

const step = (kind, done, extra = {}) => ({kind, label: kind, detail: done ? "done" : "open", done, ...extra});
const visit = (status, steps, extra = {}) => ({id: "V", status, completed: status === "completed", date: "2026-12-01", with: "Dr Raman", steps, ...extra});

test("the progress line reads Booked, Seen, Tests, Medicines, Bill, with the first open stage as now", () => {
  const full = visit("in_progress", [step("appointment", true), step("lab", false), step("prescription", false), step("bill", false)]);
  const line = Visits.progress(full);
  assert.deepEqual(line.map((s) => s.label), ["Booked", "Seen", "Tests", "Medicines", "Bill"]);
  assert.deepEqual(line.map((s) => s.state), ["done", "done", "now", "todo", "todo"]);
  const plain = Visits.progress(visit("upcoming", [step("appointment", false)]));
  assert.deepEqual(plain.map((s) => `${s.label}:${s.state}`), ["Booked:done", "Seen:now", "Bill:todo"]);
  const all = Visits.progress(visit("sent", [step("appointment", true), step("prescription", true), step("bill", true)]));
  assert.ok(all.every((s) => s.state === "done"));
});

test("each visit has at most one button, and Sent has none", () => {
  const ready = Visits.primary(visit("ready", [step("appointment", true), step("bill", true)]));
  assert.deepEqual([ready.action.type, ready.action.label], ["claim-visit", "Add to claim"]);
  assert.equal(Visits.primary(visit("sent", [])).action, null);
  const rx = Visits.primary(visit("in_progress", [step("appointment", true), step("prescription", false, {rxCode: "RX1", atShop: false})]));
  assert.deepEqual([rx.action.type, rx.action.rxCode], ["find-medicine", "RX1"]);
  const reserve = Visits.primary(visit("in_progress", [step("appointment", true), step("prescription", false, {rxCode: "RX1", atShop: true, shop: "pharmacy-linden", reserved: false})]));
  assert.equal(reserve.action.type, "reserve");
  const reserved = Visits.primary(visit("in_progress", [step("appointment", true), step("prescription", false, {rxCode: "RX1", atShop: true, shop: "pharmacy-linden", reserved: true})]));
  assert.equal(reserved.action, null);
  const lab = Visits.primary(visit("in_progress", [step("appointment", true), step("lab", false, {booked: false, test: "Lipid profile"})]));
  assert.equal(lab.action.type, "ask");
  const waiting = Visits.primary(visit("in_progress", [step("appointment", true), step("bill", false)]));
  assert.equal(waiting.action, null);
  assert.match(waiting.text, /claims/);
  assert.equal(Visits.primary(visit("upcoming", [step("appointment", false)])).action.type, "ask");
});

test("no visit text says a provider sends anything to the insurer", () => {
  for (const status of ["upcoming", "in_progress", "ready", "sent", "completed"]) {
    const text = JSON.stringify([Visits.primary(visit(status, [step("appointment", true)])), Visits.STATUS_LABELS[status]]);
    assert.ok(!/(clinic|doctor|provider|hospital)[^."]*(sends?|submits?)[^."]*insur/i.test(text), status);
  }
});
