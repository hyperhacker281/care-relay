import { LindenClock } from "./linden-clock.js";
import { LindenData } from "./linden-data.js";
import { LindenRules } from "./linden-rules.js";

/**
 * Connects index.html to the dispensary store and Linden's rules.
 *
 * The page's forms call the same operations the assistant calls: getState, findMedicine,
 * checkBooking, bookAppointment, checkCompounding and requestCompounding. All are async,
 * because the store may read the pharmacy's own server. An operation returns
 * {ok: false, reason, field} when it refuses, changes nothing then, and never moves focus
 * or resets a form: the form handlers do that.
 */
export class LindenPage {
  /** The page elements that show the pharmacy's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    hours: "fact-hours",
    pharmacist: "fact-pharmacist",
    prescriptions: "fact-prescriptions",
    collection: "fact-collection",
    compounding: "fact-compounding",
    privacy: "fact-privacy",
    payment: "fact-payment",
  };

  /** How many open slots per service the state lists. */
  static SLOTS_IN_STATE = 10;

  /** A batch expiring within this many days shows amber on its jar. */
  static SOON_DAYS = 90;

  /** The neighbours the assistant can ask when Linden does not have a medicine. */
  static NEIGHBOURS = "Harbourside Chemist and Oakfield 24h Pharmacy";

  /**
   * :param doc: The page's document.
   * :param store: The dispensary store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The latest booking and compounding request made in this tab.
    this.latestBooking = null;
    this.latestCompounding = null;
    // Which week the counselling grid shows: 0 is this week.
    this.weekOffset = 0;
    // The open slots last shown, for the week grid.
    this.openNow = [];
    // Loose stand-ins for the optional elements the page does not have.
    this.spares = new Map();
    // The staff code of the signed-in pharmacist, kept in memory only.
    this.staffCode = "";
    // Called with the server's answer after a prescription was dispensed.
    this.afterDispense = null;
    // Whether this page has the counselling booking and compounding form (the public page does not).
    this.liveTools = false;
  }

  /** The ids of the counselling and compounding tools, which the public page does not carry. */
  static OPTIONAL = new Set(["book-confirmation", "book-error", "book-form", "book-service", "book-slot", "book-topic", "compound-confirmation", "compound-error", "compound-form", "compound-formula", "compound-needed", "compound-quantity", "compound-rx", "slot-grid", "week-label", "week-next", "week-prev"]);

  /**
   * Fill the facts, the form choices and the shelves, and connect the forms.
   *
   * :return: A promise that settles once the page shows the stock and the slots.
   */
  start() {
    for (const [name, id] of Object.entries(LindenPage.FACT_IDS)) {
      this.byId(id).textContent = LindenData.FACTS[name];
    }
    const partners = LindenData.PARTNERS.map((partner) => {
      const item = this.element("li");
      const link = this.element("a", partner.name);
      link.setAttribute("href", partner.link);
      item.append(link, this.element("span", ` · ${partner.offers}`));
      return item;
    });
    this.byId("partner-links").replaceChildren(...partners);
    // The public page has no counselling booking and no compounding form: patients use the
    // patient hub. The code stays for a page that has them (see OPTIONAL).
    this.liveTools = Boolean(this.maybe("book-form") && this.maybe("compound-form"));
    this.fill("book-service", Object.entries(LindenData.SERVICES).map(([value, service]) => [value, `${service.label} (${service.minutes} min)`]));
    this.fill("book-topic", Object.entries(LindenData.TOPICS));
    this.fill("compound-formula", Object.entries(LindenData.FORMULAS).map(([value, formula]) => [value, `${formula.name}, ${LindenRules.euro(formula.priceCents)}`]));
    this.byId("search-form").addEventListener("submit", this.onSearch.bind(this));
    this.byId("book-form").addEventListener("submit", this.onBook.bind(this));
    this.byId("book-service").addEventListener("change", this.onServiceChange.bind(this));
    this.byId("compound-form").addEventListener("submit", this.onCompound.bind(this));
    this.byId("dispense-form").addEventListener("submit", this.onDispense.bind(this));
    this.byId("staff-reset").addEventListener("click", this.onStaffReset.bind(this));
    this.byId("book-slot").addEventListener("change", () => this.renderWeek());
    this.byId("week-prev").addEventListener("click", () => this.moveWeek(-1));
    this.byId("week-next").addEventListener("click", () => this.moveWeek(1));
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.showTheme(this.savedTheme());
    return this.render();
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
    select.replaceChildren(...pairs.map(([value, label]) => new Option(label, value)));
    select.value = pairs.length ? pairs[0][0] : "";
  }

