import { LabData } from "./lab-data.js";
import { ThreadsPanel } from "./provider-threads.js";

/**
 * :param make: The page's element(tag, text, className).
 * :param columns: The table's column count.
 * :param text: What to say when there are no rows.
 * :param rows: The rows.
 * :return: The rows, or one row with a single cell spanning every column.
 */
function orEmpty(make, columns, text, rows) {
  if (rows.length) {
    return rows;
  }
  const row = make("tr");
  const cell = make("td", text, "empty");
  cell.setAttribute("colspan", String(columns));
  row.append(cell);
  return [row];
}


/**
 * The staff view: incoming orders, collections, result entry and the bills log.
 *
 * It talks only to the lab's server, with the staff code the visitor typed (kept in this
 * object, never stored). Nothing here is an assistant action: patients' orders and
 * results never reach an agent.
 */
export class StaffView {
  /** The demo staff code the page shows. The server's STAFF_CODE must match it. */
  static DEMO_CODE = "alderbrook-staff-demo";

  /**
   * :param page: The LabPage, for its document helpers.
   * :param store: The lab store.
   */
  constructor(page, store) {
    this.page = page;
    this.store = store;
    this.code = null;
    this.overview = null;
    // The inputs of the result form, by analyte key.
    this.inputs = new Map();
  }

  /**
   * Connect the staff forms.
   */
  start() {
    this.page.byId("staff-demo-code").textContent = StaffView.DEMO_CODE;
    this.page.byId("staff-form").addEventListener("submit", this.onUnlock.bind(this));
    this.page.byId("staff-lock").addEventListener("click", this.lock.bind(this));
    this.page.byId("staff-refresh").addEventListener("click", this.refresh.bind(this));
    this.page.byId("staff-reset").addEventListener("click", this.onReset.bind(this));
    this.threads = new ThreadsPanel(this.page.doc, (method, path, body) => this.code ? this.store.staff(method, path, body, this.code) : null);
    this.threads.start();
    this.page.byId("result-order").addEventListener("change", this.fillTests.bind(this));
    this.page.byId("result-test").addEventListener("change", this.fillFields.bind(this));
    this.page.byId("result-form").addEventListener("submit", this.onResult.bind(this));
  }

  /**
   * Handle the staff code form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the view shows or the error does.
   */
  async onUnlock(event) {
    event.preventDefault();
    const code = this.page.byId("staff-code").value.trim();
    const answer = await this.store.staff("GET", "staff/overview", undefined, code);
    if (!answer.ok) {
      this.page.byId("staff-error").textContent = answer.reason;
      return;
    }
    this.code = code;
    this.page.byId("staff-error").textContent = "";
    this.page.byId("staff-code").value = "";
    this.page.byId("staff-panel").hidden = false;
    this.page.byId("staff-form").hidden = true;
    this.show(answer);
    this.page.announce(true);
    if (this.desk) {
      await this.desk.load();
    }
  }

  /**
   * Forget the staff code and hide the staff data.
   */
  lock() {
    this.code = null;
    this.overview = null;
    this.page.byId("staff-panel").hidden = true;
    this.page.byId("staff-form").hidden = false;
    if (this.desk) {
      this.desk.hide();
    }
    for (const id of ["staff-orders", "staff-bookings", "staff-claims", "result-fields"]) {
      this.page.byId(id).replaceChildren();
    }
    this.page.announce(false);
  }

  /**
   * Read the overview again.
   *
   * :return: A promise that settles once it shows.
   */
  async refresh() {
    if (!this.code) {
      return;
    }
    const answer = await this.store.staff("GET", "staff/overview", undefined, this.code);
    if (!answer.ok) {
      this.page.byId("staff-message").textContent = answer.reason;
      return;
    }
    this.show(answer);
    if (this.desk) {
      await this.desk.load();
    }
  }

  /**
   * Reset the demo data: the server re-seeds this site's orders, bookings, reports and
   * claims log in one transaction. Staff only; the assistant has no such action. A first
   * click asks for a second one, so a slip does not wipe the demo.
   *
   * :return: A promise that settles once the view shows the seeded data.
   */
  async onReset() {
    const button = this.page.byId("staff-reset");
    if (!this.code) {
      return;
    }
    if (button.dataset.armed !== "yes") {
      button.dataset.armed = "yes";
      button.textContent = "Click again to reset";
      this.page.byId("staff-message").textContent = "This puts every order, booking, report and claim back to the demo's start.";
      return;
    }
    button.dataset.armed = "";
    button.textContent = "Reset demo data";
    const answer = await this.store.staff("POST", "staff/reset-demo", {}, this.code);
    if (!answer.ok) {
      this.page.byId("staff-message").textContent = answer.reason;
      return;
    }
    this.page.byId("result-confirmation").hidden = true;
    this.page.byId("staff-message").textContent = `Demo data reset: ${answer.reset.orders} orders, ${answer.reset.bookings} bookings, ${answer.reset.claims} claims.`;
    this.show(answer);
  }

