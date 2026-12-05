import { EligibilityRules } from "../../js/eligibility-rules.js";

/**
 * The circle's demo volunteers: 40 pseudonymous neighbours across every group and area.
 * Their contacts are made up (the 555 range and example.org) and stay in the database.
 *
 * Each row: [code, blood group, area, birth year, last donation, deferred until,
 * availability, contact method].
 * - last donation: days before the seeding day, or null when they never gave.
 * - deferred until: the fixed last day of a temporary deferral, or null.
 *
 * Today's board from this seed: 24 eligible, among them only 2 AB- (DC-7XA, DC-Q5D) and
 * 3 O- (DC-4F7, DC-9KQ, DC-T2M). The AB- and O- volunteers who cannot give are held back
 * by an age over 65 or a deferral that runs well into 2027, so that story holds for weeks.
 *
 * Demo manage code of a seeded volunteer: "DEMO-" and the three characters after "DC-",
 * such as DEMO-4F7 for DC-4F7 (listed in the README, like the registry's demo logins).
 */
export const SEED_VOLUNTEERS = [
  // O-: 3 eligible of 6.
  ["DC-4F7", "O-", "old-town", 1986, 140, null, ["weekday-evenings", "short-notice"], "phone"],
  ["DC-9KQ", "O-", "riverside", 1979, 210, null, ["weekends"], "text"],
  ["DC-T2M", "O-", "harbour", 1993, null, null, ["weekday-mornings", "weekends"], "email"],
  ["DC-H8P", "O-", "northgate", 1990, 300, "2027-05-31", ["weekends"], "phone"],
  ["DC-W3C", "O-", "millbrook", 1958, 400, null, ["weekday-mornings"], "phone"],
  ["DC-R6N", "O-", "eastfield", 1984, 180, "2027-03-15", ["weekday-evenings"], "text"],
  // AB-: 2 eligible of 4.
  ["DC-7XA", "AB-", "millbrook", 1988, 95, null, ["weekday-evenings", "weekends", "short-notice"], "phone"],
  ["DC-Q5D", "AB-", "northgate", 1975, null, null, ["weekends"], "email"],
  ["DC-M2J", "AB-", "riverside", 1991, 120, "2027-04-30", ["weekday-mornings"], "text"],
  ["DC-Z9E", "AB-", "old-town", 1957, 365, null, ["weekday-mornings"], "phone"],
  // O+: 6 eligible of 9.
  ["DC-2BH", "O+", "old-town", 1995, 70, null, ["weekday-evenings"], "text"],
  ["DC-K4R", "O+", "riverside", 1982, null, null, ["weekends"], "email"],
  ["DC-P7S", "O+", "northgate", 1999, 160, null, ["short-notice"], "phone"],
  ["DC-V3G", "O+", "eastfield", 1971, 250, null, ["weekday-mornings"], "phone"],
  ["DC-E6Y", "O+", "harbour", 1987, 88, null, ["weekends", "weekday-evenings"], "text"],
  ["DC-N8U", "O+", "millbrook", 2001, null, null, ["weekday-evenings"], "email"],
  ["DC-C5F", "O+", "old-town", 1980, 10, null, ["weekends"], "phone"],
  ["DC-J2W", "O+", "eastfield", 1992, 30, null, ["weekday-mornings"], "text"],
  ["DC-X9T", "O+", "harbour", 1977, 50, null, ["short-notice"], "phone"],
  // A+: 5 eligible of 8.
  ["DC-A3K", "A+", "riverside", 1985, 120, null, ["weekends"], "email"],
  ["DC-G7M", "A+", "northgate", 1994, null, null, ["weekday-evenings"], "text"],
  ["DC-U4P", "A+", "millbrook", 1969, 200, null, ["weekday-mornings"], "phone"],
  ["DC-Y6B", "A+", "harbour", 1990, 75, null, ["weekends", "short-notice"], "phone"],
  ["DC-F2N", "A+", "old-town", 1983, 330, null, ["weekday-evenings"], "email"],
  ["DC-S8D", "A+", "eastfield", 1996, 5, null, ["weekends"], "text"],
  ["DC-B9H", "A+", "riverside", 1978, 40, null, ["weekday-mornings"], "phone"],
  ["DC-L3Q", "A+", "northgate", 1989, 150, "2027-01-20", ["weekends"], "email"],
  // A-: 2 eligible of 4.
  ["DC-D5V", "A-", "eastfield", 1981, 100, null, ["weekday-evenings"], "phone"],
  ["DC-H3X", "A-", "harbour", 1997, null, null, ["weekends"], "text"],
  ["DC-P4A", "A-", "millbrook", 1988, 20, null, ["weekday-mornings"], "email"],
  ["DC-R8G", "A-", "old-town", 1959, 500, null, ["weekday-mornings"], "phone"],
  // B+: 3 eligible of 4.
  ["DC-Q2Y", "B+", "riverside", 1993, 180, null, ["short-notice"], "phone"],
  ["DC-W6E", "B+", "northgate", 1976, null, null, ["weekends"], "email"],
  ["DC-K7C", "B+", "harbour", 2000, 65, null, ["weekday-evenings"], "text"],
  ["DC-N3S", "B+", "eastfield", 1986, 15, null, ["weekends"], "phone"],
  // B-: 2 eligible of 3.
  ["DC-T5J", "B-", "old-town", 1984, 90, null, ["weekday-evenings"], "phone"],
  ["DC-G9R", "B-", "millbrook", 1991, null, null, ["weekends", "short-notice"], "text"],
  ["DC-V2K", "B-", "riverside", 1973, 45, null, ["weekday-mornings"], "email"],
  // AB+: 1 eligible of 2.
  ["DC-E4M", "AB+", "northgate", 1995, 130, null, ["weekends"], "email"],
  ["DC-U8W", "AB+", "harbour", 1980, 25, null, ["weekday-evenings"], "phone"],
];

/**
 * The seed rows as volunteer records, with dates worked out from the seeding day.
 *
 * :param today: The seeding day, "YYYY-MM-DD".
 * :return: A list of records with id, bloodGroup, area, birthYear, lastDonation,
 *   deferredUntil, availability, contactMethod, contact and manageCode (plain, to hash).
 */
export function seedVolunteers(today) {
  return SEED_VOLUNTEERS.map(([id, group, area, birthYear, daysAgo, deferredUntil, availability, method], index) => {
    const number = String(100 + index).padStart(3, "0");
    return {
      id: id,
      bloodGroup: group,
      area: area,
      birthYear: birthYear,
      lastDonation: daysAgo === null ? null : EligibilityRules.addDays(today, -daysAgo),
      deferredUntil: deferredUntil,
      availability: availability,
      contactMethod: method,
      contact: method === "email" ? `${id.toLowerCase()}@example.org` : `+99 555 0${number}`,
      manageCode: `DEMO-${id.slice(3)}`,
    };
  });
}
