// Checks the visit grouping: what hangs under an appointment, what is a direct service, and
// how a visit moves from upcoming to in progress, completed, ready to send and sent.
// Run: node --test "sites/hub/tests/*.test.mjs"
import assert from "node:assert/strict";
import test from "node:test";
import { Visits, VisitChat } from "../js/visits.js";

/** Local noon on a day, as milliseconds, so "today" is the same day in every time zone. */
const at = (iso) => new Date(`${iso}T12:00:00`).getTime();
const NOW = at("2026-12-01");

/** A care summary shaped like CareApi.getMyCare's, with the given parts. */
function care(parts = {}) {
  return {
    ok: true,
    patient: {id: "CR-1003", name: "Maria Rossi"},
    dependants: [],
    hospital: {appointments: parts.hospital || []},
    clinic: {visits: parts.visits || [], prescriptions: parts.rx || [], labOrders: parts.labOrders || []},
    pharmacies: parts.pharmacies || [{pharmacy: "pharmacy-linden", name: "Linden Pharmacy", prescriptions: []}],
    lab: {orders: parts.labs || [], reports: parts.reports || []},
    insurer: {coverage: [], claims: [], preApprovals: []},
  };
}

const VISIT = {id: "WS-V-1", patient: "CR-1003", when: "2026-11-24 09:00", doctor: "Dr Priya Raman", type: "in-person", reason: "Medicine review", status: "booked"};
const RX = {code: "WS-RX-1", patient: "CR-1003", issued: "2026-11-24", validUntil: "2027-02-24", status: "issued", sentTo: "Linden Pharmacy", medicines: "Atorvastatin 20 mg x28"};
const LAB = {code: "WS-LAB-1", patient: "CR-1003", from: "Willow Street Family Clinic", tests: [{code: "LAB-LIPID", name: "Lipid profile", status: "ordered"}],
  bookings: [{id: "CPB-1", when: "2026-11-26 08:00", where: "Clearpath Central", status: "booked"}]};
const BILL = {id: 6, patientId: "CR-1003", providerKey: "clinic", providerRef: "WS-INV-2-1", serviceCode: "GP-VISIT", description: "GP visit", amount: "€45.00", serviceDate: "2026-11-24", status: "draft"};

/** A pharmacy list where Linden has the prescription in the given state. */
const linden = (status, collection = null) => [{pharmacy: "pharmacy-linden", name: "Linden Pharmacy", prescriptions: [{rxCode: "WS-RX-1", patient: "CR-1003", status, medicines: RX.medicines, collection}]}];

test("a visit gathers its lab test, prescription and bill by patient and date window", () => {
  const result = Visits.build({
    care: care({visits: [VISIT], rx: [RX], labs: [LAB], pharmacies: linden("received")}),
    basket: {items: [BILL]},
    now: NOW,
  });
  assert.equal(result.visits.length, 1);
  assert.deepEqual(result.direct, []);
  const visit = result.visits[0];
  assert.equal(visit.id, "WS-V-1");
  assert.equal(visit.date, "2026-11-24");
  assert.equal(visit.org, "clinic");
  assert.deepEqual(visit.steps.map((s) => s.kind), ["appointment", "lab", "prescription", "bill"]);
  assert.equal(visit.status, "in_progress", "the lab result is pending and the prescription is not collected");
  assert.equal(visit.readyForInsurer, false);
  const open = visit.steps.filter((s) => !s.done).map((s) => `${s.kind}: ${s.detail}`);
  assert.deepEqual(open, ["lab: result pending", "prescription: at Linden Pharmacy, not collected"]);
  assert.deepEqual(visit.bills.map((b) => b.id), [6]);
});

