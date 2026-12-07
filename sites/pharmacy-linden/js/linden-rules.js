import { LindenClock } from "./linden-clock.js";
import { LindenData } from "./linden-data.js";

/**
 * Linden Pharmacy's rules: stock from batch lines, medicine search with alternatives,
 * the pharmacist's open slots, and the checks before a booking or a compounding request.
 *
 * They work on an inventory snapshot and change nothing:
 *   {lines: [{productId, batch, expiry, packs}], held: {productId: packs}, booked: [slotStart], version}
 * "held" counts packs set aside for prescriptions patients have reserved for collection.
 */
export class LindenRules {
  /** Products by id. */
  static PRODUCTS = new Map(LindenData.PRODUCTS.map((product) => [product.id, product]));

  /** Words in a search that name a form, and the product forms they mean. */
  static FORM_WORDS = {
    tablet: "tablets",
    tablets: "tablets",
    capsule: "capsules",
    capsules: "capsules",
    suspension: "oral suspension",
    liquid: "oral suspension",
    syrup: "oral suspension",
    inhaler: "inhaler",
    pen: "pen",
    pens: "pen",
    injector: "auto-injector",
  };

  /**
   * Format euro cents, such as "€4.60".
   *
   * :param cents: An integer.
   * :return: The text.
   */
  static euro(cents) {
    return `€${(cents / 100).toFixed(2)}`;
  }

  /**
   * Describe one stock line's state on a date.
   *
   * :param line: {productId, batch, expiry, packs}.
   * :param today: "YYYY-MM-DD".
   * :return: "expired", "short-dated" or "ok".
   */
  static lineStatus(line, today) {
    if (line.expiry < today) {
      return "expired";
    }
    return LindenClock.daysBetween(today, line.expiry) <= LindenData.SHORT_DATED_DAYS ? "short-dated" : "ok";
  }

  /**
   * The usable lines of a product, first expiry first, as they are dispensed.
   *
   * :param snapshot: The inventory snapshot.
   * :param productId: The product.
   * :param today: "YYYY-MM-DD".
   * :return: A list of lines with packs above zero that have not expired.
   */
  static usableLines(snapshot, productId, today) {
    return snapshot.lines
      .filter((line) => line.productId === productId && line.packs > 0 && line.expiry >= today)
      .sort((a, b) => a.expiry.localeCompare(b.expiry) || a.batch.localeCompare(b.batch));
  }

  /**
   * Packs a product has free to sell or reserve: unexpired packs less held ones.
   *
   * :param snapshot: The inventory snapshot.
   * :param productId: The product.
   * :param today: "YYYY-MM-DD".
   * :return: A whole number, never below 0.
   */
  static freePacks(snapshot, productId, today) {
    const onShelf = LindenRules.usableLines(snapshot, productId, today).reduce((sum, line) => sum + line.packs, 0);
    return Math.max(0, onShelf - (snapshot.held[productId] || 0));
  }

  /**
   * Describe a product and its stock as plain data, as the page and the agents see it.
   *
   * :param snapshot: The inventory snapshot.
   * :param product: A catalogue entry.
   * :param today: "YYYY-MM-DD".
   * :return: The product's view.
   */
  static productView(snapshot, product, today) {
    const packs = LindenRules.freePacks(snapshot, product.id, today);
    const usable = LindenRules.usableLines(snapshot, product.id, today);
    const view = {
      productId: product.id,
      name: product.name,
      generic: LindenData.GENERICS[product.generic].name,
      form: product.form,
      strength: product.strength,
      pack: `${product.unitsPerPack} ${product.unit}`,
      price: LindenRules.euro(product.priceCents),
      prescriptionOnly: product.prescriptionOnly,
      packsInStock: packs,
      status: packs === 0 ? "Out of stock" : packs <= LindenData.LOW_PACKS ? "Low stock" : "In stock",
      nextExpiry: usable.length ? usable[0].expiry : null,
    };
    if (LindenData.SUPPLY_NOTES[product.id]) {
      view.supplyNote = LindenData.SUPPLY_NOTES[product.id];
    }
    return view;
  }

  /**
   * Every stock line with its state, for the page's batch table and the agents.
   *
   * :param snapshot: The inventory snapshot.
   * :param today: "YYYY-MM-DD".
   * :return: A list of {productId, product, batch, expiry, packs, status}.
   */
  static batchList(snapshot, today) {
    return snapshot.lines
      .map((line) => ({
        productId: line.productId,
        product: LindenRules.PRODUCTS.get(line.productId).name,
        batch: line.batch,
        expiry: line.expiry,
        packs: line.packs,
        status: LindenRules.lineStatus(line, today),
      }))
      .sort((a, b) => a.product.localeCompare(b.product) || a.expiry.localeCompare(b.expiry));
  }

