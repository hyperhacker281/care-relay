// Clearpath Diagnostics' business operations on its own database. The catalogue, sites,
// hours and slot rules are the same modules the page uses (../../js/), so the server and
// the page always agree. In the container, the Dockerfile copies them to /app/js/.
import { LabData } from "../../js/lab-data.js";
import { LabPage } from "../../js/lab-page.js";
import { LabRules } from "../../js/lab-rules.js";
import { newCode } from "./codes.js";
import { Seed } from "./seed.js";

/**
 * Validates requests and runs them on a repository (PgRepository or MemoryRepository).
 * Every method returns {status, body}.
 */
export class LabService {
  static PROVIDER = "lab";
  static NAME = "Clearpath Diagnostics";
  static INSURER = "Meridian Health Mutual";
  static DATA_SOURCE = "live slots from the lab's server";
  /** Who may send lab orders: registry provider types. */
  static ORDERERS = ["clinic", "hospital"];
  /** How long the first claim send may hold the staff answer. */
  static INLINE_SEND_MS = 6000;
  static PATIENT_ID = /^CR-\d{4}$/;
  static CODE = /^[A-Z0-9][A-Z0-9-]{3,39}$/;

  /**
   * :param repo: The repository.
   * :param outbox: The Outbox that sends claims, or null.
   */
  constructor(repo, outbox = null) {
    this.repo = repo;
    this.outbox = outbox;
  }

  // ---- Public reads ----

  /**
   * :return: The public state: facts, dates, catalogue, sites, areas. No patient data.
   */
  state() {
    return {status: 200, body: {ok: true, ...LabPage.stateOf(LabService.DATA_SOURCE)}};
  }

  /**
   * Free slots with places already booked left out.
   *
   * :param query: URLSearchParams with test, date, home, site, area.
   * :return: A promise of the answer.
   */
  async slots(query) {
    for (const key of query.keys()) {
      if (!["test", "date", "home", "site", "area"].includes(key)) {
        return {status: 400, body: {ok: false, reason: `Unknown parameter "${key.slice(0, 20)}".`, field: key.slice(0, 20)}};
      }
    }
    const home = query.get("home");
    if (home !== null && !["0", "1", "true", "false"].includes(home)) {
      return {status: 400, body: {ok: false, reason: "home is 1 or 0.", field: "home"}};
    }
    const args = {
      testCode: String(query.get("test") || "").slice(0, 40),
      date: String(query.get("date") || "").slice(0, 10),
      place: home === "1" || home === "true" ? "home" : "site",
    };
    if (query.get("site")) {
      args.siteId = query.get("site").slice(0, 40);
    }
    if (query.get("area")) {
      args.areaId = query.get("area").slice(0, 40);
    }
    if ((args.place === "home" && args.siteId) || (args.place === "site" && args.areaId)) {
      return {status: 422, body: {ok: false, reason: "Use site for a Clearpath site, area for home collection.", field: args.siteId ? "site" : "area"}};
    }
    const window = LabRules.window();
    const booked = await this.repo.bookedCounts(window.first, window.last);
    const answer = LabRules.findSlots(booked, args);
    if (!answer.ok) {
      return {status: 422, body: answer};
    }
    return {status: 200, body: {...answer, dataSource: LabService.DATA_SOURCE}};
  }

  // ---- Signed orders inbox ----

  /** The fields of a carerelay.lab-order message, as the clinic sends it. */
  static ORDER_FIELDS = ["type", "orderCode", "provider", "providerName", "patientId", "tests", "clinicalNote", "orderedBy", "sentAt"];

  /**
   * Store an order from a verified clinic or hospital. The order code is the idempotency
   * key: the same message again answers 200, another message with that code 409.
   *
   * :param body: The parsed body (its signature already checked).
   * :param sender: The sender's registry record.
   * :return: A promise of the answer.
   */
  async receiveOrder(body, sender) {
    const refusal = LabService.checkOrder(body, sender);
    if (refusal) {
      return {status: refusal.status, body: {ok: false, reason: refusal.reason, field: refusal.field}};
    }
    const order = {
      code: body.orderCode,
      patientId: body.patientId,
      tests: [...new Set(body.tests)],
      sender: sender.key,
      senderName: typeof body.providerName === "string" ? body.providerName.slice(0, 80) : sender.name,
      note: body.clinicalNote ? body.clinicalNote.trim() : "",
      orderedBy: body.orderedBy ? {id: String(body.orderedBy.id || "").slice(0, 40), name: String(body.orderedBy.name || "").slice(0, 80), role: String(body.orderedBy.role || "").slice(0, 40)} : null,
      sentAt: body.sentAt || null,
      receivedAt: new Date().toISOString(),
    };
    return this.repo.withLock(async (tx) => {
      const existing = await tx.getOrder(order.code);
      if (existing) {
        const same = existing.patientId === order.patientId && existing.sender === order.sender
          && JSON.stringify([...existing.tests].sort()) === JSON.stringify([...order.tests].sort());
        return same
          ? {status: 200, body: {ok: true, orderCode: order.code, duplicate: true}}
          : {status: 409, body: {ok: false, reason: "Another order already has this code.", field: "orderCode"}};
      }
      await tx.insertOrder(order);
      return {status: 201, body: {ok: true, orderCode: order.code, received: order.receivedAt}};
    });
  }

