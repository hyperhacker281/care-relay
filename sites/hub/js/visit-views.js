// Renders the hub's Visits tab: one card per visit with the doctor or place, the date, a one-line
// progress (Booked, Seen, Tests, Medicines, Bill), ONE button for the next step and the details
// folded away. A finished visit offers "Add to claim", or says "Sent". The grouping lives in
// visits.js; the page's buttons call the same HubPage methods the assistant's actions use.
import { Visits } from "./visits.js";

/**
 * The Visits tab of one HubPage.
 */
export class VisitViews {
  /** Direct-service kinds, in the words the list shows. */
  static KINDS = {lab: "Lab test", pharmacy: "Pharmacy", stay: "Hospital", bill: "Bill"};

  /** Completed visits shown before the rest fold into "Earlier visits". */
  static RECENT = 3;

  /**
   * :param page: The HubPage.
   */
  constructor(page) {
    this.page = page;
    // Visit IDs the patient opened, so a refresh does not fold them shut.
    this.opened = new Set();
    // Basket item ID -> the visit it belongs to, for the claims list.
    this.byBill = new Map();
    // {visitId, title, date, itemIds} while Claims marks one visit's bills.
    this.focus = null;
  }

  /** :return: The element with this id. */
  el(id) {
    return document.getElementById(id);
  }

  /** Make an element (HubPage.make). */
  make(tag, text = "", className = "") {
    return this.page.constructor.make(tag, text, className);
  }

  /** Nothing to wire: the visit buttons are made with their cards. */
  mount() {}

  /**
   * :param care: The care summary.
   * :param patientId: One person, or null for everyone.
   * :return: The visits and direct services, with the Contacted entries and chat questions in place.
   */
  build(care, patientId) {
    const page = this.page;
    const result = Visits.build({
      care: care, basket: page.profileApi.basketData, records: page.profileApi.records, subject: page.profileApi.subject,
      patientId: patientId, now: Date.now(),
    });
    const self = page.api.patient();
    const turns = self ? page.chat.turns(self.id) : [];
    Visits.attachContacts(result.visits, Visits.contactRows(page.log.entries(), turns));
    return result;
  }

  /**
   * :param care: The care summary, null when signed out, or undefined for the one read last.
   * :return: The visits of the person shown (for Home's next step), or [].
   */
  visitsFor(care) {
    return care ? this.build(care, this.page.who === "all" ? null : this.page.who).visits : [];
  }

