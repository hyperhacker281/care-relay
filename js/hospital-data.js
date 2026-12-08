/**
 * Alderbrook General Hospital's fixed data: departments, wards and their beds when the
 * demo starts, specialists and their clinic days, amenities, accepted insurers, the
 * shared service codes and the hospital's facts.
 *
 * The page, the action bridge and the hospital's own server (server/) all read this one
 * module, so the seed, the labels and the rules agree. Everything here is a fictional
 * demo and nothing is medical advice.
 */
export class HospitalData {
  /** The hospital's own name. */
  static NAME = "Alderbrook General Hospital";

  /** The demo staff code the staff sign-in card shows. The server's STAFF_CODE matches it. */
  static DEMO_STAFF_CODE = "front-desk-demo";

  /** The time zone the hospital's clock and clinic dates use. */
  static TIME_ZONE = "Europe/London";

  /** Departments, in the order the page lists them. Emergency has no booked clinics. */
  static DEPARTMENTS = [
    {id: "emergency", name: "Emergency", location: "Ground floor, east entrance", bookable: false, about: "Open 24 hours for serious illness and injury. Patients are seen by clinical priority, not arrival time."},
    {id: "cardiology", name: "Cardiology", location: "Level 2, Heart Centre", bookable: true, about: "Heart clinics, ECG, echocardiography and rhythm monitoring."},
    {id: "orthopaedics", name: "Orthopaedics", location: "Level 1, Clinic B", bookable: true, about: "Bones, joints and fractures, with physiotherapy next door."},
    {id: "maternity", name: "Maternity", location: "Level 3, Willow Wing", bookable: true, about: "Antenatal clinics, scans, birth centre and postnatal care."},
    {id: "paediatrics", name: "Paediatrics", location: "Level 3, Robin Wing", bookable: true, about: "Clinics and a ward for children and young people up to 16."},
    {id: "radiology", name: "Radiology", location: "Lower ground floor", bookable: true, about: "X-ray, ultrasound, CT and MRI appointments."},
    {id: "oncology", name: "Oncology", location: "Level 4, Cedar Unit", bookable: true, about: "Cancer clinics, day treatment and specialist nurses."},
  ];

  /** Bed types, in the order the beds board lists them. */
  static BED_TYPES = {
    general: "General",
    maternity: "Maternity",
    paediatric: "Paediatric",
    icu: "Intensive care (ICU)",
    isolation: "Isolation",
  };

  /** Wards and their beds when the demo starts. "free" is worked out, never stored. */
  static WARDS = [
    {id: "ash", name: "Ash Ward", type: "general", departmentId: "emergency", total: 32, occupied: 27, cleaning: 2, visiting: "Every day 11:00 to 20:00, two visitors per bed."},
    {id: "birch", name: "Birch Ward", type: "general", departmentId: "orthopaedics", total: 28, occupied: 23, cleaning: 1, visiting: "Every day 14:00 to 20:00, two visitors per bed."},
    {id: "heart", name: "Heart Unit", type: "general", departmentId: "cardiology", total: 20, occupied: 18, cleaning: 0, visiting: "Every day 14:00 to 19:00, two visitors per bed."},
    {id: "willow", name: "Willow Maternity", type: "maternity", departmentId: "maternity", total: 18, occupied: 12, cleaning: 1, visiting: "Birth partner any time. Other visitors 15:00 to 19:00."},
    {id: "robin", name: "Robin Ward", type: "paediatric", departmentId: "paediatrics", total: 16, occupied: 9, cleaning: 1, visiting: "Parents and carers any time. Siblings and others 10:00 to 19:00."},
    {id: "icu", name: "Intensive Care Unit", type: "icu", departmentId: "emergency", total: 12, occupied: 10, cleaning: 0, visiting: "11:00 to 13:00 and 15:00 to 20:00, two visitors, ask the nurse in charge first."},
    {id: "cedar", name: "Cedar Isolation Suite", type: "isolation", departmentId: "oncology", total: 8, occupied: 5, cleaning: 1, visiting: "By arrangement with the nurse in charge, one visitor at a time."},
  ];

  /** The emergency department's wait when the demo starts. */
  static ER_SEED = {waitMinutes: 45, patientsWaiting: 12};

  /** Clinic slot times on each clinic day, and their length in minutes. */
  static SLOT_TIMES = ["09:00", "09:30", "10:00", "10:30", "11:00", "11:30", "14:00", "14:30", "15:00", "15:30"];
  static SLOT_MINUTES = 30;

  /** How many days ahead clinic slots are open for booking. */
  static BOOKING_DAYS = 21;

  /** Weekday names, by JavaScript day number (0 = Sunday). */
  static WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  /** Specialists, their department, languages and clinic days. */
  static SPECIALISTS = [
    {id: "marsh", name: "Dr Helena Marsh", departmentId: "cardiology", languages: ["English", "German"], clinicDays: ["Mon", "Thu"]},
    {id: "nowak", name: "Dr Tomasz Nowak", departmentId: "cardiology", languages: ["English", "Polish"], clinicDays: ["Tue", "Fri"]},
    {id: "raman", name: "Dr Priya Raman", departmentId: "orthopaedics", languages: ["English", "Tamil", "Hindi"], clinicDays: ["Mon", "Wed"]},
    {id: "gallagher", name: "Dr Owen Gallagher", departmentId: "orthopaedics", languages: ["English", "Irish"], clinicDays: ["Thu"]},
    {id: "haddad", name: "Dr Amira Haddad", departmentId: "maternity", languages: ["English", "Arabic", "French"], clinicDays: ["Tue", "Thu"]},
    {id: "ferreira", name: "Dr Lucia Ferreira", departmentId: "maternity", languages: ["English", "Portuguese", "Spanish"], clinicDays: ["Wed", "Fri"]},
    {id: "mensah", name: "Dr Kofi Mensah", departmentId: "paediatrics", languages: ["English", "Twi"], clinicDays: ["Mon", "Wed", "Fri"]},
    {id: "lindqvist", name: "Dr Sofia Lindqvist", departmentId: "paediatrics", languages: ["English", "Swedish"], clinicDays: ["Tue"]},
    {id: "okafor", name: "Dr Daniel Okafor", departmentId: "radiology", languages: ["English", "Yoruba"], clinicDays: ["Mon", "Tue", "Thu"]},
    {id: "chen", name: "Dr Mei Chen", departmentId: "radiology", languages: ["English", "Mandarin"], clinicDays: ["Wed", "Fri"]},
    {id: "bianchi", name: "Dr Rosa Bianchi", departmentId: "oncology", languages: ["English", "Italian"], clinicDays: ["Tue", "Thu"]},
    {id: "mehta", name: "Dr Arjun Mehta", departmentId: "oncology", languages: ["English", "Hindi", "Gujarati"], clinicDays: ["Fri"]},
  ];

