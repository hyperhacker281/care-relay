import { createHash, timingSafeEqual } from "node:crypto";
import { CircleService } from "./circle-service.js";
import { RateLimiter } from "./rate-limit.js";

/**
 * The HTTP API of the Alderbrook Donor Circle, served under /donors/api/.
 *
 *   public  GET  /health, /state, /sessions
 *   public  POST /volunteers                         sign up (returns code + manage code once)
 *   public  POST /volunteers/invitations             {volunteerId, manageCode}: own invitations
 *   public  POST /invitations/:id/respond            {manageCode, accept}
 *   signed  POST /requests/inbox                     blood request from a hospital or clinic
 *   public  POST /mesh/requests                      the same, posted by a verified partner's agent (REF code)
 *   signed  GET  /requests/:ref/status               same hospital: counts + released contacts
 *   staff   GET  /staff/requests                     X-Staff-Code
 *   staff   POST /requests/:ref/simulate-replies     X-Staff-Code (demo)
 *   staff   POST /staff/reset-demo                   X-Staff-Code: re-seed the demo data
 *   public  POST /demo/load, /demo/clear             {} body, 5 a minute: the same reset (the circle
 *                                                    holds no patient data: seed volunteers and
 *                                                    sessions, no requests or invitations)
 */
export class CircleApi {
  static PREFIX = "/donors/api";
  static MAX_BODY = 8 * 1024;

  /**
   * :param options: repo, verifier (SenderVerifier), signer (or null), staffCode,
   *   allowedOrigins (list), log, limits, now, random.
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new CircleService(options.repo, options);
    this.signer = options.signer || null;
    this.staffHash = options.staffCode ? createHash("sha256").update(options.staffCode).digest() : null;
    this.allowedOrigins = options.allowedOrigins ?? ["https://carerelay-donors.vercel.app", "https://carerelay-hub.vercel.app"];
    this.log = options.log ?? CircleApi.jsonLog;
    const limits = {perMinute: 120, writesPerMinute: 10, writesPerMinuteTotal: 60, staffFailuresPerMinute: 10, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.writeLimiter = new RateLimiter(limits.writesPerMinute, 60000, now);
    this.writeTotal = new RateLimiter(limits.writesPerMinuteTotal, 60000, now);
    this.staffFailures = new RateLimiter(limits.staffFailuresPerMinute, 60000, now);
    this.handle = this.handle.bind(this);
  }

  /** :param entry: Fields to log as one JSON line. */
  static jsonLog(entry) {
    process.stdout.write(`${JSON.stringify({time: new Date().toISOString(), ...entry})}\n`);
  }

  /**
   * :param request: The request.
   * :return: A key for rate limits.
   */
  static clientKey(request) {
    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
    return forwarded || String(request.headers["cf-connecting-ip"] || "") || request.socket.remoteAddress || "unknown";
  }