test("a thing more than 14 days after the appointment, or for someone else, is not in the visit", () => {
  const late = {...LAB, code: "WS-LAB-9", tests: [{code: "LAB-CBC", name: "Blood count", status: "ordered"}], bookings: [{id: "CPB-9", when: "2026-12-09 08:00", status: "booked"}]};
  const other = {...RX, code: "WS-RX-7", patient: "CR-1004"};
  const result = Visits.build({care: care({visits: [VISIT], rx: [other], labs: [late]}), basket: {items: []}, now: NOW});
  assert.deepEqual(result.visits[0].steps.map((s) => s.kind), ["appointment", "bill"]);
  const kinds = result.direct.map((d) => `${d.kind}:${d.id}`).sort();
  assert.deepEqual(kinds, ["lab:WS-LAB-9", "pharmacy:WS-RX-7"]);
});

test("an explicit appointment reference beats the date window", () => {
  const far = {...LAB, code: "WS-LAB-5", bookings: [{id: "CPB-5", when: "2027-02-01 08:00", status: "booked"}], appointmentRef: "WS-V-1"};
  const result = Visits.build({care: care({visits: [VISIT], labs: [far]}), basket: null, now: NOW});
  assert.ok(result.visits[0].steps.some((s) => s.kind === "lab"));
  assert.deepEqual(result.direct, []);
});

test("things with no appointment behind them are direct services and need no visit", () => {
  const booked = {code: "CPB-5", patient: "CR-1003", from: "You booked", tests: [{code: "LAB-CBC", name: "Blood count", status: "booked"}], bookings: [{id: "CPB-5", when: "2026-12-04 09:00", status: "booked"}]};
  const orphan = {rxCode: "RX-WALKIN", patient: "CR-1003", status: "received", medicines: "Ibuprofen 400 mg x20", collection: null};
  const amenity = {id: "AM-1", patient: "CR-1003", when: "2026-12-10", department: "Amenity", kind: "amenity", specialist: "Private room", where: "€80", status: "booked"};
  const result = Visits.build({
    care: care({labs: [booked], hospital: [amenity], pharmacies: [{pharmacy: "pharmacy-linden", name: "Linden Pharmacy", prescriptions: [orphan]}]}),
    basket: {items: []},
    now: NOW,
  });
  assert.deepEqual(result.visits, []);
  const rows = Object.fromEntries(result.direct.map((d) => [d.kind, d]));
  assert.equal(rows.lab.label, "Lab test: Blood count");
  assert.equal(rows.lab.detail, "booked for 2026-12-04");
  assert.equal(rows.pharmacy.id, "RX-WALKIN");
  assert.equal(rows.pharmacy.status, "open");
  assert.equal(rows.stay.label, "Amenity: Private room");
});

test("a lab test the patient booked directly stays direct even right after a visit", () => {
  const booked = {code: "CPB-6", patient: "CR-1003", from: "You booked", tests: [{code: "LAB-CBC", name: "Blood count", status: "booked"}], bookings: [{id: "CPB-6", when: "2026-11-27 09:00", status: "booked"}]};
  const result = Visits.build({care: care({visits: [VISIT], labs: [booked]}), basket: null, now: NOW});
  assert.ok(!result.visits[0].steps.some((s) => s.kind === "lab"));
  assert.equal(result.direct.length, 1);
});

test("a visit is upcoming until its day, then in progress while a step is open", () => {
  const future = {...VISIT, id: "WS-V-2", when: "2026-12-05 10:00"};
  let result = Visits.build({care: care({visits: [future]}), basket: {items: []}, now: NOW});
  assert.equal(result.visits[0].status, "upcoming");
  assert.equal(result.visits[0].statusLabel, "Upcoming");
  assert.deepEqual(result.visits[0].steps.map((s) => s.kind), ["appointment"], "no bill step before the day");
  const today = {...VISIT, id: "WS-V-3", when: "2026-12-01 17:00"};
  result = Visits.build({care: care({visits: [today]}), basket: {items: []}, now: NOW});
  assert.equal(result.visits[0].status, "in_progress");
  assert.equal(result.visits[0].steps[0].detail, "today");
});

