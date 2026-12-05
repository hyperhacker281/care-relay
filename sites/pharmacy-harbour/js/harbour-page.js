import { HarbourCatalogue } from "./harbour-catalogue.js";
import { HarbourClock } from "./harbour-clock.js";
import { HarbourRules } from "./harbour-rules.js";

/**
 * Connects index.html to the shop store and Harbourside's rules.
 *
 * The page's product cards, basket drawer and forms call the same operations the
 * assistant calls: getState, findMedicine, addToBasket, removeFromBasket, checkOrder and
 * placeOrder. An operation returns {ok: false, reason, field} when it refuses, changes
 * nothing then, and never moves focus or resets a form: the handlers do that.
 */
export class HarbourPage {
  static FACT_IDS = {
    demo: "demo-note",
    address: "fact-address",
    phone: "fact-phone",
    hours: "fact-hours",
    pharmacists: "fact-pharmacists",
    clickAndCollect: "fact-collect",
    prescriptions: "fact-prescriptions",
    delivery: "fact-delivery",
    privacy: "fact-privacy",
  };

  /** How many delivery windows the state lists. */
  static WINDOWS_IN_STATE = 9;

  static DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  /** Product pictures by form: fixed inline SVG, no data in them. */
  static ICONS = {
    tablets: '<svg viewBox="0 0 64 64" aria-hidden="true"><circle class="ic-a" cx="24" cy="30" r="14"/><rect class="ic-b" x="13" y="28.5" width="22" height="3" rx="1.5"/><circle class="ic-c" cx="44" cy="40" r="11"/></svg>',
    capsules: '<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-35 32 32)"><rect class="ic-a" x="8" y="22" width="48" height="20" rx="10"/><path class="ic-c" d="M32 22h14a10 10 0 0 1 0 20H32z"/></g></svg>',
    inhaler: '<svg viewBox="0 0 64 64" aria-hidden="true"><rect class="ic-a" x="22" y="6" width="18" height="34" rx="6"/><path class="ic-c" d="M18 36h26v16a6 6 0 0 1-6 6H18z"/><rect class="ic-b" x="26" y="12" width="10" height="4" rx="2"/></svg>',
    "nasal spray": '<svg viewBox="0 0 64 64" aria-hidden="true"><rect class="ic-c" x="27" y="4" width="10" height="16" rx="5"/><rect class="ic-b" x="22" y="20" width="20" height="5" rx="2"/><rect class="ic-a" x="18" y="25" width="28" height="35" rx="8"/></svg>',
    "oral suspension": '<svg viewBox="0 0 64 64" aria-hidden="true"><rect class="ic-c" x="24" y="4" width="16" height="10" rx="3"/><path class="ic-a" d="M22 14h20v6l6 8v26a6 6 0 0 1-6 6H22a6 6 0 0 1-6-6V28l6-8z"/><rect class="ic-b" x="20" y="34" width="24" height="14" rx="3"/></svg>',
    syrup: '<svg viewBox="0 0 64 64" aria-hidden="true"><rect class="ic-c" x="24" y="4" width="16" height="10" rx="3"/><path class="ic-a" d="M22 14h20v6l6 8v26a6 6 0 0 1-6 6H22a6 6 0 0 1-6-6V28l6-8z"/><rect class="ic-b" x="20" y="34" width="24" height="14" rx="3"/></svg>',
    cream: '<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-30 32 32)"><path class="ic-a" d="M14 20h30l6 12-6 12H14a4 4 0 0 1-4-4V24a4 4 0 0 1 4-4z"/><rect class="ic-c" x="50" y="27" width="8" height="10" rx="2"/><rect class="ic-b" x="16" y="28" width="18" height="8" rx="2"/></g></svg>',
    plasters: '<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-30 32 32)"><rect class="ic-a" x="4" y="22" width="56" height="20" rx="10"/><rect class="ic-c" x="22" y="22" width="20" height="20"/><circle class="ic-b" cx="28" cy="28" r="1.6"/><circle class="ic-b" cx="36" cy="28" r="1.6"/><circle class="ic-b" cx="28" cy="36" r="1.6"/><circle class="ic-b" cx="36" cy="36" r="1.6"/></g></svg>',
    "auto-injector": '<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-40 32 32)"><rect class="ic-a" x="6" y="24" width="44" height="16" rx="8"/><rect class="ic-c" x="50" y="26" width="10" height="12" rx="3"/><rect class="ic-b" x="14" y="29" width="18" height="6" rx="3"/></g></svg>',
    "pre-filled pen": '<svg viewBox="0 0 64 64" aria-hidden="true"><g transform="rotate(-40 32 32)"><rect class="ic-a" x="6" y="24" width="44" height="16" rx="8"/><rect class="ic-c" x="50" y="29" width="10" height="6" rx="2"/><rect class="ic-b" x="14" y="29" width="18" height="6" rx="3"/></g></svg>',
  };

