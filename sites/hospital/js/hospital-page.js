import { HospitalData } from "./hospital-data.js";
import { HospitalRules } from "./hospital-rules.js";
import { ThreadsPanel } from "./provider-threads.js";
import { DoctorPortal } from "./doctor-portal.js";

/**
 * Connects index.html to the hospital's store and rules.
 *
 * The page's forms call the same operations the assistant calls: getState, findSlots
 * and getAmenities. All three only read. The staff view is the page's alone: it sends
 * the staff code only to the hospital's own server and never reaches the assistant.
 * An operation returns {ok: false, reason, field} when it refuses, and never moves focus
 * or resets a form: the form handlers do that.
 */
export class HospitalPage {
  /** The page elements that show the hospital's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    emergency: "fact-emergency",
    booking: "fact-booking",
    insurance: "fact-insurance",
    visiting: "fact-visiting",
    address: "fact-address",
    phone: "fact-phone",
  };

  /**
   * :param doc: The page's document.
   * :param store: The hospital store.
   */
  /** How often the live numbers refresh, in milliseconds. */
  static REFRESH_MS = 60000;

  /** The ER gauge's full scale, in minutes. */
  static GAUGE_MINUTES = 240;

  /** SVG's namespace, for the building diagram. */
  static SVG = "http://www.w3.org/2000/svg";

  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The staff code, kept only in this page's memory while the staff view is open.
    this.staffCode = null;
    // The latest slot search on this page, shown in the results panel.
    this.latestSearch = null;
    // The latest public state, and the department whose panel is open.
    this.latestState = null;
    this.openDepartment = null;
    // Whether this page has the slot finder and the live numbers (the public page has neither).
    this.liveTools = false;
    this.liveNumbers = false;
  }

  /**
   * Fill the facts and the form choices, connect the forms and show the live data.
   *
   * :return: A promise that settles once the page shows the data.
   */
  start() {
    for (const [name, id] of Object.entries(HospitalPage.FACT_IDS)) {
      this.byId(id).textContent = HospitalData.FACTS[name];
    }
    this.byId("staff-demo-code").textContent = HospitalData.DEMO_STAFF_CODE;
    // The public page no longer carries the slot finder, the ER gauge or the beds board: patients
    // use the patient hub. The code stays for a page that has them.
    this.liveTools = Boolean(this.maybe("slot-form"));
    this.liveNumbers = Boolean(this.maybe("er-card"));
    if (this.liveTools) {
      this.setText("booking-note", HospitalData.FACTS.booking);
      this.fill("slot-department", HospitalData.DEPARTMENTS.filter((item) => item.bookable).map((item) => [item.id, item.name]));
      this.byId("slot-form").addEventListener("submit", this.onSlotSearch.bind(this));
    }
    this.fill("blood-group", HospitalData.BLOOD_GROUPS.map((group) => [group, group]));
    this.fill("blood-component", Object.entries(HospitalData.BLOOD_COMPONENTS));
    this.fill("blood-urgency", Object.entries(HospitalData.BLOOD_URGENCY).map(([value, urgency]) => [value, urgency.label]));
    this.fill("blood-ward", [["", "No ward"], ...HospitalData.WARDS.map((ward) => [ward.id, ward.name])]);
    this.byId("blood-urgency").value = "urgent";
    this.byId("staff-form").addEventListener("submit", this.onStaffOpen.bind(this));
    this.threads = new ThreadsPanel(this.doc, (method, path, body) => this.staffCode ? this.store.staff(this.staffCode, method, path, body) : null);
    this.threads.start();
    this.portal = new DoctorPortal(this);
    this.portal.start();
    this.byId("staff-refresh").addEventListener("click", this.onStaffRefresh.bind(this));
    this.byId("staff-close").addEventListener("click", this.onStaffClose.bind(this));
    this.byId("blood-form").addEventListener("submit", this.onBloodRequest.bind(this));
    this.byId("staff-reset").addEventListener("click", this.onStaffReset.bind(this));
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    this.renderPartners();
    // The emergency wait and the beds refresh every minute while the tab is visible.
    if (this.liveNumbers) {
      const timer = setInterval(this.refreshLive.bind(this), HospitalPage.REFRESH_MS);
      timer.unref?.();
    }
    return this.render();
  }

  /**
   * :param id: A select's id.
   * :param pairs: A list of [value, label].
   */
  fill(id, pairs) {
    const select = this.byId(id);
    for (const [value, label] of pairs) {
      select.append(new Option(label, value));
    }
    select.value = pairs[0][0];
  }

  /**
   * The public state without the amenities, which getAmenities gives.
   *
   * :param state: The public state.
   * :param dataSource: Where it comes from.
   * :return: Plain JSON data for the assistant.
   */
  static hospitalStateOf(state, dataSource) {
    const {amenities, visitingHours, visitingNote, ...rest} = state;
    return {dataSource: dataSource, ...rest};
  }

  /**
   * The amenities and visiting hours.
   *
   * :param state: The public state.
   * :param dataSource: Where it comes from.
   * :return: Plain JSON data for the assistant.
   */
  static amenitiesOf(state, dataSource) {
    return {
      dataSource: dataSource,
      today: state.today,
      amenities: state.amenities,
      visitingHours: state.visitingHours,
      visitingNote: state.visitingNote,
    };
  }

  /**
   * Read the hospital's state: facts, today, the emergency wait, beds, wards,
   * departments with specialists, insurers and partner links.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    return HospitalPage.hospitalStateOf(await this.store.state(), this.store.dataSource);
  }

  /**
   * Read the amenities and the visiting hours of each ward.
   *
   * :return: A promise of plain JSON data.
   */
  async getAmenities() {
    return HospitalPage.amenitiesOf(await this.store.state(), this.store.dataSource);
  }

  /**
   * Find free clinic slots. Changes nothing on the page and books nothing.
   *
   * :param args: department, and optional date and language.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findSlots(args) {
    const answer = await this.store.findSlots(args);
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * The v2 reads for the assistant: find_care, list_free_times, get_wards.
   *
   * :param kind: "find", "slots" or "wards".
   * :param args: The validated arguments.
   */
  async v2(kind, args) {
    const answer = await this.store.v2(kind, args || {});
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Show the hero, the beds, the departments, the amenities and the insurers.
   *
   * :return: A promise that settles once the page shows the data.
   */
  async render() {
    const state = await this.store.state();
    this.latestState = state;
    this.renderLive(state);
    this.renderDepartments(state);
    this.renderAmenities(state);
    this.byId("insurer-list").textContent = state.insurers.map((insurer) => `${insurer.name} (${insurer.plans.join(", ")})`).join("; ");
    if (this.liveTools) {
      const slotDate = this.byId("slot-date");
      slotDate.min = state.today.date;
      slotDate.max = HospitalRules.addDays(state.today.date, HospitalData.BOOKING_DAYS - 1);
    }
  }

  /**
   * Read the state again and redraw only the live numbers: the ER gauge and the beds.
   * Skipped while the tab is hidden.
   *
   * :return: A promise that settles once they show.
   */
  async refreshLive() {
    if (this.doc.hidden) {
      return;
    }
    try {
      const state = await this.store.state();
      this.latestState = state;
      this.renderLive(state);
    } catch (error) {
      console.warn("Could not refresh the live numbers.", error);
    }
  }

  /**
   * :param state: The public state.
   */
  renderLive(state) {
    if (this.liveNumbers) {
      this.renderEr(state.er);
      this.byId("beds-free-total").textContent = String(state.bedsFree);
      const icu = state.beds.find((row) => row.type === "icu");
      this.byId("beds-free-note").textContent = icu ? `${icu.free} of them in intensive care` : "";
    }
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
    if (this.liveNumbers) {
      this.renderBeds(state);
    }
  }

  /**
   * The emergency wait as a gauge: 0 to 4 hours, green, amber or red.
   *
   * :param er: The state's er.
   */
  renderEr(er) {
    this.byId("er-wait").textContent = er.waitLabel;
    this.byId("er-patients").textContent = `${er.patientsWaiting} ${er.patientsWaiting === 1 ? "person" : "people"} waiting to be seen`;
    const share = Math.max(0, Math.min(100, Math.round((er.waitMinutes / HospitalPage.GAUGE_MINUTES) * 100)));
    this.byId("er-arc").setAttribute("stroke-dasharray", `${share} 100`);
    this.byId("er-card").setAttribute("data-level", er.waitMinutes < 60 ? "ok" : er.waitMinutes < 120 ? "busy" : "long");
    const checked = new Date().toLocaleTimeString("en-GB", {hour: "2-digit", minute: "2-digit", timeZone: HospitalData.TIME_ZONE});
    this.byId("er-updated").textContent = `Checked ${checked} · refreshes every minute`;
  }

  /**
   * :param location: A department's location, such as "Level 2, Heart Centre".
   * :return: {code, n}: the sign's level code (LG, G, L1...) and its floor number.
   */
  static levelOf(location) {
    const text = String(location || "").toLowerCase();
    if (text.startsWith("lower ground")) {
      return {code: "LG", n: -1};
    }
    const level = /level\s+(\d+)/.exec(text);
    if (level) {
      return {code: `L${level[1]}`, n: Number(level[1])};
    }
    return {code: "G", n: 0};
  }

  /**
   * :param ward: A ward from the state.
   * :return: 0 (under 70% full), 1 (70 to 84%), 2 (85% or more) or 3 (no bed free).
   */
  static occupancyOf(ward) {
    if (ward.free === 0) {
      return 3;
    }
    const used = ward.total ? (ward.total - ward.free) / ward.total : 1;
    return used >= 0.85 ? 2 : used >= 0.7 ? 1 : 0;
  }

  /**
   * :param name: A ward's name.
   * :return: The short name its block on the building diagram shows.
   */
  static shortWard(name) {
    if (/intensive care/i.test(name)) {
      return "ICU";
    }
    return name.replace(/\s+(Ward|Unit|Maternity|Isolation Suite)$/i, "");
  }

  /**
   * :param tag: An SVG tag name.
   * :param attributes: Its attributes.
   * :param text: Its text, if any.
   * :return: The element.
   */
  svg(tag, attributes = {}, text = "") {
    const node = this.doc.createElementNS ? this.doc.createElementNS(HospitalPage.SVG, tag) : this.doc.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      node.setAttribute(name, String(value));
    }
    if (text) {
      node.textContent = text;
    }
    return node;
  }

  /**
   * A pictogram from the page's sprite.
   *
   * :param id: The symbol id, such as "p-cardiology".
   * :param className: Its class.
   * :return: The svg element.
   */
  picto(id, className = "picto") {
    const icon = this.svg("svg", {class: className, "aria-hidden": "true", focusable: "false"});
    icon.append(this.svg("use", {href: `#${id}`}));
    return icon;
  }

  /**
   * The building, floor by floor, with each ward coloured by how full it is.
   *
   * :param state: The public state.
   * :return: The svg element.
   */
  buildingDiagram(state) {
    const departments = new Map(state.departments.map((item) => [item.name, item]));
    const floors = new Map();
    for (const department of state.departments) {
      const level = HospitalPage.levelOf(department.location);
      if (!floors.has(level.n)) {
        floors.set(level.n, {level: level, wards: [], clinics: []});
      }
      floors.get(level.n).clinics.push(department);
    }
    for (const ward of state.wards) {
      const department = departments.get(ward.department);
      const level = HospitalPage.levelOf(department ? department.location : "");
      if (!floors.has(level.n)) {
        floors.set(level.n, {level: level, wards: [], clinics: []});
      }
      floors.get(level.n).wards.push({...ward, departmentId: department ? department.id : ""});
    }
    const order = [...floors.keys()].sort((a, b) => b - a);
    const width = 420;
    const left = 54;
    const row = 50;
    const gap = 6;
    const top = 22;
    const height = top + order.length * (row + gap) + 8;
    const label = `Building diagram: ${state.wards.map((ward) => `${ward.name} ${ward.free} of ${ward.total} free`).join("; ")}.`;
    const svg = this.svg("svg", {viewBox: `0 0 ${width} ${height}`, class: "building-svg", role: "img", "aria-label": label});
    svg.append(this.svg("path", {d: `M${left} ${top - 4} L${(left + width) / 2} 4 L${width - 2} ${top - 4}`, class: "roof"}));
    order.forEach((n, index) => {
      const floor = floors.get(n);
      const y = top + index * (row + gap);
      const group = this.svg("g", {class: "floor"});
      group.append(
        this.svg("rect", {x: 0, y: y, width: left - 8, height: row, rx: 3, class: "floor-tag"}),
        this.svg("text", {x: (left - 8) / 2, y: y + row / 2 + 6, "text-anchor": "middle", class: "floor-code"}, floor.level.code),
      );
      const slab = width - left - 2;
      if (!floor.wards.length) {
        group.append(
          this.svg("rect", {x: left, y: y, width: slab, height: row, rx: 3, class: "no-ward"}),
          this.svg("text", {x: left + 12, y: y + row / 2 + 5, class: "ward-note"}, `Clinics: ${floor.clinics.map((item) => item.name).join(", ")} · no ward`),
        );
      }
      const totalBeds = floor.wards.reduce((sum, ward) => sum + Math.max(ward.total, 1), 0);
      const minShare = 0.28;
      const shares = floor.wards.map((ward) => Math.max(minShare, Math.max(ward.total, 1) / totalBeds));
      const shareSum = shares.reduce((sum, value) => sum + value, 0);
      let x = left;
      floor.wards.forEach((ward, i) => {
        const w = (slab - (floor.wards.length - 1) * 4) * (shares[i] / shareSum);
        const block = this.svg("g", {class: `ward occ-${HospitalPage.occupancyOf(ward)}`});
        const used = ward.total ? Math.round(((ward.total - ward.free) / ward.total) * 100) : 100;
        block.append(
          this.svg("title", {}, `${ward.name} (${ward.department}): ${ward.free} of ${ward.total} beds free, ${used}% in use`),
          this.svg("rect", {x: x, y: y, width: w, height: row, rx: 3, class: "ward-block"}),
          this.svg("rect", {x: x, y: y, width: w, height: 5, class: `zone-strip zone-${ward.departmentId}`}),
          this.svg("text", {x: x + 8, y: y + 25, class: "ward-name"}, HospitalPage.shortWard(ward.name)),
          this.svg("text", {x: x + 8, y: y + 42, class: "ward-free"}, `${ward.free} free · ${used}%`),
        );
        group.append(block);
        x += w + 4;
      });
      svg.append(group);
    });
    return svg;
  }

  /**
   * :param state: The public state.
   */
  renderBeds(state) {
    this.byId("building").replaceChildren(this.buildingDiagram(state));
    const tiles = state.beds.map((row) => {
      const tile = this.element("div", "", `bed-tile${row.free === 0 ? " full" : row.free <= 2 ? " tight" : ""}`);
      const bar = this.element("div", "", "bar");
      const used = row.total ? Math.round(((row.occupied + row.cleaning) / row.total) * 100) : 100;
      bar.setAttribute("style", `--used: ${used}%`);
      tile.append(
        this.element("p", row.label, "bed-type"),
        this.element("p", String(row.free), "bed-free"),
        this.element("p", `free of ${row.total} · ${row.occupied} occupied · ${row.cleaning} being cleaned`, "bed-detail"),
        bar,
      );
      return tile;
    });
    this.byId("bed-board").replaceChildren(...tiles);
    const rows = state.wards.map((ward) => {
      const line = this.element("tr");
      line.append(this.element("th", ward.name));
      for (const value of [HospitalData.BED_TYPES[ward.bedType], ward.total, ward.occupied, ward.cleaning, ward.free]) {
        line.append(this.element("td", String(value)));
      }
      return line;
    });
    this.byId("ward-rows").replaceChildren(...rows);
    this.byId("beds-summary").textContent = `${state.bedsFree} beds free across the hospital, ${state.today.label}.`;
  }

  /**
   * The departments as signage tiles. Each opens its panel.
   *
   * :param state: The public state.
   */
  renderDepartments(state) {
    const items = state.departments.map((department) => {
      const level = HospitalPage.levelOf(department.location);
      const item = this.element("li", "", `dept zone-${department.id}`);
      const button = this.element("button", "", "dept-tile");
      button.setAttribute("type", "button");
      button.setAttribute("aria-controls", "dept-panel");
      button.setAttribute("aria-expanded", String(this.openDepartment === department.id));
      button.dataset.department = department.id;
      button.append(
        this.picto(`p-${department.id}`, "dept-picto"),
        this.element("span", department.name, "dept-name"),
        this.element("span", level.code, "lvl-badge"),
        this.picto("i-arrow", "dept-arrow"),
      );
      button.addEventListener("click", this.onDepartmentOpen.bind(this, department.id));
      item.append(button);
      return item;
    });
    this.byId("department-list").replaceChildren(...items);
    if (this.openDepartment) {
      this.renderDepartmentPanel(state, this.openDepartment);
    }
  }

  /**
   * Open or close one department's panel.
   *
   * :param id: The department id.
   * :return: A promise that settles once the panel shows its free slots.
   */
  async onDepartmentOpen(id) {
    const state = this.latestState || await this.store.state();
    this.openDepartment = this.openDepartment === id ? null : id;
    for (const button of this.byId("department-list").querySelectorAll("button")) {
      button.setAttribute("aria-expanded", String(button.dataset.department === this.openDepartment));
    }
    if (!this.openDepartment) {
      this.byId("dept-panel").hidden = true;
      return;
    }
    await this.renderDepartmentPanel(state, id);
  }

  /**
   * One department's panel: level, about, specialists, languages and next free slots.
   *
   * :param state: The public state.
   * :param id: The department id.
   * :return: A promise that settles once the free slots show.
   */
  async renderDepartmentPanel(state, id) {
    const department = state.departments.find((item) => item.id === id);
    const panel = this.byId("dept-panel");
    if (!department) {
      panel.hidden = true;
      return;
    }
    const level = HospitalPage.levelOf(department.location);
    panel.className = `dept-panel zone-${department.id}`;
    const head = this.element("div", "", "dept-panel-head");
    head.append(this.picto(`p-${department.id}`, "dept-picto"), this.element("h3", department.name), this.element("span", level.code, "lvl-badge"));
    const parts = [head, this.element("p", department.location, "where"), this.element("p", department.about)];
    if (department.specialists.length) {
      const list = this.element("ul", "", "doctors");
      for (const specialist of department.specialists) {
        const item = this.element("li");
        item.append(this.element("strong", specialist.name), this.element("span", `Clinics ${specialist.clinicDays.join(", ")}`, "days"));
        const chips = this.element("span", "", "chips");
        for (const language of specialist.languages) {
          chips.append(this.element("span", language, "chip"));
        }
        item.append(chips);
        list.append(item);
      }
      const languages = [...new Set(department.specialists.flatMap((item) => item.languages))].sort();
      parts.push(this.element("h4", "Specialists"), list, this.element("p", `Languages spoken here: ${languages.join(", ")}.`, "detail"));
    } else if (department.id === "emergency") {
      parts.push(this.element("p", this.liveNumbers ? `Wait now: ${state.er.waitLabel}, ${state.er.patientsWaiting} waiting. No booked clinics: come straight in.` : "No booked clinics: come straight in.", "answer"));
    }
    const slots = this.element("div", "", "next-slots");
    if (department.bookable && this.liveTools) {
      slots.append(this.element("p", "Looking for the next free slots…", "note"));
    }
    parts.push(slots);
    panel.replaceChildren(...parts);
    panel.hidden = false;
    if (!department.bookable || !this.liveTools) {
      return;
    }
    const answer = await this.findSlots({department: department.id});
    if (this.openDepartment !== id) {
      return;
    }
    if (!answer.ok || !answer.slots.length) {
      slots.replaceChildren(this.element("p", answer.ok ? "No free slots in the next week." : answer.reason, "note"));
      return;
    }
    const list = this.element("ul", "", "slots");
    for (const slot of answer.slots.slice(0, 4)) {
      list.append(this.element("li", `${slot.dateLabel} ${slot.time} · ${slot.specialist}`));
    }
    const more = this.element("a", "More slots and filters", "more");
    more.setAttribute("href", "#specialists");
    more.addEventListener("click", () => {
      this.byId("slot-department").value = department.id;
    });
    slots.replaceChildren(this.element("h4", `Next free slots (${answer.count} this week)`), list, more);
  }

  /**
   * The amenities as a visitor guide, and visiting hours by ward.
   *
   * :param state: The public state.
   */
  renderAmenities(state) {
    const zoneOf = new Map(state.departments.map((item) => [item.name, item.id]));
    const visiting = [];
    for (const row of state.visitingHours) {
      const term = this.element("dt", "", `zone-${zoneOf.get(row.department) || "none"}`);
      term.append(this.element("span", "", "zone-dot"), this.element("span", row.ward), this.element("span", row.bedType, "bed-kind"));
      visiting.push(term, this.element("dd", row.hours));
    }
    this.byId("visiting-list").replaceChildren(...visiting);
    const items = state.amenities.map((amenity) => {
      const item = this.element("li", "", `amenity amenity-${amenity.key}`);
      const head = this.element("div", "", "amenity-head");
      head.append(this.picto(`p-${amenity.key}`, "amenity-picto"), this.element("h4", amenity.name));
      item.append(head);
      if (amenity.key === "parking" && this.liveNumbers) {
        const big = this.element("p", "", "big-number");
        big.append(this.element("strong", String(amenity.spacesFree)), this.element("span", ` of ${amenity.spacesTotal} spaces free`));
        const meter = this.element("div", "", "bar");
        const used = amenity.spacesTotal ? Math.round(((amenity.spacesTotal - amenity.spacesFree) / amenity.spacesTotal) * 100) : 100;
        meter.setAttribute("style", `--used: ${used}%`);
        item.append(big, meter, this.element("p", amenity.fee, "detail"));
      }
      item.append(this.element("p", amenity.summary));
      if (amenity.hours) {
        item.append(this.element("p", amenity.hours, "detail hours"));
      }
      if (amenity.languages) {
        const chips = this.element("p", "", "chips");
        for (const language of amenity.languages) {
          chips.append(this.element("span", language, "chip"));
        }
        item.append(chips);
      }
      return item;
    });
    this.byId("amenity-list").replaceChildren(...items);
  }

  /** Show the partner organisations with links to their own pages. */
  renderPartners() {
    const items = HospitalData.PARTNERS.map((partner) => {
      const item = this.element("li");
      const link = this.element("a", partner.name);
      link.setAttribute("href", partner.url);
      item.append(link, this.element("p", partner.role));
      return item;
    });
    this.byId("partner-list").replaceChildren(...items);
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
    const range = result.dateFrom === result.dateTo
      ? HospitalRules.dateLabel(result.dateFrom)
      : `${HospitalRules.dateLabel(result.dateFrom)} to ${HospitalRules.dateLabel(result.dateTo)}`;
    const heading = `${result.count} free ${result.department} slots, ${range}${result.language ? `, with a doctor who speaks ${result.language}` : ""}.`;
    if (!result.slots.length) {
      panel.replaceChildren(this.element("p", heading, "answer"), this.element("p", `Doctors here speak: ${result.languagesInDepartment.join(", ")}.`, "note"));
      return;
    }
    const list = this.element("ul", "", "slots");
    for (const slot of result.slots) {
      list.append(this.element("li", `${slot.dateLabel} ${slot.time} · ${slot.specialist} (${slot.languages.join(", ")})`));
    }
    const parts = [this.element("p", heading, "answer"), list];
    if (result.shown < result.count) {
      parts.push(this.element("p", `Showing the first ${result.shown}. Pick a date to see the rest.`, "note"));
    }
    parts.push(this.element("p", result.howToBook, "note"));
    panel.replaceChildren(...parts);
  }

  /**
   * :param event: The slot form's submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onSlotSearch(event) {
    event.preventDefault();
    const args = {department: this.byId("slot-department").value};
    const date = this.byId("slot-date").value;
    const language = this.byId("slot-language").value.trim();
    if (date) {
      args.date = date;
    }
    if (language) {
      args.language = language;
    }
    this.latestSearch = args;
    this.renderSlots(await this.findSlots(args));
  }

  /**
   * Open the staff view with the code the visitor typed.
   *
   * :param event: The staff form's submit event.
   * :return: A promise that settles once the view shows or the error does.
   */
  async onStaffOpen(event) {
    event.preventDefault();
    const code = this.byId("staff-code").value;
    const overview = await this.store.staff(code, "GET", "staff/overview");
    if (overview.ok === false) {
      this.byId("staff-error").textContent = overview.reason;
      return;
    }
    this.staffCode = code;
    this.byId("staff-code").value = "";
    this.byId("staff-error").textContent = "";
    this.byId("staff-message").textContent = "";
    this.renderStaff(overview);
    this.byId("staff-panel").hidden = false;
    this.announce(true, "desk");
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
   * Read the staff overview again.
   *
   * :return: A promise that settles once it shows.
   */
  async onStaffRefresh() {
    if (!this.staffCode) {
      return;
    }
    const overview = await this.store.staff(this.staffCode, "GET", "staff/overview");
    if (overview.ok === false) {
      this.byId("staff-message").textContent = overview.reason;
      return;
    }
    this.renderStaff(overview);
  }

  /** Forget the staff code and hide the staff view. */
  onStaffClose() {
    this.staffCode = null;
    this.byId("staff-panel").hidden = true;
    this.byId("staff-appointments").replaceChildren();
    this.byId("staff-claims").replaceChildren();
    this.byId("staff-blood").replaceChildren();
    this.announce(false, "desk");
  }

  /**
   * Show appointments, claims and blood requests in the staff view.
   *
   * :param overview: The server's staff overview.
   */
  renderStaff(overview) {
    const appointments = overview.appointments.map((appointment) => {
      const line = this.element("tr");
      line.append(
        this.element("td", appointment.id, "mono"),
        this.element("td", appointment.patientId, "mono"),
        this.element("td", `${HospitalRules.dateLabel(appointment.date)} ${appointment.time}`),
        this.element("td", `${appointment.department}, ${appointment.specialist}`),
        this.element("td", appointment.status),
      );
      const cell = this.element("td");
      if (appointment.status === "booked") {
        cell.append(...this.completeControls(appointment));
      } else if (appointment.claim) {
        cell.textContent = `Claim ${appointment.claim.code}: ${appointment.claim.status}`;
      } else if (appointment.claimNote) {
        cell.textContent = appointment.claimNote;
      }
      line.append(cell);
      return line;
    });
    this.byId("staff-appointments").replaceChildren(...(appointments.length ? appointments : [this.emptyRow(6, "No appointments yet. Patients book on this page or through CareRelay; load demo data from the CareRelay hub to see an example.")]));
    const claims = overview.claims.map((claim) => {
      const line = this.element("tr");
      const status = claim.status === "sent"
        ? `sent ${claim.sentAt ? claim.sentAt.slice(0, 16).replace("T", " ") : ""}`
        : `${claim.status}${claim.lastError ? ` (${claim.lastError}; ${claim.attempts} tries)` : ""}`;
      line.append(
        this.element("td", claim.code, "mono"),
        this.element("td", `${claim.patientId} · ${claim.memberNumber}`, "mono"),
        this.element("td", claim.services.map((line) => `${line.code} × ${line.quantity}`).join(", ")),
        this.element("td", claim.total),
        this.element("td", status, `status-${claim.status}`),
      );
      return line;
    });
    this.byId("staff-claims").replaceChildren(...(claims.length ? claims : [this.emptyRow(5, "No bills yet. A bill goes to the patient's claim basket when a visit is completed.")]));
    const blood = overview.bloodRequests.map((request) => {
      const line = this.element("tr");
      const donors = request.donorsStatus === "not_needed" ? "not asked (routine)" : `${request.donorsStatus}${request.lastError ? ` (${request.lastError})` : ""}`;
      line.append(
        this.element("td", request.ref, "mono"),
        this.element("td", `${request.units} × ${request.bloodGroup} ${HospitalData.BLOOD_COMPONENTS[request.component].toLowerCase()}`),
        this.element("td", HospitalData.BLOOD_URGENCY[request.urgency].label),
        this.element("td", request.neededBy.slice(0, 16).replace("T", " ")),
        this.element("td", donors, `status-${request.donorsStatus}`),
      );
      return line;
    });
    this.byId("staff-blood").replaceChildren(...(blood.length ? blood : [this.emptyRow(5, "No blood requests yet.")]));
  }

  /**
   * The inputs and button that complete one appointment.
   *
   * :param appointment: The booked appointment.
   * :return: The elements.
   */
  completeControls(appointment) {
    const days = this.element("input", "", "days");
    days.setAttribute("type", "number");
    days.setAttribute("min", "0");
    days.setAttribute("max", "60");
    days.setAttribute("aria-label", `Inpatient days for ${appointment.id}`);
    days.value = "0";
    const viaEr = this.element("input");
    viaEr.setAttribute("type", "checkbox");
    viaEr.setAttribute("aria-label", `${appointment.id} came through Emergency`);
    const erLabel = this.element("label", "", "check");
    erLabel.append(viaEr, " via ER");
    const button = this.element("button", "Mark completed", "small");
    button.setAttribute("type", "button");
    button.addEventListener("click", this.onComplete.bind(this, appointment.id, days, viaEr));
    return [days, this.element("span", " days ", "unit"), erLabel, button];
  }

  /**
   * Complete an appointment: the server marks it and puts its bill in the patient's claim basket.
   *
   * :param id: The appointment id.
   * :param days: The inpatient days input.
   * :param viaEr: The "via ER" checkbox.
   * :return: A promise that settles once the view shows the result.
   */
  async onComplete(id, days, viaEr) {
    const body = {admitDays: Number(days.value || 0), viaEmergency: Boolean(viaEr.checked)};
    const result = await this.store.staff(this.staffCode, "POST", `appointments/${encodeURIComponent(id)}/complete`, body);
    const message = this.byId("staff-message");
    if (result.ok === false) {
      message.textContent = result.reason;
      return;
    }
    message.textContent = result.claim
      ? `${id} completed. Bill ${result.claim.code} for ${result.claim.total} is in the patient's claim basket: ${result.claim.status}.`
      : `${id} completed. ${result.claimNote}`;
    await this.onStaffRefresh();
  }

  /**
   * Raise a blood request from the staff form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the view shows the result.
   */
  async onBloodRequest(event) {
    event.preventDefault();
    const body = {
      bloodGroup: this.byId("blood-group").value,
      component: this.byId("blood-component").value,
      units: Number(this.byId("blood-units").value),
      urgency: this.byId("blood-urgency").value,
    };
    if (this.byId("blood-ward").value) {
      body.wardId = this.byId("blood-ward").value;
    }
    const result = await this.store.staff(this.staffCode, "POST", "blood-requests", body);
    if (result.ok === false) {
      this.byId("blood-error").textContent = result.reason;
      return;
    }
    this.byId("blood-error").textContent = "";
    this.byId("staff-message").textContent = `Blood request ${result.request.ref} stored. Donor Circle: ${result.request.donorsStatus.replace("_", " ")}.`;
    await this.onStaffRefresh();
  }

  /**
   * Put this hospital's demo data back to its start (staff only), after a confirmation.
   *
   * :return: A promise that settles once the view shows the result.
   */
  async onStaffReset() {
    if (!this.staffCode) {
      return;
    }
    const ask = globalThis.confirm;
    if (typeof ask === "function" && !ask("Reset this hospital's demo data? Completed appointments, claims and blood requests made since the start are removed.")) {
      return;
    }
    const result = await this.store.staff(this.staffCode, "POST", "staff/reset-demo");
    const message = this.byId("staff-message");
    if (result.ok === false) {
      message.textContent = result.reason;
      return;
    }
    message.textContent = `Demo data reset: ${result.reset.appointments} seeded appointments, ${result.reset.slots} clinic slots, no claims or blood requests.`;
    this.renderStaff(result);
    await this.render();
  }

  /** :return: The theme the visitor chose before ("light" or "dark"), or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("alderbrook-theme") || null;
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
    toggle.textContent = dark ? "Light signs" : "Dark signs";
  }

  /** Switch between light and dark signs and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    try {
      globalThis.localStorage?.setItem("alderbrook-theme", next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
    this.showTheme(next);
  }

  /**
   * :param id: The element's id.
   * :return: The element.
   */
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
   * :param tag: The tag name.
   * :param text: Its text.
   * :param className: Its class, if any.
   * :return: The element.
   */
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
