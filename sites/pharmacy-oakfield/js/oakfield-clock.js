import { OakfieldFormulary } from "./oakfield-formulary.js";

/**
 * The pharmacy's clock: today's date and the time in Oakfield's time zone. Tests pin it with
 * OakfieldClock.fixed before the page loads, so tests with fixed dates pass on any day.
 */
export class OakfieldClock {
  /** An ISO date-time to use as "now", or null for the real time. */
  static fixed = null;

  static WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  static MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  /**
   * :return: The current instant.
   */
  static now() {
    return OakfieldClock.fixed ? new Date(OakfieldClock.fixed) : new Date();
  }

  /**
   * Read an instant as the shop's local date and time.
   *
   * :param instant: A Date.
   * :return: {date: "YYYY-MM-DD", time: "HH:MM", minutes since midnight}.
   */
  static local(instant) {
    const parts = {};
    const format = new Intl.DateTimeFormat("en-GB", {
      timeZone: OakfieldFormulary.TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    for (const part of format.formatToParts(instant)) {
      parts[part.type] = part.value;
    }
    const time = `${parts.hour}:${parts.minute}`;
    return {
      date: `${parts.year}-${parts.month}-${parts.day}`,
      time: time,
      minutes: OakfieldClock.minutes(time),
    };
  }

  /**
   * :return: Today's date in the shop, "YYYY-MM-DD".
   */
  static today() {
    return OakfieldClock.local(OakfieldClock.now()).date;
  }

  /**
   * :param time: "HH:MM".
   * :return: Minutes since midnight.
   */
  static minutes(time) {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  }

  /**
   * :param date: "YYYY-MM-DD".
   * :param days: Days to add, may be negative.
   * :return: The new date, "YYYY-MM-DD".
   */
  static addDays(date, days) {
    const value = new Date(`${date}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  }

  /**
   * :param from: "YYYY-MM-DD".
   * :param to: "YYYY-MM-DD".
   * :return: Whole days from one date to the other.
   */
  static daysBetween(from, to) {
    return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
  }

  /**
   * :param date: "YYYY-MM-DD".
   * :return: 0 for Sunday to 6 for Saturday.
   */
  static weekday(date) {
    return new Date(`${date}T12:00:00Z`).getUTCDay();
  }

  /**
   * Say whether a string is a real calendar date.
   *
   * :param date: The string.
   * :return: True for a valid "YYYY-MM-DD".
   */
  static isDate(date) {
    return typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && !Number.isNaN(Date.parse(`${date}T12:00:00Z`))
      && new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date;
  }

  /**
   * :param date: "YYYY-MM-DD".
   * :return: A readable date, such as "Thu 26 Nov 2026".
   */
  static dateLabel(date) {
    const [year, month, day] = date.split("-").map(Number);
    return `${OakfieldClock.WEEKDAYS[OakfieldClock.weekday(date)]} ${day} ${OakfieldClock.MONTHS[month - 1]} ${year}`;
  }
}
