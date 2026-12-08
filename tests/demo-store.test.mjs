import assert from "node:assert/strict";
import test from "node:test";
import { HospitalStore } from "../js/hospital-store.js";
import { HospitalData } from "../js/hospital-data.js";

const now = () => new Date("2026-12-08T09:00:00.000Z");
const memoryStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    data,
  };
};

const signIn = (store) => store.staff(HospitalData.DEMO_STAFF_CODE, "GET", "staff/overview");

test("starts with three synthetic appointments and no private network client", async () => {
  const store = new HospitalStore(now);
  const overview = await signIn(store);
  assert.equal(overview.ok, true);
  assert.equal(overview.appointments.length, 3);
  assert.equal(overview.claims.length, 0);
  assert.equal(overview.bloodRequests.length, 0);
  assert.ok(overview.appointments.every((row) => row.patientId.startsWith("DEMO-PATIENT-")));
  assert.equal((await store.state()).er.waitMinutes, 45);
  assert.match(store.notice, /No hospital API/);
  assert.equal(store.live, true);
});

test("rejects a wrong demo code without revealing records", async () => {
  const store = new HospitalStore(now);
  const answer = await store.staff("wrong", "GET", "staff/overview");
  assert.equal(answer.ok, false);
  assert.equal(answer.appointments, undefined);
  assert.match(answer.reason, /visible front-desk demo code/);
});

test("finds read-only synthetic slots and applies language filtering", async () => {
  const store = new HospitalStore(now);
  const polish = await store.findSlots({department: "cardiology", language: "Polish"});
  assert.equal(polish.ok, true);
  assert.ok(polish.count > 0);
  assert.ok(polish.slots.every((slot) => slot.languages.includes("Polish")));
  assert.match(polish.howToBook, /read-only/);
  const missing = await store.findSlots({department: "cardiology", language: "Klingon"});
  assert.equal(missing.ok, true);
  assert.equal(missing.count, 0);
});

test("status update, visit completion and blood request persist locally", async () => {
  const storage = memoryStorage();
  const store = new HospitalStore(now, storage);
  const status = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "staff/er", {waitMinutes: 95, patientsWaiting: 7});
  assert.equal(status.er.waitMinutes, 95);
  const completed = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "appointments/DEMO-APT-001/complete", {viaEmergency: false, admitDays: 0});
  assert.equal(completed.ok, true);
  assert.equal(completed.claim.total, "€90.00");
  assert.equal(completed.claim.status, "local only");
  const blood = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "blood-requests", {bloodGroup: "O-", component: "red_cells", units: 2, urgency: "routine"});
  assert.equal(blood.ok, true);
  assert.equal(blood.request.donorsStatus, "local_only");

  const reloaded = new HospitalStore(now, storage);
  assert.equal((await reloaded.state()).er.waitMinutes, 95);
  const overview = await signIn(reloaded);
  assert.equal(overview.claims.length, 1);
  assert.equal(overview.bloodRequests.length, 1);
  assert.equal(overview.appointments.find((row) => row.id === "DEMO-APT-001").status, "completed");
});

test("reset clears local changes and restores the exact starting scenario", async () => {
  const storage = memoryStorage();
  const store = new HospitalStore(now, storage);
  await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "staff/er", {waitMinutes: 120, patientsWaiting: 4});
  await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "blood-requests", {bloodGroup: "A+", component: "plasma", units: 1, urgency: "urgent"});
  const reset = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "staff/reset-demo");
  assert.equal(reset.reset.appointments, 3);
  assert.ok(reset.reset.slots > 0);
  assert.equal(reset.claims.length, 0);
  assert.equal(reset.bloodRequests.length, 0);
  assert.ok(reset.appointments.every((row) => row.status === "booked"));
  assert.equal((await store.state()).er.waitMinutes, 45);
  const reloaded = new HospitalStore(now, storage);
  assert.equal((await signIn(reloaded)).bloodRequests.length, 0);
  assert.equal((await reloaded.state()).er.waitMinutes, 45);
});

test("invalid writes are refused without changing the scenario", async () => {
  const store = new HospitalStore(now);
  const bad = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "staff/er", {waitMinutes: -1, patientsWaiting: 7});
  assert.equal(bad.ok, false);
  assert.equal((await store.state()).er.waitMinutes, 45);
  const duplicate = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "appointments/DEMO-APT-002/complete", {viaEmergency: false, admitDays: 0});
  assert.equal(duplicate.ok, true);
  const again = await store.staff(HospitalData.DEMO_STAFF_CODE, "POST", "appointments/DEMO-APT-002/complete", {viaEmergency: false, admitDays: 0});
  assert.equal(again.ok, false);
});
