/**
 * The Willow Street Family Clinic's own facts and seed records. Everything here is
 * fictional. The page, the action bridge and the clinic's server (server/) import this
 * one module, so they all describe the same clinic.
 *
 * Patient records (visits, prescriptions, lab orders, repeat requests) are seed data for
 * the clinic's own database and for the in-browser demo fallback. The page never shows
 * them to visitors, and the assistant's actions never read them: patients see their own
 * records in the CareRelay patient hub, signed in with CareID.
 */
export class ClinicData {
  /** The clinic's site key in the CareRelay network contract. */
  static SITE_KEY = "clinic";

  static FACTS = {
    name: "Willow Street Family Clinic",
    kind: "Family doctors (GP practice) for all ages",
    address: "14 Willow Street, Alderbrook",
    phone: "Alderbrook 482 300",
    phoneHours: "The phone line opens at 08:00 on weekdays. Call then for a same-day appointment.",
    demo: "This is a fictional demo site. Nothing here is medical advice.",
    privacy: "Your records stay with the clinic. You see your own visits, prescriptions and test orders in your CareRelay patient hub after signing in with CareID. Nobody on this website, and not the assistant, can see them.",
    emergency: "In an emergency, call the emergency number or go to the Emergency Department at Alderbrook General Hospital. Do not wait for an appointment.",
  };

  /** Opening hours, Monday first. */
  static OPENING_HOURS = [
    {day: "Monday", hours: "08:00–18:30"},
    {day: "Tuesday", hours: "08:00–18:30"},
    {day: "Wednesday", hours: "08:00–18:30"},
    {day: "Thursday", hours: "08:00–18:30"},
    {day: "Friday", hours: "08:00–18:30"},
    {day: "Saturday", hours: "09:00–12:00, nurse clinic only"},
    {day: "Sunday", hours: "Closed"},
  ];

  /** Where to go when the clinic is closed. */
  static AFTER_HOURS = [
    {
      need: "Advice about a medicine, or you ran out of a regular medicine",
      where: "Oakfield 24h Pharmacy is open all night and can make an emergency supply of a regular medicine.",
      partner: "pharmacy-oakfield",
    },
    {
      need: "A serious illness or injury that cannot wait",
      where: "The Emergency Department at Alderbrook General Hospital is open 24 hours. In an emergency, call the emergency number.",
      partner: "hospital",
    },
    {
      need: "Anything that can wait until the clinic opens",
      where: "Call at 08:00 on a weekday for a same-day appointment, or book online from tomorrow in your CareRelay patient hub.",
      partner: "hub",
    },
  ];

  /**
   * Other CareRelay sites the clinic works with, by site key: their page and what the
   * clinic sends them or asks them.
   */
  static PARTNERS = {
    "pharmacy-linden": {name: "Linden Pharmacy", url: "https://carerelay-pharmacy-linden.vercel.app/", role: "Small independent pharmacy: compounding and medicine counselling. Can receive our prescriptions."},
    "pharmacy-harbour": {name: "Harbourside Chemist", url: "https://carerelay-pharmacy-harbour.vercel.app/", role: "Larger pharmacy with home delivery and click and collect. Can receive our prescriptions."},
    "pharmacy-oakfield": {name: "Oakfield 24h Pharmacy", url: "https://carerelay-pharmacy-oakfield.vercel.app/", role: "Open all night, emergency supply of regular medicines. Can receive our prescriptions."},
    "lab": {name: "Clearpath Diagnostics", url: "https://carerelay-lab.vercel.app/", role: "Takes the blood tests and X-rays our doctors order. Tells you how to prepare and when to come."},
    "hospital": {name: "Alderbrook General Hospital", url: "https://carerelay-hospital.vercel.app/", role: "Emergency Department open 24 hours; specialist referrals."},
    "registry": {name: "Alderbrook Care Registry", url: "https://carerelay-registry.vercel.app/", role: "Checks that a provider is verified, and runs CareID sign-in for patients."},
    "hub": {name: "CareRelay patient hub", url: "https://carerelay-hub.vercel.app/", role: "Where patients sign in with CareID to book, see their records and choose a pharmacy for a prescription."},
  };

