import { Steps } from "../steps.js";

/**
 * The circle's staff workspace on the home page, a three-step flow (steps.js):
 * 1 Open requests (calls from the hospital), 2 Match volunteers (the board of donors ready now,
 * counts only), 3 Invite (who was invited, how they answered, by volunteer code). Contacts are
 * never shown. Needs the staff code (X-Staff-Code), which stays in this object and is never stored.
 * It tells the page that staff signed in or out with the "staff-signed-in" and "staff-signed-out"
 * events, so sections.js swaps the tabs and site.js switches the assistant's mode.
 */
export class StaffDesk {
  /**
   * :param doc: The page's document.
   * :param store: The circle's store (LiveCircleStore).
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    this.code = "";
    this.requests = [];
    this.chosen = null;
    this.steps = null;
  }

  /** Wire the sign-in form and the steps. Does nothing when the page has no staff form. */
  start() {
    const form = this.doc.getElementById("staff-form");
    if (!form) {
      return this;
    }
    form.addEventListener("submit", this.onSignIn.bind(this));
    this.on("staff-lock", () => this.signOut());
    this.on("match-next", () => this.steps?.done("match", this.matchSummary()));
    this.on("invite-simulate", () => this.simulate());
    this.on("invite-done", () => this.again());
    this.on("staff-reset", () => this.onReset());
    return this;
  }

  /**
   * :param id: An element id.
   * :param handler: A click handler.
   */
  on(id, handler) {
    this.doc.getElementById(id)?.addEventListener("click", handler);
  }

  /**
   * Check the staff code by reading the requests, then open the workspace.
   *
   * :param event: The submit event.
   */
  async onSignIn(event) {
    event.preventDefault();
    const code = this.doc.getElementById("staff-code").value.trim();
    const error = this.doc.getElementById("staff-error");
    if (!code) {
      error.textContent = "Enter the staff code first.";
      return;
    }
    const answer = await this.fetchRequests(code);
    if (!answer.ok) {
      error.textContent = answer.reason;
      return;
    }
    error.textContent = "";
    this.code = code;
    this.doc.getElementById("staff-code").value = "";
    this.doc.getElementById("staff-panel").hidden = false;
    this.doc.getElementById("staff-message").textContent = "Signed in as circle staff.";
    this.announce(true);
    if (!this.steps && typeof window !== "undefined") {
      this.steps = Steps.start(this.doc.getElementById("staff-panel"), this.doc);
    }
    this.requests = answer.requests;
    this.renderRequests();
  }

  /** Close the workspace and forget the code. */
  signOut() {
    this.code = "";
    this.chosen = null;
    this.requests = [];
    this.steps?.reset();
    this.doc.getElementById("staff-requests").replaceChildren();
    this.doc.getElementById("staff-panel").hidden = true;
    this.announce(false);
  }

