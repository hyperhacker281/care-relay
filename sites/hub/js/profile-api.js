// The patient's registry v2 data (docs/care-v2.md): profile and its items, copies of
// providers' records, share grants, notifications, the claim basket and message threads.
// Every call goes through CareApi.call, which adds the CareID token; nothing returned
// here contains it. The rules (who may see what, what can be sent) live on the registry.
import { HubData } from "./hub-data.js";

/**
 * Reads and changes the signed-in patient's (or a dependant's) data at the registry.
 */
export class ProfileApi {
  static ITEM_KINDS = ["allergy", "condition", "medicine", "vaccination", "note"];

  static RECORD_KINDS = ["visit_note", "diagnosis", "lab_order", "lab_report", "prescription", "referral", "invoice", "discharge"];

  /** Record kinds shown under "Reports & prescriptions". */
  static REPORT_KINDS = ["lab_report", "lab_order", "prescription", "diagnosis", "referral", "discharge"];

  static FILE_TYPES = ["application/pdf", "image/png", "image/jpeg"];

  static MAX_FILE = 5 * 1024 * 1024;

  /**
   * :param api: The CareApi (holds the token and the sharing log).
   */
  constructor(api) {
    this.api = api;
    this.forget();
  }

  /** Forget everything read for the last patient. */
  forget() {
    this.subject = null;
    this.profile = null;
    this.records = null;
    this.grants = null;
    this.basketData = null;
    this.notes = null;
    this.threadList = null;
    this.family = [];
  }

  /**
   * :param patientId: An optional dependant's ID.
   * :return: The patient ID the request is for, or null when it is not the patient or a
   *   known dependant.
   */
  whose(patientId) {
    const self = this.api.patient();
    if (!self) {
      return null;
    }
    if (!patientId || patientId === self.id) {
      return self.id;
    }
    return this.family.includes(patientId) ? patientId : null;
  }

  /**
   * :param path: The path after /registry/api/.
   * :param patientId: The patient it is for.
   * :return: The path with ?patient= for a dependant.
   */
  forPatient(path, patientId) {
    const self = this.api.patient();
    if (!self || patientId === self.id) {
      return path;
    }
    return `${path}${path.includes("?") ? "&" : "?"}patient=${encodeURIComponent(patientId)}`;
  }

  /**
   * Read everything for one patient (profile, records, grants, basket) and the
   * notifications and threads (the patient's and dependants').
   *
   * :param patientId: Whose profile; default the signed-in patient.
   * :param quiet: True to keep the reads out of the sharing log (polling).
   * :return: {ok} or {ok: false, reason}.
   */
  async load(patientId = null, quiet = false) {
    const self = this.api.patient();
    if (!self) {
      return {ok: false, reason: "Sign in first."};
    }
    const who = this.whose(patientId) || self.id;
    const reg = (path, what) => this.api.call("registry", "GET", path, {what, quiet});
    const reads = await Promise.all([
      reg(this.forPatient("me/profile", who), "Your profile"),
      reg(this.forPatient("me/records", who), "Your record copies"),
      reg(this.forPatient("me/grants", who), "Your share grants"),
      reg(this.forPatient("me/basket", who), "Your claim basket"),
      reg("me/notifications", "Your notifications"),
      reg("me/threads", "Your messages"),
    ]);
    const failed = reads.find((read) => !read.ok);
    if (reads[0].ok) {
      this.subject = who;
      this.profile = reads[0].data;
      if (who === self.id) {
        this.family = [self.id, ...(reads[0].data.dependants || [])];
      }
    }
    if (reads[1].ok) {
      this.records = reads[1].data.records;
    }
    if (reads[2].ok) {
      this.grants = reads[2].data.grants;
    }
    if (reads[3].ok) {
      this.basketData = reads[3].data;
    }
    if (reads[4].ok) {
      this.notes = reads[4].data;
    }
    if (reads[5].ok) {
      this.threadList = reads[5].data.threads;
    }
    return failed ? {ok: false, reason: failed.reason} : {ok: true};
  }

