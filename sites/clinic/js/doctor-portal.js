import { ClinicData } from "./clinic-data.js";
import { ClinicRules } from "./clinic-rules.js";
import { ClinicV2 } from "./clinic-v2.js";
import { RxPicker } from "./rx-picker.js";
import { Steps } from "../steps.js";

/**
 * The doctor's workspace on the clinic page, a step-by-step flow (steps.js):
 * 1 Today's patients, 2 Open the patient, 3 Notes and diagnosis, 4 Prescribe (picked from the
 * formulary, rx-picker.js), 5 Order tests (and referral or blood request), 6 Finish the visit.
 * Sign-in is the clinician and their PIN (kept in this tab's memory only and sent as headers
 * to the clinic's server, which checks a hash). It shows the day's list, the data the patient
 * shared (only through an approved grant at the registry), and the forms that write notes,
 * tests, prescriptions, referrals, the invoice and blood requests. The bill goes to the
 * patient's claim basket; the patient decides what to send to an insurer. Needs the clinic's
 * server: there is no demo fallback for any of this.
 */
export class DoctorPortal {
  static GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"];

  constructor(page) {
    this.page = page;
    this.doctor = null;
    this.current = null;
  }

  get store() {
    return this.page.store;
  }

  byId(id) {
    return this.page.byId(id);
  }

  start() {
    this.byId("demo-pins").textContent = `Demo PINs: ${ClinicData.DOCTORS.map((d) => `${d.name.replace(/^Dr /, "")} ${ClinicV2.DEMO_PINS[d.id]}`).join(" · ")}`;
    this.page.fill("portal-doctor", ClinicData.DOCTORS.map((d) => [d.id, `${d.name} (${ClinicV2.speciality(d.speciality).name})`]));
    this.page.fill("pf-rx-pharmacy", [["", "No suggestion"], ...ClinicData.PHARMACIES.map((key) => [key, ClinicData.PARTNERS[key].name])]);
    this.page.fill("pf-blood-group", DoctorPortal.GROUPS.map((g) => [g, g]));
    this.ticks("pf-lab-tests", Object.entries(ClinicData.LAB_TESTS));
    this.rx = new RxPicker(this.page, this.byId("pf-rx-lines"), this.byId("pf-rx-add"));
    this.byId("portal-form").addEventListener("submit", this.onSignIn.bind(this));
    this.byId("portal-signout").addEventListener("click", () => this.signOut());
    this.byId("portal-date").addEventListener("change", () => this.loadDay());
    this.byId("portal-panel").addEventListener("click", this.onPanelClick.bind(this));
    this.byId("portal-next-patient").addEventListener("click", () => this.nextPatient());
    const forms = {"pf-note": this.onNote, "pf-lab": this.onLab, "pf-rx": this.onRx, "pf-ref": this.onRef, "pf-inv": this.onInvoice, "pf-blood": this.onBlood};
    for (const [id, handler] of Object.entries(forms)) {
      this.byId(id).addEventListener("submit", (event) => {
        event.preventDefault();
        return handler.call(this);
      });
    }
    // The step bar needs a real page; the tests' stand-in document cannot search by attribute.
    this.steps = typeof window !== "undefined" ? Steps.start(this.byId("portal-panel"), this.page.doc) : null;
  }

  /**
   * One handler for the buttons inside the steps: "Next" on a step that has no form of its own,
   * and the "no prescription / no tests" links that skip an optional step.
   *
   * :param event: A click inside the workspace.
   */
  onPanelClick(event) {
    const target = event.target;
    if (!target || typeof target.closest !== "function" || !this.steps) {
      return;
    }
    const skip = target.closest("[data-skip]");
    if (skip) {
      this.steps.skip(skip.closest("[data-step]").getAttribute("data-step"), skip.getAttribute("data-skip"));
      return;
    }
    const next = target.closest("[data-step-next]");
    if (next) {
      this.steps.done(next.closest("[data-step]").getAttribute("data-step"), this.sharedSummary || "Opened");
    }
  }

  /** Say something in the line under the workspace header. */
  say(text) {
    this.byId("portal-msg").textContent = text;
  }

  /**
   * Mark a step done when its call worked.
   *
   * :param answer: The server's answer.
   * :param id: The step's id.
   * :param summary: The one-line summary.
   * :return: The answer.
   */
  finish(answer, id, summary) {
    if (answer && answer.ok && this.steps) {
      this.steps.done(id, summary);
    }
    return answer;
  }