  /**
   * Amenities, by key. Parking's free spaces change; the server keeps them in its
   * database. Visiting hours are per ward, in WARDS.
   */
  static AMENITIES = [
    {key: "parking", name: "Parking", summary: "Multi-storey car park P1 by the main entrance. Blue badge holders park free on level 0.", data: {spacesTotal: 420, spacesFree: 63, feePerHourCents: 240, dailyCapCents: 1200}},
    {key: "cafe", name: "Courtyard Café", summary: "Hot meals, sandwiches and drinks in the ground-floor atrium.", data: {hours: "Mon to Fri 07:00 to 20:00, Sat and Sun 08:00 to 18:00"}},
    {key: "chapel", name: "Chapel and quiet room", summary: "A multi-faith chapel and a quiet room on level 1. Chaplains of several faiths can be called through the ward.", data: {hours: "Open 24 hours"}},
    {key: "interpreters", name: "Interpreters", summary: "Free interpreters for patients and families. Ask at main reception or tell the ward team.", data: {hours: "By phone or video 24 hours; in person Mon to Fri 08:00 to 18:00", languages: ["Arabic", "French", "German", "Gujarati", "Hindi", "Italian", "Mandarin", "Polish", "Portuguese", "Romanian", "Sign language", "Spanish", "Tamil", "Ukrainian"]}},
    {key: "wheelchairs", name: "Wheelchair loan", summary: "Free wheelchairs at the main and east entrances. No deposit; return them to any entrance desk.", data: {hours: "Open 24 hours"}},
    {key: "wifi", name: "Free wifi", summary: "Network \"Alderbrook-Guest\", no password, across the whole hospital.", data: {}},
    {key: "pharmacy", name: "On-site pharmacy", summary: "Outpatient pharmacy by the main entrance for hospital prescriptions.", data: {hours: "Mon to Fri 08:30 to 18:00, Sat 09:00 to 13:00, closed Sun"}},
  ];

  /** Insurers whose members can claim hospital bills from their claim basket. */
  static INSURERS = [
    {key: "meridian", name: "Meridian Health Mutual", plans: ["Basic", "Silver", "Gold"], directBilling: true},
  ];

  /** The shared CareRelay service codes the hospital bills, with their prices in cents. */
  static SERVICE_CODES = {
    "SPEC-VISIT": {label: "Specialist outpatient visit", cents: 9000},
    "ER-VISIT": {label: "Emergency department visit", cents: 16000},
    "ADMIT-DAY": {label: "Inpatient day", cents: 42000},
    "ICU-DAY": {label: "Intensive care day", cents: 145000},
  };

  /** Blood components and urgencies the hospital can request. */
  static BLOOD_GROUPS = ["O-", "O+", "A-", "A+", "B-", "B+", "AB-", "AB+"];
  static BLOOD_COMPONENTS = {red_cells: "Red cells", platelets: "Platelets", plasma: "Plasma"};
  static BLOOD_URGENCY = {
    emergency: {label: "Emergency", neededWithinHours: 2},
    urgent: {label: "Urgent", neededWithinHours: 12},
    routine: {label: "Routine", neededWithinHours: 72},
  };

  /** Partner architecture names only: this static demo renders no external partner links. */
  static PARTNERS = [
    {key: "hub", name: "Patient hub", role: "Consent and record-sharing design in the full prototype source."},
    {key: "bloodbank", name: "Alderbrook Blood Centre", role: "A fictional provider in the distributed architecture; not connected here."},
    {key: "donors", name: "Alderbrook Donor Circle", role: "A fictional partner in the full source; no requests leave this demo."},
    {key: "insurer", name: "Meridian Health Mutual", role: "A synthetic insurer fixture used to explain patient-directed claims."},
    {key: "registry", name: "Alderbrook Care Registry", role: "The proposed trust boundary in source; no registry is contacted here."},
  ];

  /** Facts shown by the self-contained provider page. */
  static FACTS = {
    demo: "Synthetic demo · fictional hospital · local browser data only · not medical advice.",
    address: "1 Infirmary Road, Alderbrook (fictional address)",
    phone: "+00 555 020 100 (fictional, not connected)",
    emergency: "This page is not an emergency service. In a real emergency, call your local emergency number. Any urgent symptoms described here are fictional scenario content.",
    booking: "Clinic-time searches are read-only. This demo cannot book an appointment and never asks for your identity or health details.",
    insurance: "Completed visits create simulated bills in this browser's local claim list. No claim, invoice or insurer message is transmitted.",
    visiting: "Fictional visiting hours are shown per ward. In a real emergency or for actual visiting arrangements, contact a real care provider directly.",
  };
}
