import { LabData } from "./lab-data.js";
import { LabRules } from "./lab-rules.js";

/**
 * The visit finder (CareRelay v2): free 30-minute visits at Clearpath Central as date/time
 * chips, the earliest ones first, or the times on another date. It only reads; picking a
 * chip says how to book it in the CareRelay hub (booking needs the patient's CareID).
 */
export class VisitFinder {
  /**
   * :param page: The LabPage (its store, element and byId helpers, and the v2 reads).
   */
  constructor(page) {
    this.page = page;
    this.last = null;
  }

  start() {
    const page = this.page;
    // The public page has no visit finder: patients find visit times in the patient hub.
    if (!page.maybe("visit-form")) {
      return null;
    }
    page.fill("visit-test", [["", "Any test"], ...Object.entries(LabData.TESTS).map(([code, test]) => [code, `${test.name} (${code})`])]);
    const date = page.byId("visit-date");
    date.setAttribute("min", LabRules.today());
    date.setAttribute("max", LabRules.addDays(LabRules.today(), 20));
    page.byId("visit-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.earliest();
    });
    page.byId("visit-test").addEventListener("change", () => (date.value ? this.onDate(date.value) : this.earliest()));
    date.addEventListener("change", () => (date.value ? this.onDate(date.value) : this.earliest()));
    return this.earliest();
  }

  tests() {
    const code = this.page.byId("visit-test").value;
    return code ? [code] : [];
  }

  async earliest() {
    const answer = await this.page.earliestSlots({tests: this.tests(), count: 8});
    this.show(answer, answer.ok ? `Earliest free visits${answer.note ? ` · ${answer.note}` : ""}` : "");
  }

  async onDate(date) {
    const answer = await this.page.slotsOnDate({date, tests: this.tests()});
    this.show(answer, answer.ok ? `${LabRules.dayLabel(date)} · ${answer.count} free${answer.note ? ` · ${answer.note}` : ""}` : "");
  }

  /** Show an answer as chips. */
  show(answer, caption) {
    const page = this.page;
    this.last = answer.ok ? answer : null;
    page.byId("visit-error").textContent = answer.ok ? "" : answer.reason;
    page.byId("visit-caption").textContent = caption;
    page.byId("visit-pick").textContent = "";
    const chips = (answer.ok ? answer.slots : []).map((slot) => {
      const chip = page.element("button", "", "chip time-chip");
      chip.setAttribute("type", "button");
      chip.append(page.element("span", LabRules.dayLabel(slot.date).replace(/, \d{4}$/, ""), "chip-day"), page.element("span", slot.time, "chip-time"));
      chip.addEventListener("click", () => this.pick(slot));
      return chip;
    });
    page.byId("visit-chips").replaceChildren(...chips);
  }

  pick(slot) {
    this.page.byId("visit-pick").textContent = `${LabRules.dayLabel(slot.date)} at ${slot.time}, ${slot.where}. Book it in your CareRelay patient hub with CareID (ask the assistant there for "Clearpath ${slot.date} ${slot.time}"); you then choose what the lab may see.`;
  }
}
