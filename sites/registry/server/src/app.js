import { createHash, timingSafeEqual } from "node:crypto";
import { CareService } from "./care-service.js";
import { SenderVerifier } from "./jws.js";
import { RateLimiter } from "./rate-limit.js";
import { RegistryService } from "./registry-service.js";

/**
 * The HTTP API of the Alderbrook Care Registry, served under /registry/api/.
 *
 * Public reads (any origin may read them from a browser, they hold no private data):
 *   GET  /registry/api/health                 database reachable?
 *   GET  /registry/api/providers              every listing with its public key (a list)
 *   GET  /registry/api/providers/verify       ?origin=... or ?key=... -> {verified, provider}
 *   GET  /registry/api/jwks                   the CareID public key set
 *   GET  /registry/api/changelog              the registry's decisions
 * CareID (browsers only from the allow-list; strict rate limits):
 *   POST /registry/api/careid/login           {patientId, password, scope?} -> token
 *   POST /registry/api/careid/refresh         (Bearer) -> a fresh token, so a chat is never signed out
 *   POST /registry/api/careid/introspect      {token} -> {active, sub, scope, exp}
 * Staff (header X-Staff-Code = STAFF_CODE; 503 when STAFF_CODE is unset):
 *   POST /registry/api/staff/reset-demo       back to the clean default (one empty account)
 * Demo data (public, {} body, 5 a minute per IP; browsers from the allow-list only):
 *   POST /registry/api/demo/load              the full demo seed (four patients and their data)
 *   POST /registry/api/demo/clear             the clean default: only CR-1001, name and DOB
 *   GET  /registry/api/staff/verification-queue          items waiting for review + evidence
 *   GET  /registry/api/staff/documents/:id               one document with its bytes
 *   POST /registry/api/staff/verification/:id/approve    {note?, reviewer?} -> verified
 *   POST /registry/api/staff/verification/:id/reject     {note, reviewer?}  -> rejected
 * Patient, v2 (Authorization: Bearer <CareID>; own data or a dependant's; registry + hub
 * origins only from a browser):
 *   GET    me/profile[?patient=]          profile fields, items, documents (no bytes)
 *   PATCH  me/profile                     {patientId?, addressLine, city, phone, email, emergencyName, emergencyPhone, lat, lon}
 *   POST   me/profile/items               {patientId?, kind, label, detail?} -> self_reported
 *   PATCH  me/profile/items/:id           {kind?, label?, detail?} -> self_reported again
 *   DELETE me/profile/items/:id
 *   POST   me/profile/items/:id/evidence  {documentId} -> pending_review
 *   POST   me/documents                   {patientId?, title, mime, dataBase64, itemId?} (8 MB body; file <= 5 MB, PDF/PNG/JPEG)
 *   GET    me/documents/:id               the document with dataBase64
 *   GET    me/records[?patient=&kind=]    record copies (issuer, version, superseded)
 *   GET    me/grants[?patient=]           share grants
 *   POST   me/grants                      {patientId?, granteeKey, purpose, appointmentRef?, itemIds, recordIds, days?} -> approved
 *   PATCH  me/grants/:code                {itemIds?, recordIds?, days?}
 *   POST   me/grants/:code/approve|decline|revoke
 *   GET    me/notifications[?unread=1]    for the patient and dependants, newest first
 *   POST   me/notifications/read          {ids?}
 *   GET    me/basket[?patient=]           claim basket
 *   PATCH  me/basket/:id                  {include?, documentIds?}
 *   POST   me/basket/send                 {patientId?, itemIds?} -> signed claim.submit to the insurer
 *   GET    me/threads                     message threads
 *   POST   me/threads                     {patientId?, providerKey, subject, body}: the patient asks a provider
 *                                         for a document (signed doc.request to its threads/inbox)
 *   POST   me/threads/:id/reply           {body, documentId?}
 * Providers, v2 (X-CareRelay-Provider + X-CareRelay-Signature, contract §3b):
 *   POST /registry/api/records/inbox        record.push (8 MB body)
 *   POST /registry/api/notifications/inbox  notify
 *   POST /registry/api/basket/inbox         basket.add
 *   POST /registry/api/threads/inbox        doc.request (insurer or provider asks the patient), or doc.reply
 *                                         (a provider answers the patient's request, file added to their documents)
 *   POST /registry/api/grants/request       grant.request -> pending grant + notification
 *   GET  /registry/api/grants/:code/data    signed {"method":"GET","path":...,"iat":...}; 403 unless approved
 */
