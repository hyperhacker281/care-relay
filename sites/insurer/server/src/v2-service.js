import { createHash } from "node:crypto";
import { ClaimDesk } from "../../js/claim-desk.js";
import { CoverageRules } from "../../js/coverage-rules.js";
import { Jws } from "./jws.js";

/**
 * Meridian v2 (docs/care-v2.md §6 step 6): claims come only from the patient's claim
 * basket, as claim.submit signed by the registry; they are decided by the plan rules at
 * once, or held as "needs documents" when a required document is missing. Staff (or the
 * rules) ask the PATIENT, through a registry thread, for the document (never a provider
 * directly: the patient may ask the provider themselves); the patient's reply comes back
 * signed by the registry and the claim is decided again.
 *
 * Every answer is {status, body}.
 */
export class InsurerV2 {
  /** Service codes that need a clinical document (visit note or discharge summary) besides the invoice. */
  static NEEDS_NOTE = {"SPEC-VISIT": /visit note|discharge|clinic letter|consultation/i, "ADMIT-DAY": /discharge/i, "ICU-DAY": /discharge/i};

  static MIMES = ["application/pdf", "image/png", "image/jpeg"];

  static MAX_FILE = 5 * 1024 * 1024;

  /** Rule outcome per line → basket item status at the registry. */
  static ITEM_STATUS = {"covered": "paid", "partly covered": "paid", "not covered": "rejected", "held": "sent"};

  /** Claim status as care-v2 names it. */
  static V2_STATUS = {"approved": "approved", "partly approved": "part_approved", "denied": "rejected", "needs documents": "needs_documents", "needs pre-approval": "needs_pre_approval", "received": "received"};

  /**
   * :param base: The InsurerService (repo, careId, senders, now, log, iso, staffRefusal).
   * :param options: signer (ProviderSigner or null), registryApi (base URL), fetchFn.
   */
  constructor(base, options = {}) {
    this.base = base;
    this.repo = base.repo;
    this.signer = options.signer || null;
    this.registryApi = (options.registryApi || "https://carerelay-api.ritechy.com/registry/api").replace(/\/$/, "");
    this.fetchFn = options.fetchFn || fetch;
    this.pending = Promise.resolve();
  }

  static refuse(status, reason, field = undefined) {
    return {status, body: field ? {ok: false, reason, field} : {ok: false, reason}};
  }

  /**
   * Check a message signed by the registry with its CareID key (from its JWKS).
   *
   * :return: A promise of null when good, else the refusal.
   */
  async fromRegistry(headers, text) {
    if (String(headers["x-carerelay-provider"] || "") !== "registry") {
      return InsurerV2.refuse(401, "This message must come from the registry.");
    }
    const parsed = Jws.parse(String(headers["x-carerelay-signature"] || ""));
    const key = parsed && parsed.header.kid ? await this.base.careId.key(parsed.header.kid) : null;
    if (!parsed || !key || parsed.payloadText !== text || !Jws.verifyWith(parsed, key)) {
      return InsurerV2.refuse(401, "The registry's signature is not valid.");
    }
    return null;
  }

  /** :return: {doc} with data and sha256, or {answer} for a bad file. */
  static decode(file) {
    if (!file || typeof file !== "object" || typeof file.dataBase64 !== "string" || !InsurerV2.MIMES.includes(file.mime)) {
      return {answer: InsurerV2.refuse(422, "Each document is {title, mime (PDF, PNG or JPEG), dataBase64}.", "documents")};
    }
    const data = Buffer.from(file.dataBase64, "base64");
    if (!data.length || data.length > InsurerV2.MAX_FILE) {
      return {answer: InsurerV2.refuse(422, "A document is 1 byte to 5 MB.", "documents")};
    }
    const title = typeof file.title === "string" && file.title.trim() ? file.title.trim().slice(0, 120) : "Document";
    return {doc: {title, mime: file.mime, data, sha256: createHash("sha256").update(data).digest("hex")}};
  }

  /** :return: The codes on the claim still missing their clinical document, given these titles. */
  static missing(codes, titles) {
    return [...new Set(codes)].filter((code) => InsurerV2.NEEDS_NOTE[code] && !titles.some((title) => InsurerV2.NEEDS_NOTE[code].test(title)));
  }

