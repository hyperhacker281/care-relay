import { CircleData } from "./circle-data.js";
import { EligibilityRules } from "./eligibility-rules.js";

/**
 * Checks a "become a donor" sign-up. The page runs it before sending, and the circle's
 * server runs it again before saving, so both give the same messages.
 */
export class SignupRules {
  /** The blood group a volunteer picks when they do not know it yet. */
  static UNKNOWN_GROUP = "unknown";

  /** The fields a sign-up may have; anything else is refused. */
  static FIELDS = ["bloodGroup", "area", "birthYear", "lastDonationDate", "availability", "contactMethod", "contact", "consent"];

  /** Longest contact text accepted. */
  static MAX_CONTACT = 120;

  /**
   * Check a sign-up.
   *
   * :param input: The fields, as the form or the server's JSON body gives them.
   * :param today: Today's date.
   * :return: {ok: true, record} with the cleaned fields, or {ok: false, reason, field}.
   */
  static check(input, today = EligibilityRules.today()) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return {ok: false, reason: "Send the sign-up as a JSON object.", field: ""};
    }
    for (const key of Object.keys(input)) {
      if (!SignupRules.FIELDS.includes(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    const groups = [...CircleData.GROUPS, SignupRules.UNKNOWN_GROUP];
    if (!groups.includes(input.bloodGroup)) {
      return {ok: false, reason: "Choose your blood group, or \"Not known yet\".", field: "bloodGroup"};
    }
    if (!Object.hasOwn(CircleData.AREAS, input.area)) {
      return {ok: false, reason: "Choose the area you live in.", field: "area"};
    }
    const birthYear = input.birthYear;
    const year = Number(today.slice(0, 4));
    if (!Number.isInteger(birthYear) || birthYear < year - 120 || birthYear > year) {
      return {ok: false, reason: "Give your year of birth, such as 1990.", field: "birthYear"};
    }
    const age = year - birthYear;
    if (age < EligibilityRules.MIN_AGE) {
      return {ok: false, reason: `You can join the circle from the year you turn ${EligibilityRules.MIN_AGE}.`, field: "birthYear"};
    }
    if (age > EligibilityRules.MAX_AGE) {
      return {ok: false, reason: `This demo circle takes volunteers up to age ${EligibilityRules.MAX_AGE}.`, field: "birthYear"};
    }
    const last = input.lastDonationDate === undefined || input.lastDonationDate === null ? "" : input.lastDonationDate;
    if (typeof last !== "string" || (last.trim() && !EligibilityRules.isDate(last.trim()))) {
      return {ok: false, reason: "Give the date of your last donation as YYYY-MM-DD, or leave it empty.", field: "lastDonationDate"};
    }
    if (last.trim() > today) {
      return {ok: false, reason: "The last donation date is in the future. Check the date.", field: "lastDonationDate"};
    }
    const availability = input.availability;
    if (!Array.isArray(availability) || availability.length === 0 || availability.some((window) => !Object.hasOwn(CircleData.AVAILABILITY, window))) {
      return {ok: false, reason: "Tick at least one time you are usually free.", field: "availability"};
    }
    if (!Object.hasOwn(CircleData.CONTACT_METHODS, input.contactMethod)) {
      return {ok: false, reason: "Choose how the hospital may contact you.", field: "contactMethod"};
    }
    const contact = typeof input.contact === "string" ? input.contact.trim() : "";
    if (!contact || contact.length > SignupRules.MAX_CONTACT) {
      return {ok: false, reason: "Give the phone number or email address to use.", field: "contact"};
    }
    if (input.contactMethod === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
      return {ok: false, reason: "That email address does not look right.", field: "contact"};
    }
    if (input.contactMethod !== "email" && !/^\+?[0-9 ()-]{6,24}$/.test(contact)) {
      return {ok: false, reason: "Give a phone number with digits only, such as +99 555 0123.", field: "contact"};
    }
    if (input.consent !== true) {
      return {ok: false, reason: "Tick the box to agree how we use your contact.", field: "consent"};
    }
    return {
      ok: true,
      record: {
        bloodGroup: input.bloodGroup,
        area: input.area,
        birthYear: birthYear,
        lastDonation: last.trim() || null,
        availability: [...new Set(availability)],
        contactMethod: input.contactMethod,
        contact: contact,
      },
    };
  }
}
