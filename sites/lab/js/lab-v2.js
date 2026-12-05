import { LabData } from "./lab-data.js";
import { LabRules } from "./lab-rules.js";

/**
 * CareRelay v2 at Clearpath (docs/care-v2.md §4 "lab"): where the lab is, its catalogue with
 * turnaround in hours, the stored visit slots at Clearpath Central and the searches over
 * them (earliest, on a date, is a date and time free). Pure functions and constant data,
 * shared by the page, the action bridge and the server, so all three answer the same way.
 *
 * Slots are 30 minutes at Clearpath Central, from now up to WINDOW_DAYS ahead, one visit
 * each (any tests). Times are the lab's local time, kept as UTC text like the clinic's.
 * Fasting tests only fit slots that start by LabData.FASTING_LATEST_START.
 */
export class LabV2 {
  /** Days of slots kept open for booking, counting today. */
  static WINDOW_DAYS = 21;

  static SLOT_MINUTES = 30;

  /** Where the lab is, for "nearest" sorting in the hub. */
  static INFO = {
    name: "Clearpath Diagnostics",
    site: "Clearpath Central",
    address: "3 Lantern Row",
    city: "Alderbrook",
    lat: 52.03890,
    lon: -1.27910,
    phone: "+00 555 019 900 (fictional)",
  };

  /** Opening hours of the booked visits (weekday 0 = Sunday). */
  static HOURS = [{days: [1, 2, 3, 4, 5], open: "07:30", close: "16:30"}, {days: [6], open: "08:00", close: "12:00"}];

  /** Hours from the visit until the report is released, per test. */
  static TURNAROUND_HOURS = {
    "LAB-CBC": 8, "LAB-LIPID": 24, "LAB-HBA1C": 24, "LAB-XRAY-CHEST": 48, "LAB-MRI-KNEE": 72,
    "CPD-TSH": 24, "CPD-VITD": 48, "CPD-FERRITIN": 24,
  };

  /** Words people use for each test, for "where can I do this test". */
  static ALIASES = {
    "LAB-CBC": ["blood count", "full blood count", "cbc", "fbc", "blood test", "anaemia", "anemia", "haemoglobin"],
    "LAB-LIPID": ["cholesterol", "lipid", "lipids", "triglycerides"],
    "LAB-HBA1C": ["hba1c", "a1c", "blood sugar", "sugar", "diabetes", "glucose"],
    "LAB-XRAY-CHEST": ["x-ray", "xray", "x ray", "chest", "radiograph"],
    "LAB-MRI-KNEE": ["mri", "knee", "scan", "magnetic"],
    "CPD-TSH": ["thyroid", "tsh"],
    "CPD-VITD": ["vitamin d", "vit d", "vitamin"],
    "CPD-FERRITIN": ["ferritin", "iron"],
  };

  /** Profile item kinds the lab asks the patient to share (medicines can change results). */
  static NEEDS = ["medicine", "allergy", "condition"];

  /** :return: Test codes. */
  static codes() {
    return Object.keys(LabData.TESTS);
  }

  /** :return: One test as the public sees it. */
  static testView(code) {
    const test = LabData.TESTS[code];
    return {
      code, name: test.name, priceCents: test.priceCents, price: LabData.price(test.priceCents), prep: test.preparation,
      fasting: Boolean(test.fastingHours), turnaroundHours: LabV2.TURNAROUND_HOURS[code] ?? 24, turnaround: test.turnaround,
      kind: test.analytes[0] && test.analytes[0].text ? "imaging" : "sample", claimable: test.claimable,
    };
  }

  static hoursText() {
    return LabV2.HOURS.map((row) => `${LabData.dayText(row.days)} ${row.open}–${row.close}`).join("; ");
  }

  /** :return: The public catalogue: lab info and hours, every test. */
  static catalog(dataSource) {
    return {
      ok: true,
      lab: {...LabV2.INFO, openingHours: LabV2.HOURS.map((row) => ({...row, days: [...row.days]})), hours: LabV2.hoursText()},
      tests: LabV2.codes().map(LabV2.testView),
      needs: [...LabV2.NEEDS],
      bookingWindowDays: LabV2.WINDOW_DAYS,
      dataSource,
    };
  }