  /**
   * :param body: A carerelay.lab-order message.
   * :param sender: The verified sender's registry record.
   * :return: null when acceptable, else {status, reason, field}.
   */
  static checkOrder(body, sender) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 400, reason: "Send a JSON object.", field: null};
    }
    for (const key of Object.keys(body)) {
      if (!LabService.ORDER_FIELDS.includes(key)) {
        return {status: 400, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)};
      }
    }
    if (body.type !== "carerelay.lab-order") {
      return {status: 400, reason: 'type must be "carerelay.lab-order".', field: "type"};
    }
    if (body.provider !== sender.key) {
      return {status: 403, reason: "provider must be the signing sender.", field: "provider"};
    }
    if (typeof body.orderCode !== "string" || !LabService.CODE.test(body.orderCode)) {
      return {status: 400, reason: "orderCode must be 4 to 40 capital letters, digits or dashes.", field: "orderCode"};
    }
    if (typeof body.patientId !== "string" || !LabService.PATIENT_ID.test(body.patientId)) {
      return {status: 400, reason: "patientId must look like CR-1001.", field: "patientId"};
    }
    if (!Array.isArray(body.tests) || body.tests.length < 1 || body.tests.length > 8 || !body.tests.every((code) => typeof code === "string")) {
      return {status: 400, reason: "tests must list 1 to 8 test codes.", field: "tests"};
    }
    const unknown = body.tests.find((code) => !Object.hasOwn(LabData.TESTS, code));
    if (unknown) {
      return {status: 422, reason: `Clearpath does not do the test "${unknown.slice(0, 40)}".`, field: "tests"};
    }
    if (body.clinicalNote !== undefined && (typeof body.clinicalNote !== "string" || body.clinicalNote.length > 500)) {
      return {status: 400, reason: "clinicalNote must be text of at most 500 characters.", field: "clinicalNote"};
    }
    if (body.providerName !== undefined && typeof body.providerName !== "string") {
      return {status: 400, reason: "providerName must be text.", field: "providerName"};
    }
    if (body.orderedBy !== undefined && (body.orderedBy === null || typeof body.orderedBy !== "object" || Array.isArray(body.orderedBy))) {
      return {status: 400, reason: "orderedBy must be an object with id, name and role.", field: "orderedBy"};
    }
    if (body.sentAt !== undefined && (typeof body.sentAt !== "string" || Number.isNaN(Date.parse(body.sentAt)) || body.sentAt.length > 40)) {
      return {status: 400, reason: "sentAt must be an ISO date-time.", field: "sentAt"};
    }
    return null;
  }

  // ---- CareID: the patient's own records ----

  /**
   * The patients a CareID identity may see: itself and its dependants, from the token's
   * guardian_of and the lab's own register.
   *
   * :param identity: {sub, guardianOf}.
   * :return: The patient ids.
   */
  static patientsFor(identity) {
    return [...new Set([identity.sub, ...(identity.guardianOf || []), ...(Seed.GUARDIANS[identity.sub] || [])])];
  }

  /**
   * :param identity: The verified CareID identity.
   * :return: A promise of the orders, with each test's status and the bookings.
   */
  async myOrders(identity) {
    const patients = LabService.patientsFor(identity);
    const orders = await this.repo.listOrders(patients);
    const views = [];
    for (const order of orders) {
      views.push(await this.orderView(this.repo, order, false));
    }
    return {status: 200, body: {ok: true, patientIds: patients, orders: views}};
  }

  /**
   * :param identity: The verified CareID identity.
   * :return: A promise of the released reports.
   */
  async myReports(identity) {
    const patients = LabService.patientsFor(identity);
    const reports = await this.repo.listReports(patients);
    return {status: 200, body: {ok: true, patientIds: patients, reports: reports.map(LabService.reportView)}};
  }

  /** The fields a booking takes. */
  static BOOKING_FIELDS = ["orderCode", "slotId", "tests"];

  /**
   * Book a slot for an order of the signed-in patient or a dependant.
   *
   * :param identity: The verified CareID identity (appointments:write).
   * :param body: {orderCode, slotId, tests?}.
   * :return: A promise of the answer.
   */
  async book(identity, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 400, body: {ok: false, reason: "Send a JSON object.", field: null}};
    }
    for (const key of Object.keys(body)) {
      if (!LabService.BOOKING_FIELDS.includes(key)) {
        return {status: 400, body: {ok: false, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)}};
      }
    }
    if (typeof body.orderCode !== "string" || body.orderCode.length > 40 || typeof body.slotId !== "string" || body.slotId.length > 60) {
      return {status: 400, body: {ok: false, reason: "orderCode and slotId are required text.", field: typeof body.orderCode !== "string" ? "orderCode" : "slotId"}};
    }
    if (body.tests !== undefined && (!Array.isArray(body.tests) || body.tests.length > 8 || !body.tests.every((code) => typeof code === "string"))) {
      return {status: 400, body: {ok: false, reason: "tests must list test codes from the order.", field: "tests"}};
    }
    const slot = LabRules.parseSlot(body.slotId);
    if (!slot) {
      return {status: 422, body: {ok: false, reason: "That slot does not exist. Find a slot first.", field: "slotId"}};
    }
    const dateRefusal = LabRules.checkDate(slot.date);
    if (dateRefusal) {
      return {status: 422, body: dateRefusal};
    }
    const patients = LabService.patientsFor(identity);
    const consent = identity.scope.includes("claims:submit");
    return this.repo.withLock(async (tx) => {
      const order = await tx.getOrder(body.orderCode);
      if (!order || !patients.includes(order.patientId)) {
        return {status: 404, body: {ok: false, reason: "No order with that code for you.", field: "orderCode"}};
      }
      const view = await this.orderView(tx, order, false);
      const open = view.tests.filter((test) => test.status === "ordered").map((test) => test.code);
      let codes;
      if (body.tests) {
        codes = [...new Set(body.tests)];
        const closed = codes.find((code) => !open.includes(code));
        if (closed) {
          return {status: 409, body: {ok: false, reason: order.tests.includes(closed) ? `${closed} on this order is already booked or done.` : `${closed.slice(0, 40)} is not on this order.`, field: "tests"}};
        }
      } else {
        codes = open.filter((code) => LabData.TESTS[code].service === slot.service);
        if (!codes.length) {
          return {status: open.length ? 422 : 409, body: {ok: false, reason: open.length ? "No open test on this order is done in that kind of slot." : "Every test on this order is already booked or done.", field: "slotId"}};
        }
      }
      const fit = LabRules.fits(slot, codes);
      if (!fit.ok) {
        return {status: 422, body: fit};
      }
      const counts = await tx.bookedCounts(slot.date, slot.date);
      if ((counts[body.slotId] || 0) >= slot.capacity) {
        return {status: 409, body: {ok: false, reason: "That slot has just been taken. Find another slot.", field: "slotId"}};
      }
      const booking = {
        id: await this.uniqueCode(tx, "CPD-BK-", "getBooking"),
        orderCode: order.code, patientId: order.patientId, tests: codes, slotId: body.slotId,
        place: slot.place, siteId: slot.siteId || null, areaId: slot.areaId || null, service: slot.service,
        date: slot.date, time: slot.time, end: slot.end, status: "booked", claimsConsent: consent,
        createdAt: new Date().toISOString(), collectedAt: null,
      };
      await tx.insertBooking(booking);
      return {status: 201, body: {ok: true, booking: LabService.bookingView(booking), preparation: codes.map((code) => ({code: code, name: LabData.TESTS[code].name, preparation: LabData.TESTS[code].preparation}))}};
    });
  }

  // ---- Staff ----

  /**
   * :return: A promise of every order, booking and claim, newest first.
   */
  async overview() {
    const orders = await this.repo.listOrders(null);
    const views = [];
    for (const order of orders) {
      views.push(await this.orderView(this.repo, order, true));
    }
    const bookings = await this.repo.listBookings({});
    const claims = await this.repo.listClaims();
    return {status: 200, body: {
      ok: true,
      orders: views,
      bookings: bookings.map(LabService.bookingView),
      claims: claims.map(LabService.claimView),
    }};
  }

  /**
   * Staff: put this site's own records back to the demo's start: the seeded orders
   * (WS-LAB-2M7D, WS-LAB-5H2C, AGH-LAB-8K4N), bookings, reports and claims log, and nothing
   * that arrived later. One transaction in the repository.
   *
   * Without demo (the default) no patient records are left at all.
   *
   * :param options: {demo}: true for the patient demo data.
   * :return: A promise of the answer, with the new staff overview.
   */
  async resetDemo({demo = false} = {}) {
    await this.repo.resetDemo({demo});
    const overview = await this.overview();
    const body = overview.body;
    return {status: 200, body: {...body, reset: {orders: body.orders.length, bookings: body.bookings.length, claims: body.claims.length}}};
  }

  /**
   * Mark a booking's samples as collected (or its scan as done).
   *
   * :param id: The booking id.
   * :return: A promise of the answer.
   */
  async collected(id) {
    return this.repo.withLock(async (tx) => {
      const booking = await tx.getBooking(id);
      if (!booking) {
        return {status: 404, body: {ok: false, reason: "No booking with that id.", field: "id"}};
      }
      if (booking.status !== "booked") {
        return {status: 409, body: {ok: false, reason: `This booking is already ${booking.status}.`, field: "id"}};
      }
      const at = new Date().toISOString();
      await tx.updateBooking(id, {status: "collected", collectedAt: at});
      return {status: 200, body: {ok: true, booking: LabService.bookingView({...booking, status: "collected", collectedAt: at})}};
    });
  }

  /**
   * A walk-in at Clearpath Central: collect the open blood and urine tests of an order
   * now, without a booking made in the hub. Claims then follow the lab's register.
   *
   * :param code: The order code.
   * :return: A promise of the answer.
   */
  async walkIn(code) {
    return this.repo.withLock(async (tx) => {
      const order = await tx.getOrder(code);
      if (!order) {
        return {status: 404, body: {ok: false, reason: "No order with that code.", field: "orderCode"}};
      }
      const view = await this.orderView(tx, order, true);
      const codes = view.tests.filter((test) => test.status === "ordered" && LabData.TESTS[test.code].service === "draw").map((test) => test.code);
      if (!codes.length) {
        return {status: 409, body: {ok: false, reason: "This order has no open blood or urine test.", field: "orderCode"}};
      }
      const now = new Date().toISOString();
      const time = now.slice(11, 16);
      const booking = {
        id: await this.uniqueCode(tx, "CPD-BK-", "getBooking"),
        orderCode: order.code, patientId: order.patientId, tests: codes, slotId: `walkin.central.${now.slice(0, 10)}.${time.replace(":", "")}`,
        place: "site", siteId: "central", areaId: null, service: "draw", date: now.slice(0, 10), time: time, end: time,
        status: "collected", claimsConsent: false, createdAt: now, collectedAt: now,
      };
      await tx.insertBooking(booking);
      return {status: 201, body: {ok: true, booking: LabService.bookingView(booking)}};
    });
  }

  /**
   * Release a result (v1, one test of an order): write the report and log the claim as
   * not sent; the lab never claims from the insurer itself.
   *
   * :param code: The order code.
   * :param body: {testCode, values: {analyteKey: number or text}}.
   * :return: A promise of the answer with the report and the claim's status.
   */
  async release(code, body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 400, body: {ok: false, reason: "Send a JSON object.", field: null}};
    }
    for (const key of Object.keys(body)) {
      if (!["testCode", "values"].includes(key)) {
        return {status: 400, body: {ok: false, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)}};
      }
    }
    const decided = await this.repo.withLock(async (tx) => {
      const order = await tx.getOrder(code);
      if (!order) {
        return {answer: {status: 404, body: {ok: false, reason: "No order with that code.", field: "orderCode"}}};
      }
      const testCode = body.testCode ?? (order.tests.length === 1 ? order.tests[0] : undefined);
      if (typeof testCode !== "string" || !order.tests.includes(testCode)) {
        return {answer: {status: 422, body: {ok: false, reason: "Name a test on this order in testCode.", field: "testCode"}}};
      }
      const view = await this.orderView(tx, order, true);
      const status = view.tests.find((test) => test.code === testCode).status;
      if (status === "resulted") {
        return {answer: {status: 409, body: {ok: false, reason: "This test already has a released report.", field: "testCode"}}};
      }
      if (status !== "collected") {
        return {answer: {status: 409, body: {ok: false, reason: "Collect the sample (or do the scan) first.", field: "testCode"}}};
      }
      const values = LabService.checkValues(testCode, body.values);
      if (!values.ok) {
        return {answer: {status: 422, body: values}};
      }
      const now = new Date();
      const report = {
        id: await this.uniqueCode(tx, "CPD-RP-", "getReportById"),
        orderCode: order.code, patientId: order.patientId, testCode: testCode,
        values: values.values, releasedAt: now.toISOString(), claimCode: null,
      };
      const booking = (await tx.listBookings({orderCode: order.code})).find((entry) => entry.status === "collected" && entry.tests.includes(testCode));
      const claim = await this.claimFor(tx, report, booking, now);
      report.claimCode = claim.code;
      await tx.insertReport(report);
      await tx.insertClaim(claim);
      return {report: report, claim: claim};
    });
    if (decided.answer) {
      return decided.answer;
    }
    // The claims log never queues anything for the insurer: there is nothing to send here.
    const claim = decided.claim;
    return {status: 201, body: {ok: true, report: LabService.reportView(decided.report), claim: LabService.claimView(claim)}};
  }

  /**
   * Make the claims-log record for a released report: always not sent, with why.
   *
   * :param tx: The repository in the transaction.
   * :param report: The new report.
   * :param booking: The collection it came from, if any.
   * :param now: The release time.
   * :return: A promise of the claim record.
   */
  async claimFor(tx, report, booking, now) {
    const test = LabData.TESTS[report.testCode];
    const patient = Seed.PATIENTS[report.patientId];
    const code = await this.uniqueCode(tx, "CPD-CL-", "getClaim");
    const claim = {
      code: code, reportId: report.id, orderCode: report.orderCode, patientId: report.patientId,
      memberNumber: patient ? patient.memberNumber : null, serviceCode: report.testCode, amountCents: test.priceCents,
      serviceDate: (booking && booking.collectedAt ? booking.collectedAt : now.toISOString()).slice(0, 10),
      status: "queued", reason: null, attempts: 0, nextAttemptAt: now.toISOString(), lastError: null, sentAt: null,
      payload: null, createdAt: now.toISOString(),
    };
    // CareRelay v2 (docs/care-v2.md rule 4): nothing goes to the insurer by itself. The
    // claims log only records why; bills reach the patient's claim basket from the v2 desk.
    const reason = test.claimable
      ? "Not sent: the lab never claims from the insurer directly. Bills go to the patient's claim basket at the registry; the patient chooses what to send."
      : "Self-pay test: no shared service code, paid at the visit.";
    return {...claim, status: "not_sent", reason: reason, nextAttemptAt: null};
  }

  /**
   * Check the values staff entered for a test.
   *
   * :param testCode: The test.
   * :param values: {analyteKey: value}.
   * :return: {ok: true, values} or a refusal.
   */
  static checkValues(testCode, values) {
    const analytes = LabData.TESTS[testCode].analytes;
    if (!values || typeof values !== "object" || Array.isArray(values)) {
      return {ok: false, reason: "values must be an object of measured values.", field: "values"};
    }
    for (const key of Object.keys(values)) {
      if (!analytes.some((analyte) => analyte.key === key)) {
        return {ok: false, reason: `${testCode} does not measure "${key.slice(0, 40)}".`, field: "values"};
      }
    }
    const clean = {};
    for (const analyte of analytes) {
      const value = values[analyte.key];
      if (analyte.text) {
        if (typeof value !== "string" || !value.trim() || value.length > 600) {
          return {ok: false, reason: `${analyte.label} must be text of 1 to 600 characters.`, field: analyte.key};
        }
        clean[analyte.key] = value.trim();
      } else {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100000) {
          return {ok: false, reason: `${analyte.label} must be a number in ${analyte.unit}.`, field: analyte.key};
        }
        clean[analyte.key] = value;
      }
    }
    return {ok: true, values: clean};
  }

  // ---- Views ----

  /**
   * An order with each test's status: ordered, booked, collected or resulted.
   *
   * :param db: The repository or transaction.
   * :param order: The order record.
   * :param staff: True to include the sender's details for staff.
   * :return: A promise of the view.
   */
  async orderView(db, order, staff) {
    const bookings = await db.listBookings({orderCode: order.code});
    const reports = await db.listReports(null, order.code);
    const tests = order.tests.map((code) => {
      let status = "ordered";
      if (reports.some((report) => report.testCode === code)) {
        status = "resulted";
      } else if (bookings.some((booking) => booking.status === "collected" && booking.tests.includes(code))) {
        status = "collected";
      } else if (bookings.some((booking) => booking.status === "booked" && booking.tests.includes(code))) {
        status = "booked";
      }
      const test = LabData.TESTS[code];
      return {code: code, name: test.name, status: status, preparation: test.preparation, fasting: Boolean(test.fastingHours), homeCollection: test.homeCollection};
    });
    const view = {
      code: order.code, patientId: order.patientId, tests: tests, note: order.note,
      from: order.senderName, receivedAt: order.receivedAt,
      bookings: bookings.map(LabService.bookingView),
    };
    if (staff) {
      view.sender = `${order.senderName} (${order.sender})`;
      view.orderedBy = order.orderedBy;
    }
    return view;
  }

  static bookingView(booking) {
    const where = booking.slotId.startsWith("walkin.")
      ? "Clearpath Central (walk-in)"
      : LabRules.placeLabel(booking.place === "home" ? {place: "home", areaId: booking.areaId} : {place: "site", siteId: booking.siteId});
    return {
      id: booking.id, orderCode: booking.orderCode, patientId: booking.patientId, tests: booking.tests,
      slotId: booking.slotId, place: booking.place, where: where, date: booking.date, dateLabel: LabRules.dayLabel(booking.date),
      time: booking.time, end: booking.end, status: booking.status, claimsConsent: booking.claimsConsent,
      collectedAt: booking.collectedAt,
    };
  }

  /**
   * A released report with units, reference ranges, flags and a plain-language summary.
   *
   * :param report: The stored report.
   * :return: The view.
   */
  static reportView(report) {
    const test = LabData.TESTS[report.testCode];
    const values = test.analytes.map((analyte) => {
      const value = report.values[analyte.key];
      if (analyte.text) {
        return {analyte: analyte.label, value: value, unit: null, referenceRange: null, flag: null};
      }
      let flag = null;
      if (analyte.low !== null && value < analyte.low) {
        flag = "L";
      } else if (analyte.high !== null && value > analyte.high) {
        flag = "H";
      }
      return {analyte: analyte.label, value: value, unit: analyte.unit, referenceRange: LabService.rangeText(analyte), flag: flag};
    });
    const outside = values.filter((value) => value.flag);
    let summary;
    if (test.analytes[0].text) {
      summary = "The radiologist's report is below.";
    } else if (!outside.length) {
      summary = values.length === 1 ? "The value is within the reference range." : `All ${values.length} values are within their reference ranges.`;
    } else {
      summary = `${outside.length} of ${values.length} ${values.length === 1 ? "value is" : "values are"} outside the reference range: `
        + outside.map((value) => `${value.analyte} is ${value.flag === "H" ? "high" : "low"} (${value.value} ${value.unit}; reference ${value.referenceRange})`).join("; ") + ".";
    }
    return {
      id: report.id, orderCode: report.orderCode, patientId: report.patientId,
      test: {code: report.testCode, name: test.name},
      values: values, flags: outside.map((value) => `${value.analyte}: ${value.flag}`),
      releasedAt: report.releasedAt,
      summary: `${summary} This is not a diagnosis: discuss your results with your doctor.`,
      lab: LabService.NAME,
    };
  }

  static rangeText(analyte) {
    if (analyte.low !== null && analyte.high !== null) {
      return `${analyte.low}–${analyte.high} ${analyte.unit}`;
    }
    return analyte.low !== null ? `above ${analyte.low} ${analyte.unit}` : `below ${analyte.high} ${analyte.unit}`;
  }

  static claimView(claim) {
    return {
      code: claim.code, orderCode: claim.orderCode, patientId: claim.patientId, serviceCode: claim.serviceCode,
      amount: LabData.price(claim.amountCents), status: claim.status, reason: claim.reason,
      attempts: claim.attempts, lastError: claim.lastError, sentAt: claim.sentAt, createdAt: claim.createdAt,
      note: claim.reason ?? "Not sent: the lab never sends claims to the insurer; the bill goes to the patient's claim basket.",
    };
  }

  /**
   * :param db: The repository or transaction.
   * :param prefix: Such as "CPD-BK-".
   * :param getter: The repository method that finds an existing record by code.
   * :return: A promise of an unused code.
   */
  async uniqueCode(db, prefix, getter) {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = newCode(prefix);
      if (!(await db[getter](code))) {
        return code;
      }
    }
    throw new Error("Could not make a unique code.");
  }
}
