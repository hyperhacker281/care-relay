import { ListCheck } from "./list-check.js";
import { Steps } from "../steps.js";

/**
 * The pharmacy's staff workspace: the sign-in card and the four steps (steps.js):
 * 1 Incoming prescriptions, 2 Check stock, 3 Dispense, 4 Done. The prescription lines are shown
 * exactly as the doctor prescribed them (medicine, strength, form, dosage sentence, quantity).
 * The bill goes to the patient's claim basket; nothing here goes to an insurer.
 *
 * The staff code is checked by the server (GET staff/overview) and kept in this page's memory
 * only. The page tells the rest of the document that staff signed in or out with the
 * "staff-signed-in" and "staff-signed-out" events (sections.js swaps the tabs, site.js switches
 * the assistant's mode). The Shelf tab and the other staff tools are separate sections that
 * only signed-in staff see. This file is the same in all three pharmacies.
 */
export class StaffDesk {
  /** Words for a prescription's status. */
  static STATUS = {received: ["New", "wait"], reserved: ["Reserved", "wait"], dispensed: ["Dispensed", "ok"], expired: ["Expired", "stop"]};

  /**
   * :param page: The running pharmacy page (it has doc, element(), maybe(), byId() and staffCode).
   * :param store: The page's store.
   */
  constructor(page, store) {
    this.page = page;
    this.store = store;
    this.steps = null;
    this.prescriptions = [];
    this.chosen = null;
    this.stockLines = [];
  }

  /**
   * Wire the sign-in form and the steps.
   *
   * :return: This desk.
   */
  start() {
    const page = this.page;
    const form = page.maybe("staff-form");
    if (!form) {
      return this;
    }
    form.addEventListener("submit", this.onSignIn.bind(this));
    this.on("staff-lock", () => this.signOut());
    this.on("staff-refresh", () => this.reload());
    this.on("stock-next", () => this.steps?.done("stock", this.stockSummary()));
    this.on("rx-next", () => this.next());
    page.afterDispense = this.afterDispense.bind(this);
    return this;
  }

  /**
   * :param id: An element id.
   * :param handler: A click handler.
   */
  on(id, handler) {
    this.page.maybe(id)?.addEventListener("click", handler);
  }

  /**
   * Check the staff code by reading the overview, then open the workspace.
   *
   * :param event: The submit event.
   */
  async onSignIn(event) {
    event.preventDefault();
    const page = this.page;
    const code = page.byId("staff-code").value.trim();
    const error = page.byId("staff-error");
    if (!code) {
      error.textContent = "Enter the staff code first.";
      return;
    }
    const answer = await this.overview(code);
    if (!answer.ok) {
      error.textContent = answer.reason;
      return;
    }
    error.textContent = "";
    page.byId("staff-code").value = "";
    page.staffCode = code;
    page.byId("staff-panel").hidden = false;
    page.byId("staff-message").textContent = "Signed in as pharmacy staff.";
    page.announce(true);
    if (!this.steps && typeof window !== "undefined") {
      this.steps = Steps.start(page.byId("staff-panel"), page.doc);
    }
    this.prescriptions = answer.prescriptions;
    this.renderIncoming();
  }

  /** Close the workspace and forget the code. */
  signOut() {
    const page = this.page;
    page.staffCode = "";
    this.chosen = null;
    this.prescriptions = [];
    this.steps?.reset();
    page.byId("rx-list").replaceChildren();
    page.byId("staff-result").textContent = "";
    page.byId("staff-panel").hidden = true;
    page.announce(false);
  }

  /**
   * :param code: The staff code.
   * :return: The server's overview, or {ok: false, reason} when it cannot be reached.
   */
  async overview(code) {
    try {
      return await this.store.staffOverview(code);
    } catch (failure) {
      return {ok: false, reason: "The pharmacy's server did not answer. Try again shortly."};
    }
  }

  /** Read the overview again and show the list. */
  async reload() {
    const answer = await this.overview(this.page.staffCode);
    if (answer.ok) {
      this.prescriptions = answer.prescriptions;
      this.renderIncoming();
    } else {
      this.page.byId("staff-result").textContent = answer.reason;
    }
  }

  /** Step 1: the prescriptions as a list to pick from, the ones to do first. */
  renderIncoming() {
    const page = this.page;
    const rank = {received: 0, reserved: 0, dispensed: 1, expired: 2};
    const sorted = [...this.prescriptions].sort((a, b) => (rank[a.status] ?? 1) - (rank[b.status] ?? 1));
    const items = sorted.map((rx) => {
      const item = page.element("li", "", "pick-item");
      const open = page.element("button");
      open.setAttribute("type", "button");
      const main = page.element("span", "", "pick-main");
      main.append(
        page.element("span", `${rx.rxCode} · ${rx.patientId}`, "who"),
        page.element("span", `${rx.medicines.map((medicine) => medicine.name).join(", ")} · from ${rx.prescriber}`, "what"),
      );
      const [word, tone] = StaffDesk.STATUS[rx.status] || [rx.status, ""];
      open.append(main, page.element("span", word, `s-chip ${tone}`));
      open.addEventListener("click", () => this.pick(rx));
      item.append(open);
      if (rx.status !== "dispensed") {
        const del = page.element("button", "Delete", "link-btn");
        del.setAttribute("type", "button");
        del.setAttribute("aria-label", `Delete prescription ${rx.rxCode}`);
        del.addEventListener("click", () => this.remove(rx, del));
        item.append(del);
      }
      return item;
    });
    page.byId("rx-list").replaceChildren(...(items.length ? items : [page.element("li", "No prescriptions yet. Doctors send them here from their clinic.", "hint")]));
  }

