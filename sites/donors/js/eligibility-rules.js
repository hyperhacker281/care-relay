/**
 * The circle's eligibility rules for whole-blood donation (demo rules, not medical advice).
 * The page's checker, the assistant's check_eligibility action and the circle's server
 * all run these same functions.
 *
 * - Age 18 to 65 (the demo range).
 * - Weight 50 kg or more.
 * - At least 56 days since the last whole-blood donation.
 * - No temporary deferral running (the server keeps deferrals per volunteer).
 *
 * Dates are calendar days in "YYYY-MM-DD" form, in UTC.
 */
export class EligibilityRules {
  static MIN_AGE = 18;
  static MAX_AGE = 65;
  static GAP_DAYS = 56;

  /** Weight brackets the checker asks about, by id. */
  static WEIGHT_BRACKETS = {
    "under_50kg": "Under 50 kg",
    "50kg_or_more": "50 kg or more",
  };

  /** Milliseconds in a day. */
  static DAY_MS = 24 * 60 * 60 * 1000;

  /**
   * The clock. Tests replace it with a fixed time.
   *
   * :return: The current time in milliseconds.
   */
  static now() {
    return Date.now();
  }

  /**
   * Today's date.
   *
   * :return: "YYYY-MM-DD".
   */
  static today() {
    return new Date(EligibilityRules.now()).toISOString().slice(0, 10);
  }

  /**
   * Say whether a string is a real calendar date in "YYYY-MM-DD" form.
   *
   * :param value: The string.
   * :return: True for a real date.
   */
  static isDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  /**
   * Add days to a date.
   *
   * :param date: "YYYY-MM-DD".
   * :param days: Days to add, may be negative.
   * :return: "YYYY-MM-DD".
   */
  static addDays(date, days) {
    return new Date(Date.parse(`${date}T00:00:00Z`) + days * EligibilityRules.DAY_MS).toISOString().slice(0, 10);
  }

  /**
   * Days from one date to another.
   *
   * :param from: "YYYY-MM-DD".
   * :param to: "YYYY-MM-DD".
   * :return: Whole days, negative when to is earlier.
   */
  static daysBetween(from, to) {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / EligibilityRules.DAY_MS);
  }

  /**
   * Write a date with its weekday, such as "Tue, Nov 24, 2026".
   *
   * :param date: "YYYY-MM-DD".
   * :return: The readable date.
   */
  static readable(date) {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
      weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
    });
  }

  /**
   * Check the answers a visitor gives in the eligibility checker. Stores nothing.
   *
   * :param answers: age (whole years), lastDonationDate ("YYYY-MM-DD", or empty or
   *   missing when they never gave blood) and weightBracket (a WEIGHT_BRACKETS id).
   * :param today: Today's date, "YYYY-MM-DD".
   * :return: {ok: true, eligible, reasons, nextEligibleDate, nextEligibleDay, today,
   *   todayDay, note} or {ok: false, reason, field} when an answer cannot be used.
   */
  static check(answers, today = EligibilityRules.today()) {
    const age = answers.age;
    if (!Number.isInteger(age) || age < 0 || age > 120) {
      return {ok: false, reason: "Give your age in whole years.", field: "age"};
    }
    if (!Object.hasOwn(EligibilityRules.WEIGHT_BRACKETS, answers.weightBracket)) {
      return {ok: false, reason: "Choose a weight bracket: under 50 kg, or 50 kg or more.", field: "weightBracket"};
    }
    const last = answers.lastDonationDate ? String(answers.lastDonationDate).trim() : "";
    if (last && !EligibilityRules.isDate(last)) {
      return {ok: false, reason: "Give the date of your last donation as YYYY-MM-DD, or leave it empty if you have never given blood.", field: "lastDonationDate"};
    }
    if (last && last > today) {
      return {ok: false, reason: "The last donation date is in the future. Check the date.", field: "lastDonationDate"};
    }
    const reasons = [];
    // When the only thing in the way is the gap since the last donation, the next date
    // is known. Age and weight give no date.
    let nextEligibleDate = today;
    let dateKnown = true;
    if (age < EligibilityRules.MIN_AGE) {
      reasons.push(`You can give blood from age ${EligibilityRules.MIN_AGE}.`);
      dateKnown = false;
    }
    if (age > EligibilityRules.MAX_AGE) {
      reasons.push(`This demo circle takes donors up to age ${EligibilityRules.MAX_AGE}. The blood centre can advise older regular donors.`);
      dateKnown = false;
    }
    if (answers.weightBracket === "under_50kg") {
      reasons.push("Donors need to weigh at least 50 kg.");
      dateKnown = false;
    }
    if (last) {
      const gap = EligibilityRules.daysBetween(last, today);
      if (gap < EligibilityRules.GAP_DAYS) {
        const next = EligibilityRules.addDays(last, EligibilityRules.GAP_DAYS);
        reasons.push(`Leave ${EligibilityRules.GAP_DAYS} days between whole-blood donations: ${gap} days have passed.`);
        if (next > nextEligibleDate) {
          nextEligibleDate = next;
        }
      }
    }
    const eligible = reasons.length === 0;
    return {
      ok: true,
      eligible: eligible,
      reasons: reasons,
      nextEligibleDate: dateKnown ? nextEligibleDate : null,
      nextEligibleDay: dateKnown ? EligibilityRules.readable(nextEligibleDate) : null,
      today: today,
      todayDay: EligibilityRules.readable(today),
      note: "A quick guide from the circle's demo rules, not medical advice. The blood centre's nurse checks every donor on the day. Nothing you entered was stored.",
    };
  }

  /**
   * Say whether a registered volunteer can give blood today.
   *
   * :param volunteer: birthYear, lastDonation ("YYYY-MM-DD" or null) and deferredUntil
   *   ("YYYY-MM-DD" or null: the last day of a temporary deferral).
   * :param today: Today's date.
   * :return: {eligible, nextEligibleDate (null when not known), reason}.
   */
  static volunteerStatus(volunteer, today = EligibilityRules.today()) {
    // Only the birth year is kept, so the age is the age reached this year.
    const age = Number(today.slice(0, 4)) - volunteer.birthYear;
    if (age < EligibilityRules.MIN_AGE || age > EligibilityRules.MAX_AGE) {
      return {eligible: false, nextEligibleDate: null, reason: "age"};
    }
    let next = today;
    let reason = "";
    if (volunteer.lastDonation) {
      const after = EligibilityRules.addDays(volunteer.lastDonation, EligibilityRules.GAP_DAYS);
      if (after > next) {
        next = after;
        reason = "recent-donation";
      }
    }
    if (volunteer.deferredUntil && volunteer.deferredUntil >= today) {
      const after = EligibilityRules.addDays(volunteer.deferredUntil, 1);
      if (after > next) {
        next = after;
        reason = "deferral";
      }
    }
    return {eligible: next === today, nextEligibleDate: next, reason: reason};
  }
}
