import { ClinicData } from "./clinic-data.js";

/**
 * The shapes of the clinic's private records: the staff view, a patient's own view, and
 * the signed messages the clinic sends to pharmacies, the lab and the insurer. The
 * clinic's server and the page's demo fallback both use it, so both show the same thing.
 */
export class ClinicRecords {
  /** Where each kind of message goes, under the receiver's API base. */
  static INBOX = {
    prescription: (target) => `/${target}/api/prescriptions/inbox`,
    lab_order: () => "/lab/api/orders/inbox",
    claim: () => "/insurer/api/claims/inbox",
    record_push: () => "/registry/api/records/inbox",
    notify: () => "/registry/api/notifications/inbox",
    basket_add: () => "/registry/api/basket/inbox",
    grant_request: () => "/registry/api/grants/request",
    referral: (target) => `/${target}/api/referrals/inbox`,
    blood_request: () => "/donors/api/requests/inbox",
  };

  /** Readable names of the sites the clinic sends to, by site key. */
  static TARGET_NAMES = {
    "pharmacy-linden": "Linden Pharmacy",
    "pharmacy-harbour": "Harbourside Chemist",
    "pharmacy-oakfield": "Oakfield 24h Pharmacy",
    "lab": "Clearpath Diagnostics",
    "insurer": "Meridian Health Mutual",
    "registry": "Alderbrook Care Registry",
    "hospital": "Alderbrook General Hospital",
    "donors": "Alderbrook Donor Circle",
  };

  /**
   * :param id: A clinician's id.
   * :return: The clinician, or a placeholder.
   */
  static doctor(id) {
    const doctor = ClinicData.DOCTORS.find((candidate) => candidate.id === id);
    return doctor ? {id: doctor.id, name: doctor.name, role: doctor.role} : {id: id, name: id, role: ""};
  }

  /**
   * The staff view of every record.
   *
   * :param records: {patients, visits, prescriptions, labOrders, repeatRequests, outbound}.
   * :return: Plain JSON data, newest first.
   */
  static overview(records) {
    const names = new Map(records.patients.map((patient) => [patient.patientId, patient.name]));
    const byNewest = (a, b) => String(b.sortKey).localeCompare(String(a.sortKey));
    const strip = (row) => {
      const {sortKey, ...rest} = row;
      return rest;
    };
    return {
      ok: true,
      visits: records.visits.map((visit) => ({
        id: visit.id,
        patientId: visit.patientId,
        patientName: names.get(visit.patientId) || "",
        doctor: ClinicRecords.doctor(visit.doctorId).name,
        date: visit.date,
        time: visit.time,
        type: visit.type,
        reason: ClinicData.REASONS[visit.reason] || visit.reason,
        status: visit.status,
        patientNotes: visit.patientNotes || "",
        claimCode: visit.claimCode || null,
        sortKey: `${visit.date} ${visit.time}`,
      })).sort(byNewest).map(strip),
      prescriptions: records.prescriptions.map((rx) => ({
        code: rx.code,
        patientId: rx.patientId,
        patientName: names.get(rx.patientId) || "",
        prescriber: ClinicRecords.doctor(rx.prescriberId).name,
        issued: rx.issued,
        validUntil: rx.validUntil,
        status: rx.status,
        sentTo: rx.sentTo || null,
        sentToName: rx.sentTo ? ClinicRecords.TARGET_NAMES[rx.sentTo] || rx.sentTo : null,
        sentAt: rx.sentAt || null,
        medicines: rx.medicines.map((medicine) => ({...medicine})),
        sortKey: rx.issued,
      })).sort(byNewest).map(strip),
      labOrders: records.labOrders.map((order) => ({
        code: order.code,
        patientId: order.patientId,
        patientName: names.get(order.patientId) || "",
        orderedBy: ClinicRecords.doctor(order.orderedById).name,
        tests: order.tests.map((code) => ({code: code, name: ClinicData.LAB_TESTS[code] || code})),
        clinicalNote: order.clinicalNote,
        created: order.created,
        status: order.status,
        sentTo: order.sentTo || null,
        sentToName: order.sentTo ? ClinicRecords.TARGET_NAMES[order.sentTo] || order.sentTo : null,
        sentAt: order.sentAt || null,
        sortKey: order.created,
      })).sort(byNewest).map(strip),
      repeatRequests: records.repeatRequests.map((request) => ({
        id: request.id,
        patientId: request.patientId,
        patientName: names.get(request.patientId) || "",
        medicine: request.medicine,
        note: request.note || "",
        fromPrescription: request.fromPrescription || null,
        status: request.status,
        created: request.created,
        sortKey: request.created,
      })).sort(byNewest).map(strip),
      outbound: records.outbound.map((message) => ClinicRecords.outboundRow(message)),
    };
  }

