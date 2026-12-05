import test from "node:test";
import assert from "node:assert/strict";
import { DateWords } from "../js/date-words.js";

const now = new Date(2026, 10, 26, 10, 0); // Thu 26 Nov 2026

test("dates patients type resolve to YYYY-MM-DD", () => {
  const cases = {
    "2026-12-03": "2026-12-03", today: "2026-11-26", tomorrow: "2026-11-27", "day after tomorrow": "2026-11-28",
    friday: "2026-11-27", "next friday": "2026-12-04", "this monday": "2026-11-30", thursday: "2026-12-03", "on tue": "2026-12-01",
    "in 3 days": "2026-11-29", "next week": "2026-12-03", "5 dec": "2026-12-05", "5th December": "2026-12-05",
    "December 5": "2026-12-05", "Friday 4th December": "2026-12-04", "05/12": "2026-12-05", "5.12.2026": "2026-12-05",
    "3 jan": "2027-01-03", "20 nov": "2027-11-20", "31/02": null, "someday": null,
  };
  for (const [text, want] of Object.entries(cases)) {
    assert.equal(DateWords.parseDate(text, now), want, text);
  }
});

test("times resolve to HH:MM", () => {
  assert.equal(DateWords.parseTime("3pm"), "15:00");
  assert.equal(DateWords.parseTime("3:30 pm"), "15:30");
  assert.equal(DateWords.parseTime("09:00"), "09:00");
  assert.equal(DateWords.parseTime("12am"), "00:00");
  assert.equal(DateWords.parseTime("noon"), "12:00");
  assert.equal(DateWords.parseTime("25:00"), null);
});
