import { BloodData } from "./blood-data.js";
import { BloodRules } from "./blood-rules.js";

/**
 * Connects index.html to the stock store and the centre's rules.
 *
 * The page's forms call the same operations the assistant calls: getState,
 * checkAvailability, checkReservation and reserveUnits. All are async, because the
 * store may read the site's own server. An operation returns
 * {ok: false, reason, field} when it refuses, changes nothing then, and never moves
 * focus or resets a form: the form handlers do that.
 */
export class CentrePage {
  /** The page elements that show the centre's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    issueDesk: "fact-issue",
    donorSessions: "fact-donors",
    whoCanReserve: "fact-who",
    privacy: "fact-privacy",
    compatibility: "fact-compat",
    giving: "fact-giving",
  };

  /** Units that fill a blood-bag gauge: a full shelf for each component. */
  static SHELF = {red_cells: 40, platelets: 10, plasma: 24};

  /** Where this browser keeps the chosen theme. */
  static THEME_KEY = "alderbrook-theme";

  /** Minutes from a reservation to the courier leaving, and the steps before it. */
  static DISPATCH_STEPS = {
    emergency: {pick: 10, leave: 45},
    urgent: {pick: 30, leave: 120},
    routine: {pick: null, leave: null},
  };

  /**
   * Create the page controller.
   *
   * :param doc: The page's document.
   * :param store: The stock store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The latest reservation made in this tab, shown in the confirmation box.
    this.latest = null;
    // Reservations made from this page today, newest first, for the dispatch list.
    this.today = [];
    // The component the stock wall shows and the explorer matches, and the recipient.
    this.wallComponent = "red_cells";
    this.compatComponent = "red_cells";
    this.compatRecipient = "O+";
    // The latest stock snapshot the page showed.
    this.shown = null;
    // The compatibility chart is static information for the public; stock numbers join it only
    // after staff sign in (the page script announces that with the "staff-signed-in" event).
    this.stockInChart = false;
    // The staff code the signed-in staff member typed, kept in memory only.
    this.staffCode = "";
    // Called with the answer after the request form checked stock, and after a reservation.
    this.afterCheck = null;
    this.afterReserve = null;
  }

  /**
   * Fill the facts, the form choices and the stock board, and connect the forms.
   *
   * :return: A promise that settles once the stock board shows the stock.
   */
  start() {
    for (const [name, id] of Object.entries(CentrePage.FACT_IDS)) {
      const fact = this.maybe(id);
      if (fact) {
        fact.textContent = BloodData.FACTS[name];
      }
    }
    for (const id of ["hub-link", "hub-cta", "care-cta"]) {
      this.maybe(id)?.setAttribute("href", BloodData.LINKS?.hub || "https://carerelay-hub.vercel.app");
    }
    for (const id of ["check-group", "res-recipient", "res-unit-group"]) {
      this.fill(id, BloodData.GROUPS.map((group) => [group, group]));
    }
    for (const id of ["check-component", "res-component"]) {
      this.fill(id, Object.entries(BloodData.COMPONENTS).map(([value, label]) => [value, label]));
    }
    for (const id of ["check-urgency", "res-urgency"]) {
      this.fill(id, Object.entries(BloodData.URGENCY).map(([value, urgency]) => [value, urgency.label]));
    }
    for (const id of ["res-hospital", "plan-hospital", "req-hospital"]) {
      if (this.maybe(id)) {
        this.fill(id, Object.entries(BloodData.HOSPITALS).map(([value, name]) => [value, name]));
      }
    }
    this.fill("plan-urgency", Object.entries(BloodData.URGENCY).map(([value, urgency]) => [value, urgency.label]));
    for (const id of ["check-urgency", "res-urgency", "plan-urgency"]) {
      this.byId(id).value = "urgent";
    }
    this.byId("check-form").addEventListener("submit", this.onCheck.bind(this));
    this.byId("reserve-form").addEventListener("submit", this.onReserve.bind(this));
    this.byId("reset-demo").addEventListener("click", this.onResetDemo.bind(this));
    for (const component of Object.keys(BloodData.COMPONENTS)) {
      this.byId(`tab-${component}`).addEventListener("click", () => this.showWall(component));
    }
    for (const component of ["red_cells", "plasma"]) {
      this.byId(`compat-${component}`).addEventListener("click", () => this.showCompat(component, this.compatRecipient));
    }
    for (const id of ["plan-hospital", "plan-urgency"]) {
      this.byId(id).addEventListener("change", () => this.renderPlan());
    }
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    if (typeof this.doc.addEventListener === "function") {
      this.doc.addEventListener("staff-signed-in", () => this.showStockInChart(true));
      this.doc.addEventListener("staff-signed-out", () => this.showStockInChart(false));
    }
    this.renderPlan();
    return this.renderStock().then(() => this.loadToday());
  }