  /** Handle one request. Never throws. */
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
      this.send(request, response, {status: 500, body: {ok: false, reason: "The circle's server had a problem. Try again shortly."}});
    } finally {
      this.log({level: "info", msg: "request", method: request.method, path: path.replace(/\/requests\/[^/]+/, "/requests/:ref").replace(/\/invitations\/[^/]+/, "/invitations/:id"), status: status, ms: Date.now() - started});
    }
  }

  /**
   * :param request: The request.
   * :param path: The URL path.
   * :return: A promise of {status, body, headers?}.
   */
  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = CircleApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return CircleApi.tooMany(general.retryAfterSeconds);
    }
    if (!path.startsWith(`${CircleApi.PREFIX}/`)) {
      return CircleApi.notFound();
    }
    const rest = path.slice(CircleApi.PREFIX.length + 1);
    const parts = rest.split("/").map((part) => {
      try {
        return decodeURIComponent(part);
      } catch (error) {
        return "\u0000";
      }
    });
    const method = request.method;
    const fixed = {
      "health": {GET: () => this.health()},
      "state": {GET: () => this.service.state()},
      "sessions": {GET: () => this.service.sessions()},
      "volunteers": {POST: () => this.limitedWrite(key, () => this.withBody(request, (text) => this.service.signUp(JSON.parse(text))))},
      "volunteers/invitations": {POST: () => this.limitedWrite(key, () => this.withBody(request, (text) => this.service.myInvitations(JSON.parse(text))))},
      "requests/inbox": {POST: () => this.withBody(request, (text) => this.inbox(request, text))},
      // Agent mesh: a verified hospital's or clinic's request through the bridge (REF code only).
      "mesh/requests": {POST: () => this.limitedWrite(key, () => this.withBody(request, (text) => this.service.meshRequest(JSON.parse(text))))},
      "staff/requests": {GET: () => this.staff(request, key, () => this.service.staffRequests())},
      "staff/reset-demo": {POST: () => this.staff(request, key, () => this.service.resetDemo())},
      "demo/load": {POST: () => this.demoData(request, key, true)},
      "demo/clear": {POST: () => this.demoData(request, key, false)},
    };
    let route = fixed[rest];
    if (!route && parts.length === 3 && parts[0] === "invitations" && parts[2] === "respond" && /^INV-[A-Z0-9]{8}$/.test(parts[1])) {
      route = {POST: () => this.limitedWrite(key, () => this.withBody(request, (text) => this.service.respond(parts[1], JSON.parse(text))))};
    }
    if (!route && parts.length === 3 && parts[0] === "requests" && /^[A-Za-z0-9-]{3,40}$/.test(parts[1])) {
      if (parts[2] === "status") {
        route = {GET: () => this.status(request, path, parts[1])};
      } else if (parts[2] === "simulate-replies") {
        route = {POST: () => this.staff(request, key, () => this.service.simulateReplies(parts[1]))};
      }
    }
    if (!route) {
      return CircleApi.notFound();
    }
    const action = route[method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
  }

  /**
   * Public demo/load or demo/clear ({} body, 5 a minute per client).
   *
   * :param request: The request.
   * :param key: The client key.
   * :param demo: True for load.
   * :return: A promise of the answer.
   */
  async demoData(request, key, demo) {
    const limit = this.demoLimiter.take(key);
    if (!limit.allowed) {
      return CircleApi.tooMany(limit.retryAfterSeconds);
    }
    return this.withBody(request, async (text) => {
      try {
        JSON.parse(text);
      } catch (error) {
        return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
      }
      const answer = await this.service.resetDemo();
      const {ok, reset, ...counts} = answer.body;
      return {status: 200, body: {ok: true, demo, counts}};
    });
  }

  /** :return: A 404 answer. */
  static notFound() {
    return {status: 404, body: {ok: false, reason: "Not found."}};
  }

  /**
   * Run a public write within the per-client and overall limits.
   *
   * :param key: The client key.
   * :param operation: Returns a promise of the answer.
   * :return: A promise of the answer.
   */
  async limitedWrite(key, operation) {
    for (const [limiter, who] of [[this.writeLimiter, key], [this.writeTotal, "all"]]) {
      const result = limiter.take(who);
      if (!result.allowed) {
        return CircleApi.tooMany(result.retryAfterSeconds);
      }
    }
    return operation();
  }

  /**
   * The hospital's signed blood request.
   *
   * :param request: The request.
   * :param text: The exact body.
   * :return: A promise of the answer.
   */
  async inbox(request, text) {
    const check = await this.service.verifier.verify(request.headers, text, CircleService.SENDER_TYPES);
    if (!check.ok) {
      return {status: check.status, body: {ok: false, reason: check.reason}};
    }
    return this.service.receiveRequest(text, check.provider);
  }

  /**
   * The signed status read, by the hospital that sent the request. The answer is signed
   * with the circle's key when PROVIDER_PRIVATE_JWK is set.
   *
   * :param request: The request.
   * :param path: The exact path.
   * :param ref: The request reference.
   * :return: A promise of the answer.
   */
  async status(request, path, ref) {
    const check = await this.service.verifyStatusRequest(request.headers, path);
    if (!check.ok) {
      return {status: check.status, body: {ok: false, reason: check.reason}};
    }
    const answer = await this.service.requestStatus(ref, check.provider);
    if (this.signer && answer.status === 200) {
      const text = JSON.stringify(answer.body);
      return {...answer, text: text, headers: {"x-carerelay-signature": this.signer.sign(text), "x-carerelay-provider": "donors"}};
    }
    return answer;
  }

  /**
   * Run a staff operation when X-Staff-Code matches STAFF_CODE.
   *
   * :param request: The request.
   * :param key: The client key.
   * :param operation: Returns a promise of the answer.
   * :return: A promise of the answer.
   */
  async staff(request, key, operation) {
    if (!this.staffHash) {
      return {status: 503, body: {ok: false, reason: "The staff view is not set up on this server."}};
    }
    const given = createHash("sha256").update(String(request.headers["x-staff-code"] || "")).digest();
    if (!timingSafeEqual(given, this.staffHash)) {
      const result = this.staffFailures.take(key);
      if (!result.allowed) {
        return CircleApi.tooMany(result.retryAfterSeconds);
      }
      return {status: 403, body: {ok: false, reason: "That staff code is not right."}};
    }
    return operation();
  }

  /** :return: A promise of the health answer. */
  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "alderbrook-donor-circle-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The circle's database is not reachable."}};
    }
  }

  /**
   * :param request: The request.
   * :return: The preflight answer: only the allowed origins.
   */
  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the circle's server."}};
    }
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, accept, x-staff-code",
        "access-control-max-age": "600",
      },
    };
  }

  /**
   * Read a JSON body of at most MAX_BODY bytes, then run the operation on its exact text.
   *
   * :param request: The request.
   * :param operation: Called with the body text (already checked to be JSON).
   * :return: A promise of the answer.
   */
  async withBody(request, operation) {
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}};
    }
    if (Number(request.headers["content-length"] || 0) > CircleApi.MAX_BODY) {
      return {status: 413, body: {ok: false, reason: "The request is too large."}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > CircleApi.MAX_BODY) {
        return {status: 413, body: {ok: false, reason: "The request is too large."}};
      }
      chunks.push(chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      JSON.parse(text);
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    return operation(text);
  }

  /** :return: A 429 answer. */
  static tooMany(retryAfterSeconds) {
    return {status: 429, body: {ok: false, reason: "Too many requests. Wait a minute and try again."}, headers: {"retry-after": String(retryAfterSeconds)}};
  }

  /**
   * Send an answer with the security and CORS headers.
   *
   * :param request: The request.
   * :param response: The response.
   * :param answer: {status, body, text?, headers?}.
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
    const text = answer.text ?? JSON.stringify(answer.body);
    headers["content-type"] = "application/json; charset=utf-8";
    headers["content-length"] = String(Buffer.byteLength(text));
    response.writeHead(answer.status, headers);
    response.end(text);
  }
}
