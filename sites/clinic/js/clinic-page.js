import { ClinicData } from "./clinic-data.js";
import { ClinicRules } from "./clinic-rules.js";
import { CareFinder } from "./care-finder.js";
import { DoctorPortal } from "./doctor-portal.js";
import { ThreadsPanel } from "./provider-threads.js";

/**
 * Connects index.html to the clinic store.
 *
 * The page's slot finder calls the same operation the assistant calls (findSlots), and
 * getState is the assistant's read of the public facts. Both are async, because the
 * store may read the clinic's own server. An operation returns {ok: false, reason,
 * field} when it refuses, changes nothing then, and never moves focus: the form
 * handlers do that.
 *
 * The staff view is page-only: the assistant has no action for it.
 */
export class ClinicPage {
  /**
   * :param doc: The page's document.
   * :param store: The clinic store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The staff code, kept only in this tab once the staff view has opened.
    this.staffCode = null;
    // Free-slot answers by date, so the week view and the "next free" chips share reads.
    this.days = new Map();
    // Each clinician's "next free" chip, by id.
    this.nextChips = new Map();
    // The Monday of the week the calendar shows.
    this.weekStart = null;
    // Whether this page has the slot finder and the week view (the public page does not).
    this.liveTools = false;
  }

  /**
   * Fill the facts and lists, connect the forms, and read the store once.
   *
   * :return: A promise that settles once the store has answered.
   */
  async start() {
    const facts = ClinicData.FACTS;
    this.byId("demo-note").textContent = facts.demo;
    this.setText("fact-address", facts.address);
    this.setText("fact-phone", facts.phone);
    this.setText("fact-phone-hours", facts.phoneHours);
    this.setText("fact-emergency", facts.emergency);
    this.setText("fact-privacy", facts.privacy);
    this.byId("staff-demo-code").textContent = ClinicData.DEMO_STAFF_CODE;
    for (const id of ["hub-link", "hub-cta", "care-cta"]) {
      const link = this.maybe(id);
      if (link) {
        link.href = ClinicData.PARTNERS.hub.url;
      }
    }
    this.liveTools = Boolean(this.maybe("week-grid"));
    this.renderDoctors();
    this.renderServices();
    this.renderHours();
    this.renderPharmacies();
    this.byId("staff-form").addEventListener("submit", this.onStaffOpen.bind(this));
    this.byId("staff-refresh").addEventListener("click", this.refreshStaff.bind(this));
    this.byId("staff-reset").addEventListener("click", this.onStaffReset.bind(this));
    this.maybe("staff-signout")?.addEventListener("click", this.onStaffClose.bind(this));
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    // The public page no longer carries the live tools (slot finder, week view, care finder):
    // patients use the patient hub. The code stays for a page that has them.
    if (this.liveTools) {
      this.startLiveTools();
    }
    this.finder = new CareFinder(this);
    this.finder.start();
    this.portal = new DoctorPortal(this);
    this.portal.start();
    this.threads = new ThreadsPanel(this.doc, (method, path, body) => this.staffCode && this.store.request
      ? this.store.request(method, path, body, true, {"x-staff-code": this.staffCode}) : null);
    this.threads.start();
    await this.store.state();
    this.renderNotice();
    if (this.liveTools) {
      await Promise.all([this.renderWeek(), this.renderNextFree()]);
    }
  }

  /** Fill and connect the slot finder and the week view, when the page has them. */
  startLiveTools() {
    const today = ClinicRules.today();
    this.fill("slot-type", [["", "Any type"], ...Object.entries(ClinicData.SLOT_TYPES)]);
    this.fill("slot-doctor", [["", "Any clinician"], ...ClinicData.DOCTORS.map((doctor) => [doctor.id, `${doctor.name} (${doctor.role})`])]);
    const date = this.byId("slot-date");
    date.min = ClinicRules.addDays(today, 1);
    date.max = ClinicRules.addDays(today, ClinicRules.WINDOW_DAYS);
    date.value = date.min;
    this.byId("slot-form").addEventListener("submit", this.onFindSlots.bind(this));
    this.fill("week-doctor", [["", "All clinicians"], ...ClinicData.DOCTORS.map((doctor) => [doctor.id, doctor.name])]);
    this.byId("week-doctor").addEventListener("change", () => this.renderWeek());
    this.byId("week-prev").addEventListener("click", () => this.moveWeek(-7));
    this.byId("week-next").addEventListener("click", () => this.moveWeek(7));
    this.weekStart = ClinicPage.monday(ClinicRules.addDays(today, 1));
  }