  /**
   * Delete a prescription that was sent here by mistake or cannot be filled. The first click
   * asks again on the button itself; the second deletes it.
   *
   * :param rx: The prescription.
   * :param button: Its Delete button.
   */
  async remove(rx, button) {
    if (button.dataset.sure !== "yes") {
      button.dataset.sure = "yes";
      button.textContent = "Really delete?";
      return;
    }
    button.disabled = true;
    let answer;
    try {
      answer = await this.store.removePrescription(rx.rxCode, this.page.staffCode);
    } catch (failure) {
      answer = {ok: false, reason: "The pharmacy's server did not answer. Try again shortly."};
    }
    this.page.byId("staff-result").textContent = answer.ok ? `${rx.rxCode} was deleted.` : (answer.reason || "Could not delete it.");
    if (this.chosen === rx) {
      this.next();
    }
    await this.reload();
  }

  /**
   * :param list: A <ul> element.
   * :param rx: A prescription from the overview.
   */
  renderLines(list, rx) {
    const page = this.page;
    list.replaceChildren(...rx.medicines.map((medicine) => {
      const item = page.element("li");
      item.append(
        page.element("strong", [medicine.name, medicine.strength, medicine.form].filter(Boolean).join(" ")),
        page.element("span", medicine.dosageText || "No dosage sentence", "dose"),
        page.element("span", `Quantity: ${medicine.quantity}`, "qty"),
      );
      return item;
    }));
  }

  /**
   * Step 1 done: show the prescription lines and check the shelf for them.
   *
   * :param rx: The prescription the pharmacist picked.
   */
  pick(rx) {
    const page = this.page;
    this.chosen = rx;
    page.byId("rx-title").textContent = `${rx.rxCode} · ${rx.patientId} · prescribed by ${rx.prescriber}, valid until ${rx.validUntil}`;
    this.renderLines(page.byId("rx-lines"), rx);
    this.renderLines(page.byId("dispense-lines"), rx);
    page.byId("staff-rx").value = rx.rxCode;
    page.byId("staff-result").textContent = "";
    const open = rx.status === "received" || rx.status === "reserved";
    page.byId("stock-next").disabled = !open;
    page.byId("dispense-submit").disabled = !open;
    page.byId("stock-state").textContent = open ? "" : rx.status === "dispensed" ? "This prescription has already been dispensed." : "This prescription has expired.";
    page.byId("stock-check").replaceChildren(page.element("li", "Checking the shelf…", "hint"));
    this.steps?.reset();
    this.steps?.done("incoming", `${rx.rxCode} · ${rx.patientId}`);
    this.checkStock(rx);
  }

  /**
   * Step 2: ask the shelf about every line.
   *
   * :param rx: The chosen prescription.
   */
  async checkStock(rx) {
    const page = this.page;
    const answer = await ListCheck.run({items: rx.medicines.map((medicine) => ({name: medicine.name, ...(medicine.strength ? {strength: medicine.strength} : {}), qty: Math.max(1, Number(medicine.quantity) || 1)}))});
    if (this.chosen !== rx) {
      return;
    }
    const rows = Array.isArray(answer.items) ? answer.items : [];
    if (!rows.length) {
      page.byId("stock-check").replaceChildren(page.element("li", answer.reason || "The shelf could not be checked. Dispensing checks it again.", "hint"));
      this.stockLines = [];
      return;
    }
    this.stockLines = rows;
    page.byId("stock-check").replaceChildren(...rows.map((row, index) => {
      const item = page.element("li");
      const word = !row.known ? "Not stocked here" : row.inStock ? (row.band === "low" ? "In stock, low" : "In stock") : "Not enough on the shelf";
      item.append(
        page.element("strong", row.product || `${row.name} ${row.strength || ""}`.trim()),
        page.element("span", word, `s-chip ${row.inStock ? "ok" : "stop"}`),
        page.element("span", row.inStock ? `${row.price || ""}` : (row.alternative ? `Other strength on the shelf: ${row.alternative.product}. Only the prescriber can agree to a change.` : (row.restockDate ? `Back on ${row.restockDate}` : "")), "qty"),
      );
      return item;
    }));
    const short = rows.filter((row) => !row.inStock).length;
    if (short && (rx.status === "received" || rx.status === "reserved")) {
      page.byId("stock-state").textContent = `${short} of ${rows.length} medicines cannot be filled from the shelf now. Dispensing will be refused.`;
    }
  }

  /** :return: A short summary of the stock check. */
  stockSummary() {
    const rows = this.stockLines;
    if (!rows.length) {
      return "Shelf checked";
    }
    const ready = rows.filter((row) => row.inStock).length;
    return `${ready} of ${rows.length} on the shelf`;
  }

  /**
   * The page dispensed the prescription: step 3 is done and the Done step opens.
   *
   * :param answer: The server's answer.
   */
  async afterDispense(answer) {
    const page = this.page;
    page.byId("done-summary").textContent = page.byId("staff-result").textContent;
    this.steps?.done("dispense", answer.invoice ? `Bill ${answer.invoice.code}` : "Dispensed");
    await this.reload();
  }

  /** Back to step 1 for the next prescription. */
  next() {
    this.chosen = null;
    this.page.byId("staff-result").textContent = "";
    this.page.byId("done-summary").textContent = "";
    this.steps?.reset();
  }
}
