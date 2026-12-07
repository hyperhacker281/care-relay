import { createHash, timingSafeEqual } from "node:crypto";
import { LabService } from "./lab-service.js";
import { RateLimiter } from "./rate-limit.js";
import { ProviderThreads } from "./threads.js";
import { LabV2Service } from "./v2-service.js";

/**
 * The HTTP API of Clearpath Diagnostics, served under /lab/api/.
 *
 * Public:  GET health, GET state, GET slots?test=&date=&home=&site=&area=
 * Signed:  POST orders/inbox (carerelay.lab-order from a verified clinic or hospital)
 * CareID:  GET my/orders and GET my/reports (records:read), POST bookings (appointments:write)
 * Staff (X-Staff-Code): GET staff/overview, POST bookings/:id/collected,
 *          POST orders/:code/walk-in, POST orders/:code/result,
 *          POST staff/reset-demo (clear this site's patient records; = demo/clear)
 * Demo data (public, {} body, 5 a minute per IP): POST demo/load (catalogue + patient demo
 *          records), POST demo/clear (catalogue only, no patient records)
 *
 * v2 (docs/care-v2.md, see v2-service.js):
 * Public:  GET info, GET tests?q=, GET slots/earliest?test=, GET slots/day?date=&test=,
 *          GET slots/check?date=&time=&test=
 * Signed:  POST bookings/inbox (lab.booking from a verified clinic or hospital), POST threads/inbox
 *          (doc.request from the insurer; staff: GET staff/threads, POST staff/threads/:id/reply)
 * CareID:  GET/POST me/bookings, PATCH me/bookings/:code {grantCode}, POST me/bookings/:code/cancel,
 *          GET me/reports, GET me/reports/:code/file?version=
 * Staff:   GET staff/desk?date=, GET staff/bookings/:code, POST staff/bookings/:code/report (8 MB),
 *          GET staff/reports/:code/file?version=
 */
export class LabApi {
  static PREFIX = "/lab/api";
  static MAX_BODY = 8 * 1024;
  static MAX_FILE_BODY = 8 * 1024 * 1024;
  static ORIGINS = ["https://carerelay-lab.vercel.app", "https://carerelay-hub.vercel.app"];

