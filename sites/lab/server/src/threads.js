import { Jws } from "./jws.js";

/**
 * Provider document threads (docs/care-v2.md rule 4): a PATIENT asks this provider for a
 * document (for example the itemised bill to send with a claim). The registry relays the
 * patient's request as a doc.request signed with its CareID key to POST threads/inbox; staff
 * see the open requests and reply with a document, which goes back signed as doc.reply to the
 * registry, into the patient's thread, where the patient decides whether to send it to the
 * insurer. The provider never answers the insurer and the insurer cannot ask a provider: an
 * insurer's document request goes to the patient. The same file serves the clinic, the
 * hospital and the lab.
 *
 * Stored in provider_threads (Postgres when the repository has a pool, else in memory).
 * Every answer is {status, body}.
 */
export class ProviderThreads {
  /** Where replies may go: the registry only, never an insurer. */
  static REGISTRY_THREADS = "https://carerelay-api.ritechy.com/registry/api/threads/inbox";

  static REF = /^PT-[0-9]{1,12}$/;
  static MAX_FILE_BODY = 8 * 1024 * 1024;
  static MIMES = ["application/pdf", "image/png", "image/jpeg"];

  static SCHEMA = `
    CREATE TABLE IF NOT EXISTS provider_threads (
      id text PRIMARY KEY, from_key text NOT NULL, reply_url text NOT NULL, ref text NOT NULL, patient_id text NOT NULL,
      subject text NOT NULL, body text NOT NULL, link_ref text, status text NOT NULL CHECK (status IN ('open', 'answered')),
      reply text, delivery text, received_at text NOT NULL, answered_at text, UNIQUE (from_key, ref)
    );
  `;

  static FIELDS = ["id", "fromKey", "replyUrl", "ref", "patientId", "subject", "body", "linkRef", "status", "reply", "delivery", "receivedAt", "answeredAt"];

  /**
   * :param options: repo, outbox (signer, fetchFn), careId (CareIdVerifier, whose key(kid)
   *   checks the registry's signature), registryUrl (the registry's threads/inbox), provider
   *   (this site's registry key), now (Date clock).
   */
  constructor(options) {
    this.repo = options.repo;
    this.outbox = options.outbox;
    this.careId = options.careId ?? null;
    this.registryUrl = options.registryUrl ?? ProviderThreads.REGISTRY_THREADS;
    this.provider = options.provider;
    this.now = options.now ?? (() => new Date());
    this.memory = [];
    this.ready = null;
  }

  static refuse(status, reason, field = undefined) {
    return {status, body: field ? {ok: false, reason, field} : {ok: false, reason}};
  }

  static column(field) {
    return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  }

  get pool() {
    return this.repo && this.repo.pool;
  }

  async db() {
    this.ready ??= this.pool.query(ProviderThreads.SCHEMA);
    await this.ready;
    return this.pool;
  }

  async rows() {
    if (!this.pool) {
      return structuredClone(this.memory);
    }
    const result = await (await this.db()).query("SELECT * FROM provider_threads ORDER BY received_at DESC LIMIT 200");
    return result.rows.map((row) => Object.fromEntries(ProviderThreads.FIELDS.map((f) => [f, row[ProviderThreads.column(f)] ?? null])));
  }

  async insert(row) {
    if (!this.pool) {
      if (this.memory.some((item) => item.fromKey === row.fromKey && item.ref === row.ref)) {
        return false;
      }
      this.memory.unshift({...row});
      return true;
    }
    const result = await (await this.db()).query(`INSERT INTO provider_threads (${ProviderThreads.FIELDS.map(ProviderThreads.column).join(", ")})
      VALUES (${ProviderThreads.FIELDS.map((_, i) => `$${i + 1}`).join(", ")}) ON CONFLICT DO NOTHING`, ProviderThreads.FIELDS.map((f) => row[f] ?? null));
    return result.rowCount === 1;
  }

  async update(id, fields) {
    if (!this.pool) {
      Object.assign(this.memory.find((item) => item.id === id) || {}, fields);
      return;
    }
    const names = Object.keys(fields);
    await (await this.db()).query(`UPDATE provider_threads SET ${names.map((f, i) => `${ProviderThreads.column(f)} = $${i + 2}`).join(", ")} WHERE id = $1`, [id, ...names.map((f) => fields[f])]);
  }

  /** Empty the table (reset-demo). */
  async reset() {
    this.memory = [];
    if (this.pool) {
      await (await this.db()).query("DELETE FROM provider_threads");
    }
  }

  static async readText(request, max) {
    let text = "";
    for await (const chunk of request) {
      text += chunk;
      if (text.length > max) {
        return null;
      }
    }
    return text;
  }

  /**
   * Route threads/inbox (signed by the registry for the patient), staff/threads and
   * staff/threads/:id/reply. :param staff: () => a refusal or null.
   * :return: A promise of the answer, or null when the path is not ours.
   */
  async route(request, rest, staff) {
    const reply = /^staff\/threads\/(TH-[0-9]{1,12})\/reply$/.exec(rest);
    if (rest !== "threads/inbox" && rest !== "staff/threads" && !reply) {
      return null;
    }
    const method = rest === "staff/threads" ? "GET" : "POST";
    if (request.method !== method) {
      return {status: 405, body: {ok: false, reason: "Method not allowed."}, headers: {allow: method}};
    }
    if (rest === "threads/inbox") {
      return this.inbox(request);
    }
    const refused = staff();
    if (refused) {
      return refused;
    }
    if (!reply) {
      return {status: 200, body: {ok: true, threads: (await this.rows()).map(({replyUrl, ...row}) => row)}};
    }
    const text = await ProviderThreads.readText(request, ProviderThreads.MAX_FILE_BODY);
    if (text === null) {
      return ProviderThreads.refuse(413, "The request is too large.");
    }
    try {
      return await this.reply(reply[1], JSON.parse(text || "{}"));
    } catch (error) {
      if (error instanceof SyntaxError) {
        return ProviderThreads.refuse(400, "The request is not valid JSON.");
      }
      throw error;
    }
  }