  /**
   * :param signedIn: True for signed in.
   */
  announce(signedIn) {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: "staff"}}));
    }
  }

  /**
   * :param code: The staff code.
   * :return: The server's answer, or {ok: false, reason} when it cannot be reached.
   */
  async fetchRequests(code) {
    try {
      return await this.store.staffRequests(code);
    } catch (failure) {
      return {ok: false, reason: "The circle's server did not answer. Try again shortly."};
    }
  }

  /** Read the requests again and show them. */
  async reload() {
    const answer = await this.fetchRequests(this.code);
    if (answer.ok) {
      this.requests = answer.requests;
      this.renderRequests();
    } else {
      this.doc.getElementById("invite-error").textContent = answer.reason;
    }
  }

  /** Step 1: the requests as a list to pick from. */
  renderRequests() {
    const list = this.doc.getElementById("staff-requests");
    const items = this.requests.map((request) => {
      const item = this.el("li", "", "pick-item");
      const open = this.el("button");
      open.type = "button";
      const main = this.el("span", "", "pick-main");
      main.append(
        this.el("span", `${request.requestRef} · ${request.units} × ${request.bloodGroup}`, "who"),
        this.el("span", `${request.requester} · ${request.area} · needed by ${request.neededBy}`, "what"),
      );
      const pending = request.counts.pending;
      open.append(main, this.el("span", `${request.urgency}`, request.urgency === "emergency" ? "s-chip stop" : request.urgency === "urgent" ? "s-chip wait" : "s-chip"));
      open.addEventListener("click", () => this.pick(request));
      item.append(open);
      return item;
    });
    list.replaceChildren(...(items.length ? items : [this.el("li", "No requests yet. They arrive signed from Alderbrook General Hospital.", "hint")]));
  }

  /**
   * Step 1 done: the chosen request leads to the match step.
   *
   * :param request: The request the coordinator picked.
   */
  pick(request) {
    this.chosen = request;
    this.doc.getElementById("match-chosen").textContent = `${request.requestRef}: ${request.units} × ${request.bloodGroup}${request.alsoAccept.length ? ` (also ${request.alsoAccept.join(", ")})` : ""}, ${request.area}, needed by ${request.neededBy}.`;
    this.renderInvite();
    this.steps?.reset();
    this.steps?.done("requests", `${request.requestRef} · ${request.units} × ${request.bloodGroup}`);
  }

  /** :return: A summary of the match step. */
  matchSummary() {
    const total = this.doc.getElementById("ready-total").textContent;
    return `${total} ready today`;
  }

  /** Step 3: counts and the answers by volunteer code. */
  renderInvite() {
    const request = this.chosen;
    const c = request.counts;
    const parts = [
      this.el("h3", `${request.requestRef} · ${request.units} × ${request.bloodGroup}`, "sub"),
      this.el("p", `${c.invited} invited · ${c.pending} waiting · ${c.accepted} yes · ${c.declined} no · ${c.expired} expired`),
    ];
    const replies = this.el("ul", "", "replies");
    for (const reply of request.replies) {
      replies.append(this.el("li", `${reply.volunteerId}: ${reply.status}${reply.releasedTo ? ` · contact released to ${reply.releasedTo}` : ""}`, `status-${reply.status}`));
    }
    parts.push(replies);
    this.doc.getElementById("invite-detail").replaceChildren(...parts);
    this.doc.getElementById("invite-simulate").hidden = !c.pending;
    this.doc.getElementById("invite-error").textContent = "";
  }

  /** Demo: let the invited volunteers answer, then read the request again. */
  async simulate() {
    const request = this.chosen;
    if (!request) {
      return;
    }
    let answer;
    try {
      answer = await this.store.simulateReplies(request.requestRef, this.code);
    } catch (failure) {
      answer = {ok: false, reason: "The circle's server did not answer."};
    }
    this.doc.getElementById("invite-error").textContent = answer.ok ? "" : answer.reason;
    await this.reload();
    this.chosen = this.requests.find((candidate) => candidate.requestRef === request.requestRef) || request;
    this.renderInvite();
  }

  /** Back to step 1 for the next request. */
  async again() {
    this.steps?.done("invite", "Invitations out", {advance: false});
    this.chosen = null;
    await this.reload();
    this.steps?.reset();
  }

  /** Reset the demo data, after the coordinator confirms. */
  async onReset() {
    const status = this.doc.getElementById("staff-reset-status");
    if (typeof confirm === "function" && !confirm("Reset the demo data? Every request, invitation, reply and new volunteer is removed, and the seed volunteers and sessions come back.")) {
      return;
    }
    let answer;
    try {
      answer = await this.store.resetDemo(this.code);
    } catch (failure) {
      answer = {ok: false, reason: "The circle's server did not answer. Try again shortly."};
    }
    status.textContent = answer.ok ? `Demo data reset: ${answer.volunteers} seed volunteers and ${answer.sessions} sessions are back, and requests are cleared.` : answer.reason;
    if (answer.ok) {
      this.chosen = null;
      await this.reload();
      this.steps?.reset();
    }
  }

  /**
   * :param tag: A tag.
   * :param text: Its text.
   * :param className: An optional class.
   * :return: The element.
   */
  el(tag, text = "", className = "") {
    const node = this.doc.createElement(tag);
    node.textContent = text;
    if (className) {
      node.className = className;
    }
    return node;
  }
}