  /**
   * Describe the pharmacy, its stock and its open slots without a page, as the bridge
   * needs.
   *
   * :param snapshot: The inventory snapshot.
   * :param dataSource: Where the stock comes from: Linden's server or demo data.
   * :param now: The current instant.
   * :return: Plain JSON data.
   */
  static stateOf(snapshot, dataSource, now) {
    const today = LindenClock.local(now).date;
    const slots = {};
    for (const service of Object.keys(LindenData.SERVICES)) {
      slots[service] = LindenRules.openSlots(snapshot, service, now).slice(0, LindenPage.SLOTS_IN_STATE);
    }
    return {
      dataSource: dataSource,
      today: today,
      pharmacy: {name: "Linden Pharmacy", ...LindenData.FACTS},
      partners: LindenData.PARTNERS.map((partner) => ({name: partner.name, link: partner.link})),
      catalogue: LindenData.PRODUCTS.map((product) => LindenRules.productView(snapshot, product, today)),
      batches: LindenRules.batchList(snapshot, today),
      services: Object.fromEntries(Object.entries(LindenData.SERVICES).map(([id, service]) => [id, `${service.label}, ${service.minutes} minutes, ${service.price}`])),
      topics: LindenData.TOPICS,
      openSlots: slots,
      compoundingFormulas: Object.entries(LindenData.FORMULAS).map(([id, formula]) => ({
        formulaId: id,
        name: formula.name,
        price: LindenRules.euro(formula.priceCents),
        readyFrom: LindenClock.dateLabel(LindenRules.readyDate(today, formula.leadDays)),
        needsPrescription: true,
      })),
      version: snapshot.version,
    };
  }

  /**
   * Read the page's state: the pharmacy, its stock, open slots and what this tab booked.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    return {
      ...LindenPage.stateOf(await this.store.snapshot(), this.store.dataSource, LindenClock.now()),
      latestOnThisPage: {
        booking: this.latestBooking ? {...this.latestBooking} : null,
        compounding: this.latestCompounding ? {...this.latestCompounding} : null,
      },
    };
  }

  /**
   * Search the catalogue. Changes nothing.
   *
   * :param args: {query, strength?}.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findMedicine(args) {
    const answer = LindenRules.findMedicine(await this.store.snapshot(), args, LindenClock.today());
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Check a booking without changing anything.
   *
   * :param args: {service, slotStart, topic}.
   * :return: A promise of {ok: true, record, summary} or {ok: false, reason, field}.
   */
  async checkBooking(args) {
    return LindenRules.checkBooking(await this.store.snapshot(), args, LindenClock.now());
  }

  /**
   * Book the pharmacist: check, keep the booking and show it.
   *
   * :param args: {service, slotStart, topic}.
   * :return: A promise of the receipt, or of {ok: false, reason, field} with nothing changed.
   */
  async bookAppointment(args) {
    const check = await this.checkBooking(args);
    if (!check.ok) {
      return check;
    }
    const stored = await this.store.book(check.record);
    if (stored.ok === false) {
      // The server checked again and refused, such as a slot taken meanwhile.
      await this.render();
      return {ok: false, reason: stored.reason, field: stored.field};
    }
    this.latestBooking = {code: stored.code, ...check.summary};
    this.byId("book-error").textContent = "";
    this.renderReceipt("book-confirmation", "Appointment booked", [
      ["Code", this.latestBooking.code],
      ["Service", this.latestBooking.service],
      ["When", this.latestBooking.when],
      ["Length", this.latestBooking.length],
      ["About", this.latestBooking.topic],
      ["Where", this.latestBooking.where],
      ["Bring", this.latestBooking.bring],
    ]);
    await this.render();
    return {ok: true, ...this.latestBooking, version: stored.version};
  }

  /**
   * Check a compounding request without changing anything.
   *
   * :param args: {formulaId, quantity, neededBy, hasPrescription}.
   * :return: A promise of {ok: true, record, summary} or {ok: false, reason, field}.
   */
  async checkCompounding(args) {
    return LindenRules.checkCompounding(await this.store.snapshot(), args, LindenClock.today());
  }

