// The registry's staff Verification desk: profile items patients asked to have verified,
// with the document they uploaded as evidence. Staff sign in with the staff code, then work
// through three steps (steps.js): 1 Applications, 2 Check the evidence, 3 Approve or reject.
// The code stays in this page's memory only (never stored) and is sent only to the registry's
// own API, same origin.
import { Steps } from "../steps.js";

/**
 * The desk section of index.html (#desk).
 */
export class VerificationDesk {
  /** The registry's own API, same origin through the hosting rewrite. */
  static API = "/registry/api";

  /**
   * :param doc: The document.
   * :param fetchFn: fetch, replaceable in tests.
   */
  constructor(doc, fetchFn = null) {
    this.doc = doc;
    this.fetchFn = fetchFn;
    this.code = "";
  }

  /** Wire the sign-in form and the three steps. Does nothing when the page has no desk. */
  start() {
    this.form = this.doc.getElementById("desk-form");
    if (!this.form) {
      return;
    }
    this.list = this.doc.getElementById("desk-list");
    this.status = this.doc.getElementById("desk-status");
    this.selected = null;
    this.form.addEventListener("submit", (event) => {
      event.preventDefault?.();
      this.signIn(this.doc.getElementById("desk-code").value.trim());
    });
    this.doc.getElementById("desk-lock")?.addEventListener("click", () => this.signOut());
    this.doc.getElementById("desk-check-next")?.addEventListener("click", () => this.steps?.done("check", "Evidence checked"));
    this.doc.getElementById("desk-approve")?.addEventListener("click", () => this.decide("approve"));
    this.doc.getElementById("desk-reject")?.addEventListener("click", () => this.decide("reject"));
    this.doc.getElementById("desk-next-item")?.addEventListener("click", () => this.nextItem());
    // The step bar needs a real page; it starts when the staff member signs in.
    this.steps = null;
  }

