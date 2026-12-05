import { HarbourCatalogue } from "./harbour-catalogue.js";
import { HarbourClock } from "./harbour-clock.js";

/**
 * Harbourside Chemist's rules: product cards, catalogue search with generic equivalents,
 * the click and collect basket and order checks, locker times, and home delivery windows.
 *
 * They work on a shop snapshot and change nothing:
 *   {stock: {sku: packs}, held: {sku: packs}, lockersInUse: {lockerId: boxes},
 *    windowsBooked: {slotId: deliveries}, version}
 * "held" counts packs set aside for orders and reserved prescriptions.
 */
export class HarbourRules {
  /** Products by SKU. */
  static BY_SKU = new Map(HarbourCatalogue.PRODUCTS.map((product) => [product.sku, product]));

  /** Search words that name a form, and the forms they mean. */
  static FORM_WORDS = {
    tablet: "tablets", tablets: "tablets", caplets: "tablets", capsule: "capsules", capsules: "capsules",
    suspension: "oral suspension", liquid: "oral suspension", syrup: "syrup", inhaler: "inhaler",
    pen: "pen", pens: "pen", injector: "auto-injector", spray: "nasal spray", cream: "cream",
  };

  /**
   * :param cents: An integer.
   * :return: Euro text, such as "€4.95".
   */
  static euro(cents) {
    return `€${(cents / 100).toFixed(2)}`;
  }

  /**
   * :param snapshot: The shop snapshot.
   * :param sku: A SKU.
   * :return: Packs free to sell or reserve.
   */
  static free(snapshot, sku) {
    return Math.max(0, (snapshot.stock[sku] || 0) - (snapshot.held[sku] || 0));
  }

  /**
   * Describe a product as the shop window shows it.
   *
   * :param snapshot: The shop snapshot.
   * :param product: A catalogue entry.
   * :return: Plain data.
   */
  static card(snapshot, product) {
    const packs = HarbourRules.free(snapshot, product.sku);
    const card = {
      sku: product.sku,
      title: product.title,
      category: HarbourCatalogue.CATEGORIES[product.category],
      activeIngredient: HarbourCatalogue.INGREDIENTS[product.ingredient].name,
      strength: product.strength,
      form: product.form,
      price: HarbourRules.euro(product.priceCents),
      prescriptionOnly: product.rx,
      packsInStock: packs,
      availability: packs === 0 ? "Out of stock" : packs <= HarbourCatalogue.FEW_LEFT ? "Few left" : "In stock",
    };
    if (HarbourCatalogue.SUPPLY_NOTES[product.sku]) {
      card.supplyNote = HarbourCatalogue.SUPPLY_NOTES[product.sku];
    }
    return card;
  }

