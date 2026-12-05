import { CoverageRules } from "./coverage-rules.js";
import { InsurerView } from "./insurer-view.js";
import { PlanData } from "./plan-data.js";
import { Steps } from "../steps.js";

/**
 * Connects index.html to the insurer store and the coverage rules.
 *
 * The page's estimator calls the same operations the assistant calls: getState and
 * estimateCoverage. Both are async, because the store may read the site's own server,
 * and neither changes the page: the form handlers show the results. The claims desk is
 * for staff only and has no assistant action. The public page shows information only: the cost
 * calculator and the journey replay are no longer on it, and the claims desk is a step-by-step
 * flow (steps.js): 1 Claims queue, 2 Review a claim, 3 Decide, or ask the PATIENT for a document.
 */
export class InsurerPage {
  /** The page elements that show the insurer's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    mutual: "fact-mutual",
    planYear: "fact-planyear",
    preApproval: "fact-preapproval",
    privacy: "fact-privacy",
    outOfNetwork: "fact-oon",
  };

  /** How often the open claims desk reads the queue again, in milliseconds. */
  static DESK_POLL_MS = 15000;

  /** The plan most members choose, highlighted in the comparison. */
  static MOST_CHOSEN = "silver";

  /** Most extra service lines the calculator takes, after the first. */
  static MAX_EXTRA_LINES = 3;

  /** Where this browser keeps the chosen theme. */
  static THEME_KEY = "meridian-theme";

  /** The order and colour class of claim statuses in the desk chart. */
  static STATUSES = ["approved", "partly approved", "needs pre-approval", "needs documents", "denied", "received"];