  /**
   * :param doc: The page's document.
   * :param store: The shop store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The basket of this tab: SKU to packs, and a version that moves with each change.
    this.basket = {};
    this.basketVersion = 0;
    this.latest = null;
    // What the shelf shows: a category, a filter typed in the search box, an order.
    this.category = "all";
    this.filterText = "";
    this.sort = "featured";
    this.selectedSlot = null;
    this.lastSnapshot = null;
    // Loose stand-ins for the optional elements the page does not have.
    this.spares = new Map();
    // The staff code of the signed-in pharmacist, kept in memory only.
    this.staffCode = "";
    // Called with the server's answer after a prescription was dispensed.
    this.afterDispense = null;
  }

  /** The ids of the delivery window picker, which the public page does not carry (live places left). */
  static OPTIONAL = new Set(["windows-list", "window-note"]);

  /**
   * Fill the facts and choices, show the shop, and connect the controls.
   *
   * :return: A promise that settles once the page shows the stock.
   */
  start() {
    for (const [name, id] of Object.entries(HarbourPage.FACT_IDS)) {
      this.byId(id).textContent = HarbourCatalogue.FACTS[name];
    }
    this.byId("partner-links").replaceChildren(...HarbourCatalogue.PARTNERS.map((partner) => {
      const item = this.element("li");
      const link = this.element("a", partner.name);
      link.setAttribute("href", partner.link);
      item.append(link, this.element("span", ` · ${partner.offers}`));
      return item;
    }));
    this.fill("order-locker", Object.entries(HarbourCatalogue.LOCKERS).map(([id, locker]) => [id, locker.name]));
    this.byId("search-form").addEventListener("submit", this.onSearch.bind(this));
    this.byId("search-query").addEventListener("input", this.onFilter.bind(this));
    this.byId("sort-select").addEventListener("change", this.onSort.bind(this));
    this.byId("order-form").addEventListener("submit", this.onOrder.bind(this));
    this.byId("dispense-form").addEventListener("submit", this.onDispense.bind(this));
    this.byId("staff-collect").addEventListener("click", this.onCollect.bind(this));
    this.byId("staff-reset").addEventListener("click", this.onReset.bind(this));
    this.byId("theme-toggle").addEventListener("click", this.onThemeToggle.bind(this));
    this.byId("basket-handle").addEventListener("click", () => this.openDrawer(this.byId("basket").getAttribute("data-open") !== "true"));
    this.byId("basket-toggle").addEventListener("click", () => this.openDrawer(true));
    this.showTheme(this.savedTheme());
    this.renderChips();
    this.renderHours();
    const timer = setInterval(() => this.renderHours(), 60000);
    timer.unref?.();
    this.renderBasket();
    return this.render();
  }

  fill(id, pairs) {
    const select = this.byId(id);
    select.replaceChildren(...pairs.map(([value, label]) => new Option(label, value)));
    select.value = pairs[0][0];
  }

