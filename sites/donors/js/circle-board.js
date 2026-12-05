import { CircleData } from "./circle-data.js";
import { EligibilityRules } from "./eligibility-rules.js";

/**
 * Builds the public views of the circle: the "donors ready now" board (counts only) and
 * the dated session list. The server builds them from its database; the page's demo
 * fallback builds the session list from the weekly pattern.
 */
export class CircleBoard {
  /**
   * An empty board: zero for every group, and for every group in every area.
   *
   * :return: {byGroup, byArea, total}.
   */
  static empty() {
    const zeros = () => Object.fromEntries(CircleData.GROUPS.map((group) => [group, 0]));
    return {
      byGroup: zeros(),
      byArea: Object.fromEntries(Object.keys(CircleData.AREAS).map((area) => [area, zeros()])),
      total: 0,
    };
  }

  /**
   * Count the volunteers who can give blood today, by group and by area. Only counts
   * leave this function: no volunteer code, date or contact.
   *
   * :param volunteers: Volunteers with bloodGroup, area, birthYear, lastDonation and
   *   deferredUntil.
   * :param today: Today's date.
   * :return: {byGroup, byArea, total}.
   */
  static count(volunteers, today) {
    const board = CircleBoard.empty();
    for (const volunteer of volunteers) {
      if (!CircleData.GROUPS.includes(volunteer.bloodGroup) || !board.byArea[volunteer.area]) {
        continue;
      }
      if (EligibilityRules.volunteerStatus(volunteer, today).eligible) {
        board.byGroup[volunteer.bloodGroup] += 1;
        board.byArea[volunteer.area][volunteer.bloodGroup] += 1;
        board.total += 1;
      }
    }
    return board;
  }

  /**
   * The dated sessions from today for the next SESSION_DAYS_AHEAD days, from the weekly
   * pattern. The server stores these rows; the page's fallback shows them directly.
   *
   * :param today: Today's date.
   * :return: A list of {id, date, start, end, place, area, slots}, by date and time.
   */
  static plannedSessions(today) {
    const sessions = [];
    for (let offset = 0; offset < CircleData.SESSION_DAYS_AHEAD; offset += 1) {
      const date = EligibilityRules.addDays(today, offset);
      const dayNumber = Math.floor(Date.parse(`${date}T00:00:00Z`) / EligibilityRules.DAY_MS);
      const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      // Day 0 (1970-01-01) was a Thursday, so dayNumber + 3 counts weeks from a Monday.
      const evenWeek = Math.floor((dayNumber + 3) / 7) % 2 === 0;
      for (const series of CircleData.SESSION_SERIES) {
        if (series.weekday === weekday && (!series.everyOtherWeek || evenWeek)) {
          sessions.push({
            id: `${date}-${series.key}`,
            date: date,
            start: series.start,
            end: series.end,
            place: series.place,
            area: series.area,
            slots: series.slots,
          });
        }
      }
    }
    return CircleBoard.sortSessions(sessions);
  }

  /**
   * Sort sessions by date, then start time.
   *
   * :param sessions: The sessions.
   * :return: The same list, sorted.
   */
  static sortSessions(sessions) {
    return sessions.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  }

  /**
   * Describe sessions for readers: each date also with its weekday, and the area's name.
   *
   * :param sessions: Sessions with date, start, end, place, area, slots and slotsLeft.
   * :return: The sessions with day and areaName added.
   */
  static describeSessions(sessions) {
    return sessions.map((session) => ({
      ...session,
      day: EligibilityRules.readable(session.date),
      areaName: CircleData.AREAS[session.area] || session.area,
    }));
  }
}
