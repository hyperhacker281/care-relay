// Calls the CareRelay providers' APIs from this page. Private reads and bookings carry the
// patient's CareID token, which only this module adds to a request header. Nothing it
// returns ever contains the token: every result passes through CareApi.safe().
import { HubData } from "./hub-data.js";

/**
 * The hub's own business code: read the patient's care, check and send
 * prescriptions, reservations and pre-approval requests (bookings: ProviderFinder).
 */
export class CareApi {
  /** What a refusal says when nobody is signed in. */
  static SIGN_IN_FIRST = "Sign in first: use the CareID sign-in on this page. The assistant never sees your password or token.";

  /**
   * :param careId: The CareIdClient that holds the token.
   * :param log: The SharingLog.
   * :param fetchFn: fetch, replaceable in tests.
   */
  constructor(careId, log, fetchFn = null) {
    this.careId = careId;
    this.log = log;
    this.fetchFn = fetchFn;
    this.care = null;
    this.rxItems = new Map();
    this.stock = new Map();
    // Set by the page: called when a signed-in page finds its token gone or refused.
    this.onLapsed = null;
  }

  /**
   * :return: The signed-in patient {id, name}, or null.
   */
  patient() {
    return this.careId.getPatient();
  }

  /**
   * Forget what was read for the last patient.
   */
  forget() {
    this.care = null;
  }

  /**
   * Remove the token from anything about to leave this module, as a last guard.
   *
   * :param value: Plain JSON data.
   * :return: The same data, with any copy of the token replaced.
   */
  safe(value) {
    const token = this.careId.getToken();
    const text = JSON.stringify(value);
    if (!token || !text.includes(token)) {
      return value;
    }
    return JSON.parse(text.split(token).join("[hidden]"));
  }

  /**
   * Call one provider API and note it in the sharing log.
   *
   * :param org: The site key.
   * :param method: GET or POST.
   * :param path: The path after the site's API base, with its query.
   * :param options: {body, what, auth (default true), quiet (true: not in the sharing log, for polling)}.
   * :return: {ok: true, data} or {ok: false, status, reason}. Never throws.
   */
  async call(org, method, path, options = {}) {
    const auth = options.auth !== false;
    const headers = {accept: "application/json"};
    if (auth) {
      // A token about to lapse is swapped for a fresh one first, so a busy chat is never signed out.
      if (this.careId.getToken() && this.careId.secondsLeft() < 1800) {
        await this.careId.renew();
      }
      const token = this.careId.getToken();
      if (!token) {
        // The page may show a lapsed session: it asks for the password again, in place.
        this.onLapsed?.();
        return {ok: false, reason: CareApi.SIGN_IN_FIRST};
      }
      headers.Authorization = `Bearer ${token}`;
    }
    const init = {method: method, headers: headers, credentials: "omit"};
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    const name = HubData.nameOf(org);
    const verb = method === "GET" ? (auth ? "Read" : "Public read") : "Sent";
    let response;
    try {
      response = await (this.fetchFn || fetch)(`${HubData.apiBase(org)}/${path}`, init);
    } catch (error) {
      if (!options.quiet) {
        this.log.add({kind: "api", org: name, outcome: "failed", detail: `${options.what} (not reachable)`});
      }
      return {ok: false, reason: `${name} could not be reached. Try again shortly.`};
    }
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    if (!response.ok || !data || data.ok === false) {
      if (!options.quiet) {
        this.log.add({kind: "api", org: name, outcome: "refused", detail: `${options.what} (${response.status})`});
      }
      const reason = data && typeof data.reason === "string" ? data.reason : `${name} answered ${response.status}.`;
      if (response.status === 401 && auth) {
        this.onLapsed?.();
      }
      return {ok: false, status: response.status, reason: reason};
    }
    if (!options.quiet) {
      this.log.add({kind: "api", org: name, outcome: verb.toLowerCase(), detail: options.what});
    }
    return {ok: true, data: data};
  }

  // ---- reading the patient's care ---------------------------------------------------

