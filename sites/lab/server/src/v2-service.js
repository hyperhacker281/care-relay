import { createHash } from "node:crypto";
import { LabData } from "../../js/lab-data.js";
import { LabRules } from "../../js/lab-rules.js";
import { LabV2 } from "../../js/lab-v2.js";
import { newCode } from "./codes.js";
import { LabService } from "./lab-service.js";
import { TinyPdf } from "./pdf.js";
import { V2Seed } from "./v2-seed.js";

/**
 * CareRelay v2 at Clearpath (docs/care-v2.md §6 step 3): stored visit slots, patient
 * bookings with a share grant, doctor-booked visits that wait for the patient's consent,
 * the staff desk (consent-gated view of shared data, results with a report file, versioned
 * corrections) and the pushes: the report and the invoice are copied, signed, to the
 * patient's profile at the registry, the patient is notified, and every bill goes to the
 * patient's claim basket. Nothing is ever sent to the insurer.
 *
 * Every answer is {status, body}.
 */
export class LabV2Service {
  static LIVE = "live data from the lab's server";

  static API_HOST = "https://carerelay-api.ritechy.com";

  static INBOX = {
    record_push: "/registry/api/records/inbox",
    notify: "/registry/api/notifications/inbox",
    basket_add: "/registry/api/basket/inbox",
    grant_request: "/registry/api/grants/request",
  };

  /** Report files the lab stores, with the bytes each must start with. */
  static FILE_TYPES = {
    "application/pdf": [0x25, 0x50, 0x44, 0x46],
    "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "image/jpeg": [0xff, 0xd8, 0xff],
  };

  static MAX_FILE = 5 * 1024 * 1024;

  /** Who may book a visit for a patient through the signed inbox. */
  static SENDERS = ["clinic", "hospital"];

  static BOOKING = /^CPB-[A-Z0-9]{6}$/;

  static REPORT = /^CPR-[A-Z0-9]{6}$/;

  static TEXT = (value, max, min = 1) => typeof value === "string" && value.trim().length >= min && value.trim().length <= max;

  /**
   * :param options: repo, outbox (or null), apiHost.
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox ?? null;
    this.apiHost = (options.apiHost || LabV2Service.API_HOST).replace(/\/$/, "");
    this.slotsReadyFor = null;
  }

  static ok(body, status = 200) {
    return {status, body: {ok: true, ...body}};
  }

  static refuse(status, reason, field = undefined) {
    return {status, body: field ? {ok: false, reason, field} : {ok: false, reason}};
  }

  static unknown(body, allowed) {
    const extra = Object.keys(body).find((key) => !allowed.includes(key));
    return extra === undefined ? null : LabV2Service.refuse(422, `Unknown field: ${extra.slice(0, 40)}.`, extra.slice(0, 40));
  }

  now() {
    return LabRules.now();
  }

  today() {
    return LabRules.today();
  }

  /**
   * Keep three weeks of slots stored, once a day. With demo (demo/load), also book
   * today's demo visits.
   *
   * :param demo: True to seed today's demo visits.
   */
  async ensureSlots(demo = false) {
    const today = this.today();
    if (demo || this.slotsReadyFor !== today) {
      const slots = LabV2.generate(today);
      await this.repo.ensureSlots(slots, demo ? V2Seed.today(slots, today) : []);
      this.slotsReadyFor = today;
    }
  }

  /** :return: Free slots later than now, from `fromDate` to the end of `toDate`. */
  async open(fromDate, toDate) {
    await this.ensureSlots();
    const nowKey = LabV2.nowKey(this.now());
    const held = await this.repo.activeHolds(this.now().toISOString());
    return (await this.repo.openSlots(`${fromDate}T00:00:00.000Z`, `${toDate}T23:59:59.999Z`)).filter((slot) => slot.startsAt > nowKey && !held.has(slot.id));
  }

  lastDay() {
    return LabRules.addDays(this.today(), LabV2.WINDOW_DAYS - 1);
  }

  // ---- public ---------------------------------------------------------------------------

  async info() {
    return {status: 200, body: LabV2.catalog(LabV2Service.LIVE)};
  }

