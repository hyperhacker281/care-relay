import { createHash, timingSafeEqual } from "node:crypto";
import { ClinicService } from "./clinic-service.js";
import { RateLimiter } from "./rate-limit.js";
import { ProviderThreads } from "./threads.js";
import { ClinicV2Service } from "./v2-service.js";

/**
 * The HTTP API of the Willow Street Family Clinic, served under /clinic/api/.
 *
 * Public:  GET health, GET state, GET slots?date=&type=&doctor=
 * CareID:  POST visits (appointments:write); GET me, me/visits, me/prescriptions,
 *          me/lab-orders, me/repeat-requests (records:read); POST prescriptions/:code/send
 *          (prescriptions:send); POST lab-orders/:code/send (consent:share);
 *          POST repeat-requests (prescriptions:send)
 * Signed:  POST threads/inbox (doc.request from the insurer); staff: GET staff/threads,
 *          POST staff/threads/:id/reply (8 MB, signed doc.reply back)
 * Staff (X-Staff-Code): POST visits/:id/complete, GET staff/overview,
 *          POST outbound/:id/retry, POST staff/reset-demo (= demo/clear)
 * Demo data (public, {} body, 5 a minute per IP): POST demo/load (clinic data + patient
 *          demo data), POST demo/clear (clinic data only, CR-1001 alone and empty)
 *
 * v2 (docs/care-v2.md):
 * Public:  GET catalog, find?condition=, slots/earliest?doctor=&speciality=&count=,
 *          slots/day?date=&doctor=&speciality=, slots/check?date=&time=&doctor=&speciality=
 * CareID:  POST appointments {slotId, reason?, patientId?}, PATCH appointments/:code {grantCode},
 *          POST appointments/:code/cancel (appointments:write); GET me/appointments (records:read)
 * Doctor (X-Doctor-Id + X-Doctor-Pin): GET doctor/me, doctor/today?date=, doctor/appointments/:code,
 *          doctor/appointments/:code/invoice.pdf, doctor/formulary (alias staff/formulary: the medicines,
 *          forms, strengths, dose codes and durations a doctor may choose); POST doctor/appointments/:code/
 *          note|lab-orders|prescriptions|referrals|invoice|blood-requests; PUT doctor/prescriptions/:code.
 *          Prescribing: items are 1 to 6 {medicine, strength, form, doseCode, unitsPerDose, days, note?}
 *          chosen from the formulary (422 naming the field otherwise); the server computes quantity and
 *          dosage text, never accepts free-text dosage or qty.
 */
export class ClinicApi {
  static PREFIX = "/clinic/api";
  static MAX_BODY = 8 * 1024;
  static ORIGINS = ["https://clinic.care.example.invalid", "https://hub.care.example.invalid"];

