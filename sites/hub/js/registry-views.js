// Renders the hub's registry views: the profile, the reports and prescriptions, the share grants
// and messages (My records), the compact notification list (Home), the three-step claims flow
// and the Contacted timeline next to the chat. The page's own forms and buttons call ProfileApi
// or the page's actions.
import { ProfileApi } from "./profile-api.js";

/**
 * The registry views of one HubPage.
 */
export class RegistryViews {
  static KIND_LABELS = {allergy: "Allergy", condition: "Condition", medicine: "Medicine", vaccination: "Vaccination", note: "Note"};

  static STATUS_LABELS = {self_reported: "self-reported", pending_review: "being verified", verified: "verified", rejected: "not verified"};

  static RECORD_LABELS = {visit_note: "Visit note", diagnosis: "Diagnosis", lab_order: "Lab order", lab_report: "Lab report", prescription: "Prescription",
    referral: "Referral", invoice: "Invoice", discharge: "Discharge"};

  /**
   * :param page: The HubPage.
   */
  constructor(page) {
    this.page = page;
    this.api = page.profileApi;
    this.reportKind = "all";
    // The open step of the claims flow: 1 pick, 2 check, 3 send.
    this.claimStep = 1;
  }

  /** :return: The element with this id. */
  el(id) {
    return document.getElementById(id);
  }

  /** Make an element (HubPage.make). */
  make(tag, text = "", className = "") {
    return this.page.constructor.make(tag, text, className);
  }

  /** A button with a click handler. */
  button(label, handler, className = "") {
    return this.page.constructor.button(label, handler, className);
  }

  /** :return: The dependant whose profile is shown, or undefined for the patient. */
  subjectArg() {
    const self = this.page.api.patient();
    return this.api.subject && self && this.api.subject !== self.id ? this.api.subject : undefined;
  }

  /** Wire the static forms. */
  mount() {
    this.el("item-form").addEventListener("submit", this.onAddItem.bind(this));
    this.el("details-form").addEventListener("submit", this.onDetails.bind(this));
    this.el("details-edit").addEventListener("click", () => this.toggleDetails(true));
    this.el("details-cancel").addEventListener("click", () => this.toggleDetails(false));
    this.el("notif-read-all").addEventListener("click", this.onReadAll.bind(this));
    this.el("basket-send").addEventListener("click", this.onSendClaim.bind(this));
    for (const n of [1, 2, 3]) {
      this.el(`claim-chip-${n}`).addEventListener("click", () => this.setClaimStep(n));
    }
    this.el("claim-next-1").addEventListener("click", () => this.setClaimStep(2));
    this.el("claim-next-2").addEventListener("click", () => this.setClaimStep(3));
    this.el("claim-back-2").addEventListener("click", () => this.setClaimStep(1));
    this.el("claim-back-3").addEventListener("click", () => this.setClaimStep(2));
  }

  /** Render every registry view from what ProfileApi read last. */
  render() {
    this.renderProfile();
    this.renderReports();
    this.renderNotifications();
    this.renderBasket();
    this.renderThreads();
    this.renderGrants();
    this.renderContacted();
    // Visits and Home show the basket's bills, the grants and the record copies, so they follow every read.
    this.page.renderVisits();
  }

  /**
   * :param status: An item status.
   * :return: A status badge.
   */
  statusBadge(status) {
    return this.make("span", RegistryViews.STATUS_LABELS[status] || status, `pill pill-${status.replace(/_/g, "-")}`);
  }

  /**
   * :param text: An ISO time or date.
   * :return: A short readable date.
   */
  static when(text) {
    const date = new Date(text);
    return Number.isNaN(date.getTime()) ? String(text || "") : date.toLocaleDateString(undefined, {day: "numeric", month: "short", year: "numeric"});
  }