  /**
   * Normalise text for matching: lower case, single spaces.
   *
   * :param text: Any text.
   * :return: The normalised text.
   */
  static normal(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9./%+ -]/g, " ").replace(/\s+/g, " ").trim();
  }

  /**
   * The first number in a strength, such as 20 for "20 mg" or 0.3 for "0.3mg".
   *
   * :param text: A strength or search text.
   * :return: The number, or null.
   */
  static strengthNumber(text) {
    const found = /(\d+(?:\.\d+)?)/.exec(String(text || ""));
    return found ? Number(found[1]) : null;
  }

  /**
   * Find the generic group a search names, by its key, name or aliases.
   *
   * :param query: Normalised search text.
   * :return: The generic key, or null.
   */
  static genericOf(query) {
    for (const [key, generic] of Object.entries(LindenData.GENERICS)) {
      const names = [key.replace(/_/g, " "), generic.name.toLowerCase(), ...generic.aliases];
      if (names.some((name) => query.includes(name))) {
        return key;
      }
    }
    return null;
  }

  /**
   * Search the catalogue by medicine name, generic name or alias, with an optional
   * strength and form, and give stock, prices, other strengths and forms of the same
   * generic medicine that are in stock, and what Linden can compound instead.
   *
   * :param snapshot: The inventory snapshot.
   * :param args: {query, strength?}.
   * :param today: "YYYY-MM-DD".
   * :return: The answer, or {ok: false, reason, field}.
   */
  static findMedicine(snapshot, args, today) {
    const query = LindenRules.normal(args.query || "");
    if (query.length < 3 || query.length > 60) {
      return {ok: false, reason: "Give a medicine name of 3 to 60 characters, such as atorvastatin 20 mg.", field: "query"};
    }
    const generic = LindenRules.genericOf(query);
    let candidates = generic
      ? LindenData.PRODUCTS.filter((product) => product.generic === generic)
      : LindenData.PRODUCTS.filter((product) => LindenRules.normal(product.name).includes(query));
    if (!candidates.length) {
      return {
        ok: true,
        pharmacy: "Linden Pharmacy",
        query: args.query,
        found: false,
        matches: [],
        alternatives: [],
        compounding: [],
        note: "Linden Pharmacy does not stock a medicine by that name. Ask the other Alderbrook pharmacies.",
      };
    }
    const all = candidates;
    const strength = LindenRules.strengthNumber(args.strength || "") ?? LindenRules.strengthNumber(query);
    if (strength !== null) {
      candidates = candidates.filter((product) => LindenRules.strengthNumber(product.strength) === strength);
    }
    const form = Object.entries(LindenRules.FORM_WORDS).find(([word]) => query.split(" ").includes(word));
    if (form) {
      candidates = candidates.filter((product) => product.form.includes(form[1]));
    }
    const matches = candidates.map((product) => LindenRules.productView(snapshot, product, today));
    const alternatives = all
      .filter((product) => !candidates.includes(product))
      .map((product) => LindenRules.productView(snapshot, product, today))
      .filter((view) => view.packsInStock > 0);
    const compounding = Object.entries(LindenData.FORMULAS)
      .filter(([, formula]) => generic && formula.generic === generic)
      .map(([id, formula]) => ({formulaId: id, name: formula.name, readyIn: `${formula.leadDays} working days`, price: LindenRules.euro(formula.priceCents), needsPrescription: true}));
    const inStock = matches.some((view) => view.packsInStock > 0);
    let note;
    if (!matches.length) {
      note = "Linden Pharmacy does not stock that strength or form. The alternatives are the same medicine in other strengths or forms; only the prescriber can change a prescription.";
    } else if (inStock) {
      note = "In stock at Linden Pharmacy. Prescription-only medicines need a prescription from the clinic.";
    } else {
      note = "Out of stock at Linden Pharmacy. The alternatives are the same medicine in other strengths or forms; only the prescriber can change a prescription.";
    }
    return {
      ok: true,
      pharmacy: "Linden Pharmacy",
      query: args.query,
      found: matches.length > 0,
      inStock: inStock,
      matches: matches,
      alternatives: alternatives,
      compounding: compounding,
      note: note,
    };
  }

  /**
   * Match a prescribed medicine to a catalogue product by name and strength.
   *
   * :param item: {name, strength}.
   * :return: The product, or null.
   */
  static matchPrescribed(item) {
    const text = LindenRules.normal(`${item.name} ${item.strength || ""}`);
    const generic = LindenRules.genericOf(text);
    if (!generic) {
      return null;
    }
    let candidates = LindenData.PRODUCTS.filter((product) => product.generic === generic);
    const strength = LindenRules.strengthNumber(item.strength) ?? LindenRules.strengthNumber(item.name);
    if (strength !== null) {
      candidates = candidates.filter((product) => LindenRules.strengthNumber(product.strength) === strength);
    }
    const form = Object.entries(LindenRules.FORM_WORDS).find(([word]) => text.split(" ").includes(word));
    if (form) {
      candidates = candidates.filter((product) => product.form.includes(form[1]));
    }
    return candidates.length === 1 ? candidates[0] : null;
  }

  /**
   * Packs needed for a prescribed quantity in dispensing units.
   *
   * :param product: The product.
   * :param quantity: Tablets, capsules, inhalers, pens or ml.
   * :return: Whole packs.
   */
  static packsFor(product, quantity) {
    return Math.max(1, Math.ceil(quantity / product.unitsPerPack));
  }

  /**
   * Say whether the shop is open at a local date and minute.
   *
   * :param date: "YYYY-MM-DD".
   * :param minutes: Minutes since midnight.
   * :return: True when open.
   */
  static isOpen(date, minutes) {
    const hours = LindenData.OPENING[LindenClock.weekday(date)];
    return Boolean(hours) && minutes >= LindenClock.minutes(hours[0]) && minutes < LindenClock.minutes(hours[1]);
  }

  /**
   * The pharmacist's open slots for a service, from the lead time to the booking window.
   *
   * :param snapshot: The inventory snapshot (for booked slots).
   * :param service: A service id.
   * :param now: The current instant.
   * :return: A list of {slotStart, label}.
   */
  static openSlots(snapshot, service, now) {
    const local = LindenClock.local(now);
    const booked = new Set(snapshot.booked);
    const slots = [];
    for (let day = 0; day <= LindenData.BOOKING_DAYS_AHEAD; day += 1) {
      const date = LindenClock.addDays(local.date, day);
      for (const time of LindenData.APPOINTMENT_TIMES[service][LindenClock.weekday(date)] || []) {
        const slotStart = `${date}T${time}`;
        if (!booked.has(slotStart) && LindenRules.slotProblem(service, slotStart, now) === null) {
          slots.push({slotStart: slotStart, label: `${LindenClock.dateLabel(date)}, ${time}`});
        }
      }
    }
    return slots;
  }

  /**
   * Say what is wrong with a slot for a service, ignoring whether it is booked.
   *
   * :param service: A service id.
   * :param slotStart: "YYYY-MM-DDTHH:MM".
   * :param now: The current instant.
   * :return: The reason, or null when the slot can be booked.
   */
  static slotProblem(service, slotStart, now) {
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(String(slotStart));
    if (!match || !LindenClock.isDate(match[1])) {
      return "Give the slot as YYYY-MM-DDTHH:MM, from the open slots in website_get_pharmacy_state.";
    }
    const [, date, time] = match;
    const times = LindenData.APPOINTMENT_TIMES[service][LindenClock.weekday(date)] || [];
    if (!times.includes(time)) {
      return `The pharmacist has no ${LindenData.SERVICES[service].label.toLowerCase()} at that time. Pick one of the open slots.`;
    }
    const local = LindenClock.local(now);
    const ahead = LindenClock.daysBetween(local.date, date) * 1440 + LindenClock.minutes(time) - local.minutes;
    if (ahead < LindenData.BOOKING_LEAD_MINUTES) {
      return "That slot is in the past or less than 2 hours away. Pick a later one.";
    }
    if (LindenClock.daysBetween(local.date, date) > LindenData.BOOKING_DAYS_AHEAD) {
      return "Appointments open 14 days ahead. Pick an earlier slot.";
    }
    return null;
  }

  /**
   * Check a booking with the pharmacist without changing anything.
   *
   * :param snapshot: The inventory snapshot (for booked slots).
   * :param args: {service, slotStart, topic}.
   * :param now: The current instant.
   * :return: {ok: true, record, summary} or {ok: false, reason, field}.
   */
  static checkBooking(snapshot, args, now) {
    if (!Object.hasOwn(LindenData.SERVICES, args.service)) {
      return {ok: false, reason: "Choose counselling or a medicine-use review.", field: "service"};
    }
    if (!Object.hasOwn(LindenData.TOPICS, args.topic)) {
      return {ok: false, reason: "Choose what the appointment is about from the list.", field: "topic"};
    }
    const slotStart = String(args.slotStart || "").trim();
    const problem = LindenRules.slotProblem(args.service, slotStart, now);
    if (problem) {
      return {ok: false, reason: problem, field: "slotStart"};
    }
    if (snapshot.booked.includes(slotStart)) {
      return {ok: false, reason: "That slot has just been booked. Read the open slots again and pick another.", field: "slotStart"};
    }
    const service = LindenData.SERVICES[args.service];
    const [date, time] = slotStart.split("T");
    return {
      ok: true,
      record: {service: args.service, slotStart: slotStart, topic: args.topic},
      summary: {
        service: service.label,
        when: `${LindenClock.dateLabel(date)}, ${time}`,
        length: `${service.minutes} minutes`,
        topic: LindenData.TOPICS[args.topic],
        price: service.price,
        where: "Consultation room, Linden Pharmacy, 3 Linden Row",
        bring: args.service === "medicine_use_review"
          ? "Bring the code and all the medicines you take, in their boxes."
          : "Bring the code. Give it at the counter.",
      },
    };
  }

  /**
   * The earliest date a preparation can be ready, counting working days (not Sundays).
   *
   * :param today: "YYYY-MM-DD".
   * :param leadDays: Working days.
   * :return: "YYYY-MM-DD".
   */
  static readyDate(today, leadDays) {
    let date = today;
    let left = leadDays;
    while (left > 0) {
      date = LindenClock.addDays(date, 1);
      if (LindenClock.weekday(date) !== 0) {
        left -= 1;
      }
    }
    return date;
  }

  /**
   * Check a compounding request without changing anything.
   *
   * :param snapshot: The inventory snapshot.
   * :param args: {formulaId, quantity, neededBy, hasPrescription}.
   * :param today: "YYYY-MM-DD".
   * :return: {ok: true, record, summary} or {ok: false, reason, field}.
   */
  static checkCompounding(snapshot, args, today) {
    const formula = LindenData.FORMULAS[args.formulaId];
    if (!formula) {
      return {ok: false, reason: "Choose one of the preparations Linden makes.", field: "formulaId"};
    }
    if (args.hasPrescription !== true) {
      return {ok: false, reason: "Linden makes these preparations only on a prescription. Ask the prescriber for one first.", field: "hasPrescription"};
    }
    if (!Number.isInteger(args.quantity) || args.quantity < 1 || args.quantity > LindenData.MAX_COMPOUNDING_QUANTITY) {
      return {ok: false, reason: `Ask for 1 to ${LindenData.MAX_COMPOUNDING_QUANTITY} bottles or tubes.`, field: "quantity"};
    }
    const neededBy = String(args.neededBy || "").trim();
    if (!LindenClock.isDate(neededBy)) {
      return {ok: false, reason: "Give the date it is needed by as YYYY-MM-DD.", field: "neededBy"};
    }
    const ready = LindenRules.readyDate(today, formula.leadDays);
    if (neededBy < ready) {
      return {ok: false, reason: `The earliest Linden can have it ready is ${LindenClock.dateLabel(ready)}.`, field: "neededBy"};
    }
    if (LindenClock.daysBetween(today, neededBy) > LindenData.COMPOUNDING_DAYS_AHEAD) {
      return {ok: false, reason: "Requests open 30 days ahead. Ask again nearer the time.", field: "neededBy"};
    }
    if (formula.baseProductId) {
      const free = LindenRules.freePacks(snapshot, formula.baseProductId, today);
      if (free < formula.basePacks * args.quantity) {
        return {ok: false, reason: `Linden does not have enough ${LindenRules.PRODUCTS.get(formula.baseProductId).name} to make this now.`, field: "quantity"};
      }
    }
    return {
      ok: true,
      record: {formulaId: args.formulaId, quantity: args.quantity, neededBy: neededBy, readyBy: ready, priceCents: formula.priceCents * args.quantity},
      summary: {
        preparation: formula.name,
        quantity: args.quantity,
        price: LindenRules.euro(formula.priceCents * args.quantity),
        readyFrom: LindenClock.dateLabel(ready),
        neededBy: LindenClock.dateLabel(neededBy),
        keeps: formula.keeps,
        bring: "Bring the prescription and the code when you collect. Pay in the shop.",
      },
    };
  }
}
