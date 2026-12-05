/**
 * Linden Pharmacy's fixed data: the shop's facts, its dispensary catalogue with generic
 * groups, the seed stock lines (each with a batch number and an expiry date), the
 * pharmacist's appointment hours, the compounding formulas it makes, and its partners.
 *
 * Everything here is a fictional demo in the fictional town of Alderbrook. No real
 * brands, and nothing here is medical advice.
 */
export class LindenData {
  /** The shop's time zone: dates and appointment times are local to it. */
  static TIME_ZONE = "Europe/London";

  /** Generic groups: products in one group are the same medicine in other strengths or forms. */
  static GENERICS = {
    atorvastatin: {name: "Atorvastatin", use: "Statin, lowers cholesterol", aliases: []},
    amlodipine: {name: "Amlodipine", use: "Blood pressure", aliases: []},
    metformin: {name: "Metformin", use: "Type 2 diabetes", aliases: []},
    salbutamol: {name: "Salbutamol", use: "Reliever inhaler for asthma", aliases: ["reliever inhaler", "blue inhaler", "albuterol"]},
    ibuprofen: {name: "Ibuprofen", use: "Pain and inflammation", aliases: []},
    paracetamol: {name: "Paracetamol", use: "Pain and fever", aliases: ["acetaminophen"]},
    amoxicillin: {name: "Amoxicillin", use: "Antibiotic", aliases: ["amoxycillin"]},
    insulin_glargine: {name: "Insulin glargine", use: "Long-acting insulin", aliases: ["glargine", "basal insulin"]},
    adrenaline: {name: "Adrenaline", use: "Emergency treatment of severe allergic reactions", aliases: ["epinephrine", "epipen", "epi pen", "adrenaline pen", "auto-injector"]},
    levothyroxine: {name: "Levothyroxine", use: "Thyroid hormone", aliases: ["thyroxine"]},
    omeprazole: {name: "Omeprazole", use: "Stomach acid", aliases: []},
    cetirizine: {name: "Cetirizine", use: "Hay fever and allergy", aliases: ["antihistamine"]},
  };