  /**
   * Gather the signed-in patient's (and dependants') care from every provider.
   *
   * :return: A compact summary, or {ok: false, reason} when nobody is signed in.
   */
  async getMyCare() {
    const patient = this.patient();
    if (!patient) {
      return {ok: false, reason: CareApi.SIGN_IN_FIRST, sites: HubData.siteLinks()};
    }
    const reads = {
      appointments: this.call("hospital", "GET", "appointments", {what: "Your hospital appointments"}),
      visits: this.call("clinic", "GET", "me/visits", {what: "Your clinic visits"}),
      clinicAppts: this.call("clinic", "GET", "me/appointments", {what: "Your clinic appointments"}),
      stays: this.call("hospital", "GET", "me/stays", {what: "Your hospital beds and amenities"}),
      labBookings: this.call("lab", "GET", "me/bookings", {what: "Your lab visits"}),
      clinicRx: this.call("clinic", "GET", "me/prescriptions", {what: "Your clinic prescriptions"}),
      clinicLab: this.call("clinic", "GET", "me/lab-orders", {what: "Your clinic lab orders"}),
      labOrders: this.call("lab", "GET", "my/orders", {what: "Your lab orders"}),
      labReports: this.call("lab", "GET", "my/reports", {what: "Your lab reports"}),
      coverage: this.call("insurer", "GET", "me/coverage", {what: "Your plan and usage"}),
      claims: this.call("insurer", "GET", "me/claims", {what: "Your claims and pre-approvals"}),
    };
    for (const key of HubData.PHARMACIES) {
      reads[key] = this.call(key, "GET", "me/prescriptions", {what: "Your prescriptions here"});
    }
    const got = {};
    for (const [key, promise] of Object.entries(reads)) {
      got[key] = await promise;
    }
    const unavailable = [];
    const pick = (key, org, field) => {
      if (!got[key].ok) {
        unavailable.push({organisation: HubData.nameOf(org), reason: got[key].reason});
        return [];
      }
      return got[key].data[field] || [];
    };
    const patients = new Set([patient.id]);
    for (const key of ["visits", "clinicRx", "labOrders"]) {
      for (const id of (got[key].ok && got[key].data.patientIds) || []) {
        patients.add(id);
      }
    }
    const dependants = (got.coverage.ok && got.coverage.data.dependants) || [];
    dependants.forEach((id) => patients.add(id));
    const summary = {
      ok: true,
      patient: {id: patient.id, name: patient.name},
      dependants: [...patients].filter((id) => id !== patient.id),
      hospital: {appointments: [...pick("appointments", "hospital", "appointments").map(CareApi.appointment),
        ...pick("stays", "hospital", "beds").filter((b) => b.status !== "cancelled").map(CareApi.bedStay),
        ...pick("stays", "hospital", "amenities").filter((b) => b.status !== "cancelled").map(CareApi.amenityStay)]},
      clinic: {
        visits: [...pick("visits", "clinic", "visits").map(CareApi.visit),
          ...pick("clinicAppts", "clinic", "appointments").filter((a) => a.status !== "cancelled").map(CareApi.clinicAppointment)],
        prescriptions: pick("clinicRx", "clinic", "prescriptions").map((r) => {
          // Kept for the stock check before a prescription is sent; not shown to the model.
          this.rxItems.set(r.code, (r.medicines || []).map((m) => ({name: String(m.name), ...(m.strength ? {strength: String(m.strength)} : {}), ...(Number.isInteger(m.quantity) && m.quantity > 0 ? {qty: m.quantity} : {})})));
          return CareApi.clinicRx(r);
        }),
        labOrders: pick("clinicLab", "clinic", "labOrders").map(CareApi.clinicLabOrder),
      },
      pharmacies: HubData.PHARMACIES.map((key) => ({
        pharmacy: key,
        name: HubData.nameOf(key),
        prescriptions: pick(key, key, "prescriptions").map(CareApi.pharmacyRx),
      })),
      lab: {
        orders: [...pick("labOrders", "lab", "orders").map(CareApi.labOrder),
          ...pick("labBookings", "lab", "bookings").filter((b) => b.status !== "cancelled").map(CareApi.labBooking)],
        reports: pick("labReports", "lab", "reports").map(CareApi.labReport),
      },
      insurer: {
        coverage: got.coverage.ok ? [CareApi.coverage(got.coverage.data.member)] : [],
        claims: pick("claims", "insurer", "claims").map(CareApi.claim),
        preApprovals: pick("claims", "insurer", "preApprovals").map(CareApi.preApproval),
      },
    };
    // 404: no plan at Meridian (a patient without insurance), not an error.
    if (!got.coverage.ok && got.coverage.status !== 404) {
      unavailable.push({organisation: HubData.nameOf("insurer"), reason: got.coverage.reason});
    }
    for (const id of dependants) {
      const query = `patient=${encodeURIComponent(id)}`;
      const coverage = await this.call("insurer", "GET", `me/coverage?${query}`, {what: `Plan and usage for ${id}`});
      if (coverage.ok) {
        summary.insurer.coverage.push(CareApi.coverage(coverage.data.member));
      }
      const claims = await this.call("insurer", "GET", `me/claims?${query}`, {what: `Claims for ${id}`});
      if (claims.ok) {
        summary.insurer.claims.push(...(claims.data.claims || []).map(CareApi.claim));
        summary.insurer.preApprovals.push(...(claims.data.preApprovals || []).map(CareApi.preApproval));
      }
    }
    summary.unavailable = unavailable;
    summary.sites = HubData.siteLinks();
    this.care = summary;
    return this.safe(summary);
  }