  /**
   * Read the notifications again (polling).
   *
   * :return: The notifications answer, or null when it failed.
   */
  async pollNotifications() {
    const read = await this.api.call("registry", "GET", "me/notifications", {what: "Your notifications", quiet: true});
    if (!read.ok) {
      return null;
    }
    this.notes = read.data;
    return read.data;
  }

  /**
   * Make sure the data for a patient is loaded.
   *
   * :param patientId: Optional dependant.
   * :return: null when ready, or a refusal.
   */
  async ready(patientId) {
    if (!this.api.patient()) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    if (patientId && !this.family.length) {
      await this.load();
    }
    const who = this.whose(patientId);
    if (!who) {
      return {ok: false, reason: `${patientId} is not you or one of your dependants.`};
    }
    if (this.subject !== who || !this.profile) {
      const loaded = await this.load(who);
      if (!loaded.ok) {
        return loaded;
      }
    }
    return null;
  }

  // ---- compact views for the assistant -------------------------------------------------

  static item(i) {
    return {id: i.id, kind: i.kind, label: i.label, detail: i.detail || undefined, status: i.status};
  }

  static record(r) {
    return {id: r.id, issuer: r.issuerName, ref: r.issuerRef, version: r.version, current: !r.superseded, kind: r.kind, title: r.title,
      date: r.summary && r.summary.date, summary: r.summary && r.summary.text, hasFile: Boolean(r.documentId)};
  }

  grant(g) {
    const items = (this.profile ? this.profile.items : []).filter((i) => g.itemIds.includes(i.id)).map((i) => i.label);
    const records = (this.records || []).filter((r) => g.recordIds.includes(r.id)).map((r) => `${r.title} v${r.version}`);
    return {code: g.code, with: g.granteeName, purpose: g.purpose, appointment: g.appointmentRef || undefined, status: g.status,
      requestedBy: g.requestedBy, shares: [...items, ...records], expires: String(g.expiresAt).slice(0, 10)};
  }

  /** website_get_profile */
  async getProfile(args = {}) {
    const missing = await this.ready(args.patientId);
    if (missing) {
      return missing;
    }
    const p = this.profile.patient;
    return this.api.safe({
      ok: true,
      patient: {id: p.id, name: p.name, dob: p.dob, bloodGroup: p.bloodGroup, address: [p.addressLine, p.city].filter(Boolean).join(", "),
        phone: p.phone, email: p.email, insurer: p.insurerName, memberNo: p.memberNo, emergencyContact: p.emergencyName ? `${p.emergencyName} (${p.emergencyPhone || "no phone"})` : null},
      dependants: this.profile.dependants,
      items: this.profile.items.map(ProfileApi.item),
      records: (this.records || []).map(ProfileApi.record),
      grants: (this.grants || []).map((g) => this.grant(g)),
      note: "Items stay self_reported until registry staff verify an uploaded document (My records on this page).",
    });
  }

  /** website_update_profile_item: add an item, or edit one by itemId. */
  async updateProfileItem(args) {
    const missing = await this.ready(args.patientId);
    if (missing) {
      return missing;
    }
    let answer;
    if (args.itemId !== undefined) {
      const item = this.profile.items.find((i) => i.id === args.itemId);
      if (!item) {
        return {ok: false, reason: `Item ${args.itemId} is not in this profile. Read it with website_get_profile.`};
      }
      const body = {};
      for (const key of ["kind", "label", "detail"]) {
        if (args[key] !== undefined) {
          body[key] = args[key];
        }
      }
      if (!Object.keys(body).length) {
        return {ok: false, reason: "Say what to change: kind, label or detail."};
      }
      answer = await this.api.call("registry", "PATCH", `me/profile/items/${item.id}`, {body, what: `Changed profile item "${item.label}"`});
    } else {
      if (!ProfileApi.ITEM_KINDS.includes(args.kind) || !args.label) {
        return {ok: false, reason: `A new item needs a kind (${ProfileApi.ITEM_KINDS.join(", ")}) and a label.`};
      }
      const body = {kind: args.kind, label: args.label};
      if (args.detail) {
        body.detail = args.detail;
      }
      if (this.subject !== this.api.patient().id) {
        body.patientId = this.subject;
      }
      answer = await this.api.call("registry", "POST", "me/profile/items", {body, what: `Added profile item "${args.label}"`});
    }
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    await this.load(this.subject, true);
    return this.api.safe({ok: true, item: ProfileApi.item(answer.data.item), note: "It is self_reported until registry staff verify an uploaded document."});
  }

