import { LabData } from "./lab-data.js";
import { LabRules } from "./lab-rules.js";

/**
 * Connects index.html to the lab's data, rules and store.
 *
 * The page's forms call the same operations the assistant calls: getState, getTestInfo
 * and findSlots. All three only read: they change nothing and never move focus. The form
 * handlers show their answers. A refusal comes back as {ok: false, reason, field}.
 */
export class LabPage {
  /** The page elements that show the lab's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    orders: "fact-orders",
    results: "fact-results",
    claims: "fact-claims",
    homeCollection: "fact-home",
    walkIn: "fact-walkin",
    disclaimer: "fact-disclaimer",
  };

  /** The catalogue's filter chips: [id, label, test predicate]. */
  static FILTERS = [
    ["all", "All", () => true],
    ["draw", "Blood draw", (test) => test.service === "draw"],
    ["imaging", "Imaging", (test) => test.service !== "draw"],
    ["fasting", "Fasting", (test) => Boolean(test.fastingHours)],
    ["home", "Home collection", (test) => test.homeCollection],
    ["referral", "Referral / pre-approval", (test) => test.referralRequired || Boolean(test.preApproval)],
    ["claimed", "Claimable in your hub", (test) => test.claimable],
  ];

  /** Made-up example values for the report viewer: never a patient's result. */
  static EXAMPLES = {
    "LAB-LIPID": {total: 5.6, ldl: 3.4, hdl: 1.3, triglycerides: 1.2},
    "LAB-CBC": {haemoglobin: 11.4, wbc: 6.8, platelets: 412, mcv: 84},
    "LAB-HBA1C": {hba1c: 44},
    "CPD-TSH": {tsh: 2.1},
  };

  /** Tube cap colour by test, as the sample rack shows it. */
  static CAPS = {"LAB-CBC": "lav", "LAB-HBA1C": "lav", "LAB-LIPID": "gold", "CPD-TSH": "gold"};