  /**
   * :param doc: The page's document.
   * :param store: The insurer store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The latest estimate shown in the estimator.
    this.latest = null;
    // The staff code of the open desk, and the claims it has shown, to mark new ones.
    this.deskCode = null;
    this.seenClaims = null;
    this.deskTimer = null;
    // The premium period the plan cards show, the reference data they were drawn from,
    // the calculator's extra service lines, and the last desk queue (for the filters).
    this.period = "monthly";
    this.reference = null;
    this.extraLines = [];
    this.lastQueue = null;
    // Whether this page has the cost calculator (the public page does not).
    this.liveTools = false;
    // What the desk has open in steps 2 and 3: {type: "claim", code} or {type: "pre", id}.
    this.selected = null;
    this.steps = null;
  }

  /**
   * Fill the facts and form choices, connect the forms, and show the plans and network.
   *
   * :return: A promise that settles once the plans and network show.
   */
  start() {
    for (const [name, id] of Object.entries(InsurerPage.FACT_IDS)) {
      this.byId(id).textContent = PlanData.FACTS[name];
    }
    this.setText("fact-year", `1 Jan to 31 Dec ${PlanData.PLAN_YEAR}`);
    this.byId("desk-demo-code").textContent = PlanData.STAFF_DEMO_CODE;
    this.byId("registry-link").href = PlanData.LINKS.registry;
    for (const id of ["hub-link", "hub-cta", "care-cta"]) {
      const link = this.maybe(id);
      if (link) {
        link.href = PlanData.LINKS.hub;
      }
    }
    // The public page no longer carries the cost calculator or the journey replay: members use the
    // patient hub. The code stays for a page that has them.
    this.liveTools = Boolean(this.maybe("estimate-form"));
    if (this.liveTools) {
      this.fill("est-plan", Object.entries(PlanData.PLANS).map(([key, plan]) => [key, plan.name]));
      this.fill("est-service", Object.entries(PlanData.SERVICES).map(([code, service]) => [code, `${service.name} (${code})`]));
      this.byId("est-plan").value = "silver";
      this.byId("estimate-form").addEventListener("submit", this.onEstimate.bind(this));
      this.byId("est-add-line").addEventListener("click", this.addLine.bind(this));
    }
    this.maybe("journey-play")?.addEventListener("click", this.replayJourney.bind(this));
    this.byId("desk-form").addEventListener("submit", this.onDeskOpen.bind(this));
    this.byId("premium-monthly").addEventListener("click", this.showPeriod.bind(this, "monthly"));
    this.byId("premium-yearly").addEventListener("click", this.showPeriod.bind(this, "yearly"));
    this.byId("desk-filter-status").addEventListener("change", this.onFilter.bind(this));
    this.byId("desk-filter-provider").addEventListener("change", this.onFilter.bind(this));
    this.byId("desk-refresh").addEventListener("click", this.pollDesk.bind(this));
    this.byId("desk-reset").addEventListener("click", this.onDeskReset.bind(this));
    this.byId("desk-signout").addEventListener("click", () => this.closeDesk(""));
    this.byId("desk-ask").addEventListener("submit", this.onAskPatient.bind(this));
    this.byId("desk-next-claim").addEventListener("click", () => this.nextClaim());
    this.byId("desk-review-next").addEventListener("click", () => this.steps?.done("review", "Reviewed"));
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    // The step bar needs a real page; the tests' stand-in document cannot search by attribute.
    this.steps = typeof window !== "undefined" ? Steps.start(this.byId("desk-body"), this.doc) : null;
    return this.render();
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
   * Read the page's public state: plans, coverage, network and facts, and the latest
   * estimate shown here. No member's data.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    return {
      ...InsurerView.stateOf(await this.store.reference(), this.store.dataSource),
      latestEstimateOnThisPage: this.latest ? {...this.latest} : null,
    };
  }

  /**
   * Estimate what a plan pays for a service. Changes nothing.
   *
   * :param args: plan, serviceCode, and optional amount (euros), quantity, inNetwork,
   *   emergency and deductibleMet.
   * :return: A promise of the estimate, or of {ok: false, reason, field}.
   */
  async estimateCoverage(args) {
    const reference = await this.store.reference();
    const answer = CoverageRules.estimate(reference.plans, reference.rules, args);
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Show the plan cards, the comparison table, the network and the data note.
   *
   * :return: A promise that settles once they show.
   */
  async render() {
    const reference = await this.store.reference();
    const state = InsurerView.stateOf(reference, this.store.dataSource);
    this.reference = reference;
    this.renderPlans(state.plans);
    const rows = state.coverage.map((row) => {
      const line = this.element("tr");
      const head = this.element("th");
      head.setAttribute("scope", "row");
      head.append(this.element("span", row.service, "service"), this.element("span", row.code, "code"));
      line.append(head, this.element("td", row.listPrice, "num"));
      for (const plan of ["basic", "silver", "gold"]) {
        const text = row[plan];
        line.append(this.element("td", text, text.startsWith("Not covered") ? "excluded" : ""));
      }
      return line;
    });
    this.byId("coverage-rows").replaceChildren(...rows);
    const providers = state.network.map((provider) => {
      const item = this.element("li");
      item.append(
        this.element("span", provider.name.slice(0, 1), "provider-initial"),
        this.element("span", provider.name, "provider-name"),
        this.element("span", provider.type, "provider-type"),
        this.element("span", provider.bills, "provider-bills"),
      );
      return item;
    });
    this.byId("network-list").replaceChildren(...providers);
    this.setText("stat-network", String(state.network.length));
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /**
   * Show the three plan columns, with premiums for the chosen period and a bar of the
   * most a year could cost: twelve premiums plus the out-of-pocket maximum.
   *
   * :param plans: The plans as InsurerView.stateOf gives them.
   */
  renderPlans(plans) {
    const raw = this.reference.plans;
    const worst = (key) => raw[key].monthlyPremiumCents * 12 + raw[key].outOfPocketMaxCents;
    const scale = Math.max(...plans.map((plan) => worst(plan.key)));
    const cards = plans.map((plan) => {
      const info = raw[plan.key];
      const chosen = plan.key === InsurerPage.MOST_CHOSEN;
      const card = this.element("article", "", `plan-card plan-${plan.key}${chosen ? " chosen" : ""}`);
      if (chosen) {
        card.append(this.element("p", "Most chosen", "badge"));
      }
      const yearly = this.period === "yearly";
      const price = this.element("p", "", "premium");
      price.append(
        this.element("span", yearly ? CoverageRules.money(info.monthlyPremiumCents * 12) : plan.monthlyPremium, "premium-num"),
        this.element("span", yearly ? "per year" : "per month", "per"),
      );
      const figures = this.element("dl", "", "plan-figures");
      for (const [label, value] of [["Deductible", plan.annualDeductible], ["Out-of-pocket max", plan.outOfPocketMax]]) {
        const pair = this.element("div");
        pair.append(this.element("dt", label), this.element("dd", value));
        figures.append(pair);
      }
      const bar = this.element("div", "", "worst-bar");
      const premiums = Math.round(info.monthlyPremiumCents * 12 / scale * 1000) / 10;
      const oop = Math.round(info.outOfPocketMaxCents / scale * 1000) / 10;
      bar.innerHTML = `<svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="track" x="0" y="0" width="100" height="8" rx="4"/><rect class="seg-premium" x="0" y="0" width="${premiums}" height="8" rx="4"/><rect class="seg-oop" x="${premiums}" y="0" width="${oop}" height="8"/></svg>`;
      const pick = this.liveTools ? this.element("button", `Calculate with ${plan.name.replace("Meridian ", "")}`, chosen ? "cta small" : "cta ghost small") : null;
      if (pick) {
        pick.type = "button";
        pick.addEventListener("click", this.pickPlan.bind(this, plan.key));
      }
      card.append(
        this.element("h3", plan.name),
        price,
        figures,
        this.element("p", `Most a year can cost: ${CoverageRules.money(worst(plan.key))}`, "worst-label"),
        bar,
        this.element("p", plan.summary, "plan-summary"),
        ...(pick ? [pick] : []),
      );
      return card;
    });
    this.byId("plan-cards").replaceChildren(...cards);
  }

  /**
   * Switch the plan cards between monthly and yearly premiums.
   *
   * :param period: "monthly" or "yearly".
   */
  showPeriod(period) {
    this.period = period;
    this.byId("premium-monthly").setAttribute("aria-pressed", String(period === "monthly"));
    this.byId("premium-yearly").setAttribute("aria-pressed", String(period === "yearly"));
    if (this.reference) {
      this.renderPlans(InsurerView.stateOf(this.reference, this.store.dataSource).plans);
    }
  }

  /**
   * Choose a plan in the calculator and go there. The calculator sits in another tab, so a
   * hidden calculator is opened through its hash (sections.js listens for it).
   *
   * :param key: The plan key.
   */
  pickPlan(key) {
    this.byId("est-plan").value = key;
    const calculator = this.byId("estimate");
    if (calculator.hidden && globalThis.location) {
      globalThis.location.hash = "#estimate";
      return;
    }
    calculator.scrollIntoView?.({behavior: "smooth", block: "start"});
  }

  /** Add one more service line to the calculator. */
  addLine() {
    if (this.extraLines.length >= InsurerPage.MAX_EXTRA_LINES) {
      return;
    }
    const row = this.element("div", "", "line-row extra");
    const select = this.doc.createElement("select");
    select.setAttribute("aria-label", `Service ${this.extraLines.length + 2}`);
    for (const [code, service] of Object.entries(PlanData.SERVICES)) {
      if (service.priceCents !== null) {
        select.append(new Option(`${service.name} (${code})`, code));
      }
    }
    select.value = "LAB-CBC";
    const quantity = this.doc.createElement("input");
    quantity.type = "number";
    quantity.min = "1";
    quantity.max = "60";
    quantity.value = "1";
    quantity.setAttribute("aria-label", `Quantity of service ${this.extraLines.length + 2}`);
    const remove = this.element("button", "Remove", "link-button");
    remove.type = "button";
    const line = {row, select, quantity};
    remove.addEventListener("click", () => {
      this.extraLines = this.extraLines.filter((other) => other !== line);
      row.remove();
      this.byId("est-add-line").hidden = false;
    });
    const grow = this.element("div", "", "grow");
    grow.append(select);
    const qty = this.element("div", "", "qty");
    qty.append(quantity);
    row.append(grow, qty, remove);
    this.extraLines.push(line);
    this.byId("est-extra-lines").append(row);
    this.byId("est-add-line").hidden = this.extraLines.length >= InsurerPage.MAX_EXTRA_LINES;
  }

  /**
   * Estimate a basket of service lines on one plan, from the plan rules in the browser.
   * Each line is estimated on its own; when the deductible is not yet paid, the lines
   * together use at most one deductible.
   *
   * :param reference: {plans, rules, network}.
   * :param plan: The plan key.
   * :param lines: [{serviceCode, quantity, amount?}].
   * :param flags: {inNetwork, emergency, deductibleMet}.
   * :return: {ok: true, results, totalCents, insurerCents, patientCents, deductibleCents}
   *   or the first refusal, with its line index.
   */
  static basket(reference, plan, lines, flags) {
    const results = [];
    let total = 0;
    let base = 0;
    let extra = 0;
    for (const [index, line] of lines.entries()) {
      const args = {plan: plan, ...line, ...flags};
      const result = CoverageRules.estimate(reference.plans, reference.rules, args);
      if (!result.ok) {
        return {...result, line: index};
      }
      const met = flags.deductibleMet ? result : CoverageRules.estimate(reference.plans, reference.rules, {...args, deductibleMet: true});
      results.push(result);
      total += result.insurerPaysCents + result.patientPaysCents;
      base += met.patientPaysCents;
      extra += Math.max(0, result.patientPaysCents - met.patientPaysCents);
    }
    const deductible = Math.min(extra, reference.plans[plan].deductibleCents);
    const patient = lines.length === 1 ? results[0].patientPaysCents : Math.min(total, base + deductible);
    return {ok: true, results: results, totalCents: total, insurerCents: total - patient, patientCents: patient, deductibleCents: lines.length === 1 ? extra : deductible};
  }

  /**
   * Draw a stacked bar: Meridian pays, your deductible, the rest of your share.
   *
   * :param basket: The answer from basket().
   * :param className: The bar's class.
   * :return: The element.
   */
  stackedBar(basket, className = "stack") {
    const holder = this.element("div", "", className);
    const total = basket.totalCents || 1;
    const insurer = Math.round(basket.insurerCents / total * 1000) / 10;
    const deductible = Math.round(basket.deductibleCents / total * 1000) / 10;
    const rest = Math.max(0, Math.round((100 - insurer - deductible) * 10) / 10);
    holder.innerHTML = `<svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="12" rx="6"/><rect class="seg-insurer" x="0" width="${insurer}" height="12"/><rect class="seg-deductible" x="${insurer}" width="${deductible}" height="12"/><rect class="seg-you" x="${insurer + deductible}" width="${rest}" height="12"/></svg>`;
    return holder;
  }

  /**
   * Show a calculation in the calculator.
   *
   * :param planKey: The chosen plan.
   * :param lines: The service lines.
   * :param flags: The switches.
   * :param basket: The answer from basket() for these.
   */
  renderEstimate(planKey, lines, flags, basket) {
    const panel = this.byId("estimate-result");
    this.byId("estimate-error").textContent = "";
    this.byId("estimate-empty").hidden = true;
    const money = CoverageRules.money;
    const plan = this.reference.plans[planKey];
    const single = basket.results.length === 1;
    const answer = single
      ? basket.results[0].answer
      : `${plan.name} pays ${money(basket.insurerCents)} and you pay ${money(basket.patientCents)} of ${money(basket.totalCents)}.`;
    const big = this.element("div", "", "big-split");
    for (const [label, cents, name] of [["Meridian pays", basket.insurerCents, "insurer"], ["You pay", basket.patientCents, "member"]]) {
      const cell = this.element("div", "", `big ${name}`);
      cell.append(this.element("span", label, "big-label"), this.element("span", money(cents), "big-num"));
      big.append(cell);
    }
    const legend = this.element("ul", "", "legend");
    for (const [label, cents, name] of [["Meridian pays", basket.insurerCents, "insurer"], ["Your deductible", basket.deductibleCents, "deductible"], ["Rest of your share", basket.patientCents - basket.deductibleCents, "you"]]) {
      const item = this.element("li", "", `key-${name}`);
      item.append(this.element("span", "", "swatch"), this.element("span", `${label} ${money(Math.max(0, cents))}`));
      legend.append(item);
    }
    const parts = [this.element("p", answer, "answer"), big, this.stackedBar(basket), legend];
    let effect;
    if (flags.deductibleMet) {
      effect = "Your deductible is counted as already paid this year.";
    } else if (basket.deductibleCents > 0) {
      const met = InsurerPage.basket(this.reference, planKey, lines, {...flags, deductibleMet: true});
      effect = `${money(basket.deductibleCents)} of your share goes toward the ${money(plan.deductibleCents)} deductible. Once it is paid, the same care would cost you ${money(met.patientCents)}.`;
    } else {
      effect = "The deductible does not change this: fixed fees and fully covered services do not use it.";
    }
    parts.push(this.element("p", effect, "effect"));
    const flipped = InsurerPage.basket(this.reference, planKey, lines, {...flags, inNetwork: !flags.inNetwork});
    if (flipped.ok && flipped.patientCents !== basket.patientCents) {
      parts.push(this.element("p", flags.inNetwork
        ? `Out of network you would pay ${money(flipped.patientCents)}.`
        : `In the network you would pay ${money(flipped.patientCents)}.`, "effect"));
    }
    for (const result of basket.results) {
      if (result.preApprovalRequired) {
        parts.push(this.element("p", `${result.service} needs pre-approval first. Ask for it in the CareRelay patient hub; without it the claim is held.`, "flag"));
      }
    }
    const compare = this.element("div", "", "plan-compare");
    compare.append(this.element("p", "The same care on each plan, what you pay", "mini-title"));
    for (const key of Object.keys(this.reference.plans)) {
      const other = InsurerPage.basket(this.reference, key, lines, flags);
      if (!other.ok) {
        continue;
      }
      const row = this.element("div", "", `mini-row${key === planKey ? " current" : ""}`);
      row.append(this.element("span", this.reference.plans[key].name.replace("Meridian ", ""), "mini-name"), this.stackedBar(other, "stack mini"), this.element("span", money(other.patientCents), "mini-num"));
      compare.append(row);
    }
    parts.push(compare);
    const notes = this.element("details", "", "notes");
    notes.append(this.element("summary", "How this was worked out"));
    for (const result of basket.results) {
      notes.append(this.element("p", `${result.service} ×${result.quantity}: ${result.how} Based on ${result.amountSource}; deductible ${result.deductibleAssumed}. ${result.note}`, "note"));
    }
    if (!single) {
      notes.append(this.element("p", "Several services are estimated one by one and share a single deductible, so the total is an estimate.", "note"));
    }
    parts.push(notes);
    panel.replaceChildren(...parts);
  }

  /**
   * Handle the calculator form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the estimate shows.
   */
  async onEstimate(event) {
    event.preventDefault();
    const amount = String(this.byId("est-amount").value).trim();
    const first = {serviceCode: this.byId("est-service").value, quantity: Number(this.byId("est-quantity").value)};
    if (amount) {
      first.amount = Number(amount);
    }
    const lines = [first, ...this.extraLines.map((line) => ({serviceCode: line.select.value, quantity: Number(line.quantity.value)}))];
    const flags = {
      inNetwork: Boolean(this.byId("est-in-network").checked),
      emergency: Boolean(this.byId("est-emergency").checked),
      deductibleMet: Boolean(this.byId("est-deductible-met").checked),
    };
    const plan = this.byId("est-plan").value;
    this.reference = await this.store.reference();
    const basket = InsurerPage.basket(this.reference, plan, lines, flags);
    if (!basket.ok) {
      this.byId("estimate-error").textContent = basket.line ? `Service ${basket.line + 1}: ${basket.reason}` : basket.reason;
      this.byId("estimate-result").replaceChildren();
      this.byId("estimate-empty").hidden = false;
      return;
    }
    this.latest = lines.length === 1
      ? {...basket.results[0], dataSource: this.store.dataSource}
      : {ok: true, planName: this.reference.plans[plan].name, services: basket.results.map((result) => result.serviceCode), insurerPays: CoverageRules.money(basket.insurerCents), patientPays: CoverageRules.money(basket.patientCents), dataSource: this.store.dataSource};
    this.renderEstimate(plan, lines, flags, basket);
  }

  /** Play the claims journey again. */
  replayJourney() {
    const journey = this.maybe("journey");
    if (!journey) {
      return;
    }
    journey.setAttribute("data-run", journey.getAttribute("data-run") === "a" ? "b" : "a");
  }

  /** :return: The theme this browser chose before, or null to follow the system. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem(InsurerPage.THEME_KEY) || null;
    } catch {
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
  }

  /** Switch between light and dark and remember it in this browser. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    this.showTheme(next);
    try {
      globalThis.localStorage?.setItem(InsurerPage.THEME_KEY, next);
    } catch {
      // Private windows may refuse storage; the theme still changes for this visit.
    }
  }

  /**
   * Handle the claims desk sign-in: read the queue, then keep reading it.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the queue shows or the error does.
   */
  async onDeskOpen(event) {
    event.preventDefault();
    const code = String(this.byId("desk-code").value).trim();
    this.seenClaims = null;
    const opened = await this.refreshDesk(code);
    if (opened && typeof window !== "undefined" && !this.deskTimer) {
      this.deskTimer = window.setInterval(this.pollDesk.bind(this), InsurerPage.DESK_POLL_MS);
    }
  }

  /**
   * Read the queue again while the desk is open.
   *
   * :return: A promise that settles once it shows.
   */
  async pollDesk() {
    if (this.deskCode) {
      try {
        await this.refreshDesk(this.deskCode);
      } catch (error) {
        this.byId("desk-live").textContent = "Lost contact with the claims inbox. Retrying…";
      }
    }
  }

  /**
   * Read and show the claims desk queue.
   *
   * :param code: The staff code.
   * :return: A promise of true when the desk is open.
   */
  async refreshDesk(code) {
    let queue;
    try {
      queue = await this.store.staffQueue(code);
    } catch (error) {
      queue = {ok: false, reason: "The claims inbox could not be reached. Try again shortly."};
    }
    if (!queue.ok) {
      this.closeDesk(queue.reason);
      return false;
    }
    const wasOpen = this.deskCode !== null;
    this.deskCode = code;
    this.byId("desk-error").textContent = "";
    this.renderDesk(queue);
    if (!wasOpen) {
      this.steps?.reset();
      this.announce(true, "desk");
    }
    return true;
  }

  /**
   * Tell the rest of the page that a staff member signed in or out. sections.js swaps the tabs
   * and site.js switches the assistant's mode on these two events.
   *
   * :param signedIn: True for signed in.
   * :param role: The role, "desk" for the claims desk.
   */
  announce(signedIn, role = "desk") {
    if (typeof this.doc.dispatchEvent === "function" && typeof CustomEvent === "function") {
      this.doc.dispatchEvent(new CustomEvent(signedIn ? "staff-signed-in" : "staff-signed-out", {detail: {role: role}}));
    }
  }

  /**
   * Close the desk and say why.
   *
   * :param reason: The reason.
   */
  closeDesk(reason) {
    const wasOpen = this.deskCode !== null;
    this.deskCode = null;
    this.selected = null;
    if (this.deskTimer && typeof window !== "undefined") {
      window.clearInterval(this.deskTimer);
    }
    this.deskTimer = null;
    this.byId("desk-error").textContent = reason;
    this.byId("desk-body").hidden = true;
    this.byId("desk-live").textContent = "Signed out.";
    this.say("");
    if (wasOpen) {
      this.announce(false, "desk");
    }
  }

  /** Say something in the line under the workspace header. */
  say(text) {
    this.byId("desk-message").textContent = text;
  }

  /**
   * Show the claims desk queue. Claims not shown before get a "new" mark.
   *
   * :param queue: {claims, preApprovals, inbox}.
   */
  renderDesk(queue) {
    const seen = this.seenClaims;
    this.lastQueue = queue;
    this.seenClaims = new Set(queue.claims.map((claim) => claim.claimCode));
    this.fillFilter("desk-filter-status", [...new Set(queue.claims.map((claim) => claim.status))].sort().map((status) => [status, status]));
    this.fillFilter("desk-filter-provider", [...new Map(queue.claims.map((claim) => [claim.provider, claim.providerName || claim.provider])).entries()].sort((a, b) => a[1].localeCompare(b[1])));
    const status = this.byId("desk-filter-status").value;
    const provider = this.byId("desk-filter-provider").value;
    const shown = queue.claims.filter((claim) => (!status || claim.status === status) && (!provider || claim.provider === provider));
    this.byId("desk-claims").replaceChildren(...(shown.length
      ? shown.map((claim) => this.claimItem(claim, seen !== null && !seen.has(claim.claimCode)))
      : [this.element("li", queue.claims.length ? "No claims match these filters." : "No claims yet. Patients send them from their claim basket; load demo data from the CareRelay hub to see an example.", "hint")]));
    this.byId("desk-preapprovals").replaceChildren(...(queue.preApprovals.length
      ? queue.preApprovals.map((request) => this.preApprovalItem(request))
      : [this.element("li", "No pre-approval requests yet.", "hint")]));
    const attempts = queue.inbox.map((entry) => {
      const item = this.element("li", "", entry.result === "accepted" ? "ok" : "refused");
      item.append(
        this.element("span", InsurerPage.time(entry.at), "when"),
        this.element("span", entry.provider || "unknown sender", "who"),
        this.element("span", entry.result, "what"),
        this.element("span", entry.detail, "why"),
      );
      return item;
    });
    if (!attempts.length) {
      attempts.push(this.element("li", "No delivery attempts since the server started or the demo was reset.", "empty"));
    }
    this.byId("desk-inbox").replaceChildren(...attempts);
    const waiting = queue.preApprovals.filter((request) => request.status === "pending").length;
    this.byId("desk-kpi-claims").textContent = String(shown.length);
    this.byId("desk-kpi-paid").textContent = CoverageRules.money(shown.reduce((sum, claim) => sum + claim.insurerCents, 0)).replace(/\.00$/, "");
    this.byId("desk-kpi-waiting").textContent = String(waiting);
    this.renderDonut(queue.claims);
    this.renderSelection();
    this.byId("desk-body").hidden = false;
    this.byId("desk-live").textContent = `Live · ${queue.claims.length} claims · ${waiting} pre-approvals waiting · refreshes every ${InsurerPage.DESK_POLL_MS / 1000} s · read at ${InsurerPage.time(new Date().toISOString())}`;
  }

  /**
   * Fill a desk filter with choices, keeping the current choice when it still exists.
   *
   * :param id: The select's id.
   * :param pairs: A list of [value, label].
   */
  fillFilter(id, pairs) {
    const select = this.byId(id);
    const current = select.value;
    select.replaceChildren(new Option("All", ""), ...pairs.map(([value, label]) => new Option(label, value)));
    select.value = pairs.some(([value]) => value === current) ? current : "";
  }

  /** Show the last queue again with the chosen filters. */
  onFilter() {
    if (this.lastQueue) {
      this.renderDesk(this.lastQueue);
    }
  }

  /**
   * Draw the claims by status as a ring, with a legend.
   *
   * :param claims: All claims in the queue.
   */
  renderDonut(claims) {
    const total = claims.length || 1;
    const radius = 15.9155;
    let offset = 25;
    const arcs = [];
    const items = [];
    for (const [index, status] of InsurerPage.STATUSES.entries()) {
      const count = claims.filter((claim) => claim.status === status).length;
      if (!count) {
        continue;
      }
      const share = Math.round(count / total * 1000) / 10;
      arcs.push(`<circle class="arc s${index}" cx="21" cy="21" r="${radius}" fill="none" stroke-width="6" stroke-dasharray="${share} ${Math.round((100 - share) * 10) / 10}" stroke-dashoffset="${Math.round(offset * 10) / 10}"/>`);
      offset -= share;
      const item = this.element("li", "", `s${index}`);
      item.append(this.element("span", "", "swatch"), this.element("span", `${status} · ${count}`));
      items.push(item);
    }
    this.byId("desk-donut").innerHTML = `<svg viewBox="0 0 42 42"><circle class="ring" cx="21" cy="21" r="${radius}" fill="none" stroke-width="6"/>${arcs.join("")}<text x="21" y="23.5" text-anchor="middle" class="donut-num">${claims.length}</text></svg>`;
    this.byId("desk-legend").replaceChildren(...items);
  }

  /**
   * Put the demo data back as it started, after the staff member confirms.
   *
   * :return: A promise that settles once the queue shows again.
   */
  async onDeskReset() {
    if (!this.deskCode) {
      return;
    }
    if (typeof globalThis.confirm === "function" && !globalThis.confirm("Reset the demo claims, pre-approvals, members' usage and inbox log to how they started?")) {
      return;
    }
    let result;
    try {
      result = await this.store.resetDemo(this.deskCode);
    } catch (error) {
      result = {ok: false, reason: "The reset could not be sent. Try again shortly."};
    }
    this.say(result.ok ? "" : result.reason);
    if (result.ok) {
      this.seenClaims = null;
      await this.refreshDesk(this.deskCode);
      this.byId("desk-live").textContent = `Demo data reset. ${this.byId("desk-live").textContent}`;
    }
  }

  /**
   * :param status: A claim or pre-approval status.
   * :return: The chip class: "ok", "stop" or "wait".
   */
  static chipClass(status) {
    return status === "approved" ? "ok" : status === "denied" ? "stop" : "wait";
  }

  /**
   * One claim in the queue (step 1), as a button that opens it for review.
   *
   * :param claim: The stored claim.
   * :param fresh: Whether it arrived since the last read.
   * :return: The list item.
   */
  claimItem(claim, fresh) {
    const item = this.element("li", "", `pick-item${fresh ? " fresh" : ""}`);
    const button = this.element("button");
    button.type = "button";
    button.addEventListener("click", () => this.select({type: "claim", code: claim.claimCode}));
    const main = this.element("span", "", "pick-main");
    main.append(
      this.element("span", `${claim.claimCode}${fresh ? " · new" : ""}`, "who"),
      this.element("span", `${claim.providerName || claim.provider} · member pays ${CoverageRules.money(claim.patientCents)}`, "what"),
    );
    button.append(main, this.element("span", claim.status, `s-chip ${InsurerPage.chipClass(claim.status)}`));
    item.append(button);
    return item;
  }

  /**
   * One pre-approval request in the queue (step 1), as a button that opens it.
   *
   * :param request: The pre-approval record.
   * :return: The list item.
   */
  preApprovalItem(request) {
    const item = this.element("li", "", "pick-item");
    const button = this.element("button");
    button.type = "button";
    button.addEventListener("click", () => this.select({type: "pre", id: request.id}));
    const main = this.element("span", "", "pick-main");
    const where = PlanData.NETWORK[request.provider] ? PlanData.NETWORK[request.provider].name : request.provider;
    main.append(
      this.element("span", `${request.id} · ${request.serviceCode}`, "who"),
      this.element("span", `${request.patientId} · planned at ${where}`, "what"),
    );
    button.append(main, this.element("span", request.status, `s-chip ${InsurerPage.chipClass(request.status)}`));
    item.append(button);
    return item;
  }

  /**
   * Open a claim or a pre-approval request: step 1 is done and step 2 shows it.
   *
   * :param selected: {type: "claim", code} or {type: "pre", id}.
   */
  select(selected) {
    this.selected = selected;
    this.byId("desk-next-claim").hidden = true;
    this.say("");
    this.steps?.reset();
    this.renderSelection();
    const found = this.current();
    if (found && this.steps) {
      this.steps.done("queue", selected.type === "claim" ? `${found.claimCode} · ${found.status}` : `${found.id} · ${found.status}`);
    }
  }

  /** :return: The open claim or request from the last queue, or null. */
  current() {
    const queue = this.lastQueue;
    const selected = this.selected;
    if (!queue || !selected) {
      return null;
    }
    return selected.type === "claim"
      ? queue.claims.find((claim) => claim.claimCode === selected.code) || null
      : queue.preApprovals.find((request) => request.id === selected.id) || null;
  }

  /** Back to step 1 for the next one. */
  nextClaim() {
    this.selected = null;
    this.byId("desk-next-claim").hidden = true;
    this.say("");
    this.byId("desk-review").replaceChildren();
    this.byId("desk-decide").replaceChildren();
    this.byId("desk-ask").hidden = true;
    this.steps?.reset();
  }

  /**
   * Draw one labelled fact.
   *
   * :param list: The dl element.
   * :param label: The term.
   * :param value: The text.
   */
  fact(list, label, value) {
    list.append(this.element("dt", label), this.element("dd", value));
  }

  /** Redraw steps 2 and 3 for what is open, after a selection or a new queue. */
  renderSelection() {
    const found = this.current();
    const review = this.byId("desk-review");
    const decide = this.byId("desk-decide");
    const ask = this.byId("desk-ask");
    if (!found) {
      review.replaceChildren();
      decide.replaceChildren();
      ask.hidden = true;
      return;
    }
    const facts = this.element("dl", "", "review-facts");
    if (this.selected.type === "claim") {
      const claim = found;
      this.fact(facts, "Claim", claim.claimCode);
      this.fact(facts, "Status", claim.status);
      this.fact(facts, "Member", `${claim.patientId} · ${claim.memberNumber}`);
      this.fact(facts, "Care from", claim.providerName || claim.provider);
      this.fact(facts, "Sent by", `The patient, through the Alderbrook Care Registry · ${InsurerPage.time(claim.receivedAt)}`);
      this.fact(facts, "Registry check", claim.verification ? `${claim.verification.result}${claim.verification.detail ? `: ${claim.verification.detail}` : ""}` : "unknown");
      this.fact(facts, "We pay", CoverageRules.money(claim.insurerCents));
      this.fact(facts, "Member pays", CoverageRules.money(claim.patientCents));
      if (claim.reason) {
        this.fact(facts, "Why", claim.reason);
      }
      const lines = this.element("ul", "", "review-lines");
      for (const line of claim.lines) {
        lines.append(this.element("li", `${line.code}${line.quantity > 1 ? ` ×${line.quantity}` : ""} ${CoverageRules.money(line.amountCents)}: ${line.outcome}`));
      }
      const extras = [];
      for (const doc of claim.documents || []) {
        extras.push(this.element("li", `Document from the patient: ${doc.title}`));
      }
      for (const request of claim.docRequests || []) {
        extras.push(this.element("li", `Asked the patient: ${request.status}${request.answer ? ` (“${request.answer.slice(0, 80)}”)` : ""}`));
      }
      review.replaceChildren(facts, this.element("h4", "Lines"), lines, ...(extras.length ? [this.element("h4", "Documents"), ...extras.map((item) => {
        const list = this.element("ul", "", "review-lines");
        list.append(item);
        return list;
      })] : []));
      const pending = this.lastQueue.preApprovals.filter((request) => request.patientId === claim.patientId && request.status === "pending");
      const notes = [];
      if (pending.length) {
        notes.push(this.element("p", `This member has ${pending.length === 1 ? "a pre-approval request" : "pre-approval requests"} waiting. Deciding ${pending.length === 1 ? "it" : "them"} also decides the held claim.`, "note-box"));
        for (const request of pending) {
          notes.push(this.decisionBlock(request));
        }
      } else if (claim.status === "needs pre-approval") {
        notes.push(this.element("p", "The member has not asked for pre-approval yet. They ask in the patient hub; nothing to decide until then.", "note-box"));
      } else if (claim.status === "needs documents") {
        notes.push(this.element("p", "Waiting for documents from the patient. Ask below if you have not yet.", "note-box"));
      } else {
        notes.push(this.element("p", `Nothing to decide: the plan's rules already decided this claim (${claim.status}).`, "note-box"));
      }
      decide.replaceChildren(...notes);
      ask.hidden = false;
    } else {
      const request = found;
      this.fact(facts, "Request", request.id);
      this.fact(facts, "Status", request.status);
      this.fact(facts, "Member", request.patientId);
      this.fact(facts, "Service", request.serviceCode);
      this.fact(facts, "Planned at", PlanData.NETWORK[request.provider] ? PlanData.NETWORK[request.provider].name : request.provider);
      if (request.note) {
        this.fact(facts, "Member's note", request.note);
      }
      const held = this.lastQueue.claims.filter((claim) => claim.patientId === request.patientId && claim.status === "needs pre-approval");
      review.replaceChildren(facts, ...(held.length ? [this.element("p", `${held.length} claim${held.length === 1 ? "" : "s"} from this member ${held.length === 1 ? "is" : "are"} held until this is decided.`, "note-box")] : []));
      decide.replaceChildren(request.status === "pending" ? this.decisionBlock(request) : this.element("p", `Already ${request.status}${request.validUntil ? `, valid until ${request.validUntil}` : ""}.`, "note-box"));
      ask.hidden = true;
    }
  }

  /**
   * The Approve and Deny buttons for one pending pre-approval request.
   *
   * :param request: The pending record.
   * :return: The block.
   */
  decisionBlock(request) {
    const block = this.element("div", "", "decision");
    block.append(this.element("p", `${request.id}: ${request.serviceCode} for ${request.patientId}`, "who"));
    const approve = this.element("button", "Approve");
    approve.type = "button";
    approve.addEventListener("click", () => this.decide(request.id, "approved"));
    const deny = this.element("button", "Deny", "secondary");
    deny.type = "button";
    deny.addEventListener("click", () => this.decide(request.id, "denied"));
    block.append(approve, deny);
    return block;
  }

  /**
   * Ask the patient for a document about the open claim, then read the queue again. The insurer
   * never asks a provider: the server refuses it.
   *
   * :param event: The ask form's submit event.
   * :return: A promise that settles once the queue shows again.
   */
  async onAskPatient(event) {
    event.preventDefault();
    const claim = this.selected && this.selected.type === "claim" ? this.current() : null;
    if (!this.deskCode || !claim) {
      return;
    }
    const text = this.byId("desk-ask-text").value.trim();
    if (text.length < 5) {
      this.say("Say what you need from the patient, in at least a few words.");
      return;
    }
    let result;
    try {
      result = await this.store.askDocument(this.deskCode, claim.claimCode, text);
    } catch (error) {
      result = {ok: false, reason: "The request could not be sent. Try again shortly."};
    }
    if (!result.ok) {
      this.say(result.reason);
      return;
    }
    this.byId("desk-ask-text").value = "";
    this.say("Asked the patient. They will see it in the patient hub and decide what to send.");
    await this.refreshDesk(this.deskCode);
    this.steps?.done("decide", "Asked the patient for a document", {advance: false});
    this.byId("desk-next-claim").hidden = false;
  }

  /**
   * Decide a pre-approval from the desk, then read the queue again.
   *
   * :param id: The request ID.
   * :param decision: "approved" or "denied".
   * :return: A promise that settles once the queue shows again.
   */
  async decide(id, decision) {
    if (!this.deskCode) {
      return;
    }
    let result;
    try {
      result = await this.store.decide(this.deskCode, id, decision, decision === "approved" ? "Approved at the claims desk." : "Denied at the claims desk.");
    } catch (error) {
      result = {ok: false, reason: "The decision could not be sent. Read the queue again before retrying."};
    }
    this.say(result.ok ? `${id} ${decision}.` : result.reason);
    await this.refreshDesk(this.deskCode);
    if (result.ok) {
      this.steps?.done("decide", `${id} ${decision}`, {advance: false});
      this.byId("desk-next-claim").hidden = false;
    }
  }

  /**
   * Show an ISO time as "2026-11-24 10:41 UTC".
   *
   * :param iso: The ISO time.
   * :return: The text.
   */
  static time(iso) {
    return typeof iso === "string" ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : "";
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