  /**
   * Send a compounding request: check, keep it and show it.
   *
   * :param args: {formulaId, quantity, neededBy, hasPrescription}.
   * :return: A promise of the receipt, or of {ok: false, reason, field} with nothing changed.
   */
  async requestCompounding(args) {
    const check = await this.checkCompounding(args);
    if (!check.ok) {
      return check;
    }
    const stored = await this.store.requestCompounding(check.record);
    if (stored.ok === false) {
      await this.render();
      return {ok: false, reason: stored.reason, field: stored.field};
    }
    this.latestCompounding = {code: stored.code, ...check.summary};
    this.byId("compound-error").textContent = "";
    this.renderReceipt("compound-confirmation", "Request sent to the compounding room", [
      ["Code", this.latestCompounding.code],
      ["Preparation", this.latestCompounding.preparation],
      ["Quantity", String(this.latestCompounding.quantity)],
      ["Price", this.latestCompounding.price],
      ["Ready from", this.latestCompounding.readyFrom],
      ["Needed by", this.latestCompounding.neededBy],
      ["Keeps", this.latestCompounding.keeps],
      ["Bring", this.latestCompounding.bring],
    ]);
    await this.render();
    return {ok: true, ...this.latestCompounding, version: stored.version};
  }

  /**
   * Show the shelf of jars (each with its batches), the open slots and the data note.
   *
   * :return: A promise that settles once the page shows them.
   */
  async render() {
    const snapshot = await this.store.snapshot();
    const now = LindenClock.now();
    const today = LindenClock.local(now).date;
    const batches = LindenRules.batchList(snapshot, today);
    let out = 0;
    const jars = LindenData.PRODUCTS.map((product) => {
      const view = LindenRules.productView(snapshot, product, today);
      if (view.packsInStock === 0) {
        out += 1;
      }
      return this.jar(view, batches.filter((batch) => batch.productId === product.id), today);
    });
    this.byId("stock-rows").replaceChildren(...jars);
    this.byId("stock-summary").textContent = `${LindenData.PRODUCTS.length - out} of ${LindenData.PRODUCTS.length} medicines in stock today.`;
    this.renderSlots(snapshot, now);
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /**
   * A jar-label card: name, generic and pack, stock, and each batch with its expiry
   * countdown.
   *
   * :param view: The product's view.
   * :param batches: Its stock lines from batchList, earliest expiry first.
   * :param today: "YYYY-MM-DD".
   * :return: The list item.
   */
  jar(view, batches, today) {
    const card = this.element("li", "", `jar status-${view.status.split(" ")[0].toLowerCase()}`);
    const stock = this.element("p", "", "jar-stock");
    stock.append(this.element("span", view.status, "pill"), this.element("span", `${view.packsInStock} ${view.packsInStock === 1 ? "pack" : "packs"} on hand`, "packs"));
    const list = this.element("ul", "", "jar-batches");
    for (const batch of batches) {
      const days = LindenClock.daysBetween(today, batch.expiry);
      const soon = days >= 0 && days < LindenPage.SOON_DAYS;
      const line = this.element("li", "", days < 0 ? "expired" : soon ? "soon" : "");
      line.append(
        this.element("span", batch.batch, "mono"),
        this.element("span", `exp. ${LindenClock.dateLabel(batch.expiry)}`),
        this.element("span", days < 0 ? "Expired, not sold" : `${days} days · ${batch.packs} ${batch.packs === 1 ? "pack" : "packs"}`, "countdown"),
      );
      list.append(line);
    }
    if (!batches.length) {
      list.append(this.element("li", "No batch on the shelf.", "empty"));
    }
    card.append(
      this.element("h3", view.name, "jar-name"),
      this.element("p", `${view.generic} · ${view.pack} · ${view.price} · ${view.prescriptionOnly ? "Prescription" : "Over the counter"}`, "jar-meta"),
      stock,
      list,
    );
    return card;
  }

  /**
   * Fill the slot list for the chosen service, and the week grid.
   *
   * :param snapshot: The inventory snapshot.
   * :param now: The current instant.
   */
  renderSlots(snapshot, now) {
    const select = this.byId("book-slot");
    const chosen = select.value;
    const slots = LindenRules.openSlots(snapshot, this.byId("book-service").value, now);
    select.replaceChildren(...slots.map((slot) => new Option(slot.label, slot.slotStart)));
    select.value = slots.some((slot) => slot.slotStart === chosen) ? chosen : (slots[0] ? slots[0].slotStart : "");
    this.openNow = slots;
    this.renderWeek();
  }

  /**
   * Show one week (Monday to Saturday) of the chosen service's times: open ones as
   * buttons that fill the form, the rest struck through.
   */
  renderWeek() {
    const today = LindenClock.today();
    const service = this.byId("book-service").value;
    const monday = LindenClock.addDays(today, -((LindenClock.weekday(today) + 6) % 7));
    const start = LindenClock.addDays(monday, 7 * this.weekOffset);
    const last = LindenClock.addDays(today, LindenData.BOOKING_DAYS_AHEAD);
    const open = new Set(this.openNow.map((slot) => slot.slotStart));
    const chosen = this.byId("book-slot").value;
    const days = [];
    for (let i = 0; i < 6; i += 1) {
      const date = LindenClock.addDays(start, i);
      const day = this.element("div", "", date === today ? "day today" : "day");
      const [, month, dayOfMonth] = date.split("-").map(Number);
      day.append(this.element("p", `${LindenClock.WEEKDAYS[LindenClock.weekday(date)]} ${dayOfMonth} ${LindenClock.MONTHS[month - 1]}`, "day-name"));
      const times = (LindenData.APPOINTMENT_TIMES[service] || {})[LindenClock.weekday(date)] || [];
      const list = this.element("div", "", "day-slots");
      for (const time of times) {
        const slotStart = `${date}T${time}`;
        if (open.has(slotStart)) {
          const button = this.element("button", time, slotStart === chosen ? "slot chosen" : "slot");
          button.setAttribute("type", "button");
          button.setAttribute("aria-pressed", String(slotStart === chosen));
          button.setAttribute("aria-label", `${LindenClock.dateLabel(date)}, ${time}, open`);
          button.addEventListener("click", () => this.chooseSlot(slotStart));
          list.append(button);
        } else {
          const gone = this.element("span", time, "slot gone");
          gone.setAttribute("aria-label", `${time}, not available`);
          list.append(gone);
        }
      }
      if (!times.length) {
        list.append(this.element("span", "—", "slot none"));
      }
      day.append(list);
      days.push(day);
    }
    this.byId("slot-grid").replaceChildren(...days);
    this.byId("week-label").textContent = `${LindenClock.dateLabel(start)} to ${LindenClock.dateLabel(LindenClock.addDays(start, 5))}`;
    this.byId("week-prev").disabled = this.weekOffset <= 0;
    this.byId("week-next").disabled = LindenClock.addDays(start, 7) > last;
  }

  /**
   * Show the week before or after.
   *
   * :param step: -1 or 1.
   */
  moveWeek(step) {
    this.weekOffset = Math.max(0, this.weekOffset + step);
    this.renderWeek();
  }

  /**
   * Put a time from the week grid in the booking form.
   *
   * :param slotStart: "YYYY-MM-DDTHH:MM".
   */
  chooseSlot(slotStart) {
    this.byId("book-slot").value = slotStart;
    this.renderWeek();
  }

  /**
   * Show a receipt in a confirmation box.
   *
   * :param id: The box's id.
   * :param heading: The box's heading.
   * :param lines: A list of [label, value].
   */
  renderReceipt(id, heading, lines) {
    const box = this.byId(id);
    const list = this.element("dl");
    for (const [label, value] of lines) {
      list.append(this.element("dt", label), this.element("dd", value));
    }
    box.replaceChildren(this.element("h3", heading), list);
    box.hidden = false;
  }

  /**
   * Show a search answer: what was asked for beside the same generic in other strengths
   * or forms, what Linden can make, and the neighbours to ask when it is not here.
   *
   * :param result: The answer from findMedicine.
   */
  renderSearch(result) {
    const panel = this.byId("search-result");
    if (!result.ok) {
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const parts = [this.element("p", result.note, "answer")];
    const column = (heading, views, empty) => {
      const box = this.element("div", "", "compare-col");
      box.append(this.element("h3", heading));
      const list = this.element("ul", "", "mini-jars");
      for (const view of views) {
        const item = this.element("li", "", `mini status-${view.status.split(" ")[0].toLowerCase()}`);
        item.append(
          this.element("strong", view.name),
          this.element("span", `${view.status}${view.packsInStock ? `, ${view.packsInStock} packs` : ""} · ${view.price} per ${view.pack}`),
        );
        if (view.supplyNote) {
          item.append(this.element("em", view.supplyNote));
        }
        list.append(item);
      }
      if (!views.length) {
        list.append(this.element("li", empty, "mini empty"));
      }
      box.append(list);
      return box;
    };
    if (result.found !== false || result.alternatives.length) {
      const compare = this.element("div", "", "compare");
      compare.append(
        column("You asked for", result.matches, "Not in that strength or form."),
        column("Same generic, on the shelf", result.alternatives, "No other strength or form in stock."),
      );
      parts.push(compare);
    }
    if (result.compounding.length) {
      parts.push(this.element("h3", "Linden can make"));
      const list = this.element("ul", "", "options");
      list.append(...result.compounding.map((formula) => this.element("li", `${formula.name}, ${formula.price}, ready in ${formula.readyIn}, on prescription.`)));
      parts.push(list);
    }
    if (!result.inStock) {
      const hint = this.element("p", `Not here? Ask our neighbours, ${LindenPage.NEIGHBOURS}. `, "neighbours");
      const link = this.element("a", "The assistant can ask them for you, with your agreement.");
      link.setAttribute("href", "#assistant");
      hint.append(link);
      parts.push(hint);
    }
    panel.replaceChildren(...parts);
  }

  /**
   * Handle the search form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onSearch(event) {
    event.preventDefault();
    const strength = this.byId("search-strength").value.trim();
    this.renderSearch(await this.findMedicine(strength
      ? {query: this.byId("search-query").value, strength: strength}
      : {query: this.byId("search-query").value}));
  }

  /**
   * Refill the slots when the service changes.
   *
   * :return: A promise that settles once the slots show.
   */
  async onServiceChange() {
    this.renderSlots(await this.store.snapshot(), LindenClock.now());
  }

  /**
   * Handle the booking form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the result shows.
   */
  async onBook(event) {
    event.preventDefault();
    const result = await this.bookAppointment({
      service: this.byId("book-service").value,
      slotStart: this.byId("book-slot").value,
      topic: this.byId("book-topic").value,
    });
    if (!result.ok) {
      this.byId("book-error").textContent = result.reason;
      return;
    }
    this.byId("book-confirmation").focus();
  }

  /**
   * Handle the compounding form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the result shows.
   */
  async onCompound(event) {
    event.preventDefault();
    const result = await this.requestCompounding({
      formulaId: this.byId("compound-formula").value,
      quantity: Number(this.byId("compound-quantity").value),
      neededBy: this.byId("compound-needed").value,
      hasPrescription: Boolean(this.byId("compound-rx").checked),
    });
    if (!result.ok) {
      this.byId("compound-error").textContent = result.reason;
      return;
    }
    this.byId("compound-rx").checked = false;
    this.byId("compound-confirmation").focus();
  }

  /**
   * Handle the staff desk: dispense a prescription on the server. Staff only; the
   * assistant has no such action, and the staff code never leaves this form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the result shows.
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
    if (answer.ok === false) {
      out.textContent = answer.reason;
      return;
    }
    out.textContent = `Dispensed ${answer.rxCode}. Bill ${answer.invoice ? `${answer.invoice.code} added to the patient's claim basket` : "none"}. Insurance is handled by the patient.`;
    await this.render();
    this.afterDispense?.(answer);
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
   * Handle the staff desk's reset: put the demo data back to the start. Staff only, like
   * dispensing; the assistant has no such action.
   *
   * :return: A promise that settles once the result shows.
   */
  async onStaffReset() {
    const staffCode = this.staffCodeValue();
    const out = this.byId("staff-result");
    if (!staffCode) {
      out.textContent = "Give the staff code first.";
      return;
    }
    let answer;
    try {
      answer = await this.store.resetDemo(staffCode);
    } catch (error) {
      out.textContent = "No answer from the server. The demo data may or may not have been reset.";
      return;
    }
    if (answer.ok === false) {
      out.textContent = answer.reason;
      return;
    }
    this.byId("staff-code").value = "";
    this.latestBooking = null;
    this.latestCompounding = null;
    this.byId("book-confirmation").hidden = true;
    this.byId("compound-confirmation").hidden = true;
    out.textContent = answer.local
      ? `Demo data reset in this browser: ${answer.reset.stockLines} stock lines as at the start, no bookings or requests.`
      : `Demo data reset: ${answer.reset.stockLines} stock lines and ${answer.reset.prescriptions} prescriptions as at the start, no bookings, requests, invoices or claims.`;
    await this.render();
  }

  /** :return: The theme the visitor chose before ("light" or "dark"), or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("linden-theme") || null;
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
    toggle.textContent = dark ? "Daylight" : "Lamplight";
  }

  /** Switch between the daylight and lamplight themes and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    try {
      globalThis.localStorage?.setItem("linden-theme", next);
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
    if (LindenPage.OPTIONAL.has(id)) {
      // The tools these belong to are not on the public page. The assistant's actions and the
      // week grid still draw into them, so give them an element that is not on the page.
      return this.maybe(id) || this.spare(id);
    }
    return this.doc.getElementById(id);
  }

  /**
   * :param id: An optional element's id.
   * :return: A loose element for it, kept so the same one comes back each time.
   */
  spare(id) {
    if (!this.spares.has(id)) {
      this.spares.set(id, this.doc.createElement("div"));
    }
    return this.spares.get(id);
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