  /** Delete an item (page only). */
  async deleteItem(id) {
    const answer = await this.api.call("registry", "DELETE", `me/profile/items/${id}`, {what: "Removed a profile item"});
    if (answer.ok) {
      await this.load(this.subject, true);
    }
    return answer.ok ? {ok: true} : {ok: false, reason: answer.reason};
  }

  /** Change the personal details (page only). */
  async updateDetails(fields) {
    const body = {...fields};
    if (this.subject && this.subject !== this.api.patient().id) {
      body.patientId = this.subject;
    }
    const answer = await this.api.call("registry", "PATCH", "me/profile", {body, what: "Changed your contact details"});
    if (answer.ok) {
      this.profile = answer.data;
    }
    return answer.ok ? {ok: true} : {ok: false, reason: answer.reason};
  }

  /**
   * Upload a document as evidence for an item (page only).
   *
   * :param itemId: The item.
   * :param file: {title, mime, size, dataBase64}.
   */
  async uploadEvidence(itemId, file) {
    if (!ProfileApi.FILE_TYPES.includes(file.mime)) {
      return {ok: false, reason: "Choose a PDF, PNG or JPEG file."};
    }
    if (file.size > ProfileApi.MAX_FILE) {
      return {ok: false, reason: "The file is larger than 5 MB."};
    }
    const body = {title: file.title, mime: file.mime, dataBase64: file.dataBase64, itemId};
    if (this.subject && this.subject !== this.api.patient().id) {
      body.patientId = this.subject;
    }
    const answer = await this.api.call("registry", "POST", "me/documents", {body, what: `Uploaded "${file.title}" for verification`});
    if (answer.ok) {
      await this.load(this.subject, true);
    }
    return answer.ok ? {ok: true} : {ok: false, reason: answer.reason};
  }

  /**
   * Read one document's bytes (page only).
   *
   * :param id: The document ID.
   * :return: {ok, document: {title, mime, dataBase64}} or a refusal.
   */
  async document(id) {
    const answer = await this.api.call("registry", "GET", `me/documents/${id}`, {what: "Opened a document"});
    return answer.ok ? {ok: true, document: answer.data.document} : {ok: false, reason: answer.reason};
  }

  /** website_list_record_copies */
  async listRecordCopies(args = {}) {
    const missing = await this.ready(args.patientId);
    if (missing) {
      return missing;
    }
    const records = (this.records || []).filter((r) => !args.kind || r.kind === args.kind).filter((r) => args.includeReplaced || !r.superseded);
    return this.api.safe({ok: true, patientId: this.subject, records: records.map(ProfileApi.record)});
  }

  /** website_list_notifications */
  async listNotifications(args = {}) {
    if (!this.api.patient()) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const notes = await this.pollNotifications();
    if (!notes) {
      return {ok: false, reason: "The registry could not be read. Try again shortly."};
    }
    const list = notes.notifications.filter((n) => !args.unreadOnly || !n.read).slice(0, 20);
    return this.api.safe({ok: true, unread: notes.unread, notifications: list.map((n) => ({id: n.id, from: n.fromName, kind: n.kind, title: n.title, body: n.body || undefined,
      ref: n.linkRef || undefined, read: n.read, when: String(n.createdAt).slice(0, 16).replace("T", " "), patient: n.patientId}))});
  }

  /** Mark notifications read (page only). */
  async markRead(ids = undefined) {
    const answer = await this.api.call("registry", "POST", "me/notifications/read", {body: ids ? {ids} : {}, what: "Marked notifications read", quiet: true});
    if (answer.ok) {
      await this.pollNotifications();
    }
    return answer.ok;
  }

