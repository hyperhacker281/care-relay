import { BloodData } from "./blood-data.js";
import { Steps } from "../steps.js";

/**
 * The blood centre's staff workspace: the sign-in card and the three steps (steps.js):
 * 1 Requests, 2 Check stock, 3 Reserve or dispatch. The stock wall and the reset button sit in
 * their own Stock tab, which only signed-in staff see (sections.js shows or hides the tabs when
 * this class dispatches "staff-signed-in" or "staff-signed-out").
 *
 * The centre's server has no call that only checks a staff code, so the sign-in compares the
 * code with the demo code in the page. The server still demands the code for the one staff call
 * it has (resetting the demo data), and reservations are checked by the server itself.
 */
export class StaffDesk {
  /**
   * :param page: The running CentrePage.
   */
  constructor(page) {
    this.page = page;
    this.doc = page.doc;
    this.steps = null;
    this.signedIn = false;
  }

  /** Wire the sign-in form, the steps and the buttons. Does nothing without the sign-in form. */
  start() {
    const page = this.page;
    const form = page.maybe("staff-form");
    if (!form) {
      return;
    }
    form.addEventListener("submit", this.onSignIn.bind(this));
    page.maybe("staff-lock")?.addEventListener("click", () => this.signOut());
    page.maybe("check-next")?.addEventListener("click", () => this.toReserve());
    page.maybe("next-request")?.addEventListener("click", () => this.nextRequest());
    page.afterCheck = this.afterCheck.bind(this);
    page.afterReserve = this.afterReserve.bind(this);
    // Keep the dispatch planner on the hospital and urgency the reservation will use.
    for (const [from, to] of [["res-hospital", "plan-hospital"], ["res-urgency", "plan-urgency"]]) {
      page.maybe(from)?.addEventListener("change", () => {
        page.byId(to).value = page.byId(from).value;
        page.renderPlan();
      });
    }
  }

  /**
   * :param event: The submit event.
   */
  onSignIn(event) {
    event.preventDefault();
    const code = this.page.byId("staff-code").value.trim();
    const error = this.page.byId("staff-error");
    if (code !== BloodData.STAFF_DEMO_CODE) {
      error.textContent = code ? "That staff code is not right." : "Enter the staff code first.";
      return;
    }
    error.textContent = "";
    this.page.byId("staff-code").value = "";
    this.page.staffCode = code;
    this.signedIn = true;
    this.page.byId("staff-panel").hidden = false;
    this.page.byId("staff-message").textContent = "Signed in as blood centre staff.";
    this.page.doc.dispatchEvent?.(new CustomEvent("staff-signed-in", {detail: {role: "staff"}}));
    if (!this.steps && typeof window !== "undefined") {
      this.steps = Steps.start(this.page.byId("staff-panel"), this.doc);
    }
  }

  /** Close the workspace and forget the code. */
  signOut() {
    this.page.staffCode = "";
    this.signedIn = false;
    this.steps?.reset();
    this.page.byId("staff-panel").hidden = true;
    this.page.doc.dispatchEvent?.(new CustomEvent("staff-signed-out", {detail: {role: "staff"}}));
  }

  /**
   * Step 1 asked for a stock check: the answer shows in step 2.
   *
   * :param result: The availability answer.
   */
  afterCheck(result) {
    const page = this.page;
    const next = page.byId("check-next");
    next.disabled = !(result.ok && result.options && result.options.length);
    if (!result.ok) {
      return;
    }
    const group = page.byId("check-group").value;
    const component = page.byId("check-component");
    const label = component.options ? [...component.options].find((option) => option.value === component.value)?.textContent : component.value;
    this.steps?.done("request", `${page.byId("check-units").value} × ${group} ${String(label || "").toLowerCase()}, ${page.byId("check-urgency").value}`);
  }

  /** Step 2 done: carry the request into the reservation form and open step 3. */
  toReserve() {
    const page = this.page;
    const pairs = [["check-group", "res-recipient"], ["check-component", "res-component"], ["check-units", "res-units"], ["check-urgency", "res-urgency"], ["req-hospital", "res-hospital"], ["req-hospital", "plan-hospital"], ["check-urgency", "plan-urgency"]];
    for (const [from, to] of pairs) {
      page.byId(to).value = page.byId(from).value;
    }
    // Offer the recipient's own group as the group of the units, which the clerk may change.
    page.byId("res-unit-group").value = page.byId("check-group").value;
    page.renderPlan();
    this.steps?.done("check", "Stock checked");
  }

  /**
   * A reservation was made: finish step 3 and offer the next request.
   *
   * :param result: The reservation receipt.
   */
  afterReserve(result) {
    this.page.byId("next-request").hidden = false;
    this.steps?.done("reserve", `Reserved ${result.code}`, {advance: false});
  }

  /** Back to step 1 for the next hospital request. */
  nextRequest() {
    const page = this.page;
    page.byId("next-request").hidden = true;
    page.byId("reserve-confirmation").hidden = true;
    page.byId("check-result").replaceChildren();
    page.byId("check-next").disabled = true;
    this.steps?.reset();
  }
}
