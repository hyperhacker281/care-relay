import { HospitalData } from "../../js/hospital-data.js";
import { HospitalRules } from "../../js/hospital-rules.js";
import { HospitalV2 } from "../../js/hospital-v2.js";
import { newCode } from "./codes.js";
import { TinyPdf } from "./pdf.js";

/**
 * CareRelay v2 at the hospital (docs/care-v2.md §6 step 5): who treats what, slots in the
 * clinic's shape, wards and amenities, bed and amenity bookings with CareID, share grants,
 * referrals in from clinics, and the signed pushes after a visit (visit note or discharge
 * summary, invoice, claim basket items). Bills go only to the patient's claim basket at
 * the registry, never straight to the insurer.
 *
 * Every answer is {status, body}.
 */
export class HospitalV2Service {
  static LIVE = "live data from the hospital's server";

  static TEXT = (value, max, min = 1) => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;

  /** :param base: The HospitalService (repo, outbox, now, patientsFor). */
  constructor(base) {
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
      return HospitalV2Service.refuse(422, "Send a JSON object.");
    }
    const extra = Object.keys(body).find((key) => !allowed.includes(key));
    return extra === undefined ? null : HospitalV2Service.refuse(422, `Unknown field: ${extra.slice(0, 40)}.`, extra.slice(0, 40));
  }

  today() {
    return HospitalRules.today(this.base.now());
  }

  // ---- public ---------------------------------------------------------------------------

  async catalog() {
    return {status: 200, body: HospitalV2.catalog(HospitalV2Service.LIVE)};
  }

  async find(query) {
    const answer = HospitalV2.findCare(query.get("condition") || "", HospitalV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  /** Free slots from `from` to `to` (dates), later than now, in time order. */
  async open(from, to) {
    const now = this.today();
    if (this.readyFor !== now.date) {
      await this.base.prepare();
      this.readyFor = now.date;
    }
    const held = await this.repo.activeHolds(this.base.now().toISOString());
    return (await this.repo.freeSlots(from, to)).filter((row) => !held.has(row.id) && (row.date > now.date || (row.date === now.date && row.time > now.time)))
      .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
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
    const today = this.today().date;
    const answer = HospitalV2.earliest(await this.open(today, HospitalRules.addDays(today, HospitalV2.WINDOW_DAYS - 1)), HospitalV2Service.args(query), HospitalV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  async day(query, check = false) {
    const args = HospitalV2Service.args(query);
    const bad = HospitalV2.checkDate(args.date, this.base.now());
    if (bad) {
      return {status: 422, body: bad};
    }
    const open = await this.open(args.date, args.date);
    const answer = check ? HospitalV2.checkTime(open, args, HospitalV2Service.LIVE) : HospitalV2.onDate(open, args, HospitalV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  async wards() {
    const snapshot = await this.repo.snapshot();
    return {status: 200, body: HospitalV2.wards(snapshot.wards, await this.repo.v2Rows("beds", {status: "reserved"}), HospitalV2Service.LIVE)};
  }

  // ---- patient (CareID) -----------------------------------------------------------------

  async patientFor(identity, wanted) {
    const patientId = wanted ?? identity.sub;
    if (typeof patientId !== "string" || !(await this.base.patientsFor(identity)).includes(patientId)) {
      return {answer: HospitalV2Service.refuse(403, "You can book only for yourself or a dependant.", "patientId")};
    }
    return {patientId};
  }

  /**
   * Reserve a bed in a ward for the given dates. A grant (share card) follows, like a visit.
   *
   * :param body: {wardId, fromDate, toDate?, reason?, patientId?}.
   */
  async bookBed(identity, body) {
    const bad = HospitalV2Service.unknown(body, ["wardId", "fromDate", "toDate", "reason", "patientId"]);
    if (bad) {
      return bad;
    }
    const who = await this.patientFor(identity, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const board = (await this.wards()).body.wards;
    const ward = board.find((row) => row.id === body.wardId);
    if (!ward || !ward.bookable) {
      return HospitalV2Service.refuse(422, `wardId is one of: ${board.filter((row) => row.bookable).map((row) => row.id).join(", ")}.`, "wardId");
    }
    const bad2 = HospitalV2.checkDate(body.fromDate, this.base.now());
    if (bad2) {
      return HospitalV2Service.refuse(422, bad2.reason, "fromDate");
    }
    const toDate = body.toDate ?? HospitalRules.addDays(body.fromDate, 1);
    if (!HospitalRules.isDate(toDate) || toDate < body.fromDate || toDate > HospitalRules.addDays(body.fromDate, 30)) {
      return HospitalV2Service.refuse(422, "toDate is YYYY-MM-DD, from fromDate up to 30 days later.", "toDate");
    }
    if (body.reason !== undefined && !HospitalV2Service.TEXT(body.reason, 160, 0)) {
      return HospitalV2Service.refuse(422, "The reason is text up to 160 characters.", "reason");
    }
    if (ward.free < 1) {
      return HospitalV2Service.refuse(409, `${ward.name} has no free bed now. Ask about another ward or call the bed manager.`, "wardId");
    }
    const row = await this.repo.v2Insert("beds", {code: newCode("BED-", 6), patientId: who.patientId, wardId: ward.id, fromDate: body.fromDate, toDate,
      reason: (body.reason || "").trim(), status: "reserved", grantCode: null, createdAt: this.base.now().toISOString()});
    const care = HospitalV2.CARE[ward.department] || HospitalV2.CARE.emergency;
    return HospitalV2Service.ok({
      booking: row, needs: [...care.needs],
      share: {granteeKey: "hospital", purpose: `Bed in ${ward.name} from ${row.fromDate} to ${row.toDate}`, appointmentRef: row.code},
    }, 201);
  }

  /**
   * Book an amenity for a day. A paid one is billed at once: invoice pushed to the profile
   * and a claim basket item at the registry.
   *
   * :param body: {amenity, date, patientId?}.
   */
  async bookAmenity(identity, body) {
    const bad = HospitalV2Service.unknown(body, ["amenity", "date", "patientId"]);
    if (bad) {
      return bad;
    }
    const who = await this.patientFor(identity, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const item = HospitalV2.BOOKABLE.find((row) => row.code === body.amenity);
    if (!item) {
      return HospitalV2Service.refuse(422, `amenity is one of: ${HospitalV2.BOOKABLE.map((row) => row.code).join(", ")}.`, "amenity");
    }
    const bad2 = HospitalV2.checkDate(body.date, this.base.now());
    if (bad2) {
      return HospitalV2Service.refuse(422, bad2.reason, "date");
    }
    const row = await this.repo.v2Insert("amenityBookings", {code: newCode("AMN-", 6), patientId: who.patientId, amenityCode: item.code, onDate: body.date,
      status: "booked", priceCents: item.priceCents, createdAt: this.base.now().toISOString()});
    let invoice = null;
    let delivery = [];
    if (item.priceCents > 0) {
      const bill = this.bill(who.patientId, body.date, [{serviceCode: item.serviceCode, description: item.name, amountCents: item.priceCents}], [], `Booking ${row.code}`);
      invoice = bill.invoice;
      delivery = await this.send(bill.messages);
    }
    return HospitalV2Service.ok({booking: {...row, name: item.name, price: item.priceCents ? HospitalRules.euro(item.priceCents) : "free"}, invoice, delivery}, 201);
  }

  /**
   * The signed-in patient's own bed reservations and amenity bookings (and a dependant's).
   *
   * :param identity: The CareID identity.
   * :return: {patientIds, beds, amenities}.
   */
  async myStays(identity) {
    const allowed = await this.base.patientsFor(identity);
    const wards = (await this.wards()).body.wards;
    const beds = [];
    const amenities = [];
    for (const id of allowed) {
      for (const row of await this.repo.v2Rows("beds", {patientId: id})) {
        const ward = wards.find((w) => w.id === row.wardId);
        beds.push({...row, wardName: ward ? ward.name : row.wardId});
      }
      for (const row of await this.repo.v2Rows("amenityBookings", {patientId: id})) {
        const item = HospitalV2.BOOKABLE.find((a) => a.code === row.amenityCode);
        amenities.push({...row, name: item ? item.name : row.amenityCode, price: row.priceCents ? HospitalRules.euro(row.priceCents) : "free"});
      }
    }
    return HospitalV2Service.ok({patientIds: allowed, beds, amenities});
  }

  /** PATCH appointments/:id or bed-bookings/:code {grantCode}. */
  async setGrant(identity, kind, code, body) {
    const bad = HospitalV2Service.unknown(body, ["grantCode"]);
    if (bad) {
      return bad;
    }
    if (typeof body.grantCode !== "string" || !/^GR-[A-Z0-9]{4,8}$/.test(body.grantCode)) {
      return HospitalV2Service.refuse(422, "grantCode is the share grant's code from the registry, such as GR-7K2Q9M.", "grantCode");
    }
    const allowed = await this.base.patientsFor(identity);
    if (kind === "beds") {
      const row = (await this.repo.v2Rows("beds", {code}))[0];
      if (!row || !allowed.includes(row.patientId)) {
        return HospitalV2Service.refuse(404, "You have no bed booking with that code.");
      }
      return HospitalV2Service.ok({booking: await this.repo.v2Update("beds", code, {grantCode: body.grantCode})});
    }
    const appt = await this.repo.appointment(code);
    if (!appt || !allowed.includes(appt.patientId)) {
      return HospitalV2Service.refuse(404, "You have no appointment with that code.");
    }
    if (appt.status !== "booked") {
      return HospitalV2Service.refuse(409, `This appointment is ${appt.status}.`);
    }
    if (!(await this.repo.v2Update("extras", code, {grantCode: body.grantCode}))) {
      await this.repo.v2Insert("extras", {appointmentId: code, reason: "", grantCode: body.grantCode});
    }
    return HospitalV2Service.ok({appointment: {...await this.base.view(code), grantCode: body.grantCode}});
  }

  /** The bed and amenity bookings of these patients. */
  async bookingsFor(patientIds) {
    const beds = [];
    const amenities = [];
    for (const patientId of patientIds) {
      beds.push(...await this.repo.v2Rows("beds", {patientId}));
      amenities.push(...await this.repo.v2Rows("amenityBookings", {patientId}));
    }
    return {beds, amenities};
  }

  // ---- signed messages in ----------------------------------------------------------------

  /**
   * A referral from a clinic (carerelay.referral): store it once and tell the patient,
   * through the registry, that they can book.
   */
  async referralIn(provider, body) {
    const bad = HospitalV2Service.unknown(body, ["type", "referralCode", "provider", "providerName", "patientId", "speciality", "urgency", "note", "referredBy", "fromAppointment", "sentAt"]);
    if (bad) {
      return bad;
    }
    if (body.type !== "carerelay.referral") {
      return HospitalV2Service.refuse(422, "type must be \"carerelay.referral\".", "type");
    }
    if (typeof body.referralCode !== "string" || !/^[A-Z0-9-]{4,40}$/.test(body.referralCode)) {
      return HospitalV2Service.refuse(422, "referralCode is the sender's code.", "referralCode");
    }
    if (typeof body.patientId !== "string" || !/^CR-\d{4}$/.test(body.patientId)) {
      return HospitalV2Service.refuse(422, "patientId must look like CR-1001.", "patientId");
    }
    if (!HospitalV2Service.TEXT(body.speciality, 60, 2) || !["routine", "soon", "urgent"].includes(body.urgency) || !HospitalV2Service.TEXT(body.note, 600, 2)) {
      return HospitalV2Service.refuse(422, "A referral needs speciality, urgency (routine, soon, urgent) and note.");
    }
    const match = HospitalV2.findCare(body.speciality, "");
    const department = match.ok && match.specialities.length ? match.specialities[0] : null;
    const code = `${provider.key}:${body.referralCode}`.slice(0, 60);
    const row = await this.repo.v2Insert("referrals", {code, fromKey: provider.key, patientId: body.patientId, speciality: body.speciality.trim(), department: department ? department.code : null,
      urgency: body.urgency, note: body.note.trim(), referredBy: HospitalV2Service.TEXT(body.referredBy, 80) ? body.referredBy.trim() : "", status: "received", receivedAt: this.base.now().toISOString()});
    if (!row) {
      return HospitalV2Service.ok({duplicate: true, referral: (await this.repo.v2Rows("referrals", {code}))[0]});
    }
    const from = provider.name || provider.key;
    const where = department ? department.name : body.speciality.trim();
    const delivery = await this.send([this.message("notify", `REF-${body.referralCode}`.slice(0, 40), {
      type: "notify", patientId: body.patientId, kind: "referral", title: `${from} referred you to ${HospitalData.NAME} (${where}). Book a visit?`.slice(0, 160),
      body: `Urgency: ${body.urgency}. Ask the assistant for the earliest ${where} times at ${HospitalData.NAME}.`, linkRef: body.referralCode.slice(0, 40),
    })]);
    return HospitalV2Service.ok({referral: row, delivery}, 201);
  }

  // ---- after a visit ---------------------------------------------------------------------

  /** An outbound_messages row. */
  message(kind, ref, body) {
    const at = this.base.now().toISOString();
    return {id: `${kind}:${ref}`, kind, ref, payload: JSON.stringify(body), status: "queued", attempts: 0, lastError: null, nextAttemptAt: at, sentAt: null, createdAt: at};
  }

  push(patientId, issuerRef, kind, title, summary, document) {
    return this.message("record_push", `${issuerRef}@1`, {type: "record.push", patientId, issuerRef, version: 1, kind, title: title.slice(0, 120), summary, notify: true, document});
  }

  /**
   * An invoice: the PDF pushed to the profile and one claim basket item per line, with the
   * invoice (and any other record refs, such as the visit note) as its documents.
   */
  bill(patientId, date, lines, recordRefs, about) {
    const code = newCode("AGH-INV-", 6);
    const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const euro = (cents) => `EUR ${(cents / 100).toFixed(2)}`;
    const pdf = TinyPdf.page([`# ${HospitalData.NAME}`, `${HospitalV2.INFO.address}, ${HospitalV2.INFO.city}`, "", `Invoice ${code}`, `Date of service: ${date}`, `Patient: ${patientId}`, about, "",
      ...lines.map((line) => `${line.serviceCode}  ${line.description}  ${euro(line.amountCents)}`), "", `Total: ${euro(total)}`, "",
      "Added to your claim basket at Alderbrook Care Registry. You choose what to send to your insurer.", "Fictional demo document."]);
    const messages = [
      this.push(patientId, code, "invoice", `Invoice ${code}: ${euro(total)}`, {date, lines, totalCents: total, currency: "EUR", about}, {title: `Invoice ${code}.pdf`, mime: "application/pdf", dataBase64: pdf.toString("base64")}),
      ...lines.map((line, i) => this.message("basket_add", `${code}-${i + 1}`, {type: "basket.add", patientId, providerRef: `${code}-${i + 1}`, serviceCode: line.serviceCode,
        description: `${line.description}, ${HospitalData.NAME}`.slice(0, 160), amountCents: line.amountCents, serviceDate: date, recordRefs: [code, ...recordRefs]})),
    ];
    return {invoice: {code, lines, totalCents: total, total: HospitalRules.euro(total)}, messages};
  }

  /**
   * Called by HospitalService.complete after the appointment is marked completed: store the
   * visit note (or discharge summary when the patient was admitted) and the invoice, and
   * send the pushes in order.
   */
  async afterVisit(appointment, priced, completion, notes) {
    const admitted = completion.admitDays > 0 || completion.icuDays > 0;
    const kind = admitted ? "discharge" : "visit_note";
    const noteRef = newCode(admitted ? "AGH-DS-" : "AGH-VN-", 6);
    const department = HospitalData.DEPARTMENTS.find((item) => item.id === appointment.departmentId);
    const doctor = HospitalV2.doctor(appointment.specialistId);
    const title = admitted ? `Discharge summary ${noteRef}` : `Visit note ${noteRef}`;
    const summary = (notes.summary || (admitted ? `Admitted ${completion.admitDays + completion.icuDays} day(s); discharged home.` : "Seen in clinic.")).trim();
    const pdf = TinyPdf.page([`# ${HospitalData.NAME}`, title, `Date: ${appointment.date}`, `Patient: ${appointment.patientId}`, `Department: ${department ? department.name : appointment.departmentId}`,
      `Clinician: ${doctor ? doctor.name : appointment.specialistId}`, "", `Summary: ${summary}`, `Diagnosis: ${notes.diagnosis || "-"}`, "", "Fictional demo document."]);
    const lines = priced.services.map((line) => ({serviceCode: line.code, description: `${HospitalData.SERVICE_CODES[line.code]?.label || line.code}${line.quantity > 1 ? ` x ${line.quantity}` : ""}`, amountCents: line.amountCents}));
    const bill = this.bill(appointment.patientId, appointment.date, lines, [noteRef], `Appointment ${appointment.id}, ${department ? department.name : ""}`);
    await this.repo.v2Insert("visits", {appointmentId: appointment.id, patientId: appointment.patientId, kind, noteRef, summary, diagnosis: (notes.diagnosis || "").trim(),
      invoiceCode: bill.invoice.code, lines, totalCents: bill.invoice.totalCents, createdAt: this.base.now().toISOString()});
    const messages = [
      this.push(appointment.patientId, noteRef, kind, `${title}: ${department ? department.name : ""}`, {date: appointment.date, department: department ? department.name : "", clinician: doctor ? doctor.name : "", summary, diagnosis: notes.diagnosis || ""},
        {title: `${title}.pdf`, mime: "application/pdf", dataBase64: pdf.toString("base64")}),
      ...bill.messages,
    ];
    return {record: {kind, ref: noteRef}, invoice: bill.invoice, delivery: await this.send(messages)};
  }

  /** Store the messages, then deliver them in order, answering within 6 seconds. */
  async send(rows) {
    for (const row of rows) {
      await this.repo.v2Insert("outbound", row);
    }
    const statuses = [];
    const run = (async () => {
      for (const row of rows) {
        statuses.push(await this.outbox.deliver({kind: row.kind, key: row.ref, payload: row.payload, attempts: 0}).catch(() => "queued"));
      }
    })();
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 6000).unref())]);
    return rows.map((row, i) => ({kind: row.kind, ref: row.ref, status: statuses[i] || "queued"}));
  }

  /** For the staff overview. */
  async staffLists() {
    return {referrals: await this.repo.v2Rows("referrals"), beds: await this.repo.v2Rows("beds"), visits: (await this.repo.v2Rows("visits")).map((row) => ({...row, total: HospitalRules.euro(row.totalCents)})),
      outbound: (await this.repo.v2Rows("outbound")).map(({payload, ...row}) => row).slice(-50)};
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
    const unknown = HospitalV2Service.unknown(body, ["slotId", "date", "ref"]);
    if (unknown) {
      return unknown;
    }
    if (typeof body.ref !== "string" || !/^REF-[A-Z0-9]{6}$/.test(body.ref)) {
      return HospitalV2Service.refuse(422, "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", "ref");
    }
    if (typeof body.slotId !== "string" || !body.slotId || body.slotId.length > 80) {
      return HospitalV2Service.refuse(422, "Give the slot ID from a slot search.", "slotId");
    }
    if (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
      return HospitalV2Service.refuse(422, "Give the slot's date as YYYY-MM-DD.", "date");
    }
    const now = this.base.now();
    const nowIso = now.toISOString();
    if (!(await this.open(body.date, body.date)).some((slot) => slot.id === body.slotId)) {
      return HospitalV2Service.refuse(409, "That slot is not free any more. Search again.", "slotId");
    }
    if ((await this.repo.activeHolds(nowIso)).size >= HospitalV2Service.MAX_HOLDS) {
      return HospitalV2Service.refuse(409, "Too many slots are on hold right now. Try again later.");
    }
    const until = new Date(now.getTime() + HospitalV2Service.HOLD_MINUTES * 60000).toISOString();
    if (!(await this.repo.addHold(body.slotId, body.ref, until, nowIso))) {
      return HospitalV2Service.refuse(409, "That slot is already on hold. Search again.", "slotId");
    }
    return HospitalV2Service.ok({hold: {slotId: body.slotId, date: body.date, ref: body.ref, heldUntil: until}}, 201);
  }
}