  // ---- claim basket ----------------------------------------------------------------------

  basketView() {
    const b = this.basketData;
    const titles = new Map((b.documents || []).map((d) => [d.id, d.title]));
    return {
      insurer: b.insurer ? `${b.insurer.name} (member ${b.insurer.memberNo})` : null,
      items: b.items.map((i) => ({id: i.id, provider: i.providerName, service: i.serviceCode, description: i.description, amount: i.amount, date: i.serviceDate,
        include: i.include, status: i.status, claimRef: i.claimRef || undefined, documents: i.documentIds.map((id) => ({id, title: titles.get(id) || `Document ${id}`}))})),
      documents: (b.documents || []).map((d) => ({id: d.id, title: d.title})),
      readyToSend: b.readyToSend,
    };
  }

  /** website_get_basket */
  async getBasket(args = {}) {
    const missing = await this.ready(args.patientId);
    if (missing) {
      return missing;
    }
    return this.api.safe({ok: true, patientId: this.subject, ...this.basketView()});
  }

  /** website_set_basket_item */
  async setBasketItem(args) {
    if (!this.api.patient()) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const item = this.basketData ? this.basketData.items.find((i) => i.id === args.itemId) : null;
    if (!item) {
      return {ok: false, reason: `Item ${args.itemId} is not in the claim basket. Read it with website_get_basket.`};
    }
    if (item.status !== "draft") {
      return {ok: false, reason: `That item was already ${item.status}.`};
    }
    const body = {};
    if (args.include !== undefined) {
      body.include = args.include;
    }
    if (args.documentIds !== undefined) {
      body.documentIds = args.documentIds;
    }
    if (!Object.keys(body).length) {
      return {ok: false, reason: "Say whether to include it, or which documents to attach."};
    }
    const answer = await this.api.call("registry", "PATCH", `me/basket/${item.id}`, {body, what: `Changed claim basket item "${item.description}"`});
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    await this.load(this.subject, true);
    return this.api.safe({ok: true, ...this.basketView()});
  }

  /** :return: {ok, details} for send_claim, from the basket read last. */
  checkSendClaim(args = {}) {
    if (!this.api.patient()) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const who = this.whose(args.patientId);
    if (!who) {
      return {ok: false, reason: `${args.patientId} is not you or one of your dependants.`};
    }
    if (!this.basketData || this.basketData.patientId !== who) {
      return {ok: false, reason: "Read the claim basket first with website_get_basket."};
    }
    const b = this.basketData;
    const chosen = b.items.filter((i) => i.status === "draft" && i.include);
    if (!chosen.length) {
      return {ok: false, reason: "Nothing is ticked to send in the claim basket."};
    }
    if (!b.insurer) {
      return {ok: false, reason: "This profile has no insurer membership to send a claim to."};
    }
    const titles = new Map((b.documents || []).map((d) => [d.id, d.title]));
    const docs = [...new Set(chosen.flatMap((i) => i.documentIds))].map((id) => titles.get(id) || `Document ${id}`);
    return {ok: true, details: {
      "Insurer": b.insurer.name,
      "Member": b.insurer.memberNo,
      "Patient": who,
      "Items": chosen.map((i) => `${i.description} (${i.providerName}, ${i.serviceDate}) ${i.amount}`).join("; "),
      "Total": b.readyToSend.total,
      "Documents": docs.length ? docs.join(", ") : "None",
    }};
  }

  /** website_send_claim */
  async sendClaim(args = {}) {
    const check = this.checkSendClaim(args);
    if (!check.ok) {
      return check;
    }
    const body = {};
    if (this.basketData.patientId !== this.api.patient().id) {
      body.patientId = this.basketData.patientId;
    }
    const what = `Sent the claim basket to ${check.details.Insurer}`;
    const answer = await this.api.call("registry", "POST", "me/basket/send", {body, what});
    await this.load(this.subject, true);
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    return this.api.safe({ok: true, done: what, record: {claimRef: answer.data.claimRef, status: "sent", total: answer.data.total, items: answer.data.sent.length}});
  }