  /**
   * :param medicines: A list of {name, strength, form, quantity, dosage}; the clinic's formulary
   *   build adds the dosage sentence.
   * :return: One readable line: medicine, strength, form and quantity, then the dosage sentence.
   */
  static medicines(medicines) {
    return (medicines || []).map((m) => `${m.name} ${m.strength || ""} ${m.form || ""} x${m.quantity}${m.dosage ? ` (${m.dosage})` : ""}`.replace(/\s+/g, " ")).join("; ");
  }

  /**
   * The appointment references a provider's row names itself (appointmentRef, appointmentCode,
   * visitId), when it sends any, so the hub can place the row under its visit.
   *
   * :param row: A provider's row.
   * :return: An object with only the references that are text.
   */
  static refs(row) {
    const out = {};
    for (const key of ["appointmentRef", "appointmentCode", "visitId"]) {
      if (typeof row[key] === "string" && row[key]) {
        out[key] = row[key];
      }
    }
    return out;
  }

  /** :return: A compact hospital appointment. */
  static appointment(a) {
    return {id: a.id, patient: a.patientId, when: `${a.dateLabel || a.date} ${a.time}`, department: a.department, specialist: a.specialist, where: a.location, status: a.status, claim: a.claim ? a.claim.status || a.claim.claimCode || "sent" : null};
  }

  /** :return: A hospital bed reservation, in the appointment shape the views use. */
  static bedStay(b) {
    return {id: b.code, patient: b.patientId, when: `${b.fromDate} to ${b.toDate}`, department: "Bed reservation", kind: "bed", specialist: b.reason || "", where: b.wardName, status: b.status, claim: null, ...CareApi.refs(b)};
  }

  /** :return: A hospital amenity booking, in the appointment shape the views use. */
  static amenityStay(a) {
    return {id: a.code, patient: a.patientId, when: a.onDate, department: "Amenity", kind: "amenity", specialist: a.name, where: a.price, status: a.status, claim: null, ...CareApi.refs(a)};
  }

  /** :return: A clinic appointment booked through the hub, in the visit shape the views use. */
  static clinicAppointment(a) {
    return {id: a.code, patient: a.patientId, when: `${a.date} ${a.time}`, doctor: a.doctor, type: [a.specialityName, a.mode].filter(Boolean).join(", "), reason: a.reason, status: a.status};
  }

  /** :return: A lab visit booked through the hub, in the lab-order shape the views use. */
  static labBooking(b) {
    const tests = (b.tests || []).map((t) => (typeof t === "string" ? {code: t, name: t} : t));
    return {
      code: b.code,
      patient: b.patientId,
      orderCode: b.orderCode || undefined,
      ...CareApi.refs(b),
      from: b.bookedBy === "doctor" || b.orderCode ? "Doctor's order" : "You booked",
      tests: tests.map((t) => ({code: t.code, name: t.name || t.code, status: b.status, fasting: Boolean(t.fasting)})),
      bookings: [{id: b.code, when: `${b.date} ${b.time}`, where: b.where || "Clearpath Central", status: b.status}],
    };
  }

