import { ClinicData } from "../../js/clinic-data.js";
import { ClinicRules } from "../../js/clinic-rules.js";
import { ClinicV2 } from "../../js/clinic-v2.js";
import { newCode } from "./codes.js";
import { Formulary } from "./formulary.js";
import { TinyPdf } from "./pdf.js";
import { Pins } from "./pins.js";

/**
 * CareRelay v2 at the clinic (docs/care-v2.md §6 step 2): search by condition, stored
 * slots, booking with a share grant, and the doctor portal (consent-gated view, visit
 * notes, lab orders, prescriptions chosen from the formulary, referrals, invoices, blood requests). Every record the
 * clinic writes is pushed, signed, to the patient's profile copy at the registry; every
 * bill goes to the patient's claim basket there, never straight to the insurer.
 *
 * Every answer is {status, body}.
 */
export class ClinicV2Service {
  static LIVE = "live data from the clinic's server";

  static TEXT = (value, max, min = 1) => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;

  /**
   * :param base: The ClinicService (repo, outbox, apiHost, now, message, deliverSoon,
   *   allowedPatients).
   */
  constructor(base) {
    this.base = base;
    this.repo = base.repo;
    this.outbox = base.outbox;
    this.slotsReadyFor = null;
  }

  static ok(body, status = 200) {
    return {status: status, body: {ok: true, ...body}};
  }

  static refuse(status, reason, field = undefined) {
    return {status: status, body: field ? {ok: false, reason, field} : {ok: false, reason}};
  }

  static unknown(body, allowed) {
    const extra = Object.keys(body).find((key) => !allowed.includes(key));
    return extra === undefined ? null : ClinicV2Service.refuse(422, `Unknown field: ${extra.slice(0, 40)}.`, extra.slice(0, 40));
  }

  now() {
    return this.base.now();
  }

  today() {
    return this.now().toISOString().slice(0, 10);
  }

  /**
   * Keep three weeks of slots stored, once a day. With demo (demo/load), also book the
   * demo's appointments on an empty appointments table.
   *
   * :param demo: True to seed the demo appointments.
   */
  async ensureSlots(demo = false) {
    const today = this.today();
    if (demo || this.slotsReadyFor !== today) {
      const slots = ClinicV2.generate(today);
      await this.repo.ensureSlots(slots, demo ? ClinicV2.seedAppointments(slots, today) : []);
      this.slotsReadyFor = today;
    }
  }

  /** :return: Free slots from now (or from `from`) to the end of `to` (dates). */
  async open(fromDate, toDate) {
    await this.ensureSlots();
    const nowIso = this.now().toISOString();
    const from = `${fromDate}T00:00:00.000Z` > nowIso ? `${fromDate}T00:00:00.000Z` : nowIso;
    const held = await this.repo.activeHolds(nowIso);
    return (await this.repo.openSlots(from, `${toDate}T23:59:59.999Z`)).filter((slot) => slot.startsAt > nowIso && !held.has(slot.id));
  }

  // ---- public ---------------------------------------------------------------------------

  async catalog() {
    return {status: 200, body: ClinicV2.catalog(ClinicV2Service.LIVE)};
  }

