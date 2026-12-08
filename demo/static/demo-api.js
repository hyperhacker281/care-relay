// The CareRelay demo's sample network, served from the browser.
//
// The original sites call ten provider APIs and the registry over HTTPS. In this
// portfolio demo there is no backend: this classic script runs before any page module and
// answers the same same-origin /<site>/api/... paths from a frozen set of sample records.
// Nothing leaves the page. Each provider site also keeps its own local store, so every
// form, filter and booking screen stays interactive.
(() => {
  "use strict";

  const nativeFetch = window.fetch.bind(window);

  /** The two demo sign-ins, plus the child whose care they can see. */
  const PATIENTS = {
    "CR-1001": {
      id: "CR-1001", name: "Morgan Hale", dob: "1988-04-19", bloodGroup: "O+",
      addressLine: "12 Mill Lane", city: "Alderbrook", lat: 52.0451, lon: -1.2884,
      phone: "555-0148", email: "morgan.hale@example.org",
      emergencyName: "Sam Hale", emergencyPhone: "555-0181",
    },
    "CR-1003": {
      id: "CR-1003", name: "Maria Rossi", dob: "1958-11-02", bloodGroup: "A+",
      addressLine: "5 Orchard Close", city: "Alderbrook", lat: 52.04693, lon: -1.29522,
      phone: "555-0103", email: "maria.rossi@example.org",
      emergencyName: "Luca Rossi", emergencyPhone: "555-0179",
    },
    "CR-1004": {
      id: "CR-1004", name: "Luca Rossi", dob: "2014-06-12", bloodGroup: "A+",
      addressLine: "5 Orchard Close", city: "Alderbrook", lat: 52.04693, lon: -1.29522,
      phone: "555-0179", email: "luca.rossi@example.org",
      emergencyName: "Maria Rossi", emergencyPhone: "555-0103",
    },
  };

  const PASSWORDS = {"CR-1001": "demo-morgan", "CR-1003": "demo-rossi"};

  const MEDS = [{name: "Atorvastatin", strength: "20 mg", form: "tablets", quantity: 28, dosage: "One at night."}];

  const PROVIDERS = [
    {key: "registry", name: "Alderbrook Care Registry", licenceId: "ACR-RG-0001"},
    {key: "hospital", name: "Alderbrook General Hospital", licenceId: "ACR-HS-0012"},
    {key: "clinic", name: "Willow Street Family Clinic", licenceId: "ACR-CL-0108"},
    {key: "bloodbank", name: "Alderbrook Blood Centre", licenceId: "ACR-BB-0022"},
    {key: "donors", name: "Alderbrook Donor Circle", licenceId: "ACR-DN-0044"},
    {key: "pharmacy-linden", name: "Linden Pharmacy", licenceId: "ACR-PH-0417"},
    {key: "pharmacy-harbour", name: "Harbourside Chemist", licenceId: "ACR-PH-0431"},
    {key: "pharmacy-oakfield", name: "Oakfield 24h Pharmacy", licenceId: "ACR-PH-0448"},
    {key: "lab", name: "Clearpath Diagnostics", licenceId: "ACR-LB-0063"},
    {key: "insurer", name: "Meridian Health Mutual", licenceId: "ACR-IN-0089"},
  ].map((provider) => ({
    ...provider,
    origin: `/${provider.key}`,
    status: "verified",
  }));

  const FIXTURES = {
    "GET /registry/api/providers": PROVIDERS,
    "GET /hospital/api/appointments": {ok: true, appointments: [{id: "APT-U7VU2C", patientId: "CR-1004", date: "2026-11-25", dateLabel: "Wed, Nov 25, 2026", time: "09:00", department: "Paediatrics", location: "Level 3, Robin Wing", specialist: "Dr Kofi Mensah", status: "booked", claim: null}]},
    "GET /hospital/api/me/stays": {ok: true, patientIds: ["CR-1003"], beds: [], amenities: []},
    "GET /clinic/api/me/appointments": {ok: true, patientIds: ["CR-1003"], appointments: []},
    "GET /lab/api/me/bookings": {ok: true, patientIds: ["CR-1003"], bookings: []},
    "GET /clinic/api/me/visits": {ok: true, patientIds: ["CR-1003", "CR-1004"], visits: [{id: "WS-V-6R2N", patientId: "CR-1003", doctor: "Dr Priya Raman", date: "2026-12-01", time: "09:00", type: "in-person", reason: "Medicine or repeat prescription review", status: "booked", patientNotes: ""}]},
    "GET /clinic/api/me/prescriptions": {ok: true, patientIds: ["CR-1003", "CR-1004"], prescriptions: [
      {code: "WS-RX-N3W1", patientId: "CR-1003", prescriber: "Dr Priya Raman", issued: "2026-11-23", validUntil: "2027-02-23", status: "issued", sentTo: null, sentToName: null, medicines: MEDS},
      {code: "WS-RX-2C9L", patientId: "CR-1003", prescriber: "Dr Priya Raman", issued: "2026-10-02", validUntil: "2027-01-02", status: "dispensed", sentTo: "pharmacy-linden", sentToName: "Linden Pharmacy", medicines: MEDS},
    ]},
    "GET /clinic/api/me/lab-orders": {ok: true, patientIds: ["CR-1003"], labOrders: [{code: "WS-LAB-7T1K", patientId: "CR-1003", tests: [{code: "LAB-LIPID", name: "Cholesterol (lipid profile)"}], status: "sent", sentToName: "Clearpath Diagnostics"}]},
    "GET /lab/api/my/orders": {ok: true, patientIds: ["CR-1003"], orders: [{code: "WS-LAB-7T1K", patientId: "CR-1003", from: "Willow Street Family Clinic", tests: [{code: "LAB-LIPID", name: "Cholesterol (lipid profile)", status: "ordered", fasting: true}], bookings: []}]},
    "GET /lab/api/my/reports": {ok: true, reports: [{id: "CPD-RP-9N2X", patientId: "CR-1003", test: {code: "LAB-HBA1C", name: "HbA1c"}, flags: ["HbA1c: H"], releasedAt: "2026-10-23T11:30:00.000Z", summary: "HbA1c is high. This is not a diagnosis: discuss your results with your doctor."}]},
    "GET /insurer/api/me/coverage": {ok: true, member: {patientId: "CR-1003", memberNumber: "MHM-55388", planName: "Meridian Basic", deductibleLeft: "€338.00", outOfPocketLeft: "€3,533.00", visitLimits: [{service: "GP visit", used: 1, limit: 4}]}, dependants: ["CR-1004"]},
    "GET /insurer/api/me/coverage?patient=CR-1004": {ok: true, member: {patientId: "CR-1004", memberNumber: "MHM-55401", planName: "Meridian Gold", deductibleLeft: "€0.00", outOfPocketLeft: "€900.00", visitLimits: []}},
    "GET /insurer/api/me/claims": {ok: true, claims: [{claimCode: "CLM-LAB-26-1121", providerName: "Clearpath Diagnostics", patientId: "CR-1003", serviceDate: "2026-11-12", status: "denied", insurerPays: "€0.00", patientPays: "€310.00", lines: [{code: "LAB-MRI-KNEE"}]}], preApprovals: [{id: "PA-26-0041", patientId: "CR-1003", serviceCode: "LAB-MRI-KNEE", provider: "lab", status: "pending", requestedAt: "2026-11-10T09:02:00.000Z"}]},
    "GET /insurer/api/me/claims?patient=CR-1004": {ok: true, claims: [], preApprovals: []},
    "GET /pharmacy-linden/api/me/prescriptions": {ok: true, prescriptions: [
      {rxCode: "WS-RX-L3V9", patientId: "CR-1003", status: "received", medicines: MEDS, validUntil: "2027-02-20", collection: null, claim: null},
      {rxCode: "WS-RX-OLD1", patientId: "CR-1003", status: "dispensed", medicines: MEDS, validUntil: "2027-01-01", collection: null, claim: null},
    ]},
    "GET /pharmacy-harbour/api/me/prescriptions": {ok: true, prescriptions: [{rxCode: "WS-RX-H8D4", patientId: "CR-1004", status: "received", medicines: MEDS, validUntil: "2027-05-21", collection: null, claim: null}]},
    "GET /pharmacy-oakfield/api/me/prescriptions": {ok: true, prescriptions: []},
    "POST /clinic/api/prescriptions/WS-RX-N3W1/send": {ok: true, prescription: {code: "WS-RX-N3W1", status: "sent", sentTo: "pharmacy-harbour"}},
    "POST /pharmacy-harbour/api/reservations": {ok: true, reservation: {rxCode: "WS-RX-H8D4", mode: "delivery", readyFrom: "Wed 25 Nov 2026, 14:00"}},
    "POST /insurer/api/me/pre-approvals": {ok: true, preApproval: {id: "PA-26-0099", status: "pending"}},
    "GET /registry/api/me/profile": {ok: true, dependants: ["CR-1004"], documents: [{id: 3, patientId: "CR-1003", owner: "issuer", issuerKey: "lab", title: "HbA1c", mime: "application/pdf", sizeBytes: 700, sha256: "ab".repeat(32)}],
      patient: {id: "CR-1003", name: "Maria Rossi", dob: "1958-11-02", bloodGroup: "A+", addressLine: "5 Orchard Close", city: "Alderbrook", lat: 52.04693, lon: -1.29522, phone: "555-0103", email: "maria.rossi@example.org",
        insurerKey: "insurer", insurerName: "Meridian Health Mutual", memberNo: "MHM-55388", emergencyName: "Luca Rossi", emergencyPhone: "555-0179"},
      items: [
        {id: 7, patientId: "CR-1003", kind: "condition", label: "Type 2 diabetes", detail: "Diagnosed 2021.", status: "verified", evidenceDocId: null, reviewedBy: "Registry desk", reviewedAt: "2026-11-10T10:00:00.000Z", reviewNote: null},
        {id: 8, patientId: "CR-1003", kind: "medicine", label: "Metformin 500 mg", detail: "", status: "verified", evidenceDocId: null, reviewedBy: "Registry desk", reviewedAt: "2026-11-10T10:00:00.000Z", reviewNote: null},
        {id: 9, patientId: "CR-1003", kind: "condition", label: "High cholesterol", detail: "", status: "self_reported", evidenceDocId: null, reviewedBy: null, reviewedAt: null, reviewNote: null},
      ]},
    "GET /registry/api/me/records": {ok: true, patientId: "CR-1003", records: [{id: 3, patientId: "CR-1003", issuerKey: "lab", issuerName: "Clearpath Diagnostics", issuerRef: "CPD-RP-9N2X", version: 1, kind: "lab_report", title: "HbA1c",
      summary: {date: "2026-10-23", text: "HbA1c is high. Discuss the result with your doctor."}, documentId: 3, superseded: false, createdAt: "2026-10-23T11:30:00.000Z"}]},
    "GET /registry/api/me/grants": {ok: true, patientId: "CR-1003", grants: [{code: "GR-7K2QXM", patientId: "CR-1003", granteeKey: "clinic", granteeName: "Willow Street Family Clinic", purpose: "Medicine review on 1 Dec",
      appointmentRef: "WS-V-6R2N", itemIds: [7, 8], recordIds: [], status: "pending", requestedBy: "provider", expiresAt: "2026-12-25T00:00:00.000Z", createdAt: "2026-11-24T09:00:00.000Z"}]},
    "GET /registry/api/me/basket": {ok: true, patientId: "CR-1003", insurer: {key: "insurer", name: "Meridian Health Mutual", memberNo: "MHM-55388"}, documents: [{id: 3, title: "HbA1c", mime: "application/pdf"}],
      items: [
        {id: 5, patientId: "CR-1003", providerKey: "lab", providerName: "Clearpath Diagnostics", providerRef: "CPD-INV-1", serviceCode: "LAB-HBA1C", description: "HbA1c", amountCents: 2200, amount: "€22.00", serviceDate: "2026-10-23", documentIds: [3], include: true, status: "draft", claimRef: null, note: null},
        {id: 6, patientId: "CR-1003", providerKey: "clinic", providerName: "Willow Street Family Clinic", providerRef: "WS-INV-2", serviceCode: "GP-VISIT", description: "GP visit", amountCents: 4500, amount: "€45.00", serviceDate: "2026-11-01", documentIds: [], include: false, status: "draft", claimRef: null, note: null},
      ],
      readyToSend: {count: 1, totalCents: 2200, total: "€22.00"}},
    "GET /registry/api/me/notifications": {ok: true, unread: 1, notifications: [{id: 11, patientId: "CR-1003", fromKey: "lab", fromName: "Clearpath Diagnostics", kind: "record", title: "Clearpath Diagnostics added your HbA1c", body: "A copy is in your profile.", linkRef: "CPD-RP-9N2X", read: false, createdAt: "2026-11-24T10:00:00.000Z"}]},
    "GET /registry/api/me/threads": {ok: true, threads: [{id: 2, patientId: "CR-1003", partyKey: "insurer", partyName: "Meridian Health Mutual", subject: "Your HbA1c bill", status: "open", messages: [{id: 1, author: "party", body: "Please include the report.", documentId: null}]}]},
    "POST /registry/api/me/basket/send": {ok: true, claimRef: "CLB-TEST01", insurer: "Meridian Health Mutual", sent: [5], total: "€22.00", documents: 1},
    "POST /registry/api/me/grants/GR-7K2QXM/approve": {ok: true, grant: {code: "GR-7K2QXM", patientId: "CR-1003", granteeKey: "clinic", granteeName: "Willow Street Family Clinic", purpose: "Medicine review on 1 Dec",
      appointmentRef: "WS-V-6R2N", itemIds: [7], recordIds: [], status: "approved", requestedBy: "provider", expiresAt: "2026-12-25T00:00:00.000Z"}},
    "POST /registry/api/me/profile/items": {ok: true, item: {id: 20, patientId: "CR-1003", kind: "allergy", label: "Latex", detail: "", status: "self_reported"}},
    "PATCH /registry/api/me/basket/6": {ok: true, item: {id: 6, include: true, status: "draft"}},
    "GET /hospital/api/find?condition=asthma": {ok: true, condition: "asthma", emergency: false, note: "", clinic: {name: "Alderbrook General Hospital", address: "1 Infirmary Road", city: "Alderbrook", lat: 52.06, lon: -1.30},
      specialities: [{code: "paediatrics", name: "Paediatrics", serviceCode: "SPEC-VISIT", priceCents: 9000, needs: ["allergy"], doctors: [{id: "mensah", name: "Dr Kofi Mensah", speciality: "paediatrics", languages: ["English", "Twi"]}]}]},
    "GET /clinic/api/find?condition=asthma": {ok: true, condition: "asthma", emergency: false, note: "", clinic: {name: "Willow Street Family Clinic", address: "14 Willow Street", city: "Alderbrook", lat: 52.0415, lon: -1.285},
      specialities: [{code: "respiratory", name: "Asthma and breathing", serviceCode: "SPEC-VISIT", priceCents: 9000, needs: ["allergy", "medicine", "condition", "vaccination"],
        doctors: [{id: "dr-osei", name: "Dr Kwame Osei", languages: ["English", "Twi", "French"], speciality: "respiratory", bio: "Asthma clinic."}]}]},
    "GET /clinic/api/slots/earliest?doctor=dr-osei": {ok: true, doctors: [{id: "dr-osei", name: "Dr Kwame Osei", slots: [{slotId: "2026-11-30-0830-dr-osei", date: "2026-11-30", time: "08:30", mode: "in-person", doctorId: "dr-osei", doctor: "Dr Kwame Osei"}]}]},
    "GET /clinic/api/slots/check?doctor=dr-osei&date=2026-11-30&time=09%3A15": {ok: true, date: "2026-11-30", time: "09:15", free: false, slots: [], alternatives: [{slotId: "2026-11-30-0830-dr-osei", date: "2026-11-30", time: "08:30", mode: "in-person", doctorId: "dr-osei", doctor: "Dr Kwame Osei"}]},
    "POST /clinic/api/appointments": {ok: true, appointment: {code: "APT-T3ST22", patientId: "CR-1003", slotId: "2026-11-30-0830-dr-osei", date: "2026-11-30", time: "08:30", mode: "in-person",
      doctorId: "dr-osei", doctor: "Dr Kwame Osei", speciality: "respiratory", specialityName: "Asthma and breathing", status: "booked", grantCode: null},
      needs: ["condition", "medicine"], share: {granteeKey: "clinic", purpose: "Asthma and breathing appointment on 2026-11-30 08:30", appointmentRef: "APT-T3ST22"}},
    "POST /registry/api/me/grants": {ok: true, grant: {code: "GR-NEW222", status: "approved"}},
    "PATCH /clinic/api/appointments/APT-T3ST22": {ok: true, appointment: {code: "APT-T3ST22", grantCode: "GR-NEW222"}},
    "GET /lab/api/tests?q=cholesterol": {ok: true, query: "cholesterol", lab: {name: "Clearpath Diagnostics", site: "Clearpath Central", address: "3 Lantern Row", city: "Alderbrook", lat: 52.0389, lon: -1.2791, hours: "Mon–Fri 07:30–16:30; Sat 08:00–12:00"},
      tests: [{code: "LAB-LIPID", name: "Lipid profile (cholesterol)", price: "€24.00", prep: "Fast for 10–12 hours.", fasting: true, turnaroundHours: 24}]},
    "GET /lab/api/slots/earliest?test=LAB-LIPID": {ok: true, note: "A fasting test: only visits starting by 10:30 are listed.", slots: [{slotId: "CPS-2026-11-26-0800", date: "2026-11-26", time: "08:00", minutes: 30, where: "Clearpath Central, 3 Lantern Row"}]},
    "POST /lab/api/me/bookings": {ok: true, booking: {code: "CPB-T3ST01", patientId: "CR-1003", slotId: "CPS-2026-11-26-0800", date: "2026-11-26", time: "08:00", tests: [{code: "LAB-LIPID", name: "Lipid profile (cholesterol)"}], status: "booked", grantCode: null},
      needs: ["medicine", "allergy", "condition"], share: {granteeKey: "lab", purpose: "Clearpath Diagnostics visit on 2026-11-26 08:00 (Lipid profile (cholesterol))", appointmentRef: "CPB-T3ST01"}},
    "PATCH /lab/api/me/bookings/CPB-T3ST01": {ok: true, booking: {code: "CPB-T3ST01", status: "booked", grantCode: "GR-NEW222"}},
    "POST /registry/api/me/grants/GR-LAB777/approve": {ok: true, grant: {code: "GR-LAB777", patientId: "CR-1003", granteeKey: "lab", granteeName: "Clearpath Diagnostics", purpose: "Willow Street Family Clinic booked Clearpath for you",
      appointmentRef: "CPB-DOC123", itemIds: [7], recordIds: [], status: "approved", requestedBy: "provider", expiresAt: "2026-12-25T00:00:00.000Z"}},
    "PATCH /lab/api/me/bookings/CPB-DOC123": {ok: true, booking: {code: "CPB-DOC123", status: "booked", grantCode: "GR-LAB777"}},
  };

  const SMALL_PDF = "JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURlY29kZT4+CnN0cmVhbQp4nDPQM1Qo5ypUMFAwALJMLU31jBQsTAz1LBSKUrnCtRTyuUK4csGsHAA8dg1wCmVuZHN0cmVhbQplbmRvYmoKMyAwIG9iago0CmVuZG9iagoxIDAgb2JqCjw8L1R5cGUvUGFnZS9QYXJlbnQgNSAwIFIvTWVkaWFCb3hbMCAwIDYxMiA3OTJdL1Jlc291cmNlczw8L0ZvbnQ8PC9GMSA2IDAgUj4+Pj4vQ29udGVudCAyIDAgUj4+CmVuZG9iago1IDAgb2JqCjw8L1R5cGUvUGFnZXMvQ291bnQgMS9LaWRzWzEgMCBSXT4+CmVuZG9iago2IDAgb2JqCjw8L1R5cGUvRm9udC9TdWJ0eXBlL1R5cGUxL0Jhc2VGb250L0hlbHZldGljYT4+CmVuZG9iago3IDAgb2JqCjw8L1R5cGUvQ2F0YWxvZy9QYWdlcyA1IDAgUj4+CmVuZG9iagp4cmVmCjAgOAowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAxMzggMDAwMDAgbiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMjI2IDAwMDAwIG4gCjAwMDAwMDAyNDUgMDAwMDAgbiAKMDAwMDAwMDM3NyAwMDAwMCBuIAowMDAwMDAwNDI2IDAwMDAwIG4gCjAwMDAwMDA1MTcgMDAwMDAgbiAKdHJhaWxlcgo8PC9TaXplIDgvUm9vdCA3IDAgUj4+CnN0YXJ0eHJlZgo1OTYKJSVFT0YK";

  const BASE_DAY = Date.UTC(2026, 10, 24, 12);
  const SHIFT = Math.round((Date.now() - BASE_DAY) / 86400000);
  const DATE_KEYS = new Set(["date", "issued", "validUntil", "releasedAt", "createdAt", "expiresAt", "requestedAt", "serviceDate", "reviewedAt", "readyFrom"]);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  let demoCleared = false;
  let sessionId = "CR-1003";

  /**
   * @param {string} id
   * @return {object} A deep clone of the patient details.
   */
  function patientOf(id) {
    return JSON.parse(JSON.stringify(PATIENTS[id] || PATIENTS["CR-1003"]));
  }

  /**
   * Shift a sample date so the demo always looks current.
   *
   * @param {*} value
   * @param {string} key
   * @return {*}
   */
  function shiftValue(value, key) {
    if (typeof value !== "string" || !DATE_KEYS.has(key)) return value;
    const full = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?Z$/.exec(value);
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!full && !day) return value;
    const parts = full || day;
    const year = Number(parts[1]);
    // Dates before 2020 are dates of birth or history: leave them alone.
    if (year < 2020) return value;
    const date = new Date(Date.UTC(year, Number(parts[2]) - 1, Number(parts[3]) + SHIFT,
      full ? Number(full[4]) : 0, full ? Number(full[5]) : 0, full ? Number(full[6]) : 0, full ? Number(full[7] || 0) : 0));
    if (full) return date.toISOString();
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  }

  /**
   * Keep a human date label in step with its date.
   *
   * @param {object} value
   */
  function refreshLabel(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    if (typeof value.date === "string" && typeof value.dateLabel === "string") {
      const d = new Date(`${value.date}T12:00:00Z`);
      if (!Number.isNaN(d.getTime())) {
        value.dateLabel = `${DAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
      }
    }
  }

  /**
   * Copy a sample answer and shift all its dates.
   *
   * @param {*} value
   * @return {*}
   */
  function shiftDates(value) {
    if (Array.isArray(value)) return value.map(shiftDates);
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = shiftValue(item, key);
      if (out[key] && typeof out[key] === "object") out[key] = shiftDates(out[key]);
    }
    refreshLabel(out);
    return out;
  }

  /**
   * Replace the sample patient with the person this request is about.
   *
   * @param {*} value
   * @param {string} target
   * @return {*}
   */
  function forPatient(value, target) {
    let text = JSON.stringify(value);
    if (target === "CR-1001") {
      text = text.split("CR-1003").join("CR-1001").split("CR-1004").join("CR-1001")
        .split("Maria Rossi").join("Morgan Hale").split("Luca Rossi").join("Morgan Hale");
    } else if (target === "CR-1004") {
      text = text.split("CR-1003").join("CR-1004").split("Maria Rossi").join("Luca Rossi");
    }
    const data = JSON.parse(text);
    const person = PATIENTS[target];
    if (!person) return data;
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node.patient && node.patient.id === target) {
        Object.assign(node.patient, {
          name: person.name, dob: person.dob, bloodGroup: person.bloodGroup,
          addressLine: person.addressLine, city: person.city, lat: person.lat, lon: person.lon,
          phone: person.phone, email: person.email,
          emergencyName: person.emergencyName, emergencyPhone: person.emergencyPhone,
        });
      }
      if (Array.isArray(node.dependants)) {
        node.dependants = [...new Set(node.dependants.filter((id) => id !== target))];
      }
      if (Array.isArray(node.patientIds)) {
        node.patientIds = [...new Set(node.patientIds)];
      }
      Object.values(node).forEach(walk);
    };
    walk(data);
    return data;
  }

  /**
   * Empty the care records for the "clear demo data" button.
   *
   * @param {*} value
   * @return {*}
   */
  function emptied(value) {
    if (Array.isArray(value)) return [];
    if (!value || typeof value !== "object") return value;
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (["appointments", "visits", "prescriptions", "labOrders", "orders", "reports", "claims",
        "preApprovals", "beds", "amenities", "bookings", "threads", "notifications", "grants",
        "items", "documents", "dependants", "patientIds"].includes(key)) {
        out[key] = [];
      } else if (key === "unread") {
        out.unread = 0;
      } else if (key === "readyToSend") {
        out.readyToSend = {count: 0, totalCents: 0, total: "€0.00"};
      } else {
        out[key] = emptied(item);
      }
    }
    return out;
  }

  /**
   * @param {string} id
   * @return {object} A signed-looking demo token.
   */
  function tokenFor(id) {
    const encode = (value) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const now = Math.floor(Date.now() / 1000);
    return `${encode({alg: "HS256", typ: "JWT"})}.${encode({sub: id, iss: "registry.demo", iat: now, exp: 4102444800})}.demo-signature`;
  }

  /**
   * @param {*} token
   * @return {string} The patient ID in the token, or the current demo session.
   */
  function idFromToken(token) {
    try {
      const part = String(token || "").split(".")[1];
      if (!part) return sessionId;
      const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
      const claims = JSON.parse(atob(padded));
      return PATIENTS[claims.sub] ? claims.sub : sessionId;
    } catch {
      return sessionId;
    }
  }

  /**
   * @param {object} init
   * @return {Headers}
   */
  function headersOf(init) {
    try {
      return new Headers(init && init.headers || {});
    } catch {
      return new Headers();
    }
  }

  /**
   * @param {object} init
   * @return {object} The parsed JSON body.
   */
  function bodyOf(init) {
    try {
      return init && init.body ? JSON.parse(init.body) : {};
    } catch {
      return {};
    }
  }

  /**
   * @param {*} body
   * @param {number} status
   * @return {Response}
   */
  function json(body, status = 200) {
    return new Response(JSON.stringify(body), {status, headers: {"content-type": "application/json", "cache-control": "no-store"}});
  }

  /**
   * @param {string} org
   * @return {string}
   */
  function nameOf(org) {
    const found = PROVIDERS.find((provider) => provider.key === org);
    return found ? found.name : org;
  }

  /**
   * A date a few days from today, as YYYY-MM-DD.
   *
   * @param {number} days
   * @return {string}
   */
  function dayFromNow(days) {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  /**
   * @param {string} pathname
   * @return {string} The site key in /<key>/api/...
   */
  function orgOf(pathname) {
    return pathname.split("/")[1] || "";
  }

  /**
   * Build a sample slot list for any provider.
   *
   * @param {string} org
   * @param {URLSearchParams} query
   * @return {object}
   */
  function genericSlots(org, query) {
    const date = query.get("date") || dayFromNow(2);
    const time = query.get("time") || "08:30";
    const doctor = query.get("doctor") || "dr-osei";
    const doctorName = doctor === "mensah" ? "Dr Kofi Mensah" : "Dr Kwame Osei";
    const slot = org === "lab"
      ? {slotId: `CPS-${date}-0800`, date, time: "08:00", minutes: 30, where: "Clearpath Central, 3 Lantern Row"}
      : {slotId: `${date}-0830-${doctor}`, date, time: "08:30", mode: "in-person", doctorId: doctor, doctor: doctorName};
    if (query.has("time")) {
      return {ok: true, date, time, free: time === slot.time, slots: time === slot.time ? [slot] : [], alternatives: time === slot.time ? [] : [slot]};
    }
    if (query.has("date") || query.get("path") === "day") {
      return {ok: true, date, slots: [slot]};
    }
    if (org === "lab") {
      return {ok: true, note: "Sample times for the portfolio demo.", slots: [slot]};
    }
    return {ok: true, doctors: [{id: doctor, name: doctorName, slots: [slot]}]};
  }

  /**
   * Build a sample condition result for the finder.
   *
   * @param {string} org
   * @param {URLSearchParams} query
   * @return {object}
   */
  function genericFind(org, query) {
    const condition = query.get("condition") || "your symptom";
    const hospital = org === "hospital";
    return {
      ok: true, condition, emergency: false,
      note: "A sample answer from the demo network. No real clinician has reviewed this.",
      clinic: hospital
        ? {name: "Alderbrook General Hospital", address: "1 Infirmary Road", city: "Alderbrook", lat: 52.06, lon: -1.30}
        : {name: "Willow Street Family Clinic", address: "14 Willow Street", city: "Alderbrook", lat: 52.0415, lon: -1.285},
      specialities: [{
        code: hospital ? "cardiology" : "general",
        name: hospital ? "Cardiology" : "General practice",
        serviceCode: "SPEC-VISIT", priceCents: 9000,
        needs: ["allergy", "medicine", "condition"],
        doctors: [{id: hospital ? "mensah" : "dr-osei", name: hospital ? "Dr Kofi Mensah" : "Dr Kwame Osei",
          speciality: hospital ? "cardiology" : "general", languages: ["English"]}],
      }],
    };
  }

  /**
   * Build a sample medicine stock answer for any pharmacy.
   *
   * @param {string} org
   * @param {object} body
   * @return {object}
   */
  function genericStock(org, body) {
    const prices = {"pharmacy-linden": 540, "pharmacy-harbour": 499, "pharmacy-oakfield": 620};
    const items = Array.isArray(body.items) ? body.items : [];
    return {
      ok: true, pharmacy: nameOf(org), address: "Alderbrook", lat: 52.04 + Math.random() * 0.02, lon: -1.29,
      items: items.map((item) => ({
        name: item.name, strength: item.strength || "", inStock: true, band: "in stock",
        price: `€${(prices[org] || 500) / 100 * (item.qty || 1)}`, priceCents: (prices[org] || 500) * (item.qty || 1),
      })),
    };
  }

  /**
   * @param {string} pathname
   * @param {string} search
   * @param {string} target
   * @return {object|Array}
   */
  function genericWrite(pathname, search, target) {
    const person = patientOf(target);
    if (/\/me\/profile\/items\/\d+$/.test(pathname)) {
      return {ok: true, item: {id: 21, ...person, kind: "note", label: "Updated in the demo", status: "self_reported"}};
    }
    if (/\/me\/profile$/.test(pathname)) {
      return {...FIXTURES["GET /registry/api/me/profile"], patient: {...FIXTURES["GET /registry/api/me/profile"].patient, ...person}};
    }
    if (/\/me\/documents$/.test(pathname)) {
      return {ok: true, document: {id: 99, title: "Uploaded evidence", mime: "application/pdf", sizeBytes: 700}};
    }
    if (/\/me\/notifications\/read$/.test(pathname)) {
      return {ok: true, unread: 0};
    }
    if (/\/me\/basket\/\d+$/.test(pathname)) {
      return {ok: true, item: {id: Number(pathname.split("/").pop()), include: true, status: "draft"}};
    }
    if (/\/me\/basket\/send$/.test(pathname)) {
      return {ok: true, claimRef: "CLB-DEMO01", insurer: "Meridian Health Mutual", sent: [5], total: "€22.00", documents: 1};
    }
    if (/\/me\/grants\/[^/]+\/(approve|decline|revoke)$/.test(pathname)) {
      const parts = pathname.split("/");
      return {ok: true, grant: {code: decodeURIComponent(parts[5]), patientId: target, status: parts[6] === "approve" ? "approved" : "declined",
        granteeName: "Willow Street Family Clinic", purpose: "Demo sharing request", itemIds: [7], recordIds: [],
        expiresAt: "2099-01-01T00:00:00.000Z"}};
    }
    if (/\/me\/grants$/.test(pathname)) {
      return {ok: true, grant: {code: "GR-DEMO01", status: "approved"}};
    }
    if (/\/me\/threads\/\d+\/reply$/.test(pathname)) {
      return {ok: true, message: {id: 9, author: "patient", body: "Thank you."}};
    }
    if (/\/appointments\/[^/]+$/.test(pathname) || /\/me\/bookings\/[^/]+$/.test(pathname)) {
      const code = decodeURIComponent(pathname.split("/").pop());
      const key = pathname.includes("/bookings/") ? "booking" : "appointment";
      return {ok: true, [key]: {code, status: "booked", grantCode: "GR-DEMO01"}};
    }
    if (/\/appointments$/.test(pathname) || /\/me\/bookings$/.test(pathname)) {
      const lab = pathname.startsWith("/lab/");
      return {ok: true, [lab ? "booking" : "appointment"]: {code: lab ? "CPB-DEMO01" : "APT-DEMO01", patientId: target,
        date: dayFromNow(2), time: "08:30", status: "booked", grantCode: null},
        needs: ["allergy", "medicine", "condition"]};
    }
    if (/\/prescriptions\/[^/]+\/send$/.test(pathname)) {
      const code = decodeURIComponent(pathname.split("/").slice(-2)[0]);
      return {ok: true, prescription: {code, status: "sent", sentTo: bodyOf({body: search}).pharmacy || "pharmacy-harbour"}};
    }
    if (/\/reservations$/.test(pathname)) {
      return {ok: true, reservation: {rxCode: "WS-RX-DEMO", mode: "collect", readyFrom: "Today, 15:00"}};
    }
    if (/\/pre-approvals$/.test(pathname)) {
      return {ok: true, preApproval: {id: "PA-26-0099", status: "pending"}};
    }
    if (/\/check_list$/.test(pathname)) {
      return genericStock(orgOf(pathname), {});
    }
    return {ok: true};
  }

  /**
   * Answer one sample API request.
   *
   * @param {string} method
   * @param {URL} url
   * @param {object} init
   * @return {Promise<object>}
   */
  async function answer(method, url, init) {
    const pathname = url.pathname;
    const search = url.search;
    const body = bodyOf(init);
    const headers = headersOf(init);
    const auth = headers.get("authorization") || "";
    const target = idFromToken(auth.replace(/^Bearer\s+/i, ""));

    if (pathname === "/registry/api/careid/login" && method === "POST") {
      const id = String(body.patientId || "").trim().toUpperCase();
      if (!PATIENTS[id] || !PASSWORDS[id]) {
        return {status: 401, body: {ok: false, reason: "Use CR-1001 / demo-morgan or CR-1003 / demo-rossi in this demo."}};
      }
      if (String(body.password || "") !== PASSWORDS[id]) {
        return {status: 401, body: {ok: false, reason: "That password does not match this demo account."}};
      }
      sessionId = id;
      return {body: {ok: true, token: tokenFor(id), expiresAt: "2099-01-01T00:00:00.000Z",
        patient: {id, name: PATIENTS[id].name}, scope: ["records:read"]}};
    }

    if (pathname === "/registry/api/careid/refresh" && method === "POST") {
      return {body: {ok: true, token: tokenFor(target), expiresAt: "2099-01-01T00:00:00.000Z",
        patient: {id: target, name: PATIENTS[target].name}, scope: ["records:read"]}};
    }

    if (/\/api\/demo\/(load|clear)$/.test(pathname) && method === "POST") {
      demoCleared = pathname.endsWith("/clear");
      return {body: {ok: true, cleared: demoCleared}};
    }

    if (method === "GET" && pathname === "/registry/api/providers") {
      return {body: PROVIDERS};
    }

    const key = `${method} ${pathname}${search}`;
    let data;
    let found = Object.hasOwn(FIXTURES, key);

    if (method === "GET" && pathname.startsWith("/registry/") && pathname.includes("/me/documents/")) {
      const id = pathname.split("/").pop();
      return {body: {ok: true, document: {id: Number(id), title: "Sample lab report", mime: "application/pdf", dataBase64: SMALL_PDF}}};
    }

    if (!found && method === "GET" && pathname.startsWith("/lab/") && pathname.endsWith("/tests")) {
      const q = url.searchParams.get("q") || "cholesterol";
      return {body: {ok: true, query: q, lab: {name: "Clearpath Diagnostics", site: "Clearpath Central",
        address: "3 Lantern Row", city: "Alderbrook", lat: 52.0389, lon: -1.2791,
        hours: "Mon–Fri 07:30–16:30; Sat 08:00–12:00"},
        tests: [{code: "LAB-LIPID", name: `${q} (sample panel)`, price: "€24.00", prep: "Fast for 10–12 hours.", fasting: true, turnaroundHours: 24}]}};
    }

    if (!found && method === "GET" && (pathname.endsWith("/find") || pathname.endsWith("/find/"))) {
      return {body: genericFind(orgOf(pathname), url.searchParams)};
    }

    if (!found && method === "GET" && pathname.includes("/slots/")) {
      return {body: genericSlots(orgOf(pathname), url.searchParams)};
    }

    if (!found && method === "POST" && pathname.endsWith("/check_list")) {
      return {body: genericStock(orgOf(pathname), body)};
    }

    if (!found && method === "GET" && search.includes("patient=")) {
      const baseKey = `GET ${pathname}`;
      if (Object.hasOwn(FIXTURES, baseKey)) {
        data = forPatient(FIXTURES[baseKey], url.searchParams.get("patient"));
        found = true;
      }
    }

    if (!found && method === "GET" && Object.hasOwn(FIXTURES, `GET ${pathname}`)) {
      data = forPatient(FIXTURES[`GET ${pathname}`], target);
      found = true;
    }

    if (found) {
      if (!data) data = forPatient(FIXTURES[key], target);
      data = shiftDates(data);
      if (demoCleared) data = emptied(data);
      return {body: data};
    }

    if (method !== "GET") {
      return {body: genericWrite(pathname, search, target)};
    }

    // An endpoint the sample set does not know: answer as an empty success so the
    // original page can still render its own empty state.
    return {body: {ok: true}};
  }

  window.fetch = async function demoFetch(input, init = {}) {
    let url;
    try {
      url = new URL(typeof input === "string" ? input : input && input.url, window.location.href);
    } catch {
      return nativeFetch(input, init);
    }
    if (url.origin !== window.location.origin || !/\/api(\/|$)/.test(url.pathname)) {
      return nativeFetch(input, init);
    }
    try {
      const answerValue = await answer(String(init.method || "GET").toUpperCase(), url, init);
      return json(answerValue.body, answerValue.status || 200);
    } catch (error) {
      console.error("Demo API error", error);
      return json({ok: false, reason: "The sample data could not answer this request."}, 500);
    }
  };

  // A tiny, visible marker that this tab is talking to itself, not to a server.
  window.CareRelayDemo = {patients: Object.keys(PATIENTS), passwords: {...PASSWORDS}, providers: PROVIDERS.map((p) => p.key)};
})();
