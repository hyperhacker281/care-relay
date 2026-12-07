import { LiveCircleStore } from "./circle-store.js";
import { EligibilityRules } from "./eligibility-rules.js";

/**
 * The volunteer's "My invitations" page (volunteer.html): sign in with the volunteer code
 * and manage code, see invitations, answer yes or no. No assistant runs on this page, so
 * the codes never reach an agent. The manage code stays in this page's memory only.
 */
class VolunteerPage {
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    this.volunteerId = "";
    this.manageCode = "";
    doc.getElementById("me-form").addEventListener("submit", this.onLookup.bind(this));
  }

  async onLookup(event) {
    event.preventDefault();
    this.volunteerId = this.doc.getElementById("me-id").value.trim();
    this.manageCode = this.doc.getElementById("me-code").value.trim();
    await this.load();
  }

  async load() {
    const error = this.doc.getElementById("me-error");
    let answer;
    try {
      answer = await this.store.invitations(this.volunteerId, this.manageCode);
    } catch (failure) {
      answer = {ok: false, reason: "The circle's server did not answer. Try again shortly."};
    }
    error.textContent = answer.ok ? "" : answer.reason;
    const box = this.doc.getElementById("me-result");
    box.hidden = !answer.ok;
    if (!answer.ok) {
      return;
    }
    const when = answer.eligibleNow ? "You can give blood today." : `You can give again from ${EligibilityRules.readable(answer.nextEligibleDate)}.`;
    this.doc.getElementById("me-summary").textContent = `${answer.volunteerId} · ${answer.bloodGroup} · ${answer.area}. ${when}`;
    const list = this.doc.getElementById("me-invitations");
    list.replaceChildren();
    if (!answer.invitations.length) {
      list.append(this.el("li", "No invitations yet. We will ask you when the hospital needs your group.", "muted"));
    }
    for (const invitation of answer.invitations) {
      const item = this.el("li", "", `invite status-${invitation.status}`);
      item.append(
        this.el("p", `${invitation.requester} needs ${invitation.units} × ${invitation.bloodGroup} (${invitation.urgency})`, "invite-title"),
        this.el("p", `${invitation.area} · needed by ${new Date(invitation.neededBy).toUTCString().slice(0, 22)} UTC`, "invite-meta"),
        this.el("p", `Status: ${invitation.status}`, "invite-status"),
      );
      if (invitation.status === "invited") {
        const yes = this.el("button", "Yes, I can give");
        const no = this.el("button", "Not this time", "ghost");
        yes.addEventListener("click", this.answer.bind(this, invitation.id, true));
        no.addEventListener("click", this.answer.bind(this, invitation.id, false));
        const row = this.el("p", "", "invite-actions");
        row.append(yes, no);
        item.append(row);
      }
      list.append(item);
    }
  }

  async answer(id, accept) {
    let answer;
    try {
      answer = await this.store.respond(id, this.manageCode, accept);
    } catch (failure) {
      answer = {ok: false, reason: "We could not tell whether your answer arrived. Reload the list to check."};
    }
    this.doc.getElementById("me-note").textContent = answer.ok ? answer.note : answer.reason;
    await this.load();
  }

  el(tag, text = "", className = "") {
    const node = this.doc.createElement(tag);
    node.textContent = text;
    if (className) {
      node.className = className;
    }
    return node;
  }
}

new VolunteerPage(document, LiveCircleStore.create());