  async find(query) {
    const answer = ClinicV2.findCare(query.get("condition") || "", ClinicV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  static args(query) {
    const args = {};
    for (const [key, name] of [["doctorId", "doctor"], ["speciality", "speciality"], ["date", "date"], ["time", "time"]]) {
      if (query.get(name)) {
        args[key] = query.get(name).trim();
      }
    }
    if (query.get("count")) {
      args.count = Number(query.get("count"));
    }
    return args;
  }

  async earliest(query) {
    const last = ClinicRules.addDays(this.today(), ClinicV2.WINDOW_DAYS - 1);
    const answer = ClinicV2.earliest(await this.open(this.today(), last), ClinicV2Service.args(query), ClinicV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  async day(query, check = false) {
    const args = ClinicV2Service.args(query);
    const bad = ClinicV2.checkDate(args.date, this.now());
    if (bad) {
      return {status: 422, body: bad};
    }
    const open = await this.open(args.date, args.date);
    const answer = check ? ClinicV2.checkTime(open, args, ClinicV2Service.LIVE) : ClinicV2.onDate(open, args, ClinicV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  // ---- patient (CareID) -----------------------------------------------------------------

  /** :return: An appointment as the patient or doctor sees it. */
  static view(appt) {
    const doctor = ClinicV2.doctor(appt.doctorId);
    const speciality = doctor ? ClinicV2.speciality(doctor.speciality) : null;
    return {
      code: appt.code, patientId: appt.patientId, slotId: appt.slotId, date: appt.startsAt.slice(0, 10), time: appt.startsAt.slice(11, 16),
      mode: appt.mode, doctorId: appt.doctorId, doctor: doctor ? doctor.name : appt.doctorId, speciality: doctor ? doctor.speciality : null,
      specialityName: speciality ? speciality.name : "", reason: appt.reason, status: appt.status, grantCode: appt.grantCode, bookedBy: appt.bookedBy,
    };
  }

  async book(identity, body) {
    const bad = ClinicV2Service.unknown(body, ["slotId", "reason", "patientId", "ref"]);
    if (bad) {
      return bad;
    }
    const patientId = body.patientId ?? identity.sub;
    if (typeof patientId !== "string" || !(await this.base.allowedPatients(identity)).includes(patientId)) {
      return ClinicV2Service.refuse(403, "You can book only for yourself or a child you are the guardian of.", "patientId");
    }
    if (!(await this.repo.patient(patientId))) {
      return ClinicV2Service.refuse(422, "This patient is not registered at the clinic. Call the clinic to register.", "patientId");
    }
    if (body.reason !== undefined && !ClinicV2Service.TEXT(body.reason, 160, 0)) {
      return ClinicV2Service.refuse(422, "The reason is text up to 160 characters.", "reason");
    }
    await this.ensureSlots();
    const slot = typeof body.slotId === "string" && ClinicRules.SLOT_ID.test(body.slotId) ? await this.repo.slot(body.slotId) : null;
    if (!slot) {
      return ClinicV2Service.refuse(422, "No slot has that id. Find free slots first.", "slotId");
    }
    if (slot.startsAt <= this.now().toISOString()) {
      return ClinicV2Service.refuse(422, "That slot has already started. Pick a later one.", "slotId");
    }
    // Agent mesh: a slot a verified partner holds is booked only with the hold's REF code.
    const heldFor = await this.repo.holdRef(slot.id, this.now().toISOString());
    if (heldFor && body.ref !== heldFor) {
      return ClinicV2Service.refuse(409, "That slot is on hold for a referral. Book it with the REF code you were given, or pick another.", "ref");
    }
    const appt = {code: newCode("APT-", 6), slotId: slot.id, patientId, doctorId: slot.doctorId, reason: (body.reason || "").trim(), status: "booked", grantCode: null, bookedBy: "patient"};
    const stored = await this.repo.bookSlot(appt);
    if (!stored.ok) {
      return ClinicV2Service.refuse(409, "That slot has just been taken. Pick another one.", "slotId");
    }
    if (heldFor) {
      await this.repo.releaseHold(slot.id);
    }
    const speciality = ClinicV2.speciality(ClinicV2.doctor(slot.doctorId).speciality);
    const saved = await this.repo.appointment(appt.code);
    return ClinicV2Service.ok({
      appointment: ClinicV2Service.view(saved),
      needs: [...speciality.needs],
      share: {granteeKey: "clinic", purpose: `${speciality.name} appointment on ${saved.startsAt.slice(0, 10)} ${saved.startsAt.slice(11, 16)}`, appointmentRef: appt.code},
    }, 201);
  }

  async own(identity, code) {
    const appt = /^APT-[A-Z0-9]{4,8}$/.test(code) ? await this.repo.appointment(code) : null;
    if (!appt || !(await this.base.allowedPatients(identity)).includes(appt.patientId)) {
      return {answer: ClinicV2Service.refuse(404, "You have no appointment with that code.")};
    }
    return {appt};
  }

  async setGrant(identity, code, body) {
    const bad = ClinicV2Service.unknown(body, ["grantCode"]);
    if (bad) {
      return bad;
    }
    if (typeof body.grantCode !== "string" || !/^GR-[A-Z0-9]{4,8}$/.test(body.grantCode)) {
      return ClinicV2Service.refuse(422, "grantCode is the share grant's code from the registry, such as GR-7K2Q9M.", "grantCode");
    }
    const found = await this.own(identity, code);
    if (found.answer) {
      return found.answer;
    }
    if (found.appt.status !== "booked") {
      return ClinicV2Service.refuse(409, `This appointment is ${found.appt.status}.`);
    }
    await this.repo.updateAppointment(code, {grantCode: body.grantCode});
    return ClinicV2Service.ok({appointment: ClinicV2Service.view(await this.repo.appointment(code))});
  }

  async cancel(identity, code) {
    const found = await this.own(identity, code);
    if (found.answer) {
      return found.answer;
    }
    if (found.appt.status !== "booked") {
      return ClinicV2Service.refuse(409, `This appointment is ${found.appt.status}, not booked.`);
    }
    if (found.appt.startsAt <= this.now().toISOString()) {
      return ClinicV2Service.refuse(409, "This appointment has already started; call the clinic.");
    }
    const done = await this.repo.cancelAppointment(code);
    if (!done.ok) {
      return ClinicV2Service.refuse(409, "This appointment is no longer booked.");
    }
    return ClinicV2Service.ok({appointment: ClinicV2Service.view(await this.repo.appointment(code))});
  }

  async mine(identity) {
    const ids = await this.base.allowedPatients(identity);
    return ClinicV2Service.ok({patientIds: ids, appointments: (await this.repo.appointmentsFor(ids)).map(ClinicV2Service.view)});
  }

  // ---- doctor portal ---------------------------------------------------------------------

  /**
   * :param id: X-Doctor-Id.
   * :param pin: X-Doctor-Pin.
   * :return: A promise of the doctor, or null.
   */
  async signIn(id, pin) {
    const doctor = typeof id === "string" ? ClinicV2.doctor(id) : null;
    const stored = doctor ? await this.repo.doctorPinHash(doctor.id) : null;
    const good = Pins.check(typeof pin === "string" ? pin.slice(0, 32) : "", stored);
    return good && doctor ? doctor : null;
  }

  async doctorMe(doctor) {
    return ClinicV2Service.ok({doctor: ClinicV2.doctorView(doctor)});
  }

  async doctorToday(doctor, query) {
    const date = query.get("date") || this.today();
    if (!ClinicRules.isDate(date)) {
      return ClinicV2Service.refuse(422, "Give the date as YYYY-MM-DD.", "date");
    }
    await this.ensureSlots();
    const rows = await this.repo.appointmentsForDoctor(doctor.id, date);
    const names = new Map();
    for (const row of rows) {
      if (!names.has(row.patientId)) {
        names.set(row.patientId, (await this.repo.patient(row.patientId))?.name || "");
      }
    }
    return ClinicV2Service.ok({date, doctor: ClinicV2.doctorView(doctor), appointments: rows.map((row) => ({...ClinicV2Service.view(row), patientName: names.get(row.patientId)}))});
  }

  async mineForDoctor(doctor, code) {
    const appt = /^APT-[A-Z0-9]{4,8}$/.test(code) ? await this.repo.appointment(code) : null;
    if (!appt || appt.doctorId !== doctor.id) {
      return {answer: ClinicV2Service.refuse(404, "None of your appointments has that code.")};
    }
    return {appt};
  }

  /**
   * Read what the patient shared for this appointment, from the registry, with a signed
   * GET. Nothing without an approved grant.
   *
   * :param grantCode: The appointment's grant code, or null.
   * :return: A promise of {status, reason?, items?, records?}.
   */
  async shared(grantCode) {
    if (!grantCode) {
      return {status: "none", reason: "The patient has not shared anything for this appointment yet."};
    }
    const signer = this.outbox.signer;
    if (!signer) {
      return {status: "unavailable", reason: "The clinic's signing key is not configured, so the registry cannot be asked."};
    }
    const path = `/registry/api/grants/${grantCode}/data`;
    const signature = signer.sign(JSON.stringify({method: "GET", path, iat: Math.floor(this.now().getTime() / 1000)}));
    try {
      const response = await this.outbox.fetchFn(`${this.base.apiHost}${path}`, {
        headers: {accept: "application/json", "x-carerelay-signature": signature, "x-carerelay-provider": "clinic"},
        signal: AbortSignal.timeout(8000),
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

  async openAppointment(doctor, code) {
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const patient = await this.repo.patient(found.appt.patientId);
    const records = await this.repo.v2Records(code);
    return ClinicV2Service.ok({
      appointment: {...ClinicV2Service.view(found.appt), patientName: patient ? patient.name : ""},
      shared: await this.shared(found.appt.grantCode),
      ...records,
      invoice: records.invoice ? {...records.invoice, pdf: undefined} : null,
    });
  }

  /** A record.push message (and its outbox row). */
  push(patientId, issuerRef, version, kind, title, summary, document = undefined) {
    const body = {type: "record.push", patientId, issuerRef, version, kind, title: title.slice(0, 120), summary, notify: true};
    if (document) {
      body.document = document;
    }
    return this.base.message("record_push", `${issuerRef}@${version}`, "registry", body);
  }

  /** Store the change with its messages, then try to deliver them in order. */
  async write(kind, row, messages) {
    const stored = await this.repo.addV2(kind, row, messages);
    if (!stored.ok) {
      return stored;
    }
    const deliveries = [];
    const run = (async () => {
      for (const message of stored.messages) {
        deliveries.push(await this.base.deliverSoon(message));
      }
    })();
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 6000).unref())]);
    return {ok: true, delivery: stored.messages.map((message, i) => ({kind: message.kind, ref: message.ref, status: deliveries[i] || "queued"}))};
  }

  async note(doctor, code, body) {
    const bad = ClinicV2Service.unknown(body, ["summary", "diagnosis"]);
    if (bad) {
      return bad;
    }
    if (!ClinicV2Service.TEXT(body.summary, 2000, 2)) {
      return ClinicV2Service.refuse(422, "The visit note is text of 2 to 2000 characters.", "summary");
    }
    if (body.diagnosis !== undefined && !ClinicV2Service.TEXT(body.diagnosis, 300, 0)) {
      return ClinicV2Service.refuse(422, "The diagnosis is text up to 300 characters.", "diagnosis");
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const appt = found.appt;
    const notes = (await this.repo.v2Records(code)).notes;
    const version = notes.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    const note = {appointmentCode: code, doctorId: doctor.id, summary: body.summary.trim(), diagnosis: (body.diagnosis || "").trim(), version, pushedAt: this.now().toISOString()};
    const speciality = ClinicV2.speciality(doctor.speciality);
    const message = this.push(appt.patientId, `${code}-NOTE`, version, "visit_note", `Visit note: ${speciality.name}, ${doctor.name}`,
      {date: appt.startsAt.slice(0, 10), doctor: doctor.name, speciality: speciality.name, summary: note.summary, diagnosis: note.diagnosis || null});
    const done = await this.write("note", note, [message]);
    return done.ok ? ClinicV2Service.ok({note: {version, summary: note.summary, diagnosis: note.diagnosis}, delivery: done.delivery}, 201) : ClinicV2Service.refuse(409, "That version was just written. Open the appointment again.");
  }

  /**
   * Book a Clearpath visit for the patient (lab v2): a signed lab.booking to the lab's
   * bookings/inbox, stored in the outbox with the order (kind lab_order, the receiver's URL
   * on the message). The lab holds the earliest suitable slot as awaiting_patient and asks
   * the registry for the patient's consent; when the patient approves in the hub, the hub
   * gives the lab the grant code and the visit is booked.
   *
   * :return: {ref, message}: the proposed lab booking code and the message to store.
   */
  bookAtLab(order, doctor) {
    const ref = newCode("CPB-", 6);
    const message = this.base.message("lab_order", order.code, "lab", {
      type: "lab.booking", bookingCode: ref, orderCode: order.code, provider: "clinic", providerName: ClinicData.FACTS.name, patientId: order.patientId,
      tests: [...order.tests], clinicalNote: order.clinicalNote, orderedBy: {id: doctor.id, name: doctor.name, role: doctor.role}, sentAt: this.now().toISOString(),
    });
    message.url = `${this.base.apiHost}/lab/api/bookings/inbox`;
    return {ref, message};
  }

  async labOrder(doctor, code, body) {
    const bad = ClinicV2Service.unknown(body, ["tests", "note", "mode"]);
    if (bad) {
      return bad;
    }
    if (!Array.isArray(body.tests) || !body.tests.length || body.tests.length > 4 || new Set(body.tests).size !== body.tests.length || body.tests.some((test) => !Object.hasOwn(ClinicData.LAB_TESTS, test))) {
      return ClinicV2Service.refuse(422, `tests is a list of: ${Object.keys(ClinicData.LAB_TESTS).join(", ")}.`, "tests");
    }
    if (body.note !== undefined && !ClinicV2Service.TEXT(body.note, 300, 0)) {
      return ClinicV2Service.refuse(422, "The clinical note is text up to 300 characters.", "note");
    }
    if (!["doctor_booked", "patient_arranges"].includes(body.mode)) {
      return ClinicV2Service.refuse(422, "mode is doctor_booked or patient_arranges.", "mode");
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const appt = found.appt;
    const order = {
      code: newCode("WS-LAB-", 6), patientId: appt.patientId, orderedById: doctor.id, visitId: null, tests: [...body.tests], clinicalNote: (body.note || "").trim(),
      created: this.today(), status: "ordered", sentTo: null, sentAt: null, appointmentCode: code, mode: body.mode,
      labKey: body.mode === "doctor_booked" ? "lab" : null, labBookingRef: null,
    };
    const labBooking = body.mode === "doctor_booked" ? this.bookAtLab(order, doctor) : null;
    if (labBooking) {
      order.labBookingRef = labBooking.ref;
    }
    const names = order.tests.map((test) => ClinicData.LAB_TESTS[test]);
    const messages = [this.push(appt.patientId, order.code, 1, "lab_order", `Lab order: ${names.join(", ")}`, {
      tests: order.tests.map((test) => ({code: test, name: ClinicData.LAB_TESTS[test]})), note: order.clinicalNote || null, mode: order.mode,
      lab: "Clearpath Diagnostics", orderedBy: doctor.name, date: order.created,
      nextStep: order.mode === "doctor_booked" ? "Your doctor booked Clearpath Diagnostics for you. Approve the lab's share request in your hub to confirm the visit." : "Book a Clearpath Diagnostics visit yourself, or ask the assistant in your hub.",
    })];
    if (labBooking) {
      // The lab asks the registry for the patient's consent itself (grant to the lab).
      messages.push(labBooking.message);
    }
    const done = await this.write("lab", order, messages);
    return ClinicV2Service.ok({labOrder: {code: order.code, tests: order.tests, mode: order.mode, labKey: order.labKey, labBookingRef: order.labBookingRef, status: order.status}, delivery: done.delivery}, 201);
  }

  /**
   * Check prescription lines and options. Each line is {medicine, strength, form, doseCode,
   * unitsPerDose, days, note?}, every value a choice from the formulary (GET doctor/formulary);
   * the server computes the quantity and the dosage text. Free-text dosage or qty is refused.
   *
   * :return: {rx fields} or {answer}.
   */
  checkRx(body) {
    const bad = ClinicV2Service.unknown(body, ["items", "validDays", "suggestedPharmacy"]);
    if (bad) {
      return {answer: bad};
    }
    const lines = Formulary.resolveAll(body.items);
    if (!lines.ok) {
      return {answer: ClinicV2Service.refuse(422, lines.reason, lines.field)};
    }
    const days = body.validDays ?? 28;
    if (!Number.isInteger(days) || days < 1 || days > 180) {
      return {answer: ClinicV2Service.refuse(422, "validDays is a whole number from 1 to 180.", "validDays")};
    }
    if (body.suggestedPharmacy !== undefined && body.suggestedPharmacy !== null && !ClinicData.PHARMACIES.includes(body.suggestedPharmacy)) {
      return {answer: ClinicV2Service.refuse(422, `suggestedPharmacy is one of: ${ClinicData.PHARMACIES.join(", ")}.`, "suggestedPharmacy")};
    }
    return {
      medicines: lines.medicines,
      validUntil: ClinicRules.addDays(this.today(), days),
      suggestedPharmacy: body.suggestedPharmacy || null,
    };
  }

  /** GET doctor/formulary (also staff/formulary): the medicines a doctor may prescribe, with every allowed choice. */
  formulary() {
    return ClinicV2Service.ok({formulary: Formulary.catalog()});
  }

  rxPush(rx, doctor) {
    return this.push(rx.patientId, rx.code, rx.version, "prescription", `Prescription: ${rx.medicines.map((m) => `${m.name} ${m.strength}`).join(", ")}`, {
      items: rx.medicines.map((m) => ({medicine: m.name, strength: m.strength, form: m.form, qty: m.quantity, dosage: m.dosage})),
      validUntil: rx.validUntil, prescriber: doctor.name, suggestedPharmacy: rx.suggestedPharmacy,
      suggestedPharmacyName: rx.suggestedPharmacy ? ClinicData.PARTNERS[rx.suggestedPharmacy].name : null,
      howToSend: "Choose a pharmacy in your hub; the clinic sends it signed.",
    });
  }

  async prescribe(doctor, code, body) {
    const checked = this.checkRx(body);
    if (checked.answer) {
      return checked.answer;
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const rx = {
      code: newCode("WS-RX-", 6), patientId: found.appt.patientId, prescriberId: doctor.id, visitId: null, issued: this.today(), status: "issued", sentTo: null, sentAt: null,
      appointmentCode: code, version: 1, ...checked,
    };
    const done = await this.write("rx", rx, [this.rxPush(rx, doctor)]);
    return ClinicV2Service.ok({prescription: ClinicV2Service.rxView(rx), delivery: done.delivery}, 201);
  }

  static rxView(rx) {
    return {code: rx.code, version: rx.version, status: rx.status, validUntil: rx.validUntil, suggestedPharmacy: rx.suggestedPharmacy, sentTo: rx.sentTo, items: rx.medicines.map((m) => ({...m}))};
  }

  async revisePrescription(doctor, rxCode, body) {
    const checked = this.checkRx(body);
    if (checked.answer) {
      return checked.answer;
    }
    const old = await this.repo.prescription(rxCode);
    if (!old || old.prescriberId !== doctor.id || !old.appointmentCode) {
      return ClinicV2Service.refuse(404, "None of your prescriptions has that code.");
    }
    if (old.status !== "issued") {
      return ClinicV2Service.refuse(409, "This prescription was already sent to a pharmacy; write a new one instead.");
    }
    const rx = {...old, ...checked, version: (old.version || 1) + 1};
    const done = await this.write("rxRevise", rx, [this.rxPush(rx, doctor)]);
    if (!done.ok) {
      return ClinicV2Service.refuse(409, "This prescription changed meanwhile. Open it again.");
    }
    return ClinicV2Service.ok({prescription: ClinicV2Service.rxView(rx), delivery: done.delivery});
  }

  async refer(doctor, code, body) {
    const bad = ClinicV2Service.unknown(body, ["toKey", "speciality", "urgency", "note"]);
    if (bad) {
      return bad;
    }
    if (body.toKey !== "hospital") {
      return ClinicV2Service.refuse(422, "toKey is hospital (Alderbrook General Hospital).", "toKey");
    }
    if (!ClinicV2Service.TEXT(body.speciality, 60, 2)) {
      return ClinicV2Service.refuse(422, "Name the speciality or department, up to 60 characters.", "speciality");
    }
    if (!["routine", "soon", "urgent"].includes(body.urgency)) {
      return ClinicV2Service.refuse(422, "urgency is routine, soon or urgent.", "urgency");
    }
    if (!ClinicV2Service.TEXT(body.note, 600, 2)) {
      return ClinicV2Service.refuse(422, "The referral note is text of 2 to 600 characters.", "note");
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const referral = {code: newCode("WS-REF-", 6), fromAppointment: code, patientId: found.appt.patientId, toKey: "hospital", speciality: body.speciality.trim(), urgency: body.urgency, note: body.note.trim(), status: "sent"};
    const messages = [
      this.push(referral.patientId, referral.code, 1, "referral", `Referral to Alderbrook General Hospital: ${referral.speciality}`,
        {to: "Alderbrook General Hospital", speciality: referral.speciality, urgency: referral.urgency, note: referral.note, referredBy: doctor.name, date: this.today()}),
      // The hospital's referrals inbox may not exist yet (hospital v2); the outbox keeps retrying quietly.
      this.base.message("referral", referral.code, "hospital", {
        type: "carerelay.referral", referralCode: referral.code, provider: "clinic", providerName: ClinicData.FACTS.name, patientId: referral.patientId,
        speciality: referral.speciality, urgency: referral.urgency, note: referral.note, referredBy: doctor.name, fromAppointment: code, sentAt: this.now().toISOString(),
      }),
    ];
    const done = await this.write("referral", referral, messages);
    return ClinicV2Service.ok({referral: {code: referral.code, toKey: referral.toKey, speciality: referral.speciality, urgency: referral.urgency, status: referral.status}, delivery: done.delivery}, 201);
  }

  async invoice(doctor, code, body) {
    const bad = ClinicV2Service.unknown(body, ["lines"]);
    if (bad) {
      return bad;
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const appt = found.appt;
    if (appt.status === "cancelled") {
      return ClinicV2Service.refuse(409, "This appointment was cancelled.");
    }
    const speciality = ClinicV2.speciality(doctor.speciality);
    const codes = body.lines ?? [speciality.serviceCode];
    if (!Array.isArray(codes) || !codes.length || codes.length > 6 || codes.some((c) => !Object.hasOwn(ClinicV2.PRICES, c))) {
      return ClinicV2Service.refuse(422, `lines is a list of service codes: ${Object.keys(ClinicV2.PRICES).join(", ")}.`, "lines");
    }
    const describe = (c) => c === "GP-VISIT" ? "GP visit" : c === "SPEC-VISIT" ? `${speciality.name} visit` : ClinicData.LAB_TESTS[c] || c;
    const lines = codes.map((c) => ({serviceCode: c, description: describe(c), amountCents: ClinicV2.PRICES[c]}));
    const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const date = appt.startsAt.slice(0, 10);
    const invCode = newCode("WS-INV-", 6);
    const patient = await this.repo.patient(appt.patientId);
    const euro = (cents) => `EUR ${(cents / 100).toFixed(2)}`;
    const pdf = TinyPdf.page([
      `# ${ClinicData.FACTS.name}`, ClinicData.FACTS.address, "", `Invoice ${invCode}`, `Date of service: ${date}`,
      `Patient: ${patient ? patient.name : ""} (${appt.patientId})`, `Clinician: ${doctor.name}, ${speciality.name}`, `Appointment: ${code}`, "",
      ...lines.map((line) => `${line.serviceCode}  ${line.description}  ${euro(line.amountCents)}`), "", `Total: ${euro(total)}`, "",
      "Added to your claim basket at Alderbrook Care Registry. You choose what to send to your insurer.", "Fictional demo document.",
    ]);
    const invoice = {code: invCode, appointmentCode: code, patientId: appt.patientId, lines, totalCents: total, pdf, version: 1};
    const messages = [
      this.push(appt.patientId, invCode, 1, "invoice", `Invoice ${invCode}: ${euro(total)}`, {date, lines, totalCents: total, currency: "EUR", clinician: doctor.name},
        {title: `Invoice ${invCode}.pdf`, mime: "application/pdf", dataBase64: pdf.toString("base64")}),
      ...lines.map((line, i) => this.base.message("basket_add", `${invCode}-${i + 1}`, "registry", {
        type: "basket.add", patientId: appt.patientId, providerRef: `${invCode}-${i + 1}`, serviceCode: line.serviceCode,
        description: `${line.description}, ${ClinicData.FACTS.name}`, amountCents: line.amountCents, serviceDate: date, recordRefs: [invCode],
      })),
    ];
    const done = await this.write("invoice", invoice, messages);
    if (!done.ok) {
      return ClinicV2Service.refuse(409, "This visit already has an invoice.");
    }
    return ClinicV2Service.ok({invoice: {code: invCode, lines, totalCents: total, pdfBytes: pdf.length}, appointment: {code, status: "done"}, delivery: done.delivery}, 201);
  }

  async blood(doctor, code, body) {
    const bad = ClinicV2Service.unknown(body, ["bloodGroup", "component", "units", "urgency"]);
    if (bad) {
      return bad;
    }
    if (!["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"].includes(body.bloodGroup)) {
      return ClinicV2Service.refuse(422, "Choose a blood group, such as O-.", "bloodGroup");
    }
    if (!["red_cells", "platelets", "plasma"].includes(body.component)) {
      return ClinicV2Service.refuse(422, "Choose red_cells, platelets or plasma.", "component");
    }
    if (!Number.isInteger(body.units) || body.units < 1 || body.units > 20) {
      return ClinicV2Service.refuse(422, "Units must be a whole number from 1 to 20.", "units");
    }
    if (!["normal", "emergency"].includes(body.urgency)) {
      return ClinicV2Service.refuse(422, "urgency is normal or emergency.", "urgency");
    }
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const now = this.now();
    const request = {code: newCode("WS-BR-", 6), patientId: found.appt.patientId, doctorId: doctor.id, appointmentCode: code, bloodGroup: body.bloodGroup,
      component: body.component, units: body.units, urgency: body.urgency, status: "requested"};
    // The same signed message the hospital sends (carerelay.blood-request).
    const message = this.base.message("blood_request", request.code, "donors", {
      type: "carerelay.blood-request", requestRef: request.code, provider: "clinic", providerName: ClinicData.FACTS.name,
      bloodGroup: request.bloodGroup, component: request.component, units: request.units, urgency: request.urgency === "emergency" ? "emergency" : "routine",
      area: "Alderbrook", neededBy: new Date(now.getTime() + (request.urgency === "emergency" ? 6 : 72) * 3600000).toISOString(), sentAt: now.toISOString(),
    });
    const done = await this.write("blood", request, [message]);
    return ClinicV2Service.ok({bloodRequest: {code: request.code, bloodGroup: request.bloodGroup, component: request.component, units: request.units, urgency: request.urgency, status: request.status}, delivery: done.delivery}, 201);
  }

  async invoicePdf(doctor, code) {
    const found = await this.mineForDoctor(doctor, code);
    if (found.answer) {
      return found.answer;
    }
    const invoice = (await this.repo.v2Records(code)).invoice;
    if (!invoice) {
      return ClinicV2Service.refuse(404, "This visit has no invoice yet.");
    }
    return ClinicV2Service.ok({code: invoice.code, mime: "application/pdf", dataBase64: Buffer.from(invoice.pdf).toString("base64")});
  }

  // ---- agent mesh: holds for verified partners ---------------------------------------------

  static HOLD_MINUTES = 30;

  static MAX_HOLDS = 20;

  /**
   * Hold a free slot for 30 minutes for a verified partner organisation (a referral, an
   * order or a follow-up being written). The request carries only a non-personal REF code;
   * the partner's page checked the caller with the registry before it asked.
   *
   * :param body: {slotId, date, ref}.
   * :return: The hold, or a refusal.
   */
  async hold(body) {
    const unknown = ClinicV2Service.unknown(body, ["slotId", "date", "ref"]);
    if (unknown) {
      return unknown;
    }
    if (typeof body.ref !== "string" || !/^REF-[A-Z0-9]{6}$/.test(body.ref)) {
      return ClinicV2Service.refuse(422, "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", "ref");
    }
    if (typeof body.slotId !== "string" || !body.slotId || body.slotId.length > 80) {
      return ClinicV2Service.refuse(422, "Give the slot ID from a slot search.", "slotId");
    }
    if (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
      return ClinicV2Service.refuse(422, "Give the slot's date as YYYY-MM-DD.", "date");
    }
    const now = this.now();
    const nowIso = now.toISOString();
    if (!(await this.open(body.date, body.date)).some((slot) => slot.id === body.slotId)) {
      return ClinicV2Service.refuse(409, "That slot is not free any more. Search again.", "slotId");
    }
    if ((await this.repo.activeHolds(nowIso)).size >= ClinicV2Service.MAX_HOLDS) {
      return ClinicV2Service.refuse(409, "Too many slots are on hold right now. Try again later.");
    }
    const until = new Date(now.getTime() + ClinicV2Service.HOLD_MINUTES * 60000).toISOString();
    if (!(await this.repo.addHold(body.slotId, body.ref, until, nowIso))) {
      return ClinicV2Service.refuse(409, "That slot is already on hold. Search again.", "slotId");
    }
    return ClinicV2Service.ok({hold: {slotId: body.slotId, date: body.date, ref: body.ref, heldUntil: until}}, 201);
  }
}