  async tests(query) {
    if (query.get("q")) {
      const answer = LabV2.findTests(query.get("q"), LabV2Service.LIVE);
      return {status: answer.ok ? 200 : 422, body: answer};
    }
    const all = LabV2.catalog(LabV2Service.LIVE);
    return LabV2Service.ok({tests: all.tests, lab: all.lab, dataSource: LabV2Service.LIVE});
  }

  static args(query) {
    const args = {};
    for (const name of ["date", "time"]) {
      if (query.get(name)) {
        args[name] = query.get(name).trim();
      }
    }
    if (query.get("test")) {
      args.tests = query.get("test");
    }
    if (query.get("count")) {
      args.count = Number(query.get("count"));
    }
    return args;
  }

  async earliest(query) {
    const answer = LabV2.earliest(await this.open(this.today(), this.lastDay()), LabV2Service.args(query), LabV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  async day(query, check = false) {
    const args = LabV2Service.args(query);
    const bad = LabV2.checkDate(args.date, this.today());
    if (bad) {
      return {status: 422, body: bad};
    }
    const open = await this.open(args.date, args.date);
    const answer = check ? LabV2.checkTime(open, args, LabV2Service.LIVE) : LabV2.onDate(open, args, LabV2Service.LIVE);
    return {status: answer.ok ? 200 : 422, body: answer};
  }

  // ---- views -----------------------------------------------------------------------------

  static view(booking) {
    return {
      code: booking.code, patientId: booking.patientId, slotId: booking.slotId, date: booking.startsAt.slice(0, 10), time: booking.startsAt.slice(11, 16),
      where: `${LabV2.INFO.site}, ${LabV2.INFO.address}`, tests: booking.tests.map((code) => ({code, name: LabData.TESTS[code].name, prep: LabData.TESTS[code].preparation})),
      orderCode: booking.orderCode, bookedBy: booking.bookedBy, requestedBy: booking.requestedBy, note: booking.note, grantCode: booking.grantCode, status: booking.status,
    };
  }

  /** :return: Report versions grouped by code, newest version first, without file bytes. */
  static reportViews(rows) {
    const byCode = new Map();
    for (const row of [...rows].sort((a, b) => b.version - a.version)) {
      if (!byCode.has(row.code)) {
        byCode.set(row.code, {
          code: row.code, version: row.version, bookingCode: row.bookingCode, patientId: row.patientId,
          tests: row.tests.map((code) => ({code, name: LabData.TESTS[code].name})), results: row.results, summary: row.summary, note: row.note,
          releasedAt: row.releasedAt, file: {name: row.fileName, mime: row.mime, bytes: row.file.length, sha256: row.sha256}, versions: [],
        });
      }
      byCode.get(row.code).versions.push({version: row.version, releasedAt: row.releasedAt});
    }
    return [...byCode.values()];
  }

  // ---- patient (CareID) -----------------------------------------------------------------

  async book(identity, body) {
    const bad = LabV2Service.unknown(body, ["slotId", "tests", "orderCode", "patientId", "note", "ref"]);
    if (bad) {
      return bad;
    }
    const patientId = body.patientId ?? identity.sub;
    if (typeof patientId !== "string" || !LabService.patientsFor(identity).includes(patientId)) {
      return LabV2Service.refuse(403, "You can book only for yourself or a child you are the guardian of.", "patientId");
    }
    const filter = Array.isArray(body.tests) && body.tests.length ? LabV2.testFilter(body.tests) : {ok: false, reason: `tests is a list of 1 to 4 codes from: ${LabV2.codes().join(", ")}.`, field: "tests"};
    if (!filter.ok) {
      return LabV2Service.refuse(422, filter.reason, "tests");
    }
    if (body.orderCode !== undefined && (typeof body.orderCode !== "string" || !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(body.orderCode))) {
      return LabV2Service.refuse(422, "orderCode is your doctor's order code, such as WS-LAB-3Q8M.", "orderCode");
    }
    if (body.note !== undefined && !LabV2Service.TEXT(body.note, 160, 0)) {
      return LabV2Service.refuse(422, "The note is text up to 160 characters.", "note");
    }
    await this.ensureSlots();
    const slot = typeof body.slotId === "string" && /^CPS-\d{4}-\d{2}-\d{2}-\d{4}$/.test(body.slotId) ? await this.repo.slot(body.slotId) : null;
    if (!slot) {
      return LabV2Service.refuse(422, "No slot has that id. Find free slots first.", "slotId");
    }
    if (slot.startsAt <= LabV2.nowKey(this.now())) {
      return LabV2Service.refuse(422, "That slot has already started. Pick a later one.", "slotId");
    }
    if (!LabV2.fits(slot, filter.fasting)) {
      return LabV2Service.refuse(422, `A fasting test needs a visit starting by ${LabData.FASTING_LATEST_START}.`, "slotId");
    }
    // Agent mesh: a slot a verified partner holds is booked only with the hold's REF code.
    const heldFor = await this.repo.holdRef(slot.id, this.now().toISOString());
    if (heldFor && body.ref !== heldFor) {
      return LabV2Service.refuse(409, "That slot is on hold for a referral. Book it with the REF code you were given, or pick another.", "ref");
    }
    const booking = {
      code: newCode("CPB-", 6), slotId: slot.id, patientId, orderCode: body.orderCode ?? null, tests: filter.codes, bookedBy: "patient", requestedBy: null,
      note: (body.note || "").trim(), grantCode: null, status: "booked", createdAt: this.now().toISOString(),
    };
    const stored = await this.repo.createV2Booking(booking, "booked");
    if (!stored.ok) {
      return LabV2Service.refuse(409, "That slot has just been taken. Pick another one.", "slotId");
    }
    if (heldFor) {
      await this.repo.releaseHold(slot.id);
    }
    const saved = await this.repo.v2Booking(booking.code);
    const names = filter.codes.map((code) => LabData.TESTS[code].name).join(", ");
    return LabV2Service.ok({
      booking: LabV2Service.view(saved),
      needs: [...LabV2.NEEDS],
      needsWhy: "Medicines, allergies and conditions can change results and how the sample is taken.",
      prep: filter.codes.map((code) => ({code, prep: LabData.TESTS[code].preparation})),
      share: {granteeKey: "lab", purpose: `Clearpath Diagnostics visit on ${saved.startsAt.slice(0, 10)} ${saved.startsAt.slice(11, 16)} (${names})`.slice(0, 160), appointmentRef: booking.code},
    }, 201);
  }

  async own(identity, code) {
    const booking = LabV2Service.BOOKING.test(code) ? await this.repo.v2Booking(code) : null;
    if (!booking || !LabService.patientsFor(identity).includes(booking.patientId)) {
      return {answer: LabV2Service.refuse(404, "You have no lab booking with that code.")};
    }
    return {booking};
  }

  /** The hub tells the lab the grant's code; a doctor-booked visit becomes booked. */
  async setGrant(identity, code, body) {
    const bad = LabV2Service.unknown(body, ["grantCode"]);
    if (bad) {
      return bad;
    }
    if (typeof body.grantCode !== "string" || !/^GR-[A-Z0-9]{4,8}$/.test(body.grantCode)) {
      return LabV2Service.refuse(422, "grantCode is the share grant's code from the registry, such as GR-7K2Q9M.", "grantCode");
    }
    const found = await this.own(identity, code);
    if (found.answer) {
      return found.answer;
    }
    const patch = found.booking.status === "awaiting_patient" ? {grantCode: body.grantCode, status: "booked"} : {grantCode: body.grantCode};
    const done = await this.repo.updateV2Booking(code, patch, ["awaiting_patient", "booked"]);
    if (!done.ok) {
      return LabV2Service.refuse(409, `This booking is ${found.booking.status}.`);
    }
    return LabV2Service.ok({booking: LabV2Service.view(await this.repo.v2Booking(code))});
  }

  async cancel(identity, code) {
    const found = await this.own(identity, code);
    if (found.answer) {
      return found.answer;
    }
    if (found.booking.startsAt <= LabV2.nowKey(this.now())) {
      return LabV2Service.refuse(409, "This visit has already started; call the lab.");
    }
    const done = await this.repo.updateV2Booking(code, {status: "cancelled"}, ["awaiting_patient", "booked"]);
    if (!done.ok) {
      return LabV2Service.refuse(409, `This booking is ${found.booking.status}, so it cannot be cancelled.`);
    }
    return LabV2Service.ok({booking: LabV2Service.view(await this.repo.v2Booking(code))});
  }

  async mine(identity) {
    const ids = LabService.patientsFor(identity);
    return LabV2Service.ok({patientIds: ids, bookings: (await this.repo.v2BookingsFor(ids)).map(LabV2Service.view)});
  }

  async myReports(identity) {
    const ids = LabService.patientsFor(identity);
    return LabV2Service.ok({patientIds: ids, reports: LabV2Service.reportViews(await this.repo.v2Reports({patientIds: ids}))});
  }

  /** :return: One report file (latest version, or `version`), base64. */
  static fileAnswer(rows, code, version) {
    const wanted = version ? rows.filter((row) => row.code === code && row.version === Number(version)) : rows.filter((row) => row.code === code).sort((a, b) => b.version - a.version);
    const row = wanted[0];
    if (!row) {
      return LabV2Service.refuse(404, "No report has that code and version.");
    }
    return LabV2Service.ok({code: row.code, version: row.version, name: row.fileName, mime: row.mime, sha256: row.sha256, dataBase64: Buffer.from(row.file).toString("base64")});
  }

  async myReportFile(identity, code, version) {
    if (!LabV2Service.REPORT.test(code)) {
      return LabV2Service.refuse(404, "No report has that code.");
    }
    return LabV2Service.fileAnswer(await this.repo.v2Reports({patientIds: LabService.patientsFor(identity)}), code, version);
  }

  // ---- signed inbox: a doctor books a visit for the patient -----------------------------

  static INBOX_FIELDS = ["type", "bookingCode", "orderCode", "provider", "providerName", "patientId", "tests", "clinicalNote", "orderedBy", "preferredDate", "sentAt"];

  /**
   * lab.booking from a verified clinic or hospital: hold the earliest suitable slot in
   * status awaiting_patient and ask the registry for the patient's consent (grant.request);
   * the hub PATCHes the grant code when the patient approves.
   *
   * :param body: The message.
   * :param sender: The verified provider listing.
   */
  async inbox(body, sender) {
    const bad = LabV2Service.unknown(body, LabV2Service.INBOX_FIELDS);
    if (bad) {
      return {...bad, status: 400};
    }
    if (body.type !== "lab.booking") {
      return LabV2Service.refuse(422, "type must be \"lab.booking\".", "type");
    }
    if (body.provider !== sender.key) {
      return LabV2Service.refuse(422, "provider must be the sender's own key.", "provider");
    }
    if (typeof body.orderCode !== "string" || !/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(body.orderCode)) {
      return LabV2Service.refuse(422, "orderCode is the sender's order code.", "orderCode");
    }
    if (typeof body.patientId !== "string" || !/^CR-\d{4}$/.test(body.patientId)) {
      return LabV2Service.refuse(422, "patientId is a CareID such as CR-1001.", "patientId");
    }
    const filter = Array.isArray(body.tests) && body.tests.length ? LabV2.testFilter(body.tests) : {ok: false, reason: "tests is a list of test codes."};
    if (!filter.ok) {
      return LabV2Service.refuse(422, filter.reason, "tests");
    }
    if (body.clinicalNote !== undefined && !LabV2Service.TEXT(body.clinicalNote, 300, 0)) {
      return LabV2Service.refuse(422, "clinicalNote is text up to 300 characters.", "clinicalNote");
    }
    if (body.preferredDate !== undefined && !LabRules.isDate(body.preferredDate)) {
      return LabV2Service.refuse(422, "preferredDate is YYYY-MM-DD.", "preferredDate");
    }
    const existing = await this.repo.v2BookingByOrder(body.orderCode, sender.key);
    if (existing) {
      return LabV2Service.ok({duplicate: true, booking: LabV2Service.view(existing)});
    }
    const tomorrow = LabRules.addDays(this.today(), 1);
    const from = body.preferredDate && body.preferredDate > tomorrow ? body.preferredDate : tomorrow;
    const candidates = (await this.open(from, this.lastDay())).filter((slot) => LabV2.fits(slot, filter.fasting));
    const proposed = typeof body.bookingCode === "string" && LabV2Service.BOOKING.test(body.bookingCode) && !(await this.repo.v2Booking(body.bookingCode)) ? body.bookingCode : null;
    const providerName = LabV2Service.TEXT(body.providerName, 80) ? body.providerName.trim() : sender.name;
    const names = filter.codes.map((code) => LabData.TESTS[code].name).join(", ");
    for (const slot of candidates.slice(0, 5)) {
      const booking = {
        code: proposed ?? newCode("CPB-", 6), slotId: slot.id, patientId: body.patientId, orderCode: body.orderCode, tests: filter.codes, bookedBy: "doctor",
        requestedBy: sender.key, note: (body.clinicalNote || "").trim(), grantCode: null, status: "awaiting_patient", createdAt: this.now().toISOString(),
      };
      const when = `${slot.startsAt.slice(0, 10)} ${slot.startsAt.slice(11, 16)}`;
      const request = this.message("grant_request", booking.code, {
        type: "grant.request", patientId: body.patientId, appointmentRef: booking.code, days: 30, itemKinds: [...LabV2.NEEDS],
        purpose: `${providerName} booked Clearpath for you: ${names}, ${when}. Share data?`.slice(0, 160),
      });
      const stored = await this.repo.createV2Booking(booking, "held", [request]);
      if (stored.ok) {
        const delivery = await this.deliverAll(stored.messages);
        return LabV2Service.ok({booking: LabV2Service.view(await this.repo.v2Booking(booking.code)), delivery}, 201);
      }
    }
    return LabV2Service.refuse(409, "No suitable visit is free in the next three weeks.");
  }

  // ---- messages --------------------------------------------------------------------------

  /** A new outbound message (to the registry) to store. */
  message(kind, ref, body) {
    const now = new Date().toISOString();
    return {kind, ref, target: "registry", url: `${this.apiHost}${LabV2Service.INBOX[kind]}`, payload: JSON.stringify(body), status: "queued", attempts: 0, lastError: null, nextAttemptAt: now, createdAt: now, sentAt: null};
  }

  /** Try to deliver stored messages in order, waiting at most 6 s; the outbox keeps going. */
  async deliverAll(messages) {
    const results = [];
    const run = (async () => {
      for (const m of messages) {
        results.push(this.outbox ? await this.outbox.deliver({kind: m.kind, key: m.id, url: m.url, payload: m.payload, attempts: m.attempts}).catch(() => "queued") : "queued");
      }
    })();
    await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 6000).unref())]);
    return messages.map((m, i) => ({kind: m.kind, ref: m.ref, status: results[i] || "queued"}));
  }

  // ---- staff desk ------------------------------------------------------------------------

  async desk(query) {
    const date = query.get("date") || this.today();
    if (!LabRules.isDate(date)) {
      return LabV2Service.refuse(422, "Give the date as YYYY-MM-DD.", "date");
    }
    await this.ensureSlots();
    const rows = await this.repo.v2BookingsOn(date);
    const bookings = [];
    for (const row of rows) {
      const reports = await this.repo.v2Reports({bookingCode: row.code});
      bookings.push({...LabV2Service.view(row), reportVersions: reports.length, consent: row.grantCode ? "shared" : row.status === "awaiting_patient" ? "waiting for the patient" : "nothing shared"});
    }
    return LabV2Service.ok({date, bookings, messages: (await this.repo.v2Messages(20)).map(LabV2Service.messageView)});
  }

  static messageView(m) {
    return {id: m.id, kind: m.kind, ref: m.ref, status: m.status, attempts: m.attempts, lastError: m.lastError, createdAt: m.createdAt, sentAt: m.sentAt};
  }

  /**
   * Read what the patient shared for this booking, from the registry, with a signed GET.
   * Nothing without an approved grant.
   */
  async shared(grantCode) {
    if (!grantCode) {
      return {status: "none", reason: "The patient has not shared anything for this visit."};
    }
    const signer = this.outbox && this.outbox.signer;
    if (!signer) {
      return {status: "unavailable", reason: "The lab's signing key is not configured, so the registry cannot be asked."};
    }
    const path = `/registry/api/grants/${grantCode}/data`;
    const signature = signer.sign(JSON.stringify({method: "GET", path, iat: Math.floor(Date.now() / 1000)}));
    try {
      const response = await this.outbox.fetchFn(`${this.apiHost}${path}`, {
        headers: {accept: "application/json", "x-carerelay-signature": signature, "x-carerelay-provider": "lab"},
        signal: AbortSignal.timeout(8000),
      });
      const answer = await response.json().catch(() => null);
      if (response.ok && answer && answer.ok) {
        return {status: "approved", grant: answer.grant, patient: answer.patient, items: answer.items || [], records: answer.records || []};
      }
      if (response.status === 403 || response.status === 404) {
        return {status: "not_shared", reason: (answer && typeof answer.reason === "string" ? answer.reason : "The patient has not approved sharing.").slice(0, 200)};
      }
      return {status: "unavailable", reason: `The registry answered ${response.status}.`};
    } catch (error) {
      return {status: "unavailable", reason: "The registry could not be reached."};
    }
  }

  async staffBooking(code) {
    const booking = LabV2Service.BOOKING.test(code) ? await this.repo.v2Booking(code) : null;
    if (!booking) {
      return LabV2Service.refuse(404, "No booking has that code.");
    }
    const invoice = await this.repo.v2Invoice(code);
    return LabV2Service.ok({
      booking: LabV2Service.view(booking),
      shared: await this.shared(booking.grantCode),
      reports: LabV2Service.reportViews(await this.repo.v2Reports({bookingCode: code})),
      invoice: invoice ? {code: invoice.code, lines: invoice.lines, totalCents: invoice.totalCents, total: LabData.price(invoice.totalCents)} : null,
      analytes: Object.fromEntries(booking.tests.map((test) => [test, LabData.TESTS[test].analytes.map((a) => ({...a}))])),
    });
  }

  async staffReportFile(code, version) {
    if (!LabV2Service.REPORT.test(code)) {
      return LabV2Service.refuse(404, "No report has that code.");
    }
    return LabV2Service.fileAnswer(await this.repo.v2Reports({code}), code, version);
  }

  /**
   * :param file: {name?, mime, dataBase64}.
   * :return: {buffer, mime, name} or {answer}.
   */
  static decodeFile(file) {
    if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).some((key) => !["name", "mime", "dataBase64"].includes(key))) {
      return {answer: LabV2Service.refuse(422, "file is {name?, mime, dataBase64}.", "file")};
    }
    const magic = LabV2Service.FILE_TYPES[file.mime];
    if (!magic) {
      return {answer: LabV2Service.refuse(422, "The report file must be a PDF, PNG or JPEG.", "file")};
    }
    if (typeof file.dataBase64 !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.dataBase64)) {
      return {answer: LabV2Service.refuse(422, "dataBase64 must be base64 text.", "file")};
    }
    const buffer = Buffer.from(file.dataBase64, "base64");
    if (!buffer.length || buffer.length > LabV2Service.MAX_FILE) {
      return {answer: LabV2Service.refuse(422, "The report file must be at most 5 MB.", "file")};
    }
    if (!magic.every((byte, i) => buffer[i] === byte)) {
      return {answer: LabV2Service.refuse(422, `The file is not really a ${file.mime.split("/")[1].toUpperCase()}.`, "file")};
    }
    if (file.name !== undefined && !LabV2Service.TEXT(file.name, 80)) {
      return {answer: LabV2Service.refuse(422, "The file name is up to 80 characters.", "file")};
    }
    return {buffer, mime: file.mime, name: file.name ? file.name.trim().replace(/[^\w. -]/g, "_") : null};
  }

  /**
   * Release (or correct) the report of a booking: results for every test, an optional
   * uploaded file (else a PDF is written), a new version, then the pushes. The first
   * release also makes the invoice, pushed as a record and added to the claim basket.
   *
   * :param code: The booking code.
   * :param body: {results: {testCode: {analyteKey: value}}, note?, file?}.
   */
  async release(code, body) {
    const bad = LabV2Service.unknown(body, ["results", "note", "file"]);
    if (bad) {
      return bad;
    }
    const booking = LabV2Service.BOOKING.test(code) ? await this.repo.v2Booking(code) : null;
    if (!booking) {
      return LabV2Service.refuse(404, "No booking has that code.");
    }
    if (!["booked", "done"].includes(booking.status)) {
      return LabV2Service.refuse(409, booking.status === "awaiting_patient" ? "The patient has not confirmed this visit yet." : "This booking was cancelled.");
    }
    if (!body.results || typeof body.results !== "object" || Array.isArray(body.results) || Object.keys(body.results).sort().join() !== [...booking.tests].sort().join()) {
      return LabV2Service.refuse(422, `results has one entry per test: ${booking.tests.join(", ")}.`, "results");
    }
    const results = [];
    for (const test of booking.tests) {
      const checked = LabService.checkValues(test, body.results[test]);
      if (!checked.ok) {
        return LabV2Service.refuse(422, `${test}: ${checked.reason}`, "results");
      }
      results.push(LabV2.resultRows(test, checked.values));
    }
    if (body.note !== undefined && !LabV2Service.TEXT(body.note, 600, 0)) {
      return LabV2Service.refuse(422, "The note is text up to 600 characters.", "note");
    }
    const upload = body.file === undefined ? null : LabV2Service.decodeFile(body.file);
    if (upload && upload.answer) {
      return upload.answer;
    }
    const earlier = await this.repo.v2Reports({bookingCode: code});
    const version = earlier.reduce((max, row) => Math.max(max, row.version), 0) + 1;
    const reportCode = earlier[0] ? earlier[0].code : newCode("CPR-", 6);
    const released = new Date().toISOString();
    const names = booking.tests.map((test) => LabData.TESTS[test].name).join(", ");
    const report = {
      code: reportCode, version, bookingCode: code, patientId: booking.patientId, tests: [...booking.tests], results, summary: LabV2.summary(results),
      note: (body.note || "").trim(), releasedAt: released,
    };
    if (upload) {
      const ext = {"application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg"}[upload.mime];
      Object.assign(report, {file: upload.buffer, mime: upload.mime, fileName: upload.name || `${reportCode}-v${version}.${ext}`});
    } else {
      const lines = V2Seed.reportLines(report, booking, booking.patientId, booking.startsAt);
      if (report.note) {
        lines.splice(lines.length - 1, 0, `Note: ${report.note.slice(0, 100)}`);
      }
      Object.assign(report, {file: TinyPdf.page(lines), mime: "application/pdf", fileName: `${reportCode}-v${version}.pdf`});
    }
    report.sha256 = createHash("sha256").update(report.file).digest("hex");
    const date = booking.startsAt.slice(0, 10);
    const messages = [
      this.message("record_push", `${reportCode}@${version}`, {
        type: "record.push", patientId: booking.patientId, issuerRef: reportCode, version, kind: "lab_report", title: `Lab report: ${names}`.slice(0, 120), notify: false,
        summary: {date, lab: LabV2.INFO.name, bookingCode: code, orderCode: booking.orderCode, correction: version > 1, summary: report.summary, note: report.note || null,
          results: results.map((r) => ({code: r.code, name: r.name, values: r.values.map((v) => ({analyte: v.analyte, value: typeof v.value === "string" ? v.value.slice(0, 300) : v.value, unit: v.unit, range: v.referenceRange, flag: v.flag}))}))},
        document: {title: report.fileName, mime: report.mime, dataBase64: report.file.toString("base64")},
      }),
      this.message("notify", `${reportCode}@${version}`, {
        type: "notify", patientId: booking.patientId, kind: "record", linkRef: reportCode,
        title: `Clearpath ${version > 1 ? "corrected" : "released"} your ${names} report`.slice(0, 160),
        body: `${version > 1 ? `Version ${version} replaces the earlier one. ` : ""}${report.summary}`.slice(0, 600),
      }),
    ];
    let invoice = null;
    if (version === 1 && !(await this.repo.v2Invoice(code))) {
      invoice = this.invoiceFor(booking, date);
      messages.push(this.message("record_push", `${invoice.code}@1`, {
        type: "record.push", patientId: booking.patientId, issuerRef: invoice.code, version: 1, kind: "invoice", title: `Invoice ${invoice.code}: ${LabData.price(invoice.totalCents)}`, notify: false,
        summary: {date, lines: invoice.lines, totalCents: invoice.totalCents, currency: "EUR", lab: LabV2.INFO.name, bookingCode: code},
        document: {title: `Invoice ${invoice.code}.pdf`, mime: "application/pdf", dataBase64: invoice.pdf.toString("base64")},
      }));
      invoice.lines.forEach((line, i) => messages.push(this.message("basket_add", `${invoice.code}-${i + 1}`, {
        type: "basket.add", patientId: booking.patientId, providerRef: `${invoice.code}-${i + 1}`, serviceCode: line.serviceCode,
        description: `${line.description}, ${LabV2.INFO.name}`, amountCents: line.amountCents, serviceDate: date, recordRefs: [invoice.code, reportCode],
      })));
    }
    const stored = await this.repo.releaseV2(report, invoice, messages);
    if (!stored.ok) {
      return LabV2Service.refuse(409, "Another version was just released. Open the booking again.");
    }
    const delivery = await this.deliverAll(stored.messages);
    return LabV2Service.ok({
      report: LabV2Service.reportViews([report])[0],
      invoice: invoice ? {code: invoice.code, lines: invoice.lines, totalCents: invoice.totalCents, total: LabData.price(invoice.totalCents)} : null,
      delivery,
    }, 201);
  }

  /** The visit's invoice: one line per test at the catalogue price, with a PDF. */
  invoiceFor(booking, date) {
    const code = newCode("CPD-INV-", 4);
    const lines = booking.tests.map((test) => ({serviceCode: test, description: LabData.TESTS[test].name, amountCents: LabData.TESTS[test].priceCents}));
    const total = lines.reduce((sum, line) => sum + line.amountCents, 0);
    const euro = (cents) => `EUR ${(cents / 100).toFixed(2)}`;
    const pdf = TinyPdf.page([
      "# Clearpath Diagnostics", LabData.FACTS.address, "", `Invoice ${code}`, `Date of service: ${date}`, `Patient: ${booking.patientId}`, `Booking: ${booking.code}`, "",
      ...lines.map((line) => `${line.serviceCode}  ${line.description}  ${euro(line.amountCents)}`), "", `Total: ${euro(total)}`, "",
      "Added to your claim basket at Alderbrook Care Registry. You choose what to send to your insurer.", "Fictional demo document.",
    ]);
    return {code, bookingCode: booking.code, patientId: booking.patientId, lines, totalCents: total, pdf, version: 1};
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
    const unknown = LabV2Service.unknown(body, ["slotId", "date", "ref"]);
    if (unknown) {
      return unknown;
    }
    if (typeof body.ref !== "string" || !/^REF-[A-Z0-9]{6}$/.test(body.ref)) {
      return LabV2Service.refuse(422, "Give the reference as REF- and 6 capital letters or digits, never a patient ID.", "ref");
    }
    if (typeof body.slotId !== "string" || !body.slotId || body.slotId.length > 80) {
      return LabV2Service.refuse(422, "Give the slot ID from a slot search.", "slotId");
    }
    if (typeof body.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
      return LabV2Service.refuse(422, "Give the slot's date as YYYY-MM-DD.", "date");
    }
    const now = this.now();
    const nowIso = now.toISOString();
    if (!(await this.open(body.date, body.date)).some((slot) => slot.id === body.slotId)) {
      return LabV2Service.refuse(409, "That slot is not free any more. Search again.", "slotId");
    }
    if ((await this.repo.activeHolds(nowIso)).size >= LabV2Service.MAX_HOLDS) {
      return LabV2Service.refuse(409, "Too many slots are on hold right now. Try again later.");
    }
    const until = new Date(now.getTime() + LabV2Service.HOLD_MINUTES * 60000).toISOString();
    if (!(await this.repo.addHold(body.slotId, body.ref, until, nowIso))) {
      return LabV2Service.refuse(409, "That slot is already on hold. Search again.", "slotId");
    }
    return LabV2Service.ok({hold: {slotId: body.slotId, date: body.date, ref: body.ref, heldUntil: until}}, 201);
  }
}