test("every step done makes the visit completed and ready for a claim", () => {
  const done = {...LAB, tests: [{code: "LAB-LIPID", name: "Lipid profile", status: "result ready"}]};
  const result = Visits.build({
    care: care({visits: [VISIT], rx: [{...RX, status: "dispensed"}], labs: [done], pharmacies: linden("dispensed")}),
    basket: {items: [BILL, {...BILL, id: 7, description: "Lipid profile", providerKey: "lab", providerRef: "CPB-1", serviceDate: "2026-11-26"}]},
    now: NOW,
  });
  const visit = result.visits[0];
  assert.equal(visit.completed, true);
  assert.equal(visit.status, "ready");
  assert.equal(visit.statusLabel, "Ready for your claim");
  assert.equal(visit.readyForInsurer, true);
  assert.deepEqual(visit.readyItemIds, [6, 7], "the lab bill follows its booking into the same visit");
  assert.ok(visit.steps.every((s) => s.done));
});

test("a completed visit whose bills were all sent shows sent to insurer", () => {
  const result = Visits.build({
    care: care({visits: [VISIT]}),
    basket: {items: [{...BILL, status: "sent", claimRef: "CLB-1"}]},
    now: NOW,
  });
  const visit = result.visits[0];
  assert.equal(visit.status, "sent");
  assert.equal(visit.readyForInsurer, false);
  assert.deepEqual(visit.readyItemIds, []);
  assert.equal(visit.completed, true);
});

test("a past visit with no bill yet stays in progress, and unread basket adds no bill step", () => {
  let result = Visits.build({care: care({visits: [VISIT]}), basket: {items: []}, now: NOW});
  assert.equal(result.visits[0].status, "in_progress");
  assert.equal(result.visits[0].steps.at(-1).detail, "not generated yet");
  result = Visits.build({care: care({visits: [VISIT]}), basket: null, now: NOW});
  assert.equal(result.billsKnown, false);
  assert.equal(result.visits[0].status, "completed", "without the basket nothing says a bill is missing");
});

test("hospital stays and diagnosis notes hang under the hospital visit", () => {
  const appt = {id: "APT-1", patient: "CR-1003", when: "Wed, Nov 25, 2026 09:00", department: "Cardiology", specialist: "Dr Lena Okafor", where: "Level 2", status: "booked", claim: null};
  const bed = {id: "BED-1", patient: "CR-1003", when: "2026-11-26 to 2026-11-28", department: "Bed reservation", kind: "bed", specialist: "Observation", where: "Ward B", status: "booked"};
  const records = [{id: 1, patientId: "CR-1003", kind: "diagnosis", title: "Angina, stable", summary: {date: "2026-11-25"}, issuerRef: "APT-1", superseded: false},
    {id: 2, patientId: "CR-1003", kind: "lab_report", title: "HbA1c", summary: {date: "2026-11-25"}, issuerRef: "CPD-1", superseded: false}];
  const result = Visits.build({care: care({hospital: [appt, bed]}), basket: {items: []}, records: records, now: NOW});
  assert.equal(result.visits.length, 1);
  assert.equal(result.visits[0].org, "hospital");
  assert.deepEqual(result.visits[0].steps.map((s) => s.kind), ["appointment", "note", "stay", "bill"]);
  assert.equal(result.visits[0].steps.find((s) => s.kind === "stay").done, true, "the stay ended before today");
  assert.ok(result.visits[0].steps.find((s) => s.kind === "note").label.includes("Angina"));
});

test("the visit list can be limited to one person", () => {
  const kid = {...VISIT, id: "WS-V-4", patient: "CR-1004", when: "2026-11-20 09:00"};
  const both = Visits.build({care: care({visits: [VISIT, kid]}), basket: null, now: NOW});
  assert.deepEqual(both.visits.map((v) => v.id), ["WS-V-1", "WS-V-4"], "newest first");
  const one = Visits.build({care: care({visits: [VISIT, kid]}), basket: null, patientId: "CR-1004", now: NOW});
  assert.deepEqual(one.visits.map((v) => v.id), ["WS-V-4"]);
});

test("cancelled appointments are not visits, and a signed-out summary gives nothing", () => {
  const cancelled = {...VISIT, id: "WS-V-5", status: "cancelled"};
  assert.deepEqual(Visits.build({care: care({visits: [cancelled]}), basket: null, now: NOW}).visits, []);
  assert.deepEqual(Visits.build({care: {ok: false}, now: NOW}), {visits: [], direct: [], billsKnown: false});
  assert.deepEqual(Visits.build({care: null, now: NOW}).visits, []);
});

