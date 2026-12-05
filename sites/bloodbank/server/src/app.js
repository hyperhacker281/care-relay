import { CentreService } from "./centre-service.js";
import { RateLimiter } from "./rate-limit.js";

/**
 * The HTTP API of the Alderbrook Blood Centre, served under /bloodbank/api/.
 *
 *   GET  /bloodbank/api/health        database reachable?
 *   GET  /bloodbank/api/state         public facts, stock and its version
 *   POST /bloodbank/api/check         availability, read only
 *   POST /bloodbank/api/reservations  reserve units for a registered hospital
 *   POST /bloodbank/api/staff/reset-demo  X-Staff-Code: re-seed stock and reservations
 *   POST /bloodbank/api/demo/load, demo/clear  public, {} body, 5 a minute: the same reset
 *        (the centre holds no patient data: stock as seeded, no reservations); the
 *        CareRelay hub may call these from a browser too
 */
export class CentreApi {
  static PREFIX = "/bloodbank/api";

  /** Largest request body accepted, in bytes. */
  static MAX_BODY = 8 * 1024;

  /**
   * :param options: repo (required), allowedOrigin, log (function of an object),
   *   limits {perMinute, reservationsPerMinute, reservationsPerMinuteTotal}, now,
   *   staffCode (the X-Staff-Code staff calls need; empty turns staff calls off).
   */
  constructor(options) {
    this.service = new CentreService(options.repo, options.staffCode ?? "");
    this.repo = options.repo;
    this.allowedOrigin = options.allowedOrigin ?? "https://bloodbank.care.example.invalid";
    this.log = options.log ?? CentreApi.jsonLog;
    const limits = {perMinute: 120, reservationsPerMinute: 10, reservationsPerMinuteTotal: 60, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.reservationLimiter = new RateLimiter(limits.reservationsPerMinute, 60000, now);
    this.reservationTotal = new RateLimiter(limits.reservationsPerMinuteTotal, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.handle = this.handle.bind(this);
  }

  /**
   * Write one JSON log line to stdout.
   *
   * :param entry: The fields to log.
   */
  static jsonLog(entry) {
    process.stdout.write(`${JSON.stringify({time: new Date().toISOString(), ...entry})}\n`);
  }

  /**
   * Who is asking, for rate limits. Requests that come through the site's own hosting
   * carry the visitor's address first in X-Forwarded-For; direct ones only through
   * Cloudflare.
   *
   * :param request: The request.
   * :return: A key.
   */
  static clientKey(request) {
    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
    return forwarded || String(request.headers["cf-connecting-ip"] || "") || request.socket.remoteAddress || "unknown";
  }

  /**
   * Handle one request. Never throws: every failure becomes a JSON answer.
   *
   * :param request: The Node request.
   * :param response: The Node response.
   */
  async handle(request, response) {
    const started = Date.now();
    let status = 500;
    const path = (request.url || "/").split("?")[0];
    try {
      const answer = await this.route(request, path);
      status = answer.status;
      this.send(request, response, answer, path);
    } catch (error) {
      status = 500;
      this.log({level: "error", msg: "request failed", method: request.method, path: path, error: String(error && error.message || error)});
      this.send(request, response, {status: 500, body: {ok: false, reason: "The centre's server had a problem. Try again shortly."}});
    } finally {
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  /**
   * Pick the answer for a request.
   *
   * :param request: The request.
   * :param path: The URL path without query.
   * :return: A promise of {status, body, headers?}.
   */
  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request, path);
    }
    const key = CentreApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return CentreApi.tooMany(general.retryAfterSeconds);
    }
    const routes = {
      [`${CentreApi.PREFIX}/health`]: {GET: () => this.health()},
      [`${CentreApi.PREFIX}/state`]: {GET: async () => ({status: 200, body: await this.service.state()})},
      [`${CentreApi.PREFIX}/check`]: {POST: async () => this.withBody(request, (body) => this.service.check(body))},
      [`${CentreApi.PREFIX}/reservations`]: {POST: async () => this.reserve(request, key)},
      [`${CentreApi.PREFIX}/staff/reset-demo`]: {POST: async () => this.resetDemo(request)},
      [`${CentreApi.PREFIX}/demo/load`]: {POST: async () => this.demoData(request, key, true)},
      [`${CentreApi.PREFIX}/demo/clear`]: {POST: async () => this.demoData(request, key, false)},
    };
    const route = routes[path];
    if (!route) {
      return {status: 404, body: {ok: false, reason: "Not found."}};
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
  }

  /**
   * Reserve, within the per-client and overall reservation limits.
   *
   * :param request: The request.
   * :param key: The client key.
   * :return: A promise of the answer.
   */
  async reserve(request, key) {
    for (const limiter of [this.reservationLimiter, this.reservationTotal]) {
      const result = limiter.take(limiter === this.reservationTotal ? "all" : key);
      if (!result.allowed) {
        return CentreApi.tooMany(result.retryAfterSeconds);
      }
    }
    return this.withBody(request, (body) => this.service.reserve(body));
  }

  /**
   * Re-seed the demo data, for staff only. Logged without the code.
   *
   * :param request: The request.
   * :return: A promise of the answer.
   */
  async resetDemo(request) {
    const answer = await this.service.resetDemo(request.headers);
    if (answer.status === 200) {
      this.log({level: "info", msg: "demo data reset", stockLines: answer.body.stockLines});
    }
    return answer;
  }

  /**
   * Public demo/load or demo/clear. The centre has no patient data, so both put the
   * seed stock back with no reservations.
   *
   * :param request: The request ({} body).
   * :param key: The client key.
   * :param demo: True for load.
   * :return: A promise of the answer.
   */
  async demoData(request, key, demo) {
    const limit = this.demoLimiter.take(key);
    if (!limit.allowed) {
      return CentreApi.tooMany(limit.retryAfterSeconds);
    }
    return this.withBody(request, async () => {
      const counts = await this.repo.resetDemo(CentreService.seedRows());
      this.log({level: "info", msg: demo ? "demo data loaded" : "demo data cleared", stockLines: counts.stockLines});
      return {status: 200, body: {ok: true, demo, counts}};
    });
  }

  /** The hub, which may call demo/load and demo/clear from a browser. */
  static HUB = "https://hub.care.example.invalid";

  /**
   * :param request: The request.
   * :param path: The path.
   * :return: The request's origin when it may read the answer, else null.
   */
  corsOrigin(request, path) {
    const origin = request.headers.origin;
    if (origin === this.allowedOrigin || (origin === CentreApi.HUB && String(path).startsWith(`${CentreApi.PREFIX}/demo/`))) {
      return origin;
    }
    return null;
  }

  /**
   * The health check: the database must answer.
   *
   * :return: A promise of the answer.
   */
  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "alderbrook-blood-centre-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The centre's database is not reachable."}};
    }
  }

  /**
   * Answer a CORS preflight: only the site's own origin may call from a browser.
   *
   * :param request: The request.
   * :return: The answer.
   */
  preflight(request, path) {
    if (!this.corsOrigin(request, path)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the centre's server."}};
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
   * Read and parse a JSON body of at most MAX_BODY bytes, then run the operation.
   *
   * :param request: The request.
   * :param operation: Called with the parsed body; returns a promise of the answer.
   * :return: A promise of the answer.
   */
  async withBody(request, operation) {
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}};
    }
    const declared = Number(request.headers["content-length"] || 0);
    if (declared > CentreApi.MAX_BODY) {
      return {status: 413, body: {ok: false, reason: "The request is too large."}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > CentreApi.MAX_BODY) {
        return {status: 413, body: {ok: false, reason: "The request is too large."}};
      }
      chunks.push(chunk);
    }
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    return operation(body);
  }

  /**
   * :param retryAfterSeconds: When the client may try again.
   * :return: A 429 answer.
   */
  static tooMany(retryAfterSeconds) {
    return {
      status: 429,
      body: {ok: false, reason: "Too many requests. Wait a minute and try again."},
      headers: {"retry-after": String(retryAfterSeconds)},
    };
  }

  /**
   * Send an answer with the security and CORS headers.
   *
   * :param request: The request.
   * :param response: The response.
   * :param answer: {status, body, headers?}.
   */
  send(request, response, answer, path = "") {
    const headers = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "vary": "Origin",
      ...answer.headers,
    };
    const origin = this.corsOrigin(request, path);
    if (origin) {
      headers["access-control-allow-origin"] = origin;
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
