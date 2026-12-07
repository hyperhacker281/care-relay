/**
 * Clearpath Diagnostics' own records about the demo patients: its patient register
 * (insurer plan, member number, claims agreed at the desk) and a few past orders,
 * collections, released reports and claims. Only the lab's own data: nothing here is
 * read from another site.
 */
export class Seed {
  /** The lab's register of the patients it serves. */
  static PATIENTS = {
    "CR-1001": {plan: "Meridian Silver", memberNumber: "MHM-55102", claimsConsent: true},
    "CR-1002": {plan: "Meridian Gold", memberNumber: "MHM-55217", claimsConsent: false},
    "CR-1003": {plan: "Meridian Basic", memberNumber: "MHM-55388", claimsConsent: true},
    "CR-1004": {plan: "Meridian Gold", memberNumber: "MHM-55401", claimsConsent: true},
  };

  /** Guardians in the lab's register: CR-1003 may see CR-1004's orders and reports. */
  static GUARDIANS = {"CR-1003": ["CR-1004"]};

  static ORDERS = [
    {
      code: "WS-LAB-2M7D", patientId: "CR-1001", tests: ["LAB-CBC"], sender: "clinic",
      senderName: "Willow Street Family Clinic", note: "Tiredness for a month. Full blood count.",
      orderedBy: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
      sentAt: "2026-10-01T09:12:00.000Z", receivedAt: "2026-10-01T09:12:02.000Z",
    },
    {
      code: "WS-LAB-5H2C", patientId: "CR-1003", tests: ["LAB-HBA1C"], sender: "clinic",
      senderName: "Willow Street Family Clinic", note: "Yearly HbA1c, diabetes risk follow-up.",
      orderedBy: {id: "dr-okafor", name: "Dr Amara Okafor", role: "GP"},
      sentAt: "2026-10-20T08:40:00.000Z", receivedAt: "2026-10-20T08:40:01.000Z",
    },
    {
      code: "AGH-LAB-8K4N", patientId: "CR-1002", tests: ["LAB-MRI-KNEE"], sender: "hospital",
      senderName: "Alderbrook General Hospital", note: "Right knee pain after a fall. Orthopaedic referral attached. Insurer pre-approval MHM-PA-2219 requested.",
      orderedBy: {id: "dr-lindqvist", name: "Dr Erik Lindqvist", role: "Orthopaedics"},
      sentAt: "2026-11-20T14:05:00.000Z", receivedAt: "2026-11-20T14:05:01.000Z",
    },
  ];

  static BOOKINGS = [
    {
      id: "CPD-BK-7Q2A", orderCode: "WS-LAB-2M7D", patientId: "CR-1001", tests: ["LAB-CBC"],
      slotId: "central.draw.2026-10-05.0800", place: "site", siteId: "central", areaId: null, service: "draw",
      date: "2026-10-05", time: "08:00", end: "08:15", status: "collected", claimsConsent: true,
      createdAt: "2026-10-02T10:00:00.000Z", collectedAt: "2026-10-05T08:06:00.000Z",
    },
    {
      id: "CPD-BK-3W9E", orderCode: "WS-LAB-5H2C", patientId: "CR-1003", tests: ["LAB-HBA1C"],
      slotId: "home.south.2026-10-22.0700", place: "home", siteId: null, areaId: "south", service: "draw",
      date: "2026-10-22", time: "07:00", end: "09:00", status: "collected", claimsConsent: true,
      createdAt: "2026-10-20T12:00:00.000Z", collectedAt: "2026-10-22T07:41:00.000Z",
    },
  ];

  /** Released reports: the values only; the service adds units, ranges, flags and summary. */
  static REPORTS = [
    {id: "CPD-RP-4F8K", orderCode: "WS-LAB-2M7D", patientId: "CR-1001", testCode: "LAB-CBC", values: {haemoglobin: 14.1, wbc: 6.2, platelets: 248, mcv: 88}, releasedAt: "2026-10-05T15:10:00.000Z", claimCode: "CPD-CL-6T3B"},
    {id: "CPD-RP-9N2X", orderCode: "WS-LAB-5H2C", patientId: "CR-1003", testCode: "LAB-HBA1C", values: {hba1c: 46}, releasedAt: "2026-10-23T11:30:00.000Z", claimCode: "CPD-CL-2R7H"},
  ];
}

/**
 * The claims log entries for the seeded reports: both were sent at release.
 *
 * :return: Claim records.
 */
Seed.claims = function claims() {
  const prices = {"LAB-CBC": 1800, "LAB-HBA1C": 2200};
  return Seed.REPORTS.map((report) => ({
    code: report.claimCode, reportId: report.id, orderCode: report.orderCode, patientId: report.patientId,
    memberNumber: Seed.PATIENTS[report.patientId].memberNumber, serviceCode: report.testCode,
    amountCents: prices[report.testCode], serviceDate: report.releasedAt.slice(0, 10), status: "sent", reason: null,
    attempts: 1, nextAttemptAt: null, lastError: null, sentAt: report.releasedAt, payload: null, createdAt: report.releasedAt,
  }));
};
