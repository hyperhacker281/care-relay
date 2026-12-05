import { createHash, timingSafeEqual } from "node:crypto";
import { HospitalDoctorService } from "./doctor-service.js";
import { HospitalService } from "./hospital-service.js";
import { RateLimiter } from "./rate-limit.js";
import { ProviderThreads } from "./threads.js";

/**
 * The HTTP API of Alderbrook General Hospital, served under /hospital/api/.
 *
 * Public:  GET health, GET state, GET slots?department=&date=&language=, v2: GET catalog,
 *          find?condition=, wards, slots/earliest|day|check?speciality=&doctor=&date=&time=
 * CareID v2: POST bed-bookings, POST amenity-bookings (appointments:write), PATCH
 *          appointments/:id or bed-bookings/:code {grantCode}
 * Signed:  POST referrals/inbox (a verified clinic), POST threads/inbox (doc.request from the
 *          insurer; staff: GET staff/threads, POST staff/threads/:id/reply)
 * CareID:  POST appointments (appointments:write), GET appointments or appointments/mine
 *          (records:read), POST appointments/:id/cancel (appointments:write)
 * Doctor (X-Doctor-Id + X-Doctor-Pin): GET doctor/me, doctor/today?date=, doctor/appointments/:id,
 *          doctor/formulary (alias staff/formulary: medicines, forms, strengths, dose codes, durations);
 *          POST doctor/appointments/:id/note|lab-orders|prescriptions|invoice|blood-requests.
 *          Prescribing: items are 1 to 6 {medicine, strength, form, doseCode, unitsPerDose, days, note?}
 *          chosen from the formulary (422 naming the field otherwise); the server computes qty and the
 *          dosage text, never accepts free-text dosage or qty.
 * Staff (X-Staff-Code): POST appointments/:id/complete, POST blood-requests,
 *          GET staff/overview, POST staff/er, POST staff/wards/:id, POST staff/reset-demo (= demo/clear)
 * Demo data (public, {} body, 5 a minute per IP): POST demo/load (organisation + patient
 *          demo data), POST demo/clear (organisation data only, no patient data)
 */
export class HospitalApi {
  static PREFIX = "/hospital/api";
  static MAX_BODY = 8 * 1024;
  static ORIGINS = ["https://hospital.care.example.invalid", "https://hub.care.example.invalid"];

