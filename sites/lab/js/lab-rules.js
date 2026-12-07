import { LabData } from "./lab-data.js";

/**
 * Clearpath Diagnostics' rules: dates and the booking window, test information, which
 * slots exist and how many places each has left, and whether a test fits a slot.
 *
 * Pure functions over LabData and a count of bookings per slot, so the page, the action
 * bridge and the lab's server give the same answers. Nothing here changes anything.
 */
export class LabRules {
  /** The clock. Tests replace it to pin today's date. */
  static now = () => new Date();

  /**
   * Today's date where the code runs, as YYYY-MM-DD. Read from the clock each time, so a
   * page left open past midnight moves on.
   *
   * :return: The date.
   */
  static today() {
    const now = LabRules.now();
    const pad = (n) => String(n).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  /**
   * Say whether text is a real calendar date in the form YYYY-MM-DD.
   *
   * :param text: The text.
   * :return: True for a valid date.
   */
  static isDate(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      return false;
    }
    const date = new Date(`${text}T12:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text;
  }

  /**
   * Add days to a date.
   *
   * :param iso: A date as YYYY-MM-DD.
   * :param days: Days to add, may be negative.
   * :return: The new date as YYYY-MM-DD.
   */
  static addDays(iso, days) {
    const date = new Date(`${iso}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  /**
   * :param iso: A date as YYYY-MM-DD.
   * :return: Its weekday, 0 = Sunday.
   */
  static weekday(iso) {
    return new Date(`${iso}T12:00:00Z`).getUTCDay();
  }

  /**
   * :param iso: A date as YYYY-MM-DD.
   * :return: The date with its weekday, such as "Wed, Nov 25, 2026".
   */
  static dayLabel(iso) {
    const date = new Date(`${iso}T12:00:00Z`);
    const month = date.toLocaleString("en-US", {month: "short", timeZone: "UTC"});
    return `${LabData.DAYS[date.getUTCDay()]}, ${month} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
  }

  /**
   * The days a slot can be booked or searched: from tomorrow to three weeks ahead.
   *
   * :return: {today, todayLabel, first, firstLabel, last, lastLabel}.
   */
  static window() {
    const today = LabRules.today();
    const first = LabRules.addDays(today, LabData.BOOK_FROM_DAYS);
    const last = LabRules.addDays(today, LabData.BOOK_TO_DAYS);
    return {
      today: today,
      todayLabel: LabRules.dayLabel(today),
      first: first,
      firstLabel: LabRules.dayLabel(first),
      last: last,
      lastLabel: LabRules.dayLabel(last),
    };
  }

  /**
   * :param time: A time as HH:MM.
   * :return: Minutes after midnight.
   */
  static minutes(time) {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  }

  /**
   * :param minutes: Minutes after midnight.
   * :return: The time as HH:MM.
   */
  static clock(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }

  /**
   * The sites that run a service, by id.
   *
   * :param service: draw, xray or mri.
   * :return: The site ids.
   */
  static sitesFor(service) {
    return Object.keys(LabData.SITES).filter((id) => LabData.SITES[id].hours[service]);
  }

  /**
   * A site's hours for one service as text, such as ["Mon–Fri 07:00–17:30"].
   *
   * :param hours: The service's hours from LabData.SITES.
   * :return: The lines.
   */
  static hoursText(hours) {
    return hours.map((entry) => `${LabData.dayText(entry.days)} ${entry.open}–${entry.close}`);
  }

  /**
   * Describe one test fully: what it is, preparation, turnaround, price, where it can be
   * done, and what it needs before booking.
   *
   * :param code: The test code.
   * :return: The description, or {ok: false, reason, field} for an unknown code.
   */
  static testInfo(code) {
    const test = LabData.TESTS[code];
    if (!test) {
      return {ok: false, reason: `There is no test with the code "${String(code).slice(0, 40)}".`, field: "testCode"};
    }
    const service = LabData.SERVICES[test.service];
    const sites = LabRules.sitesFor(test.service).map((id) => ({
      siteId: id,
      name: LabData.SITES[id].name,
      address: LabData.SITES[id].address,
      hours: LabRules.hoursText(LabData.SITES[id].hours[test.service]),
    }));
    const notes = [];
    if (test.fastingHours) {
      notes.push(`Fasting test: only slots that start by ${LabData.FASTING_LATEST_START} are offered.`);
    }
    if (test.referralRequired) {
      notes.push("Needs a doctor's referral: book it only against an order your doctor sent us.");
    }
    if (test.preApproval) {
      notes.push(test.preApproval);
    }
    notes.push(test.claimable
      ? `Claimed from Meridian Health Mutual under service code ${code} when you allow claims in your hub.`
      : "Self-pay: paid at the visit, not claimed from the insurer.");
    return {
      ok: true,
      code: code,
      name: test.name,
      service: service.label,
      sample: test.sample,
      preparation: test.preparation,
      fasting: test.fastingHours ? `${test.fastingHours} hours, water only` : "No",
      turnaround: test.turnaround,
      price: LabData.price(test.priceCents),
      priceCents: test.priceCents,
      homeCollection: test.homeCollection,
      homeCollectionFee: test.homeCollection ? LabData.price(LabData.HOME_FEE_CENTS) : null,
      referralRequired: test.referralRequired,
      insurerPreApproval: test.preApproval,
      claimable: test.claimable,
      measures: test.analytes.map((analyte) => analyte.text ? analyte.label : `${analyte.label} (${analyte.unit})`),
      sites: sites,
      homeAreas: test.homeCollection ? Object.entries(LabData.HOME_AREAS).map(([id, area]) => ({areaId: id, name: area.name})) : [],
      notes: notes,
      results: LabData.FACTS.results,
    };
  }

  /**
   * Every slot one site has for a service on a date, before bookings.
   *
   * :param siteId: The site id.
   * :param service: draw, xray or mri.
   * :param date: YYYY-MM-DD.
   * :return: A list of {slotId, time, end}.
   */
  static siteStarts(siteId, service, date) {
    const hours = LabData.SITES[siteId].hours[service] || [];
    const length = LabData.SERVICES[service].minutes;
    const day = LabRules.weekday(date);
    const starts = [];
    for (const entry of hours) {
      if (!entry.days.includes(day)) {
        continue;
      }
      for (let at = LabRules.minutes(entry.open); at + length <= LabRules.minutes(entry.close); at += length) {
        const time = LabRules.clock(at);
        starts.push({slotId: `${siteId}.${service}.${date}.${time.replace(":", "")}`, time: time, end: LabRules.clock(at + length)});
      }
    }
    return starts;
  }

  /**
   * Every home-collection window an area has on a date, before bookings.
   *
   * :param areaId: The area id.
   * :param date: YYYY-MM-DD.
   * :return: A list of {slotId, time, end}.
   */
  static homeStarts(areaId, date) {
    const area = LabData.HOME_AREAS[areaId];
    if (!area.days.includes(LabRules.weekday(date))) {
      return [];
    }
    return area.windows.map((window) => ({
      slotId: `home.${areaId}.${date}.${window.start.replace(":", "")}`,
      time: window.start,
      end: window.end,
    }));
  }

  /**
   * Read a slot id back into its parts, and check that the slot exists.
   *
   * :param slotId: Such as "central.draw.2026-11-25.0730" or "home.north.2026-11-25.0700".
   * :return: {place, siteId|areaId, service, date, time, end, capacity}, or null.
   */
  static parseSlot(slotId) {
    const match = /^([a-z]+)\.([a-z]+)\.(\d{4}-\d{2}-\d{2})\.(\d{4})$/.exec(String(slotId));
    if (!match || !LabRules.isDate(match[3])) {
      return null;
    }
    const [, first, second, date] = match;
    if (first === "home") {
      if (!Object.hasOwn(LabData.HOME_AREAS, second)) {
        return null;
      }
      const found = LabRules.homeStarts(second, date).find((slot) => slot.slotId === slotId);
      return found ? {place: "home", areaId: second, service: "draw", date: date, time: found.time, end: found.end, capacity: LabData.HOME_AREAS[second].capacity} : null;
    }
    if (!Object.hasOwn(LabData.SITES, first) || !Object.hasOwn(LabData.SERVICES, second)) {
      return null;
    }
    const found = LabRules.siteStarts(first, second, date).find((slot) => slot.slotId === slotId);
    return found ? {place: "site", siteId: first, service: second, date: date, time: found.time, end: found.end, capacity: LabData.SERVICES[second].capacity} : null;
  }

  /**
   * Describe where a slot is, for people.
   *
   * :param slot: A parsed slot.
   * :return: Such as "Clearpath Central, 3 Lantern Row" or "Home collection, North Alderbrook".
   */
  static placeLabel(slot) {
    return slot.place === "home"
      ? `Home collection: ${LabData.HOME_AREAS[slot.areaId].name}`
      : `${LabData.SITES[slot.siteId].name}, ${LabData.SITES[slot.siteId].address}`;
  }

  /**
   * Check that a list of tests can all be done in one slot, ignoring places left.
   *
   * :param slot: A parsed slot.
   * :param codes: Test codes.
   * :return: {ok: true} or {ok: false, reason, field}.
   */
  static fits(slot, codes) {
    for (const code of codes) {
      const test = LabData.TESTS[code];
      if (!test) {
        return {ok: false, reason: `There is no test with the code "${String(code).slice(0, 40)}".`, field: "testCode"};
      }
      if (slot.place === "home" && !test.homeCollection) {
        return {ok: false, reason: `${test.name} cannot be done at home. Choose a Clearpath site.`, field: "place"};
      }
      if (test.service !== slot.service) {
        return {ok: false, reason: `${test.name} needs ${LabData.SERVICES[test.service].label}, which this slot does not offer.`, field: "slotId"};
      }
      if (test.fastingHours && LabRules.minutes(slot.time) > LabRules.minutes(LabData.FASTING_LATEST_START)) {
        return {ok: false, reason: `${test.name} is a fasting test: choose a slot that starts by ${LabData.FASTING_LATEST_START}.`, field: "slotId"};
      }
    }
    return {ok: true};
  }

  /**
   * Check that a date may be searched or booked.
   *
   * :param date: YYYY-MM-DD.
   * :return: null when it may, else {ok: false, reason, field}.
   */
  static checkDate(date) {
    const window = LabRules.window();
    if (!LabRules.isDate(date)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD, such as 2026-11-26.", field: "date"};
    }
    if (date < window.first || date > window.last) {
      return {ok: false, reason: `Slots can be found and booked from ${window.firstLabel} to ${window.lastLabel}.`, field: "date"};
    }
    return null;
  }

  /**
   * Find the free slots for one test on one date, at the sites or at home.
   *
   * :param booked: Bookings per slot id, such as {"central.draw.2026-11-25.0730": 1}.
   * :param args: testCode, date, place ("site" or "home"), and optionally siteId or areaId.
   * :return: {ok: true, ...} with the slots that have places left, or a refusal.
   */
  static findSlots(booked, args) {
    const test = LabData.TESTS[args.testCode];
    if (!test) {
      return {ok: false, reason: `There is no test with the code "${String(args.testCode).slice(0, 40)}".`, field: "testCode"};
    }
    const dateRefusal = LabRules.checkDate(args.date);
    if (dateRefusal) {
      return dateRefusal;
    }
    const place = args.place === "home" ? "home" : "site";
    if (args.place !== undefined && args.place !== "home" && args.place !== "site") {
      return {ok: false, reason: "Choose a Clearpath site or home collection.", field: "place"};
    }
    if (place === "home" && !test.homeCollection) {
      return {ok: false, reason: `${test.name} cannot be done at home. Choose a Clearpath site.`, field: "place"};
    }
    let groups;
    if (place === "home") {
      if (args.areaId && !Object.hasOwn(LabData.HOME_AREAS, args.areaId)) {
        return {ok: false, reason: "We do not collect in that area.", field: "areaId"};
      }
      const areas = args.areaId ? [args.areaId] : Object.keys(LabData.HOME_AREAS);
      groups = areas.map((id) => ({id: id, name: LabData.HOME_AREAS[id].name, capacity: LabData.HOME_AREAS[id].capacity, starts: (date) => LabRules.homeStarts(id, date)}));
    } else {
      const offering = LabRules.sitesFor(test.service);
      if (args.siteId && !Object.hasOwn(LabData.SITES, args.siteId)) {
        return {ok: false, reason: "There is no Clearpath site with that id.", field: "siteId"};
      }
      if (args.siteId && !offering.includes(args.siteId)) {
        return {ok: false, reason: `${LabData.SITES[args.siteId].name} does not do ${test.name}. It is done at ${offering.map((id) => LabData.SITES[id].name).join(", ")}.`, field: "siteId"};
      }
      const sites = args.siteId ? [args.siteId] : offering;
      groups = sites.map((id) => ({id: id, name: LabData.SITES[id].name, capacity: LabData.SERVICES[test.service].capacity, starts: (date) => LabRules.siteStarts(id, test.service, date)}));
    }
    const latest = test.fastingHours ? LabRules.minutes(LabData.FASTING_LATEST_START) : Infinity;
    const free = (date) => {
      const slots = [];
      for (const group of groups) {
        for (const start of group.starts(date)) {
          const left = group.capacity - (booked[start.slotId] || 0);
          if (left > 0 && LabRules.minutes(start.time) <= latest) {
            slots.push({slotId: start.slotId, [place === "home" ? "areaId" : "siteId"]: group.id, where: group.name, time: start.time, end: start.end, placesLeft: left});
          }
        }
      }
      return slots.sort((a, b) => a.time.localeCompare(b.time) || a.where.localeCompare(b.where));
    };
    const slots = free(args.date);
    const answer = {
      ok: true,
      test: {code: args.testCode, name: test.name},
      date: args.date,
      dateLabel: LabRules.dayLabel(args.date),
      place: place,
      slots: slots,
      notes: [test.preparation],
      howToBook: "Book in your CareRelay patient hub, signed in with your CareID, against the order your doctor sent us. This page and its assistant cannot book.",
    };
    if (test.fastingHours) {
      answer.notes.push(`Fasting test: only slots that start by ${LabData.FASTING_LATEST_START} are shown.`);
    }
    if (place === "home") {
      answer.notes.push(`Home collection adds ${LabData.price(LabData.HOME_FEE_CENTS)}, paid at the visit. The time is a window: the collector arrives within it.`);
    }
    if (!slots.length) {
      const window = LabRules.window();
      const next = [];
      for (let date = LabRules.addDays(args.date, 1); date <= window.last && next.length < 3; date = LabRules.addDays(date, 1)) {
        const found = free(date);
        if (found.length) {
          next.push({date: date, dateLabel: LabRules.dayLabel(date), freeSlots: found.length, first: found[0].time});
        }
      }
      answer.nextDatesWithSlots = next;
    }
    return answer;
  }
}