  /** :return: A refusal when the message was not signed by the registry with its CareID key, else null. */
  async fromRegistry(headers, text) {
    if (String(headers["x-carerelay-provider"] || "") !== "registry") {
      return ProviderThreads.refuse(403, "Only a patient's request, relayed by the registry, may open a thread here. Insurers and providers do not send documents to each other.");
    }
    const parsed = Jws.parse(String(headers["x-carerelay-signature"] || ""));
    const key = parsed && parsed.header.kid && this.careId ? await this.careId.key(parsed.header.kid).catch(() => undefined) : undefined;
    if (!parsed || !key || parsed.payloadText !== text || !Jws.verifyWith(parsed, key)) {
      return ProviderThreads.refuse(401, "The registry's signature is not valid.");
    }
    return null;
  }

  async inbox(request) {
    if (!this.careId) {
      return ProviderThreads.refuse(503, "Signed messages are not enabled on this server.");
    }
    const text = await ProviderThreads.readText(request, 16 * 1024);
    if (text === null) {
      return ProviderThreads.refuse(413, "The request is too large.");
    }
    const refused = await this.fromRegistry(request.headers, text);
    if (refused) {
      return refused;
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      return ProviderThreads.refuse(400, "The request is not valid JSON.");
    }
    const str = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
    if (!body || body.type !== "doc.request" || !str(body.ref, 40) || !ProviderThreads.REF.test(body.ref) || !str(body.patientId, 20)
      || !str(body.subject, 160) || !str(body.body, 1000) || (body.linkRef !== undefined && body.linkRef !== null && !str(body.linkRef, 60))) {
      return ProviderThreads.refuse(422, "A doc.request is {type, ref (PT-n), patientId, subject, body, linkRef?}.");
    }
    const id = `TH-${String(Date.now()).slice(-9)}${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`;
    const stored = await this.insert({id, fromKey: "registry", replyUrl: this.registryUrl, ref: body.ref, patientId: body.patientId,
      subject: body.subject.trim(), body: body.body.trim(), linkRef: body.linkRef || null, status: "open", reply: null, delivery: null, receivedAt: this.now().toISOString(), answeredAt: null});
    return {status: stored ? 201 : 200, body: {ok: true, thread: {ref: body.ref, status: "open"}, duplicate: !stored}};
  }

  /** POST staff/threads/:id/reply {body?, document: {title, mime, dataBase64}}. */
  async reply(id, body) {
    const thread = (await this.rows()).find((row) => row.id === id);
    if (!thread) {
      return ProviderThreads.refuse(404, "No document request has that id.");
    }
    if (thread.status !== "open") {
      return ProviderThreads.refuse(409, "This request was already answered.");
    }
    const doc = body && body.document;
    if (!doc || typeof doc !== "object" || !ProviderThreads.MIMES.includes(doc.mime) || typeof doc.dataBase64 !== "string" || !doc.dataBase64 || doc.dataBase64.length > 7 * 1024 * 1024) {
      return ProviderThreads.refuse(422, "Attach a document: {title, mime (PDF, PNG or JPEG), dataBase64}, up to 5 MB.", "document");
    }
    if (/\/insurer(\/|$)/.test(thread.replyUrl)) {
      return ProviderThreads.refuse(409, "A provider never sends anything to the insurer. Answer the patient; they choose what to send.");
    }
    const note = typeof body.body === "string" ? body.body.trim().slice(0, 1000) : "";
    const message = JSON.stringify({type: "doc.reply", patientId: thread.patientId, ref: thread.ref, body: note,
      document: {title: typeof doc.title === "string" && doc.title.trim() ? doc.title.trim().slice(0, 120) : "Document", mime: doc.mime, dataBase64: doc.dataBase64}});
    let delivery;
    if (!this.outbox || !this.outbox.signer) {
      delivery = "not sent: the signing key is not configured";
    } else {
      try {
        const response = await (this.outbox.fetchFn ?? fetch)(thread.replyUrl, {method: "POST", body: message, signal: AbortSignal.timeout(10000),
          headers: {"content-type": "application/json", "x-carerelay-provider": this.provider, "x-carerelay-signature": this.outbox.signer.sign(message)}});
        delivery = response.ok ? "sent" : `refused (${response.status})`;
      } catch (error) {
        delivery = "not sent: unreachable";
      }
    }
    if (delivery === "sent") {
      await this.update(id, {status: "answered", reply: note, delivery, answeredAt: this.now().toISOString()});
      return {status: 200, body: {ok: true, thread: {id, status: "answered"}, delivery}};
    }
    await this.update(id, {delivery});
    return ProviderThreads.refuse(502, `The reply was ${delivery}. Try again.`);
  }
}
