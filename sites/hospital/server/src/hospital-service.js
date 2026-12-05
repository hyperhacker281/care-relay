import { HospitalData } from "../../js/hospital-data.js";
import { HospitalRules } from "../../js/hospital-rules.js";
import { HospitalV2 } from "../../js/hospital-v2.js";
import { newCode } from "./codes.js";
import { HospitalV2Service } from "./v2-service.js";

/**
 * The hospital's operations over its repository, with the page's own rules
 * (js/hospital-rules.js). Every method returns {status, body}.
 */
export class HospitalService {
  /** How long the staff answer waits for the first send of a claim or donor request. */
  static INLINE_SEND_MS = 6000;

  /**
   * :param options: repo, outbox, now (function returning a Date).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox;
    this.now = options.now ?? (() => new Date());
    this.v2 = new HospitalV2Service(this);
  }

  /**
   * Make the clinic slots from a week ago to the end of the booking window. No patient
   * data is made on start: the clean default has none (demo/load adds the demo data).
   *
   * :return: A promise that settles when done.
   */
  async prepare() {
    const today = HospitalRules.today(this.now()).date;
    await this.repo.ensureSlots(HospitalRules.slotRows(HospitalRules.addDays(today, -7), HospitalRules.addDays(today, HospitalData.BOOKING_DAYS)));
  }

  /** The demo appointments: [patient, department, booked by]. */
  static SEED_APPOINTMENTS = [["CR-1001", "cardiology", "CR-1001"], ["CR-1002", "orthopaedics", "CR-1002"], ["CR-1004", "paediatrics", "CR-1003"]];

  /**
   * :param free: Free slots from tomorrow to ten days ahead, in date order.
   * :return: The demo appointment records, each on the first free slot of its department.
   */
  seedAppointments(free) {
    const records = [];
    for (const [patientId, departmentId, bookedBy] of HospitalService.SEED_APPOINTMENTS) {
      const slot = free.find((row) => row.departmentId === departmentId);
      if (slot) {
        records.push({id: newCode("APT-"), patientId: patientId, slotId: slot.id, bookedBy: bookedBy, claimsConsent: true, createdAt: this.now().toISOString()});
      }
    }
    return records;
  }

  /**
   * Put this site's own data back to a clean start: wards, the ER wait and amenities as
   * seeded, fresh clinic slots, no claims or blood requests left in the outbox. With
   * demo, also the demo patients' registrations and appointments. One transaction.
   *
   * :param options: {demo}: true to load the patient demo data, false (default) for none.
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    const today = HospitalRules.today(this.now()).date;
    const slots = HospitalRules.slotRows(HospitalRules.addDays(today, -7), HospitalRules.addDays(today, HospitalData.BOOKING_DAYS));
    const from = HospitalRules.addDays(today, 1);
    const to = HospitalRules.addDays(today, 10);
    const appointments = demo ? this.seedAppointments(slots.filter((row) => row.date >= from && row.date <= to)) : [];
    await this.repo.resetDemo(slots, appointments, demo);
    const overview = await this.overview();
    return {status: 200, body: {...overview.body, reset: {slots: slots.length, appointments: appointments.length}}};
  }

  /** :return: A promise of the public state. */
  async state() {
    return {status: 200, body: {ok: true, ...HospitalRules.publicState(await this.repo.snapshot(), this.now())}};
  }

