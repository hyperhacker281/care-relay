#!/usr/bin/env node
/**
 * Live end-to-end patient journey against the deployed CareRelay APIs.
 *
 * Usage: node tests/e2e/live.mjs [--base https://carerelay-api.ritechy.com]
 *
 * Plain Node 22, no dependencies. Prints PASS/FAIL per step (with a response snippet on
 * failure) and exits 1 when any step failed. Starts with demo/clear on every site and ends
 * with demo/clear again, so the system is left empty. demo/load|clear are limited to
 * 5/min/IP per site; this script calls each at most three times.
 */
import { createPrivateKey, generateKeyPairSync, sign as cryptoSign, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const BASE = (process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "https://carerelay-api.ritechy.com").replace(/\/$/, "");
const HUB = "https://carerelay-hub.vercel.app";
const STAFF = "alderbrook-staff-demo";
const SITES = ["registry", "clinic", "hospital", "lab", "insurer", "bloodbank", "donors", "pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield"];
const CLINIC_PINS = {"dr-okafor": "2401", "dr-lindqvist": "2402", "dr-raman": "2403", "dr-dubois": "2404", "dr-hale": "2405", "dr-brandt": "2406", "dr-osei": "2407"};
const HOSPITAL_IDS = ["marsh", "nowak", "raman", "gallagher", "haddad", "ferreira", "mensah", "lindqvist", "okafor", "chen", "bianchi", "mehta"];
const HOSPITAL_PIN = (id) => String(2501 + HOSPITAL_IDS.indexOf(id));

// A tiny valid PDF (magic bytes %PDF-).
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n").toString("base64");

const results = [];
const ctx = {};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One HTTP call. :return: {status, json, text}. */
async function call(method, site, path, {body, token, staff, doctor, headers = {}, origin = HUB} = {}) {
  const h = {accept: "application/json", ...headers};
  if (origin) h.origin = origin;
  if (body !== undefined) h["content-type"] = "application/json";
  if (token) h.authorization = `Bearer ${token}`;
  if (staff) h["x-staff-code"] = STAFF;
  if (doctor) {
    h["x-doctor-id"] = doctor.id;
    h["x-doctor-pin"] = doctor.pin;
  }
  const url = `${BASE}/${site}/api/${path}`;
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, {method, headers: h, body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body)), signal: AbortSignal.timeout(30000)});
    const text = await response.text();
    if (response.status === 429 && attempt < 3) {
      const wait = Number(response.headers.get("retry-after") || 20);
      process.stdout.write(`  (429 on ${site}/${path}, waiting ${wait}s)\n`);
      await sleep(Math.min(wait, 65) * 1000 + 500);
      continue;
    }
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return {status: response.status, json, text, method, path: `${site}/${path}`};
  }
}

class Fail extends Error {
  constructor(message, res) {
    super(message);
    this.res = res;
  }
}

function expect(cond, message, res) {
  if (!cond) throw new Fail(message, res);
}

function ok(res, statuses = [200, 201]) {
  expect(statuses.includes(res.status), `${res.method} ${res.path} → ${res.status}`, res);
  return res.json;
}

/** Poll until fn returns a truthy value (outbox deliveries are asynchronous). */
async function until(fn, {tries = 12, every = 2500} = {}) {
  let last;
  for (let i = 0; i < tries; i += 1) {
    last = await fn();
    if (last && last.found) return last;
    await sleep(every);
  }
  return last || {};
}

async function step(id, name, fn) {
  try {
    await fn();
    results.push({id, name, pass: true});
    console.log(`PASS ${id} ${name}`);
  } catch (error) {
    results.push({id, name, pass: false});
    const snippet = error.res ? ` [${error.res.status}] ${String(error.res.text).slice(0, 300)}` : "";
    console.log(`FAIL ${id} ${name}: ${error.message}${snippet}`);
  }
}

const isoDay = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function login(id, password) {
  const res = await call("POST", "registry", "careid/login", {body: {patientId: id, password}});
  return ok(res).token;
}

async function records(token, kind) {
  return ok(await call("GET", "registry", `me/records${kind ? `?kind=${kind}` : ""}`, {token})).records || [];
}

async function notifications(token) {
  return ok(await call("GET", "registry", "me/notifications", {token})).notifications || [];
}

async function basket(token) {
  return ok(await call("GET", "registry", "me/basket", {token})).items || [];
}

async function demoAll(kind) {
  const answers = await Promise.all(SITES.map((site) => call("POST", site, `demo/${kind}`, {body: {}})));
  const bad = answers.filter((res) => res.status !== 200);
  expect(!bad.length, `demo/${kind} failed on ${bad.map((res) => res.path).join(", ")}`, bad[0]);
}