  /** The pharmacies a patient may send a prescription to, by site key. */
  static PHARMACIES = ["pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield"];

  static SLOT_TYPES = {
    "in-person": "At the clinic",
    "video": "Video call",
    "phone": "Phone call",
  };

  static REASONS = {
    "check-up": "General check-up",
    "new-problem": "A new illness or symptom",
    "long-term-review": "Review of a long-term condition",
    "medication-review": "Medicine or repeat prescription review",
    "test-results": "Talk about test results",
    "vaccination": "Vaccination",
    "child-health": "Child health check",
    "mental-health": "Mental health and wellbeing",
  };

  /** What the clinic offers. Codes and prices come from the CareRelay service list. */
  static SERVICES = [
    {id: "gp-appointment", name: "Appointment with a GP or nurse practitioner", detail: "30 minutes at the clinic, by video or by phone. Book from tomorrow up to 28 days ahead.", serviceCode: "GP-VISIT", priceEur: 45},
    {id: "long-term-care", name: "Long-term condition reviews", detail: "Diabetes, asthma, blood pressure and cholesterol, with the tests ordered before the review.", serviceCode: "GP-VISIT", priceEur: 45},
    {id: "child-health", name: "Child health and vaccinations", detail: "Checks, growth and the childhood vaccination schedule, with the nurse practitioner or Dr Lindqvist.", serviceCode: "GP-VISIT", priceEur: 45},
    {id: "blood-tests", name: "Blood tests", detail: "Ordered here, taken at Clearpath Diagnostics. Full blood count, cholesterol (lipid profile) or HbA1c.", serviceCode: "LAB-CBC / LAB-LIPID / LAB-HBA1C", priceEur: null},
    {id: "repeat-prescriptions", name: "Repeat prescriptions", detail: "Ask in your patient hub. A doctor checks the request within 2 working days.", serviceCode: null, priceEur: 0},
    {id: "e-prescriptions", name: "Prescriptions sent to your pharmacy", detail: "You choose Linden Pharmacy, Harbourside Chemist or Oakfield 24h Pharmacy in your patient hub, and we send it signed and direct.", serviceCode: null, priceEur: 0},
  ];

  /** Lab tests the clinic orders, by contract service code. */
  static LAB_TESTS = {
    "LAB-CBC": "Full blood count",
    "LAB-LIPID": "Cholesterol (lipid profile)",
    "LAB-HBA1C": "HbA1c (long-term blood sugar)",
    "LAB-XRAY-CHEST": "Chest X-ray",
  };

  /** Contract prices for the services the clinic claims for, in EUR. */
  static CLAIM_PRICES = {"GP-VISIT": 45};

