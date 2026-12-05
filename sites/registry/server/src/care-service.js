import { createHash, randomInt } from "node:crypto";

/**
 * Registry v2 (docs/care-v2.md): the patient's profile (self-reported items verified by
 * registry staff from uploaded documents), copies of issuers' records, share grants
 * (consent), notifications, the claim basket and message threads.
 *
 * Every method returns {status, body}. Patient methods take the CareID claims of the
 * caller and touch only the caller's own data or a dependant's (guardian_of, read from
 * this database). Provider methods take the verified sender's listing.
 */
export class CareService {
  /** File types the registry stores, with the bytes each must start with. */
  static FILE_TYPES = {
    "application/pdf": [0x25, 0x50, 0x44, 0x46],
    "image/png": [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "image/jpeg": [0xff, 0xd8, 0xff],
  };

  /** Largest stored file, in bytes. */
  static MAX_FILE = 5 * 1024 * 1024;

  static ITEM_KINDS = ["allergy", "condition", "medicine", "vaccination", "note"];

  static RECORD_KINDS = ["visit_note", "diagnosis", "lab_order", "lab_report", "prescription", "referral", "invoice", "discharge"];

  /** Profile fields the patient may change. */
  static PROFILE_EDITABLE = {addressLine: 120, city: 60, phone: 30, email: 120, emergencyName: 80, emergencyPhone: 30};

  /** Provider types that may push records, bills and grant requests. */
  static CARE_TYPES = ["hospital", "clinic", "laboratory", "pharmacy"];

  /** Provider types that may notify a patient. */
  static NOTIFY_TYPES = ["hospital", "clinic", "laboratory", "pharmacy", "insurer", "blood_centre", "donor_network"];

  static CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  /**
   * :param repo: The repository (generic table methods + listProviders).
   * :param signer: The CareIdSigner (signMessage, for claim.submit).
   * :param options: fetchFn (to reach the insurer), now (ms clock), log.
   */
  constructor(repo, signer, options = {}) {
    this.repo = repo;
    this.signer = signer;
    this.fetchFn = options.fetchFn || ((...args) => fetch(...args));
    this.now = options.now || Date.now;
    this.log = options.log || (() => undefined);
  }

  // ---- small helpers -------------------------------------------------------------------

  static refuse(status, reason, field = undefined) {
    const body = {ok: false, reason: reason};
    if (field) {
      body.field = field;
    }
    return {status: status, body: body};
  }

  static ok(body, status = 200) {
    return {status: status, body: {ok: true, ...body}};
  }

  /**
   * :param body: A parsed JSON body.
   * :param allowed: The field names allowed.
   * :return: null, or a refusal for a body that is not an object or has unknown fields.
   */
  static shape(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return CareService.refuse(422, "Send a JSON object.");
    }
    const unknown = Object.keys(body).find((name) => !allowed.includes(name));
    return unknown ? CareService.refuse(422, `Unknown field: ${unknown.slice(0, 40)}.`, unknown.slice(0, 40)) : null;
  }