  /**
   * Describe the shop without a page, as the bridge needs.
   *
   * :param snapshot: The shop snapshot.
   * :param dataSource: Where the stock comes from.
   * :param now: The current instant.
   * :return: Plain JSON data.
   */
  static stateOf(snapshot, dataSource, now) {
    return {
      dataSource: dataSource,
      today: HarbourClock.local(now).date,
      pharmacy: {name: "Harbourside Chemist", ...HarbourCatalogue.FACTS},
      partners: HarbourCatalogue.PARTNERS.map((partner) => ({name: partner.name, link: partner.link})),
      catalogue: HarbourCatalogue.PRODUCTS.map((product) => HarbourRules.card(snapshot, product)),
      lockers: Object.entries(HarbourCatalogue.LOCKERS).map(([id, locker]) => ({
        lockerId: id, name: locker.name, where: locker.where, boxesFree: Math.max(0, locker.boxes - (snapshot.lockersInUse[id] || 0)),
        nextReady: HarbourRules.readyAt("locker", now),
      })),
      counterReady: HarbourRules.readyAt("store", now),
      deliveryZones: Object.values(HarbourCatalogue.ZONES).map((zone) => ({name: zone.name, fee: zone.feeCents === null ? "Not served" : HarbourRules.euro(zone.feeCents)})),
      deliveryWindows: HarbourRules.deliveryWindows(snapshot, now).slice(0, HarbourPage.WINDOWS_IN_STATE),
      version: snapshot.version,
    };
  }

  /**
   * Whether the shop is open at an instant, and the words for the live badge.
   *
   * :param now: The instant.
   * :return: {open, text}.
   */
  static openStatus(now) {
    const local = HarbourClock.local(now);
    const today = HarbourCatalogue.OPENING[HarbourClock.weekday(local.date)];
    if (today && local.minutes >= HarbourClock.minutes(today[0]) && local.minutes < HarbourClock.minutes(today[1])) {
      return {open: true, text: `Open now · closes at ${today[1]}`};
    }
    if (today && local.minutes < HarbourClock.minutes(today[0])) {
      return {open: false, text: `Closed · opens today at ${today[0]}`};
    }
    for (let day = 1; day <= 7; day += 1) {
      const date = HarbourClock.addDays(local.date, day);
      const hours = HarbourCatalogue.OPENING[HarbourClock.weekday(date)];
      if (hours) {
        const when = day === 1 ? "tomorrow" : HarbourPage.DAY_NAMES[HarbourClock.weekday(date)];
        return {open: false, text: `Closed · opens ${when} at ${hours[0]}`};
      }
    }
    return {open: false, text: "Closed"};
  }

  /**
   * :return: The basket as plain data, with prices.
   */
  basketView() {
    let totalCents = 0;
    const items = Object.entries(this.basket).map(([sku, packs]) => {
      const product = HarbourRules.BY_SKU.get(sku);
      totalCents += product.priceCents * packs;
      return {sku: sku, title: product.title, packs: packs, lineTotal: HarbourRules.euro(product.priceCents * packs)};
    });
    return {version: this.basketVersion, items: items, total: HarbourRules.euro(totalCents)};
  }

  /**
   * :return: A promise of the page state: the shop, this tab's basket and latest order.
   */
  async getState() {
    return {
      ...HarbourPage.stateOf(await this.store.snapshot(), this.store.dataSource, HarbourClock.now()),
      basket: this.basketView(),
      latestOrderOnThisPage: this.latest ? {...this.latest} : null,
    };
  }

  /**
   * :param args: {query, strength?}.
   * :return: A promise of the search answer. Changes nothing.
   */
  async findMedicine(args) {
    const answer = HarbourRules.search(await this.store.snapshot(), args);
    return answer.ok ? {...answer, dataSource: this.store.dataSource} : answer;
  }

  /**
   * Add packs of an over-the-counter product to the basket.
   *
   * :param args: {sku, quantity}.
   * :return: A promise of the basket, or {ok: false, reason, field}.
   */
  async addToBasket(args) {
    const check = HarbourRules.checkAdd(await this.store.snapshot(), this.basket, args);
    if (!check.ok) {
      return check;
    }
    this.basket[args.sku] = check.quantity;
    this.basketVersion += 1;
    this.byId("add-error").textContent = "";
    this.renderBasket();
    return {ok: true, basket: this.basketView()};
  }

