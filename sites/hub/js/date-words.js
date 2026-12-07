// Turns the dates and times patients type ("next Friday", "5 Dec", "3pm") into the
// YYYY-MM-DD and HH:MM the providers' slot APIs expect. Day-first for numeric dates.

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Formats a local date as YYYY-MM-DD.
 *
 * :param d: A Date.
 */
function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Builds a real calendar date or null (rejects 31 Feb and the like).
 */
function make(y, m, d) {
  const out = new Date(y, m, d);
  return out.getFullYear() === y && out.getMonth() === m && out.getDate() === d ? out : null;
}

/**
 * Today's date as YYYY-MM-DD with its weekday, for the assistant.
 *
 * :param now: The current Date.
 */
function today(now = new Date()) {
  return `${iso(now)} (${DAYS[now.getDay()][0].toUpperCase()}${DAYS[now.getDay()].slice(1)})`;
}

/**
 * Resolves a date in words or numbers to YYYY-MM-DD, or null when it cannot.
 * A day-and-month without a year that has already passed means next year.
 *
 * :param text: What the patient said, such as "tomorrow", "next fri", "5th December", "05/12".
 * :param now: The current Date.
 */
function parseDate(text, now = new Date()) {
  const t = String(text || "").trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/[,]/g, " ").replace(/\s+/g, " ");
  if (!t) {
    return null;
  }
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const plus = (n) => iso(new Date(base.getFullYear(), base.getMonth(), base.getDate() + n));
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const d = make(+m[1], +m[2] - 1, +m[3]);
    return d ? iso(d) : null;
  }
  if (t === "today") return plus(0);
  if (t === "tomorrow") return plus(1);
  if (/^(the )?day after tomorrow$/.test(t)) return plus(2);
  m = t.match(/^in (\d{1,2}) (day|days|week|weeks)$/);
  if (m) return plus(+m[1] * (m[2].startsWith("week") ? 7 : 1));
  if (t === "next week") return plus(7);
  m = t.match(/^(this |next |on )?([a-z]{3,9})$/);
  if (m) {
    const idx = DAYS.findIndex((d) => d.startsWith(m[2]) && m[2].length >= 3);
    if (idx >= 0) {
      // "friday" / "this friday": the coming one (a week ahead when it is today).
      // "next friday": the one in the week after that.
      const diff = (idx - base.getDay() + 7) % 7 || 7;
      return plus(m[1] === "next " ? diff + 7 : diff);
    }
  }
  // Numeric day-first: 5/12, 05.12.2026, 5-12-26
  m = t.match(/^(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?$/);
  if (m) {
    return withYear(+m[1], +m[2] - 1, m[3], base);
  }
  // 5 dec [2026] or dec 5 [2026], optionally with a weekday in front
  const words = t.replace(new RegExp(`^(${DAYS.join("|")}|${DAYS.map((d) => d.slice(0, 3)).join("|")}) `), "");
  m = words.match(/^(\d{1,2}) ([a-z]{3,9})(?: (\d{2,4}))?$/) || words.match(/^([a-z]{3,9}) (\d{1,2})(?: (\d{2,4}))?$/);
  if (m) {
    const [day, mon] = /^\d/.test(m[1]) ? [+m[1], m[2]] : [+m[2], m[1]];
    const month = MONTHS.indexOf(mon.slice(0, 3));
    if (month >= 0) {
      return withYear(day, month, m[3], base);
    }
  }
  return null;
}

/**
 * Applies an explicit or implied year.
 */
function withYear(day, month, yearText, base) {
  if (yearText) {
    const y = yearText.length === 2 ? 2000 + +yearText : +yearText;
    const d = make(y, month, day);
    return d ? iso(d) : null;
  }
  let d = make(base.getFullYear(), month, day);
  if (d && d < base) {
    d = make(base.getFullYear() + 1, month, day);
  }
  return d ? iso(d) : null;
}

/**
 * Resolves a time such as "3pm", "3:30 pm", "15:00", "9" to HH:MM, or null.
 *
 * :param text: What the patient said.
 */
function parseTime(text) {
  const t = String(text || "").trim().toLowerCase().replace(/\s+/g, "").replace(/\./g, ":");
  if (t === "noon" || t === "midday") return "12:00";
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)?$/);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export const DateWords = {parseDate, parseTime, today, iso};
