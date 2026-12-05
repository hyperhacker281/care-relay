import { HospitalData } from "../../js/hospital-data.js";
import { HospitalRules } from "../../js/hospital-rules.js";
import { HospitalV2 } from "../../js/hospital-v2.js";
import { newCode } from "./codes.js";
import { Formulary } from "./formulary.js";
import { Pins } from "./pins.js";

/**
 * The hospital's doctors' portal (mirrors the clinic's): sign-in with X-Doctor-Id and
 * X-Doctor-Pin, the day's list, what the patient shared (only through an approved grant,
 * read from the registry with a signed GET), versioned visit notes, lab orders (the
 * doctor books Clearpath, which asks for consent, or the patient arranges it),
 * prescriptions, the invoice (completes the visit; bill to the claim basket) and blood
 * requests. Every record is pushed, signed, to the patient's profile at the registry.
 *
 * Every answer is {status, body}.
 */
export class HospitalDoctorService {
  static TEXT = (value, max, min = 1) => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;



  /** :param base: The HospitalService (repo, outbox, v2, now, complete, bloodRequest). */
  constructor(base, doctorPins = HospitalV2.DEMO_PINS) {
    this.doctorPins = doctorPins;
    this.pinHashes = new Map();
    this.base = base;
    this.repo = base.repo;
    this.outbox = base.outbox;
  }

  static ok(body, status = 200) {
    return {status, body: {ok: true, ...body}};
  }

  static refuse(status, reason, field = undefined) {
    return {status, body: field ? {ok: false, reason, field} : {ok: false, reason}};
  }