  /**
   * Open a stored document in a new tab.
   *
   * :param id: The document ID.
   * :param button: The button pressed.
   */
  async openDocument(id, button) {
    button.disabled = true;
    const answer = await this.api.document(id);
    button.disabled = false;
    if (!answer.ok) {
      this.el("care-status").textContent = answer.reason;
      return;
    }
    try {
      const bytes = Uint8Array.from(atob(answer.document.dataBase64), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], {type: answer.document.mime}));
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (error) {
      this.el("care-status").textContent = "The document could not be opened in this browser.";
    }
  }

  // ---- profile ---------------------------------------------------------------------------

  renderProfile() {
    const data = this.api.profile;
    const view = this.el("details-view");
    const items = this.el("item-list");
    if (!data) {
      view.replaceChildren(this.make("p", "Your profile shows here after you sign in.", "empty"));
      items.replaceChildren();
      return;
    }
    const p = data.patient;
    this.el("profile-heading").textContent = p.id === this.page.api.patient()?.id ? "Your profile" : `${p.name}'s profile`;
    const list = this.make("dl", "", "details");
    const rows = [
      ["Name", `${p.name} (${p.id})`], ["Born", p.dob], ["Blood group", p.bloodGroup], ["Address", [p.addressLine, p.city].filter(Boolean).join(", ")],
      ["Phone", p.phone], ["Email", p.email], ["Insurer", p.insurerName ? `${p.insurerName}, member ${p.memberNo}` : null],
      ["Emergency contact", p.emergencyName ? `${p.emergencyName}${p.emergencyPhone ? `, ${p.emergencyPhone}` : ""}` : null],
    ];
    for (const [label, value] of rows) {
      list.append(this.make("dt", label), this.make("dd", value || "Not given"));
    }
    view.replaceChildren(list);
    for (const [id, value] of [["pf-address", p.addressLine], ["pf-city", p.city], ["pf-phone", p.phone], ["pf-email", p.email], ["pf-ename", p.emergencyName], ["pf-ephone", p.emergencyPhone], ["pf-member", p.memberNo]]) {
      this.el(id).value = value || "";
    }
    items.replaceChildren(...(data.items.length ? data.items.map((item) => this.itemRow(item, data.documents)) : [this.make("li", "Nothing added yet. Add an allergy, condition or medicine, or load demo data.", "empty")]));
  }

  /**
   * :param item: A profile item.
   * :param documents: The profile's documents (for the evidence title).
   * :return: Its list row with edit, delete and upload controls.
   */
  itemRow(item, documents) {
    const row = this.make("li", "", `item item-${item.status.replace(/_/g, "-")}`);
    const head = this.make("div", "", "item-head");
    head.append(this.make("span", RegistryViews.KIND_LABELS[item.kind] || item.kind, "item-kind"), this.make("strong", item.label), this.statusBadge(item.status));
    row.append(head);
    if (item.detail) {
      row.append(this.make("p", item.detail, "item-detail"));
    }
    const evidence = documents.find((d) => d.id === item.evidenceDocId);
    if (item.status === "verified" && item.reviewedBy) {
      row.append(this.make("p", `Verified by ${item.reviewedBy}${item.reviewedAt ? ` on ${RegistryViews.when(item.reviewedAt)}` : ""}.`, "item-note"));
    } else if (item.status === "rejected") {
      row.append(this.make("p", `Not verified${item.reviewNote ? `: ${item.reviewNote}` : "."} Upload a clearer document to try again.`, "item-note"));
    } else if (item.status === "pending_review") {
      row.append(this.make("p", `Registry staff are checking ${evidence ? `"${evidence.title}"` : "your document"}.`, "item-note"));
    }
    const actions = this.make("div", "", "item-actions");
    if (evidence) {
      actions.append(this.button("View evidence", (event) => this.openDocument(evidence.id, event?.target || actions), "quiet small"));
    }
    if (item.status !== "verified" && item.status !== "pending_review") {
      actions.append(this.uploadControl(item));
    }
    actions.append(this.button("Edit", () => this.editItem(item, row), "quiet small"));
    actions.append(this.button("Remove", async () => {
      const answer = await this.api.deleteItem(item.id);
      this.el("item-message").textContent = answer.ok ? `Removed "${item.label}".` : answer.reason;
      this.renderProfile();
    }, "quiet small"));
    row.append(actions);
    return row;
  }

  /**
   * :param item: A profile item.
   * :return: A label with a file input that uploads evidence for it.
   */
  uploadControl(item) {
    const label = this.make("label", "Upload evidence", "upload");
    const input = this.make("input");
    input.type = "file";
    input.accept = "application/pdf,image/png,image/jpeg";
    input.className = "visually-hidden";
    input.setAttribute("aria-label", `Upload a document that shows ${item.label}`);
    input.addEventListener("change", async () => {
      const file = input.files && input.files[0];
      if (!file) {
        return;
      }
      const message = this.el("item-message");
      if (!ProfileApi.FILE_TYPES.includes(file.type)) {
        message.textContent = "Choose a PDF, PNG or JPEG file.";
        return;
      }
      if (file.size > ProfileApi.MAX_FILE) {
        message.textContent = "The file is larger than 5 MB.";
        return;
      }
      message.textContent = `Uploading "${file.name}"…`;
      const dataBase64 = await RegistryViews.base64(file);
      const answer = await this.api.uploadEvidence(item.id, {title: String(file.name).slice(0, 120), mime: file.type, size: file.size, dataBase64});
      message.textContent = answer.ok ? `Uploaded. Registry staff will check "${item.label}".` : answer.reason;
      this.renderProfile();
    });
    label.append(input);
    return label;
  }

  /**
   * :param file: A File.
   * :return: A promise of its bytes as base64.
   */
  static base64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /**
   * Turn an item row into a small edit form.
   */
  editItem(item, row) {
    const form = this.make("form", "", "item-edit");
    const label = this.make("input");
    label.value = item.label;
    label.maxLength = 80;
    label.setAttribute("aria-label", "Label");
    const detail = this.make("input");
    detail.value = item.detail || "";
    detail.maxLength = 300;
    detail.setAttribute("aria-label", "Detail");
    const save = this.make("button", "Save");
    save.type = "submit";
    form.append(label, detail, save, this.button("Cancel", () => this.renderProfile(), "quiet"));
    form.addEventListener("submit", async (event) => {
      event.preventDefault?.();
      const answer = await this.page.updateProfileItem({itemId: item.id, label: label.value, detail: detail.value, patientId: this.subjectArg()});
      this.el("item-message").textContent = answer.ok ? `Saved "${answer.item.label}". It is self-reported until verified.` : answer.reason;
    });
    row.replaceChildren(form);
  }

  async onAddItem(event) {
    event.preventDefault?.();
    const kind = this.el("item-kind").value;
    const label = this.el("item-label").value.trim();
    const detail = this.el("item-detail").value.trim();
    const answer = await this.page.updateProfileItem({kind, label, detail: detail || undefined, patientId: this.subjectArg()});
    this.el("item-message").textContent = answer.ok ? `Added "${answer.item.label}". Upload a document to have it verified.` : answer.reason;
    if (answer.ok) {
      this.el("item-label").value = "";
      this.el("item-detail").value = "";
    }
  }

  toggleDetails(editing) {
    this.el("details-form").hidden = !editing;
    this.el("details-view").hidden = editing;
    this.el("details-edit").hidden = editing;
  }

  async onDetails(event) {
    event.preventDefault?.();
    const value = (id) => this.el(id).value.trim();
    const answer = await this.api.updateDetails({addressLine: value("pf-address"), city: value("pf-city"), phone: value("pf-phone"),
      email: value("pf-email"), emergencyName: value("pf-ename"), emergencyPhone: value("pf-ephone"),
      ...(value("pf-member") ? {insurerKey: "insurer", memberNo: value("pf-member")} : this.api.profile?.patient?.memberNo ? {insurerKey: null, memberNo: null} : {})});
    this.el("details-message").textContent = answer.ok ? "Saved." : answer.reason;
    if (answer.ok) {
      this.toggleDetails(false);
      this.renderProfile();
    }
  }

  /**
   * :param box: The list element.
   * :param records: Record copies.
   */
  renderRecords(box, records) {
    if (!records.length) {
      box.replaceChildren(this.make("li", "No records yet. Providers add copies after a visit, test or prescription, or load demo data.", "empty"));
      return;
    }
    box.replaceChildren(...records.map((r) => {
      const row = this.make("li", "", `record${r.superseded ? " record-old" : ""}`);
      const head = this.make("div", "", "item-head");
      head.append(this.make("span", RegistryViews.RECORD_LABELS[r.kind] || r.kind, "item-kind"), this.make("strong", r.title), this.page.constructor.badge(r.issuerKey));
      row.append(head);
      const summary = r.summary || {};
      const lead = [summary.date, summary.doctor || summary.prescriber, summary.validUntil ? `valid until ${summary.validUntil}` : "", summary.text].filter(Boolean).join(" · ");
      if (lead) {
        row.append(this.make("p", lead, "item-detail"));
      }
      if (Array.isArray(summary.items) && summary.items.length) {
        row.append(this.prescriptionLines(summary.items));
      }
      const meta = this.make("p", `${r.issuerName} · ${r.issuerRef} · version ${r.version}${r.superseded ? " (replaced by a newer version)" : ""}`, "item-note");
      row.append(meta);
      if (r.documentId) {
        row.append(this.button("View file", (event) => this.openDocument(r.documentId, event?.target || row), "quiet small"));
      }
      if (r.kind === "prescription" && !r.superseded) {
        row.append(this.button("Where can I get these?", () => this.page.findMedicines({rxCode: r.issuerRef}), "quiet small"));
      }
      return row;
    }));
  }

  // ---- reports & prescriptions -----------------------------------------------------------

  /**
   * :param items: A prescription's lines {medicine, strength, form, qty, dosage}.
   * :return: A list: the medicine, strength and form, then the dosage sentence and the quantity.
   */
  prescriptionLines(items) {
    const list = this.make("ul", "", "rx-lines");
    for (const item of items) {
      const row = this.make("li");
      const quantity = item.qty !== undefined && item.qty !== null && item.qty !== "" ? `Quantity ${item.qty}` : "";
      row.append(this.make("strong", [item.medicine, item.strength, item.form].filter(Boolean).join(" ")), this.make("span", [item.dosage, quantity].filter(Boolean).join(" · "), "care-detail"));
      list.append(row);
    }
    return list;
  }

  renderReports() {
    const box = this.el("report-filter");
    const all = this.api.records || [];
    const kinds = Object.keys(RegistryViews.RECORD_LABELS).filter((kind) => all.some((r) => r.kind === kind));
    if (this.reportKind !== "all" && !kinds.includes(this.reportKind)) {
      this.reportKind = "all";
    }
    box.hidden = kinds.length < 2;
    box.replaceChildren(...["all", ...kinds].map((kind) => {
      const chip = this.button(kind === "all" ? "All" : RegistryViews.RECORD_LABELS[kind], () => {
        this.reportKind = kind;
        this.renderReports();
      }, "chip");
      chip.setAttribute("aria-pressed", String(this.reportKind === kind));
      return chip;
    }));
    this.renderRecords(this.el("report-list"), all.filter((r) => this.reportKind === "all" || r.kind === this.reportKind));
  }

  // ---- notifications ---------------------------------------------------------------------

  /** Home's notification list: the last five, older ones folded. */
  static NOTES_SHOWN = 5;

  renderNotifications() {
    const notes = this.api.notes;
    const badge = this.el("notif-badge");
    const unread = notes ? notes.unread : 0;
    badge.textContent = unread ? String(unread) : "";
    badge.hidden = !unread;
    this.el("tab-home").setAttribute("aria-label", unread ? `Home, ${unread} unread notifications` : "Home");
    this.el("notif-read-all").hidden = !unread;
    const list = this.el("notif-list");
    const older = this.el("notif-older");
    if (!notes || !notes.notifications.length) {
      list.replaceChildren(this.make("li", "No notifications yet. Providers write here when they add a record or a bill.", "empty"));
      older.hidden = true;
      this.el("notif-older-list").replaceChildren();
      return;
    }
    const sorted = [...notes.notifications].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    list.replaceChildren(...sorted.slice(0, RegistryViews.NOTES_SHOWN).map((n) => this.noteRow(n)));
    const rest = sorted.slice(RegistryViews.NOTES_SHOWN);
    older.hidden = rest.length === 0;
    this.el("notif-older-summary").textContent = `Older notifications (${rest.length})`;
    this.el("notif-older-list").replaceChildren(...rest.map((n) => this.noteRow(n)));
  }

  /**
   * :param n: A notification.
   * :return: Its list row, with the one button that fits it.
   */
  noteRow(n) {
    const row = this.make("li", "", n.read ? "note" : "note note-unread");
    const head = this.make("div", "", "item-head");
    head.append(this.page.constructor.badge(n.fromKey), this.make("time", RegistryViews.when(n.createdAt)));
    if (n.patientId !== this.page.api.patient()?.id) {
      head.append(this.make("span", `for ${n.patientId}`, "item-kind"));
    }
    row.append(head, this.make("strong", n.title));
    if (n.body) {
      row.append(this.make("p", n.body, "item-detail"));
    }
    const actions = this.make("div", "", "item-actions");
    if (n.kind === "grant") {
      actions.append(this.button("Review the request", () => this.page.openSharing(), "quiet small"));
    } else if (n.kind === "basket") {
      actions.append(this.button("Open your claims", () => this.page.show("basket"), "quiet small"));
    } else if (n.kind === "record") {
      actions.append(this.button("See it in My records", () => this.page.show("profile"), "quiet small"));
    }
    if (!n.read) {
      actions.append(this.button("Mark read", async () => {
        await this.api.markRead([n.id]);
        this.renderNotifications();
      }, "quiet small"));
    }
    if (actions.children.length) {
      row.append(actions);
    }
    return row;
  }

  async onReadAll() {
    await this.api.markRead();
    this.renderNotifications();
  }

  // ---- claims: pick, check, send ----------------------------------------------------------

  /**
   * Go to one step of the claims flow.
   *
   * :param step: 1 pick what to send, 2 check what the insurer will see, 3 send.
   */
  setClaimStep(step) {
    this.claimStep = step;
    this.renderClaimSteps();
  }

  /** Draw the three-step bar and show only the open step. */
  renderClaimSteps() {
    const b = this.api.basketData;
    const ready = b && b.insurer ? b.readyToSend.count : 0;
    // Nothing ticked: only step 1 makes sense.
    const step = ready ? this.claimStep : 1;
    this.claimStep = step;
    const summaries = {1: ready ? `${ready} ${ready === 1 ? "item" : "items"}, ${b.readyToSend.total}` : "", 2: "Checked"};
    for (const n of [1, 2, 3]) {
      const state = n === step ? "open" : n < step ? "done" : "locked";
      this.el(`claim-step-${n}`).setAttribute("data-state", state);
      this.el(`claim-body-${n}`).hidden = state !== "open";
      const chip = this.el(`claim-chip-${n}`);
      chip.setAttribute("data-state", state);
      chip.disabled = n > 1 && (!ready || n > step + 1);
      this.el(`claim-sum-${n}`).textContent = state === "done" ? summaries[n] || "Done" : "";
    }
    this.el("claim-next-1").disabled = !ready;
    this.renderPreview(b);
  }

  /**
   * Step 2: what the insurer will see, and which documents go with each bill.
   *
   * :param b: The basket answer, or null.
   */
  renderPreview(b) {
    const box = this.el("claim-preview");
    const final = this.el("claim-final");
    const ticked = b ? b.items.filter((i) => i.status === "draft" && i.include) : [];
    if (!b || !b.insurer || !ticked.length) {
      box.replaceChildren(this.make("p", "Tick at least one bill in step 1.", "empty"));
      final.textContent = "";
      return;
    }
    const nodes = [this.make("p", `To ${b.insurer.name}, member ${b.insurer.memberNo}.`, "preview-to")];
    const list = this.make("ul", "", "items preview-list");
    const documents = b.documents || [];
    for (const item of ticked) {
      const row = this.make("li");
      const head = this.make("div", "", "item-head");
      head.append(this.make("strong", item.description), this.make("span", item.amount, "amount"));
      row.append(head, this.make("p", `${item.providerName || ""} · ${item.serviceCode} · ${item.serviceDate}`, "item-note"));
      if (documents.length) {
        const docs = this.make("div", "", "basket-docs");
        docs.append(this.make("span", "Documents to send:", "item-kind"));
        for (const doc of documents) {
          const label = this.make("label", "", "doc-choice");
          const box2 = this.make("input");
          box2.type = "checkbox";
          box2.checked = item.documentIds.includes(doc.id);
          box2.addEventListener("change", async () => {
            const ids = box2.checked ? [...item.documentIds, doc.id] : item.documentIds.filter((id) => id !== doc.id);
            const answer = await this.page.setBasketItem({itemId: item.id, documentIds: ids});
            if (!answer.ok) {
              this.el("basket-message").textContent = answer.reason;
            }
          });
          label.append(box2, this.make("span", doc.title));
          docs.append(label);
        }
        row.append(docs);
      }
      list.append(row);
    }
    nodes.push(list, this.make("p", `Total ${b.readyToSend.total}. The insurer sees these bills, your name and member number, and only the documents you tick. Nothing else from your profile.`, "hint"));
    box.replaceChildren(...nodes);
    const docCount = new Set(ticked.flatMap((i) => i.documentIds)).size;
    final.textContent = `Send ${ticked.length} ${ticked.length === 1 ? "bill" : "bills"} (${b.readyToSend.total})${docCount ? ` and ${docCount} ${docCount === 1 ? "document" : "documents"}` : ""} to ${b.insurer.name}. You choose what goes to your insurer: nothing is sent until you press the button, and a sent claim cannot be called back.`;
  }

  renderBasket() {
    const b = this.api.basketData;
    const list = this.el("basket-list");
    const summary = this.el("basket-summary");
    const send = this.el("basket-send");
    if (!b) {
      summary.textContent = "Your claims show here after you sign in.";
      list.replaceChildren();
      this.el("basket-sent").replaceChildren();
      this.el("basket-sent-fold").hidden = true;
      send.disabled = true;
      this.renderClaimSteps();
      return;
    }
    summary.textContent = b.insurer
      ? `Bills from your providers wait here until you send them to ${b.insurer.name} (member ${b.insurer.memberNo}). Ticked: ${b.readyToSend.count}, ${b.readyToSend.total}.`
      : "Bills from your providers wait here. This profile has no insurer membership.";
    send.disabled = !b.readyToSend.count || !b.insurer;
    this.renderBasketFocus(b);
    const drafts = b.items.filter((i) => i.status === "draft");
    const sent = b.items.filter((i) => i.status !== "draft");
    list.replaceChildren(...(drafts.length ? drafts.map((item) => this.basketRow(item, b.documents || [])) : [this.make("li", "No bill is waiting. Providers add bills after a service.", "empty")]));
    this.el("basket-sent-fold").hidden = sent.length === 0;
    this.el("basket-sent-summary").textContent = `Already sent (${sent.length})`;
    this.el("basket-sent").replaceChildren(...sent.map((item) => this.basketRow(item, b.documents || [])));
    this.renderClaimSteps();
  }

  /**
   * The note above the bills while they are marked for one visit: which visit, and a button
   * to stop marking. Items of other visits stay in the list and, if ticked, are still sent.
   *
   * :param b: The basket answer.
   */
  renderBasketFocus(b) {
    const box = this.el("basket-focus");
    const focus = this.page.visitViews.focus;
    if (!focus) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const others = b.readyToSend.count - b.items.filter((i) => focus.itemIds.includes(i.id) && i.status === "draft" && i.include).length;
    const text = `Marked: the bills of your visit "${focus.title}" on ${focus.date}.${others > 0 ? ` ${others} other ticked ${others === 1 ? "item is" : "items are"} also in this claim.` : " Only this visit's bills are ticked."}`;
    box.replaceChildren(this.make("span", text), this.button("Show all as normal", () => this.page.visitViews.clearFocus(), "quiet small"));
    box.hidden = false;
  }

  /**
   * :param item: A basket item.
   * :param documents: The patient's documents.
   * :return: Its row: include toggle, amount and status (documents are chosen in step 2).
   */
  basketRow(item, documents) {
    const focus = this.page.visitViews.focus;
    const visit = this.page.visitViews.visitOf(item.id);
    const marked = Boolean(focus && focus.itemIds.includes(item.id));
    const row = this.make("li", "", `basket-item${item.include && item.status === "draft" ? " basket-on" : ""}${marked ? " basket-marked" : ""}`);
    const head = this.make("div", "", "item-head");
    if (item.status === "draft") {
      const box = this.make("input");
      box.type = "checkbox";
      box.checked = item.include;
      box.setAttribute("aria-label", `Include ${item.description} in the claim`);
      box.addEventListener("change", async () => {
        const answer = await this.page.setBasketItem({itemId: item.id, include: box.checked});
        if (!answer.ok) {
          this.el("basket-message").textContent = answer.reason;
        }
      });
      head.append(box);
    }
    head.append(this.make("strong", item.description), this.page.constructor.badge(item.providerKey), this.make("span", item.amount, "amount"),
      this.make("span", item.status, `pill pill-${item.status}`));
    row.append(head, this.make("p", `${item.serviceCode} · ${item.serviceDate}${item.claimRef ? ` · claim ${item.claimRef}` : ""}${visit ? ` · visit: ${visit.title} (${visit.date})` : ""}`, "item-note"));
    if (item.status !== "draft" && item.documentIds.length) {
      const titles = new Map(documents.map((d) => [d.id, d.title]));
      row.append(this.make("p", `Documents: ${item.documentIds.map((id) => titles.get(id) || `#${id}`).join(", ")}`, "item-note"));
    }
    return row;
  }

  async onSendClaim() {
    const button = this.el("basket-send");
    const message = this.el("basket-message");
    const check = this.api.checkSendClaim({patientId: this.api.subject || undefined});
    if (!check.ok) {
      message.textContent = check.reason;
      return;
    }
    if (!this.page.confirmFlow) {
      message.textContent = "Confirmation could not load on this page. Reload and try again.";
      return;
    }
    button.disabled = true;
    try {
      const subject = this.subjectArg();
      const result = await this.page.confirmFlow("send_claim", subject ? {patientId: subject} : {});
      message.textContent = result.ok ? `${result.done}.` : result.reason;
      if (result.ok) {
        this.claimStep = 1;
      }
    } finally {
      this.renderBasket();
    }
  }

  // ---- messages --------------------------------------------------------------------------

  /**
   * Messages. An open question from your insurer shows in Claims, where you answer it with your
   * claim; every other conversation is under Messages in My records.
   */
  renderThreads() {
    const list = this.el("thread-list");
    const requests = this.el("claim-requests");
    const threads = this.api.threadList || [];
    const asks = threads.filter((t) => t.partyKey === "insurer" && t.status !== "closed");
    const others = threads.filter((t) => !asks.includes(t));
    this.el("messages-summary").textContent = others.length ? `Messages (${others.length})` : "Messages";
    list.replaceChildren(...(others.length ? others.map((t) => this.threadCard(t)) : [this.make("li", "No messages yet. A provider can ask you for a document here.", "empty")]));
    if (!asks.length) {
      requests.replaceChildren();
      return;
    }
    const box = this.make("ul", "", "items");
    box.append(...asks.map((t) => this.threadCard(t)));
    requests.replaceChildren(this.make("h2", "Your insurer asked you for something", "sec"), box);
  }

  /**
   * :param thread: A message thread.
   * :return: Its list item: the messages and a reply form while it is open.
   */
  threadCard(thread) {
    const row = this.make("li", "", "thread card");
    const head = this.make("div", "", "item-head");
    head.append(this.page.constructor.badge(thread.partyKey), this.make("strong", thread.subject), this.make("span", thread.status, `pill pill-${thread.status}`));
    row.append(head);
    const messages = this.make("ol", "", "messages");
    for (const message of thread.messages) {
      const bubble = this.make("li", "", `bubble bubble-${message.author}`);
      bubble.append(this.make("span", message.author === "patient" ? "You" : thread.partyName, "item-kind"), this.make("p", message.body));
      messages.append(bubble);
    }
    row.append(messages);
    if (thread.status !== "closed") {
      const form = this.make("form", "", "reply");
      const text = this.make("textarea");
      text.maxLength = 1000;
      text.rows = 2;
      text.setAttribute("aria-label", `Reply to ${thread.partyName}`);
      const send = this.make("button", "Reply");
      send.type = "submit";
      const note = this.make("p", "", "hint");
      note.setAttribute("role", "status");
      form.append(text, send, note);
      form.addEventListener("submit", async (event) => {
        event.preventDefault?.();
        if (!text.value.trim()) {
          return;
        }
        const answer = await this.api.reply(thread.id, text.value.trim());
        note.textContent = answer.ok ? "Sent." : answer.reason;
        if (answer.ok) {
          this.renderThreads();
        }
      });
      row.append(form);
    }
    return row;
  }

  // ---- share grants ----------------------------------------------------------------------

  renderGrants() {
    const list = this.el("grant-list");
    const grants = this.api.grants;
    const waiting = grants ? grants.filter((g) => g.status === "pending").length : 0;
    this.el("sharing-summary").textContent = waiting ? `Sharing: who can see what (${waiting} waiting for you)` : "Sharing: who can see what";
    if (!grants || !grants.length) {
      list.replaceChildren(this.make("li", "You have not shared any part of your profile.", "empty"));
      return;
    }
    const items = this.api.profile ? this.api.profile.items : [];
    list.replaceChildren(...grants.map((grant) => {
      const row = this.make("li", "", `grant grant-${grant.status}`);
      const head = this.make("div", "", "item-head");
      head.append(this.page.constructor.badge(grant.granteeKey), this.make("strong", grant.purpose), this.make("span", grant.status, `pill pill-${grant.status}`));
      row.append(head, this.make("p", `${grant.requestedBy === "provider" ? `${grant.granteeName} asked` : "You shared"}${grant.appointmentRef ? ` for ${grant.appointmentRef}` : ""} · until ${RegistryViews.when(grant.expiresAt)}`, "item-note"));
      const chosen = new Set(grant.itemIds);
      const boxes = this.make("div", "", "grant-items");
      for (const item of items) {
        if (grant.status !== "pending" && !chosen.has(item.id)) {
          continue;
        }
        const label = this.make("label", "", "doc-choice");
        const box = this.make("input");
        box.type = "checkbox";
        box.checked = chosen.has(item.id);
        box.disabled = grant.status !== "pending";
        box.addEventListener("change", () => (box.checked ? chosen.add(item.id) : chosen.delete(item.id)));
        label.append(box, this.make("span", `${item.label} (${RegistryViews.KIND_LABELS[item.kind]}, ${RegistryViews.STATUS_LABELS[item.status]})`));
        boxes.append(label);
      }
      for (const record of (this.api.records || []).filter((r) => grant.recordIds.includes(r.id))) {
        boxes.append(this.make("span", `${record.title} v${record.version}`, "item-note"));
      }
      row.append(boxes);
      const actions = this.make("div", "", "item-actions");
      const note = this.make("p", "", "hint");
      note.setAttribute("role", "status");
      const run = async (decision, button) => {
        if (!this.page.confirmFlow) {
          note.textContent = "Confirmation could not load on this page. Reload and try again.";
          return;
        }
        button.disabled = true;
        const args = {code: grant.code, decision};
        if (decision === "approve") {
          args.itemIds = [...chosen];
        }
        const result = await this.page.confirmFlow("respond_to_grant", args);
        button.disabled = false;
        note.textContent = result.ok ? `${result.done}.${result.note ? ` ${result.note}` : ""}` : result.reason;
      };
      if (grant.status === "pending") {
        const approve = this.button("Share the ticked items", () => run("approve", approve));
        const decline = this.button("Don't share", () => run("decline", decline), "quiet");
        actions.append(approve, decline);
      } else if (grant.status === "approved") {
        const revoke = this.button("Stop sharing", () => run("revoke", revoke), "quiet");
        actions.append(revoke);
      }
      row.append(actions, note);
      return row;
    }));
  }

  // ---- contacted timeline ----------------------------------------------------------------

  /**
   * The organisations this tab contacted, newest first, from the sharing log.
   */
  renderContacted() {
    const entries = this.page.log.entries().reverse().slice(0, 40);
    this.el("contacted-empty").hidden = entries.length > 0;
    this.el("contacted-list").replaceChildren(...entries.map((entry) => {
      const row = this.make("li", "", `contact contact-${entry.outcome}`);
      const time = new Date(entry.time);
      const head = this.make("div", "", "item-head");
      head.append(this.make("strong", entry.org), this.make("time", Number.isNaN(time.getTime()) ? "" : time.toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})));
      row.append(head, this.make("span", entry.detail, "contact-what"), this.make("span", entry.outcome, `pill pill-${entry.outcome}`));
      return row;
    }));
  }
}