  /**
   * Tell the rest of the page that a staff member signed in or out. sections.js swaps the tabs
   * and site.js switches the assistant's mode on these two events.
   *
   * :param signedIn: True for signed in.
   * :param role: "doctor" or "desk".
   */
  announce(signedIn, role) {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: role}}));
    }
  }

  /**
   * Read the clinic's public facts: doctors, services, opening hours, after-hours
   * advice, how booking and repeat prescriptions work, and the partner sites' links.
   *
   * :return: A promise of plain JSON data. No patient records.
   */
  async getState() {
    const state = await this.store.state();
    this.renderNotice();
    return state;
  }

  /**
   * Find the free slots on one day. Changes nothing.
   *
   * :param args: {date, type?, doctorId?}.
   * :return: A promise of the free slots, or of {ok: false, reason, field}.
   */
  async findSlots(args) {
    const answer = await this.store.findSlots(args);
    this.renderNotice();
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Who treats a condition: matching specialities with their clinicians. Changes nothing.
   *
   * :param args: {condition}.
   */
  async findCare(args) {
    return this.v2(() => this.store.findCare(args));
  }

  /**
   * The clinicians, optionally of one speciality, with languages and bio.
   *
   * :param args: {speciality?}.
   */
  async listDoctors(args = {}) {
    return this.v2(async () => {
      const catalog = await this.store.catalog();
      if (args.speciality && !catalog.specialities.some((item) => item.code === args.speciality)) {
        return {ok: false, reason: `The speciality is one of: ${catalog.specialities.map((item) => item.code).join(", ")}.`, field: "speciality"};
      }
      return {...catalog, doctors: catalog.doctors.filter((doctor) => !args.speciality || doctor.speciality === args.speciality)};
    });
  }

  /** :param args: {doctorId?, speciality?, count?}. */
  async earliestSlots(args = {}) {
    return this.v2(() => this.store.earliestSlots(args));
  }

  /** :param args: {date, doctorId?, speciality?}. */
  async slotsOnDate(args) {
    return this.v2(() => this.store.slotsOnDate(args));
  }

  /** :param args: {date, time, doctorId?, speciality?}. */
  async checkTime(args) {
    return this.v2(() => this.store.checkTime(args));
  }

  /** Run a v2 read and keep the demo-data note current. */
  async v2(read) {
    const answer = await read();
    this.renderNotice();
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Show or hide the note about demo data.
   */
  renderNotice() {
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  renderDoctors() {
    const items = ClinicData.DOCTORS.map((doctor, index) => {
      const item = this.element("li", "", `doctor doctor-${index % 4}`);
      const head = this.element("div", "", "doctor-head");
      const avatar = this.element("span", "", "avatar");
      avatar.innerHTML = ClinicPage.avatar(doctor, index);
      const title = this.element("div");
      title.append(this.element("h3", doctor.name), this.element("p", doctor.role === "GP" ? "Family doctor (GP)" : doctor.role, "doctor-role"));
      head.append(avatar, title);
      const chip = this.element("span", "Looking for a free slot…", "next-free");
      if (this.liveTools) {
        this.nextChips.set(doctor.id, chip);
      }
      const days = doctor.days.map((day) => ClinicRules.WEEKDAYS[day].slice(0, 3)).join(" · ");
      const types = [...new Set(doctor.sessions.map(([, type]) => type))];
      const offers = this.element("p", "", "offers");
      offers.append(...types.map((type) => this.element("span", ClinicData.SLOT_TYPES[type], `tag slot-${type}`)));
      const list = this.element("dl");
      list.append(
        this.element("dt", "Days"), this.element("dd", days),
        this.element("dt", "Speaks"), this.element("dd", doctor.languages.join(", ")),
        this.element("dt", "Special interests"), this.element("dd", doctor.interests.join(", ")),
      );
      item.append(head, ...(this.liveTools ? [chip] : []), list, offers);
      return item;
    });
    this.byId("doctor-list").replaceChildren(...items);
  }

  /**
   * :param doctor: A clinician from ClinicData.DOCTORS.
   * :param index: Their place in the list, which picks the drawing's colours and hair.
   * :return: Inline SVG markup for a simple drawn face with their initials. Built only
   *   from the site's own constant data.
   */
  static avatar(doctor, index) {
    const skins = ["#8d5a3b", "#f1c9a5", "#c98f63", "#e8b896"];
    const hairs = ["#2b1d16", "#e2c27a", "#1c1c1c", "#7a4a2a"];
    const backs = ["var(--sage-soft)", "var(--butter-soft)", "var(--blush-soft)", "var(--sky-soft)"];
    const hairShapes = [
      "M22 40c-2-16 8-26 18-26s20 10 18 26c-4-8-10-12-18-12s-14 4-18 12z",
      "M20 46c-4-20 6-32 20-32s24 12 20 32l-4-12c-4-6-10-8-16-8s-12 2-16 8z",
      "M24 34c0-12 8-18 16-18s16 6 16 18c-6-6-26-6-32 0z",
      "M22 38c0-14 8-22 18-22s18 8 18 22c-2 10-4 18-4 18l-2-20c-4-4-20-4-24 0l-2 20s-4-8-4-18z",
    ];
    const i = index % 4;
    const initials = ClinicPage.initials(doctor.name);
    return `<svg viewBox="0 0 80 80" role="img" aria-label="Drawing of ${doctor.name}"><circle cx="40" cy="40" r="38" fill="${backs[i]}"/>`
      + `<path d="M14 76c4-14 14-20 26-20s22 6 26 20" fill="var(--card)" stroke="var(--ink)" stroke-width="2"/>`
      + `<path d="M34 58l6 8 6-8" fill="none" stroke="var(--sage)" stroke-width="2"/>`
      + `<circle cx="40" cy="38" r="16" fill="${skins[i]}" stroke="var(--ink)" stroke-width="2"/>`
      + `<path d="${hairShapes[i]}" fill="${hairs[i]}" stroke="var(--ink)" stroke-width="1.5"/>`
      + `<circle cx="34" cy="39" r="1.8" fill="var(--ink)"/><circle cx="46" cy="39" r="1.8" fill="var(--ink)"/>`
      + `<path d="M35 45c3 3 7 3 10 0" fill="none" stroke="var(--ink)" stroke-width="2" stroke-linecap="round"/>`
      + `<circle cx="31" cy="44" r="2.5" fill="#f08a8a" opacity=".45"/><circle cx="49" cy="44" r="2.5" fill="#f08a8a" opacity=".45"/>`
      + `<rect x="50" y="62" width="22" height="14" rx="7" fill="var(--ink)"/><text x="61" y="72.5" text-anchor="middle" font-size="9" font-weight="800" fill="var(--paper)">${initials}</text></svg>`;
  }

  /**
   * :param date: A date, YYYY-MM-DD.
   * :return: The Monday of its week.
   */
  static monday(date) {
    return ClinicRules.addDays(date, -((ClinicRules.weekday(date) + 6) % 7));
  }

  /**
   * :param date: A date, YYYY-MM-DD.
   * :return: A short label such as "Mon 30 Nov".
   */
  static shortDate(date) {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${ClinicRules.WEEKDAYS[ClinicRules.weekday(date)].slice(0, 3)} ${Number(date.slice(8))} ${months[Number(date.slice(5, 7)) - 1]}`;
  }

  /**
   * Read one day's free slots once, sharing the answer between the week view and the
   * "next free" chips. Changes nothing.
   *
   * :param date: A date, YYYY-MM-DD.
   * :return: A promise of the store's answer.
   */
  async day(date) {
    if (!this.days.has(date)) {
      this.days.set(date, this.store.findSlots({date: date}).catch(() => ({ok: false, reason: "The clinic's server did not answer."})));
    }
    return this.days.get(date);
  }

  /**
   * Show the earliest free slot of each clinician on their card, reading day by day
   * from tomorrow until each has one or the booking window ends.
   *
   * :return: A promise that settles once every chip shows.
   */
  async renderNextFree() {
    if (!this.nextChips.size) {
      return;
    }
    const today = ClinicRules.today();
    const found = new Map();
    for (let offset = 1; offset <= ClinicRules.WINDOW_DAYS && found.size < ClinicData.DOCTORS.length; offset += 1) {
      const date = ClinicRules.addDays(today, offset);
      const answer = await this.day(date);
      for (const slot of answer.ok ? answer.slots : []) {
        if (!found.has(slot.doctorId)) {
          found.set(slot.doctorId, {date: date, slot: slot});
        }
      }
    }
    for (const [id, chip] of this.nextChips) {
      const next = found.get(id);
      chip.textContent = next ? `Next free: ${ClinicPage.shortDate(next.date)}, ${next.slot.time}` : "No free slot in the next 4 weeks";
      chip.classList?.toggle("none", !next);
    }
  }

  /**
   * Move the week view by a number of days, within the booking window.
   *
   * :param days: -7 or 7.
   * :return: A promise that settles once the week shows.
   */
  async moveWeek(days) {
    this.weekStart = ClinicRules.addDays(this.weekStart, days);
    return this.renderWeek();
  }

  /**
   * Show Monday to Friday of the current week, each day's free slots colour-coded by type.
   *
   * :return: A promise that settles once the week shows.
   */
  async renderWeek() {
    if (!this.maybe("week-grid")) {
      return;
    }
    const today = ClinicRules.today();
    const first = ClinicPage.monday(ClinicRules.addDays(today, 1));
    const last = ClinicRules.addDays(today, ClinicRules.WINDOW_DAYS);
    const doctorId = this.byId("week-doctor").value;
    const dates = [0, 1, 2, 3, 4].map((offset) => ClinicRules.addDays(this.weekStart, offset));
    this.byId("week-label").textContent = `${ClinicPage.shortDate(dates[0])} to ${ClinicPage.shortDate(dates[4])}`;
    this.byId("week-prev").disabled = this.weekStart <= first;
    this.byId("week-next").disabled = ClinicRules.addDays(this.weekStart, 7) > last;
    const columns = await Promise.all(dates.map(async (date) => {
      const column = this.element("div", "", "week-day");
      column.append(this.element("h4", ClinicPage.shortDate(date)));
      if (date <= today || date > last) {
        column.append(this.element("p", date <= today ? "Call from 08:00 for today" : "Not open for booking yet", "day-note"));
        column.classList?.add("closed");
        return column;
      }
      const answer = await this.day(date);
      const slots = answer.ok ? answer.slots.filter((slot) => !doctorId || slot.doctorId === doctorId) : [];
      if (!answer.ok || !slots.length) {
        column.append(this.element("p", answer.ok ? "No free slots" : answer.reason, "day-note"));
        return column;
      }
      column.append(this.element("p", `${slots.length} free`, "day-count"));
      const chip = (slot) => {
        const item = this.element("li", "", `slot-chip slot-${slot.type}`);
        item.title = `${slot.time}, ${slot.doctor}, ${ClinicData.SLOT_TYPES[slot.type]}`;
        item.append(this.element("span", slot.time, "slot-time"), this.element("span", doctorId ? ClinicData.SLOT_TYPES[slot.type] : ClinicPage.initials(slot.doctor), "slot-who"));
        return item;
      };
      const shown = this.element("ul", "", "chips");
      shown.append(...slots.slice(0, 8).map(chip));
      column.append(shown);
      if (slots.length > 8) {
        const more = this.element("details", "", "more");
        const rest = this.element("ul", "", "chips");
        rest.append(...slots.slice(8).map(chip));
        more.append(this.element("summary", `${slots.length - 8} more`), rest);
        column.append(more);
      }
      return column;
    }));
    this.byId("week-grid").replaceChildren(...columns);
  }

  renderServices() {
    const items = ClinicData.SERVICES.map((service) => {
      const item = this.element("li");
      const price = service.priceEur === null ? "Charged by the lab" : service.priceEur === 0 ? "Free" : `€${service.priceEur.toFixed(2)}`;
      item.append(this.element("strong", service.name), this.element("span", service.detail, "service-detail"), this.element("span", price, "price"));
      return item;
    });
    this.byId("service-list").replaceChildren(...items);
  }

  renderHours() {
    const rows = ClinicData.OPENING_HOURS.map((row) => {
      const line = this.element("tr");
      line.append(this.element("th", row.day), this.element("td", row.hours));
      return line;
    });
    this.byId("hours-rows").replaceChildren(...rows);
    const items = ClinicData.AFTER_HOURS.map((row) => {
      const item = this.element("li");
      const partner = ClinicData.PARTNERS[row.partner];
      const link = this.element("a", partner.name);
      link.href = partner.url;
      item.append(this.element("strong", row.need), this.element("p", row.where), link);
      return item;
    });
    this.byId("after-hours-list").replaceChildren(...items);
  }

  renderPharmacies() {
    const items = ClinicData.PHARMACIES.map((key) => {
      const partner = ClinicData.PARTNERS[key];
      const item = this.element("li");
      const link = this.element("a", partner.name);
      link.href = partner.url;
      item.append(link, this.element("span", partner.role.replace(" Can receive our prescriptions.", ""), "service-detail"));
      return item;
    });
    this.byId("pharmacy-list").replaceChildren(...items);
  }

  /**
   * Show a slot search's answer.
   *
   * :param result: The answer from findSlots.
   */
  renderSlots(result) {
    const panel = this.byId("slot-result");
    if (!result.ok) {
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const heading = this.element("p", `${result.count} free ${result.count === 1 ? "slot" : "slots"} on ${result.weekday} ${result.date}.`, "answer");
    const nodes = [heading];
    if (result.note) {
      nodes.push(this.element("p", result.note, "hint"));
    }
    if (result.slots.length) {
      const list = this.element("ul", "", "slots");
      for (const slot of result.slots) {
        const item = this.element("li", "", `slot slot-${slot.type}`);
        item.append(this.element("span", slot.time, "slot-time"), this.element("span", `${slot.doctor} · ${ClinicData.SLOT_TYPES[slot.type]}`));
        list.append(item);
      }
      nodes.push(list, this.element("p", "Book one of these in your CareRelay patient hub. Slots can go at any time.", "hint"));
    }
    panel.replaceChildren(...nodes);
  }

  /**
   * Handle the slot finder.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onFindSlots(event) {
    event.preventDefault();
    const args = {date: this.byId("slot-date").value};
    if (this.byId("slot-type").value) {
      args.type = this.byId("slot-type").value;
    }
    if (this.byId("slot-doctor").value) {
      args.doctorId = this.byId("slot-doctor").value;
    }
    this.renderSlots(await this.findSlots(args));
  }

  /**
   * Handle the staff code form: open the staff view when the code is right.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the view shows or the error does.
   */
  async onStaffOpen(event) {
    event.preventDefault();
    const code = this.byId("staff-code").value.trim();
    const error = this.byId("staff-error");
    let overview;
    try {
      overview = await this.store.staffOverview(code);
    } catch (problem) {
      error.textContent = "The clinic's server did not answer. Try again shortly.";
      return;
    }
    if (!overview.ok) {
      error.textContent = overview.reason;
      return;
    }
    error.textContent = "";
    this.staffCode = code;
    this.byId("staff-code").value = "";
    this.renderStaff(overview);
    this.byId("staff-panel").hidden = false;
    this.announce(true, "desk");
    this.byId("staff-status").focus();
  }

  /** Forget the staff code, hide the front desk and say so to the page. */
  onStaffClose() {
    this.staffCode = null;
    this.byId("staff-panel").hidden = true;
    this.announce(false, "desk");
  }

  /**
   * Read the staff view again.
   *
   * :return: A promise that settles once it shows.
   */
  async refreshStaff() {
    if (!this.staffCode) {
      return;
    }
    try {
      const overview = await this.store.staffOverview(this.staffCode);
      if (overview.ok) {
        this.renderStaff(overview);
      } else {
        this.byId("staff-status").textContent = overview.reason;
      }
    } catch (problem) {
      this.byId("staff-status").textContent = "The clinic's server did not answer. Try again shortly.";
    }
  }

  /**
   * Complete a booked visit from the staff view. The server then puts its bill in the patient's claim basket at the registry.
   *
   * :param visitId: The visit's id.
   * :return: A promise that settles once the view is refreshed.
   */
  async completeVisit(visitId) {
    const status = this.byId("staff-status");
    let answer;
    try {
      answer = await this.store.completeVisit(this.staffCode, visitId, this.byId("staff-visit-notes").value.trim());
    } catch (problem) {
      status.textContent = "No answer from the clinic's server: the visit may or may not be completed. Refresh to check.";
      return;
    }
    if (!answer.ok) {
      status.textContent = answer.reason;
      return;
    }
    this.byId("staff-visit-notes").value = "";
    await this.refreshStaff();
    status.textContent = answer.claim
      ? `Visit ${visitId} completed. Bill ${answer.claim.ref} is in the patient's claim basket: ${answer.claim.status}.`
      : `Visit ${visitId} completed.`;
  }

  /**
   * Send a queued or failed message again.
   *
   * :param id: The message's id.
   * :return: A promise that settles once the view is refreshed.
   */
  async retryMessage(id) {
    const status = this.byId("staff-status");
    try {
      const answer = await this.store.retryMessage(this.staffCode, id);
      await this.refreshStaff();
      status.textContent = answer.ok ? `Message ${id}: ${answer.message.status}.` : answer.reason;
    } catch (problem) {
      status.textContent = "The clinic's server did not answer. Try again shortly.";
    }
  }

  /**
   * Show the staff view.
   *
   * :param overview: The staff overview.
   */
  renderStaff(overview) {
    const row = (cells) => {
      const line = this.element("tr");
      for (const cell of cells) {
        if (typeof cell === "string") {
          line.append(this.element("td", cell));
        } else {
          const td = this.element("td");
          td.append(cell);
          line.append(td);
        }
      }
      return line;
    };
    const badge = (text) => this.element("span", text, `badge badge-${text.split(" ")[0].replace(/[^a-z]/g, "")}`);
    this.byId("staff-visits").replaceChildren(...this.orEmpty(6, "No visits yet. Patients book on this page or through CareRelay; load demo data from the CareRelay hub to see an example.", overview.visits.map((visit) => {
      let status = badge(visit.status);
      if (visit.status === "booked") {
        const cell = this.element("span");
        const button = this.element("button", "Complete visit", "small");
        button.type = "button";
        button.addEventListener("click", this.completeVisit.bind(this, visit.id));
        cell.append(badge(visit.status), button);
        status = cell;
      }
      return row([`${visit.date} ${visit.time} · ${ClinicData.SLOT_TYPES[visit.type] || visit.type}`, `${visit.patientName} (${visit.patientId})`, visit.doctor, visit.reason, status, visit.claimCode || "—"]);
    })));
    this.byId("staff-rx").replaceChildren(...this.orEmpty(6, "No prescriptions yet. A doctor writes one after a visit.", overview.prescriptions.map((rx) => row([
      rx.code,
      `${rx.patientName} (${rx.patientId})`,
      rx.medicines.map((medicine) => `${medicine.name} ${medicine.strength} ${medicine.form} ×${medicine.quantity}: ${medicine.dosage}`).join("; "),
      rx.prescriber,
      badge(rx.status),
      rx.sentToName ? `${rx.sentToName}${rx.sentAt ? `, ${rx.sentAt.slice(0, 16).replace("T", " ")}` : ""}` : "Not sent yet",
    ]))));
    this.byId("staff-labs").replaceChildren(...this.orEmpty(6, "No lab orders yet.", overview.labOrders.map((order) => row([
      order.code,
      `${order.patientName} (${order.patientId})`,
      order.tests.map((test) => `${test.name} (${test.code})`).join(", "),
      order.orderedBy,
      badge(order.status),
      order.sentToName ? `${order.sentToName}${order.sentAt ? `, ${order.sentAt.slice(0, 16).replace("T", " ")}` : ""}` : "Not sent yet",
    ]))));
    this.byId("staff-repeats").replaceChildren(...this.orEmpty(5, "No repeat requests yet.", overview.repeatRequests.map((request) => row([
      `${request.id}, ${request.created.slice(0, 10)}`,
      `${request.patientName} (${request.patientId})`,
      request.medicine,
      request.note || "—",
      badge(request.status),
    ]))));
    const outbound = overview.outbound.map((message) => {
      let delivery = badge(message.status);
      if (message.status === "queued" || message.status === "failed") {
        const cell = this.element("span");
        const button = this.element("button", "Send again now", "small quiet");
        button.type = "button";
        button.addEventListener("click", this.retryMessage.bind(this, message.id));
        cell.append(badge(message.status), button);
        delivery = cell;
      }
      const detail = message.lastError ? ` (${message.lastError})` : message.lastHttpStatus ? ` (HTTP ${message.lastHttpStatus})` : "";
      return row([String(message.createdAt).slice(0, 16).replace("T", " "), message.kind.replace("_", " "), message.ref, message.targetName, delivery, `${message.attempts}${detail}`]);
    });
    if (!outbound.length) {
      outbound.push(row(["—", "No messages sent yet.", "", "", "", ""]));
    }
    this.byId("staff-outbound").replaceChildren(...outbound);
    const booked = overview.visits.filter((visit) => visit.status === "booked").length;
    const waiting = overview.outbound.filter((message) => message.status === "queued").length;
    this.byId("staff-status").textContent = `${booked} booked ${booked === 1 ? "visit" : "visits"}, ${waiting} ${waiting === 1 ? "message" : "messages"} waiting to be delivered. ${this.store.dataSource}.`;
  }

  /**
   * Put the clinic's demo records back to the start, after the staff member confirms.
   *
   * :return: A promise that settles once the staff view shows the result.
   */
  async onStaffReset() {
    if (!this.staffCode) {
      return;
    }
    const ask = globalThis.confirm;
    if (typeof ask === "function" && !ask("Reset this clinic's demo data? Visits, sent prescriptions and lab orders, repeat requests and the outbound log go back to the start.")) {
      return;
    }
    const status = this.byId("staff-status");
    let answer;
    try {
      answer = await this.store.resetDemo(this.staffCode);
    } catch (problem) {
      status.textContent = "No answer from the clinic's server: the reset may or may not have happened. Refresh to check.";
      return;
    }
    if (!answer.ok) {
      status.textContent = answer.reason;
      return;
    }
    this.renderStaff(answer);
    this.days.clear();
    await Promise.all([this.renderWeek(), this.renderNextFree()]);
    status.textContent = `Demo data reset: ${answer.visits.length} visits, ${answer.prescriptions.length} prescriptions and ${answer.labOrders.length} lab orders as at the start, no messages sent.`;
  }

  /** :return: The theme the visitor chose before ("light" or "dark"), or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("willow-theme") || null;
    } catch {
      return null;
    }
  }

  /**
   * :param theme: "light", "dark" or null for the device's setting.
   */
  showTheme(theme) {
    const root = this.doc.documentElement;
    if (root && theme) {
      root.setAttribute("data-theme", theme);
    }
    const dark = theme ? theme === "dark" : Boolean(globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches);
    const toggle = this.byId("theme-toggle");
    toggle.setAttribute("aria-pressed", String(dark));
    toggle.textContent = dark ? "Daylight mode" : "Evening mode";
  }

  /** Switch between the daylight and evening themes and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    try {
      globalThis.localStorage?.setItem("willow-theme", next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
    this.showTheme(next);
  }

  /**
   * :param name: A person's name.
   * :return: Their initials, without a title such as Dr.
   */
  static initials(name) {
    return name.replace(/^Dr\s+/, "").split(/\s+/).map((part) => part[0]).join("").slice(0, 2);
  }

  /**
   * Fill a select with options.
   *
   * :param id: The select's id.
   * :param pairs: A list of [value, label].
   */
  fill(id, pairs) {
    const select = this.byId(id);
    for (const [value, label] of pairs) {
      select.append(new Option(label, value));
    }
    select.value = pairs[0][0];
  }

  byId(id) {
    return this.doc.getElementById(id);
  }

  /**
   * :param id: An element id.
   * :return: The element, or null when this page does not have it. A test document throws for
   *   an unknown id, so that is caught too.
   */
  maybe(id) {
    try {
      return this.doc.getElementById(id);
    } catch {
      return null;
    }
  }

  /**
   * Put text in an element when the page has it.
   *
   * :param id: An element id.
   * :param text: The text.
   */
  setText(id, text) {
    const node = this.maybe(id);
    if (node) {
      node.textContent = text;
    }
  }

  /**
   * :param columns: The table's column count.
   * :param text: What to say.
   * :return: One table row with a single cell spanning every column.
   */
  emptyRow(columns, text) {
    const row = this.element("tr");
    const cell = this.element("td", text, "empty");
    cell.setAttribute("colspan", String(columns));
    row.append(cell);
    return row;
  }

  /**
   * :param columns: The table's column count.
   * :param text: What to say when there are no rows.
   * :param rows: The rows.
   * :return: The rows, or one empty-state row.
   */
  orEmpty(columns, text, rows) {
    return rows.length ? rows : [this.emptyRow(columns, text)];
  }

  element(tag, text = "", className = "") {
    const node = this.doc.createElement(tag);
    if (text) {
      node.textContent = text;
    }
    if (className) {
      node.className = className;
    }
    return node;
  }
}