  /**
   * Show the orders, collections and claims.
   *
   * :param overview: The server's answer.
   */
  show(overview) {
    this.overview = overview;
    const el = this.page.element.bind(this.page);
    this.page.byId("staff-orders").replaceChildren(...orEmpty(el, 6, "No orders yet. Orders arrive from a doctor; load demo data from the CareRelay hub to see an example.", overview.orders.map((order) => {
      const row = el("tr");
      row.append(
        el("td", order.code, "mono"),
        el("td", order.patientId, "mono"),
        el("td", order.tests.map((test) => `${test.code} · ${test.status}`).join("\n")),
        el("td", order.sender),
        el("td", order.note || "—"),
        el("td", order.receivedAt.slice(0, 16).replace("T", " ")),
      );
      return row;
    })));
    this.page.byId("staff-bookings").replaceChildren(...orEmpty(el, 7, "No visits booked yet.", overview.bookings.map((booking) => {
      const row = el("tr");
      const action = el("td");
      if (booking.status === "booked") {
        const button = el("button", "Mark collected", "small");
        button.type = "button";
        button.addEventListener("click", this.collect.bind(this, booking.id));
        action.append(button);
      } else {
        action.textContent = booking.status;
      }
      row.append(
        el("td", booking.id, "mono"),
        el("td", booking.orderCode, "mono"),
        el("td", booking.patientId, "mono"),
        el("td", booking.tests.join(", ")),
        el("td", `${booking.dateLabel} ${booking.time}–${booking.end}`),
        el("td", booking.where),
        action,
      );
      return row;
    })));
    this.page.byId("staff-claims").replaceChildren(...orEmpty(el, 7, "No bills yet.", overview.claims.map((claim) => {
      const row = el("tr");
      row.append(
        el("td", claim.code, "mono"),
        el("td", claim.patientId, "mono"),
        el("td", claim.serviceCode, "mono"),
        el("td", claim.amount),
        el("td", claim.status, `status status-${claim.status}`),
        el("td", String(claim.attempts)),
        el("td", claim.lastError || claim.reason || (claim.sentAt ? `sent ${claim.sentAt.slice(0, 16).replace("T", " ")}` : "—")),
      );
      return row;
    })));
    const ready = overview.orders.filter((order) => order.tests.some((test) => test.status === "collected"));
    const select = this.page.byId("result-order");
    select.replaceChildren(...ready.map((order) => new Option(`${order.code} (${order.patientId})`, order.code)));
    select.value = ready.length ? ready[0].code : "";
    this.page.byId("result-empty").hidden = ready.length > 0;
    this.fillTests();
  }

  /**
   * Mark a booking's samples as collected.
   *
   * :param id: The booking id.
   * :return: A promise that settles once the view shows the change.
   */
  async collect(id) {
    const answer = await this.store.staff("POST", `bookings/${encodeURIComponent(id)}/collected`, {}, this.code);
    this.page.byId("staff-message").textContent = answer.ok ? `Booking ${id}: samples collected.` : answer.reason;
    await this.refresh();
  }

  /**
   * Offer the collected tests of the chosen order.
   */
  fillTests() {
    const order = (this.overview?.orders || []).find((entry) => entry.code === this.page.byId("result-order").value);
    const tests = order ? order.tests.filter((test) => test.status === "collected") : [];
    const select = this.page.byId("result-test");
    select.replaceChildren(...tests.map((test) => new Option(`${test.name} (${test.code})`, test.code)));
    select.value = tests.length ? tests[0].code : "";
    this.fillFields();
  }

  /**
   * Make one input per measured value of the chosen test, with its unit and range.
   */
  fillFields() {
    const test = LabData.TESTS[this.page.byId("result-test").value];
    this.inputs = new Map();
    const fields = [];
    for (const analyte of test ? test.analytes : []) {
      const label = this.page.element("label", analyte.text ? analyte.label : `${analyte.label} (${analyte.unit})`);
      const input = this.page.element(analyte.text ? "textarea" : "input");
      input.name = analyte.key;
      input.required = true;
      if (!analyte.text) {
        input.type = "number";
        input.step = "any";
        input.setAttribute("inputmode", "decimal");
      } else {
        input.setAttribute("maxlength", "600");
      }
      label.append(input);
      this.inputs.set(analyte.key, {input: input, text: Boolean(analyte.text)});
      fields.push(label);
    }
    this.page.byId("result-fields").replaceChildren(...fields);
  }

  /**
   * Release a result for an older order: the server writes the report and records in the bills
   * log why nothing goes to the insurer (bills reach the patient's claim basket).
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onResult(event) {
    event.preventDefault();
    const orderCode = this.page.byId("result-order").value;
    const testCode = this.page.byId("result-test").value;
    if (!orderCode || !testCode) {
      this.page.byId("result-error").textContent = "Choose an order with a collected sample first.";
      return;
    }
    const values = {};
    for (const [key, field] of this.inputs) {
      values[key] = field.text ? field.input.value.trim() : Number(field.input.value);
    }
    const answer = await this.store.staff("POST", `orders/${encodeURIComponent(orderCode)}/result`, {testCode: testCode, values: values}, this.code);
    if (!answer.ok) {
      this.page.byId("result-error").textContent = answer.reason;
      return;
    }
    this.page.byId("result-error").textContent = "";
    const box = this.page.byId("result-confirmation");
    box.replaceChildren(
      this.page.element("h4", `Report ${answer.report.id} released`),
      this.page.element("p", answer.report.summary),
      this.page.element("p", "Insurance is handled by the patient: the bill is added to their claim basket.", "note"),
    );
    box.hidden = false;
    await this.refresh();
  }
}
