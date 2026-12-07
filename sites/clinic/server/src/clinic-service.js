import { ClinicData } from "../../js/clinic-data.js";
import { ClinicRecords } from "../../js/clinic-records.js";
import { ClinicRules } from "../../js/clinic-rules.js";
import { newCode } from "./codes.js";

/**
 * The clinic's operations behind the API. Every answer is {status, body}. Patient
 * records are returned only to the patient (CareID sub) or their guardian.
 */
export class ClinicService {
  static API_HOST = "https://carerelay-api.ritechy.com";

  /** How long a staff or patient answer waits for the first delivery try. */
  static DELIVERY_WAIT_MS = 6000;

  /**
   * :param options: repo, outbox, apiHost, now (Date clock).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox;
    this.apiHost = (options.apiHost || ClinicService.API_HOST).replace(/\/$/, "");
    this.now = options.now ?? (() => new Date());
  }

  static ok(body, status = 200) {
    return {status: status, body: {ok: true, ...body}};
  }

  static refuse(status, reason, field = undefined) {
    return {status: status, body: field ? {ok: false, reason: reason, field: field} : {ok: false, reason: reason}};
  }

  /**
   * Refuse fields the endpoint does not take.
   *
   * :param body: The request body.
   * :param allowed: The field names it takes.
   * :return: A refusal, or null.
   */
  static unknownFields(body, allowed) {
    const extra = Object.keys(body).find((key) => !allowed.includes(key));
    return extra === undefined ? null : ClinicService.refuse(422, `Unknown field: ${extra.slice(0, 40)}.`, extra.slice(0, 40));
  }

  /** :return: Today's date as the rules see it, from this service's clock. */
  today() {
    return this.now().toISOString().slice(0, 10);
  }

  async state() {
    return ClinicService.ok(ClinicRules.publicState("live data from the clinic's server"));
  }

  /**
   * :param query: URLSearchParams with date, type and doctor.
   */
  async slots(query) {
    const args = {date: query.get("date") || "", type: query.get("type") || undefined, doctorId: query.get("doctor") || undefined};
    const check = ClinicRules.checkQuery(args, this.today());
    if (!check.ok) {
      return {status: 422, body: check};
    }
    const answer = ClinicRules.freeSlots(args, await this.repo.takenSlots(check.date), this.today());
    return {status: 200, body: {...answer, dataSource: "live data from the clinic's server"}};
  }

  /**
   * The patient IDs a CareID identity may act for: itself, the dependants its token names
   * (guardian_of) and the dependants the clinic's own register names.
   *
   * :param identity: {sub, guardianOf}.
   * :return: A promise of the IDs.
   */
  async allowedPatients(identity) {
    const ids = new Set([identity.sub, ...(identity.guardianOf || []), ...(await this.repo.dependants(identity.sub))]);
    return [...ids];
  }

  /**
   * One kind of the caller's own records.
   *
   * :param identity: The CareID identity.
   * :param kind: visits, prescriptions, labOrders or repeatRequests; null for all.
   */
  async mine(identity, kind = null) {
    const ids = await this.allowedPatients(identity);
    const view = ClinicRecords.patientView(await this.repo.recordsFor(ids));
    return ClinicService.ok(kind ? {patientIds: ids, [kind]: view[kind]} : {patientIds: ids, ...view});
  }

  /**
   * Book a visit for the caller or a dependant.
   *
   * :param identity: The CareID identity (appointments:write).
   * :param body: {slotId, reasonCategory, patientId?}.
   */
  async book(identity, body) {
    const unknown = ClinicService.unknownFields(body, ["slotId", "reasonCategory", "patientId"]);
    if (unknown) {
      return unknown;
    }
    const patientId = body.patientId ?? identity.sub;
    if (typeof patientId !== "string" || !(await this.allowedPatients(identity)).includes(patientId)) {
      return ClinicService.refuse(403, "You can book only for yourself or a child you are the guardian of.", "patientId");
    }
    if (!(await this.repo.patient(patientId))) {
      return ClinicService.refuse(422, "This patient is not registered at the clinic. Call the clinic to register.", "patientId");
    }
    if (typeof body.reasonCategory !== "string" || !Object.hasOwn(ClinicData.REASONS, body.reasonCategory)) {
      return ClinicService.refuse(422, `The reason category is one of: ${Object.keys(ClinicData.REASONS).join(", ")}.`, "reasonCategory");
    }
    const date = typeof body.slotId === "string" ? body.slotId.slice(0, 10) : "";
    const slot = ClinicRules.bookableSlot(body.slotId, ClinicRules.isDate(date) ? await this.repo.takenSlots(date) : [], this.today());
    if (!slot.ok) {
      return ClinicService.refuse(slot.taken ? 409 : 422, slot.reason, "slotId");
    }
    const visit = {
      id: newCode("WS-V-", 6),
      patientId: patientId,
      doctorId: slot.slot.doctorId,
      date: slot.slot.date,
      time: slot.slot.time,
      type: slot.slot.type,
      reason: body.reasonCategory,
      status: "booked",
      patientNotes: "",
      claimsConsent: identity.scope.includes("claims:submit"),
      claimCode: null,
    };
    const stored = await this.repo.insertVisit(visit);
    if (!stored.ok) {
      return ClinicService.refuse(409, "That slot has just been booked. Pick another one.", "slotId");
    }
    return ClinicService.ok({visit: ClinicRecords.patientView({patients: [], visits: [visit], prescriptions: [], labOrders: [], repeatRequests: [], outbound: []}).visits[0]}, 201);
  }