/** Sign like a provider (ES256 compact JWS over the exact body), with a throwaway key. */
function forgedSignature(body, kid) {
  const {privateKey} = generateKeyPairSync("ec", {namedCurve: "P-256"});
  const b64 = (buf) => Buffer.from(buf).toString("base64url");
  const head = b64(JSON.stringify({alg: "ES256", kid}));
  const payload = b64(body);
  const sig = cryptoSign("sha256", Buffer.from(`${head}.${payload}`), {key: privateKey, dsaEncoding: "ieee-p1363"});
  return `${head}.${payload}.${b64(sig)}`;
}

/** The lab's private JWK from CARERELAY_KEYS (default ~/.config/carerelay/keys), or null. */
function labKey() {
  try {
    const dir = process.env.CARERELAY_KEYS || `${process.env.HOME}/.config/carerelay/keys`;
    return JSON.parse(readFileSync(`${dir}/lab.private.jwk.json`, "utf8"));
  } catch {
    return null;
  }
}

function signWith(jwk, text, kid) {
  const key = createPrivateKey({key: jwk, format: "jwk"});
  const b64 = (buf) => Buffer.from(buf).toString("base64url");
  const input = `${b64(JSON.stringify({alg: "ES256", kid: jwk.kid || kid}))}.${b64(text)}`;
  return `${input}.${b64(cryptoSign("sha256", Buffer.from(input), {key, dsaEncoding: "ieee-p1363"}))}`;
}

// ------------------------------------------------------------------------------------------