  /** The registry's claim.submit: store, decide (or hold for documents), answer at once. */
  async claimSubmit(text) {
    const at = this.base.iso();
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      return InsurerV2.refuse(400, "The claim is not valid JSON.");
    }
    if (!body || body.type !== "claim.submit" || !Array.isArray(body.items) || !body.items.length || body.items.length > 20) {
      return InsurerV2.refuse(422, "Send claim.submit with 1 to 20 items.", "items");
    }
    if (body.items.some((item) => !item || typeof item.providerKey !== "string" || !Number.isInteger(item.basketItemId))) {
      return InsurerV2.refuse(422, "Each item has basketItemId, providerKey, serviceCode, amountCents and serviceDate.", "items");
    }
    const docs = [];
    for (const file of Array.isArray(body.documents) ? body.documents.slice(0, 20) : []) {
      const decoded = InsurerV2.decode(file);
      if (decoded.answer) {
        return decoded.answer;
      }
      docs.push(decoded.doc);
    }
    const dates = body.items.map((item) => item.serviceDate).filter((date) => typeof date === "string").sort();
    const normalized = CoverageRules.normalizeClaim({
      claimCode: body.claimRef, patientId: body.patientId, memberNumber: body.memberNo, serviceDate: dates.at(-1),
      emergency: body.items.some((item) => item.serviceCode === "ER-VISIT"),
      lines: body.items.map((item) => ({code: item.serviceCode, quantity: 1, amountCents: item.amountCents})),
    }, body.items[0].providerKey);
    if (!normalized.ok) {
      await this.repo.logInbox({at, provider: "registry", result: "refused", detail: normalized.reason, claimCode: null});
      return {status: 422, body: normalized};
    }
    const missing = InsurerV2.missing(normalized.claim.lines.map((line) => line.code), docs.map((doc) => doc.title));
    const hold = missing.length ? `Waiting for documents: a visit note or discharge summary for ${missing.join(", ")}.` : null;
    const verification = {result: "verified", detail: "Sent by the patient from the claim basket; registry signature valid.", kid: null, provider: "registry"};
    const received = await this.repo.receiveClaim(normalized.claim, verification, at, hold);
    if (received.status === "conflict") {
      return InsurerV2.refuse(409, "This claim code was already received with other content.");
    }
    const claim = received.claim;
    if (received.status === "created") {
      await this.repo.addClaimV2(claim.claimCode, body.items.map((item) => ({basketItemId: item.basketItemId, providerKey: item.providerKey, providerRef: item.providerRef ?? null,
        serviceCode: item.serviceCode, description: typeof item.description === "string" ? item.description.slice(0, 160) : ""})), docs);
      if (hold) {
        // Ask the patient for the missing document through a registry thread, after answering.
        this.pending = this.ask(claim, `Please send the visit note or discharge summary for ${missing.join(", ")} (claim ${claim.claimCode}). Attach it to your reply.`);
      }
    }
    await this.repo.logInbox({at, provider: "registry", result: received.status === "duplicate" ? "duplicate" : "accepted", detail: `From the patient's claim basket. Decided: ${claim.status}.`, claimCode: claim.claimCode});
    return {status: received.status === "duplicate" ? 200 : 201, body: await this.answer(claim, received.status === "duplicate")};
  }

  /** The answer the registry reads: claimCode, status and each basket item's status. */
  async answer(claim, duplicate = false) {
    const items = await this.repo.claimItems(claim.claimCode);
    return {
      ok: true, duplicate, claimCode: claim.claimCode, status: InsurerV2.V2_STATUS[claim.status] || claim.status, decision: claim.status, reason: claim.reason,
      insurerPays: CoverageRules.money(claim.insurerCents), patientPays: CoverageRules.money(claim.patientCents),
      items: items.map((item, i) => {
        const line = claim.lines[i];
        return {basketItemId: item.basketItemId, status: line ? InsurerV2.ITEM_STATUS[line.outcome] || "sent" : "sent", note: line ? `${line.outcome}: ${CoverageRules.money(line.insurerCents)} paid. ${line.reason}`.slice(0, 300) : undefined};
      }),
    };
  }

  /** Signed POST of a JSON message; :return: a short delivery note. */
  async post(url, message) {
    if (!this.signer) {
      return "not sent: PROVIDER_PRIVATE_JWK is not set";
    }
    const text = JSON.stringify(message);
    try {
      const response = await this.fetchFn(url, {method: "POST", body: text, signal: AbortSignal.timeout(8000),
        headers: {"content-type": "application/json", "x-carerelay-provider": "insurer", "x-carerelay-signature": this.signer.sign(text)}});
      return response.ok ? "sent" : `refused (${response.status})`;
    } catch (error) {
      return "not sent: unreachable";
    }
  }

  /**
   * Open a document request and deliver it to the patient as a registry thread (the registry
   * notifies them). Nothing is ever asked of a provider directly.
   */
  async ask(claim, text) {
    const request = await this.repo.addDocRequest({claimCode: claim.claimCode, patientId: claim.patientId, askParty: "patient", partyKey: claim.patientId, text});
    const message = {type: "doc.request", patientId: claim.patientId, ref: `DR-${request.id}`, subject: `Claim ${claim.claimCode}: document needed`, body: text, linkRef: claim.claimCode};
    const delivery = await this.post(`${this.registryApi}/threads/inbox`, message);
    return this.repo.updateDocRequest(request.id, {delivery});
  }

  /** doc.reply from the registry (the patient's answer), with a file. */
  async threadIn(text) {
    let body;
    try {
      body = JSON.parse(text);
    } catch (error) {
      return InsurerV2.refuse(400, "The message is not valid JSON.");
    }
    const id = body && typeof body.ref === "string" && /^DR-\d{1,12}$/.test(body.ref) ? Number(body.ref.slice(3)) : null;
    const request = id === null || body.type !== "doc.reply" ? null : (await this.repo.docRequests({id}))[0];
    if (!request || request.askParty !== "patient" || request.patientId !== body.patientId) {
      return InsurerV2.refuse(404, "No document request has that ref for this patient.", "ref");
    }
    let stored = null;
    if (body.document !== undefined) {
      const decoded = InsurerV2.decode(body.document);
      if (decoded.answer) {
        return decoded.answer;
      }
      stored = await this.repo.addDocument(request.claimCode, decoded.doc);
    }
    const answer = typeof body.body === "string" ? body.body.slice(0, 1000) : "";
    await this.repo.updateDocRequest(id, {status: "answered", answer: stored || body.document ? `${answer} [document attached]` : answer, answeredAt: this.base.iso()});
    const open = (await this.repo.docRequests({claimCode: request.claimCode})).filter((row) => row.status === "open");
    let claim = null;
    if (body.document !== undefined && !open.length) {
      claim = await this.repo.reevaluate(request.claimCode, this.base.iso());
      if (claim) {
        this.pending = this.post(`${this.registryApi}/notifications/inbox`, {type: "notify", patientId: claim.patientId, kind: "claim",
          title: `Claim ${claim.claimCode}: ${claim.status}`, body: `Meridian pays ${CoverageRules.money(claim.insurerCents)}; you pay ${CoverageRules.money(claim.patientCents)}.`, linkRef: claim.claimCode});
      }
    }
    return {status: 200, body: {ok: true, request: {id, status: "answered"}, documentStored: Boolean(stored), claim: claim ? {code: claim.claimCode, status: InsurerV2.V2_STATUS[claim.status]} : null}};
  }

  // ---- staff -------------------------------------------------------------------------------

  /** POST staff/claims/:code/doc-requests {askParty: "patient", text}. A provider cannot be asked: 422. */
  async staffAsk(headers, code, body) {
    const refused = this.base.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    const claim = (await this.repo.staffQueue()).claims.find((row) => row.claimCode === code);
    if (!claim) {
      return InsurerV2.refuse(404, "No claim has that code.");
    }
    if (body && body.askParty === "provider") {
      return InsurerV2.refuse(422, "The insurer does not ask a provider. Ask the patient; they can ask their clinic, hospital or lab through a thread and choose what to send.", "askParty");
    }
    if (!body || body.askParty !== "patient" || typeof body.text !== "string" || body.text.trim().length < 5 || body.text.length > 600) {
      return InsurerV2.refuse(422, "askParty is patient, and text is 5 to 600 characters.");
    }
    return {status: 201, body: {ok: true, request: await this.ask(claim, body.text.trim())}};
  }

  /** GET staff/documents/:id: one claim document with its data (base64). */
  async staffDocument(headers, idText) {
    const refused = this.base.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    const doc = /^\d{1,12}$/.test(idText) ? await this.repo.document(Number(idText)) : null;
    if (!doc) {
      return InsurerV2.refuse(404, "No such document.");
    }
    return {status: 200, body: {ok: true, document: {id: doc.id, claimCode: doc.claimCode, title: doc.title, mime: doc.mime, sha256: doc.sha256, dataBase64: Buffer.from(doc.data).toString("base64")}}};
  }

  /** Add each claim's documents and requests to the staff queue. */
  async decorate(queue) {
    const docs = await this.repo.documents();
    const requests = await this.repo.docRequests();
    for (const claim of queue.claims) {
      claim.documents = docs.filter((doc) => doc.claimCode === claim.claimCode);
      claim.docRequests = requests.filter((row) => row.claimCode === claim.claimCode);
    }
    return queue;
  }

  static view(claim) {
    return ClaimDesk.claimView(claim);
  }
}