export class RegistryApi {
  static PREFIX = "/registry/api";

  /** Largest request body accepted, in bytes. */
  static MAX_BODY = 8 * 1024;

  /** Largest body for the endpoints that carry a file (base64 in JSON). */
  static MAX_FILE_BODY = 8 * 1024 * 1024;

  /** Browser origins allowed to call the CareID endpoints. */
  static DEFAULT_ORIGINS = ["https://registry.care.example.invalid", "https://hub.care.example.invalid"];

  /**
   * :param options: repo and signer (required), allowedOrigins, auditSalt, log, limits
   *   {perMinute, loginsPerMinute, loginsPerPatient, loginsPerMinuteTotal,
   *   introspectPerMinute, staffPerMinute}, now, staffCode (null disables staff routes).
   */
  constructor(options) {
    this.repo = options.repo;
    this.service = new RegistryService(options.repo, options.signer, options.auditSalt);
    this.allowedOrigins = options.allowedOrigins ?? RegistryApi.DEFAULT_ORIGINS;
    this.log = options.log ?? RegistryApi.jsonLog;
    const limits = {perMinute: 120, loginsPerMinute: 5, loginsPerPatient: 10, loginsPerMinuteTotal: 60, introspectPerMinute: 30, staffPerMinute: 5, ...options.limits};
    this.staffCode = options.staffCode || null;
    const now = options.now ?? Date.now;
    this.limiter = new RateLimiter(limits.perMinute, 60000, now);
    this.loginLimiter = new RateLimiter(limits.loginsPerMinute, 60000, now);
    this.patientLimiter = new RateLimiter(limits.loginsPerPatient, 15 * 60000, now);
    this.loginTotal = new RateLimiter(limits.loginsPerMinuteTotal, 60000, now);
    this.introspectLimiter = new RateLimiter(limits.introspectPerMinute, 60000, now);
    this.staffLimiter = new RateLimiter(limits.staffPerMinute, 60000, now);
    this.demoLimiter = new RateLimiter(limits.demoPerMinute ?? 5, 60000, now);
    this.deskLimiter = new RateLimiter(limits.deskPerMinute ?? 60, 60000, now);
    this.uploadLimiter = new RateLimiter(limits.uploadsPerMinute ?? 10, 60000, now);
    this.signer = options.signer;
    this.care = new CareService(options.repo, options.signer, {fetchFn: options.fetchFn, now: now, log: this.log});
    this.senders = new SenderVerifier(options.repo, now);
    this.handle = this.handle.bind(this);
  }

  /**
   * :param entry: The fields to log as one JSON line.
   */
  static jsonLog(entry) {
    process.stdout.write(`${JSON.stringify({time: new Date().toISOString(), ...entry})}\n`);
  }

  /**
   * :param request: The request.
   * :return: Who is asking, for rate limits.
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
    let path = "/";
    try {
      const url = new URL(request.url || "/", "http://registry.local");
      path = url.pathname;
      const answer = await this.route(request, url);
      status = answer.status;
      this.send(request, response, answer, path);
    } catch (error) {
      status = 500;
      this.log({level: "error", msg: "request failed", method: request.method, path: path, error: String(error && error.message || error)});
      this.send(request, response, {status: 500, body: {ok: false, reason: "The registry's server had a problem. Try again shortly."}}, path);
    } finally {
      this.log({level: "info", msg: "request", method: request.method, path: path, status: status, ms: Date.now() - started});
    }
  }

  /**
   * :param path: A URL path.
   * :return: True for the CareID endpoints.
   */
  static isCareId(path) {
    return path.startsWith(`${RegistryApi.PREFIX}/careid/`);
  }

