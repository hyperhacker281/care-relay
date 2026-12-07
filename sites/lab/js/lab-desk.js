import { LabData } from "./lab-data.js";
import { LabRules } from "./lab-rules.js";
import { Steps } from "../steps.js";

/**
 * The visit desk (CareRelay v2), inside the lab workspace, as a step-by-step flow (steps.js):
 * 1 Today's bookings, 2 Collect sample, 3 Enter results, 4 Release. It shows the day's visits, what the patient
 * shared (read from the registry only when the patient approved), result entry for every
 * test with an optional report file (PDF/PNG/JPEG up to 5 MB), and the released versions.
 * Releasing pushes the report to the patient's profile and, the first time, the invoice to
 * the claim basket. It uses the staff code StaffView holds; nothing here is an assistant
 * action.
 */
export class LabDesk {
  static MAX_FILE = 5 * 1024 * 1024;

  /**
   * :param page: The LabPage (byId, element).
   * :param store: The lab store (staff calls).
   * :param staff: The StaffView (holds the staff code).
   */
  constructor(page, store, staff) {
    this.page = page;
    this.store = store;
    this.staff = staff;
    this.open = null;
    this.inputs = new Map();
  }

  start() {
    const page = this.page;
    page.byId("desk-form").addEventListener("submit", (event) => {
      event.preventDefault();
      this.load();
    });
    page.byId("desk-report").addEventListener("submit", this.onRelease.bind(this));
    page.byId("desk-collect-next").addEventListener("click", () => this.steps?.done("collect", "Sample collected"));
    page.byId("desk-results-next").addEventListener("click", () => this.steps?.done("results", this.entered()));
    page.byId("desk-next-visit").addEventListener("click", () => this.nextVisit());
    // The step bar needs a real page; the tests' stand-in document cannot search by attribute.
    this.steps = typeof window !== "undefined" ? Steps.start(page.byId("staff-panel"), page.doc) : null;
  }

  /** :return: A summary of the result fields filled in so far, such as "3 values entered". */
  entered() {
    const filled = [...this.inputs.values()].filter(({input}) => String(input.value || "").trim() !== "").length;
    return `${filled} value${filled === 1 ? "" : "s"} entered`;
  }

  /** Back to step 1 for the next booking, with the day's list read again. */
  async nextVisit() {
    this.page.byId("desk-next-visit").hidden = true;
    this.hide();
    this.steps?.reset();
    await this.load();
  }

  call(method, path, body) {
    return this.store.staff(method, path, body, this.staff.code);
  }

  /** Read and show the day's visits. */
  async load() {
    const page = this.page;
    const date = page.byId("desk-date").value || LabRules.today();
    const answer = await this.call("GET", `staff/desk?date=${encodeURIComponent(date)}`);
    if (!answer.ok) {
      page.byId("desk-message").textContent = answer.reason;
      return;
    }
    page.byId("desk-message").textContent = `${LabRules.dayLabel(answer.date)} · ${answer.bookings.length} ${answer.bookings.length === 1 ? "visit" : "visits"}`;
    const items = answer.bookings.map((b) => {
      const item = page.element("li", "", "pick-item");
      const open = page.element("button");
      open.setAttribute("type", "button");
      const main = page.element("span", "", "pick-main");
      main.append(
        page.element("span", `${b.time} · ${b.patientId}`, "who"),
        page.element("span", `${b.tests.map((t) => t.code).join(", ")} · ${b.consent}${b.reportVersions ? ` · report v${b.reportVersions}` : ""}`, "what"),
      );
      const state = b.status.replace("_", " ");
      open.append(main, page.element("span", state, `s-chip ${b.status === "done" ? "ok" : b.status === "awaiting_patient" ? "stop" : "wait"}`));
      open.addEventListener("click", () => this.show(b.code, true));
      item.append(open);
      return item;
    });
    page.byId("desk-rows").replaceChildren(...(items.length ? items : [page.element("li", "No bookings on this day. Patients book in the CareRelay patient hub; load demo data from the hub to see an example.", "hint")]));
  }