  static unknown(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return HospitalDoctorService.refuse(422, "Send a JSON object.");
    }
    const extra = Object.keys(body).find((key) => !allowed.includes(key));
    return extra === undefined ? null : HospitalDoctorService.refuse(422, `Unknown field: ${extra.slice(0, 40)}.`, extra.slice(0, 40));
  }

  now() {
    return this.base.now();
  }

  /** GET doctor/formulary (also staff/formulary): the medicines a doctor may prescribe, with every allowed choice. */
  formulary() {
    return HospitalDoctorService.ok({formulary: Formulary.catalog()});
  }

  /** :return: The doctor for this id and PIN, or null. */
  signIn(id, pin) {
    const doctor = typeof id === "string" ? HospitalV2.doctor(id) : null;
    const configuredPin = doctor && this.doctorPins[doctor.id];
    if (typeof configuredPin === "string" && !this.pinHashes.has(doctor.id)) {
      this.pinHashes.set(doctor.id, Pins.hash(configuredPin));
    }
    const good = Pins.check(typeof pin === "string" ? pin.slice(0, 32) : "", doctor ? this.pinHashes.get(doctor.id) : null);
    return good && doctor ? doctor : null;
  }

  static view(row, grantCode) {
    return {code: row.id, date: row.date, time: row.time, patientId: row.patientId, doctorId: row.specialistId, departmentId: row.departmentId, status: row.status, grantCode: grantCode || null};
  }

  async grantOf(id) {
    const extra = (await this.repo.v2Rows("extras", {appointmentId: id}))[0];
    return extra ? extra.grantCode : null;
  }

  me(doctor) {
    return HospitalDoctorService.ok({doctor: HospitalV2.doctorView(doctor)});
  }

  async today(doctor, query) {
    const date = query.get("date") || HospitalRules.today(this.now()).date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return HospitalDoctorService.refuse(422, "Give the date as YYYY-MM-DD.", "date");
    }
    const rows = (await this.repo.staffOverview()).appointments.filter((row) => row.specialistId === doctor.id && row.date === date);
    const appointments = [];
    for (const row of rows) {
      appointments.push(HospitalDoctorService.view(row, await this.grantOf(row.id)));
    }
    return HospitalDoctorService.ok({date, doctor: HospitalV2.doctorView(doctor), appointments});
  }

  async mine(doctor, id) {
    const appt = await this.repo.appointment(id);
    return appt && appt.specialistId === doctor.id ? appt : null;
  }

  /** Read what the patient shared through the grant, with a signed GET to the registry. */
  async shared(grantCode) {
    if (!grantCode) {
      return {status: "none", reason: "The patient has not shared anything for this appointment yet."};
    }
    if (!this.outbox.signer) {
      return {status: "unavailable", reason: "The hospital's signing key is not configured, so the registry cannot be asked."};
    }
    const path = `/registry/api/grants/${grantCode}/data`;
    const signature = this.outbox.signer.sign(JSON.stringify({method: "GET", path, iat: Math.floor(this.now().getTime() / 1000)}));
    try {
      const response = await this.outbox.fetchFn(`${new URL(this.outbox.urls.record_push).origin}${path}`, {
        headers: {accept: "application/json", "x-carerelay-signature": signature, "x-carerelay-provider": "hospital"}, signal: AbortSignal.timeout(8000),
      });
      const answer = await response.json().catch(() => null);
      if (response.ok && answer && answer.ok) {
        return {status: "approved", grant: answer.grant, items: answer.items || [], records: answer.records || []};
      }
      if (response.status === 403 || response.status === 404) {
        return {status: "not_shared", reason: (answer && typeof answer.reason === "string" ? answer.reason : "The patient has not approved sharing.").slice(0, 200)};
      }
      return {status: "unavailable", reason: `The registry answered ${response.status}.`};
    } catch (error) {
      return {status: "unavailable", reason: "The registry could not be reached."};
    }
  }

  async records(id) {
    const rows = (await this.repo.v2Rows("doctorRecords", {appointmentId: id})).map((row) => ({...JSON.parse(row.payload), code: row.code, kind: row.kind, version: row.version}));
    const of = (kind) => rows.filter((row) => row.kind === kind);
    const visit = (await this.repo.v2Rows("visits", {appointmentId: id}))[0];
    return {notes: of("note").sort((a, b) => b.version - a.version), labOrders: of("lab"), prescriptions: of("rx"), bloodRequests: of("blood"),
      invoice: visit ? {code: visit.invoiceCode, totalCents: visit.totalCents} : null};
  }

  async open(doctor, id) {
    const appt = await this.mine(doctor, id);
    if (!appt) {
      return HospitalDoctorService.refuse(404, "None of your appointments has that code.");
    }
    const grantCode = await this.grantOf(id);
    return HospitalDoctorService.ok({appointment: HospitalDoctorService.view(appt, grantCode), shared: await this.shared(grantCode), ...await this.records(id)});
  }

  push(patientId, ref, version, kind, title, summary) {
    return this.base.v2.message("record_push", `${ref}@${version}`, {type: "record.push", patientId, issuerRef: ref, version, kind, title: title.slice(0, 120), summary, notify: true});
  }

  async store(appt, doctor, kind, code, version, payload, messages) {
    const row = await this.repo.v2Insert("doctorRecords", {code, appointmentId: appt.id, doctorId: doctor.id, kind, version, payload: JSON.stringify(payload), createdAt: this.now().toISOString()});
    if (!row) {
      return null;
    }
    return this.base.v2.send(messages);
  }

  /** POST note|lab-orders|prescriptions|invoice|blood-requests for one appointment. */
  async act(doctor, id, what, body) {
    const appt = await this.mine(doctor, id);
    if (!appt) {
      return HospitalDoctorService.refuse(404, "None of your appointments has that code.");
    }
    return this[{"note": "note", "lab-orders": "labOrder", "prescriptions": "prescribe", "invoice": "invoice", "blood-requests": "blood"}[what]](doctor, appt, body ?? {});
  }

  async note(doctor, appt, body) {
    const bad = HospitalDoctorService.unknown(body, ["summary", "diagnosis"]);
    if (bad) {
      return bad;
    }
    if (!HospitalDoctorService.TEXT(body.summary, 2000, 2)) {
      return HospitalDoctorService.refuse(422, "The visit note is text of 2 to 2000 characters.", "summary");
    }
    if (body.diagnosis !== undefined && !HospitalDoctorService.TEXT(body.diagnosis, 300, 0)) {
      return HospitalDoctorService.refuse(422, "The diagnosis is text up to 300 characters.", "diagnosis");
    }
    const version = (await this.records(appt.id)).notes.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    const note = {summary: body.summary.trim(), diagnosis: (body.diagnosis || "").trim()};
    const department = HospitalData.DEPARTMENTS.find((item) => item.id === appt.departmentId);
    const message = this.push(appt.patientId, `${appt.id}-NOTE`, version, "visit_note", `Visit note: ${department ? department.name : ""}, ${doctor.name}`,
      {date: appt.date, doctor: doctor.name, speciality: department ? department.name : appt.departmentId, summary: note.summary, diagnosis: note.diagnosis || null});
    const delivery = await this.store(appt, doctor, "note", `${appt.id}-NOTE-${version}`, version, note, [message]);
    return delivery ? HospitalDoctorService.ok({note: {version, ...note}, delivery}, 201) : HospitalDoctorService.refuse(409, "That version was just written. Open the appointment again.");
  }

  async labOrder(doctor, appt, body) {
    const bad = HospitalDoctorService.unknown(body, ["tests", "note", "mode"]);
    if (bad) {
      return bad;
    }
    const tests = body.tests;
    if (!Array.isArray(tests) || !tests.length || tests.length > 4 || new Set(tests).size !== tests.length || tests.some((test) => !Object.hasOwn(HospitalV2.LAB_TESTS, test))) {
      return HospitalDoctorService.refuse(422, `tests is a list of: ${Object.keys(HospitalV2.LAB_TESTS).join(", ")}.`, "tests");
    }
    if (body.note !== undefined && !HospitalDoctorService.TEXT(body.note, 300, 0)) {
      return HospitalDoctorService.refuse(422, "The clinical note is text up to 300 characters.", "note");
    }
    if (!["doctor_booked", "patient_arranges"].includes(body.mode)) {
      return HospitalDoctorService.refuse(422, "mode is doctor_booked or patient_arranges.", "mode");
    }
    const code = newCode("AGH-LAB-", 6);
    const order = {tests: [...tests], note: (body.note || "").trim(), mode: body.mode, labBookingRef: body.mode === "doctor_booked" ? newCode("CPB-", 6) : null};
    const names = tests.map((test) => HospitalV2.LAB_TESTS[test]);
    const messages = [this.push(appt.patientId, code, 1, "lab_order", `Lab order: ${names.join(", ")}`, {
      tests: tests.map((test) => ({code: test, name: HospitalV2.LAB_TESTS[test]})), note: order.note || null, mode: order.mode, lab: "Clearpath Diagnostics", orderedBy: doctor.name,
      date: HospitalRules.today(this.now()).date,
      nextStep: order.mode === "doctor_booked" ? "Your doctor booked Clearpath Diagnostics for you. Approve the lab's share request in your hub to confirm the visit." : "Book a Clearpath Diagnostics visit yourself, or ask the assistant in your hub.",
    })];
    if (order.labBookingRef) {
      // Clearpath holds a slot and asks the registry for the patient's consent itself.
      messages.push(this.base.v2.message("lab_order", code, {type: "lab.booking", bookingCode: order.labBookingRef, orderCode: code, provider: "hospital", providerName: HospitalData.NAME,
        patientId: appt.patientId, tests: [...tests], clinicalNote: order.note, orderedBy: {id: doctor.id, name: doctor.name, role: "doctor"}, sentAt: this.now().toISOString()}));
    }
    const delivery = await this.store(appt, doctor, "lab", code, 1, order, messages);
    return HospitalDoctorService.ok({labOrder: {code, ...order, labKey: order.labBookingRef ? "lab" : null}, delivery}, 201);
  }

  /**
   * POST prescriptions: items are 1 to 6 {medicine, strength, form, doseCode, unitsPerDose, days, note?},
   * every value chosen from the formulary (GET doctor/formulary); the server computes qty and the
   * dosage text, and refuses free-text dosage or qty with a 422 naming the field.
   */
  async prescribe(doctor, appt, body) {
    const bad = HospitalDoctorService.unknown(body, ["items", "validDays", "suggestedPharmacy"]);
    if (bad) {
      return bad;
    }
    const lines = Formulary.resolveAll(body.items);
    if (!lines.ok) {
      return HospitalDoctorService.refuse(422, lines.reason, lines.field);
    }
    const days = body.validDays ?? 28;
    if (!Number.isInteger(days) || days < 1 || days > 180) {
      return HospitalDoctorService.refuse(422, "validDays is a whole number from 1 to 180.", "validDays");
    }
    if (body.suggestedPharmacy !== undefined && body.suggestedPharmacy !== null && !Object.hasOwn(HospitalV2.PHARMACIES, body.suggestedPharmacy)) {
      return HospitalDoctorService.refuse(422, `suggestedPharmacy is one of: ${Object.keys(HospitalV2.PHARMACIES).join(", ")}.`, "suggestedPharmacy");
    }
    const code = newCode("AGH-RX-", 6);
    const rx = {items: lines.medicines.map((line) => ({medicine: line.name, strength: line.strength, form: line.form, qty: line.quantity, dosage: line.dosage})),
      validUntil: HospitalRules.addDays(HospitalRules.today(this.now()).date, days), suggestedPharmacy: body.suggestedPharmacy || null, status: "issued"};
    const message = this.push(appt.patientId, code, 1, "prescription", `Prescription: ${rx.items.map((m) => `${m.medicine} ${m.strength}`).join(", ")}`, {
      items: rx.items, validUntil: rx.validUntil, prescriber: doctor.name, suggestedPharmacy: rx.suggestedPharmacy,
      suggestedPharmacyName: rx.suggestedPharmacy ? HospitalV2.PHARMACIES[rx.suggestedPharmacy] : null, howToSend: "Choose a pharmacy in your hub.",
    });
    const delivery = await this.store(appt, doctor, "rx", code, 1, rx, [message]);
    return HospitalDoctorService.ok({prescription: {code, version: 1, ...rx}, delivery}, 201);
  }

  /** The invoice completes the visit: the latest note goes with it, the bill to the claim basket. */
  async invoice(doctor, appt, body) {
    const bad = HospitalDoctorService.unknown(body, []);
    if (bad) {
      return bad;
    }
    const latest = (await this.records(appt.id)).notes[0];
    const done = await this.base.complete(appt.id, latest ? {summary: latest.summary.slice(0, 600), diagnosis: latest.diagnosis.slice(0, 200)} : {});
    if (done.status !== 200) {
      return done;
    }
    return HospitalDoctorService.ok({invoice: done.body.invoice, record: done.body.record, appointment: {code: appt.id, status: "completed"}, delivery: done.body.delivery}, 201);
  }

  async blood(doctor, appt, body) {
    const bad = HospitalDoctorService.unknown(body, ["bloodGroup", "component", "units", "urgency"]);
    if (bad) {
      return bad;
    }
    const done = await this.base.bloodRequest(body);
    if (done.status !== 201) {
      return done;
    }
    const request = done.body.request;
    await this.repo.v2Insert("doctorRecords", {code: request.ref || request.code, appointmentId: appt.id, doctorId: doctor.id, kind: "blood", version: 1,
      payload: JSON.stringify({bloodGroup: body.bloodGroup, component: body.component, units: body.units, urgency: body.urgency}), createdAt: this.now().toISOString()});
    return HospitalDoctorService.ok({bloodRequest: request}, 201);
  }
}