  /**
   * The dispensary catalogue. unitsPerPack is in the dispensing unit (tablets, capsules,
   * inhalers, pens or ml), which is how a prescription's quantity is counted. Stock is
   * kept in packs. Prices are per pack, in euro cents.
   */
  static PRODUCTS = [
    {id: "atorva-10", generic: "atorvastatin", name: "Atorvastatin 10 mg tablets", form: "tablets", strength: "10 mg", unitsPerPack: 28, unit: "tablets", priceCents: 390, prescriptionOnly: true},
    {id: "atorva-20", generic: "atorvastatin", name: "Atorvastatin 20 mg tablets", form: "tablets", strength: "20 mg", unitsPerPack: 28, unit: "tablets", priceCents: 460, prescriptionOnly: true},
    {id: "atorva-40", generic: "atorvastatin", name: "Atorvastatin 40 mg tablets", form: "tablets", strength: "40 mg", unitsPerPack: 28, unit: "tablets", priceCents: 580, prescriptionOnly: true},
    {id: "amlo-5", generic: "amlodipine", name: "Amlodipine 5 mg tablets", form: "tablets", strength: "5 mg", unitsPerPack: 28, unit: "tablets", priceCents: 280, prescriptionOnly: true},
    {id: "amlo-10", generic: "amlodipine", name: "Amlodipine 10 mg tablets", form: "tablets", strength: "10 mg", unitsPerPack: 28, unit: "tablets", priceCents: 320, prescriptionOnly: true},
    {id: "metf-500", generic: "metformin", name: "Metformin 500 mg tablets", form: "tablets", strength: "500 mg", unitsPerPack: 56, unit: "tablets", priceCents: 340, prescriptionOnly: true},
    {id: "metf-850", generic: "metformin", name: "Metformin 850 mg tablets", form: "tablets", strength: "850 mg", unitsPerPack: 56, unit: "tablets", priceCents: 395, prescriptionOnly: true},
    {id: "salb-100", generic: "salbutamol", name: "Salbutamol 100 micrograms/dose inhaler (200 doses)", form: "inhaler", strength: "100 micrograms/dose", unitsPerPack: 1, unit: "inhalers", priceCents: 690, prescriptionOnly: true},
    {id: "ibu-200", generic: "ibuprofen", name: "Ibuprofen 200 mg tablets", form: "tablets", strength: "200 mg", unitsPerPack: 24, unit: "tablets", priceCents: 210, prescriptionOnly: false},
    {id: "ibu-400", generic: "ibuprofen", name: "Ibuprofen 400 mg tablets", form: "tablets", strength: "400 mg", unitsPerPack: 24, unit: "tablets", priceCents: 320, prescriptionOnly: false},
    {id: "para-500", generic: "paracetamol", name: "Paracetamol 500 mg tablets", form: "tablets", strength: "500 mg", unitsPerPack: 32, unit: "tablets", priceCents: 160, prescriptionOnly: false},
    {id: "amox-250c", generic: "amoxicillin", name: "Amoxicillin 250 mg capsules", form: "capsules", strength: "250 mg", unitsPerPack: 21, unit: "capsules", priceCents: 380, prescriptionOnly: true},
    {id: "amox-500c", generic: "amoxicillin", name: "Amoxicillin 500 mg capsules", form: "capsules", strength: "500 mg", unitsPerPack: 21, unit: "capsules", priceCents: 450, prescriptionOnly: true},
    {id: "amox-susp", generic: "amoxicillin", name: "Amoxicillin 250 mg/5 ml oral suspension (100 ml)", form: "oral suspension", strength: "250 mg/5 ml", unitsPerPack: 100, unit: "ml", priceCents: 540, prescriptionOnly: true},
    {id: "glar-pen", generic: "insulin_glargine", name: "Insulin glargine 100 units/ml pre-filled pens (5 × 3 ml)", form: "pre-filled pen", strength: "100 units/ml", unitsPerPack: 5, unit: "pens", priceCents: 3850, prescriptionOnly: true},
    {id: "adr-03", generic: "adrenaline", name: "Adrenaline 0.3 mg auto-injector", form: "auto-injector", strength: "0.3 mg", unitsPerPack: 1, unit: "auto-injectors", priceCents: 5400, prescriptionOnly: true},
    {id: "levo-25", generic: "levothyroxine", name: "Levothyroxine 25 micrograms tablets", form: "tablets", strength: "25 micrograms", unitsPerPack: 28, unit: "tablets", priceCents: 240, prescriptionOnly: true},
    {id: "levo-50", generic: "levothyroxine", name: "Levothyroxine 50 micrograms tablets", form: "tablets", strength: "50 micrograms", unitsPerPack: 28, unit: "tablets", priceCents: 250, prescriptionOnly: true},
    {id: "levo-100", generic: "levothyroxine", name: "Levothyroxine 100 micrograms tablets", form: "tablets", strength: "100 micrograms", unitsPerPack: 28, unit: "tablets", priceCents: 270, prescriptionOnly: true},
    {id: "omep-20", generic: "omeprazole", name: "Omeprazole 20 mg capsules", form: "capsules", strength: "20 mg", unitsPerPack: 28, unit: "capsules", priceCents: 350, prescriptionOnly: true},
    {id: "cet-10", generic: "cetirizine", name: "Cetirizine 10 mg tablets", form: "tablets", strength: "10 mg", unitsPerPack: 30, unit: "tablets", priceCents: 290, prescriptionOnly: false},
  ];