  /**
   * Tests matching free text ("cholesterol", "x-ray", "LAB-CBC").
   *
   * :return: {ok, query, tests} or a refusal.
   */
  static findTests(query, dataSource) {
    const text = typeof query === "string" ? query.trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (text.length < 2 || text.length > 80) {
      return {ok: false, reason: "Name the test in 2 to 80 characters, such as \"cholesterol\" or \"chest x-ray\".", field: "q"};
    }
    const words = text.split(/[^a-z0-9-]+/).filter((word) => word.length >= 3 && !["test", "the", "for", "and", "check", "level"].includes(word));
    const scored = LabV2.codes().map((code) => {
      const name = LabData.TESTS[code].name.toLowerCase();
      let score = text === code.toLowerCase() ? 10 : 0;
      for (const term of [name, ...LabV2.ALIASES[code]]) {
        if (text.includes(term)) {
          score += 3;
        } else if (words.some((word) => term.split(/[ ()]+/).includes(word) || (word.length >= 4 && term.includes(word)))) {
          score += 1;
        }
      }
      return {code, score};
    }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
    return {ok: true, query: text, tests: scored.map((row) => LabV2.testView(row.code)), lab: {...LabV2.INFO, hours: LabV2.hoursText()}, dataSource};
  }

  /** A small stable hash of text, for the seeded "already booked" slots. */
  static hash(text) {
    let h = 2166136261;
    for (const char of text) {
      h ^= char.charCodeAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  static minutes(time) {
    return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  }

  static clock(minutes) {
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }

  /**
   * Every slot from today for `days` days: about one in four is already taken by patients
   * outside the demo.
   *
   * :param today: YYYY-MM-DD.
   * :return: A list of {id, startsAt, minutes, status}.
   */
  static generate(today, days = LabV2.WINDOW_DAYS) {
    const slots = [];
    for (let offset = 0; offset < days; offset += 1) {
      const date = LabRules.addDays(today, offset);
      const row = LabV2.HOURS.find((hours) => hours.days.includes(LabRules.weekday(date)));
      if (!row) {
        continue;
      }
      for (let m = LabV2.minutes(row.open); m + LabV2.SLOT_MINUTES <= LabV2.minutes(row.close); m += LabV2.SLOT_MINUTES) {
        const time = LabV2.clock(m);
        const id = `CPS-${date}-${time.replace(":", "")}`;
        slots.push({id, startsAt: `${date}T${time}:00.000Z`, minutes: LabV2.SLOT_MINUTES, status: LabV2.hash(id) % 4 === 0 ? "booked" : "open"});
      }
    }
    return slots;
  }

  /** :return: A slot as callers see it. */
  static slotView(slot) {
    return {slotId: slot.id, date: slot.startsAt.slice(0, 10), time: slot.startsAt.slice(11, 16), minutes: slot.minutes, where: `${LabV2.INFO.site}, ${LabV2.INFO.address}`};
  }

  /** :return: "now" in the slots' clock (local wall time as UTC text). */
  static nowKey(date = LabRules.now()) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00.000Z`;
  }

  /**
   * :param tests: Undefined, a code, or a list of codes.
   * :return: {ok, codes, fasting} or a refusal.
   */
  static testFilter(tests) {
    const codes = tests === undefined || tests === null || tests === "" ? [] : Array.isArray(tests) ? tests : String(tests).split(",").map((code) => code.trim()).filter(Boolean);
    if (codes.length > 4 || codes.some((code) => !Object.hasOwn(LabData.TESTS, code)) || new Set(codes).size !== codes.length) {
      return {ok: false, reason: `test is up to 4 different codes from: ${LabV2.codes().join(", ")}.`, field: "test"};
    }
    return {ok: true, codes, fasting: codes.some((code) => Boolean(LabData.TESTS[code].fastingHours))};
  }

  /** :return: True when the slot suits the tests (fasting tests only early). */
  static fits(slot, fasting) {
    return !fasting || slot.startsAt.slice(11, 16) <= LabData.FASTING_LATEST_START;
  }

  /**
   * :param date: Anything.
   * :param today: YYYY-MM-DD.
   * :return: null when the date is in the booking window, else a refusal.
   */
  static checkDate(date, today) {
    const last = LabRules.addDays(today, LabV2.WINDOW_DAYS - 1);
    if (!LabRules.isDate(date)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD.", field: "date"};
    }
    if (date < today || date > last) {
      return {ok: false, reason: `Visits can be booked from today (${today}) up to ${last}.`, field: "date"};
    }
    return null;
  }

  static fastingNote(filter) {
    return filter.fasting ? `A fasting test: only visits starting by ${LabData.FASTING_LATEST_START} are listed.` : "";
  }

  /**
   * The earliest free slots for the tests.
   *
   * :param open: Free slots, sorted, all later than now.
   * :param args: {tests?, count?}.
   */
  static earliest(open, args, dataSource) {
    const filter = LabV2.testFilter(args.tests);
    if (!filter.ok) {
      return filter;
    }
    const count = Number.isInteger(args.count) ? Math.min(Math.max(args.count, 1), 12) : 6;
    const slots = open.filter((slot) => LabV2.fits(slot, filter.fasting)).slice(0, count).map(LabV2.slotView);
    return {ok: true, tests: filter.codes.map(LabV2.testView), slots, note: LabV2.fastingNote(filter), dataSource};
  }

  /** Free slots on one day (args.date), for the tests. */
  static onDate(open, args, dataSource) {
    const filter = LabV2.testFilter(args.tests);
    if (!filter.ok) {
      return filter;
    }
    const slots = open.filter((slot) => slot.startsAt.startsWith(args.date) && LabV2.fits(slot, filter.fasting)).map(LabV2.slotView);
    return {ok: true, date: args.date, slots, count: slots.length, note: slots.length ? LabV2.fastingNote(filter) : "No free visits that day; try another date.", dataSource};
  }

  /** Is a date and time free? If not, the nearest free times that day. */
  static checkTime(open, args, dataSource) {
    if (typeof args.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(args.time)) {
      return {ok: false, reason: "Give the time as HH:MM, such as 08:30.", field: "time"};
    }
    const day = LabV2.onDate(open, args, dataSource);
    if (!day.ok) {
      return day;
    }
    const exact = day.slots.filter((slot) => slot.time === args.time);
    const nearest = day.slots.filter((slot) => slot.time !== args.time)
      .sort((a, b) => Math.abs(LabV2.minutes(a.time) - LabV2.minutes(args.time)) - Math.abs(LabV2.minutes(b.time) - LabV2.minutes(args.time))).slice(0, 4)
      .sort((a, b) => a.time.localeCompare(b.time));
    return {ok: true, date: args.date, time: args.time, free: exact.length > 0, slots: exact, alternatives: exact.length ? [] : nearest, dataSource};
  }

  static rangeText(analyte) {
    if (analyte.low !== null && analyte.high !== null) {
      return `${analyte.low}–${analyte.high} ${analyte.unit}`;
    }
    return analyte.low !== null ? `above ${analyte.low} ${analyte.unit}` : `below ${analyte.high} ${analyte.unit}`;
  }

  /**
   * One test's checked values with units, ranges and H/L flags.
   *
   * :param code: The test code.
   * :param values: {analyteKey: value} (already checked).
   * :return: {code, name, values: [{key, analyte, value, unit, low, high, referenceRange, flag}]}.
   */
  static resultRows(code, values) {
    const test = LabData.TESTS[code];
    return {
      code, name: test.name,
      values: test.analytes.map((analyte) => {
        const value = values[analyte.key];
        if (analyte.text) {
          return {key: analyte.key, analyte: analyte.label, value, unit: null, low: null, high: null, referenceRange: null, flag: null};
        }
        const flag = analyte.low !== null && value < analyte.low ? "L" : analyte.high !== null && value > analyte.high ? "H" : null;
        return {key: analyte.key, analyte: analyte.label, value, unit: analyte.unit, low: analyte.low, high: analyte.high, referenceRange: LabV2.rangeText(analyte), flag};
      }),
    };
  }

  /** :return: A plain-language summary of result rows (never a diagnosis). */
  static summary(results) {
    const numbers = results.flatMap((r) => r.values.filter((v) => v.unit !== null));
    const outside = numbers.filter((v) => v.flag);
    let text;
    if (!numbers.length) {
      text = "The radiologist's report is attached.";
    } else if (!outside.length) {
      text = numbers.length === 1 ? "The value is within the reference range." : `All ${numbers.length} values are within their reference ranges.`;
    } else {
      text = `${outside.length} of ${numbers.length} values outside the reference range: ${outside.map((v) => `${v.analyte} ${v.flag === "H" ? "high" : "low"} (${v.value} ${v.unit})`).join("; ")}.`;
    }
    return `${text} This is not a diagnosis: discuss your results with your doctor.`;
  }
}
