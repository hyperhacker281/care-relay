/**
 * The Alderbrook Blood Centre's fixed data: blood groups, components, stock levels,
 * compatibility tables, dispatch times, registered hospitals and the centre's facts.
 *
 * Everything here is a fictional demo. The compatibility tables are the standard
 * ABO/RhD tables used for teaching; the hospital's own laboratory makes the final match.
 */
export class BloodData {
  /** The eight ABO/RhD groups, in the order the page lists them. */
  static GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"];

  /** The components the centre issues, by id. */
  static COMPONENTS = {
    red_cells: "Red cells",
    platelets: "Platelets",
    plasma: "Plasma",
  };

  /** Units in stock when the demo starts, by component and group. */
  static SEED_STOCK = {
    red_cells: {"O-": 4, "O+": 31, "A-": 7, "A+": 26, "B-": 3, "B+": 11, "AB-": 2, "AB+": 6},
    platelets: {"O-": 1, "O+": 6, "A-": 2, "A+": 7, "B-": 0, "B+": 3, "AB-": 1, "AB+": 2},
    plasma: {"O-": 9, "O+": 14, "A-": 6, "A+": 18, "B-": 4, "B+": 8, "AB-": 5, "AB+": 12},
  };

  /** At or below "critical" units a group is critical, at or below "low" it is low. */
  static LEVELS = {
    red_cells: {critical: 5, low: 12},
    platelets: {critical: 1, low: 3},
    plasma: {critical: 4, low: 8},
  };

  /** Readable names for the stock levels. */
  static LEVEL_LABELS = {
    critical: "Critical",
    low: "Low",
    good: "Good",
  };

  /**
   * Red cells each recipient group can receive, best match first (standard ABO/RhD table).
   */
  static RED_CELL_DONORS = {
    "O-": ["O-"],
    "O+": ["O+", "O-"],
    "A-": ["A-", "O-"],
    "A+": ["A+", "A-", "O+", "O-"],
    "B-": ["B-", "O-"],
    "B+": ["B+", "B-", "O+", "O-"],
    "AB-": ["AB-", "A-", "B-", "O-"],
    "AB+": ["AB+", "AB-", "A+", "A-", "B+", "B-", "O+", "O-"],
  };

  /** Plasma each recipient ABO group can receive (RhD does not matter for plasma). */
  static PLASMA_DONOR_ABO = {
    O: ["O", "A", "B", "AB"],
    A: ["A", "AB"],
    B: ["B", "AB"],
    AB: ["AB"],
  };

  /** Dispatch times by urgency. */
  static URGENCY = {
    emergency: {label: "Emergency", dispatch: "Leaves by blue-light courier within 45 minutes."},
    urgent: {label: "Urgent", dispatch: "Leaves by courier within 2 hours."},
    routine: {label: "Routine", dispatch: "Goes on the next scheduled run, daily at 08:00."},
  };

  /** The most units one reservation can hold. */
  static MAX_UNITS = 10;

  /** How long reserved units are held for the hospital. */
  static HOLD = "12 hours from the reservation";

  /** The hospitals registered to reserve units, by id. */
  static HOSPITALS = {
    "alderbrook-general": "Alderbrook General Hospital",
    "st-wren-childrens": "St Wren Children's Hospital",
    "harrow-vale-surgical": "Harrow Vale Surgical Centre",
    "willow-street-clinic": "Willow Street Family Clinic",
  };

  /**
   * Courier routes from the centre to each registered hospital: the road taken and the
   * usual drive in minutes. The page's dispatch planner adds them to the dispatch times.
   */
  static ROUTES = {
    "alderbrook-general": {via: "Weir Lane, Hospital Road", minutes: 12},
    "st-wren-childrens": {via: "Ring road east, Wren Hill", minutes: 25},
    "harrow-vale-surgical": {via: "A41 north, Harrow Vale", minutes: 40},
    "willow-street-clinic": {via: "Weir Lane, Willow Street", minutes: 10},
  };

  /**
   * The staff code that resets the demo data. The server's STAFF_CODE should be set to
   * the same value; in demo mode the browser store checks it.
   */
  static STAFF_DEMO_CODE = "alderbrook-staff-demo";

  /** Facts the page shows and the assistant reads, from this one object. */
  static FACTS = {
    demo: "This is a fictional demo site. Stock, hospitals and reservations are made up, and nothing here is medical advice.",
    address: "14 Weir Lane, Alderbrook",
    phone: "+00 555 014 200 (fictional)",
    issueDesk: "Hospital issue desk: open 24 hours, every day.",
    donorSessions: "Donor sessions: Monday to Saturday, 08:00 to 19:00.",
    whoCanReserve: "Only registered hospitals can reserve units. Patients and families ask their hospital team, who reserve on their behalf.",
    privacy: "Reservations carry the hospital's request reference only. The centre never takes a patient's name.",
    compatibility: "Compatibility follows the standard ABO/RhD tables. The hospital's laboratory makes the final crossmatch before any transfusion.",
    giving: "Donor appointments are not booked on this site. Call the centre to give blood.",
  };
}