  /**
   * Stock lines when the demo starts: packs per batch, with the batch's expiry date.
   * Expired lines stay on the shelf list until the pharmacist removes them, but never
   * count as stock.
   */
  static SEED_STOCK_LINES = [
    {productId: "atorva-10", batch: "AT10-2604", expiry: "2027-01-15", packs: 3},
    {productId: "atorva-10", batch: "AT10-2611", expiry: "2028-03-31", packs: 6},
    {productId: "atorva-40", batch: "AT40-2602", expiry: "2027-09-30", packs: 2},
    {productId: "amlo-5", batch: "AM05-2607", expiry: "2028-06-30", packs: 12},
    {productId: "amlo-10", batch: "AM10-2603", expiry: "2027-11-30", packs: 4},
    {productId: "metf-500", batch: "MF05-2608", expiry: "2028-07-31", packs: 10},
    {productId: "metf-850", batch: "MF85-2410", expiry: "2026-10-31", packs: 3},
    {productId: "salb-100", batch: "SB10-2605", expiry: "2028-04-30", packs: 5},
    {productId: "ibu-200", batch: "IB20-2606", expiry: "2029-05-31", packs: 14},
    {productId: "ibu-400", batch: "IB40-2601", expiry: "2027-12-31", packs: 6},
    {productId: "para-500", batch: "PC50-2609", expiry: "2030-08-31", packs: 30},
    {productId: "amox-250c", batch: "AX25-2604", expiry: "2027-10-31", packs: 4},
    {productId: "amox-500c", batch: "AX50-2606", expiry: "2028-01-31", packs: 7},
    {productId: "glar-pen", batch: "GL10-2608", expiry: "2027-08-31", packs: 2},
    {productId: "levo-25", batch: "LV25-2605", expiry: "2028-05-31", packs: 5},
    {productId: "levo-50", batch: "LV50-2607", expiry: "2028-06-30", packs: 8},
    {productId: "levo-100", batch: "LV1H-2602", expiry: "2027-02-28", packs: 3},
    {productId: "omep-20", batch: "OM20-2606", expiry: "2028-02-29", packs: 9},
    {productId: "cet-10", batch: "CT10-2609", expiry: "2029-09-30", packs: 11},
  ];

  /** A line expiring within this many days is "short-dated": used first, flagged on the page. */
  static SHORT_DATED_DAYS = 60;

  /** At or below this many packs a product shows as low. */
  static LOW_PACKS = 3;

  /** What Linden knows about supply problems, by product id. */
  static SUPPLY_NOTES = {
    "amox-susp": "National shortage of amoxicillin 250 mg/5 ml oral suspension since October 2026. Linden has none. On a prescription, Linden can make an amoxicillin oral liquid from capsules (compounding, ready in 2 days), or ask the other Alderbrook pharmacies.",
    "adr-03": "Out of stock at Linden: the supplier has no date yet. Ask the other Alderbrook pharmacies.",
    "metf-850": "Only an expired batch is on the shelf, waiting to be returned. New stock is ordered.",
  };

  /** The services the pharmacist books, by id. */
  static SERVICES = {
    counselling: {label: "Private counselling with the pharmacist", minutes: 20, price: "Free"},
    medicine_use_review: {label: "Medicine-use review", minutes: 30, price: "Free"},
  };

  /** What an appointment is about. */
  static TOPICS = {
    new_medicine: "A new medicine",
    side_effects: "Side effects",
    inhaler_technique: "Inhaler technique",
    diabetes_medicines: "Diabetes medicines",
    heart_and_blood_pressure: "Heart and blood pressure medicines",
    stopping_smoking: "Stopping smoking",
    all_regular_medicines: "All regular medicines",
    other: "Something else",
  };

  /**
   * The pharmacist's appointment times by weekday (0 = Sunday), by service. Counselling
   * and reviews are on different days, so one pharmacist never has two at once.
   */
  static APPOINTMENT_TIMES = {
    counselling: {1: ["10:00", "10:30", "11:00", "15:00", "15:30"], 3: ["10:00", "10:30", "11:00", "15:00", "15:30"], 5: ["10:00", "10:30", "11:00"], 6: ["10:00", "10:30"]},
    medicine_use_review: {2: ["14:00", "14:30", "15:00", "15:30", "16:00"], 4: ["14:00", "14:30", "15:00", "15:30", "16:00"]},
  };

