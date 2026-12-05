import { InsurerService } from "./insurer-service.js";
import { RateLimiter } from "./rate-limit.js";

/**
 * The HTTP API of Meridian Health Mutual, served under /insurer/api/.
 *
 *   GET  /insurer/api/health                         database reachable?
 *   GET  /insurer/api/state                          public: plans, rules, network, facts
 *   POST /insurer/api/coverage/estimate              public: estimate, read only
 *   POST /insurer/api/claims/inbox                   claim.submit signed by the registry: the patient's own claim
 *                                                    from the claim basket (8 MB). A claim from a provider is
 *                                                    always refused (403) and logged.
 *   POST /insurer/api/threads/inbox                  doc.reply signed by the registry: the patient's answer (8 MB);
 *                                                    a provider's reply is refused (403)
 *   POST /insurer/api/staff/claims/:code/doc-requests X-Staff-Code: ask the patient for a document
 *   GET  /insurer/api/staff/documents/:id            X-Staff-Code: one claim document
 *   GET  /insurer/api/me/coverage[?patient=]         CareID records:read
 *   GET  /insurer/api/me/claims[?patient=]           CareID records:read
 *   POST /insurer/api/me/pre-approvals               CareID claims:submit
 *   GET  /insurer/api/staff/claims                   X-Staff-Code
 *   POST /insurer/api/staff/pre-approvals/:id/decide X-Staff-Code
 *   POST /insurer/api/staff/reset-demo               X-Staff-Code
 *   POST /insurer/api/demo/load, demo/clear          public, {} body, 5 a minute: load the demo
 *                                                    members and claims, or clear to none
 */
export class InsurerApi {
  static PREFIX = "/insurer/api";

  /** Largest request body accepted, in bytes. */
  static MAX_BODY = 8 * 1024;

  /** Signed messages that carry files (claim.submit, doc.reply). */
  static MAX_FILE_BODY = 8 * 1024 * 1024;

  static DEFAULT_ORIGINS = ["https://insurer.care.example.invalid", "https://hub.care.example.invalid"];

  /**
   * :param options: repo, senders, careId, staffCode, allowedOrigins, log, limits
   *   {perMinute, writesPerMinute, inboxPerMinute}, now.
   */
  constructor(options) {
    this.repo = options.repo;
    this.log = options.log ?? InsurerApi.jsonLog;
    this.service = new InsurerService({...options, log: this.log});
    this.allowedOrigins = options.allowedOrigins ?? InsurerApi.DEFAULT_ORIGINS;
    const limits = {perMinute: 120, writesPerMinute: 20, inboxPerMinute: 120, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.writeLimiter = new RateLimiter(limits.writesPerMinute, 60000, now);
    this.inboxLimiter = new RateLimiter(limits.inboxPerMinute, 60000, now);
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
   * :param request: The request.
   * :return: The client key for rate limits.
   */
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
    const url = new URL(request.url || "/", "http://localhost");
    try {
      const answer = await this.route(request, url);
      status = answer.status;
      this.send(request, response, answer);
    } catch (error) {
      status = 500;
      this.log({level: "error", msg: "request failed", method: request.method, path: url.pathname, error: String(error && error.message || error)});
      this.send(request, response, {status: 500, body: {ok: false, reason: "Meridian's server had a problem. Try again shortly."}});
    } finally {
      this.log({level: "info", msg: "request", method: request.method, path: url.pathname, status: status, ms: Date.now() - started});
    }
  }

  /**
   * Pick the answer for a request.
   *
   * :param request: The request.
   * :param url: The parsed URL.
   * :return: A promise of {status, body, headers?}.
   */
  async route(request, url) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = InsurerApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return InsurerApi.tooMany(general.retryAfterSeconds);
    }
    const path = url.pathname;
    const p = InsurerApi.PREFIX;
    const decide = new RegExp(`^${p}/staff/pre-approvals/([^/]{1,40})/decide$`).exec(path);
    const ask = new RegExp(`^${p}/staff/claims/([A-Z0-9-]{3,40})/doc-requests$`).exec(path);
    const doc = new RegExp(`^${p}/staff/documents/([0-9]{1,12})$`).exec(path);
    const routes = {
      [`${p}/health`]: {GET: () => this.health()},
      [`${p}/state`]: {GET: () => this.service.state()},
      [`${p}/coverage/estimate`]: {POST: () => this.withBody(request, (body) => this.service.estimate(body))},
      [`${p}/claims/inbox`]: {POST: () => this.inbox(request, key)},
      [`${p}/threads/inbox`]: {POST: () => this.inbox(request, key, true)},
      [`${p}/me/coverage`]: {GET: () => this.service.myCoverage(request.headers, url.searchParams)},
      [`${p}/me/claims`]: {GET: () => this.service.myClaims(request.headers, url.searchParams)},
      [`${p}/me/pre-approvals`]: {POST: () => this.write(request, key, (body) => this.service.requestPreApproval(request.headers, body))},
      [`${p}/staff/claims`]: {GET: () => this.service.staffQueue(request.headers)},
      [`${p}/staff/reset-demo`]: {POST: () => this.write(request, key, () => this.service.resetDemo(request.headers))},
      [`${p}/demo/load`]: {POST: () => this.demo(request, key, true)},
      [`${p}/demo/clear`]: {POST: () => this.demo(request, key, false)},
    };
    if (ask) {
      routes[path] = {POST: () => this.write(request, key, (body) => this.service.v2.staffAsk(request.headers, ask[1], body))};
    }
    if (doc) {
      routes[path] = {GET: () => this.service.v2.staffDocument(request.headers, doc[1])};
    }
    if (decide) {
      routes[path] = {POST: () => this.write(request, key, (body) => this.service.decide(request.headers, decodeURIComponent(decide[1]), body))};
    }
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
   * A write, within the per-client write limit.
   */
  async write(request, key, operation) {
    const result = this.writeLimiter.take(key);
    if (!result.allowed) {
      return InsurerApi.tooMany(result.retryAfterSeconds);
    }
    return this.withBody(request, operation);
  }