  /** Read the formulary once after sign-in; the prescribing step needs it. */
  async loadFormulary() {
    const answer = await this.call("GET", "formulary");
    const error = this.byId("pf-rx-error");
    if (answer.ok && answer.formulary) {
      this.rx.load(answer.formulary);
      error.textContent = "";
    } else {
      error.textContent = `The formulary could not be loaded${answer.reason ? `: ${answer.reason}` : ""}. Sign in again, or skip prescribing.`;
    }
    return answer;
  }

  /** Start the next patient: back to step 1 with a fresh list. */
  async nextPatient() {
    this.current = null;
    this.byId("portal-detail").hidden = true;
    this.byId("portal-done").hidden = true;
    this.byId("portal-next-patient").hidden = true;
    this.say("");
    this.steps?.reset();
    await this.loadDay();
  }

  /** Fill a fieldset with checkboxes. */
  ticks(id, pairs, checked = []) {
    const set = this.byId(id);
    const legend = set.children && set.children[0];
    set.replaceChildren(...(legend ? [legend] : []));
    for (const [value, label] of pairs) {
      const wrap = this.page.element("label", "", "tick");
      const box = this.page.element("input");
      box.type = "checkbox";
      box.value = value;
      box.checked = checked.includes(value);
      wrap.append(box, this.page.element("span", ` ${label}`));
      set.append(wrap);
    }
  }

  checked(id) {
    const set = this.byId(id);
    return Array.from(set.querySelectorAll("input") || []).filter((box) => box.checked).map((box) => box.value);
  }

  async call(method, path, body) {
    return this.store.doctor(this.doctor, method, path, body);
  }

  async onSignIn(event) {
    event.preventDefault();
    const pin = this.byId("portal-pin");
    this.doctor = {id: this.byId("portal-doctor").value, pin: pin.value.trim()};
    pin.value = "";
    const answer = await this.call("GET", "me");
    if (!answer.ok) {
      this.doctor = null;
      this.byId("portal-error").textContent = answer.reason;
      return answer;
    }
    this.byId("portal-error").textContent = "";
    this.byId("portal-panel").hidden = false;
    this.byId("portal-form").hidden = true;
    this.byId("portal-date").value = ClinicRules.today();
    this.steps?.reset();
    this.page.announce(true, "doctor");
    await Promise.all([this.loadDay(), this.loadFormulary()]);
    return answer;
  }

  signOut() {
    this.doctor = null;
    this.current = null;
    this.byId("portal-panel").hidden = true;
    this.byId("portal-form").hidden = false;
    this.byId("portal-list").replaceChildren();
    this.byId("portal-detail").hidden = true;
    this.say("");
    this.page.announce(false, "doctor");
  }

  async loadDay() {
    const date = this.byId("portal-date").value || ClinicRules.today();
    const answer = await this.call("GET", `today?date=${encodeURIComponent(date)}`);
    const status = this.byId("portal-status");
    if (!answer.ok) {
      status.textContent = answer.reason;
      return answer;
    }
    status.textContent = `${answer.doctor.name} · ${answer.appointments.length} appointment${answer.appointments.length === 1 ? "" : "s"} on ${date}`;
    const items = answer.appointments.map((appt) => {
      const item = this.page.element("li", "", `portal-item pick-item status-${appt.status}`);
      const button = this.page.element("button");
      button.type = "button";
      const main = this.page.element("span", "", "pick-main");
      main.append(
        this.page.element("span", `${appt.time} · ${appt.patientName}`, "who"),
        this.page.element("span", `${appt.patientId}${appt.reason ? ` · ${appt.reason}` : ""}${appt.grantCode ? " · shared" : ""}`, "what"),
      );
      const finished = appt.status === "completed" || appt.status === "done";
      button.append(main, this.page.element("span", appt.status, `s-chip ${finished ? "ok" : "wait"}`));
      button.addEventListener("click", () => this.open(appt.code, true));
      item.append(button);
      return item;
    });
    this.byId("portal-list").replaceChildren(...(items.length ? items : [this.page.element("li", "No appointments on this day.", "hint")]));
    return answer;
  }

