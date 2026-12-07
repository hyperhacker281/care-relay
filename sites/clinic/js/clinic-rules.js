import { ClinicData } from "./clinic-data.js";

/**
 * The clinic's booking rules: which slots exist on a day, which are free, and the public
 * facts. Pure functions with no page and no storage, so the page, the action bridge and
 * the clinic's server (server/) all apply the same rules.
 *
 * Slots come from each clinician's weekly sessions. Online booking opens from tomorrow
 * up to WINDOW_DAYS ahead; same-day appointments are by phone at 08:00. A slot is free
 * when no visit that is not cancelled holds it.
 */
export class ClinicRules {
  /** Days ahead that can be booked online, counting from today. */
  static WINDOW_DAYS = 28;

  static WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  /** The clock. Tests replace it to pin today's date. */
  static now = () => new Date();

  static SLOT_ID = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-([a-z]+(?:-[a-z]+)*)$/;

  /**
   * :return: Today's date as YYYY-MM-DD (the clinic keeps UTC dates).
   */
  static today() {
    return ClinicRules.now().toISOString().slice(0, 10);
  }

  /**
   * :param value: Anything.
   * :return: True for a real calendar date written YYYY-MM-DD.
   */
  static isDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  /**
   * :param date: YYYY-MM-DD.
   * :param days: Days to add, may be negative.
   * :return: The new date, YYYY-MM-DD.
   */
  static addDays(date, days) {
    const parsed = new Date(`${date}T00:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + days);
    return parsed.toISOString().slice(0, 10);
  }

  /**
   * :param date: YYYY-MM-DD.
   * :return: 0 for Sunday to 6 for Saturday.
   */
  static weekday(date) {
    return new Date(`${date}T00:00:00Z`).getUTCDay();
  }

  /**
   * Every weekly session of every clinician, the rows the server seeds.
   *
   * :return: A list of {doctorId, weekday, time, type}.
   */
  static sessions() {
    const rows = [];
    for (const doctor of ClinicData.DOCTORS) {
      for (const day of doctor.days) {
        const list = day === 6 && doctor.saturday ? doctor.saturday : doctor.sessions;
        for (const [time, type] of list) {
          rows.push({doctorId: doctor.id, weekday: day, time: time, type: type});
        }
      }
    }
    return rows;
  }

  /**
   * :param date: YYYY-MM-DD.
   * :param time: HH:MM.
   * :param doctorId: The clinician's id.
   * :return: The slot's id, such as 2026-11-25-0900-dr-okafor.
   */
  static slotId(date, time, doctorId) {
    return `${date}-${time.replace(":", "")}-${doctorId}`;
  }

  /**
   * Check a slot search. Changes nothing.
   *
   * :param args: {date, type?, doctorId?}.
   * :param today: Today's date, YYYY-MM-DD.
   * :return: {ok: true, date, type, doctorId} or {ok: false, reason, field}.
   */
  static checkQuery(args, today = ClinicRules.today()) {
    const date = typeof args.date === "string" ? args.date.trim() : args.date;
    if (!ClinicRules.isDate(date)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD, such as 2026-12-02.", field: "date"};
    }
    const first = ClinicRules.addDays(today, 1);
    const last = ClinicRules.addDays(today, ClinicRules.WINDOW_DAYS);
    if (date < first) {
      return {ok: false, reason: `Online booking starts tomorrow (${first}). For a same-day appointment, call the clinic when the phone line opens at 08:00.`, field: "date"};
    }
    if (date > last) {
      return {ok: false, reason: `Online booking goes up to ${ClinicRules.WINDOW_DAYS} days ahead, until ${last}.`, field: "date"};
    }
    const type = args.type || null;
    if (type !== null && !Object.hasOwn(ClinicData.SLOT_TYPES, type)) {
      return {ok: false, reason: "The type is in-person, video or phone.", field: "type"};
    }
    const doctorId = args.doctorId || null;
    if (doctorId !== null && !ClinicData.DOCTORS.some((doctor) => doctor.id === doctorId)) {
      return {ok: false, reason: "No clinician here has that id.", field: "doctorId"};
    }
    return {ok: true, date: date, type: type, doctorId: doctorId};
  }

  /**
   * The free slots on one day.
   *
   * :param args: {date, type?, doctorId?}.
   * :param taken: The ids of slots that visits already hold (any iterable).
   * :param today: Today's date, YYYY-MM-DD.
   * :return: The answer, or {ok: false, reason, field}.
   */
  static freeSlots(args, taken, today = ClinicRules.today()) {
    const query = ClinicRules.checkQuery(args, today);
    if (!query.ok) {
      return query;
    }
    const held = new Set(taken);
    const weekday = ClinicRules.weekday(query.date);
    const doctors = new Map(ClinicData.DOCTORS.map((doctor) => [doctor.id, doctor]));
    const slots = [];
    for (const session of ClinicRules.sessions()) {
      if (session.weekday !== weekday
        || (query.type && session.type !== query.type)
        || (query.doctorId && session.doctorId !== query.doctorId)) {
        continue;
      }
      const slotId = ClinicRules.slotId(query.date, session.time, session.doctorId);
      if (held.has(slotId)) {
        continue;
      }
      const doctor = doctors.get(session.doctorId);
      slots.push({slotId: slotId, time: session.time, type: session.type, doctorId: doctor.id, doctor: doctor.name, role: doctor.role});
    }
    slots.sort((a, b) => a.time.localeCompare(b.time) || a.doctor.localeCompare(b.doctor));
    let note = slots.length ? "" : "No free slots match on this day. Try another day, type or clinician.";
    if (weekday === 0) {
      note = "The clinic is closed on Sundays.";
    } else if (weekday === 6 && !slots.length) {
      note = "On Saturdays only the nurse clinic runs, at the clinic, 09:00 to 11:30.";
    }
    return {
      ok: true,
      date: query.date,
      weekday: ClinicRules.WEEKDAYS[weekday],
      type: query.type || "any",
      doctorId: query.doctorId || "any",
      count: slots.length,
      slots: slots,
      note: note,
      howToBook: "Book one of these in the CareRelay patient hub, signed in with CareID. Slots can go at any time.",
    };
  }

  /**
   * Find one bookable slot by id.
   *
   * :param slotId: The slot's id.
   * :param taken: The ids of slots that visits already hold.
   * :param today: Today's date, YYYY-MM-DD.
   * :return: {ok: true, slot} or {ok: false, reason, field, taken?}.
   */
  static bookableSlot(slotId, taken, today = ClinicRules.today()) {
    const match = typeof slotId === "string" ? ClinicRules.SLOT_ID.exec(slotId) : null;
    if (!match) {
      return {ok: false, reason: "That is not a slot id from the slot list.", field: "slotId"};
    }
    const [, date, hours, minutes, doctorId] = match;
    const answer = ClinicRules.freeSlots({date: date, doctorId: doctorId}, [], today);
    if (!answer.ok) {
      return answer.field === "doctorId" ? {ok: false, reason: "That is not a slot id from the slot list.", field: "slotId"} : {...answer, field: "slotId"};
    }
    const slot = answer.slots.find((candidate) => candidate.time === `${hours}:${minutes}`);
    if (!slot) {
      return {ok: false, reason: "The clinic has no such slot. Read the free slots again.", field: "slotId"};
    }
    if (new Set(taken).has(slotId)) {
      return {ok: false, reason: "That slot has just been booked. Pick another one.", field: "slotId", taken: true};
    }
    return {ok: true, slot: {...slot, date: date}};
  }

  /**
   * The clinic's public facts, as the page, the bridge and the server's state give them.
   *
   * :param dataSource: Where the data comes from.
   * :return: Plain JSON data. No patient records.
   */
  static publicState(dataSource) {
    const partner = (key) => ({name: ClinicData.PARTNERS[key].name, link: ClinicData.PARTNERS[key].url});
    return {
      dataSource: dataSource,
      clinic: {...ClinicData.FACTS},
      openingHours: ClinicData.OPENING_HOURS.map((row) => ({...row})),
      afterHours: ClinicData.AFTER_HOURS.map((row) => ({need: row.need, where: row.where, ...partner(row.partner)})),
      doctors: ClinicData.DOCTORS.map((doctor) => ({
        id: doctor.id,
        name: doctor.name,
        role: doctor.role,
        languages: [...doctor.languages],
        days: doctor.days.map((day) => ClinicRules.WEEKDAYS[day]),
        specialInterests: [...doctor.interests],
        offers: [...new Set([...doctor.sessions, ...(doctor.saturday || [])].map(([, type]) => type))],
      })),
      services: ClinicData.SERVICES.map((service) => ({
        ...service,
        price: service.priceEur === null ? "Charged by the lab, see Clearpath Diagnostics" : service.priceEur === 0 ? "Free" : `€${service.priceEur.toFixed(2)}`,
      })),
      labTests: {...ClinicData.LAB_TESTS},
      slotTypes: {...ClinicData.SLOT_TYPES},
      reasonCategories: {...ClinicData.REASONS},
      booking: {
        how: "Patients book in the CareRelay patient hub, signed in with CareID. The visit's bill goes to the patient's claim basket; the patient chooses what to send to their insurer.",
        window: `From tomorrow up to ${ClinicRules.WINDOW_DAYS} days ahead. Same day: call at 08:00.`,
        link: ClinicData.PARTNERS.hub.url,
      },
      repeatPrescriptions: {
        how: "Ask for a repeat in the CareRelay patient hub. A doctor checks it within 2 working days, then you choose the pharmacy in the hub and the clinic sends the prescription there, signed.",
        pharmacies: ClinicData.PHARMACIES.map(partner),
      },
      partners: Object.entries(ClinicData.PARTNERS).map(([key, value]) => ({key: key, name: value.name, link: value.url, role: value.role})),
    };
  }
}