  /**
   * One line of the outbound log, without the message body.
   *
   * :param message: The stored message.
   * :return: The row.
   */
  static outboundRow(message) {
    return {
      id: message.id,
      kind: message.kind,
      ref: message.ref,
      target: message.target,
      targetName: ClinicRecords.TARGET_NAMES[message.target] || message.target,
      status: message.status,
      attempts: message.attempts,
      lastHttpStatus: message.lastHttpStatus ?? null,
      lastError: message.lastError || "",
      createdAt: message.createdAt,
      deliveredAt: message.deliveredAt || null,
    };
  }

  /**
   * A patient's own view of their records: what the hub shows with CareID.
   *
   * :param records: The patient's records only, as for overview().
   * :return: {visits, prescriptions, labOrders, repeatRequests}, without staff-only fields.
   */
  static patientView(records) {
    const all = ClinicRecords.overview({...records, outbound: []});
    const sentStatus = (key) => {
      const messages = records.outbound.filter((message) => message.ref === key);
      return messages.length ? messages[messages.length - 1].status : null;
    };
    return {
      visits: all.visits.map(({patientName, ...visit}) => visit),
      prescriptions: all.prescriptions.map(({patientName, ...rx}) => ({...rx, delivery: sentStatus(rx.code)})),
      labOrders: all.labOrders.map(({patientName, ...order}) => ({...order, delivery: sentStatus(order.code)})),
      repeatRequests: all.repeatRequests.map(({patientName, ...request}) => request),
    };
  }

  /**
   * The signed prescription message for a pharmacy (contract: rx code, patient ID,
   * medicines, prescriber, valid until). rxCode is the receiver's idempotency key.
   *
   * :param rx: The stored prescription.
   * :param pharmacy: The pharmacy's site key.
   * :param sentAt: ISO time.
   * :return: The message body as an object.
   */
  static prescriptionMessage(rx, pharmacy, sentAt) {
    return {
      type: "carerelay.prescription",
      rxCode: rx.code,
      provider: ClinicData.SITE_KEY,
      providerName: ClinicData.FACTS.name,
      pharmacy: pharmacy,
      patientId: rx.patientId,
      prescriber: ClinicRecords.doctor(rx.prescriberId),
      issued: rx.issued,
      validUntil: rx.validUntil,
      medicines: rx.medicines.map((medicine) => ({
        name: medicine.name,
        strength: medicine.strength,
        form: medicine.form,
        quantity: medicine.quantity,
        dosageText: medicine.dosage,
      })),
      sentAt: sentAt,
    };
  }

  /**
   * The signed lab order message (contract: order code, patient ID, tests, short note).
   * orderCode is the receiver's idempotency key.
   *
   * :param order: The stored lab order.
   * :param sentAt: ISO time.
   * :return: The message body as an object.
   */
  static labOrderMessage(order, sentAt) {
    return {
      type: "carerelay.lab-order",
      orderCode: order.code,
      provider: ClinicData.SITE_KEY,
      providerName: ClinicData.FACTS.name,
      patientId: order.patientId,
      tests: [...order.tests],
      clinicalNote: order.clinicalNote,
      orderedBy: ClinicRecords.doctor(order.orderedById),
      sentAt: sentAt,
    };
  }

  /**
   * The basket.add for a completed visit: the bill goes to the patient's claim basket at
   * the registry, never straight to the insurer (docs/care-v2.md rule 4).
   *
   * :param visit: The completed visit.
   * :param ref: The bill's code (the basket's idempotency key).
   * :return: The message body.
   */
  static basketMessage(visit, ref) {
    return {
      type: "basket.add",
      patientId: visit.patientId,
      providerRef: ref,
      serviceCode: "GP-VISIT",
      description: `GP visit at ${ClinicData.FACTS.name}, ${visit.date}`,
      amountCents: ClinicData.CLAIM_PRICES["GP-VISIT"] * 100,
      serviceDate: visit.date,
    };
  }
}