  /**
   * :param options: repo, outbox, verifier (CareIdVerifier), staffCode, allowedOrigins,
   *   log, limits {perMinute, writesPerMinute, staffFailuresPerMinute}, now (ms clock),
   *   clock (Date clock for the service).
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new HospitalService({repo: options.repo, outbox: options.outbox, now: options.clock});
    this.threads = new ProviderThreads({repo: options.repo, outbox: options.outbox, careId: options.verifier, registryUrl: options.apiHost ? `${options.apiHost.replace(/\/$/, "")}/registry/api/threads/inbox` : undefined, provider: "hospital"});
    this.verifier = options.verifier;
    this.senders = options.senders;
    this.doctors = new HospitalDoctorService(this.service, options.doctorPins);
    this.staffDigest = options.staffCode ? HospitalApi.digest(options.staffCode) : null;
    this.allowedOrigins = options.allowedOrigins ?? HospitalApi.ORIGINS;
    this.log = options.log ?? HospitalApi.jsonLog;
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
      this.send(request, response, {status: 500, body: {ok: false, reason: "The hospital's server had a problem. Try again shortly."}});
    } finally {
      // Paths hold appointment ids, never patient details.
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = HospitalApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return HospitalApi.tooMany(general.retryAfterSeconds);
    }
    if (!path.startsWith(`${HospitalApi.PREFIX}/`)) {
      return HospitalApi.notFound();
    }
    const rest = path.slice(HospitalApi.PREFIX.length + 1);
    const query = new URL(request.url, "http://localhost").searchParams;
    const write = async (operation) => {
      const limited = this.writeLimiter.take(key);
      return limited.allowed ? operation() : HospitalApi.tooMany(limited.retryAfterSeconds);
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
    if (rest === "threads/inbox" || rest.startsWith("staff/threads")) {
      const answer = await write(() => this.threads.route(request, rest, () => this.checkStaff(request, key)));
      return answer ?? HospitalApi.notFound();
    }
    let match;
    const routes = [];
    const doctor = (operation) => async () => {
      const found = this.doctors.signIn(request.headers["x-doctor-id"], request.headers["x-doctor-pin"]);
      if (found) {
        return operation(found);
      }
      const failures = this.staffFailures.take(key);
      return failures.allowed ? {status: 401, body: {ok: false, reason: "The doctor or PIN is not right."}} : HospitalApi.tooMany(failures.retryAfterSeconds);
    };
    if (rest === "doctor/me") {
      routes.push({GET: doctor((doc) => this.doctors.me(doc))});
    } else if (rest === "doctor/formulary" || rest === "staff/formulary") {
      routes.push({GET: doctor(() => this.doctors.formulary())});
    } else if (rest === "doctor/today") {
      routes.push({GET: doctor((doc) => this.doctors.today(doc, query))});
    } else if ((match = /^doctor\/appointments\/([A-Z0-9-]{1,32})$/.exec(rest))) {
      const id = match[1];
      routes.push({GET: doctor((doc) => this.doctors.open(doc, id))});
    } else if ((match = /^doctor\/appointments\/([A-Z0-9-]{1,32})\/(note|lab-orders|prescriptions|invoice|blood-requests)$/.exec(rest))) {
      const [, id, what] = match;
      routes.push({POST: doctor((doc) => write(() => this.withBody(request, (body) => this.doctors.act(doc, id, what, body), what === "invoice")))});
    } else if (rest === "health") {
      routes.push({GET: () => this.health()});
    } else if (rest === "state") {
      routes.push({GET: () => this.service.state()});
    } else if (rest === "slots") {
      routes.push({GET: () => this.service.slots(query)});
    } else if (rest === "catalog" || rest === "find" || rest === "wards" || rest === "slots/earliest" || rest === "slots/day" || rest === "slots/check") {
      const v2 = this.service.v2;
      const read = {catalog: () => v2.catalog(), find: () => v2.find(query), wards: () => v2.wards(), "slots/earliest": () => v2.earliest(query),
        "slots/day": () => v2.day(query), "slots/check": () => v2.day(query, true)}[rest];
      routes.push({GET: read});
    } else if (rest === "me/stays") {
      routes.push({GET: () => careId("records:read", (identity) => this.service.v2.myStays(identity))()});
    } else if (rest === "holds") {
      // Agent mesh: a verified partner holds a free slot for 30 minutes (REF code only).
      routes.push({POST: () => write(() => this.withBody(request, (body) => this.service.v2.hold(body)))});
    } else if (rest === "bed-bookings" || rest === "amenity-bookings") {
      const op = rest === "bed-bookings" ? "bookBed" : "bookAmenity";
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => this.service.v2[op](identity, body))()))});
    } else if ((match = /^(appointments|bed-bookings)\/([A-Z0-9-]{1,32})$/.exec(rest))) {
      const kind = match[1] === "appointments" ? "appointments" : "beds";
      const code = match[2];
      routes.push({PATCH: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => this.service.v2.setGrant(identity, kind, code, body))()))});
    } else if (rest === "referrals/inbox") {
      routes.push({POST: () => write(() => this.signed(request, ["clinic"], (provider, body) => this.service.v2.referralIn(provider, body)))});
    } else if (rest === "appointments" || rest === "appointments/mine") {
      const mine = careId("records:read", (identity) => this.service.mine(identity));
      routes.push(rest === "appointments"
        ? {GET: mine, POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => this.service.book(identity, body))()))}
        : {GET: mine});
    } else if ((match = /^appointments\/([A-Z0-9-]{1,32})\/cancel$/.exec(rest))) {
      const id = match[1];
      routes.push({POST: () => write(careId("appointments:write", (identity) => this.service.cancel(identity, id)))});
    } else if ((match = /^appointments\/([A-Z0-9-]{1,32})\/complete$/.exec(rest))) {
      const id = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.complete(id, body), true)))});
    } else if (rest === "blood-requests") {
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.bloodRequest(body))))});
    } else if (rest === "staff/overview") {
      routes.push({GET: staff(() => this.service.overview())});
    } else if (rest === "demo/load" || rest === "demo/clear") {
      const demo = rest === "demo/load";
      routes.push({POST: async () => {
        const limited = this.demoLimiter.take(key);
        if (!limited.allowed) {
          return HospitalApi.tooMany(limited.retryAfterSeconds);
        }
        return this.withBody(request, async () => {
          await this.threads.reset();
          const answer = await this.service.resetDemo({demo});
          return {status: 200, body: {ok: true, demo, counts: answer.body.reset}};
        });
      }});
    } else if (rest === "staff/reset-demo") {
      routes.push({POST: staff(() => write(async () => {
        await this.threads.reset();
        return this.service.resetDemo();
      }))});
    } else if (rest === "staff/er") {
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.updateEr(body))))});
    } else if ((match = /^staff\/wards\/([a-z0-9-]{1,32})$/.exec(rest))) {
      const id = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.updateWard(id, body))))});
    }
    const route = routes[0];
    if (!route) {
      return HospitalApi.notFound();
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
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
    if (typeof given === "string" && given && timingSafeEqual(HospitalApi.digest(given), this.staffDigest)) {
      return null;
    }
    const failures = this.staffFailures.take(key);
    if (!failures.allowed) {
      return HospitalApi.tooMany(failures.retryAfterSeconds);
    }
    return {status: 401, body: {ok: false, reason: "The staff code is not right."}};
  }

  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "alderbrook-general-hospital-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The hospital's database is not reachable."}};
    }
  }

  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the hospital's server."}};
    }
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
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
  /**
   * A signed message from another provider: the exact body is checked against the
   * sender's key in the registry before it is parsed.
   */
  async signed(request, types, operation) {
    if (!this.senders) {
      return {status: 503, body: {ok: false, reason: "Signed messages are not enabled on this server."}};
    }
    let text = "";
    for await (const chunk of request) {
      text += chunk;
      if (text.length > HospitalApi.MAX_BODY) {
        return {status: 413, body: {ok: false, reason: "The request is too large."}};
      }
    }
    const checked = await this.senders.verify(request.headers, text, types);
    if (!checked.ok) {
      this.log({level: "warn", msg: "inbox refused", reason: checked.reason});
      return {status: checked.status, body: {ok: false, reason: checked.reason}};
    }
    try {
      return await operation(checked.provider, JSON.parse(text));
    } catch (error) {
      if (error instanceof SyntaxError) {
        return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
      }
      throw error;
    }
  }

  async withBody(request, operation, optional = false) {
    const declared = Number(request.headers["content-length"] || 0);
    if (declared > HospitalApi.MAX_BODY) {
      return {status: 413, body: {ok: false, reason: "The request is too large."}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > HospitalApi.MAX_BODY) {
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