  /**
   * Tell the rest of the page that registry staff signed in or out: sections.js swaps the tabs
   * and site.js switches the assistant's mode.
   *
   * :param signedIn: True for signed in.
   */
  announce(signedIn) {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: "desk"}}));
    }
  }

  /**
   * Check the staff code by reading the queue, then open the desk.
   *
   * :param code: The staff code the clerk typed.
   */
  async signIn(code) {
    const error = this.doc.getElementById("desk-error");
    if (!code) {
      error.textContent = "Enter the staff code first.";
      return;
    }
    this.code = code;
    error.textContent = "";
    const answer = await this.call("GET", "verification-queue");
    if (!answer.ok) {
      this.code = "";
      error.textContent = answer.reason;
      return;
    }
    this.doc.getElementById("desk-code").value = "";
    this.doc.getElementById("staff-panel").hidden = false;
    this.announce(true);
    if (!this.steps && typeof window !== "undefined") {
      this.steps = Steps.start(this.doc.getElementById("staff-panel"), this.doc);
    }
    this.show(answer.data.items);
  }

  /** Close the desk and forget the code. */
  signOut() {
    this.code = "";
    this.selected = null;
    this.list.replaceChildren();
    this.steps?.reset();
    this.doc.getElementById("staff-panel").hidden = true;
    this.status.textContent = "Signed out.";
    this.announce(false);
  }

  /**
   * Call the staff API.
   *
   * :param method: GET or POST.
   * :param path: The path after /registry/api/staff/.
   * :param body: A JSON body, or undefined.
   * :return: {ok, data} or {ok: false, reason}. Never throws.
   */
  async call(method, path, body = undefined) {
    const init = {method, headers: {accept: "application/json", "x-staff-code": this.code}, credentials: "omit"};
    if (body !== undefined) {
      init.headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    try {
      const response = await (this.fetchFn || fetch)(`${VerificationDesk.API}/staff/${path}`, init);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || data.ok === false) {
        return {ok: false, reason: data && data.reason ? data.reason : `The registry answered ${response.status}.`};
      }
      return {ok: true, data};
    } catch (error) {
      return {ok: false, reason: "The registry's server could not be reached. Try again shortly."};
    }
  }

  /** Read the queue again and show it. */
  async load() {
    this.status.textContent = "Reading the queue…";
    const answer = await this.call("GET", "verification-queue");
    if (!answer.ok) {
      this.status.textContent = answer.reason;
      this.list.replaceChildren();
      return;
    }
    this.show(answer.data.items);
  }

  /**
   * Show the applications as a list to pick from.
   *
   * :param items: The queued items.
   */
  show(items) {
    this.status.textContent = items.length ? `${items.length} item${items.length === 1 ? "" : "s"} waiting for review.` : "Nothing is waiting for review.";
    const rows = items.map((item) => this.row(item));
    this.list.replaceChildren(...(rows.length ? rows : [this.make("li", "Nothing is waiting for review.", "hint")]));
  }

  /**
   * :param tag: A tag.
   * :param text: Its text.
   * :param className: An optional class.
   * :return: The element.
   */
  make(tag, text = "", className = "") {
    const element = this.doc.createElement(tag);
    element.textContent = text;
    if (className) {
      element.className = className;
    }
    return element;
  }

  /**
   * :param item: A queued item with its patient and evidence.
   * :return: The list entry for it: one button that opens the item at step 2.
   */
  row(item) {
    const entry = this.make("li", "", "pick-item");
    const open = this.make("button");
    open.type = "button";
    const main = this.make("span", "", "pick-main");
    main.append(this.make("span", `${item.kind} · ${item.label}`, "who"), this.make("span", `${item.patientName} · ${item.patientId}`, "what"));
    open.append(main, this.make("span", item.evidence ? "Has evidence" : "No evidence", item.evidence ? "s-chip wait" : "s-chip"));
    open.addEventListener("click", () => this.pick(item));
    entry.append(open);
    return entry;
  }

  /**
   * Step 1 done: show the chosen item and its evidence in step 2.
   *
   * :param item: The item the clerk picked.
   */
  pick(item) {
    this.selected = item;
    const detail = this.doc.getElementById("desk-detail");
    const parts = [this.make("h3", `${item.kind} · ${item.label}`, "sub"), this.make("p", `${item.patientName} · ${item.patientId}`, "desk-who")];
    if (item.detail) {
      parts.push(this.make("p", item.detail, "desk-detail"));
    }
    const evidence = this.make("p", "", "desk-evidence");
    if (item.evidence) {
      evidence.append(this.make("span", `Evidence: ${item.evidence.title} (${item.evidence.mime}, ${Math.max(1, Math.round(item.evidence.sizeBytes / 1024))} KB) `));
      const view = this.make("button", "View document", "link-button");
      view.type = "button";
      view.addEventListener("click", () => this.view(item.evidence.id, view));
      evidence.append(view, this.make("code", `sha256 ${item.evidence.sha256.slice(0, 16)}…`, "desk-hash"));
    } else {
      evidence.append(this.make("span", "No evidence document attached."));
    }
    parts.push(evidence);
    detail.replaceChildren(...parts);
    this.doc.getElementById("desk-chosen").textContent = `${item.label} for ${item.patientId}`;
    this.doc.getElementById("desk-note").value = "";
    this.doc.getElementById("desk-result").textContent = "";
    this.doc.getElementById("desk-note-error").textContent = "";
    this.doc.getElementById("desk-next-item").hidden = true;
    this.steps?.reset();
    this.steps?.done("applications", `${item.label} · ${item.patientId}`);
  }

  /**
   * Step 3: verify or reject the chosen item, then reread the queue.
   *
   * :param decision: "approve" or "reject".
   */
  async decide(decision) {
    const item = this.selected;
    const problem = this.doc.getElementById("desk-note-error");
    if (!item) {
      return;
    }
    const text = this.doc.getElementById("desk-note").value.trim();
    problem.textContent = "";
    if (decision === "reject" && !text) {
      problem.textContent = "Say why in the note before rejecting.";
      return;
    }
    const buttons = ["desk-approve", "desk-reject"].map((id) => this.doc.getElementById(id));
    for (const button of buttons) {
      button.disabled = true;
    }
    const answer = await this.call("POST", `verification/${item.id}/${decision}`, text ? {note: text} : {});
    for (const button of buttons) {
      button.disabled = false;
    }
    if (!answer.ok) {
      problem.textContent = answer.reason;
      return;
    }
    const word = decision === "approve" ? "verified" : "rejected";
    this.selected = null;
    await this.load();
    this.status.textContent = `${item.label} (${item.patientId}) ${word}. ${this.status.textContent}`;
    this.doc.getElementById("desk-result").textContent = `${item.label} for ${item.patientId} is ${word}.`;
    this.doc.getElementById("desk-next-item").hidden = false;
    this.steps?.done("decide", `${word[0].toUpperCase()}${word.slice(1)}`, {advance: false});
  }

  /** Back to step 1 for the next application. */
  nextItem() {
    this.doc.getElementById("desk-next-item").hidden = true;
    this.doc.getElementById("desk-result").textContent = "";
    this.doc.getElementById("desk-detail").replaceChildren();
    this.steps?.reset();
  }

  /**
   * Open the evidence document in a new tab.
   *
   * :param id: The document ID.
   * :param button: The button, disabled while loading.
   */
  async view(id, button) {
    button.disabled = true;
    const answer = await this.call("GET", `documents/${id}`);
    button.disabled = false;
    if (!answer.ok) {
      this.status.textContent = answer.reason;
      return;
    }
    const doc = answer.data.document;
    const bytes = Uint8Array.from(atob(doc.dataBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type: doc.mime}));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

}

if (typeof document !== "undefined" && document.getElementById?.("desk-form")) {
  new VerificationDesk(document).start();
}