  /**
   * The clinicians. days uses 1 for Monday to 6 for Saturday. sessions gives the times
   * offered on each of those days and how; saturday, when present, replaces it on
   * Saturdays.
   */
  static DOCTORS = [
    {
      id: "dr-okafor",
      name: "Dr Amara Okafor",
      role: "GP",
      languages: ["English", "French", "Igbo"],
      days: [1, 3, 4],
      interests: ["Heart health and cholesterol", "Diabetes care", "Family medicine"],
      speciality: "cardiology-lite",
      bio: "Runs the heart and blood pressure clinic: cholesterol, blood pressure and diabetes reviews, with the tests ordered beforehand.",
      sessions: [
        ["08:30", "in-person"], ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"],
        ["11:00", "video"], ["11:30", "video"],
        ["14:00", "in-person"], ["14:30", "in-person"], ["15:00", "in-person"],
        ["16:00", "phone"], ["16:30", "phone"], ["17:00", "phone"],
      ],
    },
    {
      id: "dr-lindqvist",
      name: "Dr Tomás Lindqvist",
      role: "GP",
      languages: ["English", "Spanish", "Swedish"],
      days: [1, 3, 5],
      interests: ["Children's health", "Asthma", "Sports injuries"],
      speciality: "paediatrics",
      bio: "Looks after babies, children and teenagers: checks, childhood asthma, growth and sports injuries.",
      sessions: [
        ["08:30", "in-person"], ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"],
        ["11:00", "video"], ["11:30", "video"],
        ["14:00", "in-person"], ["14:30", "in-person"], ["15:00", "in-person"], ["15:30", "in-person"],
        ["16:30", "video"],
      ],
    },
    {
      id: "dr-raman",
      name: "Dr Priya Raman",
      role: "GP",
      languages: ["English", "Hindi", "Tamil"],
      days: [2, 3, 4, 5],
      interests: ["Women's health", "Mental health and wellbeing", "Older adults"],
      speciality: "womens-health",
      bio: "Women's health at every age: contraception, periods, pregnancy planning and menopause, plus wellbeing.",
      sessions: [
        ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"], ["11:00", "in-person"],
        ["11:30", "video"],
        ["14:30", "in-person"], ["15:00", "in-person"], ["15:30", "in-person"],
        ["16:30", "phone"], ["17:00", "phone"], ["17:30", "video"],
      ],
    },
    {
      id: "np-dubois",
      name: "Claire Dubois",
      role: "Nurse practitioner",
      languages: ["English", "French"],
      days: [1, 2, 3, 4, 5, 6],
      interests: ["Vaccinations", "Blood pressure checks", "Minor injuries", "Repeat prescription reviews"],
      speciality: "general-practice",
      bio: "Nurse practitioner for vaccinations, minor injuries, blood pressure checks and everyday illnesses.",
      sessions: [
        ["08:30", "in-person"], ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"], ["11:00", "in-person"], ["11:30", "in-person"],
        ["13:30", "phone"], ["14:00", "phone"],
      ],
      saturday: [
        ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"], ["11:00", "in-person"],
      ],
    },
    {
      id: "dr-hale",
      name: "Dr Marcus Hale",
      role: "GP",
      languages: ["English", "German"],
      days: [1, 2, 4, 5],
      interests: ["Everyday illnesses", "Back and joint pain", "Men's health"],
      speciality: "general-practice",
      bio: "Family GP for coughs, fevers, aches and everything in between, and the first stop when you are not sure who to see.",
      sessions: [
        ["08:30", "in-person"], ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "video"],
        ["14:00", "in-person"], ["14:30", "in-person"], ["15:00", "phone"], ["15:30", "phone"],
      ],
    },
    {
      id: "dr-brandt",
      name: "Dr Sofia Brandt",
      role: "GP",
      languages: ["English", "Italian", "Portuguese"],
      days: [2, 4],
      interests: ["Skin conditions", "Mole checks", "Allergic rashes"],
      speciality: "dermatology",
      bio: "GP with a special interest in skin: eczema, acne, psoriasis, rashes and mole checks.",
      sessions: [
        ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"], ["10:30", "in-person"],
        ["11:00", "video"], ["14:00", "in-person"], ["14:30", "in-person"], ["15:00", "in-person"],
      ],
    },
    {
      id: "dr-osei",
      name: "Dr Kwame Osei",
      role: "GP",
      languages: ["English", "Twi", "French"],
      days: [1, 2, 5],
      interests: ["Asthma", "COPD and breathing", "Hay fever and allergies"],
      speciality: "respiratory",
      bio: "Runs the asthma and breathing clinic: inhaler reviews, wheeze, long-lasting coughs and hay fever.",
      sessions: [
        ["08:30", "in-person"], ["09:00", "in-person"], ["09:30", "in-person"], ["10:00", "in-person"],
        ["11:00", "video"], ["14:30", "in-person"], ["15:00", "in-person"], ["16:00", "phone"],
      ],
    },
  ];

  /** The demo staff code, shown openly on the page. The server's STAFF_CODE must match. */
  static DEMO_STAFF_CODE = "alderbrook-staff-demo";

  /** The clinic's registered patients (CareRelay demo patients). */
  static SEED_PATIENTS = [
    {patientId: "CR-1001", name: "Alex Morgan", birthDate: "1984-03-12", guardianId: null, insurerPlan: "Meridian Silver", memberNumber: "MHM-55102"},
    {patientId: "CR-1002", name: "Sam Lee", birthDate: "1991-07-30", guardianId: null, insurerPlan: "Meridian Gold", memberNumber: "MHM-55217"},
    {patientId: "CR-1003", name: "Maria Rossi", birthDate: "1958-11-02", guardianId: null, insurerPlan: "Meridian Basic", memberNumber: "MHM-55388"},
    {patientId: "CR-1004", name: "Jonas Weber", birthDate: "2015-05-21", guardianId: "CR-1003", insurerPlan: "Meridian Gold", memberNumber: "MHM-55401"},
  ];

  static SEED_VISITS = [
    {id: "WS-V-4M2K", patientId: "CR-1001", doctorId: "dr-okafor", date: "2026-11-18", time: "09:30", type: "in-person", reason: "long-term-review", status: "completed", patientNotes: "Cholesterol is a little high. Started atorvastatin. Please have the fasting cholesterol blood test at Clearpath Diagnostics before your review in 6 weeks.", claimsConsent: false, claimCode: null},
    {id: "WS-V-9P7C", patientId: "CR-1004", doctorId: "dr-lindqvist", date: "2026-10-14", time: "15:00", type: "in-person", reason: "child-health", status: "completed", patientNotes: "Asthma check: inhaler technique is good. Keep the reliever inhaler at school.", claimsConsent: false, claimCode: null},
    {id: "WS-V-3H8T", patientId: "CR-1002", doctorId: "np-dubois", date: "2026-11-26", time: "10:00", type: "in-person", reason: "vaccination", status: "booked", patientNotes: "", claimsConsent: true, claimCode: null},
    {id: "WS-V-6R2N", patientId: "CR-1003", doctorId: "dr-raman", date: "2026-12-01", time: "09:00", type: "in-person", reason: "medication-review", status: "booked", patientNotes: "", claimsConsent: true, claimCode: null},
  ];

  static SEED_PRESCRIPTIONS = [
    {
      code: "WS-RX-7F3K", patientId: "CR-1001", prescriberId: "dr-okafor", visitId: "WS-V-4M2K",
      issued: "2026-11-18", validUntil: "2027-02-18", status: "issued", sentTo: null, sentAt: null,
      medicines: [{name: "Atorvastatin", strength: "20 mg", form: "tablets", quantity: 28, dosage: "One tablet, once a day at night for 28 days."}],
    },
    {
      code: "WS-RX-2C9L", patientId: "CR-1003", prescriberId: "dr-raman", visitId: null,
      issued: "2026-10-02", validUntil: "2027-01-02", status: "dispensed", sentTo: "pharmacy-linden", sentAt: "2026-10-02T10:12:00Z",
      medicines: [{name: "Amlodipine", strength: "5 mg", form: "tablets", quantity: 28, dosage: "One tablet, once a day in the morning for 28 days."}],
    },
    {
      code: "WS-RX-5J4V", patientId: "CR-1004", prescriberId: "dr-lindqvist", visitId: "WS-V-9P7C",
      issued: "2026-10-14", validUntil: "2027-01-14", status: "dispensed", sentTo: "pharmacy-harbour", sentAt: "2026-10-14T15:40:00Z",
      medicines: [{name: "Salbutamol", strength: "100 micrograms/dose", form: "inhaler", quantity: 1, dosage: "Two puffs, when needed, at most every 6 hours (no more than 4 times in 24 hours) for 14 days."}],
    },
  ];

  static SEED_LAB_ORDERS = [
    {code: "WS-LAB-3Q8M", patientId: "CR-1001", orderedById: "dr-okafor", visitId: "WS-V-4M2K", tests: ["LAB-LIPID"], clinicalNote: "Fasting lipid profile after starting atorvastatin.", created: "2026-11-18", status: "ordered", sentTo: null, sentAt: null},
  ];

  static SEED_REPEAT_REQUESTS = [
    {id: "WS-RR-6T4P", patientId: "CR-1003", medicine: "Amlodipine 5 mg tablets", note: "Running low, about 5 left.", fromPrescription: "WS-RX-2C9L", status: "received", created: "2026-11-22T08:41:00Z"},
  ];
}