test("the Contacted entries and chat questions go under the visit they happened in", () => {
  const result = Visits.build({care: care({visits: [VISIT]}), basket: null, now: NOW});
  const log = [
    {time: new Date(at("2026-11-24")).toISOString(), kind: "partner", org: "Linden Pharmacy", outcome: "answered", detail: "Answer: in stock"},
    {time: new Date(at("2026-11-24")).toISOString(), kind: "api", org: "Willow Street Family Clinic", outcome: "read", detail: "Your clinic visits"},
    {time: new Date(at("2026-11-25")).toISOString(), kind: "api", org: "Willow Street Family Clinic", outcome: "sent", detail: "Asked to send WS-RX-1 to Linden Pharmacy"},
    {time: new Date(at("2026-12-20")).toISOString(), kind: "partner", org: "Linden Pharmacy", outcome: "answered", detail: "Too late for this visit"},
  ];
  const turns = [{time: new Date(at("2026-11-24")).toISOString(), role: "user", text: "Where can I get my tablets?"}];
  Visits.attachContacts(result.visits, Visits.contactRows(log, turns));
  const what = result.visits[0].contacts.map((c) => `${c.org}: ${c.what}`);
  assert.deepEqual(what, ["Linden Pharmacy: Answer: in stock", "You asked: Where can I get my tablets?", "Willow Street Family Clinic: Asked to send WS-RX-1 to Linden Pharmacy"]);
});

test("the assistant gets a compact visit list", () => {
  const result = Visits.build({care: care({visits: [VISIT], rx: [RX], pharmacies: linden("received")}), basket: {items: [BILL]}, now: NOW});
  const list = Visits.compact(result, care());
  assert.deepEqual(Object.keys(list[0]), ["id", "date", "with", "status", "steps", "readyForInsurer"]);
  assert.equal(list[0].with, "Dr Priya Raman, Willow Street Family Clinic");
  assert.equal(list[0].status, "in_progress");
  assert.ok(list[0].steps.includes("open: Prescription WS-RX-1: Atorvastatin 20 mg x28 (at Linden Pharmacy, not collected)"));
  const family = {...care(), dependants: ["CR-1004"]};
  assert.equal(Visits.compact(result, family)[0].patient, "CR-1003");
});

test("the chat questions are kept per patient in session storage and survive a blocked store", () => {
  const data = new Map();
  const storage = {getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k)};
  const chat = new VisitChat(storage);
  chat.add("CR-1003", "Where can I get my tablets?");
  chat.add("CR-1004", "Book my son a check-up");
  assert.deepEqual(chat.turns("CR-1003").map((t) => t.text), ["Where can I get my tablets?"]);
  assert.ok(data.has("carerelay.hub.visit-chat.CR-1003") && data.has("carerelay.hub.visit-chat.CR-1004"));
  assert.deepEqual(new VisitChat(storage).turns("CR-1003").map((t) => t.role), ["user"], "a new page reads them back");
  chat.clear("CR-1003");
  assert.deepEqual(chat.turns("CR-1003"), []);
  const blocked = new VisitChat({getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }});
  blocked.add("CR-1003", "Still works in memory");
  assert.equal(blocked.turns("CR-1003").length, 1);
});

test("dates in the providers' words are read", () => {
  assert.equal(Visits.isoDay(Visits.dayIndex("Wed, Nov 25, 2026 09:00")), "2026-11-25");
  assert.equal(Visits.isoDay(Visits.dayIndex("2026-11-26 to 2026-11-28")), "2026-11-26");
  assert.equal(Visits.isoDay(Visits.endDay("2026-11-26 to 2026-11-28")), "2026-11-28");
  assert.ok(Number.isNaN(Visits.dayIndex("")));
  assert.equal(Visits.clock("2026-11-24 9:05"), "09:05");
});