  /**
   * Open one appointment.
   *
   * :param code: The appointment code.
   * :param fresh: True when the doctor just picked this patient (step 1 is done and the flow
   *   starts again); false when the page only reloads the same patient after a save.
   */
  async open(code, fresh = false) {
    const answer = await this.call("GET", `appointments/${code}`);
    if (!answer.ok) {
      this.say(answer.reason);
      return answer;
    }
    this.current = answer;
    if (fresh) {
      this.rx.reset();
      this.byId("portal-done").hidden = true;
      this.byId("portal-next-patient").hidden = true;
      this.steps?.reset();
      this.say("");
    }
    const a = answer.appointment;
    this.byId("portal-detail").hidden = false;
    this.byId("portal-detail-title").textContent = `${a.date} ${a.time} · ${a.patientName} (${a.patientId}) · ${a.code} · ${a.status}`;
    this.renderShared(answer.shared);
    this.renderRecords(answer);
    const speciality = ClinicV2.speciality(ClinicV2.doctor(a.doctorId).speciality);
    this.ticks("pf-inv-lines", Object.keys(ClinicV2.PRICES).map((c) => [c, `${c} €${(ClinicV2.PRICES[c] / 100).toFixed(2)}`]), [speciality.serviceCode]);
    this.byId("pf-rx-revise").replaceChildren();
    this.page.fill("pf-rx-revise", [["", "New prescription"], ...answer.prescriptions.filter((rx) => rx.status === "issued").map((rx) => [rx.code, `${rx.code} v${rx.version}`])]);
    const latest = answer.notes[0];
    this.byId("pf-note-summary").value = latest ? latest.summary : "";
    this.byId("pf-note-diagnosis").value = latest ? latest.diagnosis : "";
    if (fresh && this.steps) {
      this.steps.done("today", `${a.time} · ${a.patientName}`);
    }
    return answer;
  }

  renderShared(shared) {
    const box = this.byId("portal-shared");
    const nodes = [this.page.element("h4", "Shared by the patient")];
    this.sharedSummary = shared.status === "approved" ? `Shared: ${shared.items.length + shared.records.length} items` : "Nothing shared yet";
    if (shared.status !== "approved") {
      nodes.push(this.page.element("p", `Nothing to show: ${shared.reason}`, "hint"));
    } else {
      const list = this.page.element("ul", "", "shared-list");
      for (const item of shared.items) {
        list.append(this.page.element("li", `${item.kind}: ${item.label}${item.detail ? ` (${item.detail})` : ""} · ${item.status.replace("_", " ")}`));
      }
      for (const record of shared.records) {
        list.append(this.page.element("li", `record: ${record.title || record.kind}`));
      }
      nodes.push(list.children.length ? list : this.page.element("p", "The grant is approved but lists nothing.", "hint"));
    }
    box.replaceChildren(...nodes);
  }

  renderRecords(answer) {
    const lines = [
      ...answer.notes.map((n) => `Note v${n.version}: ${n.summary}${n.diagnosis ? ` · Diagnosis: ${n.diagnosis}` : ""}`),
      ...answer.labOrders.map((o) => `Lab ${o.code}: ${o.tests.join(", ")} · ${o.mode === "doctor_booked" ? "doctor books (waiting for the patient's consent)" : "patient arranges"}`),
      ...answer.prescriptions.map((rx) => `Rx ${rx.code} v${rx.version}: ${rx.medicines.map((m) => `${m.name} ${m.strength} ×${m.quantity}`).join(", ")} · ${rx.status}`),
      ...answer.referrals.map((r) => `Referral ${r.code} to hospital: ${r.speciality} (${r.urgency})`),
      ...answer.bloodRequests.map((b) => `Blood ${b.code}: ${b.units} × ${b.bloodGroup} ${b.component} (${b.urgency})`),
      ...(answer.invoice ? [`Invoice ${answer.invoice.code}: €${(answer.invoice.totalCents / 100).toFixed(2)} → claim basket`] : []),
    ];
    const list = this.page.element("ul", "", "portal-history");
    for (const line of lines) {
      list.append(this.page.element("li", line));
    }
    this.byId("portal-records").replaceChildren(this.page.element("h4", "Written for this visit"), lines.length ? list : this.page.element("p", "Nothing yet.", "hint"));
  }