  /** :return: A compact clinic visit. */
  static visit(v) {
    return {id: v.id, patient: v.patientId, when: `${v.date} ${v.time}`, doctor: v.doctor, type: v.type, reason: v.reason, status: v.status, notes: v.patientNotes || undefined};
  }

  /** :return: A compact clinic prescription. */
  static clinicRx(r) {
    return {code: r.code, patient: r.patientId, prescriber: r.prescriber, issued: r.issued, validUntil: r.validUntil, status: r.status, sentTo: r.sentToName || null, medicines: CareApi.medicines(r.medicines), ...CareApi.refs(r)};
  }

  /** :return: A compact clinic lab order. */
  static clinicLabOrder(o) {
    return {code: o.code, patient: o.patientId, tests: (o.tests || []).map((t) => t.code).join(", "), status: o.status, sentTo: o.sentToName || null, created: o.created || undefined, ...CareApi.refs(o)};
  }

  /** :return: A compact pharmacy prescription. */
  static pharmacyRx(r) {
    return {rxCode: r.rxCode, patient: r.patientId, status: r.status, medicines: CareApi.medicines(r.medicines), validUntil: r.validUntil, collection: r.collection ? CareApi.flat(r.collection) : null, claim: r.claim ? r.claim.status || "sent" : null, ...CareApi.refs(r)};
  }

  /** :return: A compact lab order. */
  static labOrder(o) {
    return {
      code: o.code,
      patient: o.patientId,
      from: o.from,
      ...CareApi.refs(o),
      tests: (o.tests || []).map((t) => ({code: t.code, name: t.name, status: t.status, fasting: Boolean(t.fasting)})),
      bookings: (o.bookings || []).map((b) => ({id: b.id, when: `${b.dateLabel || b.date} ${b.time}`, where: b.where, status: b.status})),
    };
  }

  /** :return: A compact lab report. */
  static labReport(r) {
    return {id: r.id, patient: r.patientId, test: r.test ? r.test.name : "", testCode: r.test ? r.test.code : undefined, bookingCode: r.bookingCode || undefined, flags: r.flags || [], released: String(r.releasedAt || "").slice(0, 10), summary: r.summary, ...CareApi.refs(r)};
  }

  /** :return: A compact insurance plan with usage. */
  static coverage(m) {
    if (!m) {
      return null;
    }
    return {patient: m.patientId, member: m.memberNumber, plan: m.planName, deductible: m.deductible, deductibleUsed: m.deductibleUsed, deductibleLeft: m.deductibleLeft, outOfPocketLeft: m.outOfPocketLeft, visits: (m.visitLimits || []).map((v) => `${v.service}: ${v.used} of ${v.limit} used`).join("; ")};
  }

  /** :return: A compact claim. */
  static claim(c) {
    return {code: c.claimCode, patient: c.patientId, provider: c.providerName, date: c.serviceDate, status: c.status, insurerPays: c.insurerPays, youPay: c.patientPays, services: (c.lines || []).map((l) => l.code).join(", ")};
  }

  /** :return: A compact pre-approval. */
  static preApproval(p) {
    return {id: p.id, patient: p.patientId, service: p.serviceCode, provider: HubData.nameOf(p.provider), status: p.status, requested: String(p.requestedAt || "").slice(0, 10)};
  }

  /**
   * Keep only an object's short scalar fields.
   *
   * :param value: Any JSON value.
   * :return: A flat object of strings, numbers and booleans.
   */
  static flat(value) {
    const out = {};
    for (const [key, item] of Object.entries(value || {})) {
      if (["string", "number", "boolean"].includes(typeof item) && String(item).length <= 200) {
        out[key] = item;
      }
    }
    return out;
  }

  // ---- checks (read-only, synchronous: site.js builds its dialog from them) ----------

  /**
   * Common start of every check: someone is signed in and their care was read.
   *
   * :return: {ok: false, reason} or null when fine.
   */
  needCare() {
    if (!this.patient()) {
      return {ok: false, reason: CareApi.SIGN_IN_FIRST};
    }
    if (!this.care || this.care.patient.id !== this.patient().id) {
      return {ok: false, reason: "Read the patient's care first with website_get_my_care."};
    }
    return null;
  }