  /** Public demo/load and demo/clear: a {} body, 5 a minute per client. */
  async demo(request, key, load) {
    const result = this.demoLimiter.take(key);
    if (!result.allowed) {
      return InsurerApi.tooMany(result.retryAfterSeconds);
    }
    return this.withBody(request, () => this.service.demoData(load));
  }

  /**
   * The signed claims inbox: the exact body text goes to the signature check.
   */
  async inbox(request, key, thread = false) {
    const result = this.inboxLimiter.take(key);
    if (!result.allowed) {
      return InsurerApi.tooMany(result.retryAfterSeconds);
    }
    const text = await this.readText(request, InsurerApi.MAX_FILE_BODY);
    if (typeof text !== "string") {
      return text;
    }
    if (thread) {
      // The patient's answer comes through the registry. A provider never answers the insurer
      // directly (docs/care-v2.md rule 4): it answers the patient, who decides what to send.
      if (String(request.headers["x-carerelay-provider"] || "") !== "registry") {
        return {status: 403, body: {ok: false, reason: "Providers do not send documents to the insurer. The patient sends them from the registry."}};
      }
      const refused = await this.service.v2.fromRegistry(request.headers, text);
      return refused || this.service.v2.threadIn(text);
    }
    return this.service.inbox(request.headers, text);
  }

  /** The health check: the database must answer. */
  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "meridian-health-mutual-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "Meridian's database is not reachable."}};
    }
  }

  /** Answer a CORS preflight for an allowed origin. */
  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call Meridian's server."}};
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
   * Read a JSON request's text, at most MAX_BODY bytes.
   *
   * :return: A promise of the text, or of a refusal answer.
   */
  async readText(request, limit = InsurerApi.MAX_BODY) {
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}};
    }
    if (Number(request.headers["content-length"] || 0) > limit) {
      return {status: 413, body: {ok: false, reason: "The request is too large."}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) {
        return {status: 413, body: {ok: false, reason: "The request is too large."}};
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  /**
   * Read and parse a JSON body, then run the operation.
   */
  async withBody(request, operation) {
    const text = await this.readText(request);
    if (typeof text !== "string") {
      return text;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    return operation(body);
  }

  static tooMany(retryAfterSeconds) {
    return {
      status: 429,
      body: {ok: false, reason: "Too many requests. Wait a minute and try again."},
      headers: {"retry-after": String(retryAfterSeconds)},
    };
  }

  /** Send an answer with the security and CORS headers. */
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