  /**
   * :param params: URLSearchParams with department, date and language.
   * :return: A promise of the free slots, or a 422 refusal.
   */
  async slots(params) {
    const args = {department: params.get("department") ?? ""};
    if (params.get("date")) {
      args.date = params.get("date");
    }
    if (params.get("language")) {
      args.language = params.get("language");
    }
    const now = this.now();
    const query = HospitalRules.checkSlotQuery(args, now);
    if (!query.ok) {
      return {status: 422, body: query};
    }
    const snapshot = await this.repo.snapshot();
    // The same rows and slotIds the v2 booking path uses, minus slots a partner holds, so
    // this older list never offers a time that booking then refuses.
    const held = await this.repo.activeHolds(now.toISOString());
    const free = (await this.repo.freeSlots(query.from, query.to)).filter((row) => !held.has(row.id));
    const answer = HospitalRules.findSlots(free, snapshot.specialists, args, now);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  /**
   * The patients a signed-in person may act for: themselves and their dependants (from
   * the token's guardian_of and the hospital's own registrations).
   *
   * :param identity: The verified CareID identity.
   * :return: A promise of a list of patient IDs.
   */
  async patientsFor(identity) {
    const ids = new Set([identity.sub, ...identity.guardianOf]);
    for (const registration of await this.repo.dependantsOf(identity.sub)) {
      ids.add(registration.patientId);
    }
    return [...ids];
  }

  /**
   * Book a free clinic slot for the signed-in patient or a dependant.
   *
   * :param identity: The verified identity (scope appointments:write).
   * :param body: {slotId, patientId?}.
   * :return: A promise of the answer.
   */
  async book(identity, body) {
    const refusal = HospitalService.unknownFields(body, ["slotId", "patientId", "reason", "ref"]);
    if (refusal) {
      return refusal;
    }
    const patientId = body.patientId ?? identity.sub;
    if (typeof patientId !== "string" || !(await this.patientsFor(identity)).includes(patientId)) {
      return {status: 403, body: {ok: false, reason: "You can book only for yourself or a dependant.", field: "patientId"}};
    }
    const slot = typeof body.slotId === "string" && body.slotId.length <= 64 ? await this.repo.slot(body.slotId) : null;
    if (!slot) {
      return {status: 422, body: {ok: false, reason: "There is no such slot. Search the free slots again.", field: "slotId"}};
    }
    const today = HospitalRules.today(this.now());
    if (slot.date < today.date || (slot.date === today.date && slot.time <= today.time)) {
      return {status: 422, body: {ok: false, reason: "That slot has passed.", field: "slotId"}};
    }
    // Agent mesh: a slot a verified partner holds is booked only with the hold's REF code.
    const heldFor = await this.repo.holdRef(slot.id, this.now().toISOString());
    if (heldFor && body.ref !== heldFor) {
      return {status: 409, body: {ok: false, reason: "That slot is on hold for a referral. Book it with the REF code you were given, or pick another.", field: "ref"}};
    }
    const active = await this.repo.activeAppointments(patientId);
    if (active.some((appointment) => appointment.departmentId === slot.departmentId)) {
      return {status: 409, body: {ok: false, reason: "There is already a booked appointment in this department. Cancel it first to move it.", field: "slotId"}};
    }
    const record = {
      id: newCode("APT-"),
      patientId: patientId,
      slotId: slot.id,
      bookedBy: identity.sub,
      claimsConsent: identity.scope.includes("claims:submit"),
      createdAt: this.now().toISOString(),
    };
    if (body.reason !== undefined && (typeof body.reason !== "string" || body.reason.length > 160)) {
      return {status: 422, body: {ok: false, reason: "The reason is text up to 160 characters.", field: "reason"}};
    }
    const created = await this.repo.createAppointment(record);
    if (!created) {
      return {status: 409, body: {ok: false, reason: "Someone has just booked that slot. Pick another.", field: "slotId"}};
    }
    if (heldFor) {
      await this.repo.releaseHold(slot.id);
    }
    if (body.reason) {
      await this.repo.v2Insert("extras", {appointmentId: record.id, reason: body.reason.trim(), grantCode: null});
    }
    const appointment = await this.view(record.id);
    // The hub's share card: what this department's doctors usually want to see.
    return {status: 201, body: {ok: true, appointment: appointment, needs: [...HospitalV2.CARE[slot.departmentId].needs],
      share: {granteeKey: "hospital", purpose: `${appointment.department} appointment on ${appointment.date} ${appointment.time}`, appointmentRef: record.id}}};
  }

  /**
   * :param identity: The verified identity (scope records:read).
   * :return: A promise of the person's and their dependants' appointments.
   */
  async mine(identity) {
    const ids = await this.patientsFor(identity);
    const rows = await this.repo.appointmentsFor(ids);
    const snapshot = await this.repo.snapshot();
    return {status: 200, body: {ok: true, appointments: rows.map((row) => HospitalService.appointmentView(row, snapshot)), ...await this.v2.bookingsFor(ids)}};
  }

  /**
   * :param identity: The verified identity (scope appointments:write).
   * :param id: The appointment id.
   * :return: A promise of the answer.
   */
  async cancel(identity, id) {
    const appointment = await this.repo.appointment(id);
    if (!appointment || !(await this.patientsFor(identity)).includes(appointment.patientId)) {
      return {status: 404, body: {ok: false, reason: "No such appointment."}};
    }
    if (appointment.status !== "booked") {
      return {status: 409, body: {ok: false, reason: `This appointment is already ${appointment.status}.`}};
    }
    if (!(await this.repo.cancelAppointment(id, this.now().toISOString()))) {
      return {status: 409, body: {ok: false, reason: "This appointment changed meanwhile. Read it again."}};
    }
    return {status: 200, body: {ok: true, appointment: await this.view(id)}};
  }

  /**
   * Complete an appointment (staff): store the visit note (or discharge summary) and the
   * invoice, push both to the patient's profile at the registry and put each billed line
   * in the patient's claim basket there. Nothing goes to the insurer directly: the
   * patient chooses what to send (docs/care-v2.md §1 rule 4).
   *
   * :param id: The appointment id.
   * :param body: {viaEmergency?, admitDays?, icuDays?, summary?, diagnosis?}.
   * :return: A promise of the answer, with the record, the invoice and delivery status.
   */
  async complete(id, body) {
    const {summary, diagnosis, ...rest} = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    for (const [field, value, max] of [["summary", summary, 600], ["diagnosis", diagnosis, 200]]) {
      if (value !== undefined && (typeof value !== "string" || value.length > max)) {
        return {status: 422, body: {ok: false, reason: `${field} is text up to ${max} characters.`, field}};
      }
    }
    const check = HospitalRules.checkCompletion(rest);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    const appointment = await this.repo.appointment(id);
    if (!appointment) {
      return {status: 404, body: {ok: false, reason: "No such appointment."}};
    }
    if (appointment.status !== "booked") {
      return {status: 409, body: {ok: false, reason: `This appointment is already ${appointment.status}.`}};
    }
    const priced = HospitalRules.services(check.completion);
    const note = `Invoice for ${HospitalRules.euro(priced.totalCents)} goes to the patient's claim basket at the registry; the patient chooses what to send to the insurer.`;
    if (!(await this.repo.completeAppointment(id, this.now().toISOString(), null, note))) {
      return {status: 409, body: {ok: false, reason: "This appointment changed meanwhile. Read it again."}};
    }
    const done = await this.v2.afterVisit(appointment, priced, check.completion, {summary, diagnosis});
    return {
      status: 200,
      body: {ok: true, appointment: await this.view(id), claim: null, claimNote: `${note} Invoice ${done.invoice.code}.`, record: done.record, invoice: done.invoice, delivery: done.delivery},
    };
  }

  /**
   * Raise a blood request (staff). Emergency and urgent ones also go, signed, to the
   * Donor Circle's inbox.
   *
   * :param body: {bloodGroup, component, units, urgency, wardId?}.
   * :return: A promise of the answer.
   */
  async bloodRequest(body) {
    const now = this.now();
    const check = HospitalRules.checkBloodRequest(body, now);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    const request = check.request;
    const ref = newCode("AGH-BR-", 5);
    const message = {
      type: "carerelay.blood-request",
      requestRef: ref,
      provider: "hospital",
      providerName: HospitalData.NAME,
      bloodGroup: request.bloodGroup,
      component: request.component,
      units: request.units,
      urgency: request.urgency,
      area: "Alderbrook",
      neededBy: request.neededBy,
      sentAt: now.toISOString(),
    };
    await this.repo.createBloodRequest({
      ref: ref,
      ...request,
      donorsStatus: request.asksDonors ? "queued" : "not_needed",
      payload: request.asksDonors ? JSON.stringify(message) : null,
      createdAt: now.toISOString(),
    });
    if (request.asksDonors) {
      await this.sendNow({kind: "donors", key: ref, payload: JSON.stringify(message), attempts: 0});
    }
    return {status: 201, body: {ok: true, request: HospitalService.bloodView(await this.repo.bloodRequest(ref))}};
  }

  /**
   * Try the first send, but answer the staff within INLINE_SEND_MS; the outbox retries.
   *
   * :param item: The stored message.
   * :return: A promise that settles after the try or the wait.
   */
  async sendNow(item) {
    let timer;
    const wait = new Promise((resolve) => {
      timer = setTimeout(resolve, HospitalService.INLINE_SEND_MS);
    });
    await Promise.race([this.outbox.deliver(item).catch(() => undefined), wait]);
    clearTimeout(timer);
  }

  /** :return: A promise of the staff overview: appointments, claims, blood requests. */
  async overview() {
    const snapshot = await this.repo.snapshot();
    const data = await this.repo.staffOverview();
    return {
      status: 200,
      body: {
        ok: true,
        appointments: data.appointments.map((row) => HospitalService.appointmentView(row, snapshot)),
        claims: data.claims.map(HospitalService.claimView),
        bloodRequests: data.bloodRequests.map(HospitalService.bloodView),
        ...await this.v2.staffLists(),
      },
    };
  }

  /**
   * :param body: {waitMinutes, patientsWaiting}.
   * :return: A promise of the answer.
   */
  async updateEr(body) {
    const check = HospitalRules.checkErUpdate(body);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    await this.repo.updateEr(check.er, this.now().toISOString());
    return this.state();
  }

  /**
   * :param id: The ward id.
   * :param body: {occupied, cleaning}.
   * :return: A promise of the answer.
   */
  async updateWard(id, body) {
    const snapshot = await this.repo.snapshot();
    const ward = snapshot.wards.find((item) => item.id === id);
    if (!ward) {
      return {status: 404, body: {ok: false, reason: "No such ward."}};
    }
    const check = HospitalRules.checkWardUpdate(ward, body);
    if (!check.ok) {
      return {status: 422, body: check};
    }
    await this.repo.updateWard(id, check.beds);
    return this.state();
  }

  /**
   * :param id: The appointment id.
   * :return: A promise of its view.
   */
  async view(id) {
    return HospitalService.appointmentView(await this.repo.appointment(id), await this.repo.snapshot());
  }

  /**
   * :param row: An appointment joined with its slot and claim.
   * :param snapshot: The hospital's data, for names.
   * :return: The appointment as the API shows it.
   */
  static appointmentView(row, snapshot) {
    const specialist = snapshot.specialists.find((item) => item.id === row.specialistId);
    const department = snapshot.departments.find((item) => item.id === row.departmentId);
    return {
      id: row.id,
      code: row.id,
      patientId: row.patientId,
      date: row.date,
      dateLabel: HospitalRules.dateLabel(row.date),
      time: row.time,
      department: department ? department.name : row.departmentId,
      location: department ? department.location : null,
      specialist: specialist ? specialist.name : row.specialistId,
      status: row.status,
      bookedAt: row.createdAt,
      completedAt: row.completedAt ?? null,
      cancelledAt: row.cancelledAt ?? null,
      claim: row.claimCode ? {code: row.claimCode, status: row.claimStatus, total: HospitalRules.euro(row.claimTotalCents)} : null,
      claimNote: row.claimNote ?? null,
    };
  }

  /**
   * :param row: A stored claim.
   * :return: The claim as the staff view shows it.
   */
  static claimView(row) {
    return {
      code: row.code,
      appointmentId: row.appointmentId,
      patientId: row.patientId,
      memberNumber: row.memberNumber,
      insurer: (HospitalData.INSURERS.find((item) => item.key === row.insurerKey) || {}).name ?? row.insurerKey,
      services: row.services.map((line) => ({code: line.code, quantity: line.quantity, amount: line.amount ?? HospitalRules.euro(line.amountCents)})),
      total: HospitalRules.euro(row.totalCents),
      serviceDate: row.serviceDate,
      status: row.status,
      attempts: row.attempts,
      lastError: row.lastError ?? null,
      sentAt: row.sentAt ?? null,
      createdAt: row.createdAt,
    };
  }

  /**
   * :param row: A stored blood request.
   * :return: The request as the staff view shows it.
   */
  static bloodView(row) {
    return {
      ref: row.ref,
      bloodGroup: row.bloodGroup,
      component: row.component,
      units: row.units,
      urgency: row.urgency,
      wardId: row.wardId ?? null,
      neededBy: row.neededBy,
      donorsStatus: row.donorsStatus,
      attempts: row.attempts,
      lastError: row.lastError ?? null,
      sentAt: row.sentAt ?? null,
      createdAt: row.createdAt,
    };
  }

  /**
   * :param body: A parsed body.
   * :param allowed: The field names it may have.
   * :return: A 422 answer for a bad body, or null.
   */
  static unknownFields(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 422, body: {ok: false, reason: "Send a JSON object."}};
    }
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) {
        return {status: 422, body: {ok: false, reason: `Unknown field: ${key}.`, field: key}};
      }
    }
    return null;
  }
}