  /**
   * :param patientId: An optional patient ID.
   * :return: The patient this is for, or null when it is not the patient or a dependant.
   */
  forWhom(patientId) {
    const self = this.care.patient;
    if (!patientId || patientId === self.id) {
      return `${self.name} (${self.id})`;
    }
    return this.care.dependants.includes(patientId) ? `${patientId} (dependant)` : null;
  }

  /** :return: {ok, details} for send_prescription. */
  checkSendPrescription(args) {
    const missing = this.needCare();
    if (missing) {
      return missing;
    }
    const rx = this.care.clinic.prescriptions.find((r) => r.code === args.rxCode);
    if (!rx) {
      return {ok: false, reason: `${args.rxCode} is not one of your clinic prescriptions.`};
    }
    if (rx.sentTo) {
      return {ok: false, reason: `${args.rxCode} was already sent to ${rx.sentTo}.`};
    }
    if (!HubData.PHARMACIES.includes(args.pharmacy)) {
      return {ok: false, reason: "Choose Linden Pharmacy, Harbourside Chemist or Oakfield 24h Pharmacy."};
    }
    const stock = this.stock.get(`${args.rxCode}|${args.pharmacy}`);
    if (stock && stock.missing.length) {
      return {ok: false, reason: `${HubData.nameOf(args.pharmacy)} does not have ${stock.missing.join(", ")} in stock, so nothing was sent. ${stock.elsewhere || "Ask where it is available."}`};
    }
    return {ok: true, details: {"Prescription": rx.code, "Medicines": rx.medicines, "Patient": rx.patient, "From": HubData.nameOf("clinic"), "Send to": HubData.nameOf(args.pharmacy), "In stock": stock ? "Checked: everything is in stock" : undefined, "Valid until": rx.validUntil}};
  }

  /** :return: {ok, details} for reserve_at_pharmacy. */
  checkReservation(args) {
    const missing = this.needCare();
    if (missing) {
      return missing;
    }
    const pharmacy = this.care.pharmacies.find((p) => p.pharmacy === args.pharmacy);
    const rx = pharmacy ? pharmacy.prescriptions.find((r) => r.rxCode === args.rxCode) : null;
    if (!rx) {
      return {ok: false, reason: `${args.rxCode} has not reached ${HubData.nameOf(args.pharmacy)}. Send it there first.`};
    }
    if (rx.collection || rx.status === "dispensed") {
      return {ok: false, reason: `${args.rxCode} is already ${rx.collection ? "reserved" : "dispensed"} at ${pharmacy.name}.`};
    }
    if (args.mode !== "collect" && args.pharmacy !== "pharmacy-harbour") {
      return {ok: false, reason: `${pharmacy.name} offers collection only.`};
    }
    if (args.mode === "locker" && !args.lockerId) {
      return {ok: false, reason: "Give the locker (lockerId)."};
    }
    if (args.mode === "delivery" && (!args.zone || !args.slotId || !args.addressLine)) {
      return {ok: false, reason: "Delivery needs a zone, a delivery window (slotId) and an address line."};
    }
    const details = {"Pharmacy": pharmacy.name, "Prescription": rx.rxCode, "Medicines": rx.medicines, "Patient": rx.patient, "How": {collect: "Collect at the counter", locker: `Locker ${args.lockerId}`, delivery: "Home delivery"}[args.mode]};
    if (args.mode === "delivery") {
      details["Zone"] = args.zone;
      details["Window"] = args.slotId;
      details["Address"] = args.addressLine;
    }
    return {ok: true, details: details};
  }

  /** :return: {ok, details} for request_pre_approval. */
  checkPreApproval(args) {
    const missing = this.needCare();
    if (missing) {
      return missing;
    }
    const who = this.forWhom(args.patientId);
    if (!who) {
      return {ok: false, reason: `${args.patientId} is not you or one of your dependants.`};
    }
    const open = this.care.insurer.preApprovals.find((p) => p.service === args.serviceCode && p.status === "pending" && p.patient === (args.patientId || this.care.patient.id));
    if (open) {
      return {ok: false, reason: `Pre-approval ${open.id} for ${args.serviceCode} is already open.`};
    }
    return {ok: true, details: {"Insurer": HubData.nameOf("insurer"), "Service": args.serviceCode, "Provider": HubData.nameOf(args.provider), "Note": args.note || "(none)", "For": who}};
  }

