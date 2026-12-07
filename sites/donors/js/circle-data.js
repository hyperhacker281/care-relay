/**
 * The Alderbrook Donor Circle's fixed facts and vocabularies. The page, the action bridge
 * and the circle's own server (server/) all import this module, so they share one list
 * of groups, areas and session places.
 *
 * Nothing here is about a person: volunteers live only in the circle's own database.
 */
export class CircleData {
  /** ABO/RhD blood groups, in the order the board shows them. */
  static GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"];

  /** The districts of Alderbrook that volunteers live in, by id. */
  static AREAS = {
    "old-town": "Old Town",
    "riverside": "Riverside",
    "northgate": "Northgate",
    "millbrook": "Millbrook",
    "eastfield": "Eastfield",
    "harbour": "Harbour",
  };

  /** When a volunteer is usually free to give blood, by id. */
  static AVAILABILITY = {
    "weekday-mornings": "Weekday mornings",
    "weekday-evenings": "Weekday evenings",
    "weekends": "Weekends",
    "short-notice": "At short notice (same day)",
  };

  /** How a volunteer wants to be reached once they accept a call, by id. */
  static CONTACT_METHODS = {
    "phone": "Phone call",
    "text": "Text message",
    "email": "Email",
  };

  /** How urgent a hospital's call for donors is, by id. */
  static URGENCY = {
    "routine": "Routine",
    "urgent": "Urgent",
    "emergency": "Emergency",
  };

  /**
   * The donation sessions the circle runs with the Alderbrook Blood Centre, as a weekly
   * pattern. weekday: 0 = Sunday. The server keeps the dated sessions in its own table and
   * tops them up from this pattern; the page's demo fallback reads it directly.
   */
  static SESSION_SERIES = [
    {key: "centre-tue", weekday: 2, start: "15:00", end: "19:30", place: "Alderbrook Blood Centre, 14 Infirmary Lane", area: "old-town", slots: 24},
    {key: "riverside-thu", weekday: 4, start: "13:00", end: "18:00", place: "Riverside Community Hall, Wharf Road", area: "riverside", slots: 18},
    {key: "northgate-sat", weekday: 6, start: "09:30", end: "13:30", place: "Northgate Library, Meeting Room 2", area: "northgate", slots: 16},
    {key: "eastfield-sat-alt", weekday: 6, start: "10:00", end: "14:00", place: "Eastfield Sports Centre, Studio B", area: "eastfield", slots: 20, everyOtherWeek: true},
  ];

  /** How many days ahead the session list reaches. */
  static SESSION_DAYS_AHEAD = 28;

  /** The circle's own facts, shown on the page and read by the assistant. */
  static FACTS = {
    demo: "This is a fictional demo site. Every volunteer, request and number is made up. Not medical advice.",
    about: "A volunteer network of Alderbrook neighbours who give whole blood when the hospital or the blood centre is short of a group. We are not a blood bank: blood is taken and tested by the Alderbrook Blood Centre.",
    howCallsWork: "When Alderbrook General Hospital needs donors of a group, it sends the circle a signed call. We invite the volunteers who can give now. Each volunteer answers yes or no on the My invitations page. Only when a volunteer says yes do we pass their chosen contact to the hospital that asked, and to nobody else.",
    privacy: "Volunteers are known here by a code such as DC-4F7. The board shows only counts. Contact details are never shown on this site, never given to the assistant, and released only to the requesting hospital after the volunteer says yes.",
    joining: "Anyone aged 18 to 65 who weighs at least 50 kg can join. Sign in with CareID at the patient hub and say you want to give; you get a volunteer code and a private manage code. Keep the manage code: you need it to answer invitations.",
    contact: "circle@alderbrook-donors.example (demo address, not monitored)",
  };

  /** Pages the assistant can send visitors to. */
  static LINKS = {
    joinForm: "https://carerelay-donors.vercel.app/#join",
    myInvitations: "https://carerelay-donors.vercel.app/volunteer.html",
    bloodCentre: "https://carerelay-bloodbank.vercel.app/",
    careRegistry: "https://carerelay-registry.vercel.app/",
  };
}