  /**
   * Send the caller's prescription to the pharmacy they picked, signed.
   *
   * :param identity: The CareID identity (prescriptions:send).
   * :param code: The rx code.
   * :param body: {pharmacy}.
   */
  async sendPrescription(identity, code, body) {
    const unknown = ClinicService.unknownFields(body, ["pharmacy"]);
    if (unknown) {
      return unknown;
    }
    if (!ClinicData.PHARMACIES.includes(body.pharmacy)) {
      return ClinicService.refuse(422, `The pharmacy is one of: ${ClinicData.PHARMACIES.join(", ")}.`, "pharmacy");
    }
    const rx = await this.repo.prescription(code);
    if (!rx || !(await this.allowedPatients(identity)).includes(rx.patientId)) {
      return ClinicService.refuse(404, "You have no prescription with that code.");
    }
    if (rx.status !== "issued") {
      return ClinicService.refuse(409, `This prescription was already sent to ${ClinicRecords.TARGET_NAMES[rx.sentTo] || "a pharmacy"}.`);
    }
    if (rx.validUntil < this.today()) {
      return ClinicService.refuse(409, "This prescription has expired. Ask the clinic for a new one.");
    }
    const sentAt = this.now().toISOString();
    const message = this.message("prescription", rx.code, body.pharmacy, ClinicRecords.prescriptionMessage(rx, body.pharmacy, sentAt));
    const stored = await this.repo.sendPrescription(rx.code, body.pharmacy, sentAt, message);
    if (!stored.ok) {
      return ClinicService.refuse(409, "This prescription was already sent.");
    }
    const delivery = await this.deliverSoon(stored.message);
    return ClinicService.ok({rxCode: rx.code, status: "sent", sentTo: body.pharmacy, sentToName: ClinicRecords.TARGET_NAMES[body.pharmacy], delivery: delivery});
  }

  /**
   * Send the caller's lab order to Clearpath Diagnostics, signed.
   *
   * :param identity: The CareID identity (consent:share).
   * :param code: The order code.
   * :param body: {} (no fields).
   */
  async sendLabOrder(identity, code, body) {
    const unknown = ClinicService.unknownFields(body, []);
    if (unknown) {
      return unknown;
    }
    const order = await this.repo.labOrder(code);
    if (!order || !(await this.allowedPatients(identity)).includes(order.patientId)) {
      return ClinicService.refuse(404, "You have no lab order with that code.");
    }
    if (order.status !== "ordered") {
      return ClinicService.refuse(409, "This lab order was already sent to Clearpath Diagnostics.");
    }
    const sentAt = this.now().toISOString();
    const message = this.message("lab_order", order.code, "lab", ClinicRecords.labOrderMessage(order, sentAt));
    const stored = await this.repo.sendLabOrder(order.code, sentAt, message);
    if (!stored.ok) {
      return ClinicService.refuse(409, "This lab order was already sent.");
    }
    const delivery = await this.deliverSoon(stored.message);
    return ClinicService.ok({orderCode: order.code, status: "sent", sentTo: "lab", sentToName: ClinicRecords.TARGET_NAMES.lab, delivery: delivery});
  }

  /**
   * Ask for a repeat prescription.
   *
   * :param identity: The CareID identity (prescriptions:send).
   * :param body: {medicine, note?, fromPrescription?, patientId?}.
   */
  async repeatRequest(identity, body) {
    const unknown = ClinicService.unknownFields(body, ["medicine", "note", "fromPrescription", "patientId"]);
    if (unknown) {
      return unknown;
    }
    const patientId = body.patientId ?? identity.sub;
    const allowed = await this.allowedPatients(identity);
    if (typeof patientId !== "string" || !allowed.includes(patientId)) {
      return ClinicService.refuse(403, "You can ask only for yourself or a child you are the guardian of.", "patientId");
    }
    const medicine = typeof body.medicine === "string" ? body.medicine.trim() : "";
    if (medicine.length < 2 || medicine.length > 120) {
      return ClinicService.refuse(422, "Name the medicine and strength, up to 120 characters.", "medicine");
    }
    const note = body.note === undefined ? "" : typeof body.note === "string" ? body.note.trim() : null;
    if (note === null || note.length > 300) {
      return ClinicService.refuse(422, "The note is text up to 300 characters.", "note");
    }
    let from = null;
    if (body.fromPrescription !== undefined) {
      const rx = typeof body.fromPrescription === "string" ? await this.repo.prescription(body.fromPrescription) : null;
      if (!rx || rx.patientId !== patientId) {
        return ClinicService.refuse(422, "That is not one of this patient's prescriptions.", "fromPrescription");
      }
      from = rx.code;
    }
    const request = {id: newCode("WS-RR-", 6), patientId: patientId, medicine: medicine, note: note, fromPrescription: from, status: "received", created: this.now().toISOString()};
    await this.repo.addRepeatRequest(request);
    return ClinicService.ok({repeatRequest: ClinicRecords.patientView({patients: [], visits: [], prescriptions: [], labOrders: [], repeatRequests: [request], outbound: []}).repeatRequests[0]}, 201);
  }