  /**
   * Show or hide the stock numbers in the compatibility chart.
   *
   * :param on: True for staff (numbers shown), false for the public chart.
   */
  showStockInChart(on) {
    this.stockInChart = on;
    this.showCompat(this.compatComponent, this.compatRecipient);
  }

  /**
   * :param id: An element id.
   * :return: The element, or null when this page does not have it (a test document throws for
   *   an unknown id, so that is caught too).
   */
  maybe(id) {
    try {
      return this.doc.getElementById(id);
    } catch {
      return null;
    }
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
   * Describe the stock of every group as plain data.
   *
   * :param snapshot: The stock snapshot.
   * :return: A list of rows, one per group, with units and level per component.
   */
  static stockRows(snapshot) {
    return BloodData.GROUPS.map((group) => {
      const row = {group: group};
      for (const component of Object.keys(BloodData.COMPONENTS)) {
        const units = snapshot.stock[component][group];
        row[component] = {units: units, level: BloodData.LEVEL_LABELS[BloodRules.level(component, units)]};
      }
      return row;
    });
  }

  /**
   * Describe the centre and its stock without a page, as the bridge needs.
   *
   * :param snapshot: The stock snapshot.
   * :param dataSource: Where the stock comes from: the centre's server or demo data.
   * :return: The centre's facts, choices, stock and stock version.
   */
  static stateOf(snapshot, dataSource) {
    return {
      dataSource: dataSource,
      centre: {name: "Alderbrook Blood Centre", ...BloodData.FACTS},
      components: BloodData.COMPONENTS,
      urgency: Object.fromEntries(Object.entries(BloodData.URGENCY).map(([id, urgency]) => [id, `${urgency.label}: ${urgency.dispatch}`])),
      hospitals: BloodData.HOSPITALS,
      maxUnitsPerReservation: BloodData.MAX_UNITS,
      stock: CentrePage.stockRows(snapshot),
      version: snapshot.version,
    };
  }

  /**
   * Read the page's state: the centre, its stock and the latest reservation made here.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    return {
      ...CentrePage.stateOf(await this.store.snapshot(), this.store.dataSource),
      latestReservationOnThisPage: this.latest ? {...this.latest} : null,
    };
  }

  /**
   * Check whether a request can be filled. Changes nothing.
   *
   * :param args: recipientGroup, component, units and urgency.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async checkAvailability(args) {
    const answer = BloodRules.availability(await this.store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Check a reservation without changing anything.
   *
   * :param args: The reservation's arguments.
   * :return: A promise of {ok: true, summary} or {ok: false, reason, field}.
   */
  async checkReservation(args) {
    return BloodRules.checkReservation(await this.store.snapshot(), args);
  }

  /**
   * Reserve units for a hospital: check, take them out of stock and show the result.
   *
   * :param args: The reservation's arguments.
   * :return: A promise of the receipt, or of {ok: false, reason, field} with nothing
   *   changed.
   */
  async reserveUnits(args) {
    const check = await this.checkReservation(args);
    if (!check.ok) {
      return check;
    }
    const record = {
      hospitalId: args.hospitalId,
      requestReference: check.summary.requestReference,
      recipientGroup: args.recipientGroup,
      unitGroup: args.unitGroup,
      component: args.component,
      units: args.units,
      urgency: args.urgency,
    };
    const stored = await this.store.reserve(record, args.expectedVersion);
    if (stored.ok === false) {
      // The centre's server checked again and refused, such as stock taken meanwhile.
      await this.renderStock();
      return {ok: false, reason: stored.reason, field: stored.field};
    }
    this.latest = {code: stored.code, ...check.summary};
    this.today.unshift(this.todayEntry({code: stored.code, ...record}, new Date()));
    this.byId("reserve-error").textContent = "";
    this.renderConfirmation();
    this.renderToday();
    await this.renderStock();
    return {ok: true, ...this.latest, version: stored.version};
  }

  /**
   * Show the stock board.
   *
   * :return: A promise that settles once the board shows the stock.
   */
  async renderStock() {
    const rows = [];
    let critical = 0;
    const snapshot = await this.store.snapshot();
    this.shown = snapshot;
    for (const row of CentrePage.stockRows(snapshot)) {
      const line = this.element("tr");
      line.append(this.element("th", row.group));
      for (const component of Object.keys(BloodData.COMPONENTS)) {
        const cell = this.element("td", "", `level-${row[component].level.toLowerCase()}`);
        cell.append(this.element("span", String(row[component].units), "units"), this.element("span", row[component].level, "level"));
        if (row[component].level === "Critical") {
          critical += 1;
        }
        line.append(cell);
      }
      rows.push(line);
    }
    this.byId("stock-rows").replaceChildren(...rows);
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
    this.byId("stock-summary").textContent = critical
      ? `${critical} stock lines are critical today.`
      : "No stock line is critical today.";
    const redUnits = BloodData.GROUPS.reduce((sum, group) => sum + snapshot.stock.red_cells[group], 0);
    this.byId("kpi-red").textContent = String(redUnits);
    this.byId("kpi-critical").textContent = String(critical);
    this.byId("kpi-version").textContent = `v${snapshot.version}`;
    this.byId("kpi-source").textContent = this.store.notice ? "Demo data" : (this.store.dataSource.startsWith("live") ? "Live server" : "This browser");
    this.renderNeeds(snapshot);
    this.showWall(this.wallComponent);
    this.showCompat(this.compatComponent, this.compatRecipient);
  }

  /**
   * Fill the "who needs what" strip with every critical stock line.
   *
   * :param snapshot: The stock snapshot.
   */
  renderNeeds(snapshot) {
    const items = [];
    for (const [component, label] of Object.entries(BloodData.COMPONENTS)) {
      for (const group of BloodData.GROUPS) {
        const units = snapshot.stock[component][group];
        if (BloodRules.level(component, units) === "critical") {
          const item = this.element("li", "", "need");
          item.append(this.element("b", group), this.element("span", `${label.toLowerCase()} · ${units} left`));
          items.push(item);
        }
      }
    }
    if (!items.length) {
      items.push(this.element("li", "No group is critical right now.", "need need-calm"));
    }
    this.byId("needs-list").replaceChildren(...items);
  }

  /**
   * Show the stock wall for one component: a blood-bag gauge per group.
   *
   * :param component: A component id.
   */
  showWall(component) {
    this.wallComponent = component;
    for (const id of Object.keys(BloodData.COMPONENTS)) {
      this.byId(`tab-${id}`).setAttribute("aria-pressed", String(id === component));
    }
    if (!this.shown) {
      return;
    }
    const cards = BloodData.GROUPS.map((group) => {
      const units = this.shown.stock[component][group];
      const level = BloodRules.level(component, units);
      const card = this.element("li", "", `bag level-${level}`);
      const art = this.element("span", "", "bag-art");
      art.innerHTML = CentrePage.bagSvg(Math.min(1, units / CentrePage.SHELF[component]), `${component}-${BloodData.GROUPS.indexOf(group)}`);
      const count = this.element("span", "", "bag-units");
      count.append(this.element("b", String(units)), this.element("span", units === 1 ? " unit" : " units"));
      card.append(this.element("span", group, "bag-group"), art, count, this.element("span", BloodData.LEVEL_LABELS[level], "level"));
      return card;
    });
    this.byId("stock-wall").replaceChildren(...cards);
  }

  /**
   * Draw a blood bag filled to a share of its height.
   *
   * :param share: The fill, from 0 to 1.
   * :param key: A unique key for the clip path's id.
   * :return: The SVG markup. Only numbers and the fixed key go into it.
   */
  static bagSvg(share, key) {
    const top = 22;
    const bottom = 112;
    const fillTop = (bottom - (bottom - top) * share).toFixed(1);
    const bag = "M14 22h52a8 8 0 0 1 8 8v68a14 14 0 0 1-14 14H20a14 14 0 0 1-14-14V30a8 8 0 0 1 8-8z";
    const ticks = [0.25, 0.5, 0.75].map((mark) => {
      const y = (bottom - (bottom - top) * mark).toFixed(1);
      return `<line x1="58" x2="66" y1="${y}" y2="${y}"/>`;
    }).join("");
    return `<svg viewBox="0 0 80 120" aria-hidden="true" focusable="false">`
      + `<defs><clipPath id="bag-${key}"><path d="${bag}"/></clipPath></defs>`
      + `<rect class="bag-port" x="30" y="4" width="8" height="18" rx="2"/><rect class="bag-port" x="42" y="8" width="8" height="14" rx="2"/>`
      + `<path class="bag-body" d="${bag}"/>`
      + `<g clip-path="url(#bag-${key})"><rect class="bag-fill" x="0" y="${fillTop}" width="80" height="120"/>`
      + `<rect class="bag-shine" x="0" y="${fillTop}" width="80" height="3"/></g>`
      + `<g class="bag-ticks">${ticks}</g>`
      + `<path class="bag-outline" d="${bag}"/></svg>`;
  }

  /**
   * Show the compatibility grid for a component, with one recipient's row lit.
   *
   * :param component: "red_cells" or "plasma".
   * :param recipient: The recipient's group.
   */
  showCompat(component, recipient) {
    this.compatComponent = component;
    this.compatRecipient = recipient;
    for (const id of ["red_cells", "plasma"]) {
      this.byId(`compat-${id}`).setAttribute("aria-pressed", String(id === component));
    }
    const head = this.element("tr");
    head.append(this.element("th", "Recipient ↓ / Donor →", "corner"));
    for (const group of BloodData.GROUPS) {
      const th = this.element("th", group);
      th.setAttribute("scope", "col");
      head.append(th);
    }
    this.byId("compat-head").replaceChildren(head);
    const givers = BloodRules.compatibleGroups(component, recipient).map((match) => match.group);
    const rows = BloodData.GROUPS.map((row) => {
      const allowed = BloodRules.compatibleGroups(component, row).map((match) => match.group);
      const line = this.element("tr", "", row === recipient ? "picked" : "");
      const th = this.element("th");
      th.setAttribute("scope", "row");
      const pick = this.element("button", row, "pick");
      pick.type = "button";
      pick.setAttribute("aria-pressed", String(row === recipient));
      pick.setAttribute("aria-label", `Recipient ${row}`);
      pick.addEventListener("click", () => this.showCompat(this.compatComponent, row));
      th.append(pick);
      line.append(th);
      for (const donor of BloodData.GROUPS) {
        const ok = allowed.includes(donor);
        const cell = this.element("td", ok ? "●" : "·", ok ? "yes" : "no");
        cell.setAttribute("aria-label", ok ? `${donor} can give to ${row}` : `${donor} cannot give to ${row}`);
        if (row === recipient && ok) {
          cell.className = "yes lit";
        }
        line.append(cell);
      }
      return line;
    });
    this.byId("compat-grid").replaceChildren(...rows);
    const detail = this.byId("compat-detail");
    const list = this.element("ul", "", "givers");
    const counted = this.stockInChart && this.shown;
    for (const group of givers) {
      const units = counted ? this.shown.stock[component][group] : null;
      const level = units === null ? "good" : BloodRules.level(component, units);
      const item = this.element("li", "", `level-${level}`);
      item.append(this.element("b", group), this.element("span", units === null ? "" : `${units} in stock`), this.element("span", BloodData.LEVEL_LABELS[level], "level"));
      list.append(item);
    }
    const total = counted ? givers.reduce((sum, group) => sum + this.shown.stock[component][group], 0) : null;
    detail.replaceChildren(
      this.element("p", `${recipient} recipient · ${BloodData.COMPONENTS[component].toLowerCase()}`, "detail-kicker"),
      this.element("p", `${givers.length} of 8 donor groups can give`, "detail-big"),
      list,
      this.element("p", total === null ? "" : `${total} compatible units on the shelf now.`, "note"),
    );
  }

  /**
   * Show when units would reach the chosen hospital at the chosen urgency, if reserved now.
   *
   * :param now: The time to plan from, for tests.
   */
  renderPlan(now = new Date()) {
    const hospitalId = this.byId("plan-hospital").value;
    const urgency = this.byId("plan-urgency").value;
    const steps = CentrePage.dispatchPlan(hospitalId, urgency, now);
    const items = steps.map((step) => {
      const item = this.element("li", "", step.final ? "final" : "");
      item.append(this.element("time", CentrePage.clock(step.at), "at"), this.element("span", step.label, "what"));
      return item;
    });
    this.byId("plan-timeline").replaceChildren(...items);
    const route = BloodData.ROUTES[hospitalId];
    this.byId("plan-route").textContent = `Route: ${route.via}, about ${route.minutes} min by road. ${BloodData.URGENCY[urgency].dispatch}`;
  }

  /**
   * The steps from reservation to arrival.
   *
   * :param hospitalId: A registered hospital's id.
   * :param urgency: An urgency id.
   * :param now: When the reservation is made.
   * :return: A list of {at: Date, label, final?}.
   */
  static dispatchPlan(hospitalId, urgency, now) {
    const minutes = (count) => new Date(now.getTime() + count * 60000);
    const drive = BloodData.ROUTES[hospitalId].minutes;
    const timing = CentrePage.DISPATCH_STEPS[urgency];
    let leave;
    const steps = [{at: now, label: "Reserved, units held"}];
    if (timing.leave === null) {
      leave = new Date(now);
      leave.setHours(8, 0, 0, 0);
      if (leave <= now) {
        leave.setDate(leave.getDate() + 1);
      }
      steps.push({at: leave, label: "Loaded on the 08:00 scheduled run"});
    } else {
      leave = minutes(timing.leave);
      steps.push({at: minutes(timing.pick), label: "Picked, labelled and packed cold"});
      steps.push({at: leave, label: urgency === "emergency" ? "Blue-light courier leaves, at the latest" : "Courier leaves, at the latest"});
    }
    steps.push({at: new Date(leave.getTime() + drive * 60000), label: `Arrives at ${BloodData.HOSPITALS[hospitalId]}`, final: true});
    return steps;
  }

  /**
   * :param date: A time.
   * :return: It as HH:MM.
   */
  static clock(date) {
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }

  /**
   * Describe a reservation for the "made today" list.
   *
   * :param record: The reservation record with its code.
   * :param madeAt: When it was made, or null when unknown.
   * :return: {code, line, eta}.
   */
  todayEntry(record, madeAt) {
    const hospital = BloodData.HOSPITALS[record.hospitalId] || record.hospitalId;
    const steps = madeAt ? CentrePage.dispatchPlan(record.hospitalId, record.urgency, madeAt) : null;
    return {
      code: record.code,
      line: `${record.units} × ${record.unitGroup} ${BloodData.COMPONENTS[record.component].toLowerCase()} → ${hospital}`,
      eta: steps ? `${BloodData.URGENCY[record.urgency].label} · ETA ${CentrePage.clock(steps[steps.length - 1].at)}` : BloodData.URGENCY[record.urgency].label,
    };
  }

  /**
   * Add the reservations this browser kept (in demo mode) to the list, then show it.
   *
   * :return: A promise that settles once the list shows.
   */
  async loadToday() {
    for (const record of (await this.store.localReservations()).reverse()) {
      if (!this.today.some((entry) => entry.code === record.code)) {
        this.today.push(this.todayEntry(record, null));
      }
    }
    this.renderToday();
  }

  /**
   * Show the reservations made today.
   */
  renderToday() {
    const items = this.today.map((entry) => {
      const item = this.element("li");
      item.append(this.element("span", entry.code, "code"), this.element("span", entry.line, "what"), this.element("span", entry.eta, "eta"));
      return item;
    });
    this.byId("today-list").replaceChildren(...items);
    this.byId("today-empty").hidden = items.length > 0;
  }

  /**
   * Ask for the staff code and put the demo data back as it started.
   *
   * :return: A promise that settles once the page shows the result.
   */
  async onResetDemo() {
    const status = this.byId("reset-status");
    const code = this.staffCode || globalThis.prompt?.("Staff code to reset the demo data:");
    if (!code) {
      return;
    }
    let result;
    try {
      result = await this.store.resetDemo(code.trim());
    } catch (error) {
      result = {ok: false, reason: "The centre's server could not reset the data. Try again shortly."};
    }
    if (!result.ok) {
      status.textContent = result.reason;
      return;
    }
    this.latest = null;
    this.today = [];
    this.byId("reserve-confirmation").hidden = true;
    this.renderToday();
    await this.renderStock();
    status.textContent = "Demo data reset: seed stock is back and reservations are cleared.";
  }

  /** :return: The theme this browser chose before, or null to follow the system. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem(CentrePage.THEME_KEY) || null;
    } catch (error) {
      return null;
    }
  }

  /**
   * Show a theme. Null follows the system setting.
   *
   * :param theme: "light", "dark" or null.
   */
  showTheme(theme) {
    const root = this.doc.documentElement;
    if (theme) {
      root?.setAttribute("data-theme", theme);
    } else {
      root?.removeAttribute("data-theme");
    }
    const dark = theme ? theme === "dark" : Boolean(globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches);
    const button = this.byId("theme-toggle");
    button.setAttribute("aria-pressed", String(dark));
    button.textContent = dark ? "Light" : "Dark";
    button.setAttribute("aria-label", dark ? "Switch to the light theme" : "Switch to the dark theme");
  }

  /** Switch between the light and dark themes and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    this.showTheme(next);
    try {
      globalThis.localStorage?.setItem(CentrePage.THEME_KEY, next);
    } catch (error) {
      // Private windows may refuse storage; the theme still changes for this visit.
    }
  }

  /**
   * Show the latest reservation in the confirmation box.
   */
  renderConfirmation() {
    const box = this.byId("reserve-confirmation");
    const list = this.element("dl");
    const lines = [
      ["Code", this.latest.code],
      ["Hospital", this.latest.hospital],
      ["Request", this.latest.requestReference],
      ["Units", `${this.latest.units} × ${this.latest.unitGroup} ${this.latest.component.toLowerCase()} for a ${this.latest.recipientGroup} recipient`],
      ["Dispatch", this.latest.dispatch],
      ["Held for", this.latest.held],
    ];
    for (const [label, value] of lines) {
      list.append(this.element("dt", label), this.element("dd", value));
    }
    box.replaceChildren(this.element("h3", "Units reserved"), list);
    box.hidden = false;
  }

  /**
   * Show an availability answer in the check panel.
   *
   * :param result: The answer from checkAvailability.
   */
  renderAvailability(result) {
    const panel = this.byId("check-result");
    if (!result.ok) {
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const list = this.element("ul", "", "options");
    for (const option of result.options) {
      list.append(this.element("li", `${option.group}: ${option.unitsInStock} units (${option.level}). ${option.note}`));
    }
    panel.replaceChildren(
      this.element("p", result.answer, "answer"),
      list,
      this.element("p", result.dispatch, "note"),
    );
  }

  /**
   * Handle the availability form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onCheck(event) {
    event.preventDefault();
    const result = await this.checkAvailability({
      recipientGroup: this.byId("check-group").value,
      component: this.byId("check-component").value,
      units: Number(this.byId("check-units").value),
      urgency: this.byId("check-urgency").value,
    });
    this.renderAvailability(result);
    this.afterCheck?.(result);
  }

  /**
   * Handle the reservation form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the result shows.
   */
  async onReserve(event) {
    event.preventDefault();
    const snapshot = await this.store.snapshot();
    const result = await this.reserveUnits({
      hospitalId: this.byId("res-hospital").value,
      requestReference: this.byId("res-reference").value,
      recipientGroup: this.byId("res-recipient").value,
      unitGroup: this.byId("res-unit-group").value,
      component: this.byId("res-component").value,
      units: Number(this.byId("res-units").value),
      urgency: this.byId("res-urgency").value,
      expectedVersion: snapshot.version,
    });
    if (!result.ok) {
      this.byId("reserve-error").textContent = result.reason;
      return;
    }
    this.byId("res-reference").value = "";
    this.byId("reserve-confirmation").focus();
    this.afterReserve?.(result);
  }

  /**
   * Return a page element by id.
   *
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