  /** Post a form's body, show the outcome, then reopen the appointment. */
  async submit(method, path, body, done) {
    if (!this.current) {
      return null;
    }
    const answer = await this.call(method, path, body);
    if (!answer.ok) {
      this.say(answer.reason);
      return answer;
    }
    const sent = (answer.delivery || []).map((d) => `${d.kind.replace("_", " ")} ${d.status}`).join(", ");
    this.say(`${done(answer)}${sent ? ` (${sent})` : ""}`);
    await this.open(this.current.appointment.code);
    return answer;
  }

  get code() {
    return this.current ? this.current.appointment.code : "";
  }

  async onNote() {
    const body = {summary: this.byId("pf-note-summary").value};
    const diagnosis = this.byId("pf-note-diagnosis").value.trim();
    if (diagnosis) {
      body.diagnosis = diagnosis;
    }
    const answer = await this.submit("POST", `appointments/${this.code}/note`, body, (a) => `Note version ${a.note.version} saved and added to the patient's profile.`);
    return this.finish(answer, "note", diagnosis ? `Diagnosis: ${diagnosis}` : "Note saved");
  }

  async onLab() {
    const tests = this.checked("pf-lab-tests");
    const body = {tests: tests, mode: this.byId("pf-lab-mode").value};
    const note = this.byId("pf-lab-note").value.trim();
    if (note) {
      body.note = note;
    }
    const answer = await this.submit("POST", `appointments/${this.code}/lab-orders`, body, (a) => `Lab order ${a.labOrder.code} saved${a.labOrder.mode === "doctor_booked" ? "; the patient was asked to share their data for the booking" : ""}.`);
    return this.finish(answer, "tests", `${tests.length} test${tests.length === 1 ? "" : "s"} ordered`);
  }

  /**
   * Prescribe, or replace an earlier prescription with a new version. The lines come from the
   * formulary picker: the server works out the quantity and the dosage text.
   */
  async onRx() {
    const error = this.byId("pf-rx-error");
    const picked = this.rx.collect();
    if (!picked.ok) {
      error.textContent = picked.reason;
      return picked;
    }
    error.textContent = "";
    const body = {items: picked.items};
    const pharmacy = this.byId("pf-rx-pharmacy").value;
    if (pharmacy) {
      body.suggestedPharmacy = pharmacy;
    }
    const names = this.rx.names();
    const revise = this.byId("pf-rx-revise").value;
    const answer = revise
      ? await this.submit("PUT", `prescriptions/${revise}`, body, (a) => `Prescription ${a.prescription.code} is now version ${a.prescription.version}.`)
      : await this.submit("POST", `appointments/${this.code}/prescriptions`, body, (a) => `Prescription ${a.prescription.code} issued; the patient picks the pharmacy in the hub.`);
    if (answer && answer.ok) {
      this.rx.reset();
    } else if (answer) {
      error.textContent = answer.reason;
    }
    return this.finish(answer, "rx", names);
  }

  onRef() {
    return this.submit("POST", `appointments/${this.code}/referrals`, {
      toKey: "hospital", speciality: this.byId("pf-ref-speciality").value.trim(), urgency: this.byId("pf-ref-urgency").value, note: this.byId("pf-ref-note").value.trim(),
    }, (a) => `Referral ${a.referral.code} sent to Alderbrook General Hospital.`);
  }

  async onInvoice() {
    const answer = await this.submit("POST", `appointments/${this.code}/invoice`, {lines: this.checked("pf-inv-lines")},
      (a) => `Invoice ${a.invoice.code} (€${(a.invoice.totalCents / 100).toFixed(2)}) is in the patient's claim basket; the visit is done.`);
    if (answer && answer.ok) {
      const total = `€${(answer.invoice.totalCents / 100).toFixed(2)}`;
      const done = this.byId("portal-done");
      done.textContent = `Visit finished. The bill (${total}) is in the patient's claim basket. Insurance is handled by the patient.`;
      done.hidden = false;
      this.byId("portal-next-patient").hidden = false;
      this.finish(answer, "finish", `Bill ${total} in the claim basket`);
    }
    return answer;
  }

  onBlood() {
    return this.submit("POST", `appointments/${this.code}/blood-requests`, {
      bloodGroup: this.byId("pf-blood-group").value, component: this.byId("pf-blood-component").value,
      units: Number(this.byId("pf-blood-units").value), urgency: this.byId("pf-blood-urgency").value,
    }, (a) => `Blood request ${a.bloodRequest.code} sent (${a.bloodRequest.urgency}).`);
  }
}