  /**
   * Staff: complete a booked visit and put its signed GP-VISIT bill in the patient's
   * claim basket at the registry (basket.add).
   *
   * :param id: The visit's id.
   * :param body: {patientNotes?}.
   */
  async complete(id, body) {
    const unknown = ClinicService.unknownFields(body, ["patientNotes"]);
    if (unknown) {
      return unknown;
    }
    const notes = body.patientNotes === undefined ? null : typeof body.patientNotes === "string" ? body.patientNotes.trim() : false;
    if (notes === false || (notes && notes.length > 500)) {
      return ClinicService.refuse(422, "The note for the patient is text up to 500 characters.", "patientNotes");
    }
    const visit = await this.repo.visit(id);
    if (!visit) {
      return ClinicService.refuse(404, "No visit has that id.");
    }
    if (visit.status !== "booked") {
      return ClinicService.refuse(409, `This visit is ${visit.status}, not booked.`);
    }
    // The bill goes to the patient's claim basket at the registry; the patient decides
    // what to send to the insurer. No direct claim to the insurer any more.
    const billCode = newCode("WS-CL-", 6);
    const claim = this.message("basket_add", billCode, "registry", ClinicRecords.basketMessage({...visit, status: "completed"}, billCode));
    const stored = await this.repo.completeVisit(id, notes, claim);
    if (!stored.ok) {
      return ClinicService.refuse(409, "This visit is no longer booked.");
    }
    let row = null;
    if (stored.message) {
      await this.deliverSoon(stored.message);
      row = ClinicRecords.outboundRow(await this.repo.message(stored.message.id));
    }
    return ClinicService.ok({visit: {id: id, status: "completed"}, claim: row});
  }

  /** Staff: every record and the outbound log. */
  async overview() {
    return {status: 200, body: ClinicRecords.overview(await this.repo.allRecords())};
  }

  /**
   * Put this site's own records back to a clean start (no patient records, CR-1001 alone
   * in the register), or with demo to the demo's start (visits, prescriptions issued
   * and not sent, lab orders ordered, the seeded repeat requests). No outbound messages.
   * One transaction in the repository.
   *
   * :param options: {demo}: true for the patient demo data.
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    await this.repo.resetDemo({demo});
    const overview = await this.overview();
    return ClinicService.ok({...overview.body, reset: {visits: overview.body.visits.length, prescriptions: overview.body.prescriptions.length, labOrders: overview.body.labOrders.length}});
  }

  /**
   * Staff: send a queued or failed message again now.
   *
   * :param id: The message id.
   */
  async retry(id) {
    const message = await this.repo.message(id);
    if (!message) {
      return ClinicService.refuse(404, "No message has that id.");
    }
    if (message.status === "sent") {
      return ClinicService.refuse(409, "This message was already delivered.");
    }
    await this.repo.recordDelivery(message.kind, message.id, {status: "queued", attempts: message.status === "failed" ? 0 : message.attempts, lastError: message.lastError, nextAttemptAt: this.now().toISOString(), sentAt: null});
    await this.deliverSoon({...message, attempts: message.status === "failed" ? 0 : message.attempts});
    return ClinicService.ok({message: ClinicRecords.outboundRow(await this.repo.message(id))});
  }

  /**
   * A new outbound message to store.
   *
   * :param kind: prescription, lab_order or claim.
   * :param ref: The rx, order or claim code.
   * :param target: The receiver's site key.
   * :param body: The message body.
   * :return: The message, without an id yet.
   */
  message(kind, ref, target, body) {
    return {
      kind: kind,
      ref: ref,
      target: target,
      url: `${this.apiHost}${ClinicRecords.INBOX[kind](target)}`,
      payload: JSON.stringify(body),
      status: "queued",
      attempts: 0,
      lastError: null,
      nextAttemptAt: this.now().toISOString(),
      createdAt: this.now().toISOString(),
      sentAt: null,
    };
  }

  /**
   * Try the first delivery, waiting at most DELIVERY_WAIT_MS. The outbox keeps going.
   *
   * :param message: The stored message, with its id.
   * :return: A promise of its status: sent, queued or failed.
   */
  async deliverSoon(message) {
    const item = {kind: message.kind, key: message.id, url: message.url, payload: message.payload, attempts: message.attempts};
    const timeout = new Promise((resolve) => setTimeout(resolve, ClinicService.DELIVERY_WAIT_MS, "queued").unref());
    return Promise.race([this.outbox.deliver(item).catch(() => "queued"), timeout]);
  }
}