async function main() {
  console.log(`CareRelay live journey against ${BASE}\n`);
  await step("0", "demo/clear on all sites", () => demoAll("clear"));

  // ---- a. registry profile ----------------------------------------------------------------
  await step("a1", "login CR-1001", async () => {
    ctx.tok = await login("CR-1001", "demo-morgan");
    expect(ctx.tok, "no token");
  });
  await step("a2", "profile read (clean default)", async () => {
    const body = ok(await call("GET", "registry", "me/profile", {token: ctx.tok}));
    const items = body.items || body.profile?.items || [];
    expect(items.length === 0, "clean default should have no items", {status: 200, text: JSON.stringify(body)});
  });
  await step("a3", "set address", async () => {
    ok(await call("PATCH", "registry", "me/profile", {token: ctx.tok, body: {addressLine: "9 Elm Close", city: "Alderbrook", lat: 52.04, lon: -1.28}}));
    const body = ok(await call("GET", "registry", "me/profile", {token: ctx.tok}));
    expect(JSON.stringify(body).includes("9 Elm Close"), "address not stored", {status: 200, text: JSON.stringify(body)});
  });
  await step("a4", "add allergy + condition items", async () => {
    const a = ok(await call("POST", "registry", "me/profile/items", {token: ctx.tok, body: {kind: "allergy", label: "Penicillin", detail: "rash"}}));
    ctx.allergyId = a.item?.id;
    const c = ok(await call("POST", "registry", "me/profile/items", {token: ctx.tok, body: {kind: "condition", label: "Asthma", detail: "since childhood"}}));
    ctx.conditionId = c.item?.id;
    expect(ctx.allergyId && ctx.conditionId, "no item ids", {status: 0, text: JSON.stringify({a, c})});
  });
  await step("a5", "upload PDF evidence for the allergy", async () => {
    const res = ok(await call("POST", "registry", "me/documents", {token: ctx.tok, body: {title: "Allergy letter", mime: "application/pdf", dataBase64: PDF, itemId: ctx.allergyId}}));
    ctx.evidenceDocId = res.document?.id;
    expect(ctx.evidenceDocId, "no document id", {status: 0, text: JSON.stringify(res)});
  });
  await step("a6", "staff verification queue shows it", async () => {
    const res = ok(await call("GET", "registry", "staff/verification-queue", {staff: true}));
    const list = res.items || res.queue || [];
    expect(list.some((row) => row.id === ctx.allergyId), "allergy not in queue", {status: 200, text: JSON.stringify(res)});
  });
  await step("a7", "staff approves → verified + notification", async () => {
    ok(await call("POST", "registry", `staff/verification/${ctx.allergyId}/approve`, {staff: true, body: {reviewer: "QA desk"}}));
    const body = ok(await call("GET", "registry", "me/profile", {token: ctx.tok}));
    const item = (body.items || []).find((row) => row.id === ctx.allergyId);
    expect(item && item.status === "verified", "allergy not verified", {status: 200, text: JSON.stringify(item)});
    const notes = await notifications(ctx.tok);
    expect(notes.some((n) => /verified/i.test(n.title)), "no verified notification", {status: 200, text: JSON.stringify(notes)});
  });

  // ---- b. clinic booking ------------------------------------------------------------------
  await step("b1", "clinic find?condition=asthma", async () => {
    const res = ok(await call("GET", "clinic", "find?condition=asthma"));
    const spec = (res.specialities || []).find((s) => s.code === "respiratory");
    expect(spec && spec.doctors.length, "no respiratory doctors", {status: 200, text: JSON.stringify(res)});
    ctx.clinicDoctor = spec.doctors[0].id;
  });
  await step("b2", "clinic slots/earliest", async () => {
    const res = ok(await call("GET", "clinic", `slots/earliest?doctor=${ctx.clinicDoctor}&count=3`));
    expect(JSON.stringify(res).includes("slotId"), "no slotIds", {status: 200, text: JSON.stringify(res)});
  });
  await step("b3", "clinic slots/day (7 days ahead)", async () => {
    // Clinic is closed on Sundays: step forward to a weekday if needed.
    let offset = 7;
    for (; offset < 14; offset += 1) {
      const res = await call("GET", "clinic", `slots/day?date=${isoDay(offset)}&doctor=${ctx.clinicDoctor}`);
      const slots = res.json?.slots || [];
      if (res.status === 200 && slots.length >= 2) {
        ctx.clinicDate = isoDay(offset);
        ctx.clinicSlots = slots;
        break;
      }
      if (offset === 7) ctx.firstDay = res;
    }
    expect(ctx.clinicSlots, "no day with 2+ free slots", ctx.firstDay);
  });
  await step("b4", "clinic slots/check date+time", async () => {
    const s = ctx.clinicSlots[0];
    const time = s.time || String(s.startsAt || "").slice(11, 16);
    const res = ok(await call("GET", "clinic", `slots/check?date=${ctx.clinicDate}&time=${time}&doctor=${ctx.clinicDoctor}`));
    expect(JSON.stringify(res).includes(s.slotId), "check does not offer the slot", {status: 200, text: JSON.stringify(res)});
  });
  await step("b5", "book a listed slot with CareID", async () => {
    const res = ok(await call("POST", "clinic", "appointments", {token: ctx.tok, body: {slotId: ctx.clinicSlots[0].slotId, reason: "Wheeze at night"}}));
    ctx.appt = res.appointment;
    ctx.share = res.share;
    expect(ctx.appt?.code && ctx.share?.appointmentRef === ctx.appt.code, "no appointment/share", {status: 201, text: JSON.stringify(res)});
  });
  await step("b6", "create share grant at registry (allergy only)", async () => {
    const res = ok(await call("POST", "registry", "me/grants", {token: ctx.tok, body: {granteeKey: "clinic", purpose: ctx.share.purpose, appointmentRef: ctx.appt.code, itemIds: [ctx.allergyId]}}));
    ctx.grant = res.grant?.code;
    expect(ctx.grant && res.grant.status === "approved", "grant not approved", {status: 201, text: JSON.stringify(res)});
  });
  await step("b7", "PATCH appointment grantCode", async () => {
    const res = ok(await call("PATCH", "clinic", `appointments/${ctx.appt.code}`, {token: ctx.tok, body: {grantCode: ctx.grant}}));
    expect(res.appointment?.grantCode === ctx.grant, "grant not stored", {status: 200, text: JSON.stringify(res)});
  });
  await step("b8", "book a second slot and cancel it", async () => {
    const res = ok(await call("POST", "clinic", "appointments", {token: ctx.tok, body: {slotId: ctx.clinicSlots[1].slotId}}));
    const cancel = ok(await call("POST", "clinic", `appointments/${res.appointment.code}/cancel`, {token: ctx.tok, body: {}}));
    expect(cancel.appointment?.status === "cancelled", "not cancelled", {status: 200, text: JSON.stringify(cancel)});
  });

  // ---- c. doctor portal -------------------------------------------------------------------
  ctx.doc = {id: ctx.clinicDoctor, pin: CLINIC_PINS[ctx.clinicDoctor]};
  const docPath = (what = "") => `doctor/appointments/${ctx.appt?.code}${what ? `/${what}` : ""}`;
  await step("c1", "doctor today list includes the appointment", async () => {
    const res = ok(await call("GET", "clinic", `doctor/today?date=${ctx.clinicDate}`, {doctor: ctx.doc}));
    expect((res.appointments || []).some((a) => a.code === ctx.appt.code), "appointment not listed", {status: 200, text: JSON.stringify(res).slice(0, 400)});
  });
  await step("c2", "doctor reads shared data (granted items only)", async () => {
    const res = ok(await call("GET", "clinic", docPath(), {doctor: ctx.doc}));
    const shared = res.shared || {};
    const ids = (shared.items || []).map((i) => i.id);
    expect(shared.status === "approved" && ids.length === 1 && ids[0] === ctx.allergyId, "shared items wrong", {status: 200, text: JSON.stringify(shared)});
  });
  await step("c3", "visit note + edit → v2 at registry (v1 superseded) + notification", async () => {
    ok(await call("POST", "clinic", docPath("note"), {doctor: ctx.doc, body: {summary: "Mild asthma, inhaler technique reviewed.", diagnosis: "Asthma"}}));
    const v2 = ok(await call("POST", "clinic", docPath("note"), {doctor: ctx.doc, body: {summary: "Mild asthma, inhaler technique reviewed. Peak flow 420.", diagnosis: "Asthma, mild persistent"}}));
    expect(v2.note?.version === 2, "edit is not version 2", {status: 201, text: JSON.stringify(v2)});
    const found = await until(async () => {
      const rows = (await records(ctx.tok, "visit_note")).filter((r) => r.issuerRef === `${ctx.appt.code}-NOTE`);
      return {found: rows.some((r) => r.version === 2 && !r.superseded) && rows.some((r) => r.version === 1 && r.superseded), rows};
    });
    expect(found.found, "registry copies not versioned", {status: 200, text: JSON.stringify(found.rows)});
    const notes = await notifications(ctx.tok);
    expect(notes.some((n) => /note/i.test(`${n.title} ${n.body}`)), "no note notification", {status: 200, text: JSON.stringify(notes).slice(0, 300)});
  });
  await step("c4", "prescription → record copy", async () => {
    const res = ok(await call("POST", "clinic", docPath("prescriptions"), {doctor: ctx.doc, body: {items: [
      {medicine: "Atorvastatin", strength: "20 mg", qty: 1, dosage: "One tablet at night"},
      {medicine: "Salbutamol", strength: "100 mcg", form: "inhaler", qty: 1, dosage: "Two puffs when needed"},
    ]}}));
    ctx.rx = res.prescription?.code;
    const found = await until(async () => ({found: (await records(ctx.tok, "prescription")).some((r) => r.issuerRef === ctx.rx)}));
    expect(found.found, "no prescription copy", {status: 0, text: ctx.rx});
  });
  await step("c5", "lab order doctor_booked → lab awaiting_patient + pending grant + notification", async () => {
    const res = ok(await call("POST", "clinic", docPath("lab-orders"), {doctor: ctx.doc, body: {tests: ["LAB-CBC"], mode: "doctor_booked", note: "Check eosinophils"}}));
    ctx.labRef = res.labOrder?.labBookingRef;
    expect(ctx.labRef, "no lab booking ref", {status: 201, text: JSON.stringify(res)});
    const lab = await until(async () => {
      const r = await call("GET", "lab", "me/bookings", {token: ctx.tok});
      const b = (r.json?.bookings || []).find((x) => x.code === ctx.labRef);
      return {found: b && b.status === "awaiting_patient", r};
    });
    expect(lab.found, "lab booking not awaiting_patient", lab.r);
    const grants = await until(async () => {
      const r = await call("GET", "registry", "me/grants", {token: ctx.tok});
      const g = (r.json?.grants || []).find((x) => x.appointmentRef === ctx.labRef && x.status === "pending");
      return {found: g, r};
    });
    expect(grants.found, "no pending grant", grants.r);
    ctx.labGrant = grants.found.code;
    const notes = await notifications(ctx.tok);
    expect(notes.some((n) => n.linkRef === ctx.labGrant), "no grant notification", {status: 200, text: JSON.stringify(notes).slice(0, 300)});
  });
  await step("j2", "negative: grant data while pending → 403 (lab desk shows nothing)", async () => {
    const res = ok(await call("GET", "lab", `staff/bookings/${ctx.labRef}`, {staff: true}));
    expect(res.shared && res.shared.status !== "approved" && !(res.shared.items || []).length, "pending grant leaked data", {status: 200, text: JSON.stringify(res.shared)});
    // With the lab's real key (VM only, never committed) ask the registry directly.
    const jwk = labKey();
    if (jwk) {
      const path = `/registry/api/grants/${ctx.labGrant}/data`;
      const signature = signWith(jwk, JSON.stringify({method: "GET", path, iat: Math.floor(Date.now() / 1000)}), "provider-lab-2026-11");
      const direct = await call("GET", "registry", `grants/${ctx.labGrant}/data`, {origin: null, headers: {"x-carerelay-provider": "lab", "x-carerelay-signature": signature}});
      expect(direct.status === 403, "registry did not refuse a pending grant", direct);
    } else {
      console.log("  (no lab key in CARERELAY_KEYS; direct registry check skipped)");
    }
  });
  await step("c6", "patient approves grant + PATCH lab booking → booked", async () => {
    ok(await call("POST", "registry", `me/grants/${ctx.labGrant}/approve`, {token: ctx.tok, body: {}}));
    const res = ok(await call("PATCH", "lab", `me/bookings/${ctx.labRef}`, {token: ctx.tok, body: {grantCode: ctx.labGrant}}));
    expect(res.booking?.status === "booked", "lab booking not booked", {status: 200, text: JSON.stringify(res)});
  });
  await step("c7", "referral to hospital → hospital list + notification", async () => {
    const res = ok(await call("POST", "clinic", docPath("referrals"), {doctor: ctx.doc, body: {toKey: "hospital", speciality: "Respiratory medicine", urgency: "soon", note: "Persistent wheeze despite inhaler; please assess."}}));
    ctx.referral = res.referral?.code;
    const hosp = await until(async () => {
      const r = await call("GET", "hospital", "staff/overview", {staff: true});
      return {found: JSON.stringify(r.json || {}).includes(ctx.referral), r};
    });
    expect(hosp.found, "referral not at hospital", {status: hosp.r?.status, text: String(hosp.r?.text).slice(0, 300)});
    const notes = await until(async () => ({found: (await notifications(ctx.tok)).some((n) => /referr/i.test(`${n.title} ${n.body}`) && n.fromKey === "hospital")}));
    expect(notes.found, "no referral notification from the hospital", {status: 0, text: ""});
  });
  await step("c8", "invoice → basket items", async () => {
    const res = ok(await call("POST", "clinic", docPath("invoice"), {doctor: ctx.doc, body: {}}));
    ctx.clinicInvoice = res.invoice?.code;
    const found = await until(async () => {
      const items = await basket(ctx.tok);
      return {found: items.some((i) => (i.providerRef || "").startsWith(ctx.clinicInvoice)), items};
    });
    expect(found.found, "invoice not in basket", {status: 200, text: JSON.stringify(found.items).slice(0, 300)});
  });

  // ---- d. lab -----------------------------------------------------------------------------
  await step("d1", "lab staff desk lists the booking", async () => {
    const bookingDate = (await call("GET", "lab", "me/bookings", {token: ctx.tok})).json?.bookings?.find((b) => b.code === ctx.labRef)?.date;
    const res = ok(await call("GET", "lab", `staff/desk${bookingDate ? `?date=${bookingDate}` : ""}`, {staff: true}));
    expect(JSON.stringify(res).includes(ctx.labRef), "booking not on desk", {status: 200, text: JSON.stringify(res).slice(0, 300)});
  });
  await step("d2", "lab releases report with PDF → record copy + file + notification + basket", async () => {
    const view = ok(await call("GET", "lab", `staff/bookings/${ctx.labRef}`, {staff: true}));
    const analytes = view.analytes || {};
    const results = {};
    for (const [test, list] of Object.entries(analytes)) {
      results[test] = Object.fromEntries(list.map((a) => [a.key, a.low]));
    }
    const rel = ok(await call("POST", "lab", `staff/bookings/${ctx.labRef}/report`, {staff: true, body: {results, note: "QA", file: {name: "report.pdf", mime: "application/pdf", dataBase64: PDF}}}));
    const copy = await until(async () => {
      const rows = (await records(ctx.tok, "lab_report"));
      return {found: rows.find((r) => r.documentId || r.document), rows};
    });
    expect(copy.found, "no lab_report copy with a file", {status: 200, text: JSON.stringify(rel).slice(0, 200) + JSON.stringify(copy.rows).slice(0, 200)});
    const docId = copy.found.documentId ?? copy.found.document?.id;
    const doc = ok(await call("GET", "registry", `me/documents/${docId}`, {token: ctx.tok}));
    expect((doc.document?.dataBase64 || doc.dataBase64 || "").length > 10, "file not downloadable", {status: 200, text: JSON.stringify(doc).slice(0, 200)});
    expect((await notifications(ctx.tok)).some((n) => /report/i.test(n.title)), "no report notification", {status: 0, text: ""});
    const inBasket = await until(async () => ({found: (await basket(ctx.tok)).some((i) => i.providerKey === "lab")}));
    expect(inBasket.found, "lab invoice not in basket", {status: 0, text: ""});
  });

  // ---- e. pharmacies ----------------------------------------------------------------------
  const rxItems = [{name: "atorvastatin", strength: "20 mg"}, {name: "salbutamol", strength: "100 mcg"}];
  await step("e1", "check_list at all 3 pharmacies", async () => {
    const stock = {};
    for (const site of ["pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield"]) {
      const res = ok(await call("POST", site, "check_list", {body: {items: rxItems}}));
      stock[site] = res.items.map((i) => i.inStock);
    }
    const want = {"pharmacy-linden": [false, true], "pharmacy-harbour": [true, false], "pharmacy-oakfield": [true, true]};
    expect(JSON.stringify(stock) === JSON.stringify(want), "stock pattern differs", {status: 200, text: JSON.stringify(stock)});
  });
  await step("e2", "send rx to Oakfield (CareID)", async () => {
    ok(await call("POST", "clinic", `prescriptions/${ctx.rx}/send`, {token: ctx.tok, body: {pharmacy: "pharmacy-oakfield"}}));
    const found = await until(async () => {
      const r = await call("GET", "pharmacy-oakfield", "staff/overview", {staff: true});
      return {found: JSON.stringify(r.json || {}).includes(ctx.rx), r};
    });
    expect(found.found, "rx not at Oakfield", {status: found.r?.status, text: String(found.r?.text).slice(0, 300)});
  });
  await step("e3", "Oakfield dispenses → invoice in basket", async () => {
    ok(await call("POST", "pharmacy-oakfield", `prescriptions/${ctx.rx}/dispense`, {staff: true, body: {}}));
    const found = await until(async () => ({found: (await basket(ctx.tok)).some((i) => i.providerKey === "pharmacy-oakfield")}));
    expect(found.found, "pharmacy invoice not in basket", {status: 0, text: ""});
  });

  // ---- f. hospital ------------------------------------------------------------------------
  await step("f1", "hospital find?condition=knee injury", async () => {
    const res = ok(await call("GET", "hospital", "find?condition=knee%20injury"));
    const spec = (res.specialities || []).find((s) => s.bookable && s.doctors.length);
    expect(spec, "no bookable speciality", {status: 200, text: JSON.stringify(res).slice(0, 300)});
    ctx.hospSpec = spec.code;
  });
  await step("f2", "hospital slots/earliest", async () => {
    const res = ok(await call("GET", "hospital", `slots/earliest?speciality=${ctx.hospSpec}&count=3`));
    ctx.hospSlots = res.slots || (res.doctors || []).flatMap((d) => d.slots || []);
    expect(ctx.hospSlots.length && ctx.hospSlots[0].slotId, "no slots", {status: 200, text: JSON.stringify(res).slice(0, 300)});
  });
  await step("f3", "hospital book", async () => {
    const res = ok(await call("POST", "hospital", "appointments", {token: ctx.tok, body: {slotId: ctx.hospSlots[0].slotId}}));
    ctx.hospAppt = res.appointment;
    ctx.hospDoctor = ctx.hospSlots[0].doctorId;
    expect(ctx.hospAppt?.id || ctx.hospAppt?.code, "no appointment", {status: 201, text: JSON.stringify(res)});
  });
  await step("f4", "hospital bed booking", async () => {
    const res = ok(await call("POST", "hospital", "bed-bookings", {token: ctx.tok, body: {wardId: "birch", fromDate: isoDay(10), toDate: isoDay(12), reason: "Knee arthroscopy"}}));
    expect(res.booking?.code, "no bed booking", {status: 201, text: JSON.stringify(res)});
  });
  await step("f5", "hospital amenity booking (paid → basket)", async () => {
    const res = ok(await call("POST", "hospital", "amenity-bookings", {token: ctx.tok, body: {amenity: "parking-day", date: isoDay(10)}}));
    expect(res.booking?.code, "no amenity booking", {status: 201, text: JSON.stringify(res)});
  });
  await step("f6", "specialist portal note + invoice", async () => {
    const id = ctx.hospAppt.id || ctx.hospAppt.code;
    const doc = {id: ctx.hospDoctor, pin: HOSPITAL_PIN(ctx.hospDoctor)};
    ok(await call("POST", "hospital", `doctor/appointments/${id}/note`, {doctor: doc, body: {summary: "Medial meniscus strain, physio plan.", diagnosis: "Knee strain"}}));
    ok(await call("POST", "hospital", `doctor/appointments/${id}/invoice`, {doctor: doc, body: {}}));
    const found = await until(async () => ({found: (await basket(ctx.tok)).some((i) => i.providerKey === "hospital" && i.serviceCode === "SPEC-VISIT")}));
    expect(found.found, "hospital invoice not in basket", {status: 0, text: ""});
    const notes = await records(ctx.tok, "visit_note");
    expect(notes.some((r) => r.issuerKey === "hospital"), "no hospital visit note copy", {status: 0, text: JSON.stringify(notes).slice(0, 300)});
  });

  // ---- g. basket → insurer ----------------------------------------------------------------
  await step("g0", "insurer knows its member (insurer demo/load); patient adds membership to the profile", async () => {
    ok(await call("POST", "insurer", "demo/load", {body: {}}));
    const res = ok(await call("PATCH", "registry", "me/profile", {token: ctx.tok, body: {insurerKey: "insurer", memberNo: "MHM-55102"}}));
    expect(JSON.stringify(res).includes("MHM-55102"), "membership not stored", {status: 200, text: JSON.stringify(res).slice(0, 300)});
  });
  await step("g1", "basket: untick one item, attach documents", async () => {
    const items = await basket(ctx.tok);
    expect(items.length >= 3, "too few basket items", {status: 200, text: JSON.stringify(items).slice(0, 300)});
    const parking = items.find((i) => /park/i.test(i.description)) || items[items.length - 1];
    ok(await call("PATCH", "registry", `me/basket/${parking.id}`, {token: ctx.tok, body: {include: false}}));
    const clinic = items.find((i) => i.providerKey === "clinic");
    ok(await call("PATCH", "registry", `me/basket/${clinic.id}`, {token: ctx.tok, body: {documentIds: [ctx.evidenceDocId]}}));
    ctx.excluded = parking.id;
  });
  await step("g2", "send basket → insurer decides the claim", async () => {
    const res = ok(await call("POST", "registry", "me/basket/send", {token: ctx.tok, body: {}}));
    ctx.claimSend = res;
    const items = await basket(ctx.tok);
    expect(items.find((i) => i.id === ctx.excluded)?.status === "draft", "unticked item was sent", {status: 200, text: JSON.stringify(items).slice(0, 300)});
    const claims = ok(await call("GET", "insurer", "staff/claims", {staff: true}));
    const claim = (claims.claims || []).find((c) => c.patientId === "CR-1001");
    expect(claim && claim.status, "no claim at insurer", {status: 200, text: JSON.stringify(res).slice(0, 300)});
    ctx.claim = claim.claimCode || claim.code;
  });
  await step("g3", "insurer asks patient → registry thread → reply with file → claim re-decided", async () => {
    ok(await call("POST", "insurer", `staff/claims/${ctx.claim}/doc-requests`, {staff: true, body: {askParty: "patient", text: "Please send the referral letter."}}));
    const thread = await until(async () => {
      const r = ok(await call("GET", "registry", "me/threads", {token: ctx.tok}));
      return {found: (r.threads || []).some((t) => t.partyKey === "insurer" && /referral letter/i.test(JSON.stringify(t.messages))), r};
    });
    expect(thread.found, "no thread at registry", {status: 200, text: JSON.stringify(thread.r).slice(0, 300)});
    // Answer every open insurer thread (the insurer may also have asked by itself for a visit note).
    for (const t of thread.r.threads.filter((x) => x.partyKey === "insurer" && x.status === "open")) {
      const up = ok(await call("POST", "registry", "me/documents", {token: ctx.tok, body: {title: "Visit note and referral letter", mime: "application/pdf", dataBase64: PDF}}));
      const reply = ok(await call("POST", "registry", `me/threads/${t.id}/reply`, {token: ctx.tok, body: {body: "Here it is.", documentId: up.document.id}}));
      expect(reply.forwarded === true, "reply not forwarded", {status: 200, text: JSON.stringify(reply)});
    }
    const claims = ok(await call("GET", "insurer", "staff/claims", {staff: true}));
    const claim = (claims.claims || []).find((c) => (c.claimCode || c.code) === ctx.claim);
    const dr = (claim?.docRequests || []).find((d) => d.askParty === "patient");
    expect(dr && dr.status === "answered" && !/needs|held|received/.test(claim.status), "claim not re-decided", {status: 200, text: JSON.stringify(claim).slice(0, 400)});
  });
  await step("g4", "insurer asks clinic → clinic staff threads → reply", async () => {
    ok(await call("POST", "insurer", `staff/claims/${ctx.claim}/doc-requests`, {staff: true, body: {askParty: "provider", partyKey: "clinic", text: "Please send the visit note."}}));
    const thread = await until(async () => {
      const r = await call("GET", "clinic", "staff/threads", {staff: true});
      return {found: (r.json?.threads || []).find((t) => t.status === "open" || !t.replies), r};
    });
    expect(thread.found, "no thread at clinic", thread.r);
    const reply = ok(await call("POST", "clinic", `staff/threads/${thread.found.id}/reply`, {staff: true, body: {body: "Visit note attached.", document: {title: "note.pdf", mime: "application/pdf", dataBase64: PDF}}}));
    const claims = ok(await call("GET", "insurer", "staff/claims", {staff: true}));
    const claim = (claims.claims || []).find((c) => (c.claimCode || c.code) === ctx.claim);
    const dr = (claim?.docRequests || []).find((d) => d.askParty === "provider");
    expect(dr && dr.status === "answered", "provider reply not at insurer", {status: 200, text: JSON.stringify(reply).slice(0, 200) + JSON.stringify(claim?.docRequests)});
  });

  // ---- h. blood ---------------------------------------------------------------------------
  await step("h1", "clinic blood request → donors request exists", async () => {
    const res = ok(await call("POST", "clinic", docPath("blood-requests"), {doctor: ctx.doc, body: {bloodGroup: "AB-", component: "red_cells", units: 2, urgency: "emergency"}}));
    const code = res.bloodRequest?.code;
    const found = await until(async () => {
      const r = await call("GET", "donors", "staff/requests", {staff: true});
      return {found: JSON.stringify(r.json || {}).includes(code), r};
    });
    expect(found.found, `${code} not at donors (delivery ${JSON.stringify(res.delivery)})`, {status: found.r?.status, text: String(found.r?.text).slice(0, 300)});
  });
  await step("h2", "hospital reserves units at the blood centre", async () => {
    const state = ok(await call("GET", "bloodbank", "state"));
    const res = ok(await call("POST", "bloodbank", "reservations", {body: {hospitalId: "alderbrook-general", requestReference: `REF-${randomBytes(3).toString("hex").toUpperCase()}`,
      recipientGroup: "AB-", unitGroup: "O-", component: "red_cells", units: 1, urgency: "urgent", expectedVersion: state.version}}));
    expect(res.code || res.reservation?.code, "no reservation code", {status: 201, text: JSON.stringify(res)});
  });

  // ---- j. negatives -----------------------------------------------------------------------
  await step("j1", "negative: forged signature to registry inbox → 401", async () => {
    const body = JSON.stringify({type: "notify", patientId: "CR-1001", kind: "info", title: "Forged"});
    const res = await call("POST", "registry", "notifications/inbox", {body, origin: null, headers: {"x-carerelay-provider": "clinic", "x-carerelay-signature": forgedSignature(body, "provider-clinic-2026-11")}});
    expect(res.status === 401, "forged message not refused with 401", res);
  });
  await step("j3", "negative: upload with .exe mime refused", async () => {
    const res = await call("POST", "registry", "me/documents", {token: ctx.tok, body: {title: "setup.exe", mime: "application/x-msdownload", dataBase64: Buffer.from("MZ\x90\x00 fake").toString("base64")}});
    expect(res.status >= 400 && res.status < 500, "exe upload accepted", res);
  });
  await step("j4", "negative: holds from a foreign origin refused (preflight) + bad REF refused", async () => {
    for (const site of ["clinic", "hospital", "lab", "pharmacy-oakfield"]) {
      const pre = await fetch(`${BASE}/${site}/api/holds`, {method: "OPTIONS", headers: {origin: "https://evil.example", "access-control-request-method": "POST", "access-control-request-headers": "content-type"}});
      expect(pre.status === 403 || !pre.headers.get("access-control-allow-origin"), `${site} preflight allowed a foreign origin`, {status: pre.status, text: await pre.text()});
    }
    const bad = await call("POST", "clinic", "holds", {body: {slotId: ctx.clinicSlots?.[2]?.slotId || "x", date: ctx.clinicDate, ref: "not-a-ref"}});
    expect(bad.status === 422 || bad.status === 400 || bad.status === 403, "bad REF accepted", bad);
  });

  // ---- i. guardian (needs the full demo) --------------------------------------------------
  await step("i0", "demo/load on all sites", () => demoAll("load"));
  await step("i1", "guardian CR-1003 reads CR-1004's records", async () => {
    const tok = await login("CR-1003", "demo-rossi");
    const res = ok(await call("GET", "registry", "me/records?patient=CR-1004", {token: tok}));
    const prof = ok(await call("GET", "registry", "me/profile?patient=CR-1004", {token: tok}));
    expect(res.patientId === "CR-1004" && res.records.length && prof.patient?.id === "CR-1004", "dependant not readable", {status: 200, text: JSON.stringify(res).slice(0, 200)});
  });
  await step("i2", "CR-1002 cannot read CR-1001's records (403)", async () => {
    const tok = await login("CR-1002", "demo-lee");
    const res = await call("GET", "registry", "me/records?patient=CR-1001", {token: tok});
    expect(res.status === 403, "not 403", res);
    const prof = await call("GET", "registry", "me/profile?patient=CR-1001", {token: tok});
    expect(prof.status === 403, "profile not 403", prof);
  });

  await step("z", "demo/clear on all sites (leave empty)", () => demoAll("clear"));

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} steps passed${failed.length ? `; failed: ${failed.map((r) => r.id).join(", ")}` : ""}`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error("Runner crashed:", error);
  process.exit(2);
});