  // ---- operations -------------------------------------------------------------------

  /**
   * Run a check, then send the request.
   *
   * :param check: The check's result.
   * :param org: The site key.
   * :param path: The API path.
   * :param body: The JSON body.
   * :param what: What the sharing log says.
   * :return: A compact receipt, or {ok: false, reason}.
   */
  async send(check, org, path, body, what) {
    if (!check.ok) {
      return check;
    }
    const answer = await this.call(org, "POST", path, {body: body, what: what});
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    const data = answer.data;
    const record = data.appointment || data.visit || data.booking || data.reservation || data.preApproval || data.prescription || data.order || data;
    this.care = null;
    return this.safe({ok: true, organisation: HubData.nameOf(org), done: what, record: CareApi.flat(record), note: "Call website_get_my_care to see the updated records."});
  }

  /**
   * Ask the chosen pharmacy's agent whether it has everything on a prescription, and
   * remember the answer for checkSendPrescription(). When it lacks something, also find
   * which other pharmacy has the whole list. A shop that cannot be reached counts as unknown.
   *
   * :param args: {rxCode, pharmacy}.
   */
  async checkStock(args) {
    this.stock.delete(`${args.rxCode}|${args.pharmacy}`);
    const items = this.rxItems.get(args.rxCode);
    if (!items || !items.length || !HubData.PHARMACIES.includes(args.pharmacy)) {
      return;
    }
    const ask = async (org) => {
      const answer = await this.call(org, "POST", "check_list", {auth: false, body: {items}, what: "Medicine stock check"});
      if (!answer.ok) {
        return null;
      }
      return (answer.data.items || []).map((i, k) => ({inStock: Boolean(i.inStock), name: [items[k] && items[k].name, items[k] && items[k].strength].filter(Boolean).join(" ")}));
    };
    const here = await ask(args.pharmacy);
    if (!here) {
      return;
    }
    const missing = here.filter((i) => !i.inStock).map((i) => i.name);
    let elsewhere = "";
    if (missing.length) {
      const others = await Promise.all(HubData.PHARMACIES.filter((o) => o !== args.pharmacy).map(async (o) => ({o, res: await ask(o)})));
      const full = others.find((x) => x.res && x.res.every((i) => i.inStock));
      elsewhere = full ? `${HubData.nameOf(full.o)} has everything on it.` : "No single pharmacy has everything on it right now.";
    }
    this.stock.set(`${args.rxCode}|${args.pharmacy}`, {missing, elsewhere});
  }

  /** Ask the clinic to send a prescription to a pharmacy, after the stock check. */
  async sendPrescription(args) {
    this.stock.delete(`${args.rxCode}|${args.pharmacy}`);
    // A prescription the plain checks already refuse costs no stock call.
    if (this.checkSendPrescription(args).ok) {
      await this.checkStock(args);
    }
    return this.send(this.checkSendPrescription(args), "clinic", `prescriptions/${encodeURIComponent(args.rxCode)}/send`, {pharmacy: args.pharmacy}, `Asked to send ${args.rxCode} to ${HubData.nameOf(args.pharmacy)}`);
  }

  /** Reserve a prescription at a pharmacy. */
  async reserveAtPharmacy(args) {
    const body = {rxCode: args.rxCode, mode: args.mode};
    for (const key of ["lockerId", "zone", "slotId", "addressLine"]) {
      if (args[key]) {
        body[key] = args[key];
      }
    }
    return this.send(this.checkReservation(args), args.pharmacy, "reservations", body, `Reserved ${args.rxCode} (${args.mode})`);
  }

  /** Ask the insurer for pre-approval. */
  async requestPreApproval(args) {
    const body = {serviceCode: args.serviceCode, provider: args.provider};
    if (args.note) {
      body.note = args.note;
    }
    if (args.patientId) {
      body.patientId = args.patientId;
    }
    return this.send(this.checkPreApproval(args), "insurer", "me/pre-approvals", body, `Asked pre-approval for ${args.serviceCode}`);
  }
}