  /**
   * :param path: A URL path.
   * :return: True for the patient (me/) and staff endpoints, which browsers may call
   *   only from the allow-list.
   */
  static isPrivate(path) {
    return path.startsWith(`${RegistryApi.PREFIX}/me/`) || path.startsWith(`${RegistryApi.PREFIX}/staff/`) || path.startsWith(`${RegistryApi.PREFIX}/demo/`);
  }

  /** Public reads that any origin may make. */
  static PUBLIC = ["health", "providers", "providers/verify", "jwks", "changelog"].map((rest) => `${RegistryApi.PREFIX}/${rest}`);

  /**
   * Pick the answer for a request.
   *
   * :param request: The request.
   * :param url: The parsed URL.
   * :return: A promise of {status, body, headers?}.
   */
  async route(request, url) {
    const path = url.pathname;
    if (request.method === "OPTIONS") {
      return this.preflight(request, path);
    }
    const key = RegistryApi.clientKey(request);
    const general = this.limiter.take(key);
    if (!general.allowed) {
      return RegistryApi.tooMany(general.retryAfterSeconds);
    }
    const p = RegistryApi.PREFIX;
    const routes = {
      [`${p}/health`]: {GET: () => this.health()},
      [`${p}/providers`]: {GET: () => this.service.providers()},
      [`${p}/providers/verify`]: {GET: () => this.service.verify(url.searchParams)},
      [`${p}/jwks`]: {GET: () => this.service.jwks()},
      [`${p}/changelog`]: {GET: () => this.service.changelog()},
      [`${p}/careid/login`]: {POST: () => this.login(request, key)},
      [`${p}/careid/introspect`]: {POST: () => this.introspect(request, key)},
      [`${p}/careid/refresh`]: {POST: () => this.refresh(request, key)},
      [`${p}/staff/reset-demo`]: {POST: () => this.resetDemo(request, key)},
      [`${p}/demo/load`]: {POST: () => this.demoData(request, key, true)},
      [`${p}/demo/clear`]: {POST: () => this.demoData(request, key, false)},
    };
    const route = routes[path] || this.careRoute(request, url, key);
    if (!route) {
      return {status: 404, body: {ok: false, reason: "Not found."}};
    }
    const action = route[request.method];
    if (!action) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: Object.keys(route).join(", ")}};
    }
    if (RegistryApi.isCareId(path) && request.headers.origin !== undefined && !this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not use CareID sign-in."}};
    }
    if (RegistryApi.isPrivate(path) && request.headers.origin !== undefined && !this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the registry's private endpoints."}};
    }
    return action();
  }

  /**
   * The v2 routes: patient (CareID), staff desk and signed provider endpoints.
   *
   * :param request: The request.
   * :param url: The parsed URL.
   * :param key: The client key.
   * :return: {METHOD: () => promise} or null.
   */
  careRoute(request, url, key) {
    const p = `${RegistryApi.PREFIX}/`;
    if (!url.pathname.startsWith(p)) {
      return null;
    }
    const rest = url.pathname.slice(p.length);
    const query = url.searchParams;
    const care = this.care;
    const json = (operation, limit) => () => this.withBody(request, operation, limit);
    const me = (scope, operation) => () => this.withCareId(request, scope, operation);
    const desk = (operation) => () => this.withDesk(request, key, operation);
    const upload = (operation) => () => {
      const limit = this.uploadLimiter.take(key);
      return limit.allowed ? operation() : RegistryApi.tooMany(limit.retryAfterSeconds);
    };
    const signed = (types, operation, limit) => () => this.withSigned(request, types, operation, limit);
    const READ = "records:read";
    const SHARE = "consent:share";
    let m;
    if (rest === "me/profile") {
      return {GET: me(READ, (c) => care.profile(c, query)), PATCH: me(READ, (c) => json((b) => care.updateProfile(c, b))())};
    }
    if (rest === "me/profile/items") {
      return {POST: me(READ, (c) => json((b) => care.addItem(c, b))())};
    }
    if ((m = /^me\/profile\/items\/([^/]+)$/.exec(rest))) {
      return {PATCH: me(READ, (c) => json((b) => care.editItem(c, m[1], b))()), DELETE: me(READ, (c) => care.deleteItem(c, m[1]))};
    }
    if ((m = /^me\/profile\/items\/([^/]+)\/evidence$/.exec(rest))) {
      return {POST: me(READ, (c) => json((b) => care.attachEvidence(c, m[1], b))())};
    }
    if (rest === "me/documents") {
      return {POST: upload(me(READ, (c) => json((b) => care.upload(c, b), RegistryApi.MAX_FILE_BODY)()))};
    }
    if ((m = /^me\/documents\/([^/]+)$/.exec(rest))) {
      return {GET: me(READ, (c) => care.document(c, m[1]))};
    }
    if (rest === "me/records") {
      return {GET: me(READ, (c) => care.records(c, query))};
    }
    if (rest === "me/grants") {
      return {GET: me(READ, (c) => care.grants(c, query)), POST: me(SHARE, (c) => json((b) => care.createGrant(c, b))())};
    }
    if ((m = /^me\/grants\/([^/]+)$/.exec(rest))) {
      return {PATCH: me(SHARE, (c) => json((b) => care.respondGrant(c, m[1], "edit", b))())};
    }
    if ((m = /^me\/grants\/([^/]+)\/(approve|decline|revoke)$/.exec(rest))) {
      const action = m[2];
      return {POST: me(SHARE, (c) => (action === "approve" ? json((b) => care.respondGrant(c, m[1], action, b))() : this.withOptionalBody(request, (b) => care.respondGrant(c, m[1], action, b))))};
    }
    if (rest === "me/notifications") {
      return {GET: me(READ, (c) => care.notifications(c, query))};
    }
    if (rest === "me/notifications/read") {
      return {POST: me(READ, (c) => json((b) => care.markRead(c, b))())};
    }
    if (rest === "me/basket") {
      return {GET: me(READ, (c) => care.basket(c, query))};
    }
    if (rest === "me/basket/send") {
      return {POST: me("claims:submit", (c) => json((b) => care.sendClaim(c, b))())};
    }
    if ((m = /^me\/basket\/([^/]+)$/.exec(rest))) {
      return {PATCH: me(READ, (c) => json((b) => care.editBasketItem(c, m[1], b))())};
    }
    if (rest === "me/threads") {
      return {GET: me(READ, (c) => care.threads(c)), POST: me(READ, (c) => json((b) => care.askProvider(c, b))())};
    }
    if ((m = /^me\/threads\/([^/]+)\/reply$/.exec(rest))) {
      return {POST: me(READ, (c) => json((b) => care.reply(c, m[1], b))())};
    }
    if (rest === "staff/verification-queue") {
      return {GET: desk(() => care.queue())};
    }
    if ((m = /^staff\/documents\/([^/]+)$/.exec(rest))) {
      return {GET: desk(() => care.staffDocument(m[1]))};
    }
    if ((m = /^staff\/verification\/([^/]+)\/(approve|reject)$/.exec(rest))) {
      return {POST: desk(() => this.withOptionalBody(request, (b) => care.review(m[1], m[2], b)))};
    }
    if (rest === "records/inbox") {
      return {POST: signed(CareService.CARE_TYPES, (provider, b) => care.recordPush(provider, b), RegistryApi.MAX_FILE_BODY)};
    }
    if (rest === "notifications/inbox") {
      return {POST: signed(CareService.NOTIFY_TYPES, (provider, b) => care.notifyIn(provider, b))};
    }
    if (rest === "threads/inbox") {
      return {POST: signed(CareService.NOTIFY_TYPES, (provider, b) => care.threadIn(provider, b), RegistryApi.MAX_FILE_BODY)};
    }
    if (rest === "basket/inbox") {
      return {POST: signed(CareService.CARE_TYPES, (provider, b) => care.basketIn(provider, b))};
    }
    if (rest === "grants/request") {
      return {POST: signed(CareService.CARE_TYPES, (provider, b) => care.grantRequest(provider, b))};
    }
    if ((m = /^grants\/([^/]+)\/data$/.exec(rest))) {
      return {GET: async () => {
        const checked = await this.senders.verifyGet(request.headers, url.pathname, [...CareService.CARE_TYPES, "insurer"]);
        if (!checked.ok) {
          this.log({level: "warn", msg: "grant fetch refused", reason: checked.reason});
          return {status: checked.status, body: {ok: false, reason: checked.reason}};
        }
        return care.grantData(checked.provider, m[1]);
      }};
    }
    return null;
  }

  /**
   * Check the CareID bearer token and its scope, then run the operation with its claims.
   *
   * :param request: The request.
   * :param scope: The scope the endpoint needs.
   * :param operation: Called with the claims.
   * :return: A promise of the answer.
   */
  async withCareId(request, scope, operation) {
    const header = String(request.headers.authorization || "");
    const match = /^Bearer ([A-Za-z0-9_.-]{20,4096})$/.exec(header);
    const claims = match ? this.signer.check(match[1]) : null;
    if (!claims) {
      return {status: 401, body: {ok: false, reason: "Sign in with CareID first (Authorization: Bearer <token>)."}, headers: {"www-authenticate": "Bearer"}};
    }
    if (!claims.scope.includes(scope)) {
      return {status: 403, body: {ok: false, reason: `This CareID token lacks the ${scope} scope.`}};
    }
    return operation(claims);
  }

  /**
   * The verification desk: staff code (constant time) and its own rate limit.
   *
   * :param request: The request.
   * :param key: The client key.
   * :param operation: The operation.
   * :return: A promise of the answer.
   */
  async withDesk(request, key, operation) {
    if (!this.staffCode) {
      return {status: 503, body: {ok: false, reason: "Staff actions are not enabled on this server."}};
    }
    const limit = this.deskLimiter.take(key);
    if (!limit.allowed) {
      return RegistryApi.tooMany(limit.retryAfterSeconds);
    }
    if (!RegistryApi.sameSecret(String(request.headers["x-staff-code"] || ""), this.staffCode)) {
      this.log({level: "warn", msg: "staff code refused", path: "verification desk"});
      return {status: 401, body: {ok: false, reason: "Wrong or missing staff code."}};
    }
    return operation();
  }

  /**
   * Run an operation with a JSON body when one was sent, else with {}.
   */
  async withOptionalBody(request, operation) {
    const length = Number(request.headers["content-length"] || 0);
    if (!request.headers["content-type"] && !length && request.headers["transfer-encoding"] === undefined) {
      return operation({});
    }
    return this.withBody(request, operation);
  }

  /**
   * A signed provider message: read the exact body, check the sender and signature,
   * parse it, then run the operation with the sender's listing.
   *
   * :param request: The request.
   * :param types: Provider types allowed.
   * :param operation: Called with (provider, body).
   * :param limit: Largest body.
   * :return: A promise of the answer.
   */
  async withSigned(request, types, operation, limit = RegistryApi.MAX_BODY) {
    const read = await this.readText(request, limit);
    if (read.answer) {
      return read.answer;
    }
    const checked = await this.senders.verify(request.headers, read.text, types);
    if (!checked.ok) {
      this.log({level: "warn", msg: "inbox refused", reason: checked.reason});
      return {status: checked.status, body: {ok: false, reason: checked.reason}};
    }
    let body;
    try {
      body = JSON.parse(read.text);
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    return operation(checked.provider, body);
  }

  /**
   * Sign in, within the per-client, per-patient and overall limits.
   *
   * :param request: The request.
   * :param key: The client key.
   * :return: A promise of the answer.
   */
  async login(request, key) {
    for (const [limiter, bucket] of [[this.loginLimiter, key], [this.loginTotal, "all"]]) {
      const result = limiter.take(bucket);
      if (!result.allowed) {
        return RegistryApi.tooMany(result.retryAfterSeconds);
      }
    }
    return this.withBody(request, async (body) => {
      // The per-patient limit counts only failed sign-ins, so people signing in correctly
      // to the shared demo account never lock each other out; guessing is still stopped.
      const patientKey = body && typeof body.patientId === "string" ? body.patientId.trim().toUpperCase().slice(0, 32) : null;
      if (patientKey) {
        const result = this.patientLimiter.take(patientKey);
        if (!result.allowed) {
          return RegistryApi.tooMany(result.retryAfterSeconds);
        }
      }
      const answer = await this.service.login(body, key);
      if (patientKey && answer && answer.status === 200) {
        this.patientLimiter.refund(patientKey);
      }
      return answer;
    });
  }

  /**
   * Swap a still-valid token for a fresh one (same person, same scope), so a session that
   * is in use does not end mid-conversation.
   *
   * :param request: The request (Authorization: Bearer <token>).
   * :param key: The client key.
   * :return: A promise of the answer.
   */
  async refresh(request, key) {
    const result = this.introspectLimiter.take(key);
    if (!result.allowed) {
      return RegistryApi.tooMany(result.retryAfterSeconds);
    }
    return this.withCareId(request, "records:read", (claims) => this.service.refresh(claims));
  }

  /**
   * :param request: The request.
   * :param key: The client key.
   * :return: A promise of the answer.
   */
  async introspect(request, key) {
    const result = this.introspectLimiter.take(key);
    if (!result.allowed) {
      return RegistryApi.tooMany(result.retryAfterSeconds);
    }
    return this.withBody(request, (body) => this.service.introspect(body));
  }

  /**
   * Re-seed this site's own tables to the demo data. Needs the staff code.
   *
   * :param request: The request.
   * :param key: The client key.
   * :return: A promise of the answer: 503 without STAFF_CODE, 401 for a wrong code.
   */
  async resetDemo(request, key) {
    if (!this.staffCode) {
      return {status: 503, body: {ok: false, reason: "Staff actions are not enabled on this server."}};
    }
    const limit = this.staffLimiter.take(key);
    if (!limit.allowed) {
      return RegistryApi.tooMany(limit.retryAfterSeconds);
    }
    if (!RegistryApi.sameSecret(String(request.headers["x-staff-code"] || ""), this.staffCode)) {
      this.log({level: "warn", msg: "staff code refused", path: "reset-demo"});
      return {status: 401, body: {ok: false, reason: "Wrong or missing staff code."}};
    }
    const counts = await this.repo.resetDemo();
    this.log({level: "info", msg: "demo data reset", ...counts});
    return {status: 200, body: {ok: true, reset: counts}};
  }

  /**
   * Load the full demo seed, or clear back to the clean default. Public: anyone may
   * reset the demo, 5 times a minute per client.
   *
   * :param request: The request (a JSON body, {}).
   * :param key: The client key.
   * :param demo: True to load the demo data, false to clear it.
   * :return: A promise of {ok, demo, counts}.
   */
  async demoData(request, key, demo) {
    const limit = this.demoLimiter.take(key);
    if (!limit.allowed) {
      return RegistryApi.tooMany(limit.retryAfterSeconds);
    }
    return this.withBody(request, async () => {
      const counts = await this.repo.resetDemo({demo});
      this.log({level: "info", msg: demo ? "demo data loaded" : "demo data cleared", ...counts});
      return {status: 200, body: {ok: true, demo, counts}};
    });
  }

  /**
   * Compare two secrets in constant time.
   *
   * :param given: What the client sent.
   * :param expected: The configured secret.
   * :return: True when they are equal.
   */
  static sameSecret(given, expected) {
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(expected).digest();
    return timingSafeEqual(a, b) && given.length === expected.length;
  }

  /** :return: A promise of the health answer: 200 only when the database answers. */
  async health() {
    try {
      await this.repo.ping();
      return {status: 200, body: {ok: true, service: "alderbrook-care-registry-api"}};
    } catch (error) {
      this.log({level: "error", msg: "database unreachable", error: String(error && error.message || error)});
      return {status: 503, body: {ok: false, reason: "The registry's database is not reachable."}};
    }
  }

  /**
   * Answer a CORS preflight. Public reads need none (simple GETs); the CareID endpoints
   * allow only the allow-list.
   *
   * :param request: The request.
   * :param path: The path.
   * :return: The answer.
   */
  preflight(request, path) {
    if (!(RegistryApi.isCareId(path) || RegistryApi.isPrivate(path)) || !this.allowedOrigins.includes(request.headers.origin)) {
      return {status: 403, body: {ok: false, reason: "This origin may not call the registry's server this way."}};
    }
    const staff = path.startsWith(`${RegistryApi.PREFIX}/staff/`);
    return {
      status: 204,
      body: null,
      headers: {
        "access-control-allow-methods": RegistryApi.isCareId(path) ? "POST, OPTIONS" : staff ? "GET, POST, OPTIONS" : "GET, POST, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": RegistryApi.isCareId(path) ? "content-type, accept" : staff ? "content-type, accept, x-staff-code" : "content-type, accept, authorization",
        "access-control-max-age": "600",
      },
    };
  }

  /**
   * Read a JSON body of at most `limit` bytes (MAX_BODY by default), then run the operation.
   *
   * :param request: The request.
   * :param operation: Called with the parsed body.
   * :param limit: Largest body in bytes.
   * :return: A promise of the answer.
   */
  async withBody(request, operation, limit = RegistryApi.MAX_BODY) {
    const read = await this.readText(request, limit);
    if (read.answer) {
      return read.answer;
    }
    let body;
    try {
      body = JSON.parse(read.text);
    } catch (error) {
      return {status: 400, body: {ok: false, reason: "The request is not valid JSON."}};
    }
    return operation(body);
  }

  /**
   * Read a JSON request's exact text, of at most `limit` bytes.
   *
   * :param request: The request.
   * :param limit: Largest body in bytes.
   * :return: A promise of {text} or {answer}.
   */
  async readText(request, limit = RegistryApi.MAX_BODY) {
    const type = String(request.headers["content-type"] || "");
    if (!type.toLowerCase().startsWith("application/json")) {
      return {answer: {status: 415, body: {ok: false, reason: "Send JSON with Content-Type: application/json."}}};
    }
    if (Number(request.headers["content-length"] || 0) > limit) {
      return {answer: {status: 413, body: {ok: false, reason: "The request is too large."}}};
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > limit) {
        return {answer: {status: 413, body: {ok: false, reason: "The request is too large."}}};
      }
      chunks.push(chunk);
    }
    return {text: Buffer.concat(chunks).toString("utf8")};
  }

  /**
   * :param retryAfterSeconds: When the client may try again.
   * :return: A 429 answer.
   */
  static tooMany(retryAfterSeconds) {
    return {status: 429, body: {ok: false, reason: "Too many requests. Wait a minute and try again."}, headers: {"retry-after": String(retryAfterSeconds)}};
  }

  /**
   * Send an answer with the security and CORS headers.
   *
   * :param request: The request.
   * :param response: The response.
   * :param answer: {status, body, headers?}.
   * :param path: The path.
   */
  send(request, response, answer, path) {
    const headers = {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "vary": "Origin",
      ...answer.headers,
    };
    if (RegistryApi.isCareId(path) || RegistryApi.isPrivate(path)) {
      if (this.allowedOrigins.includes(request.headers.origin)) {
        headers["access-control-allow-origin"] = request.headers.origin;
      }
    } else if (request.method === "GET" && RegistryApi.PUBLIC.includes(path)) {
      // The register and the public key are public by design, like the JWKS of any issuer.
      headers["access-control-allow-origin"] = "*";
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
