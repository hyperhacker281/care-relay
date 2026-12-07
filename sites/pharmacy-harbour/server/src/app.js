import { createHash, timingSafeEqual } from "node:crypto";
import { HarbourService } from "./harbour-service.js";
import { RateLimiter } from "./rate-limit.js";

/**
 * The HTTP API of Harbourside Chemist, served under /pharmacy-harbour/api/.
 *
 *   GET  health                         database reachable?
 *   GET  state                          public facts, catalogue, batches, open slots, inventory
 *   GET  medicines?q=&strength=         public medicine search with alternatives
 *   POST counselling/bookings           public: book the pharmacist (no personal details)
 *   POST compounding/requests           public: compounding request (no personal details)
 *   POST prescriptions/inbox            signed by a verified prescriber (registry + ES256)
 *   GET  me/prescriptions               CareID records:read: own and dependants' prescriptions
 *   POST reservations                   CareID prescriptions:send: reserve for collection
 *   GET  info                           public: address, lat/lon, opening hours (v2)
 *   POST holds                          agent mesh: {items, ref} hold packs 2 h for a verified clinic/hospital
 *   POST check_list                     public: {items:[{name,strength?,qty?}]} stock, band, price, alternative
 *   POST prescriptions/:code/dispense   staff (X-Staff-Code): dispense; invoice to the registry (record + basket + notify)
 *   GET  staff/overview                 staff: prescriptions and the claims log
 *   POST staff/orders/:code/collect     staff: mark a click and collect order collected
 *   POST staff/reset-demo               staff: clear the patient data (= demo/clear)
 *   POST demo/load, demo/clear          public, {} body, 5 a minute: the shop's data plus the
 *                                       patient demo data, or the shop's data only
 */
export class HarbourApi {
  static PREFIX = "/pharmacy-harbour/api";
  static MAX_BODY = 8 * 1024;
  static ORIGINS = ["https://carerelay-pharmacy-harbour.vercel.app", "https://carerelay-hub.vercel.app"];

  /**
   * :param options: repo, outbox, verifier (CareID), senders (SenderVerifier), staffCode,
   *   allowedOrigins, log, limits, now (ms clock for limits), clock (Date for the shop).
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new HarbourService({repo: options.repo, outbox: options.outbox, now: options.clock, apiHost: options.apiHost});
    this.verifier = options.verifier;
    this.senders = options.senders;
    this.staffDigest = options.staffCode ? HarbourApi.digest(options.staffCode) : null;
    this.allowedOrigins = options.allowedOrigins ?? HarbourApi.ORIGINS;
    this.log = options.log ?? HarbourApi.jsonLog;
    const limits = {perMinute: 120, writesPerMinute: 20, staffFailuresPerMinute: 10, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.writeLimiter = new RateLimiter(limits.writesPerMinute, 60000, now);
    this.staffFailures = new RateLimiter(limits.staffFailuresPerMinute, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.handle = this.handle.bind(this);
  }

  /** :param entry: The fields to log as one JSON line. */
  static jsonLog(entry) {
    process.stdout.write(`${JSON.stringify({time: new Date().toISOString(), ...entry})}\n`);
  }

  /** :return: A SHA-256 digest, so the staff code compare has a fixed length. */
  static digest(text) {
    return createHash("sha256").update(String(text)).digest();
  }