  /**
   * Show the Visits tab for the chosen person.
   *
   * :param care: The care summary, or null when signed out.
   */
  render(care) {
    const current = this.el("current-visits");
    const past = this.el("past-visits");
    const older = this.el("past-older");
    const list = this.el("direct-list");
    this.byBill = new Map();
    if (!care) {
      current.replaceChildren(this.make("p", "Sign in to see your visits.", "empty"));
      past.replaceChildren();
      older.replaceChildren();
      this.el("past-block").hidden = true;
      this.el("past-more").hidden = true;
      this.el("direct-fold").hidden = true;
      return;
    }
    const result = this.build(care, this.page.who === "all" ? null : this.page.who);
    // The assistant reads the same visits through website_get_my_care.
    care.visits = Visits.compact(this.build(care, null), care);
    for (const visit of result.visits) {
      for (const bill of visit.bills) {
        this.byBill.set(bill.id, visit);
      }
    }
    const open = result.visits.filter((v) => ["upcoming", "in_progress", "ready"].includes(v.status));
    open.sort((a, b) => (a.status === "upcoming") - (b.status === "upcoming") || (a.status === "upcoming" ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
    const closed = result.visits.filter((v) => !open.includes(v));
    current.replaceChildren(...(open.length ? open.map((v) => this.card(v, care)) : [this.make("p", "No visit yet. Ask the assistant to book one, or use Home.", "empty")]));
    past.replaceChildren(...closed.slice(0, VisitViews.RECENT).map((v) => this.card(v, care)));
    older.replaceChildren(...closed.slice(VisitViews.RECENT).map((v) => this.card(v, care)));
    this.el("past-block").hidden = closed.length === 0;
    this.el("past-more").hidden = closed.length <= VisitViews.RECENT;
    this.el("past-more-summary").textContent = `Earlier visits (${Math.max(0, closed.length - VisitViews.RECENT)})`;
    this.el("direct-fold").hidden = result.direct.length === 0;
    this.el("direct-summary").textContent = `Booked without a visit (${result.direct.length})`;
    list.replaceChildren(...result.direct.map((d) => this.directRow(d, care)));
  }

  /**
   * One visit as a card: title, date line, progress, the one button, details folded.
   *
   * :param visit: A visit from Visits.build.
   * :param care: The care summary (names the person when there are dependants).
   * :return: The element.
   */
  card(visit, care) {
    const who = care.dependants.length ? ` · ${this.page.constructor.personName(care, visit.patient)}` : "";
    const line = [visit.date, visit.time, visit.where].filter(Boolean).join(" · ") + who;
    const card = this.make("article", "", `visit card visit-${visit.status.replace(/_/g, "-")}`);
    const head = this.make("header", "", "visit-head");
    const text = this.make("div", "", "visit-title");
    text.append(this.make("h3", visit.title), this.make("p", line, "hint"));
    const chip = visit.status === "sent" ? "Sent" : visit.statusLabel;
    head.append(text, this.make("span", chip, `pill pill-visit-${visit.status.replace(/_/g, "-")}`));
    card.append(head, this.progress(visit));
    const next = Visits.primary(visit);
    card.append(this.make("p", next.text, "visit-next"));
    if (next.action) {
      const actions = this.make("div", "", "visit-actions");
      actions.append(this.page.constructor.button(next.action.label, (event) => this.run(next.action, visit, event && event.target)));
      card.append(actions);
    }
    const more = this.make("details", "", "more visit-more");
    more.open = this.opened.has(visit.id);
    more.addEventListener("toggle", () => (more.open ? this.opened.add(visit.id) : this.opened.delete(visit.id)));
    more.append(this.make("summary", "Details"), ...this.body(visit));
    card.append(more);
    return card;
  }

  /**
   * :param visit: A visit.
   * :return: The one-line progress, as a list.
   */
  progress(visit) {
    const list = this.make("ol", "", "progress");
    list.setAttribute("aria-label", "Progress of this visit");
    for (const stage of Visits.progress(visit)) {
      const item = this.make("li", stage.label, `pstage pstage-${stage.state}`);
      if (stage.state === "now") {
        item.setAttribute("aria-current", "step");
      }
      list.append(item);
    }
    return list;
  }

  /**
   * Do what a visit's button says.
   *
   * :param action: The action from Visits.primary.
   * :param visit: The visit.
   * :param button: The button pressed.
   */
  async run(action, visit, button) {
    const page = this.page;
    if (action.type === "claim-visit") {
      await page.openBasketForVisit(visit);
    } else if (action.type === "find-medicine") {
      page.home.findMedicine({rxCode: action.rxCode});
    } else if (action.type === "reserve") {
      await page.runFlow("reserve_at_pharmacy", {pharmacy: action.pharmacy, rxCode: action.rxCode, mode: "collect"}, button || {});
    } else if (action.type === "ask") {
      page.askAssistant(action.ask);
    }
  }

  /**
   * :param visit: A visit.
   * :return: Its checklist, bills line and Contacted entries.
   */
  body(visit) {
    const nodes = [];
    const checks = this.make("ul", "", "checklist");
    for (const step of visit.steps) {
      const row = this.make("li", "", `check ${step.done ? "check-done" : "check-open"}`);
      const mark = this.make("span", step.done ? "✓" : "○", "check-mark");
      mark.setAttribute("aria-label", step.done ? "Done" : "Still to do");
      row.append(mark, this.make("span", step.label, "check-label"), this.make("span", step.detail, "check-detail"));
      checks.append(row);
    }
    nodes.push(checks);
    if (visit.bills.length) {
      nodes.push(this.make("p", `Bills: ${visit.bills.map((b) => `${b.description} ${b.amount || ""} (${b.status})`.replace(/\s+/g, " ")).join("; ")}`, "visit-bills hint"));
    }
    if (visit.contacts.length) {
      const more = this.make("details", "", "more visit-contacts");
      more.append(this.make("summary", `Contacted and asked (${visit.contacts.length})`));
      const list = this.make("ol", "", "contacted-list");
      for (const entry of visit.contacts) {
        const time = new Date(entry.time);
        const row = this.make("li", "", `contact${entry.outcome ? ` contact-${entry.outcome}` : ""}`);
        const head = this.make("div", "", "item-head");
        head.append(this.make("strong", entry.org), this.make("time", Number.isNaN(time.getTime()) ? "" : time.toLocaleString([], {day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"})));
        row.append(head, this.make("span", entry.what, "contact-what"));
        if (entry.outcome) {
          row.append(this.make("span", entry.outcome, `pill pill-${entry.outcome}`));
        }
        list.append(row);
      }
      more.append(list);
      nodes.push(more);
    }
    return nodes;
  }

  /**
   * :param row: A direct service.
   * :param care: The care summary.
   * :return: Its list item.
   */
  directRow(row, care) {
    const item = this.make("li", "", "direct");
    const head = this.make("div", "", "item-head");
    head.append(this.make("span", VisitViews.KINDS[row.kind] || row.kind, "item-kind"), this.make("strong", row.label), this.page.constructor.badge(row.org));
    if (row.status) {
      head.append(this.make("span", row.status, `pill pill-${String(row.status).replace(/[^a-z]/gi, "-").toLowerCase()}`));
    }
    item.append(head);
    const who = care.dependants.length ? ` · ${this.page.constructor.personName(care, row.patient)}` : "";
    const detail = [row.date, row.detail].filter(Boolean).join(" · ") + who;
    if (detail) {
      item.append(this.make("p", detail, "item-detail"));
    }
    if (row.bills && row.bills.length) {
      item.append(this.make("p", `Bill: ${row.bills.map((b) => `${b.description} ${b.amount || ""} (${b.status})`.replace(/\s+/g, " ")).join("; ")}`, "item-note"));
    }
    return item;
  }

  /**
   * Go to Claims, step 1, with one visit's bills ticked and marked.
   *
   * :param visit: A visit that is ready for a claim.
   */
  async openBasket(visit) {
    this.focus = {visitId: visit.id, title: visit.title, date: visit.date, itemIds: visit.readyItemIds};
    const b = this.page.profileApi.basketData;
    for (const id of visit.readyItemIds) {
      const item = b ? b.items.find((i) => i.id === id) : null;
      if (item && !item.include) {
        await this.page.setBasketItem({itemId: id, include: true});
      }
    }
    this.page.views.setClaimStep(1);
    this.page.show("basket");
    this.page.views.renderBasket();
  }

  /** Stop marking one visit's bills in Claims. */
  clearFocus() {
    this.focus = null;
    this.page.views.renderBasket();
  }

  /**
   * :param itemId: A basket item ID.
   * :return: The visit the item belongs to, or undefined.
   */
  visitOf(itemId) {
    return this.byBill.get(itemId);
  }
}