  /**
   * Take a product out of the basket.
   *
   * :param args: {sku}.
   * :return: A promise of the basket, or {ok: false, reason, field}.
   */
  async removeFromBasket(args) {
    if (!this.basket[args.sku]) {
      return {ok: false, reason: "That product is not in the basket.", field: "sku"};
    }
    delete this.basket[args.sku];
    this.basketVersion += 1;
    this.renderBasket();
    return {ok: true, basket: this.basketView()};
  }

  /**
   * Check an order of the basket without changing anything.
   *
   * :param args: {collection, lockerId?, expectedBasketVersion}.
   * :return: A promise of {ok: true, record, summary} or {ok: false, reason, field}.
   */
  async checkOrder(args) {
    if (args.expectedBasketVersion !== this.basketVersion) {
      return {ok: false, reason: "The basket has changed since it was read. Read it again and check it with the visitor.", field: "expectedBasketVersion"};
    }
    return HarbourRules.checkOrder(await this.store.snapshot(), this.basket, args, HarbourClock.now());
  }

  /**
   * Place the basket as a click and collect order.
   *
   * :param args: {collection, lockerId?, expectedBasketVersion}.
   * :return: A promise of the receipt, or {ok: false, reason, field} with nothing changed.
   */
  async placeOrder(args) {
    const check = await this.checkOrder(args);
    if (!check.ok) {
      return check;
    }
    const stored = await this.store.placeOrder(check.record);
    if (stored.ok === false) {
      await this.render();
      return {ok: false, reason: stored.reason, field: stored.field};
    }
    this.latest = {code: stored.code, ...check.summary};
    if (stored.pin) {
      this.latest.lockerPin = stored.pin;
    }
    this.basket = {};
    this.basketVersion += 1;
    this.byId("order-error").textContent = "";
    this.renderTracker(this.latest, args.collection);
    this.openDrawer(true);
    this.renderBasket();
    await this.render();
    return {ok: true, ...this.latest, version: stored.version};
  }

  /**
   * Show the order's progress: placed, being packed, then ready in the locker or at the
   * counter from the time the rules give. Harbourside keeps orders private, so the page
   * shows what is known when it is placed and does not invent later updates.
   *
   * :param order: The receipt kept in this.latest.
   * :param collection: "locker" or "store".
   */
  renderTracker(order, collection) {
    const box = this.byId("order-confirmation");
    const steps = this.element("ol", "", "track");
    const step = (state, title, detail) => {
      const item = this.element("li");
      item.setAttribute("data-step", state);
      item.append(this.element("strong", title), this.element("span", detail));
      return item;
    };
    steps.append(
      step("done", "Order placed", "Your products are set aside."),
      step("now", "Being packed", "The pharmacy team picks and bags your order."),
      step("next", collection === "locker" ? "Ready in the locker" : "Ready at the counter", `${order.collection}, from ${order.readyFrom}.`),
    );
    const parts = [this.element("h3", "Order placed"), this.element("p", `Order ${order.code}`, "code"), steps];
    if (order.lockerPin) {
      const pin = this.element("div", "", "pin-box");
      pin.append(this.element("span", "Locker PIN"), this.element("b", order.lockerPin));
      parts.push(pin);
    }
    const list = this.element("dl");
    for (const [label, value] of [["Items", order.items], ["Total", order.total], ["Held for", order.heldFor], ["Payment", order.payment]]) {
      list.append(this.element("dt", label), this.element("dd", value));
    }
    parts.push(list);
    box.replaceChildren(...parts);
    box.hidden = false;
  }