  /**
   * Open one visit: shared data, result fields, released versions.
   *
   * :param code: The booking code.
   * :param fresh: True when the staff member just picked it (the flow starts again at step 2);
   *   false when the page only reads the same visit again after a release.
   */
  async show(code, fresh = false) {
    const page = this.page;
    const answer = await this.call("GET", `staff/bookings/${encodeURIComponent(code)}`);
    if (!answer.ok) {
      page.byId("desk-message").textContent = answer.reason;
      return;
    }
    this.open = answer;
    const b = answer.booking;
    if (fresh) {
      this.steps?.reset();
      page.byId("desk-next-visit").hidden = true;
      page.byId("desk-released").textContent = "";
    }
    page.byId("desk-detail").hidden = false;
    page.byId("desk-title").textContent = `${b.code} · ${b.patientId} · ${b.date} ${b.time} · ${b.tests.map((t) => t.name).join(", ")}${b.orderCode ? ` · order ${b.orderCode}` : ""}`;
    const shared = answer.shared;
    const box = page.byId("desk-shared");
    if (shared.status === "approved") {
      const list = page.element("ul", "", "shared-list");
      for (const item of shared.items) {
        list.append(page.element("li", `${item.kind}: ${item.label}${item.detail ? ` (${item.detail})` : ""} · ${item.status.replace("_", " ")}`));
      }
      box.replaceChildren(page.element("p", `Shared by the patient (grant ${shared.grant.code}):`, "hint"), list);
    } else {
      box.replaceChildren(page.element("p", `Nothing to show: ${shared.reason}`, "hint"));
    }
    this.inputs.clear();
    const fields = [];
    for (const test of b.tests) {
      fields.push(page.element("p", `${test.name} (${test.code})`, "sub"));
      for (const analyte of answer.analytes[test.code]) {
        const id = `desk-${test.code}-${analyte.key}`;
        const label = page.element("label", analyte.text ? analyte.label : `${analyte.label} (${analyte.unit}; ref ${analyte.low ?? "–"}–${analyte.high ?? "–"})`);
        label.setAttribute("for", id);
        const input = page.element(analyte.text ? "textarea" : "input");
        input.setAttribute("id", id);
        if (!analyte.text) {
          input.setAttribute("type", "number");
          input.setAttribute("step", "any");
        }
        this.inputs.set(`${test.code}|${analyte.key}`, {input, text: Boolean(analyte.text)});
        fields.push(label, input);
      }
    }
    page.byId("desk-fields").replaceChildren(...fields);
    page.byId("desk-submit").textContent = answer.reports.length ? `Release correction (version ${answer.reports[0].version + 1})` : "Release report";
    const waiting = b.status === "awaiting_patient";
    page.byId("desk-error").textContent = "";
    page.byId("desk-state").textContent = waiting ? "The patient has not confirmed this visit yet." : "";
    page.byId("desk-collect-next").disabled = waiting;
    this.renderReports(answer);
    if (fresh && this.steps) {
      this.steps.done("today", `${b.time} · ${b.patientId}`);
    }
  }

  renderReports(answer) {
    const page = this.page;
    const parts = [];
    for (const report of answer.reports) {
      for (const version of report.versions) {
        const row = page.element("p", `${report.code} v${version.version} · released ${version.releasedAt.slice(0, 16).replace("T", " ")} UTC${version.version === report.version ? ` · ${report.summary}` : " · superseded"}`, "hint");
        const view = page.element("button", "View file", "small ghost");
        view.setAttribute("type", "button");
        view.addEventListener("click", () => this.viewFile(report.code, version.version));
        row.append(" ", view);
        parts.push(row);
      }
    }
    if (answer.invoice) {
      parts.push(page.element("p", `Bill ${answer.invoice.code}: ${answer.invoice.total}, added to the patient's claim basket. Insurance is handled by the patient.`, "hint"));
    }
    page.byId("desk-reports").replaceChildren(...parts);
  }

  async viewFile(code, version) {
    const answer = await this.call("GET", `staff/reports/${encodeURIComponent(code)}/file?version=${version}`);
    if (!answer.ok) {
      this.page.byId("desk-error").textContent = answer.reason;
      return;
    }
    const bytes = Uint8Array.from(atob(answer.dataBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], {type: answer.mime}));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  /** :return: A promise of {name, mime, dataBase64} for the chosen file, or null. */
  static readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({name: file.name.slice(0, 80), mime: file.type, dataBase64: String(reader.result).split(",")[1] || ""});
      reader.onerror = () => reject(new Error("The file could not be read."));
      reader.readAsDataURL(file);
    });
  }

  async onRelease(event) {
    event.preventDefault();
    const page = this.page;
    if (!this.open) {
      return;
    }
    const results = {};
    for (const [key, {input, text}] of this.inputs) {
      const [test, analyte] = key.split("|");
      results[test] = results[test] || {};
      const raw = String(input.value || "").trim();
      results[test][analyte] = text ? raw : raw === "" ? null : Number(raw);
    }
    const body = {results};
    const note = page.byId("desk-note").value.trim();
    if (note) {
      body.note = note;
    }
    const picked = page.byId("desk-file").files && page.byId("desk-file").files[0];
    if (picked) {
      if (!["application/pdf", "image/png", "image/jpeg"].includes(picked.type) || picked.size > LabDesk.MAX_FILE) {
        page.byId("desk-error").textContent = "The report file must be a PDF, PNG or JPEG of at most 5 MB.";
        return;
      }
      body.file = await LabDesk.readFile(picked);
    }
    page.byId("desk-error").textContent = "Releasing…";
    const answer = await this.call("POST", `staff/bookings/${encodeURIComponent(this.open.booking.code)}/report`, body);
    if (!answer.ok) {
      page.byId("desk-error").textContent = answer.reason;
      return;
    }
    const sent = answer.delivery.filter((d) => d.status === "sent").length;
    const message = `Released ${answer.report.code} version ${answer.report.version}${answer.invoice ? `, bill ${answer.invoice.code} (${answer.invoice.total}) in the patient's claim basket` : ""}. ${sent} of ${answer.delivery.length} messages delivered to the registry; the rest retry. Insurance is handled by the patient.`;
    page.byId("desk-file").value = "";
    await this.show(this.open.booking.code);
    await this.load();
    page.byId("desk-error").textContent = "";
    page.byId("desk-released").textContent = message;
    page.byId("desk-next-visit").hidden = false;
    this.steps?.done("release", `Version ${answer.report.version} released`, {advance: false});
  }

  hide() {
    this.open = null;
    this.page.byId("desk-detail").hidden = true;
    this.page.byId("desk-rows").replaceChildren();
    this.page.byId("desk-fields").replaceChildren();
    this.inputs.clear();
  }

  /** Test names, for callers. */
  static testName(code) {
    return LabData.TESTS[code] ? LabData.TESTS[code].name : code;
  }
}