  // ---- share grants ----------------------------------------------------------------------

  /** :return: {ok, details} for respond_to_grant, from the grants read last. */
  checkGrantResponse(args) {
    if (!this.api.patient()) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const grant = (this.grants || []).find((g) => g.code === args.code);
    if (!grant) {
      return {ok: false, reason: `${args.code} is not one of your share grants. Read them with website_get_profile.`};
    }
    const allowed = {approve: ["pending"], decline: ["pending"], revoke: ["approved"]}[args.decision];
    if (!allowed) {
      return {ok: false, reason: "decision is approve, decline or revoke."};
    }
    if (!allowed.includes(grant.status)) {
      return {ok: false, reason: `${grant.code} is ${grant.status}; it cannot be ${args.decision === "approve" ? "approved" : `${args.decision}d`}.`};
    }
    const itemIds = args.decision === "approve" && args.itemIds ? args.itemIds : grant.itemIds;
    const items = this.profile.items.filter((i) => itemIds.includes(i.id));
    if (itemIds.length !== items.length) {
      return {ok: false, reason: "Every item must be one of this profile's items."};
    }
    const records = (this.records || []).filter((r) => grant.recordIds.includes(r.id));
    const shares = [...items.map((i) => `${i.label} (${i.kind})`), ...records.map((r) => `${r.title} v${r.version}`)];
    if (args.decision === "approve" && !shares.length) {
      return {ok: false, reason: "Choose at least one item to share, or decline instead."};
    }
    return {ok: true, details: {
      "Organisation": grant.granteeName,
      "Purpose": grant.purpose,
      "Appointment": grant.appointmentRef || "",
      "Decision": {approve: "Share", decline: "Do not share", revoke: "Stop sharing"}[args.decision],
      "Shares": shares.join(", ") || "Nothing",
      "Until": String(grant.expiresAt).slice(0, 10),
    }};
  }

  /** website_respond_to_grant */
  async respondToGrant(args) {
    const check = this.checkGrantResponse(args);
    if (!check.ok) {
      return check;
    }
    const body = args.decision === "approve" && args.itemIds ? {itemIds: args.itemIds} : {};
    const what = `${check.details.Decision}: ${check.details.Organisation} (${args.code})`;
    const answer = await this.api.call("registry", "POST", `me/grants/${encodeURIComponent(args.code)}/${args.decision}`, {body, what});
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    // A lab visit a doctor booked waits for this approval: tell the lab the grant code so
    // the visit becomes booked (the clinic's own bookings are linked by the share card).
    const g = answer.data.grant;
    let linked;
    if (args.decision === "approve" && g && g.granteeKey === "lab" && /^CPB-[A-Z0-9]{6}$/.test(g.appointmentRef || "")) {
      const told = await this.api.call("lab", "PATCH", `me/bookings/${encodeURIComponent(g.appointmentRef)}`, {body: {grantCode: g.code}, what: `Told Clearpath Diagnostics the share code for visit ${g.appointmentRef}`});
      linked = told.ok ? `Clearpath Diagnostics confirmed visit ${g.appointmentRef}.` : `Approved, but Clearpath Diagnostics could not be told: ${told.reason} Give the lab the share code ${g.code} when you call or visit.`;
    }
    await this.load(this.subject, true);
    return this.api.safe({ok: true, done: what, record: this.grant(g), ...(linked ? {note: linked} : {})});
  }

  // ---- threads ---------------------------------------------------------------------------

  /** Reply in a thread (page only). */
  async reply(threadId, text) {
    const answer = await this.api.call("registry", "POST", `me/threads/${threadId}/reply`, {body: {body: text}, what: "Replied to a message"});
    if (answer.ok) {
      await this.load(this.subject, true);
    }
    return answer.ok ? {ok: true} : {ok: false, reason: answer.reason};
  }

  /** :return: The organisation name for a site key. */
  static nameOf(key) {
    return HubData.nameOf(key);
  }
}