  /**
   * :param options: repo, outbox, verifier (CareIdVerifier), senders (SenderVerifier),
   *   staffCode, allowedOrigins, log, limits {perMinute, writesPerMinute,
   *   staffFailuresPerMinute, inboxPerMinute}, now (ms clock), apiHost.
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new LabService(options.repo, options.outbox ?? null);
    this.threads = new ProviderThreads({repo: options.repo, outbox: options.outbox, careId: options.verifier, registryUrl: options.apiHost ? `${options.apiHost.replace(/\/$/, "")}/registry/api/threads/inbox` : undefined, provider: "lab"});
    this.v2 = new LabV2Service({repo: options.repo, outbox: options.outbox ?? null, apiHost: options.apiHost});
    this.senders = options.senders;
    this.verifier = options.verifier;
    this.staffDigest = options.staffCode ? LabApi.digest(options.staffCode) : null;
    this.allowedOrigins = options.allowedOrigins ?? LabApi.ORIGINS;
    this.log = options.log ?? LabApi.jsonLog;
    const limits = {perMinute: 120, writesPerMinute: 20, staffFailuresPerMinute: 10, inboxPerMinute: 60, ...options.limits};
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.writeLimiter = new RateLimiter(limits.writesPerMinute, 60000, now);
    this.staffFailures = new RateLimiter(limits.staffFailuresPerMinute, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.inboxLimiter = new RateLimiter(limits.inboxPerMinute, 60000, now);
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
      this.send(request, response, {status: 500, body: {ok: false, reason: "The lab's server had a problem. Try again shortly."}});
    } finally {
      // Paths hold order codes and booking ids, never patient details.
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  async route(request, path) {
    if (request.method === "OPTIONS") {
      return this.preflight(request);
    }
    const key = LabApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return LabApi.tooMany(general.retryAfterSeconds);
    }
    if (!path.startsWith(`${LabApi.PREFIX}/`)) {
      return LabApi.notFound();
    }
    const rest = path.slice(LabApi.PREFIX.length + 1);
    const query = new URL(request.url, "http://localhost").searchParams;
    const write = async (operation) => {
      const limited = this.writeLimiter.take(key);
      return limited.allowed ? operation() : LabApi.tooMany(limited.retryAfterSeconds);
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
      return answer ?? LabApi.notFound();
    }
    let match;
    const routes = [];
    const v2 = this.v2;
    if (rest === "info") {
      routes.push({GET: () => v2.info()});
    } else if (rest === "tests") {
      routes.push({GET: () => v2.tests(query)});
    } else if (rest === "holds") {
      // Agent mesh: a verified partner holds a free slot for 30 minutes (REF code only).
      routes.push({POST: () => write(() => this.withBody(request, (body) => v2.hold(body)))});
    } else if (rest === "slots/earliest") {
      routes.push({GET: () => v2.earliest(query)});
    } else if (rest === "slots/day" || rest === "slots/check") {
      routes.push({GET: () => v2.day(query, rest === "slots/check")});
    } else if (rest === "bookings/inbox") {
      routes.push({POST: () => this.inbox(request, LabV2Service.SENDERS, (body, provider) => v2.inbox(body, provider), "lab booking received")});
    } else if (rest === "me/bookings") {
      routes.push({
        GET: careId("records:read", (identity) => v2.mine(identity)),
        POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => v2.book(identity, body))())),
      });
    } else if ((match = /^me\/bookings\/([A-Z0-9-]{1,20})$/.exec(rest))) {
      const code = match[1];
      routes.push({PATCH: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => v2.setGrant(identity, code, body))()))});
    } else if ((match = /^me\/bookings\/([A-Z0-9-]{1,20})\/cancel$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: () => write(() => this.withBody(request, () => careId("appointments:write", (identity) => v2.cancel(identity, code))(), true))});
    } else if (rest === "me/reports") {
      routes.push({GET: careId("records:read", (identity) => v2.myReports(identity))});
    } else if ((match = /^me\/reports\/([A-Z0-9-]{1,20})\/file$/.exec(rest))) {
      const code = match[1];
      routes.push({GET: careId("records:read", (identity) => v2.myReportFile(identity, code, query.get("version")))});
    } else if (rest === "staff/desk") {
      routes.push({GET: staff(() => v2.desk(query))});
    } else if ((match = /^staff\/bookings\/([A-Z0-9-]{1,20})$/.exec(rest))) {
      const code = match[1];
      routes.push({GET: staff(() => v2.staffBooking(code))});
    } else if ((match = /^staff\/bookings\/([A-Z0-9-]{1,20})\/report$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => v2.release(code, body), false, LabApi.MAX_FILE_BODY)))});
    } else if ((match = /^staff\/reports\/([A-Z0-9-]{1,20})\/file$/.exec(rest))) {
      const code = match[1];
      routes.push({GET: staff(() => v2.staffReportFile(code, query.get("version")))});
    } else if (rest === "health") {
      routes.push({GET: () => this.health()});
    } else if (rest === "state") {
      routes.push({GET: () => this.service.state()});
    } else if (rest === "slots") {
      routes.push({GET: () => this.service.slots(query)});
    } else if (rest === "orders/inbox") {
      routes.push({POST: () => this.inbox(request, LabService.ORDERERS, (body, provider) => this.service.receiveOrder(body, provider), "order received")});
    } else if (rest === "my/orders") {
      routes.push({GET: careId("records:read", (identity) => this.service.myOrders(identity))});
    } else if (rest === "my/reports") {
      routes.push({GET: careId("records:read", (identity) => this.service.myReports(identity))});
    } else if (rest === "bookings") {
      routes.push({POST: () => write(() => this.withBody(request, (body) => careId("appointments:write", (identity) => this.service.book(identity, body))()))});
    } else if (rest === "staff/overview") {
      routes.push({GET: staff(() => this.service.overview())});
    } else if (rest === "staff/reset-demo") {
      routes.push({POST: staff(() => write(() => this.withBody(request, () => this.resetDemo(false), true)))});
    } else if (rest === "demo/load" || rest === "demo/clear") {
      routes.push({POST: () => {
        const limited = this.demoLimiter.take(key);
        return limited.allowed
          ? this.withBody(request, async () => {
            const demo = rest === "demo/load";
            const answer = await this.resetDemo(demo);
            return {status: 200, body: {ok: true, demo, counts: answer.body.reset}};
          })
          : LabApi.tooMany(limited.retryAfterSeconds);
      }});
    } else if ((match = /^bookings\/([A-Z0-9-]{1,32})\/collected$/.exec(rest))) {
      const id = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, () => this.service.collected(id), true)))});
    } else if ((match = /^orders\/([A-Z0-9-]{4,40})\/walk-in$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, () => this.service.walkIn(code), true)))});
    } else if ((match = /^orders\/([A-Z0-9-]{4,40})\/result$/.exec(rest))) {
      const code = match[1];
      routes.push({POST: staff(() => write(() => this.withBody(request, (body) => this.service.release(code, body))))});
    }
    const route = routes[0];
    if (!route) {
      return LabApi.notFound();
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    return action();
  }

  /**
   * A signed inbox: the sender must be a verified clinic or hospital in the registry, and
   * the signature must cover the exact body.
   *
   * :param request: The request.
   * :param types: Provider types allowed.
   * :param operation: Called with (body, provider).
   * :param what: Log message.
   * :return: A promise of the answer.
   */
  async inbox(request, types, operation, what) {
    const limited = this.inboxLimiter.take("all");
    if (!limited.allowed) {
      return LabApi.tooMany(limited.retryAfterSeconds);
    }
    return this.withBody(request, async (body, text) => {
      const checked = await this.senders.verify(request.headers, text, types);
      if (!checked.ok) {
        return {status: checked.status, body: {ok: false, reason: checked.reason}};
      }
      const answer = await operation(body, checked.provider);
      this.log({level: "info", msg: what, from: checked.provider.key, status: answer.status});
      return answer;
    });
  }

  /**
   * Put the lab's records back to a clean start, or with demo to the full demo seed;
   * three weeks of slots either way (and today's demo visits with demo).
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
    if (typeof given === "string" && given && timingSafeEqual(LabApi.digest(given), this.staffDigest)) {
      return null;
    }
    const failures = this.staffFailures.take(key);
    if (!failures.allowed) {
      return LabApi.tooMany(failures.retryAfterSeconds);
    }
    return {status: 401, body: {ok: false, reason: "The staff code is not right."}};
  }

  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "clearpath-diagnostics-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The lab's database is not reachable."}};
    }
  }

  preflight(request) {
    if (!this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the lab's server."}};
    }
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
        "access-control-allow-headers": "content-type, accept, authorization, x-staff-code",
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
   * :param limit: The largest body in bytes.
   */
  async withBody(request, operation, optional = false, limit = LabApi.MAX_BODY) {
    const declared = Number(request.headers["content-length"] || 0);
    if (declared > limit) {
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
    return operation(body, Buffer.concat(chunks).toString("utf8"));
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