  /**
   * :param text: Any text.
   * :return: Lower case with single spaces.
   */
  static normal(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9./%+ -]/g, " ").replace(/\s+/g, " ").trim();
  }

  /**
   * :param text: A strength or search.
   * :return: The first number in it, or null.
   */
  static number(text) {
    const found = /(\d+(?:\.\d+)?)/.exec(String(text || ""));
    return found ? Number(found[1]) : null;
  }

  /**
   * :param query: Normalised text.
   * :return: The active ingredient key it names, or null.
   */
  static ingredientOf(query) {
    for (const [key, ingredient] of Object.entries(HarbourCatalogue.INGREDIENTS)) {
      if ([key.replace(/_/g, " "), ingredient.name.toLowerCase(), ...ingredient.also].some((name) => query.includes(name))) {
        return key;
      }
    }
    return null;
  }

  /**
   * Narrow products by the strength and form a search names.
   *
   * :param products: Candidate products.
   * :param query: Normalised text.
   * :param strength: An explicit strength, or "".
   * :return: The products that fit.
   */
  static narrow(products, query, strength) {
    let list = products;
    const wanted = HarbourRules.number(strength) ?? HarbourRules.number(query);
    if (wanted !== null) {
      list = list.filter((product) => HarbourRules.number(product.strength) === wanted);
    }
    const form = Object.entries(HarbourRules.FORM_WORDS).find(([word]) => query.split(" ").includes(word));
    if (form) {
      list = list.filter((product) => product.form.includes(form[1]));
    }
    return list;
  }

  /**
   * Search the catalogue by product, ingredient or category name, with an optional
   * strength, and give generic equivalents (same active ingredient) in stock.
   *
   * :param snapshot: The shop snapshot.
   * :param args: {query, strength?}.
   * :return: The answer, or {ok: false, reason, field}.
   */
  static search(snapshot, args) {
    const query = HarbourRules.normal(args.query || "");
    if (query.length < 3 || query.length > 60) {
      return {ok: false, reason: "Give a product or medicine name of 3 to 60 characters, such as atorvastatin 20 mg.", field: "query"};
    }
    const ingredient = HarbourRules.ingredientOf(query);
    let family;
    if (ingredient) {
      family = HarbourCatalogue.PRODUCTS.filter((product) => product.ingredient === ingredient);
    } else {
      const category = Object.entries(HarbourCatalogue.CATEGORIES).find(([, label]) => label.toLowerCase().includes(query));
      family = category
        ? HarbourCatalogue.PRODUCTS.filter((product) => product.category === category[0])
        : HarbourCatalogue.PRODUCTS.filter((product) => HarbourRules.normal(product.title).includes(query));
    }
    const matches = ingredient ? HarbourRules.narrow(family, query, args.strength || "") : family;
    const inStock = matches.some((product) => HarbourRules.free(snapshot, product.sku) > 0);
    const equivalents = family
      .filter((product) => !matches.includes(product) && HarbourRules.free(snapshot, product.sku) > 0)
      .map((product) => HarbourRules.card(snapshot, product));
    let note;
    if (!family.length) {
      note = "Harbourside Chemist does not sell a product by that name. Ask the other Alderbrook pharmacies.";
    } else if (!matches.length) {
      note = "Not in that strength or form at Harbourside. The generic equivalents have the same active ingredient; only the prescriber can change a prescription.";
    } else if (inStock) {
      note = "In stock at Harbourside Chemist. Prescription-only products need a prescription; the others can be ordered for click and collect.";
    } else {
      note = "Out of stock at Harbourside Chemist. The generic equivalents have the same active ingredient; only the prescriber can change a prescription.";
    }
    return {
      ok: true,
      pharmacy: "Harbourside Chemist",
      query: args.query,
      found: matches.length > 0,
      inStock: inStock,
      matches: matches.map((product) => HarbourRules.card(snapshot, product)),
      genericEquivalents: equivalents,
      note: note,
    };
  }

  /**
   * Match a prescribed medicine to one product.
   *
   * :param item: {name, strength, form}.
   * :return: The product, or null.
   */
  static matchPrescribed(item) {
    const text = HarbourRules.normal(`${item.name} ${item.form || ""}`);
    const ingredient = HarbourRules.ingredientOf(text);
    if (!ingredient) {
      return null;
    }
    const list = HarbourRules.narrow(HarbourCatalogue.PRODUCTS.filter((product) => product.ingredient === ingredient && product.rx), text, item.strength || "");
    return list.length === 1 ? list[0] : null;
  }

  /**
   * :param product: The product.
   * :param quantity: Dispensing units.
   * :return: Whole packs.
   */
  static packsFor(product, quantity) {
    return Math.max(1, Math.ceil(quantity / product.pack));
  }

  /**
   * Check adding packs of a product to a basket.
   *
   * :param snapshot: The shop snapshot.
   * :param basket: {sku: packs}.
   * :param args: {sku, quantity}.
   * :return: {ok: true, quantity} (the new total) or {ok: false, reason, field}.
   */
  static checkAdd(snapshot, basket, args) {
    const product = HarbourRules.BY_SKU.get(args.sku);
    if (!product) {
      return {ok: false, reason: "No product has that SKU.", field: "sku"};
    }
    if (product.rx) {
      return {ok: false, reason: `${product.title} is prescription only. It cannot go in a click and collect basket; prescriptions are reserved in the CareRelay patient hub.`, field: "sku"};
    }
    const total = (basket[args.sku] || 0) + args.quantity;
    if (!Number.isInteger(args.quantity) || args.quantity < 1 || total > HarbourCatalogue.MAX_PER_PRODUCT) {
      return {ok: false, reason: `A basket holds at most ${HarbourCatalogue.MAX_PER_PRODUCT} packs of one product.`, field: "quantity"};
    }
    if (!basket[args.sku] && Object.keys(basket).length >= HarbourCatalogue.MAX_LINES) {
      return {ok: false, reason: `A basket holds at most ${HarbourCatalogue.MAX_LINES} different products.`, field: "sku"};
    }
    if (HarbourRules.free(snapshot, args.sku) < total) {
      return {ok: false, reason: `Only ${HarbourRules.free(snapshot, args.sku)} packs of ${product.title} are in stock.`, field: "quantity"};
    }
    return {ok: true, quantity: total};
  }

  /**
   * When a new order can be collected: at the counter an hour after the order in opening
   * hours, in a locker at the next loading run at least an hour away.
   *
   * :param mode: "store" or "locker".
   * :param now: The current instant.
   * :return: A readable time.
   */
  static readyAt(mode, now) {
    const local = HarbourClock.local(now);
    const soonest = local.minutes + 60;
    for (let day = 0; day < 8; day += 1) {
      const date = HarbourClock.addDays(local.date, day);
      if (mode === "locker") {
        for (const run of HarbourCatalogue.LOCKER_RUNS) {
          if (day > 0 || HarbourClock.minutes(run) >= soonest) {
            return `${HarbourClock.dateLabel(date)}, from ${run}`;
          }
        }
        continue;
      }
      const hours = HarbourCatalogue.OPENING[HarbourClock.weekday(date)];
      if (!hours) {
        continue;
      }
      const opens = HarbourClock.minutes(hours[0]);
      const at = day === 0 ? Math.max(opens, Math.ceil(soonest / 15) * 15) : opens;
      if (at < HarbourClock.minutes(hours[1])) {
        return `${HarbourClock.dateLabel(date)}, from ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
      }
    }
    return "Ask the shop";
  }

  /**
   * Check an order of the basket without changing anything.
   *
   * :param snapshot: The shop snapshot.
   * :param basket: {sku: packs}.
   * :param args: {collection, lockerId?}.
   * :param now: The current instant.
   * :return: {ok: true, record, summary} or {ok: false, reason, field}.
   */
  static checkOrder(snapshot, basket, args, now) {
    const skus = Object.keys(basket);
    if (!skus.length) {
      return {ok: false, reason: "The basket is empty. Add products first.", field: "basket"};
    }
    if (args.collection !== "store" && args.collection !== "locker") {
      return {ok: false, reason: "Choose collection at the counter or in a locker.", field: "collection"};
    }
    let locker = null;
    if (args.collection === "locker") {
      locker = HarbourCatalogue.LOCKERS[args.lockerId];
      if (!locker) {
        return {ok: false, reason: "Choose a locker: Quay Street or the station.", field: "lockerId"};
      }
      if ((snapshot.lockersInUse[args.lockerId] || 0) >= locker.boxes) {
        return {ok: false, reason: `${locker.name} are all in use. Choose the other lockers or the counter.`, field: "lockerId"};
      }
    }
    let totalCents = 0;
    const lines = [];
    for (const sku of skus) {
      const product = HarbourRules.BY_SKU.get(sku);
      if (HarbourRules.free(snapshot, sku) < basket[sku]) {
        return {ok: false, reason: `${product.title} no longer has ${basket[sku]} packs in stock. Change the basket.`, field: "basket"};
      }
      totalCents += product.priceCents * basket[sku];
      lines.push(`${basket[sku]} × ${product.title} (${HarbourRules.euro(product.priceCents * basket[sku])})`);
    }
    return {
      ok: true,
      record: {items: skus.map((sku) => ({sku: sku, packs: basket[sku]})), collection: args.collection, lockerId: locker ? args.lockerId : null, totalCents: totalCents},
      summary: {
        items: lines.join("; "),
        total: HarbourRules.euro(totalCents),
        collection: locker ? `${locker.name}, ${locker.where}` : "At the counter, 22 Quay Street",
        readyFrom: HarbourRules.readyAt(args.collection, now),
        heldFor: `${HarbourCatalogue.HOLD_HOURS} hours`,
        payment: "Pay when you collect: card at the locker screen or at the counter.",
      },
    };
  }

  /**
   * The open home delivery windows with places left.
   *
   * :param snapshot: The shop snapshot.
   * :param now: The current instant.
   * :return: A list of {slotId, label, placesLeft}.
   */
  static deliveryWindows(snapshot, now) {
    const local = HarbourClock.local(now);
    const list = [];
    for (let day = 0; day <= HarbourCatalogue.WINDOW_DAYS; day += 1) {
      const date = HarbourClock.addDays(local.date, day);
      if (HarbourClock.weekday(date) === 0) {
        continue;
      }
      for (const window of HarbourCatalogue.WINDOWS) {
        const slotId = `${date}@${window.id}`;
        const left = window.capacity - (snapshot.windowsBooked[slotId] || 0);
        if (left > 0 && HarbourRules.windowProblem(slotId, now) === null) {
          list.push({slotId: slotId, label: `${HarbourClock.dateLabel(date)}, ${window.label}`, placesLeft: left});
        }
      }
    }
    return list;
  }

  /**
   * :param slotId: "YYYY-MM-DD@HH-HH".
   * :param now: The current instant.
   * :return: What is wrong with the window, or null.
   */
  static windowProblem(slotId, now) {
    const match = /^(\d{4}-\d{2}-\d{2})@(\d{2}-\d{2})$/.exec(String(slotId));
    const window = match && HarbourCatalogue.WINDOWS.find((item) => item.id === match[2]);
    if (!match || !window || !HarbourClock.isDate(match[1]) || HarbourClock.weekday(match[1]) === 0) {
      return "Choose a delivery window from the list.";
    }
    const local = HarbourClock.local(now);
    const ahead = HarbourClock.daysBetween(local.date, match[1]) * 1440 + HarbourClock.minutes(window.start) - local.minutes;
    if (ahead < HarbourCatalogue.WINDOW_CUTOFF_MINUTES || HarbourClock.daysBetween(local.date, match[1]) > HarbourCatalogue.WINDOW_DAYS) {
      return "That delivery window is closed. Choose a later one in the next 6 days.";
    }
    return null;
  }
}