  /**
   * :param doc: The page's document.
   * :param store: The lab store (LabStore or LiveLabStore).
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // What the slot finder and the preparation guide last showed, for the state reader.
    this.lastSearch = null;
    this.lastInfo = null;
    this.filter = "all";
    // Whether this page has the preparation guide and the slot finder (the public page does not).
    this.liveTools = false;
  }

  /**
   * Fill the facts, the catalogue, the sites and the form choices, and connect the forms.
   *
   * :return: A promise that settles once the store knows where its data comes from.
   */
  start() {
    for (const [name, id] of Object.entries(LabPage.FACT_IDS)) {
      this.byId(id).textContent = LabData.FACTS[name];
    }
    for (const id of ["hub-link", "hub-cta", "care-cta"]) {
      this.maybe(id)?.setAttribute("href", LabData.LINKS.hub);
    }
    // The public page no longer carries the preparation guide, the slot finder or the visit finder:
    // patients use the patient hub. The code stays for a page that has them.
    this.liveTools = Boolean(this.maybe("slot-form"));
    this.renderFilters();
    this.renderCatalogue();
    this.renderReportTabs();
    this.renderSites();
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    if (this.liveTools) {
      const tests = Object.entries(LabData.TESTS).map(([code, test]) => [code, `${test.name} (${code})`]);
      this.fill("info-test", tests);
      this.fill("slot-test", tests);
      this.fill("slot-place", [["site", "At a Clearpath site"], ["home", "Home collection"]]);
      this.fill("slot-site", [["", "Any site that does the test"], ...Object.entries(LabData.SITES).map(([id, site]) => [id, site.name])]);
      this.fill("slot-area", [["", "Any area"], ...Object.entries(LabData.HOME_AREAS).map(([id, area]) => [id, area.name])]);
      this.byId("slot-test").value = "LAB-LIPID";
      this.renderWindow();
      this.byId("place-site").addEventListener("click", () => this.setPlace("site"));
      this.byId("place-home").addEventListener("click", () => this.setPlace("home"));
      this.byId("info-form").addEventListener("submit", this.onInfo.bind(this));
      this.byId("slot-form").addEventListener("submit", this.onSlots.bind(this));
      this.byId("slot-place").addEventListener("change", this.onPlace.bind(this));
      this.onPlace();
    }
    return this.store.probe().then(() => this.renderNotice());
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

  /**
   * Describe the lab without a page, as the bridge needs: facts, dates, tests, sites and
   * home-collection areas. Never a patient's data.
   *
   * :param dataSource: Where slots come from: the lab's server or demo data.
   * :return: Plain JSON data.
   */
  static stateOf(dataSource) {
    const window = LabRules.window();
    return {
      dataSource: dataSource,
      lab: {name: "Clearpath Diagnostics", ...LabData.FACTS},
      today: {date: window.today, label: window.todayLabel},
      bookableDates: {first: window.first, firstLabel: window.firstLabel, last: window.last, lastLabel: window.lastLabel},
      tests: Object.entries(LabData.TESTS).map(([code, test]) => ({
        code: code,
        name: test.name,
        price: LabData.price(test.priceCents),
        service: LabData.SERVICES[test.service].label,
        fasting: test.fastingHours ? `${test.fastingHours} hours` : "No",
        turnaround: test.turnaround,
        homeCollection: test.homeCollection,
        referralRequired: test.referralRequired,
        insurerPreApproval: Boolean(test.preApproval),
        claimedFromInsurer: test.claimable,
      })),
      sites: Object.entries(LabData.SITES).map(([id, site]) => ({
        siteId: id,
        name: site.name,
        address: site.address,
        note: site.note,
        hours: Object.entries(site.hours).map(([service, hours]) => ({service: LabData.SERVICES[service].label, hours: LabRules.hoursText(hours)})),
      })),
      homeCollection: {
        fee: LabData.price(LabData.HOME_FEE_CENTS),
        areas: Object.entries(LabData.HOME_AREAS).map(([id, area]) => ({
          areaId: id,
          name: area.name,
          days: LabData.dayText(area.days),
          windows: area.windows.map((window) => `${window.start}–${window.end}`),
        })),
      },
      fastingSlotsStartBy: LabData.FASTING_LATEST_START,
      links: {
        patientHub: LabData.LINKS.hub,
        insurer: LabData.LINKS.insurer,
        registry: LabData.LINKS.registry,
      },
    };
  }

  /**
   * Read the page's state: the lab, and what the slot finder and preparation guide show.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    await this.store.probe();
    return {
      ...LabPage.stateOf(this.store.dataSource),
      slotSearchOnThisPage: this.lastSearch ? structuredClone(this.lastSearch) : null,
      testShownInGuide: this.lastInfo,
    };
  }

  /**
   * Describe one test. Changes nothing.
   *
   * :param args: {testCode}.
   * :return: A promise of the description, or of {ok: false, reason, field}.
   */
  async getTestInfo(args) {
    return LabRules.testInfo(args.testCode);
  }

  /**
   * Find free slots. Changes nothing on the page.
   *
   * :param args: testCode, date, place and optionally siteId or areaId.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findSlots(args) {
    if (args.place === "site" && args.areaId) {
      return {ok: false, reason: "An area is only for home collection. Leave it out, or choose home collection.", field: "areaId"};
    }
    if (args.place === "home" && args.siteId) {
      return {ok: false, reason: "A site is only for collection at a Clearpath site. Leave it out, or choose a site.", field: "siteId"};
    }
    return this.store.findSlots(args);
  }

  /** v2: find tests by name ({query}). Changes nothing. */
  async findTests(args) {
    return this.store.visits("tests", {q: args.query});
  }

  /** v2: the earliest free visit slots ({tests?, count?}). Changes nothing. */
  async earliestSlots(args) {
    return this.store.visits("earliest", args);
  }

  /** v2: free visit slots on a date ({date, tests?}). Changes nothing. */
  async slotsOnDate(args) {
    return this.store.visits("day", args);
  }

  /** v2: is a date and time free ({date, time, tests?}). Changes nothing. */
  async checkSlot(args) {
    return this.store.visits("check", args);
  }

  /** The v2 reads by action name, for site-actions.js and the bridge. */
  static V2_METHODS = {find_tests: "findTests", earliest_slots: "earliestSlots", slots_on_date: "slotsOnDate", check_slot: "checkSlot"};

  /**
   * Show the catalogue's filter chips.
   */
  renderFilters() {
    this.byId("tests-filter").replaceChildren(...LabPage.FILTERS.map(([id, label]) => {
      const chip = this.element("button", label, "chip");
      chip.type = "button";
      chip.dataset.filter = id;
      chip.setAttribute("aria-pressed", String(id === this.filter));
      chip.addEventListener("click", () => {
        this.filter = id;
        this.renderFilters();
        this.renderCatalogue();
      });
      return chip;
    }));
  }

  /**
   * Show the test catalogue as spec sheets: sample, a preparation timeline, turnaround,
   * price, home collection and the referral and pre-approval flags. Cards the filter does
   * not match are hidden, so there is always one card per test.
   */
  renderCatalogue() {
    const keep = LabPage.FILTERS.find(([id]) => id === this.filter)[2];
    const cards = [];
    let shown = 0;
    for (const [code, test] of Object.entries(LabData.TESTS)) {
      const card = this.element("article", "", "test-card");
      card.hidden = !keep(test);
      shown += card.hidden ? 0 : 1;
      const head = this.element("header", "", "test-head");
      const icon = this.element("span", "", test.service === "draw" ? `tube cap-${LabPage.CAPS[code] || "cyan"}` : "scan");
      icon.setAttribute("aria-hidden", "true");
      head.append(icon, this.element("span", code, "code"), this.element("span", LabData.price(test.priceCents), "price"));
      const flags = this.element("p", "", "flags");
      const tags = [
        [test.fastingHours, `FAST ${test.fastingHours} H`, "flag-fast"],
        [test.homeCollection, "HOME OK", "flag-home"],
        [test.referralRequired, "REFERRAL", "flag-ref"],
        [test.preApproval, "PRE-APPROVAL", "flag-pa"],
        [!test.claimable, "SELF-PAY", "flag-pay"],
      ];
      for (const [on, text, name] of tags) {
        if (on) {
          flags.append(this.element("span", text, `flag ${name}`));
        }
      }
      const facts = this.element("table", "", "spec");
      const lines = [
        ["Sample", test.sample],
        ["Turnaround", test.turnaround],
        ["Home", test.homeCollection ? "Home collection possible" : "At a Clearpath site only"],
        ["Needs", [test.referralRequired ? "Doctor's referral" : "Doctor's order", test.preApproval ? "insurer pre-approval" : ""].filter(Boolean).join(" + ")],
        ["Insurance", test.claimable ? "You can claim it in your hub" : "Self-pay"],
        ["Measures", test.analytes.map((analyte) => analyte.label).join(", ")],
      ];
      for (const [label, value] of lines) {
        const row = this.element("tr");
        const name = this.element("th", label);
        name.setAttribute("scope", "row");
        row.append(name, this.element("td", value));
        facts.append(row);
      }
      card.append(head, this.element("h3", test.name), flags, this.prepTimeline(test), this.element("p", test.preparation, "prep"), facts);
      cards.push(card);
    }
    this.byId("tests-list").replaceChildren(...cards);
    this.byId("tests-count").textContent = `${shown} of ${cards.length} tests`;
  }

  /**
   * A test's preparation as a timeline of the 12 hours before the slot: for a fasting
   * test a bar from 12 h (or its shorter minimum) to the slot, water only.
   *
   * :param test: A catalogue test.
   * :return: The timeline element.
   */
  prepTimeline(test) {
    const box = this.element("div", "", "prep-line");
    const track = this.element("div", "", "prep-track");
    track.setAttribute("aria-hidden", "true");
    if (test.fastingHours) {
      const [least, most] = String(test.fastingHours).split(/[–-]/).map(Number);
      const from = Math.min(most || least, 12);
      const bar = this.element("span", "", "prep-bar");
      // The hatched start is the optional part: 10–12 h means at least 10, ideally 12.
      bar.setAttribute("style", `--from: ${((12 - from) / 12 * 100).toFixed(1)}%; --soft: ${((from - least) / from * 100).toFixed(1)}%`);
      track.append(bar);
    } else {
      track.className = "prep-track prep-none";
    }
    const scale = this.element("p", "", "prep-scale");
    scale.append(this.element("span", "−12 h"), this.element("span", "−6 h"), this.element("span", "SLOT"));
    const text = test.fastingHours ? `Fast ${test.fastingHours} h before the slot: water only.` : "No fasting: eat and drink as usual.";
    box.append(this.element("p", text, "prep-label"), track, scale);
    return box;
  }

  /**
   * Show the example report's tabs, and the first example.
   */
  renderReportTabs(chosen = "LAB-LIPID") {
    this.byId("report-tabs").replaceChildren(...Object.keys(LabPage.EXAMPLES).map((code) => {
      const tab = this.element("button", LabData.TESTS[code].name, "chip");
      tab.type = "button";
      tab.setAttribute("aria-pressed", String(code === chosen));
      tab.addEventListener("click", () => this.renderReportTabs(code));
      return tab;
    }));
    this.renderReport(chosen);
  }

  /**
   * Show a made-up example report like a lab printout: each value with its reference
   * range as a bar and an H or L flag.
   *
   * :param code: The test code of the example.
   */
  renderReport(code) {
    const test = LabData.TESTS[code];
    const values = LabPage.EXAMPLES[code];
    const head = this.element("div", "", "print-head");
    head.append(
      this.element("p", "CLEARPATH DIAGNOSTICS · LABORATORY REPORT", "print-title"),
      this.element("p", `EXAMPLE ONLY · NOT A PATIENT RESULT · ${code} · ${test.name}`, "print-meta"),
    );
    const table = this.element("table", "", "print-table");
    const top = this.element("tr");
    for (const label of ["Analyte", "Result", "Unit", "Reference", "Range", "Flag"]) {
      const cell = this.element("th", label);
      cell.setAttribute("scope", "col");
      top.append(cell);
    }
    const thead = this.element("thead");
    thead.append(top);
    const body = this.element("tbody");
    let flagged = 0;
    for (const analyte of test.analytes) {
      const value = values[analyte.key];
      const flag = analyte.high !== null && value > analyte.high ? "H" : (analyte.low !== null && value < analyte.low ? "L" : "");
      flagged += flag ? 1 : 0;
      const row = this.element("tr", "", flag ? `flag-row flag-${flag}` : "");
      const name = this.element("th", analyte.label);
      name.setAttribute("scope", "row");
      const range = analyte.low !== null && analyte.high !== null ? `${analyte.low}–${analyte.high}` : (analyte.high !== null ? `< ${analyte.high}` : `> ${analyte.low}`);
      const barCell = this.element("td", "", "range-cell");
      barCell.append(this.rangeBar(analyte, value, flag));
      row.append(name, this.element("td", String(value), "value"), this.element("td", analyte.unit), this.element("td", range), barCell, this.element("td", flag || "—", "flag-cell"));
      body.append(row);
    }
    table.append(thead, body);
    const foot = this.element("p", `${flagged} of ${test.analytes.length} values outside the reference range. H = above, L = below. A flag is not a diagnosis: your doctor reads the report with you.`, "print-foot");
    this.byId("report-sheet").replaceChildren(head, table, foot);
  }

  /**
   * One value on its reference range: the normal band and a marker.
   *
   * :param analyte: The analyte with low and high (either may be null).
   * :param value: The example value.
   * :param flag: "H", "L" or "".
   * :return: The bar element.
   */
  rangeBar(analyte, value, flag) {
    const {low, high} = analyte;
    let min = 0;
    let max;
    if (low !== null && high !== null) {
      const span = high - low;
      min = Math.max(0, low - span * 0.6);
      max = high + span * 0.6;
    } else if (high !== null) {
      max = high * 1.6;
    } else {
      max = low * 2.5;
    }
    const at = (number) => Math.min(98, Math.max(2, ((number - min) / (max - min)) * 100)).toFixed(1);
    const bar = this.element("span", "", `range-bar${flag ? " out" : ""}`);
    bar.setAttribute("aria-hidden", "true");
    bar.setAttribute("style", `--lo: ${low !== null ? at(low) : 0}%; --hi: ${high !== null ? at(high) : 100}%; --at: ${at(value)}%`);
    bar.append(this.element("span", "", "band"), this.element("span", "", "mark"));
    return bar;
  }

  /**
   * Show the sites with their hours, and the home-collection areas.
   */
  renderSites() {
    const sites = [];
    for (const site of Object.values(LabData.SITES)) {
      const card = this.element("article", "", "site-card");
      const hours = this.element("dl", "", "hours");
      for (const [service, entries] of Object.entries(site.hours)) {
        hours.append(this.element("dt", LabData.SERVICES[service].label), this.element("dd", LabRules.hoursText(entries).join(" · ")));
      }
      card.append(this.element("h3", site.name), this.element("p", site.address, "address"), this.element("p", site.note, "note"), hours);
      sites.push(card);
    }
    this.byId("sites-list").replaceChildren(...sites);
    const rows = [];
    for (const area of Object.values(LabData.HOME_AREAS)) {
      const row = this.element("tr");
      row.append(
        this.element("th", area.name),
        this.element("td", LabData.dayText(area.days)),
        this.element("td", area.windows.map((window) => `${window.start}–${window.end}`).join(", ")),
      );
      rows.push(row);
    }
    this.byId("areas-rows").replaceChildren(...rows);
    this.byId("home-fee").textContent = LabData.price(LabData.HOME_FEE_CENTS);
  }

  /**
   * Set the slot finder's date limits from today's date.
   */
  renderWindow() {
    const window = LabRules.window();
    const date = this.byId("slot-date");
    date.setAttribute("min", window.first);
    date.setAttribute("max", window.last);
    date.value = window.first;
    this.byId("slot-window").textContent = `Bookable from ${window.firstLabel} to ${window.lastLabel}.`;
  }

  /**
   * Show the note about the data source, if any.
   */
  renderNotice() {
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /**
   * Show one test in the preparation guide.
   *
   * :param info: The answer from getTestInfo.
   */
  renderInfo(info) {
    const panel = this.byId("info-result");
    if (!info.ok) {
      panel.replaceChildren(this.element("p", info.reason, "error"));
      return;
    }
    const list = this.element("dl", "", "readout");
    const lines = [
      ["Measures", info.measures.join(", ")],
      ["Sample", info.sample],
      ["Preparation", info.preparation],
      ["Fasting", info.fasting],
      ["Turnaround", info.turnaround],
      ["Price", info.price],
      ["Home collection", info.homeCollection ? `Yes, ${info.homeCollectionFee} extra` : "No"],
      ["Where", info.sites.map((site) => `${site.name} (${site.hours.join(", ")})`).join("; ")],
    ];
    for (const [label, value] of lines) {
      list.append(this.element("dt", label), this.element("dd", value));
    }
    const notes = this.element("ul", "", "notes");
    for (const note of info.notes) {
      notes.append(this.element("li", note));
    }
    panel.replaceChildren(this.element("h3", info.name), list, notes);
  }

  /**
   * Show a slot search in the slot finder.
   *
   * :param result: The answer from findSlots.
   */
  renderSlots(result, args = {}) {
    const panel = this.byId("slot-result");
    this.byId("slot-error").textContent = result.ok ? "" : result.reason;
    if (!result.ok) {
      panel.replaceChildren();
      return;
    }
    const fasting = Boolean(LabData.TESTS[args.testCode]?.fastingHours);
    const latest = LabRules.minutes(LabData.FASTING_LATEST_START);
    const parts = [this.element("p", `${result.test.name} · ${result.dateLabel} · ${result.slots.length} free ${result.slots.length === 1 ? "slot" : "slots"}`, "answer")];
    if (result.slots.length) {
      const list = this.element("ul", "", "slots");
      for (const slot of result.slots) {
        const early = LabRules.minutes(slot.time) <= latest;
        const item = this.element("li", "", fasting && early ? "fast-ok" : "");
        item.append(
          this.element("span", result.place === "home" ? `${slot.time}–${slot.end}` : slot.time, "time"),
          this.element("span", slot.where, "where"),
          this.element("span", `${slot.placesLeft} left`, "left"),
        );
        list.append(item);
      }
      parts.push(list, this.dayTrace(result, fasting));
    } else if (result.nextDatesWithSlots) {
      const next = result.nextDatesWithSlots.map((day) => `${day.dateLabel} (from ${day.first})`).join("; ");
      parts.push(this.element("p", next ? `Next dates with free slots: ${next}.` : "No free slots in the bookable range.", "note"));
    }
    for (const note of result.notes) {
      parts.push(this.element("p", note, "note"));
    }
    parts.push(this.element("p", result.howToBook, "how"));
    panel.replaceChildren(...parts);
  }

  /**
   * The day's slots on a 07:00–19:00 timeline, with the fasting window (slots that start
   * by 10:30) shaded for a fasting test.
   *
   * :param result: A findSlots answer with slots.
   * :param fasting: True for a fasting test.
   * :return: The timeline element.
   */
  dayTrace(result, fasting) {
    const from = 7 * 60;
    const span = 12 * 60;
    const at = (minutes) => `${Math.min(100, Math.max(0, ((minutes - from) / span) * 100)).toFixed(2)}%`;
    const box = this.element("div", "", "day-trace");
    box.setAttribute("aria-hidden", "true");
    const track = this.element("div", "", "trace-track");
    if (fasting) {
      const band = this.element("span", `FASTING ≤ ${LabData.FASTING_LATEST_START}`, "fast-band");
      band.setAttribute("style", `--w: ${at(LabRules.minutes(LabData.FASTING_LATEST_START) + 15)}`);
      track.append(band);
    }
    for (const slot of result.slots) {
      const tick = this.element("span", "", "tick");
      tick.setAttribute("style", `--at: ${at(LabRules.minutes(slot.time))}`);
      track.append(tick);
    }
    const scale = this.element("p", "", "trace-scale");
    for (const hour of ["07", "10", "13", "16", "19"]) {
      scale.append(this.element("span", hour));
    }
    box.append(track, scale);
    return box;
  }

  /**
   * Handle the preparation guide's form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onInfo(event) {
    event.preventDefault();
    const info = await this.getTestInfo({testCode: this.byId("info-test").value});
    this.lastInfo = info.ok ? info.code : null;
    this.renderInfo(info);
  }

  /**
   * Show the site or the area choice, whichever fits the chosen place.
   */
  onPlace() {
    const home = this.byId("slot-place").value === "home";
    this.byId("slot-site-field").hidden = home;
    this.byId("slot-area-field").hidden = !home;
    this.byId("place-site").setAttribute("aria-pressed", String(!home));
    this.byId("place-home").setAttribute("aria-pressed", String(home));
  }

  /**
   * The site / home toggle: set the place and show its choice.
   *
   * :param place: "site" or "home".
   */
  setPlace(place) {
    this.byId("slot-place").value = place;
    this.onPlace();
  }

  /** :return: The theme this browser chose before, or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("clearpath-theme") || null;
    } catch {
      return null;
    }
  }

  /**
   * Graphite (dark) is the default; lab-white (light) is the variant.
   *
   * :param theme: "light", "dark" or null for the default.
   */
  showTheme(theme) {
    const light = theme === "light";
    this.doc.documentElement?.setAttribute("data-theme", light ? "light" : "dark");
    const button = this.byId("theme-toggle");
    button.setAttribute("aria-pressed", String(light));
    button.textContent = light ? "Graphite" : "Lab-white";
  }

  /** Switch the theme and remember it in this browser. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "dark" : "light";
    this.showTheme(next);
    try {
      globalThis.localStorage?.setItem("clearpath-theme", next);
    } catch {
      // Private windows may refuse storage; the theme still changes for this visit.
    }
  }

  /**
   * Handle the slot finder's form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onSlots(event) {
    event.preventDefault();
    const place = this.byId("slot-place").value;
    const args = {testCode: this.byId("slot-test").value, date: this.byId("slot-date").value, place: place};
    const choice = place === "home" ? this.byId("slot-area").value : this.byId("slot-site").value;
    if (choice) {
      args[place === "home" ? "areaId" : "siteId"] = choice;
    }
    const result = await this.findSlots(args);
    this.lastSearch = result.ok ? {args: args, freeSlots: result.slots.length, dateLabel: result.dateLabel} : null;
    this.renderSlots(result, args);
    this.renderNotice();
  }

  /**
   * Tell the rest of the page that a staff member signed in or out. sections.js swaps the tabs
   * and site.js switches the assistant's mode on these two events.
   *
   * :param signedIn: True for signed in.
   * :param role: The role, "staff" for the lab.
   */
  announce(signedIn, role = "staff") {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: role}}));
    }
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
   * :param id: The element's id.
   * :return: The element.
   */
  byId(id) {
    return this.doc.getElementById(id);
  }

  /**
   * Make an element with text and a class.
   *
   * :param tag: The tag name.
   * :param text: Its text.
   * :param className: Its class, if any.
   * :return: The element.
   */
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