  /**
   * Show the shelf, the lockers, the delivery map and windows, and the data note.
   *
   * :return: A promise that settles once they show.
   */
  async render() {
    const snapshot = await this.store.snapshot();
    this.lastSnapshot = snapshot;
    const now = HarbourClock.now();
    this.renderGrid();
    const state = HarbourPage.stateOf(snapshot, this.store.dataSource, now);
    const inStock = state.catalogue.filter((card) => card.packsInStock > 0).length;
    this.byId("stock-summary").textContent = `${inStock} of ${HarbourCatalogue.PRODUCTS.length} products in stock.`;
    this.byId("lockers-list").replaceChildren(...state.lockers.map((locker) => {
      const item = this.element("li");
      const total = HarbourCatalogue.LOCKERS[locker.lockerId].boxes;
      item.append(
        this.element("strong", locker.name),
        this.element("span", locker.where, "where"),
        this.element("span", "Open 24 hours, loaded at the 12:00 and 17:00 runs", "next"),
      );
      return item;
    }));
    this.renderZones();
    this.renderWindows(state.deliveryWindows);
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /** The category chips, with how many products each holds. */
  renderChips() {
    const chips = [["all", "All", HarbourCatalogue.PRODUCTS.length]];
    for (const [id, label] of Object.entries(HarbourCatalogue.CATEGORIES)) {
      chips.push([id, label, HarbourCatalogue.PRODUCTS.filter((product) => product.category === id).length]);
    }
    this.byId("category-chips").replaceChildren(...chips.map(([id, label, count]) => {
      const chip = this.element("button", label, "chip");
      chip.setAttribute("type", "button");
      chip.setAttribute("data-category", id);
      chip.setAttribute("aria-pressed", String(id === this.category));
      chip.append(this.element("span", String(count), "n"));
      chip.addEventListener("click", () => {
        this.category = id;
        this.renderChips();
        this.renderGrid();
      });
      return chip;
    }));
  }

  /** The products that pass the chip and the typed filter, in the chosen order. */
  shownProducts() {
    const text = HarbourRules.normal(this.filterText);
    let list = HarbourCatalogue.PRODUCTS.filter((product) => this.category === "all" || product.category === this.category);
    if (text.length >= 2) {
      list = list.filter((product) => HarbourRules.normal(`${product.title} ${HarbourCatalogue.INGREDIENTS[product.ingredient].name} ${HarbourCatalogue.INGREDIENTS[product.ingredient].also.join(" ")} ${HarbourCatalogue.CATEGORIES[product.category]}`).includes(text));
    }
    const sorters = {
      "price-asc": (a, b) => a.priceCents - b.priceCents,
      "price-desc": (a, b) => b.priceCents - a.priceCents,
      name: (a, b) => a.title.localeCompare(b.title),
    };
    return sorters[this.sort] ? [...list].sort(sorters[this.sort]) : list;
  }

  /** Show the product cards from the last snapshot. */
  renderGrid() {
    const snapshot = this.lastSnapshot;
    if (!snapshot) {
      return;
    }
    const cards = this.shownProducts().map((product) => this.productCard(snapshot, product));
    if (!cards.length) {
      cards.push(this.element("p", "Nothing on this shelf matches. Try another category or search.", "empty-grid"));
    }
    this.byId("product-grid").replaceChildren(...cards);
  }

  /**
   * :param snapshot: The shop snapshot.
   * :param product: A catalogue product.
   * :return: The product's card.
   */
  productCard(snapshot, product) {
    const card = HarbourRules.card(snapshot, product);
    const out = card.packsInStock === 0;
    const article = this.element("article", "", out ? "product is-out" : "product");
    article.setAttribute("data-sku", card.sku);
    const tile = this.element("div", "", `product-tile tile-${product.category}`);
    tile.innerHTML = HarbourPage.ICONS[product.form] || HarbourPage.ICONS.tablets;
    const badges = this.element("div", "", "badges");
    if (out) {
      badges.append(this.element("span", "Out of stock", "badge badge-out"));
    } else if (card.availability === "Few left") {
      badges.append(this.element("span", `Only ${card.packsInStock} left`, "badge badge-few"));
    } else {
      badges.append(this.element("span", "In stock", "badge badge-in"));
    }
    if (card.prescriptionOnly) {
      badges.append(this.element("span", "Rx only", "badge badge-rx"));
    }
    tile.append(badges);
    const foot = this.element("div", "", "product-foot");
    foot.append(this.element("span", card.price, "price"));
    if (card.prescriptionOnly) {
      foot.append(this.element("span", "Reserve with your prescription in the patient hub", "rx-note"));
    } else {
      const add = this.element("button", out ? "Sold out" : "Add", "add");
      add.setAttribute("type", "button");
      add.setAttribute("aria-label", `Add ${card.title} to the basket`);
      add.disabled = out;
      add.addEventListener("click", this.onAdd.bind(this, card.sku));
      foot.append(add);
    }
    article.append(tile, this.element("p", card.category, "product-cat"), this.element("h3", card.title, "product-title"),
      this.element("p", `${product.form} · pack of ${product.pack}`, "product-meta"));
    if (card.supplyNote) {
      article.append(this.element("p", card.supplyNote, "product-meta"));
    }
    article.append(foot);
    return article;
  }

  /** Fees on the map and in its legend. */
  renderZones() {
    const items = [];
    for (const [id, zone] of Object.entries(HarbourCatalogue.ZONES)) {
      const fee = zone.feeCents === null ? "Not served" : zone.feeCents === 0 ? "Free" : HarbourRules.euro(zone.feeCents);
      this.byId(`zone-fee-${id}`).textContent = fee;
      const item = this.element("li");
      const swatch = this.element("span", "", "sw");
      swatch.style.background = id === "outside" ? "var(--hatch-line)" : `var(--zone-${id})`;
      item.append(swatch, this.element("span", zone.name), this.element("span", fee, "fee"));
      items.push(item);
    }
    this.byId("zones-list").replaceChildren(...items);
  }

  /**
   * The delivery window picker, by day, with the places left in each window.
   *
   * :param windows: The windows from the state.
   */
  renderWindows(windows) {
    const items = [];
    let day = null;
    for (const window of windows) {
      const [date, id] = window.slotId.split("@");
      if (date !== day) {
        day = date;
        items.push(this.element("li", HarbourClock.dateLabel(date), "day"));
      }
      const capacity = HarbourCatalogue.WINDOWS.find((item) => item.id === id).capacity;
      const button = this.element("button", "", "window");
      button.setAttribute("type", "button");
      button.setAttribute("aria-pressed", String(window.slotId === this.selectedSlot));
      const meter = this.element("span", "", "meter");
      const fill = this.element("i");
      fill.style.width = `${Math.round((window.placesLeft / capacity) * 100)}%`;
      meter.append(fill);
      button.append(this.element("span", HarbourCatalogue.WINDOWS.find((item) => item.id === id).label),
        this.element("span", `${window.placesLeft} of ${capacity} left`, window.placesLeft === 1 ? "left low" : "left"), meter);
      button.addEventListener("click", () => {
        this.selectedSlot = window.slotId;
        this.byId("window-note").textContent = `${window.label}: ${window.placesLeft} of ${capacity} places left. Book it with your prescription in the CareRelay patient hub, signed in with CareID.`;
        this.renderWindows(windows);
      });
      const item = this.element("li");
      item.append(button);
      items.push(item);
    }
    if (!items.length) {
      items.push(this.element("li", "No delivery windows are free in the next days.", "muted"));
    }
    this.byId("windows-list").replaceChildren(...items);
  }

  /** The live open badges and the week's hours, today marked. */
  renderHours() {
    const now = HarbourClock.now();
    const status = HarbourPage.openStatus(now);
    for (const id of ["open-badge", "hours-status"]) {
      const badge = this.byId(id);
      badge.textContent = status.text;
      badge.setAttribute("data-open", String(status.open));
    }
    const today = HarbourClock.weekday(HarbourClock.local(now).date);
    this.byId("hours-list").replaceChildren(...[1, 2, 3, 4, 5, 6, 0].map((day) => {
      const hours = HarbourCatalogue.OPENING[day];
      const row = this.element("tr", "", day === today ? "today" : "");
      const head = this.element("th", day === today ? `${HarbourPage.DAY_NAMES[day]} (today)` : HarbourPage.DAY_NAMES[day]);
      head.setAttribute("scope", "row");
      row.append(head, this.element("td", hours ? `${hours[0]} to ${hours[1]}` : "Closed"));
      return row;
    }));
  }

  /**
   * Show the basket in the drawer, with packs to change per line.
   */
  renderBasket() {
    const view = this.basketView();
    const items = view.items.map((item) => {
      const line = this.element("li");
      const qty = this.element("div", "", "qty");
      const less = this.element("button", "−");
      less.setAttribute("type", "button");
      less.setAttribute("aria-label", item.packs === 1 ? `Remove ${item.title}` : `One pack fewer of ${item.title}`);
      less.addEventListener("click", this.onLess.bind(this, item.sku));
      const more = this.element("button", "+");
      more.setAttribute("type", "button");
      more.setAttribute("aria-label", `One more pack of ${item.title}`);
      more.addEventListener("click", this.onAdd.bind(this, item.sku));
      qty.append(less, this.element("span", String(item.packs)), more);
      line.append(this.element("span", item.title, "line-title"), qty, this.element("span", `${item.packs} × ${HarbourRules.euro(HarbourRules.BY_SKU.get(item.sku).priceCents)} = ${item.lineTotal}`, "line-total"));
      return line;
    });
    this.byId("basket-list").replaceChildren(...(items.length ? items : [this.element("li", "Your basket is empty.", "muted")]));
    const packs = view.items.reduce((sum, item) => sum + item.packs, 0);
    this.byId("basket-total").textContent = view.total;
    this.byId("basket-handle-total").textContent = view.total;
    this.byId("basket-items").textContent = String(packs);
    this.byId("basket-count").textContent = String(packs);
  }

  /**
   * :param open: Whether the basket drawer is open (it slides up on small screens).
   */
  openDrawer(open) {
    this.byId("basket").setAttribute("data-open", String(open));
    this.byId("basket-handle").setAttribute("aria-expanded", String(open));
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
    const describe = (card) => `${card.title} (${card.sku}): ${card.availability}${card.packsInStock ? `, ${card.packsInStock} packs` : ""}, ${card.price}${card.prescriptionOnly ? ", prescription only" : ""}.`;
    const parts = [this.element("p", result.note, "answer")];
    if (result.matches.length) {
      const list = this.element("ul", "", "options");
      list.append(...result.matches.map((card) => this.element("li", describe(card))));
      parts.push(list);
      for (const card of result.matches.filter((item) => item.supplyNote)) {
        parts.push(this.element("p", card.supplyNote, "note"));
      }
    }
    if (result.genericEquivalents.length) {
      parts.push(this.element("h3", "Generic equivalents in stock"));
      const list = this.element("ul", "", "options");
      list.append(...result.genericEquivalents.map((card) => this.element("li", describe(card))));
      parts.push(list);
    }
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

  onFilter() {
    this.filterText = this.byId("search-query").value;
    this.renderGrid();
  }

  onSort() {
    this.sort = this.byId("sort-select").value;
    this.renderGrid();
  }

  /**
   * A card's Add button or a line's +: one more pack.
   *
   * :param sku: The product.
   */
  async onAdd(sku) {
    const result = await this.addToBasket({sku: sku, quantity: 1});
    this.byId("add-error").textContent = result.ok ? "" : result.reason;
  }

  /**
   * A line's −: one pack fewer, or out of the basket at one pack.
   *
   * :param sku: The product.
   */
  async onLess(sku) {
    if (this.basket[sku] > 1) {
      this.basket[sku] -= 1;
      this.basketVersion += 1;
      this.renderBasket();
      return;
    }
    await this.removeFromBasket({sku: sku});
  }

  async onOrder(event) {
    event.preventDefault();
    const collection = this.byId("order-collection").value;
    const args = {collection: collection, expectedBasketVersion: this.basketVersion};
    if (collection === "locker") {
      args.lockerId = this.byId("order-locker").value;
    }
    const result = await this.placeOrder(args);
    if (!result.ok) {
      this.byId("order-error").textContent = result.reason;
      return;
    }
    this.byId("order-confirmation").focus();
  }

  /**
   * Run a staff operation with the typed staff code, and show its answer.
   *
   * :param run: Async function of the staff code that returns the server's answer.
   * :param done: Makes the success line from the answer.
   */
  async staffDo(run, done) {
    const out = this.byId("staff-result");
    const staffCode = this.staffCodeValue();
    let answer;
    try {
      answer = await run(staffCode);
    } catch (error) {
      out.textContent = "No answer from the server. Check the record before trying again.";
      return null;
    }
    this.byId("staff-code").value = "";
    out.textContent = answer.ok === false ? answer.reason : done(answer);
    if (answer.ok !== false) {
      await this.render();
    }
    return answer;
  }

  /**
   * The staff desk: dispense a prescription on the server. Staff only; the assistant has
   * no such action, and the staff code never leaves this form.
   */
  async onDispense(event) {
    event.preventDefault();
    const rxCode = this.byId("staff-rx").value.trim();
    if (!/^[A-Za-z0-9-]{4,24}$/.test(rxCode) || !this.staffCodeValue()) {
      this.byId("staff-result").textContent = "Give the prescription code and the staff code.";
      return;
    }
    const answer = await this.staffDo((staffCode) => this.store.dispense(rxCode, staffCode),
      (answer) => `Dispensed ${answer.rxCode}. Bill ${answer.invoice ? `${answer.invoice.code} added to the patient's claim basket` : "none"}. Insurance is handled by the patient.`);
    if (answer && answer.ok !== false) {
      this.afterDispense?.(answer);
    }
  }

  /** The staff desk: a customer has taken a click and collect order. */
  async onCollect() {
    const code = this.byId("staff-order").value.trim().toUpperCase();
    if (!/^HSC-[A-Z0-9]{6}$/.test(code) || !this.staffCodeValue()) {
      this.byId("staff-result").textContent = "Give the order code, such as HSC-7K2QMA, and the staff code.";
      return;
    }
    await this.staffDo((staffCode) => this.store.collectOrder(code, staffCode),
      (answer) => `Order ${code} marked collected${answer.local ? " in this browser" : ""}. Its packs have left the shelf.`);
  }

  /** The staff desk: put the demo's records back to the start. */
  async onReset() {
    if (!this.staffCodeValue()) {
      this.byId("staff-result").textContent = "Give the staff code to reset the demo data.";
      return;
    }
    await this.staffDo((staffCode) => this.store.resetDemo(staffCode),
      (answer) => answer.local
        ? "Demo data reset in this browser: seeded stock, no orders."
        : `Demo data reset: ${answer.reset.skus} products restocked, ${answer.reset.prescriptions} prescriptions back in the inbox, no orders, reservations, invoices or claims.`);
  }

  /** :return: The theme the visitor chose before ("light" or "dark"), or null. */
  savedTheme() {
    try {
      return globalThis.localStorage?.getItem("harbourside-theme") || null;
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
    toggle.textContent = "Dark mode";
  }

  /** Switch between the light and dark themes and remember the choice. */
  onThemeToggle() {
    const next = this.byId("theme-toggle").getAttribute("aria-pressed") === "true" ? "light" : "dark";
    try {
      globalThis.localStorage?.setItem("harbourside-theme", next);
    } catch {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
    this.showTheme(next);
  }

  byId(id) {
    if (HarbourPage.OPTIONAL.has(id)) {
      // The delivery window picker is not on the public page. Rendering still draws into it,
      // so give it an element that is not on the page.
      return this.maybe(id) || this.spare(id);
    }
    return this.doc.getElementById(id);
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
   * :param id: An optional element's id.
   * :return: A loose element for it, kept so the same one comes back each time.
   */
  spare(id) {
    if (!this.spares.has(id)) {
      this.spares.set(id, this.doc.createElement("div"));
    }
    return this.spares.get(id);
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
