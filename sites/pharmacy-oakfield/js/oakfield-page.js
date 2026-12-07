import { OakfieldClock } from "./oakfield-clock.js";
import { OakfieldFormulary } from "./oakfield-formulary.js";
import { OakfieldRules } from "./oakfield-rules.js";

/**
 * Connects index.html to the night store and Oakfield's rules.
 *
 * The page's forms call the same operations the assistant calls: getState, findMedicine,
 * checkEmergencySupply, checkCourier and requestCourier. An operation returns
 * {ok: false, reason, field} when it refuses, changes nothing then, and never moves focus
 * or resets a form: the handlers do that.
 */
export class OakfieldPage {
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    hours: "fact-hours",
    nightWindow: "fact-night",
    emergencySupply: "fact-emergency",
    prescriptions: "fact-prescriptions",
    courier: "fact-courier",
    privacy: "fact-privacy",
  };

  /** What to bring to the hatch for an emergency supply. */
  static BRING = [
    "The empty box, label or repeat slip that shows the medicine and dose you were prescribed.",
    "Photo ID, so the pharmacist can record the supply in your name.",
    "A way to pay the full price: an emergency supply is not claimed from an insurer.",
  ];

  /**
   * :param doc: The page's document.
   * :param store: The night store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    this.latest = null;
    // The staff code of the signed-in pharmacist, kept in memory only.
    this.staffCode = "";
    // Called with the server's answer after a prescription was dispensed.
    this.afterDispense = null;
  }

  /**
   * Fill the facts, the choices and the boards, and connect the forms.
   *
   * :return: A promise that settles once the boards show the stock.
   */
  start() {
    for (const [name, id] of Object.entries(OakfieldPage.FACT_IDS)) {
      this.byId(id).textContent = OakfieldFormulary.FACTS[name];
    }
    this.byId("partner-links").replaceChildren(...OakfieldFormulary.PARTNERS.map((partner) => {
      const item = this.element("li");
      const link = this.element("a", partner.name);
      link.setAttribute("href", partner.link);
      item.append(link, this.element("span", ` · ${partner.offers}`));
      return item;
    }));
    this.fill("courier-ward", Object.entries(OakfieldFormulary.WARDS));
    this.fill("courier-code", OakfieldFormulary.LINES.map((line) => [line.code, line.presentation]));
    this.fill("courier-urgency", Object.entries(OakfieldFormulary.COURIER).map(([id, courier]) => [id, `${courier.label}: ${courier.promise}`]));
    this.renderShortages();
    this.renderPicks();
    this.byId("search-form").addEventListener("submit", this.onSearch.bind(this));
    this.byId("supply-form").addEventListener("submit", this.onSupply.bind(this));
    this.byId("courier-form").addEventListener("submit", this.onCourier.bind(this));
    this.byId("dispense-form").addEventListener("submit", this.onDispense.bind(this));
    this.byId("staff-reset").addEventListener("click", this.onReset.bind(this));
    this.byId("courier-urgency").addEventListener("change", () => this.renderTimeline());
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    this.tick();
    const timer = setInterval(() => this.tick(), 15000);
    timer.unref?.();
    return this.render();
  }

  /** Show the clock, the day or night mode, the dial and the courier timeline. */
  tick() {
    const now = OakfieldClock.now();
    const local = OakfieldClock.local(now);
    const night = OakfieldRules.isNight(now);
    this.byId("clock-time").textContent = local.time;
    this.byId("clock-time").setAttribute("datetime", local.time);
    this.byId("clock-date").textContent = OakfieldClock.dateLabel(local.date);
    const [opens, closes] = OakfieldFormulary.NIGHT.map(OakfieldClock.minutes);
    const until = (target) => {
      const left = (target - local.minutes + 1440) % 1440;
      return `${Math.floor(left / 60)} h ${String(left % 60).padStart(2, "0")} min`;
    };
    this.byId("mode-label").textContent = night ? "NIGHT HATCH" : "DAY COUNTER";
    this.byId("mode-detail").textContent = night
      ? `Door closed. Ring the bell at the hatch. Counter reopens at ${OakfieldFormulary.NIGHT[1]} (in ${until(closes)}).`
      : `Door open, come to the counter. The night hatch starts at ${OakfieldFormulary.NIGHT[0]} (in ${until(opens)}).`;
    this.byId("dial-now").setAttribute("style", `--now: ${((local.minutes / 1440) * 100).toFixed(2)}%`);
    this.doc.documentElement?.setAttribute("data-mode", night ? "night" : "day");
    this.renderTimeline(local.minutes);
  }

  /**
   * The courier priorities as a timeline, with clock times from now.
   *
   * :param minutes: Minutes since the shop's midnight, or undefined for now.
   */
  renderTimeline(minutes = OakfieldClock.local(OakfieldClock.now()).minutes) {
    const at = (offset) => {
      const total = (minutes + offset) % 1440;
      return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
    };
    const nextRun = minutes < 7 * 60 || minutes >= 19 * 60 ? "07:00" : "19:00";
    const etas = {
      stat: `Leaves by ${at(15)} · at the ward by ${at(30)}`,
      urgent: `Leaves by ${at(45)} · at the ward by ${at(90)}`,
      scheduled: `Next run ${nextRun}`,
    };
    const chosen = this.byId("courier-urgency").value;
    this.byId("courier-timeline").replaceChildren(...Object.entries(OakfieldFormulary.COURIER).map(([id, courier]) => {
      const item = this.element("li", "", `tl tl-${id}${id === chosen ? " tl-chosen" : ""}`);
      const pick = this.element("button", "", "tl-pick");
      pick.setAttribute("type", "button");
      pick.setAttribute("aria-pressed", String(id === chosen));
      pick.append(this.element("span", courier.label.toUpperCase(), "tl-label"), this.element("span", etas[id], "tl-eta"), this.element("span", courier.promise, "tl-promise"));
      pick.addEventListener("click", () => {
        this.byId("courier-urgency").value = id;
        this.renderTimeline();
      });
      item.append(pick);
      return item;
    }));
  }

  /** The shortage register as a departures board; each cell flips in on load. */
  renderShortages() {
    const today = OakfieldClock.today();
    const tiles = (text, className) => {
      const cell = this.element("td", "", `flap ${className}`);
      cell.setAttribute("aria-label", text);
      const box = this.element("span", "", "tiles");
      box.setAttribute("aria-hidden", "true");
      box.append(...[...text].map((char, index) => {
        const tile = this.element("span", char === " " ? "\u00a0" : char, "tile");
        tile.setAttribute("style", `--t: ${index}`);
        return tile;
      }));
      cell.append(box);
      return cell;
    };
    this.byId("shortage-rows").replaceChildren(...OakfieldFormulary.SHORTAGES.map((entry, index) => {
      const row = this.element("tr", "", "flap-row");
      row.setAttribute("style", `--row: ${index}`);
      const name = this.element("th", "", "flap flap-name");
      name.setAttribute("scope", "row");
      name.append(this.element("span", entry.medicine, "flap-text"), this.element("span", entry.code, "flap-code"));
      const since = tiles(entry.since, "flap-date");
      since.append(this.element("span", `${OakfieldClock.daysBetween(entry.since, today)} days`, "flap-sub"));
      const back = tiles(entry.expectedRestock, "flap-date");
      back.append(this.element("span", `in ${OakfieldClock.daysBetween(today, entry.expectedRestock)} days`, "flap-sub"));
      const alternatives = this.element("td", "", "flap flap-alts");
      const list = this.element("ul", "", "alts");
      list.append(...entry.alternatives.map((text) => this.element("li", text)));
      alternatives.append(list, this.element("p", entry.note, "flap-note"));
      const status = this.element("td", "", "flap flap-status");
      status.append(this.element("span", entry.status.toUpperCase(), `status-lamp status-${index === 0 ? "red" : "amber"}`));
      row.append(name, since, back, alternatives, status);
      return row;
    }));
  }

  /** Quick picks for the emergency supply checker's first step. */
  renderPicks() {
    this.byId("supply-picks").replaceChildren(...Object.keys(OakfieldFormulary.EMERGENCY_SUPPLY).map((drug) => {
      const pick = this.element("button", OakfieldFormulary.DRUGS[drug].name, "pick");
      pick.setAttribute("type", "button");
      pick.addEventListener("click", () => {
        this.byId("supply-medicine").value = OakfieldFormulary.DRUGS[drug].name;
        this.onSupply({preventDefault() {}});
      });
      return pick;
    }));
  }

  /**
   * Mark how far the emergency supply checker has got.
   *
   * :param step: 1, 2 or 3.
   */
  showStep(step) {
    for (const index of [1, 2, 3]) {
      const item = this.byId(`wiz-step-${index}`);
      item.className = index < step ? "done" : "";
      if (index === step) {
        item.setAttribute("aria-current", "step");
      } else {
        item.removeAttribute("aria-current");
      }
    }
  }

  /** :return: The theme the visitor chose before ("light" or "dark"), or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("oakfield-theme") || null;
    } catch {
      return null;
    }
  }

  /**
   * Night (dark) is the default; daytime (light) is the variant.
   *
   * :param theme: "light", "dark" or null for the night default.
   */
  showTheme(theme) {
    const light = theme === "light";
    this.doc.documentElement?.setAttribute("data-theme", light ? "light" : "dark");
    const toggle = this.byId("theme-toggle");
    toggle.setAttribute("aria-pressed", String(light));
    toggle.textContent = "Daytime view";
  }

  /** Switch between the night and daytime themes and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "dark" : "light";
    try {
      globalThis.localStorage?.setItem("oakfield-theme", next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
    this.showTheme(next);
  }

  fill(id, pairs) {
    const select = this.byId(id);
    select.replaceChildren(...pairs.map(([value, label]) => new Option(label, value)));
    select.value = pairs[0][0];
  }

  /**
   * Describe the pharmacy without a page, as the bridge needs.
   *
   * :param snapshot: The snapshot.
   * :param dataSource: Where the stock comes from.
   * :param now: The current instant.
   * :return: Plain JSON data.
   */
  static stateOf(snapshot, dataSource, now) {
    const local = OakfieldClock.local(now);
    return {
      dataSource: dataSource,
      now: `${OakfieldClock.dateLabel(local.date)}, ${local.time}`,
      openNow: OakfieldRules.isNight(now) ? "Open, night window: ring the bell at the hatch." : "Open, day: come to the counter.",
      pharmacy: {name: "Oakfield 24h Pharmacy", ...OakfieldFormulary.FACTS},
      partners: OakfieldFormulary.PARTNERS.map((partner) => ({name: partner.name, link: partner.link})),
      formulary: OakfieldFormulary.LINES.map((line) => OakfieldRules.lineView(snapshot, line)),
      shortageRegister: OakfieldFormulary.SHORTAGES,
      emergencySupplyConditions: OakfieldFormulary.EMERGENCY_CONDITIONS,
      wards: OakfieldFormulary.WARDS,
      courier: Object.fromEntries(Object.entries(OakfieldFormulary.COURIER).map(([id, courier]) => [id, courier.promise])),
      version: snapshot.version,
    };
  }

  /**
   * :return: A promise of the page state, with the latest courier sent from this tab.
   */
  async getState() {
    return {
      ...OakfieldPage.stateOf(await this.store.snapshot(), this.store.dataSource, OakfieldClock.now()),
      latestCourierOnThisPage: this.latest ? {...this.latest} : null,
    };
  }

  /**
   * :param args: {query, strength?}.
   * :return: A promise of the search answer. Changes nothing.
   */
  async findMedicine(args) {
    const answer = OakfieldRules.search(await this.store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * :param args: {medicine}.
   * :return: A promise of the emergency supply answer. Changes nothing.
   */
  async checkEmergencySupply(args) {
    return OakfieldRules.emergencySupply(await this.store.snapshot(), args, OakfieldClock.now());
  }

  /**
   * :param args: The courier request with expectedVersion.
   * :return: A promise of {ok: true, record, summary} or {ok: false, reason, field}.
   */
  async checkCourier(args) {
    return OakfieldRules.checkCourier(await this.store.snapshot(), args);
  }

  /**
   * Send the courier: check, take the packs off the shelf and show the receipt.
   *
   * :param args: {wardId, wardReference, code, packs, urgency, expectedVersion}.
   * :return: A promise of the receipt, or {ok: false, reason, field} with nothing changed.
   */
  async requestCourier(args) {
    const check = await this.checkCourier(args);
    if (!check.ok) {
      return check;
    }
    const stored = await this.store.dispatchCourier(check.record, args.expectedVersion);
    if (stored.ok === false) {
      await this.render();
      return {ok: false, reason: stored.reason, field: stored.field};
    }
    this.latest = {code: stored.code, ...check.summary};
    this.byId("courier-error").textContent = "";
    const box = this.byId("courier-confirmation");
    const list = this.element("dl");
    for (const [label, value] of [["Courier", this.latest.code], ["Ward", this.latest.ward], ["Reference", this.latest.wardReference], ["Medicine", this.latest.medicine], ["Speed", this.latest.urgency], ["Delivery", this.latest.delivery], ["Charge", this.latest.charge]]) {
      list.append(this.element("dt", label), this.element("dd", value));
    }
    box.replaceChildren(this.element("h3", "Courier dispatched"), list);
    box.hidden = false;
    await this.render();
    return {ok: true, ...this.latest, version: stored.version};
  }

  /**
   * Show the open status, the formulary board and the data note.
   *
   * :return: A promise that settles once they show.
   */
  async render() {
    const snapshot = await this.store.snapshot();
    const now = OakfieldClock.now();
    const state = OakfieldPage.stateOf(snapshot, this.store.dataSource, now);
    this.byId("open-status").textContent = `${state.openNow} ${state.now}.`;
    let out = 0;
    this.byId("formulary-rows").replaceChildren(...state.formulary.map((view) => {
      const row = this.element("tr", "", `level-${view.level.split(" ")[0].toLowerCase()}`);
      const name = this.element("th", view.presentation);
      name.setAttribute("scope", "row");
      if (view.packsOnHand === 0) {
        out += 1;
      }
      row.append(this.element("td", view.code, "mono"), name, this.element("td", view.price, "num"), this.element("td", view.prescriptionOnly ? "Rx" : "OTC"), this.element("td", String(view.packsOnHand), "num"), this.element("td", view.shortage ? `${view.level} · ${view.shortage}` : view.level));
      return row;
    }));
    this.byId("stock-summary").textContent = `${out} of ${state.formulary.length} lines out tonight.`;
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /**
   * :param result: The search answer.
   */
  renderSearch(result) {
    const panel = this.byId("search-result");
    if (!result.ok) {
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const describe = (view) => `${view.presentation}: ${view.packsOnHand} packs, ${view.price}${view.shortage ? `. ${view.shortage}` : ""}`;
    const parts = [this.element("p", result.note, "answer")];
    const list = this.element("ul");
    list.append(...result.matches.map((view) => this.element("li", describe(view))));
    parts.push(list);
    if (result.sameMedicineInStock.length) {
      parts.push(this.element("h3", "Same medicine, other strengths or forms on hand"));
      const other = this.element("ul");
      other.append(...result.sameMedicineInStock.map((view) => this.element("li", describe(view))));
      parts.push(other);
    }
    for (const entry of result.shortages) {
      parts.push(this.element("p", `Shortage register: ${entry.medicine}, ${entry.status.toLowerCase()}. ${entry.note}`, "note"));
    }
    panel.replaceChildren(...parts);
  }

  /**
   * :param result: The emergency supply answer.
   */
  renderSupply(result) {
    const panel = this.byId("supply-result");
    if (!result.ok) {
      this.showStep(1);
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const parts = [this.element("p", result.allowed
      ? `${result.medicine}: can be supplied in an emergency, ${result.maxSupply}.`
      : `${result.medicine}: not supplied without a prescription. ${result.why}`, `answer ${result.allowed ? "answer-yes" : "answer-no"}`)];
    const rule = this.element("dl", "", "rule-card");
    const days = result.maxDays === null || result.maxDays === undefined ? "One pack, not counted in days" : result.maxDays === 0 ? "None" : `${result.maxDays} days`;
    const onHand = (result.onHand || []).map((view) => `${view.presentation}: ${view.packsOnHand}`).join("; ");
    for (const [label, value] of [["Most supplied", result.maxSupply], ["Max days", days], ["On the shelf now", onHand || "Ask at the hatch"]]) {
      rule.append(this.element("dt", label), this.element("dd", value));
    }
    parts.push(this.element("h3", "Step 2 · The rule", "step-title"), rule);
    if (result.allowed) {
      parts.push(this.element("h3", "Step 3 · What to bring", "step-title"));
      const bring = this.element("ul", "", "bring");
      bring.append(...OakfieldPage.BRING.map((text) => this.element("li", text)));
      parts.push(bring);
    }
    if (result.conditions.length) {
      parts.push(this.element("h3", "The pharmacist checks", "step-title"));
      const list = this.element("ul");
      list.append(...result.conditions.map((text) => this.element("li", text)));
      parts.push(list);
    }
    parts.push(this.element("p", `${result.openNow} ${result.note}`, "note"));
    this.showStep(result.allowed ? 3 : 2);
    panel.replaceChildren(...parts);
  }

  async onSearch(event) {
    event.preventDefault();
    const strength = this.byId("search-strength").value.trim();
    const args = {query: this.byId("search-query").value};
    if (strength) {
      args.strength = strength;
    }
    this.renderSearch(await this.findMedicine(args));
  }

  async onSupply(event) {
    event.preventDefault();
    this.renderSupply(await this.checkEmergencySupply({medicine: this.byId("supply-medicine").value}));
  }

  async onCourier(event) {
    event.preventDefault();
    const snapshot = await this.store.snapshot();
    const result = await this.requestCourier({
      wardId: this.byId("courier-ward").value,
      wardReference: this.byId("courier-ref").value,
      code: this.byId("courier-code").value,
      packs: Number(this.byId("courier-packs").value),
      urgency: this.byId("courier-urgency").value,
      expectedVersion: snapshot.version,
    });
    if (!result.ok) {
      this.byId("courier-error").textContent = result.reason;
      return;
    }
    this.byId("courier-ref").value = "";
    this.byId("courier-confirmation").focus();
  }

  /**
   * The staff desk: dispense a prescription on the server. Staff only; the assistant has
   * no such action, and the staff code never leaves this form.
   */
  async onDispense(event) {
    event.preventDefault();
    const rxCode = this.byId("staff-rx").value.trim();
    const staffCode = this.staffCodeValue();
    const out = this.byId("staff-result");
    if (!/^[A-Za-z0-9-]{4,24}$/.test(rxCode) || !staffCode) {
      out.textContent = "Give the prescription code and the staff code.";
      return;
    }
    let answer;
    try {
      answer = await this.store.dispense(rxCode, staffCode);
    } catch (error) {
      out.textContent = "No answer from the server. Check the prescription's status before trying again.";
      return;
    }
    this.byId("staff-code").value = "";
    out.textContent = answer.ok === false ? answer.reason : `Dispensed ${answer.rxCode}. Bill ${answer.invoice ? `${answer.invoice.code} added to the patient's claim basket` : "none"}. Insurance is handled by the patient.`;
    if (answer.ok !== false) {
      await this.render();
      this.afterDispense?.(answer);
    }
  }

  /** :return: The staff code: the signed-in pharmacist's, or what was typed in the sign-in field. */
  staffCodeValue() {
    return this.staffCode || this.byId("staff-code").value;
  }

  /**
   * Tell the rest of the page that the pharmacist signed in or out: sections.js swaps the tabs
   * and site.js switches the assistant's mode on these two events.
   *
   * :param signedIn: True for signed in.
   */
  announce(signedIn) {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: "staff"}}));
    }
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
   * The staff desk: reset the demo data. Staff only; the assistant has no such action,
   * and the staff code never leaves this form.
   */
  async onReset() {
    const staffCode = this.staffCodeValue();
    const out = this.byId("staff-result");
    if (!staffCode) {
      out.textContent = "Give the staff code to reset the demo data.";
      return;
    }
    let answer;
    try {
      answer = await this.store.resetDemo(staffCode);
    } catch (error) {
      out.textContent = "No answer from the server. Nothing was reset.";
      return;
    }
    this.byId("staff-code").value = "";
    if (answer.ok === false) {
      out.textContent = answer.reason;
      return;
    }
    this.latest = null;
    this.byId("courier-confirmation").hidden = true;
    out.textContent = answer.local
      ? `Demo data reset in this browser: ${answer.reset.lines} lines restocked, no couriers.`
      : `Demo data reset: ${answer.reset.lines} lines restocked, ${answer.reset.prescriptions} prescriptions back in the inbox, ${answer.reset.shortages} shortages on the board, no reservations, couriers, invoices or claims.`;
    await this.render();
  }

  byId(id) {
    return this.doc.getElementById(id);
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