  /**
   * :param value: A value.
   * :param max: Longest allowed.
   * :param min: Shortest allowed.
   * :return: True for text of that length without control characters.
   */
  static isText(value, max, min = 1) {
    return typeof value === "string" && value.trim().length >= min && value.length <= max && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value);
  }

  /**
   * :param value: A value.
   * :param max: Most entries.
   * :return: True for a list of distinct positive integers.
   */
  static isIdList(value, max = 50) {
    return Array.isArray(value) && value.length <= max && value.every((id) => Number.isInteger(id) && id > 0) && new Set(value).size === value.length;
  }

  /**
   * :param text: A path id.
   * :return: The integer, or null.
   */
  static intId(text) {
    return /^[1-9][0-9]{0,8}$/.test(String(text)) ? Number(text) : null;
  }

  /** :return: A new short code with a prefix, such as GR-7K2QXM. */
  static code(prefix) {
    let out = `${prefix}-`;
    for (let i = 0; i < 6; i += 1) {
      out += CareService.CODE_ALPHABET[randomInt(CareService.CODE_ALPHABET.length)];
    }
    return out;
  }

  /** :param cents: An amount. :return: "€12.40". */
  static money(cents) {
    return `€${(cents / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
  }

  /** :return: A promise of {key: listing}. */
  async providerMap() {
    return Object.fromEntries((await this.repo.listProviders()).map((p) => [p.key, p]));
  }

  // ---- who may see what ----------------------------------------------------------------

  /**
   * :param claims: The caller's CareID claims.
   * :return: A promise of the patient IDs the caller may act for (self first).
   */
  async allowedFor(claims) {
    const self = await this.repo.row("patients", claims.sub);
    if (!self) {
      return [];
    }
    return [self.id, ...(self.guardianOf || [])];
  }

  /**
   * :param claims: The caller's claims.
   * :param requested: A patient ID asked for, or undefined for the caller.
   * :return: A promise of {patientId, allowed} or {answer: refusal}.
   */
  async whose(claims, requested) {
    const allowed = await this.allowedFor(claims);
    if (!allowed.length) {
      return {answer: CareService.refuse(403, "This CareID has no profile at the registry.")};
    }
    if (requested === undefined || requested === null || requested === "") {
      return {patientId: allowed[0], allowed};
    }
    if (typeof requested !== "string" || !allowed.includes(requested.trim().toUpperCase())) {
      return {answer: CareService.refuse(403, "You can only see your own profile or a dependant's.", "patientId")};
    }
    return {patientId: requested.trim().toUpperCase(), allowed};
  }

  /**
   * Load a row the caller may touch.
   *
   * :param claims: The caller's claims.
   * :param table: The table.
   * :param key: Its key.
   * :param what: What it is, for the refusal.
   * :return: A promise of {row, allowed} or {answer}.
   */
  async owned(claims, table, key, what) {
    const allowed = await this.allowedFor(claims);
    const row = key === null ? null : await this.repo.row(table, key);
    if (!row || !allowed.includes(row.patientId)) {
      return {answer: CareService.refuse(404, `No such ${what} in your profile.`)};
    }
    return {row, allowed};
  }

  // ---- views -----------------------------------------------------------------------------

  static itemView(row) {
    return {id: row.id, patientId: row.patientId, kind: row.kind, label: row.label, detail: row.detail || "", status: row.status,
      evidenceDocId: row.evidenceDocId, reviewedBy: row.reviewedBy, reviewedAt: row.reviewedAt, reviewNote: row.reviewNote, updatedAt: row.updatedAt};
  }

  static docView(row) {
    return {id: row.id, patientId: row.patientId, owner: row.owner, issuerKey: row.issuerKey, title: row.title, mime: row.mime,
      sizeBytes: row.sizeBytes, sha256: row.sha256, createdAt: row.createdAt};
  }

  static recordView(row, names) {
    return {id: row.id, patientId: row.patientId, issuerKey: row.issuerKey, issuerName: names[row.issuerKey]?.name || row.issuerKey,
      issuerRef: row.issuerRef, version: row.version, kind: row.kind, title: row.title, summary: row.summary || {},
      documentId: row.documentId, superseded: Boolean(row.superseded), createdAt: row.createdAt};
  }

  grantStatus(row) {
    if ((row.status === "approved" || row.status === "pending") && Date.parse(row.expiresAt) <= this.now()) {
      return "expired";
    }
    return row.status;
  }

  grantView(row, names) {
    return {code: row.code, patientId: row.patientId, granteeKey: row.granteeKey, granteeName: names[row.granteeKey]?.name || row.granteeKey,
      purpose: row.purpose, appointmentRef: row.appointmentRef, itemIds: row.itemIds || [], recordIds: row.recordIds || [],
      status: this.grantStatus(row), requestedBy: row.requestedBy, expiresAt: row.expiresAt, createdAt: row.createdAt};
  }

  static notificationView(row, names) {
    return {id: row.id, patientId: row.patientId, fromKey: row.fromKey, fromName: names[row.fromKey]?.name || row.fromKey, kind: row.kind,
      title: row.title, body: row.body || "", linkRef: row.linkRef, read: Boolean(row.readAt), createdAt: row.createdAt};
  }

  static basketView(row, names) {
    return {id: row.id, patientId: row.patientId, providerKey: row.providerKey, providerName: names[row.providerKey]?.name || row.providerKey,
      providerRef: row.providerRef, serviceCode: row.serviceCode, description: row.description, amountCents: row.amountCents,
      amount: CareService.money(row.amountCents), serviceDate: row.serviceDate, documentIds: row.documentIds || [], include: Boolean(row.include),
      status: row.status, claimRef: row.claimRef, note: row.note};
  }

  // ---- files -----------------------------------------------------------------------------

  /**
   * Check and decode an uploaded file.
   *
   * :param file: {title, mime, dataBase64}.
   * :return: {ok: true, title, mime, data, sha256} or {answer}.
   */
  static decodeFile(file) {
    if (!CareService.isText(file.title, 120)) {
      return {answer: CareService.refuse(422, "Give the document a title of 1 to 120 characters.", "title")};
    }
    const signature = CareService.FILE_TYPES[file.mime];
    if (!signature) {
      return {answer: CareService.refuse(415, "Only PDF, PNG or JPEG files are accepted.", "mime")};
    }
    if (typeof file.dataBase64 !== "string" || !file.dataBase64.length || !/^[A-Za-z0-9+/]+={0,2}$/.test(file.dataBase64)) {
      return {answer: CareService.refuse(422, "Send the file as base64 text in dataBase64.", "dataBase64")};
    }
    if (Math.floor(file.dataBase64.length * 3 / 4) > CareService.MAX_FILE + 2) {
      return {answer: CareService.refuse(413, "The file is larger than 5 MB.", "dataBase64")};
    }
    const data = Buffer.from(file.dataBase64, "base64");
    if (data.length > CareService.MAX_FILE) {
      return {answer: CareService.refuse(413, "The file is larger than 5 MB.", "dataBase64")};
    }
    if (data.length < signature.length || signature.some((byte, i) => data[i] !== byte)) {
      return {answer: CareService.refuse(415, `The file is not a real ${file.mime === "application/pdf" ? "PDF" : file.mime === "image/png" ? "PNG" : "JPEG"}.`, "mime")};
    }
    return {ok: true, title: file.title.trim(), mime: file.mime, data, sha256: createHash("sha256").update(data).digest("hex")};
  }

  /**
   * :param patientId: The patient.
   * :param owner: patient or issuer.
   * :param issuerKey: The issuer, or null.
   * :param file: A decoded file.
   * :return: A promise of the new documents row.
   */
  storeFile(patientId, owner, issuerKey, file) {
    return this.repo.insert("documents", {patientId, owner, issuerKey, title: file.title, mime: file.mime, sizeBytes: file.data.length, sha256: file.sha256, data: file.data});
  }

  /**
   * :param row: A documents row with data.
   * :return: The document with its bytes as base64.
   */
  static docWithData(row) {
    return {...CareService.docView(row), dataBase64: Buffer.from(row.data).toString("base64")};
  }

  // ---- patient: profile ------------------------------------------------------------------

  async profile(claims, query) {
    const who = await this.whose(claims, query.get("patient") ?? undefined);
    if (who.answer) {
      return who.answer;
    }
    const patient = await this.repo.row("patients", who.patientId);
    const items = await this.repo.rows("profileItems", {patientId: who.patientId});
    const documents = await this.repo.rows("documents", {patientId: who.patientId}, {omit: ["data"]});
    const names = await this.providerMap();
    const dependants = who.patientId === who.allowed[0] ? who.allowed.slice(1) : [];
    return CareService.ok({
      patient: {id: patient.id, name: patient.name, dob: patient.dob, bloodGroup: patient.bloodGroup, addressLine: patient.addressLine, city: patient.city,
        lat: patient.lat, lon: patient.lon, phone: patient.phone, email: patient.email, insurerKey: patient.insurerKey,
        insurerName: names[patient.insurerKey]?.name || null, memberNo: patient.memberNo, emergencyName: patient.emergencyName, emergencyPhone: patient.emergencyPhone},
      dependants: dependants,
      items: items.map(CareService.itemView),
      documents: documents.map(CareService.docView),
    });
  }

  async updateProfile(claims, body) {
    const bad = CareService.shape(body, ["patientId", "lat", "lon", "insurerKey", "memberNo", ...Object.keys(CareService.PROFILE_EDITABLE)]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const changes = {};
    for (const [field, max] of Object.entries(CareService.PROFILE_EDITABLE)) {
      if (body[field] === undefined) {
        continue;
      }
      if (body[field] !== null && !CareService.isText(body[field], max, 0)) {
        return CareService.refuse(422, `${field} must be text of at most ${max} characters.`, field);
      }
      changes[field] = body[field] === null ? null : body[field].trim();
    }
    if (changes.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(changes.email)) {
      return CareService.refuse(422, "email is not an email address.", "email");
    }
    for (const [field, limit] of [["lat", 90], ["lon", 180]]) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== "number" || !Number.isFinite(body[field]) || Math.abs(body[field]) > limit) {
          return CareService.refuse(422, `${field} must be a number between -${limit} and ${limit}.`, field);
        }
        changes[field] = Math.round(body[field] * 1e6) / 1e6;
      }
    }
    // Insurance membership: the patient names their insurer (a verified insurer in the
    // register) and member number; the insurer checks the number against its own members.
    if (body.insurerKey !== undefined || body.memberNo !== undefined) {
      if (body.insurerKey === null && (body.memberNo === null || body.memberNo === undefined)) {
        changes.insurerKey = null;
        changes.memberNo = null;
      } else {
        const insurer = (await this.providerMap())[body.insurerKey];
        if (!insurer || insurer.type !== "insurer" || insurer.status !== "verified") {
          return CareService.refuse(422, "insurerKey must be a verified insurer's site key, such as insurer.", "insurerKey");
        }
        if (typeof body.memberNo !== "string" || !/^[A-Z]{2,5}-\d{3,10}$/.test(body.memberNo.trim().toUpperCase())) {
          return CareService.refuse(422, "memberNo is the member number on your insurance card, such as MHM-55102.", "memberNo");
        }
        changes.insurerKey = body.insurerKey;
        changes.memberNo = body.memberNo.trim().toUpperCase();
      }
    }
    if (!Object.keys(changes).length) {
      return CareService.refuse(422, "Nothing to change.");
    }
    await this.repo.update("patients", who.patientId, changes);
    return this.profile(claims, new URLSearchParams({patient: who.patientId}));
  }

  async addItem(claims, body) {
    const bad = CareService.shape(body, ["patientId", "kind", "label", "detail"]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const checked = CareService.itemFields(body, true);
    if (checked.answer) {
      return checked.answer;
    }
    const existing = await this.repo.rows("profileItems", {patientId: who.patientId});
    if (existing.length >= 100) {
      return CareService.refuse(409, "This profile already has 100 items.");
    }
    const row = await this.repo.insert("profileItems", {patientId: who.patientId, ...checked.fields, detail: checked.fields.detail ?? "", status: "self_reported",
      evidenceDocId: null, reviewedBy: null, reviewedAt: null, reviewNote: null});
    return CareService.ok({item: CareService.itemView(row)}, 201);
  }

  /**
   * :param body: {kind?, label?, detail?}.
   * :param required: True when kind and label must be there.
   * :return: {fields} or {answer}.
   */
  static itemFields(body, required) {
    const fields = {};
    if (body.kind !== undefined || required) {
      if (!CareService.ITEM_KINDS.includes(body.kind)) {
        return {answer: CareService.refuse(422, `kind is one of: ${CareService.ITEM_KINDS.join(", ")}.`, "kind")};
      }
      fields.kind = body.kind;
    }
    if (body.label !== undefined || required) {
      if (!CareService.isText(body.label, 80)) {
        return {answer: CareService.refuse(422, "label must be text of 1 to 80 characters.", "label")};
      }
      fields.label = body.label.trim();
    }
    if (body.detail !== undefined) {
      if (!CareService.isText(body.detail, 300, 0)) {
        return {answer: CareService.refuse(422, "detail must be text of at most 300 characters.", "detail")};
      }
      fields.detail = body.detail.trim();
    }
    return {fields};
  }

  async editItem(claims, idText, body) {
    const bad = CareService.shape(body, ["kind", "label", "detail"]);
    if (bad) {
      return bad;
    }
    const found = await this.owned(claims, "profileItems", CareService.intId(idText), "item");
    if (found.answer) {
      return found.answer;
    }
    const checked = CareService.itemFields(body, false);
    if (checked.answer) {
      return checked.answer;
    }
    if (!Object.keys(checked.fields).length) {
      return CareService.refuse(422, "Nothing to change.");
    }
    // A changed item is the patient's word again until staff check it.
    const row = await this.repo.update("profileItems", found.row.id, {...checked.fields, status: "self_reported", evidenceDocId: null, reviewedBy: null, reviewedAt: null, reviewNote: null});
    return CareService.ok({item: CareService.itemView(row)});
  }

  async deleteItem(claims, idText) {
    const found = await this.owned(claims, "profileItems", CareService.intId(idText), "item");
    if (found.answer) {
      return found.answer;
    }
    await this.repo.remove("profileItems", found.row.id);
    return CareService.ok({deleted: found.row.id});
  }

  async upload(claims, body) {
    const bad = CareService.shape(body, ["patientId", "title", "mime", "dataBase64", "itemId"]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    let item = null;
    if (body.itemId !== undefined) {
      item = Number.isInteger(body.itemId) ? await this.repo.row("profileItems", body.itemId) : null;
      if (!item || item.patientId !== who.patientId) {
        return CareService.refuse(404, "No such item in this profile.", "itemId");
      }
    }
    const file = CareService.decodeFile(body);
    if (file.answer) {
      return file.answer;
    }
    const doc = await this.storeFile(who.patientId, "patient", null, file);
    let itemView = null;
    if (item) {
      itemView = CareService.itemView(await this.attach(item, doc.id));
    }
    return CareService.ok({document: CareService.docView(doc), item: itemView}, 201);
  }

  /**
   * Attach a document as evidence and queue the item for staff review.
   */
  attach(item, documentId) {
    return this.repo.update("profileItems", item.id, {evidenceDocId: documentId, status: "pending_review", reviewedBy: null, reviewedAt: null, reviewNote: null});
  }

  async attachEvidence(claims, idText, body) {
    const bad = CareService.shape(body, ["documentId"]);
    if (bad) {
      return bad;
    }
    const found = await this.owned(claims, "profileItems", CareService.intId(idText), "item");
    if (found.answer) {
      return found.answer;
    }
    const doc = Number.isInteger(body.documentId) ? await this.repo.row("documents", body.documentId) : null;
    if (!doc || doc.patientId !== found.row.patientId || doc.owner !== "patient") {
      return CareService.refuse(404, "No such uploaded document in this profile.", "documentId");
    }
    return CareService.ok({item: CareService.itemView(await this.attach(found.row, doc.id))});
  }

  async document(claims, idText) {
    const found = await this.owned(claims, "documents", CareService.intId(idText), "document");
    if (found.answer) {
      return found.answer;
    }
    return CareService.ok({document: CareService.docWithData(found.row)});
  }

  // ---- patient: records -----------------------------------------------------------------

  async records(claims, query) {
    const who = await this.whose(claims, query.get("patient") ?? undefined);
    if (who.answer) {
      return who.answer;
    }
    const kind = query.get("kind");
    if (kind !== null && !CareService.RECORD_KINDS.includes(kind)) {
      return CareService.refuse(422, `kind is one of: ${CareService.RECORD_KINDS.join(", ")}.`, "kind");
    }
    const names = await this.providerMap();
    const rows = (await this.repo.rows("recordCopies", {patientId: who.patientId}))
      .filter((row) => kind === null || row.kind === kind)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id - a.id);
    return CareService.ok({patientId: who.patientId, records: rows.map((row) => CareService.recordView(row, names))});
  }

  // ---- patient: share grants ------------------------------------------------------------

  async grants(claims, query) {
    const who = await this.whose(claims, query.get("patient") ?? undefined);
    if (who.answer) {
      return who.answer;
    }
    const names = await this.providerMap();
    const rows = (await this.repo.rows("shareGrants", {patientId: who.patientId})).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return CareService.ok({patientId: who.patientId, grants: rows.map((row) => this.grantView(row, names))});
  }

  /**
   * Check a grant's item and record lists against the patient's own rows.
   *
   * :return: A promise of null or a refusal.
   */
  async checkGrantLists(patientId, itemIds, recordIds) {
    if (itemIds !== undefined) {
      if (!CareService.isIdList(itemIds)) {
        return CareService.refuse(422, "itemIds must be a list of distinct item IDs.", "itemIds");
      }
      const own = new Set((await this.repo.rows("profileItems", {patientId})).map((row) => row.id));
      if (itemIds.some((id) => !own.has(id))) {
        return CareService.refuse(422, "Every item must be one of this profile's items.", "itemIds");
      }
    }
    if (recordIds !== undefined) {
      if (!CareService.isIdList(recordIds)) {
        return CareService.refuse(422, "recordIds must be a list of distinct record IDs.", "recordIds");
      }
      const own = new Set((await this.repo.rows("recordCopies", {patientId})).map((row) => row.id));
      if (recordIds.some((id) => !own.has(id))) {
        return CareService.refuse(422, "Every record must be one of this profile's records.", "recordIds");
      }
    }
    return null;
  }

  /**
   * :param days: Days the grant lasts, or undefined for 30.
   * :return: The expiry as ISO text, or null when days is not 1 to 90.
   */
  expiry(days) {
    const n = days === undefined ? 30 : days;
    if (!Number.isInteger(n) || n < 1 || n > 90) {
      return null;
    }
    return new Date(this.now() + n * 86400000).toISOString();
  }

  async createGrant(claims, body) {
    const bad = CareService.shape(body, ["patientId", "granteeKey", "purpose", "appointmentRef", "itemIds", "recordIds", "days"]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const names = await this.providerMap();
    const grantee = names[body.granteeKey];
    if (!grantee || grantee.status !== "verified" || !CareService.CARE_TYPES.concat(["insurer"]).includes(grantee.type)) {
      return CareService.refuse(422, "granteeKey must be a verified care provider's site key.", "granteeKey");
    }
    if (!CareService.isText(body.purpose, 160)) {
      return CareService.refuse(422, "purpose must be text of 1 to 160 characters.", "purpose");
    }
    if (body.appointmentRef !== undefined && !CareService.isText(body.appointmentRef, 40)) {
      return CareService.refuse(422, "appointmentRef must be text of 1 to 40 characters.", "appointmentRef");
    }
    const lists = await this.checkGrantLists(who.patientId, body.itemIds ?? [], body.recordIds ?? []);
    if (lists) {
      return lists;
    }
    if (!(body.itemIds || []).length && !(body.recordIds || []).length) {
      return CareService.refuse(422, "Choose at least one item or record to share.", "itemIds");
    }
    const expiresAt = this.expiry(body.days);
    if (!expiresAt) {
      return CareService.refuse(422, "days must be a whole number from 1 to 90.", "days");
    }
    const row = await this.insertGrant({patientId: who.patientId, granteeKey: body.granteeKey, purpose: body.purpose.trim(), appointmentRef: body.appointmentRef?.trim() || null,
      itemIds: body.itemIds || [], recordIds: body.recordIds || [], status: "approved", requestedBy: "patient", expiresAt});
    return CareService.ok({grant: this.grantView(row, names)}, 201);
  }

  /** Insert a grant under a fresh code. */
  async insertGrant(values) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.repo.insert("shareGrants", {code: CareService.code("GR"), ...values});
      } catch (error) {
        if (error.code !== "23505" || attempt >= 4) {
          throw error;
        }
      }
    }
  }

  /**
   * Change a grant's status (and optionally its lists) for the patient.
   *
   * :param claims: The caller.
   * :param code: The grant code.
   * :param action: approve, decline, revoke or edit.
   * :param body: {itemIds?, recordIds?, days?} (approve and edit).
   */
  async respondGrant(claims, code, action, body = {}) {
    const bad = CareService.shape(body, action === "approve" || action === "edit" ? ["itemIds", "recordIds", "days"] : []);
    if (bad) {
      return bad;
    }
    const found = await this.owned(claims, "shareGrants", /^GR-[A-Z0-9]{4,8}$/.test(code) ? code : null, "share grant");
    if (found.answer) {
      return found.answer;
    }
    const status = this.grantStatus(found.row);
    const from = {approve: ["pending"], decline: ["pending"], revoke: ["approved"], edit: ["pending", "approved"]}[action];
    if (!from.includes(status)) {
      return CareService.refuse(409, `This grant is ${status}; it cannot be ${{approve: "approved", decline: "declined", revoke: "revoked", edit: "changed"}[action]}.`);
    }
    const changes = {};
    if (action === "approve" || action === "edit") {
      const lists = await this.checkGrantLists(found.row.patientId, body.itemIds, body.recordIds);
      if (lists) {
        return lists;
      }
      if (body.itemIds !== undefined) {
        changes.itemIds = body.itemIds;
      }
      if (body.recordIds !== undefined) {
        changes.recordIds = body.recordIds;
      }
      const items = changes.itemIds ?? found.row.itemIds ?? [];
      const records = changes.recordIds ?? found.row.recordIds ?? [];
      if (!items.length && !records.length) {
        return CareService.refuse(422, "Choose at least one item or record to share, or decline instead.", "itemIds");
      }
      if (body.days !== undefined) {
        changes.expiresAt = this.expiry(body.days);
        if (!changes.expiresAt) {
          return CareService.refuse(422, "days must be a whole number from 1 to 90.", "days");
        }
      }
    }
    if (action !== "edit") {
      changes.status = {approve: "approved", decline: "declined", revoke: "revoked"}[action];
    }
    const row = await this.repo.update("shareGrants", found.row.code, changes);
    return CareService.ok({grant: this.grantView(row, await this.providerMap())});
  }

  // ---- patient: notifications ------------------------------------------------------------

  async notifications(claims, query) {
    const allowed = await this.allowedFor(claims);
    if (!allowed.length) {
      return CareService.refuse(403, "This CareID has no profile at the registry.");
    }
    const names = await this.providerMap();
    let rows = [];
    for (const id of allowed) {
      rows.push(...await this.repo.rows("notifications", {patientId: id}));
    }
    rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || b.id - a.id);
    const unread = rows.filter((row) => !row.readAt).length;
    if (query.get("unread") === "1") {
      rows = rows.filter((row) => !row.readAt);
    }
    return CareService.ok({unread, notifications: rows.slice(0, 50).map((row) => CareService.notificationView(row, names))});
  }

  async markRead(claims, body) {
    const bad = CareService.shape(body, ["ids"]);
    if (bad) {
      return bad;
    }
    if (body.ids !== undefined && !CareService.isIdList(body.ids, 100)) {
      return CareService.refuse(422, "ids must be a list of distinct notification IDs.", "ids");
    }
    const allowed = await this.allowedFor(claims);
    const now = new Date(this.now()).toISOString();
    let marked = 0;
    for (const id of allowed) {
      for (const row of await this.repo.rows("notifications", {patientId: id})) {
        if (!row.readAt && (!body.ids || body.ids.includes(row.id))) {
          await this.repo.update("notifications", row.id, {readAt: now});
          marked += 1;
        }
      }
    }
    return CareService.ok({marked});
  }

  // ---- patient: claim basket ------------------------------------------------------------

  async basket(claims, query) {
    const who = await this.whose(claims, query.get("patient") ?? undefined);
    if (who.answer) {
      return who.answer;
    }
    const names = await this.providerMap();
    const rows = await this.repo.rows("basketItems", {patientId: who.patientId});
    const documents = await this.repo.rows("documents", {patientId: who.patientId}, {omit: ["data"]});
    const patient = await this.repo.row("patients", who.patientId);
    const ready = rows.filter((row) => row.status === "draft" && row.include);
    return CareService.ok({
      patientId: who.patientId,
      insurer: patient.insurerKey ? {key: patient.insurerKey, name: names[patient.insurerKey]?.name || patient.insurerKey, memberNo: patient.memberNo} : null,
      items: rows.map((row) => CareService.basketView(row, names)),
      documents: documents.map(CareService.docView),
      readyToSend: {count: ready.length, totalCents: ready.reduce((sum, row) => sum + row.amountCents, 0), total: CareService.money(ready.reduce((sum, row) => sum + row.amountCents, 0))},
    });
  }

  async editBasketItem(claims, idText, body) {
    const bad = CareService.shape(body, ["include", "documentIds"]);
    if (bad) {
      return bad;
    }
    const found = await this.owned(claims, "basketItems", CareService.intId(idText), "basket item");
    if (found.answer) {
      return found.answer;
    }
    if (found.row.status !== "draft") {
      return CareService.refuse(409, `This item was already ${found.row.status}; it cannot be changed.`);
    }
    const changes = {};
    if (body.include !== undefined) {
      if (typeof body.include !== "boolean") {
        return CareService.refuse(422, "include must be true or false.", "include");
      }
      changes.include = body.include;
    }
    if (body.documentIds !== undefined) {
      if (!CareService.isIdList(body.documentIds, 10)) {
        return CareService.refuse(422, "documentIds must be a list of at most 10 distinct document IDs.", "documentIds");
      }
      const own = new Set((await this.repo.rows("documents", {patientId: found.row.patientId}, {omit: ["data"]})).map((row) => row.id));
      if (body.documentIds.some((id) => !own.has(id))) {
        return CareService.refuse(422, "Every document must be one of this profile's documents.", "documentIds");
      }
      changes.documentIds = body.documentIds;
    }
    if (!Object.keys(changes).length) {
      return CareService.refuse(422, "Nothing to change.");
    }
    const row = await this.repo.update("basketItems", found.row.id, changes);
    return CareService.ok({item: CareService.basketView(row, await this.providerMap())});
  }

  /**
   * Send the patient's chosen basket items to their insurer as one signed claim.submit.
   * When the insurer does not accept it, nothing changes: the items stay drafts.
   */
  async sendClaim(claims, body) {
    const bad = CareService.shape(body, ["patientId", "itemIds"]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    if (body.itemIds !== undefined && (!CareService.isIdList(body.itemIds) || !body.itemIds.length)) {
      return CareService.refuse(422, "itemIds must be a non-empty list of basket item IDs.", "itemIds");
    }
    const rows = await this.repo.rows("basketItems", {patientId: who.patientId});
    let chosen;
    if (body.itemIds) {
      chosen = body.itemIds.map((id) => rows.find((row) => row.id === id));
      if (chosen.some((row) => !row)) {
        return CareService.refuse(404, "Every item must be in this basket.", "itemIds");
      }
      if (chosen.some((row) => row.status !== "draft")) {
        return CareService.refuse(409, "Only draft items can be sent.", "itemIds");
      }
    } else {
      chosen = rows.filter((row) => row.status === "draft" && row.include);
    }
    if (!chosen.length) {
      return CareService.refuse(409, "Nothing is ticked to send in the claim basket.");
    }
    const patient = await this.repo.row("patients", who.patientId);
    const names = await this.providerMap();
    const insurer = names[patient.insurerKey];
    if (!insurer || !patient.memberNo) {
      return CareService.refuse(409, "This profile has no insurer membership to send a claim to.");
    }
    const docIds = [...new Set(chosen.flatMap((row) => row.documentIds || []))];
    const documents = [];
    for (const id of docIds) {
      const doc = await this.repo.row("documents", id);
      if (doc && doc.patientId === who.patientId) {
        documents.push({id: doc.id, title: doc.title, mime: doc.mime, sha256: doc.sha256, dataBase64: Buffer.from(doc.data).toString("base64")});
      }
    }
    const claimRef = CareService.code("CLB");
    const message = {
      type: "claim.submit",
      claimRef: claimRef,
      sentAt: new Date(this.now()).toISOString(),
      submittedBy: "patient",
      patientId: who.patientId,
      memberNo: patient.memberNo,
      items: chosen.map((row) => ({basketItemId: row.id, providerKey: row.providerKey, providerRef: row.providerRef, serviceCode: row.serviceCode,
        description: row.description, amountCents: row.amountCents, serviceDate: row.serviceDate, documentIds: row.documentIds || []})),
      totalCents: chosen.reduce((sum, row) => sum + row.amountCents, 0),
      documents: documents,
    };
    const text = JSON.stringify(message);
    let response = null;
    let answer = null;
    try {
      response = await this.fetchFn(`${insurer.apiBase}/claims/inbox`, {
        method: "POST",
        headers: {"content-type": "application/json", "x-carerelay-provider": "registry", "x-carerelay-signature": this.signer.signMessage(text)},
        body: text,
        signal: AbortSignal.timeout(10000),
      });
      answer = await response.json().catch(() => null);
    } catch (error) {
      this.log({level: "warn", msg: "claim.submit not delivered", error: String(error && error.message || error)});
    }
    if (!response || !response.ok || (answer && answer.ok === false)) {
      const why = response ? `answered ${response.status}${answer && typeof answer.reason === "string" ? `: ${answer.reason.slice(0, 160)}` : ""}` : "could not be reached";
      this.log({level: "warn", msg: "claim.submit refused", status: response ? response.status : null});
      return {status: 502, body: {ok: false, kept: true, reason: `${insurer.name} did not accept the claim yet (${why}). Your items stay in the claim basket as drafts; nothing was sent or charged. Try again later.`}};
    }
    const ref = answer && typeof answer.claimCode === "string" ? answer.claimCode.slice(0, 40) : answer && answer.claim && typeof answer.claim.code === "string" ? answer.claim.code.slice(0, 40) : claimRef;
    // The insurer may decide at once: per item "paid" or "rejected" (else it stays "sent").
    const decided = new Map((answer && Array.isArray(answer.items) ? answer.items : []).filter((item) => item && ["sent", "paid", "rejected"].includes(item.status)).map((item) => [item.basketItemId, item]));
    for (const row of chosen) {
      const item = decided.get(row.id);
      await this.repo.update("basketItems", row.id, {status: item ? item.status : "sent", claimRef: ref, note: item && typeof item.note === "string" ? item.note.slice(0, 300) : null});
    }
    await this.repo.insert("notifications", {patientId: who.patientId, fromKey: "registry", kind: "claim", title: `Claim ${ref} sent to ${insurer.name}`,
      body: `${chosen.length} item${chosen.length === 1 ? "" : "s"}, ${CareService.money(message.totalCents)}.`, linkRef: ref, readAt: null});
    return CareService.ok({claimRef: ref, insurer: insurer.name, sent: chosen.map((row) => row.id), total: CareService.money(message.totalCents), documents: documents.length});
  }

  // ---- patient: threads -------------------------------------------------------------------

  async threads(claims) {
    const allowed = await this.allowedFor(claims);
    if (!allowed.length) {
      return CareService.refuse(403, "This CareID has no profile at the registry.");
    }
    const names = await this.providerMap();
    const out = [];
    for (const id of allowed) {
      for (const thread of await this.repo.rows("threads", {patientId: id})) {
        const messages = await this.repo.rows("threadMessages", {threadId: thread.id});
        out.push({id: thread.id, patientId: thread.patientId, partyKey: thread.partyKey, partyName: names[thread.partyKey]?.name || thread.partyKey,
          subject: thread.subject, status: thread.status, updatedAt: thread.updatedAt,
          messages: messages.map((m) => ({id: m.id, author: m.author, body: m.body, documentId: m.documentId, createdAt: m.createdAt}))});
      }
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return CareService.ok({threads: out});
  }

  async reply(claims, idText, body) {
    const bad = CareService.shape(body, ["body", "documentId"]);
    if (bad) {
      return bad;
    }
    const found = await this.owned(claims, "threads", CareService.intId(idText), "thread");
    if (found.answer) {
      return found.answer;
    }
    if (found.row.status === "closed") {
      return CareService.refuse(409, "This thread is closed.");
    }
    if (!CareService.isText(body.body, 1000)) {
      return CareService.refuse(422, "body must be text of 1 to 1000 characters.", "body");
    }
    if (body.documentId !== undefined) {
      const doc = Number.isInteger(body.documentId) ? await this.repo.row("documents", body.documentId) : null;
      if (!doc || doc.patientId !== found.row.patientId) {
        return CareService.refuse(404, "No such document in this profile.", "documentId");
      }
    }
    const message = await this.repo.insert("threadMessages", {threadId: found.row.id, author: "patient", body: body.body.trim(), documentId: body.documentId ?? null});
    await this.repo.update("threads", found.row.id, {status: "answered"});
    const forwarded = found.row.partyRef ? await this.forwardReply(found.row, message) : null;
    return CareService.ok({message: {id: message.id, author: "patient", body: message.body, documentId: message.documentId, createdAt: message.createdAt}, forwarded}, 201);
  }

  /**
   * Send the patient's reply (and the document they attached) to the party that asked,
   * signed by the registry: doc.reply to the party's threads/inbox.
   *
   * :return: A promise of true when the party took it.
   */
  async forwardReply(thread, message) {
    const party = (await this.providerMap())[thread.partyKey];
    if (!party || !party.apiBase) {
      return false;
    }
    const reply = {type: "doc.reply", ref: thread.partyRef, patientId: thread.patientId, body: message.body, sentAt: new Date(this.now()).toISOString()};
    if (message.documentId) {
      const doc = await this.repo.row("documents", message.documentId);
      reply.document = {title: doc.title, mime: doc.mime, dataBase64: Buffer.from(doc.data).toString("base64")};
    }
    const text = JSON.stringify(reply);
    try {
      const response = await this.fetchFn(`${party.apiBase}/threads/inbox`, {
        method: "POST",
        headers: {"content-type": "application/json", "x-carerelay-provider": "registry", "x-carerelay-signature": this.signer.signMessage(text)},
        body: text,
        signal: AbortSignal.timeout(10000),
      });
      return response.ok;
    } catch (error) {
      this.log({level: "warn", msg: "doc.reply not delivered", party: thread.partyKey, error: String(error && error.message || error)});
      return false;
    }
  }

  /**
   * doc.request from an insurer or provider: open a thread with the patient (one per
   * sender ref; a second message on the same ref is added to it) and notify them.
   */
  async threadIn(provider, body) {
    if (body && body.type === "doc.reply") {
      return this.providerReply(provider, body);
    }
    const msg = await this.message(body, "doc.request", ["patientId", "ref", "subject", "body", "linkRef"]);
    if (msg.answer) {
      return msg.answer;
    }
    if (!CareService.isText(body.ref, 40) || !/^[A-Za-z0-9._-]+$/.test(body.ref)) {
      return CareService.refuse(422, "ref is your code for this request: 1 to 40 letters, digits, dots, dashes or underscores.", "ref");
    }
    if (!CareService.isText(body.subject, 160) || !CareService.isText(body.body, 1000)) {
      return CareService.refuse(422, "subject (up to 160) and body (up to 1000 characters) are required.");
    }
    let thread = (await this.repo.rows("threads", {patientId: msg.patient.id})).find((row) => row.partyKey === provider.key && row.partyRef === body.ref);
    if (thread) {
      await this.repo.update("threads", thread.id, {status: "open"});
    } else {
      thread = await this.repo.insert("threads", {patientId: msg.patient.id, partyKey: provider.key, partyRef: body.ref, subject: body.subject.trim(), status: "open"});
    }
    const message = await this.repo.insert("threadMessages", {threadId: thread.id, author: "party", body: body.body.trim(), documentId: null});
    await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: "thread", title: `${provider.name || provider.key}: ${body.subject.trim()}`.slice(0, 160),
      body: "Reply in Messages; you can attach a document.", linkRef: CareService.isText(body.linkRef, 40) ? body.linkRef.trim() : String(thread.id), readAt: null});
    return CareService.ok({thread: {id: thread.id, status: "open"}, message: {id: message.id}}, 201);
  }

  /**
   * POST me/threads {patientId?, providerKey, subject, body}: the patient asks a provider
   * (clinic, hospital, lab or pharmacy) for a document, for example to send it with a claim.
   * Only the patient starts this; the registry delivers it as a signed doc.request to the
   * provider's threads/inbox, and the provider's doc.reply comes back into the same thread
   * with the file added to the patient's documents. Nothing goes to the insurer by itself.
   */
  async askProvider(claims, body) {
    const bad = CareService.shape(body, ["patientId", "providerKey", "subject", "body"]);
    if (bad) {
      return bad;
    }
    const who = await this.whose(claims, body.patientId);
    if (who.answer) {
      return who.answer;
    }
    const party = typeof body.providerKey === "string" ? (await this.providerMap())[body.providerKey] : undefined;
    if (!party || !CareService.CARE_TYPES.includes(party.type) || !party.apiBase) {
      return CareService.refuse(422, "providerKey must be a clinic, hospital, laboratory or pharmacy in the registry.", "providerKey");
    }
    if (!CareService.isText(body.subject, 160) || !CareService.isText(body.body, 1000)) {
      return CareService.refuse(422, "subject (up to 160) and body (up to 1000 characters) are required.");
    }
    const thread = await this.repo.insert("threads", {patientId: who.patientId, partyKey: party.key, partyRef: "PT-0", subject: body.subject.trim(), status: "open"});
    const partyRef = `PT-${thread.id}`;
    await this.repo.update("threads", thread.id, {partyRef});
    const message = await this.repo.insert("threadMessages", {threadId: thread.id, author: "patient", body: body.body.trim(), documentId: null});
    const request = JSON.stringify({type: "doc.request", patientId: who.patientId, ref: partyRef, subject: body.subject.trim(), body: body.body.trim()});
    let delivered = false;
    try {
      const response = await this.fetchFn(`${party.apiBase}/threads/inbox`, {
        method: "POST",
        headers: {"content-type": "application/json", "x-carerelay-provider": "registry", "x-carerelay-signature": this.signer.signMessage(request)},
        body: request,
        signal: AbortSignal.timeout(10000),
      });
      delivered = response.ok;
    } catch (error) {
      this.log({level: "warn", msg: "doc.request to a provider not delivered", party: party.key, error: String(error && error.message || error)});
    }
    if (!delivered) {
      await this.repo.update("threads", thread.id, {status: "closed"});
      return CareService.refuse(502, `${party.name || party.key} could not take the request. Try again later.`);
    }
    return CareService.ok({thread: {id: thread.id, partyKey: party.key, status: "open"}, message: {id: message.id}}, 201);
  }

  /**
   * doc.reply from a provider the patient asked: add its note and file to that thread (the
   * file goes into the patient's documents, so the patient can attach it to a claim).
   */
  async providerReply(provider, body) {
    if (!CareService.CARE_TYPES.includes(provider.type)) {
      return CareService.refuse(403, "Only a clinic, hospital, laboratory or pharmacy answers a patient's request.");
    }
    const msg = await this.message(body, "doc.reply", ["patientId", "ref", "body", "document", "sentAt"]);
    if (msg.answer) {
      return msg.answer;
    }
    const thread = typeof body.ref === "string"
      ? (await this.repo.rows("threads", {patientId: msg.patient.id})).find((row) => row.partyKey === provider.key && row.partyRef === body.ref)
      : null;
    if (!thread) {
      return CareService.refuse(404, "No request of this patient to you has that ref.", "ref");
    }
    let documentId = null;
    if (body.document !== undefined) {
      if (!body.document || typeof body.document !== "object" || Array.isArray(body.document) || Object.keys(body.document).some((k) => !["title", "mime", "dataBase64"].includes(k))) {
        return CareService.refuse(422, "document is {title, mime, dataBase64}.", "document");
      }
      const file = CareService.decodeFile(body.document);
      if (file.answer) {
        return file.answer;
      }
      documentId = (await this.storeFile(msg.patient.id, "issuer", provider.key, file)).id;
    }
    const text = typeof body.body === "string" ? body.body.trim().slice(0, 1000) : "";
    const message = await this.repo.insert("threadMessages", {threadId: thread.id, author: "party", body: text || "(document attached)", documentId});
    await this.repo.update("threads", thread.id, {status: "open"});
    await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: "thread", title: `${provider.name || provider.key}: ${thread.subject}`.slice(0, 160),
      body: documentId ? "They sent the document you asked for. Attach it to your claim if you want to." : "They answered your request.", linkRef: String(thread.id), readAt: null});
    return CareService.ok({thread: {id: thread.id, status: "open"}, message: {id: message.id}, documentId}, 201);
  }

  // ---- staff: verification desk ---------------------------------------------------------

  async queue() {
    const rows = await this.repo.rows("profileItems", {status: "pending_review"});
    const out = [];
    for (const row of rows) {
      const patient = await this.repo.row("patients", row.patientId);
      const doc = row.evidenceDocId ? await this.repo.row("documents", row.evidenceDocId) : null;
      out.push({...CareService.itemView(row), patientName: patient ? patient.name : row.patientId, evidence: doc ? CareService.docView(doc) : null});
    }
    return CareService.ok({count: out.length, items: out});
  }

  async staffDocument(idText) {
    const id = CareService.intId(idText);
    const doc = id === null ? null : await this.repo.row("documents", id);
    if (!doc) {
      return CareService.refuse(404, "No such document.");
    }
    return CareService.ok({document: CareService.docWithData(doc)});
  }

  async review(idText, decision, body) {
    const bad = CareService.shape(body, ["note", "reviewer"]);
    if (bad) {
      return bad;
    }
    const id = CareService.intId(idText);
    const row = id === null ? null : await this.repo.row("profileItems", id);
    if (!row) {
      return CareService.refuse(404, "No such profile item.");
    }
    if (row.status !== "pending_review") {
      return CareService.refuse(409, `This item is ${row.status}, not waiting for review.`);
    }
    for (const [field, max] of [["note", 300], ["reviewer", 60]]) {
      if (body[field] !== undefined && !CareService.isText(body[field], max)) {
        return CareService.refuse(422, `${field} must be text of 1 to ${max} characters.`, field);
      }
    }
    if (decision === "reject" && !body.note) {
      return CareService.refuse(422, "Say why in note when rejecting.", "note");
    }
    const status = decision === "approve" ? "verified" : "rejected";
    const updated = await this.repo.update("profileItems", row.id, {status, reviewedBy: body.reviewer?.trim() || "Registry desk", reviewedAt: new Date(this.now()).toISOString(), reviewNote: body.note?.trim() || null});
    await this.repo.insert("notifications", {patientId: row.patientId, fromKey: "registry", kind: "verification",
      title: status === "verified" ? `"${row.label}" is now verified` : `"${row.label}" could not be verified`,
      body: status === "verified" ? "The registry checked your document." : `Reason: ${body.note.trim()}`, linkRef: String(row.id), readAt: null});
    return CareService.ok({item: CareService.itemView(updated)});
  }

  // ---- signed provider inboxes ----------------------------------------------------------

  /**
   * :param body: A parsed message.
   * :param type: Its expected type.
   * :param fields: Allowed fields besides type.
   * :return: A promise of {patient} or {answer}.
   */
  async message(body, type, fields) {
    const bad = CareService.shape(body, ["type", ...fields]);
    if (bad) {
      return {answer: bad};
    }
    if (body.type !== type) {
      return {answer: CareService.refuse(422, `type must be "${type}".`, "type")};
    }
    const patient = typeof body.patientId === "string" && /^CR-\d{4}$/.test(body.patientId) ? await this.repo.row("patients", body.patientId) : null;
    if (!patient) {
      return {answer: CareService.refuse(404, "Unknown patientId.", "patientId")};
    }
    return {patient};
  }

  async recordPush(provider, body) {
    const msg = await this.message(body, "record.push", ["patientId", "issuerRef", "version", "kind", "title", "summary", "document", "notify"]);
    if (msg.answer) {
      return msg.answer;
    }
    if (!CareService.isText(body.issuerRef, 40) || !/^[A-Za-z0-9._-]+$/.test(body.issuerRef)) {
      return CareService.refuse(422, "issuerRef must be a code of 1 to 40 letters, digits, dots, dashes or underscores.", "issuerRef");
    }
    if (!Number.isInteger(body.version) || body.version < 1 || body.version > 1000) {
      return CareService.refuse(422, "version must be a whole number from 1.", "version");
    }
    if (!CareService.RECORD_KINDS.includes(body.kind)) {
      return CareService.refuse(422, `kind is one of: ${CareService.RECORD_KINDS.join(", ")}.`, "kind");
    }
    if (!CareService.isText(body.title, 120)) {
      return CareService.refuse(422, "title must be text of 1 to 120 characters.", "title");
    }
    const summary = body.summary ?? {};
    if (!summary || typeof summary !== "object" || Array.isArray(summary) || JSON.stringify(summary).length > 4000) {
      return CareService.refuse(422, "summary must be a JSON object of at most 4000 characters.", "summary");
    }
    if (body.notify !== undefined && typeof body.notify !== "boolean") {
      return CareService.refuse(422, "notify must be true or false.", "notify");
    }
    const earlier = await this.repo.rows("recordCopies", {issuerKey: provider.key, issuerRef: body.issuerRef});
    if (earlier.some((row) => row.patientId !== msg.patient.id)) {
      return CareService.refuse(409, "This issuerRef belongs to another patient.", "issuerRef");
    }
    const same = earlier.find((row) => row.version === body.version);
    if (same) {
      return CareService.ok({duplicate: true, record: CareService.recordView(same, await this.providerMap())});
    }
    const latest = earlier.reduce((max, row) => Math.max(max, row.version), 0);
    if (body.version < latest) {
      return CareService.refuse(409, `Version ${latest} of this record is already here; send a newer version.`, "version");
    }
    let documentId = null;
    if (body.document !== undefined) {
      if (!body.document || typeof body.document !== "object" || Array.isArray(body.document) || Object.keys(body.document).some((k) => !["title", "mime", "dataBase64"].includes(k))) {
        return CareService.refuse(422, "document is {title, mime, dataBase64}.", "document");
      }
      const file = CareService.decodeFile(body.document);
      if (file.answer) {
        return file.answer;
      }
      documentId = (await this.storeFile(msg.patient.id, "issuer", provider.key, file)).id;
    }
    let row;
    try {
      row = await this.repo.insert("recordCopies", {patientId: msg.patient.id, issuerKey: provider.key, issuerRef: body.issuerRef, version: body.version,
        kind: body.kind, title: body.title.trim(), summary, documentId, superseded: false});
    } catch (error) {
      if (error.code === "23505") {
        return CareService.refuse(409, "This version arrived twice at once; it is stored once.", "version");
      }
      throw error;
    }
    for (const old of earlier) {
      if (!old.superseded) {
        await this.repo.update("recordCopies", old.id, {superseded: true});
      }
    }
    if (body.notify !== false) {
      await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: "record",
        title: `${provider.name} ${body.version > 1 ? "updated" : "added"} your ${body.title.trim()}`.slice(0, 160),
        body: body.version > 1 ? `Version ${body.version} replaces the earlier one in your profile.` : "A copy is in your profile.", linkRef: body.issuerRef, readAt: null});
    }
    return CareService.ok({record: CareService.recordView(row, await this.providerMap()), superseded: earlier.filter((r) => !r.superseded).map((r) => r.id)}, 201);
  }

  async notifyIn(provider, body) {
    const msg = await this.message(body, "notify", ["patientId", "kind", "title", "body", "linkRef"]);
    if (msg.answer) {
      return msg.answer;
    }
    if (!CareService.isText(body.kind, 30) || !/^[a-z_]+$/.test(body.kind)) {
      return CareService.refuse(422, "kind must be a short lowercase word.", "kind");
    }
    if (!CareService.isText(body.title, 160)) {
      return CareService.refuse(422, "title must be text of 1 to 160 characters.", "title");
    }
    if (body.body !== undefined && !CareService.isText(body.body, 600, 0)) {
      return CareService.refuse(422, "body must be text of at most 600 characters.", "body");
    }
    if (body.linkRef !== undefined && !CareService.isText(body.linkRef, 40)) {
      return CareService.refuse(422, "linkRef must be text of 1 to 40 characters.", "linkRef");
    }
    const row = await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: body.kind, title: body.title.trim(),
      body: (body.body || "").trim(), linkRef: body.linkRef?.trim() || null, readAt: null});
    return CareService.ok({notification: {id: row.id}}, 201);
  }

  async basketIn(provider, body) {
    const msg = await this.message(body, "basket.add", ["patientId", "providerRef", "serviceCode", "description", "amountCents", "serviceDate", "recordRefs"]);
    if (msg.answer) {
      return msg.answer;
    }
    if (!CareService.isText(body.providerRef, 40)) {
      return CareService.refuse(422, "providerRef (your invoice code) must be text of 1 to 40 characters.", "providerRef");
    }
    if (!CareService.isText(body.serviceCode, 30) || !/^[A-Z0-9-]+$/.test(body.serviceCode)) {
      return CareService.refuse(422, "serviceCode must be a code such as GP-VISIT.", "serviceCode");
    }
    if (!CareService.isText(body.description, 160)) {
      return CareService.refuse(422, "description must be text of 1 to 160 characters.", "description");
    }
    if (!Number.isInteger(body.amountCents) || body.amountCents < 0 || body.amountCents > 100000000) {
      return CareService.refuse(422, "amountCents must be a whole number of cents.", "amountCents");
    }
    if (typeof body.serviceDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate) || Number.isNaN(Date.parse(body.serviceDate))) {
      return CareService.refuse(422, "serviceDate must be YYYY-MM-DD.", "serviceDate");
    }
    const refs = body.recordRefs ?? [];
    if (!Array.isArray(refs) || refs.length > 10 || refs.some((ref) => !CareService.isText(ref, 40))) {
      return CareService.refuse(422, "recordRefs must be a list of at most 10 of your record codes.", "recordRefs");
    }
    const existing = await this.repo.rows("basketItems", {patientId: msg.patient.id, providerKey: provider.key});
    const same = existing.find((row) => row.providerRef === body.providerRef);
    if (same) {
      return CareService.ok({duplicate: true, item: CareService.basketView(same, await this.providerMap())});
    }
    const documentIds = [];
    for (const ref of refs) {
      const copies = await this.repo.rows("recordCopies", {issuerKey: provider.key, issuerRef: ref});
      const current = copies.find((row) => !row.superseded && row.patientId === msg.patient.id);
      if (current && current.documentId) {
        documentIds.push(current.documentId);
      }
    }
    const row = await this.repo.insert("basketItems", {patientId: msg.patient.id, providerKey: provider.key, providerRef: body.providerRef.trim(), serviceCode: body.serviceCode,
      description: body.description.trim(), amountCents: body.amountCents, serviceDate: body.serviceDate, documentIds: [...new Set(documentIds)], include: true,
      status: "draft", claimRef: null, note: null});
    await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: "basket",
      title: `${provider.name} added a bill to your claim basket`, body: `${row.description}, ${CareService.money(row.amountCents)}. Choose what to send to your insurer.`,
      linkRef: row.providerRef, readAt: null});
    return CareService.ok({item: CareService.basketView(row, await this.providerMap())}, 201);
  }

  async grantRequest(provider, body) {
    const msg = await this.message(body, "grant.request", ["patientId", "purpose", "appointmentRef", "itemKinds", "days"]);
    if (msg.answer) {
      return msg.answer;
    }
    if (!CareService.isText(body.purpose, 160)) {
      return CareService.refuse(422, "purpose must be text of 1 to 160 characters.", "purpose");
    }
    if (body.appointmentRef !== undefined && !CareService.isText(body.appointmentRef, 40)) {
      return CareService.refuse(422, "appointmentRef must be text of 1 to 40 characters.", "appointmentRef");
    }
    const kinds = body.itemKinds ?? [];
    if (!Array.isArray(kinds) || kinds.some((kind) => !CareService.ITEM_KINDS.includes(kind))) {
      return CareService.refuse(422, `itemKinds is a list from: ${CareService.ITEM_KINDS.join(", ")}.`, "itemKinds");
    }
    const expiresAt = this.expiry(body.days);
    if (!expiresAt) {
      return CareService.refuse(422, "days must be a whole number from 1 to 90.", "days");
    }
    // Pre-tick the items the provider usually needs; the patient changes the list before approving.
    const items = (await this.repo.rows("profileItems", {patientId: msg.patient.id})).filter((row) => kinds.includes(row.kind) && row.status !== "rejected");
    const row = await this.insertGrant({patientId: msg.patient.id, granteeKey: provider.key, purpose: body.purpose.trim(), appointmentRef: body.appointmentRef?.trim() || null,
      itemIds: items.map((item) => item.id), recordIds: [], status: "pending", requestedBy: "provider", expiresAt});
    await this.repo.insert("notifications", {patientId: msg.patient.id, fromKey: provider.key, kind: "grant",
      title: `${provider.name} asks to see part of your profile`, body: `${body.purpose.trim()}. Approve, change or decline it in the hub.`, linkRef: row.code, readAt: null});
    return CareService.ok({grant: {code: row.code, status: "pending", expiresAt: row.expiresAt}}, 201);
  }

  async grantData(provider, code) {
    const row = /^GR-[A-Z0-9]{4,8}$/.test(code) ? await this.repo.row("shareGrants", code) : null;
    if (!row || row.granteeKey !== provider.key) {
      return CareService.refuse(404, "No such share grant for this provider.");
    }
    const status = this.grantStatus(row);
    if (status !== "approved") {
      return CareService.refuse(403, `The patient has not shared this (grant is ${status}).`);
    }
    const patient = await this.repo.row("patients", row.patientId);
    const items = (await this.repo.rows("profileItems", {patientId: row.patientId})).filter((item) => (row.itemIds || []).includes(item.id));
    const names = await this.providerMap();
    const records = (await this.repo.rows("recordCopies", {patientId: row.patientId})).filter((record) => (row.recordIds || []).includes(record.id));
    return CareService.ok({
      grant: {code: row.code, purpose: row.purpose, appointmentRef: row.appointmentRef, expiresAt: row.expiresAt},
      patient: {id: patient.id, name: patient.name, dob: patient.dob},
      items: items.map((item) => ({id: item.id, kind: item.kind, label: item.label, detail: item.detail, status: item.status})),
      records: records.map((record) => {
        const view = CareService.recordView(record, names);
        delete view.patientId;
        return view;
      }),
    });
  }
}