  /** Appointments can be booked from this many minutes ahead, up to this many days ahead. */
  static BOOKING_LEAD_MINUTES = 120;
  static BOOKING_DAYS_AHEAD = 14;

  /** Opening hours by weekday (0 = Sunday), or null when closed. */
  static OPENING = {
    0: null,
    1: ["08:30", "18:00"],
    2: ["08:30", "18:00"],
    3: ["08:30", "18:00"],
    4: ["08:30", "18:00"],
    5: ["08:30", "18:00"],
    6: ["09:00", "13:00"],
  };

  /**
   * The preparations Linden makes in its own compounding room. Each needs a prescription
   * and stock of its base product. leadDays counts working days (not Sundays).
   */
  static FORMULAS = {
    "amox-liquid-250": {name: "Amoxicillin 250 mg/5 ml oral liquid, made from capsules (100 ml)", generic: "amoxicillin", baseProductId: "amox-250c", basePacks: 1, leadDays: 2, priceCents: 1650, keeps: "Keep in the fridge, use within 7 days."},
    "levo-liquid-25": {name: "Levothyroxine 25 micrograms/5 ml oral liquid (100 ml)", generic: "levothyroxine", baseProductId: "levo-25", basePacks: 1, leadDays: 3, priceCents: 1980, keeps: "Keep in the fridge, use within 14 days."},
    "omep-liquid-10": {name: "Omeprazole 10 mg/5 ml oral liquid (100 ml)", generic: "omeprazole", baseProductId: "omep-20", basePacks: 1, leadDays: 2, priceCents: 1740, keeps: "Keep in the fridge, use within 28 days."},
    "hydrocortisone-cream-1": {name: "Hydrocortisone 1% in emollient cream (50 g)", generic: "hydrocortisone", baseProductId: null, basePacks: 0, leadDays: 2, priceCents: 1290, keeps: "Store below 25 °C, use within 3 months."},
  };

  /** Most bottles or tubes in one compounding request, and how far ahead it may be needed. */
  static MAX_COMPOUNDING_QUANTITY = 3;
  static COMPOUNDING_DAYS_AHEAD = 30;

  /** Facts the page shows and the assistant reads, from this one object. */
  static FACTS = {
    demo: "This is a fictional demo site. Medicines, stock, prices and bookings are made up, and nothing here is medical advice.",
    address: "3 Linden Row, Alderbrook",
    phone: "+00 555 016 300 (fictional)",
    hours: "Monday to Friday 08:30 to 18:00, Saturday 09:00 to 13:00, closed on Sunday.",
    pharmacist: "One pharmacist on duty, who knows most customers by name. Private consultation room.",
    prescriptions: "Prescriptions arrive electronically from the Willow Street Family Clinic. Patients see their prescription's status and reserve collection in the CareRelay patient hub, signed in with CareID. This page never shows anyone's prescription.",
    collection: "Collection in the shop only. Linden does not deliver.",
    compounding: "Linden makes oral liquids and creams in its own compounding room, on prescription, usually in 2 to 3 working days.",
    privacy: "Bookings and compounding requests take no name, email or phone number. You get a code to give at the counter.",
    payment: "Pay in the shop. The invoice goes to the patient's claim basket at the care registry when a prescription is dispensed; the patient chooses what to send to their insurer.",
  };

  /** The other Alderbrook pharmacies and the registry, with their pages. */
  static PARTNERS = [
    {name: "Harbourside Chemist", link: "https://pharmacy-harbour.care.example.invalid/", offers: "larger shop, home delivery, click and collect lockers"},
    {name: "Oakfield 24h Pharmacy", link: "https://pharmacy-oakfield.care.example.invalid/", offers: "open all night, emergency supply, shortage register"},
    {name: "Alderbrook Care Registry", link: "https://registry.care.example.invalid/", offers: "checks whether a care provider is verified"},
  ];
}