  /**
   * :param options: repo, outbox, verifier (CareIdVerifier), staffCode, allowedOrigins, apiHost,
   *   log, limits {perMinute, writesPerMinute, staffFailuresPerMinute}, now (ms clock),
   *   clock (Date clock for the service).
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new ClinicService({repo: options.repo, outbox: options.outbox, apiHost: options.apiHost, now: options.clock});
    this.v2 = new ClinicV2Service(this.service);
    this.verifier = options.verifier;
    this.threads = new ProviderThreads({repo: options.repo, outbox: options.outbox, careId: options.verifier, registryUrl: `${this.service.apiHost}/registry/api/threads/inbox`, provider: "clinic", now: options.clock});
    this.staffDigest = options.staffCode ? ClinicApi.digest(options.staffCode) : null;
    this.allowedOrigins = options.allowedOrigins ?? ClinicApi.ORIGINS;
    this.log = options.log ?? ClinicApi.jsonLog;
    const limits = {perMinute: 120, writesPerMinute: 20, staffFailuresPerMinute: 10, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.writeLimiter = new RateLimiter(limits.writesPerMinute, 60000, now);
    this.staffFailures = new RateLimiter(limits.staffFailuresPerMinute, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.handle = this.handle.bind(this);
  }

  static jsonLog(entry) {
    process.stdout.write(`${JSON.stringify({time: new Date().toISOString(), ...entry})}\n`);
  }

  static digest(text) {
    return createHash("sha256").update(String(text)).digest();
  }

  static clientKey(request) {
    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
    return forwarded || String(request.headers["cf-connecting-ip"] || "") || request.socket.remoteAddress || "unknown";
  }

  /**
   * Handle one request. Never throws: every failure becomes a JSON answer.
   */
  async handle(request, response) {
    const started = Date.now();
    let status = 500;
    const path = (request.url || "/").split("?")[0];
    try {
      const answer = await this.route(request, path);
      status = answer.status;
      this.send(request, response, answer);
    } catch (error) {
      this.log({level: "error", msg: "request failed", method: request.method, path: path, error: String(error && error.message || error)});
      this.send(request, response, {status: 500, body: {ok: false, reason: "The clinic's server had a problem. Try again shortly."}});
    } finally {
      // Paths hold visit ids and record codes, never patient details.
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = ClinicApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return ClinicApi.tooMany(general.retryAfterSeconds);
    }
    if (!path.startsWith(`${ClinicApi.PREFIX}/`)) {
      return ClinicApi.notFound();
    }
    const rest = path.slice(ClinicApi.PREFIX.length + 1);
    const query = new URL(request.url, "http://localhost").searchParams;
    const write = async (operation) => {
      const limited = this.writeLimiter.take(key);
      return limited.allowed ? operation() : ClinicApi.tooMany(limited.retryAfterSeconds);
    };
    const careId = (scope, operation) => async () => {
      const checked = await this.verifier.verify(request.headers.authorization, scope);
      if (!checked.ok) {
        return {status: checked.status, body: {ok: false, reason: checked.reason}, headers: checked.status === 401 ? {"www-authenticate": "Bearer"} : {}};
      }
      return operation(checked.identity);
    };
    const staff = (operation) => async () => {
      const refusal = this.checkStaff(request, key);
      return refusal ?? operation();
    };
    const doctor = (operation) => async () => {
      const found = await this.v2.signIn(request.headers["x-doctor-id"], request.headers["x-doctor-pin"]);
      if (found) {
        return operation(found);
      }
      const failures = this.staffFailures.take(key);
      if (!failures.allowed) {
        return ClinicApi.tooMany(failures.retryAfterSeconds);
      }
      return {status: 401, body: {ok: false, reason: "The doctor or PIN is not right."}};
    };
    let match;
    const routes = [];
    const v2 = this.v2;
    const APT = "(APT-[A-Z0-9]{4,8})";
    const own = (kind) => careId("records:read", (identity) => this.service.mine(identity, kind));
    if (rest === "threads/inbox" || rest.startsWith("staff/threads")) {
      const answer = await write(() => this.threads.route(request, rest, () => this.checkStaff(request, key)));
      return answer ?? ClinicApi.notFound();
    }
    if (rest === "health") {
      routes.push({GET: () => this.health()});
    } else if (rest === "state") {
      routes.push({GET: () => this.service.state()});
    } else if (rest === "slots") {
      routes.push({GET: () => this.v1Slots(query)});
    } else if (rest === "catalog") {
      routes.push({GET: () => v2.catalog()});
    } else if (rest === "find") {
      routes.push({GET: () => v2.find(query)});
    } else if (rest === "holds") {
      // Agent mesh: a verified partner holds a free slot for 30 minutes (REF code only).
      routes.push({POST: () => write(() => this.withBody(request, (body) => v2.hold(body)))});
    } else if (rest === "slots/earliest") {
      routes.push({GET: () => v2.earliest(query)});
    } else if (rest === "slots/day" || rest === "slots/check") {
      routes.push({GET: () => v2.day(query, rest === "slots/check")});
    } else if (rest === "appointments") {
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => v2.book(identity, body))()))});
    } else if (rest === "me/appointments") {
      routes.push({GET: careId("records:read", (identity) => v2.mine(identity))});
    } else if ((match = new RegExp(`^appointments/${APT}$`).exec(rest))) {
      const code = match[1];
      routes.push({PATCH: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => v2.setGrant(identity, code, body))()))});
    } else if ((match = new RegExp(`^appointments/${APT}/cancel$`).exec(rest))) {
      const code = match[1];
      routes.push({POST: () => write(() => this.withBody(request, () => careId("appointments:write", (identity) => v2.cancel(identity, code))(), true))});
    } else if (rest === "doctor/me") {
      routes.push({GET: doctor((doc) => v2.doctorMe(doc))});
    } else if (rest === "doctor/formulary" || rest === "staff/formulary") {
      routes.push({GET: doctor(() => v2.formulary())});
    } else if (rest === "doctor/today") {
      routes.push({GET: doctor((doc) => v2.doctorToday(doc, query))});
    } else if ((match = new RegExp(`^doctor/appointments/${APT}$`).exec(rest))) {
      const code = match[1];
      routes.push({GET: doctor((doc) => v2.openAppointment(doc, code))});
    } else if ((match = new RegExp(`^doctor/appointments/${APT}/invoice\\.pdf$`).exec(rest))) {
      const code = match[1];
      routes.push({GET: doctor((doc) => v2.invoicePdf(doc, code))});
    } else if ((match = new RegExp(`^doctor/appointments/${APT}/(note|lab-orders|prescriptions|referrals|invoice|blood-requests)$`).exec(rest))) {
      const [code, what] = [match[1], match[2]];
      const operation = {"note": "note", "lab-orders": "labOrder", "prescriptions": "prescribe", "referrals": "refer", "invoice": "invoice", "blood-requests": "blood"}[what];
      routes.push({POST: doctor((doc) => write(() => this.withBody(request, (body) => v2[operation](doc, code, body), what === "invoice")))});
    } else if ((match = /^doctor\/prescriptions\/(WS-RX-[A-Z0-9]{4,8})$/.exec(rest))) {
      const code = match[1];
      routes.push({PUT: doctor((doc) => write(() => this.withBody(request, (body) => v2.revisePrescription(doc, code, body))))});
    } else if (rest === "visits") {
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => this.service.book(identity, body))()))});
    } else if (rest === "me") {
      routes.push({GET: own(null)});
    } else if (rest === "me/visits" || rest === "me/prescriptions" || rest === "me/lab-orders" || rest === "me/repeat-requests") {
      routes.push({GET: own({"me/visits": "visits", "me/prescriptions": "prescriptions", "me/lab-orders": "labOrders", "me/repeat-requests": "repeatRequests"}[rest])});
    } else if ((match = /^prescriptions\/(WS-RX-[A-Z0-9]{4,8})\/send$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("prescriptions:send", (identity) => this.service.sendPrescription(identity, code, body))()))});
    } else if ((match = /^lab-orders\/(WS-LAB-[A-Z0-9]{4,8})\/send$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("consent:share", (identity) => this.service.sendLabOrder(identity, code, body))(), true))});
    } else if (rest === "repeat-requests") {
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("prescriptions:send", (identity) => this.service.repeatRequest(identity, body))()))});
    } else if ((match = /^visits\/(WS-V-[A-Z0-9]{4,8})\/complete$/.exec(rest))) {
      const id = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.complete(id, body), true)))});
    } else if (rest === "staff/overview") {
      routes.push({GET: staff(() => this.service.overview())});
    } else if (rest === "staff/reset-demo") {
      routes.push({POST: staff(() => write(() => this.resetDemo(false)))});
    } else if (rest === "demo/load" || rest === "demo/clear") {
      routes.push({POST: () => {
        const limited = this.demoLimiter.take(key);
        return limited.allowed
          ? this.withBody(request, async () => {
            const demo = rest === "demo/load";
            const answer = await this.resetDemo(demo);
            return {status: 200, body: {ok: true, demo, counts: answer.body.reset}};
          })
          : ClinicApi.tooMany(limited.retryAfterSeconds);
      }});
    } else if ((match = /^outbound\/([0-9]{1,12})\/retry$/.exec(rest))) {
      const id = Number(match[1]);
      routes.push({POST: staff(() => write(() => this.withBody(request, () => this.service.retry(id), true)))});
    }
    const route = routes[0];
    if (!route) {
      return ClinicApi.notFound();
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
  }

  /**
   * Put the clinic's data back to a clean start, or with demo to the full demo seed;
   * three weeks of slots either way (and the demo appointments with demo).
   *
   * :param demo: True to load the patient demo data.
   * :return: A promise of the service's answer.
   */
  async resetDemo(demo) {
    const answer = await this.service.resetDemo({demo});
    await this.threads.reset();
    this.v2.slotsReadyFor = null;
    await this.v2.ensureSlots(demo);
    return answer;
  }

  /**
   * Check the X-Staff-Code header in constant time, with a limit on wrong codes.
   *
   * :return: A refusal answer, or null when the code is right.
   */
  checkStaff(request, key) {
    if (!this.staffDigest) {
      return {status: 503, body: {ok: false, reason: "Staff access is not configured on this server."}};
    }
    const given = request.headers["x-staff-code"];
    if (typeof given === "string" && given && timingSafeEqual(ClinicApi.digest(given), this.staffDigest)) {
      return null;
    }
    const failures = this.staffFailures.take(key);
    if (!failures.allowed) {
      return ClinicApi.tooMany(failures.retryAfterSeconds);
    }
    return {status: 401, body: {ok: false, reason: "The staff code is not right."}};
  }

  /**
   * The older GET slots (the page's slot finder) lists only slots the v2 booking path
   * (POST appointments) accepts: same slotIds, minus v2-booked and held ones. So it can
   * never offer a time that booking then calls not available.
   */
  async v1Slots(query) {
    const answer = await this.service.slots(query);
    if (answer.status !== 200) {
      return answer;
    }
    const open = new Set((await this.v2.open(answer.body.date, answer.body.date)).map((slot) => slot.id));
    const slots = answer.body.slots.filter((slot) => open.has(slot.slotId));
    const note = slots.length || answer.body.note ? answer.body.note : "No free slots match on this day. Try another day, type or clinician.";
    return {status: 200, body: {...answer.body, count: slots.length, slots, note}};
  }

  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "willow-street-clinic-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The clinic's database is not reachable."}};
    }
  }

  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the clinic's server."}};
    }
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": "GET, POST, PATCH, PUT, OPTIONS",
        "access-control-allow-headers": "content-type, accept, authorization, x-staff-code, x-doctor-id, x-doctor-pin",
        "access-control-max-age": "600",
      },
    };
  }

  /**
   * Read a JSON body of at most MAX_BODY bytes, then run the operation.
   *
   * :param request: The request.
   * :param operation: Called with the parsed body.
   * :param optional: True when an empty body counts as {}.
   */
  async withBody(request, operation, optional = false) {
    const declared = Number(request.headers["content-length"] || 0);
    if (declared > ClinicApi.MAX_BODY) {
      return {status: 413, body: {ok: false, reason: "The request is too large."}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > ClinicApi.MAX_BODY) {
        return {status: 413, body: {ok: false, reason: "The request is too large."}};
      }
      chunks.push(chunk);
    }
    if (size === 0 && optional) {
      return operation({});
    }
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}};
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {status: 422, body: {ok: false, reason: "Send a JSON object."}};
    }
    return operation(body);
  }

  static notFound() {
    return {status: 404, body: {ok: false, reason: "Not found."}};
  }

  static tooMany(retryAfterSeconds) {
    return {
      status: 429,
      body: {ok: false, reason: "Too many requests. Wait a minute and try again."},
      headers: {"retry-after": String(retryAfterSeconds)},
    };
  }

  send(request, response, answer) {
    const headers = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "vary": "Origin",
      ...answer.headers,
    };
    if (this.allowedOrigins.includes(request.headers.origin)) {
      headers["access-control-allow-origin"] = request.headers.origin;
    }
    if (answer.body === null) {
      response.writeHead(answer.status, headers);
      response.end();
      return;
    }
    const text = JSON.stringify(answer.body);
    headers["content-type"] = "application/json; charset=utf-8";
    headers["content-length"] = String(Buffer.byteLength(text));
    response.writeHead(answer.status, headers);
    response.end(text);
  }
}