  /** :return: Who is asking, for rate limits. */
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
      this.send(request, response, {status: 500, body: {ok: false, reason: "Harbourside's server had a problem. Try again shortly."}});
    } finally {
      // Paths hold prescription codes at most, never patient details.
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  /**
   * Pick the answer for a request.
   *
   * :return: A promise of {status, body, headers?}.
   */
  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = HarbourApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return HarbourApi.tooMany(general.retryAfterSeconds);
    }
    if (!path.startsWith(`${HarbourApi.PREFIX}/`)) {
      return HarbourApi.notFound();
    }
    const rest = path.slice(HarbourApi.PREFIX.length + 1);
    const query = new URL(request.url, "http://localhost").searchParams;
    const write = (operation) => async () => {
      const limited = this.writeLimiter.take(key);
      return limited.allowed ? operation() : HarbourApi.tooMany(limited.retryAfterSeconds);
    };
    const json = (operation) => () => this.withBody(request, (body) => operation(body));
    const careId = (scope, operation) => async () => {
      const checked = await this.verifier.verify(request.headers.authorization, scope);
      if (!checked.ok) {
        return {status: checked.status, body: {ok: false, reason: checked.reason}, headers: checked.status === 401 ? {"www-authenticate": "Bearer"} : {}};
      }
      return operation(checked.identity);
    };
    const staff = (operation) => async () => this.checkStaff(request, key) ?? operation();
    let match;
    let route = null;
    if (rest === "health") {
      route = {GET: () => this.health()};
    } else if (rest === "state") {
      route = {GET: () => this.service.state()};
    } else if (rest === "info") {
      route = {GET: () => this.service.info()};
    } else if (rest === "check_list") {
      route = {POST: json((body) => this.service.checkList(body))};
    } else if (rest === "holds") {
      // Agent mesh: a verified clinic or hospital holds packs for 2 hours (REF code only).
      route = {POST: write(json((body) => this.service.holdItems(body)))};
    } else if (rest === "medicines") {
      route = {GET: () => this.service.medicines(query)};
    } else if (rest === "orders") {
      route = {POST: write(json((body) => this.service.order(body)))};
    } else if (rest === "prescriptions/inbox") {
      route = {POST: write(() => this.inbox(request))};
    } else if (rest === "me/prescriptions") {
      route = {GET: careId("records:read", (identity) => this.service.mine(identity))};
    } else if (rest === "reservations") {
      route = {POST: write(json((body) => careId("prescriptions:send", (identity) => this.service.reserve(identity, body))()))};
    } else if ((match = /^prescriptions\/([A-Z0-9-]{4,24})\/dispense$/.exec(rest))) {
      const code = match[1];
      route = {POST: staff(write(() => this.service.dispense(code)))};
    } else if ((match = /^prescriptions\/([A-Z0-9-]{4,24})\/remove$/.exec(rest))) {
      const code = match[1];
      route = {POST: staff(write(() => this.service.removePrescription(code)))};
    } else if (rest === "staff/overview") {
      route = {GET: staff(() => this.service.overview())};
    } else if ((match = /^staff\/orders\/(HSC-[A-Z0-9]{6})\/collect$/.exec(rest))) {
      const code = match[1];
      route = {POST: staff(write(() => this.service.collect(code)))};
    } else if (rest === "staff/reset-demo") {
      route = {POST: staff(write(() => this.service.resetDemo()))};
    } else if (rest === "demo/load" || rest === "demo/clear") {
      const demo = rest === "demo/load";
      route = {POST: async () => {
        const limited = this.demoLimiter.take(key);
        if (!limited.allowed) {
          return HarbourApi.tooMany(limited.retryAfterSeconds);
        }
        return this.withBody(request, async () => {
          const answer = await this.service.resetDemo({demo});
          return {status: 200, body: {ok: true, demo, counts: answer.body.reset}};
        });
      }};
    }
    if (!route) {
      return HarbourApi.notFound();
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
  }

  /**
   * The signed prescription inbox: read the exact body, check the sender and the
   * signature, then store the prescription.
   *
   * :param request: The request.
   * :return: A promise of the answer.
   */
  async inbox(request) {
    const read = await this.readBody(request);
    if (read.answer) {
      return read.answer;
    }
    const checked = await this.senders.verify(request.headers, read.text, HarbourService.PRESCRIBERS);
    if (!checked.ok) {
      this.log({level: "warn", msg: "inbox refused", reason: checked.reason});
      return {status: checked.status, body: {ok: false, reason: checked.reason}};
    }
    const body = HarbourApi.parse(read.text);
    return body.answer ?? this.service.receive(checked.provider, body.value);
  }

  /**
   * :return: null when the staff code is right, else the refusal.
   */
  checkStaff(request, key) {
    if (!this.staffDigest) {
      return {status: 503, body: {ok: false, reason: "Staff access is not configured on this server."}};
    }
    const given = request.headers["x-staff-code"];
    if (typeof given === "string" && given && timingSafeEqual(HarbourApi.digest(given), this.staffDigest)) {
      return null;
    }
    const failures = this.staffFailures.take(key);
    if (!failures.allowed) {
      return HarbourApi.tooMany(failures.retryAfterSeconds);
    }
    return {status: 401, body: {ok: false, reason: "The staff code is not right."}};
  }

  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "harbourside-chemist-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "Harbourside's database is not reachable."}};
    }
  }

  /**
   * Answer a CORS preflight: only Harbourside's own page and the patient hub may call from a
   * browser.
   */
  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call Harbourside's server."}};
    }
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, accept, authorization, x-staff-code",
        "access-control-max-age": "600",
      },
    };
  }

  /**
   * Read a JSON body of at most MAX_BODY bytes as text.
   *
   * :return: A promise of {text} or {answer} with the refusal.
   */
  async readBody(request) {
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {answer: {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}}};
    }
    if (Number(request.headers["content-length"] || 0) > HarbourApi.MAX_BODY) {
      return {answer: {status: 413, body: {ok: false, reason: "The request is too large."}}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > HarbourApi.MAX_BODY) {
        return {answer: {status: 413, body: {ok: false, reason: "The request is too large."}}};
      }
      chunks.push(chunk);
    }
    return {text: Buffer.concat(chunks).toString("utf8")};
  }

  /**
   * :param text: A body.
   * :return: {value} for a JSON object, else {answer} with the refusal.
   */
  static parse(text) {
    let value;
    try {
      value = JSON.parse(text);
    } catch (error) {
      return {answer: {status: 400, body: {ok: false, reason: "The request is not valid JSON."}}};
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {answer: {status: 400, body: {ok: false, reason: "Send a JSON object."}}};
    }
    return {value: value};
  }

  /**
   * Read and parse a JSON object body, then run the operation.
   */
  async withBody(request, operation) {
    const read = await this.readBody(request);
    if (read.answer) {
      return read.answer;
    }
    const body = HarbourApi.parse(read.text);
    return body.answer ?? operation(body.value);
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

  /**
   * Send an answer with the security and CORS headers.
   */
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
