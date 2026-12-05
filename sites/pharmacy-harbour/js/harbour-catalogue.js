/**
 * Harbourside Chemist's fixed data: the shop's facts and opening hours, its catalogue by
 * category (prescription medicines and over-the-counter products, by SKU, with the active
 * ingredient that groups generic equivalents), the seed stock in packs, the home delivery
 * zones and windows, and the click and collect lockers.
 *
 * Everything here is a fictional demo in the fictional town of Alderbrook. No real
 * brands ("Harbour" is the shop's own label), and nothing here is medical advice.
 */
export class HarbourCatalogue {
  /** The shop's time zone. */
  static TIME_ZONE = "Europe/London";

  /** Aisles, in the order the page shows them. */
  static CATEGORIES = {
    heart: "Heart and cholesterol",
    diabetes: "Diabetes",
    respiratory: "Asthma and breathing",
    allergy: "Allergy and emergency allergy",
    antibiotics: "Antibiotics",
    thyroid: "Thyroid",
    pain: "Pain and fever",
    cold: "Coughs and colds",
    skin: "Skin and first aid",
    vitamins: "Vitamins",
  };

  /**
   * Active ingredients: products with the same one are generic equivalents. Names other
   * people search for are in "also".
   */
  static INGREDIENTS = {
    atorvastatin: {name: "Atorvastatin", also: []},
    simvastatin: {name: "Simvastatin", also: []},
    amlodipine: {name: "Amlodipine", also: []},
    metformin: {name: "Metformin", also: []},
    insulin_glargine: {name: "Insulin glargine", also: ["glargine", "basal insulin"]},
    salbutamol: {name: "Salbutamol", also: ["albuterol", "blue inhaler", "reliever inhaler"]},
    beclometasone: {name: "Beclometasone", also: ["brown inhaler", "preventer inhaler"]},
    adrenaline: {name: "Adrenaline", also: ["epinephrine", "epipen", "epi pen", "auto-injector", "adrenaline pen"]},
    cetirizine: {name: "Cetirizine", also: ["antihistamine"]},
    loratadine: {name: "Loratadine", also: []},
    amoxicillin: {name: "Amoxicillin", also: ["amoxycillin"]},
    levothyroxine: {name: "Levothyroxine", also: ["thyroxine"]},
    paracetamol: {name: "Paracetamol", also: ["acetaminophen"]},
    ibuprofen: {name: "Ibuprofen", also: []},
    dextromethorphan: {name: "Dextromethorphan", also: ["dry cough"]},
    sodium_chloride: {name: "Sodium chloride", also: ["saline"]},
    plasters: {name: "Plasters", also: ["bandage", "band aid"]},
    emollient: {name: "Emollient", also: ["moisturiser", "dry skin"]},
    vitamin_d: {name: "Vitamin D3", also: ["vitamin d", "colecalciferol"]},
  };

  /**
   * The catalogue. pack counts dispensing units (tablets, capsules, inhalers, pens, ml or
   * items); a prescription's quantity uses the same units. Prices per pack, in cents.
   * rx true: prescription only, never in a click and collect basket.
   */
  static PRODUCTS = [
    {sku: "HS-1001", title: "Atorvastatin 10 mg film-coated tablets", ingredient: "atorvastatin", category: "heart", strength: "10 mg", form: "tablets", pack: 28, priceCents: 410, rx: true},
    {sku: "HS-1002", title: "Atorvastatin 20 mg film-coated tablets", ingredient: "atorvastatin", category: "heart", strength: "20 mg", form: "tablets", pack: 28, priceCents: 495, rx: true},
    {sku: "HS-1003", title: "Atorvastatin 40 mg film-coated tablets", ingredient: "atorvastatin", category: "heart", strength: "40 mg", form: "tablets", pack: 28, priceCents: 610, rx: true},
    {sku: "HS-1004", title: "Atorvastatin 80 mg film-coated tablets", ingredient: "atorvastatin", category: "heart", strength: "80 mg", form: "tablets", pack: 28, priceCents: 740, rx: true},
    {sku: "HS-1010", title: "Simvastatin 20 mg tablets", ingredient: "simvastatin", category: "heart", strength: "20 mg", form: "tablets", pack: 28, priceCents: 300, rx: true},
    {sku: "HS-1020", title: "Amlodipine 5 mg tablets", ingredient: "amlodipine", category: "heart", strength: "5 mg", form: "tablets", pack: 28, priceCents: 295, rx: true},
    {sku: "HS-1021", title: "Amlodipine 10 mg tablets", ingredient: "amlodipine", category: "heart", strength: "10 mg", form: "tablets", pack: 28, priceCents: 335, rx: true},
    {sku: "HS-1100", title: "Metformin 500 mg tablets", ingredient: "metformin", category: "diabetes", strength: "500 mg", form: "tablets", pack: 84, priceCents: 470, rx: true},
    {sku: "HS-1101", title: "Metformin 1000 mg prolonged-release tablets", ingredient: "metformin", category: "diabetes", strength: "1000 mg", form: "tablets", pack: 56, priceCents: 690, rx: true},
    {sku: "HS-1110", title: "Insulin glargine 100 units/ml pre-filled pen, box of 5", ingredient: "insulin_glargine", category: "diabetes", strength: "100 units/ml", form: "pre-filled pen", pack: 5, priceCents: 3990, rx: true},
    {sku: "HS-1200", title: "Salbutamol 100 micrograms inhaler, 200 doses", ingredient: "salbutamol", category: "respiratory", strength: "100 micrograms/dose", form: "inhaler", pack: 1, priceCents: 715, rx: true},
    {sku: "HS-1201", title: "Beclometasone 100 micrograms inhaler, 200 doses", ingredient: "beclometasone", category: "respiratory", strength: "100 micrograms/dose", form: "inhaler", pack: 1, priceCents: 1240, rx: true},
    {sku: "HS-1300", title: "Adrenaline 0.3 mg auto-injector", ingredient: "adrenaline", category: "allergy", strength: "0.3 mg", form: "auto-injector", pack: 1, priceCents: 5650, rx: true},
    {sku: "HS-1301", title: "Adrenaline 0.15 mg auto-injector (junior)", ingredient: "adrenaline", category: "allergy", strength: "0.15 mg", form: "auto-injector", pack: 1, priceCents: 5650, rx: true},
    {sku: "HS-1310", title: "Harbour Cetirizine 10 mg allergy tablets", ingredient: "cetirizine", category: "allergy", strength: "10 mg", form: "tablets", pack: 30, priceCents: 349, rx: false},
    {sku: "HS-1311", title: "Harbour Loratadine 10 mg allergy tablets", ingredient: "loratadine", category: "allergy", strength: "10 mg", form: "tablets", pack: 30, priceCents: 379, rx: false},
    {sku: "HS-1400", title: "Amoxicillin 250 mg capsules", ingredient: "amoxicillin", category: "antibiotics", strength: "250 mg", form: "capsules", pack: 21, priceCents: 399, rx: true},
    {sku: "HS-1401", title: "Amoxicillin 500 mg capsules", ingredient: "amoxicillin", category: "antibiotics", strength: "500 mg", form: "capsules", pack: 21, priceCents: 479, rx: true},
    {sku: "HS-1402", title: "Amoxicillin 250 mg/5 ml oral suspension, 100 ml", ingredient: "amoxicillin", category: "antibiotics", strength: "250 mg/5 ml", form: "oral suspension", pack: 100, priceCents: 560, rx: true},
    {sku: "HS-1403", title: "Amoxicillin 125 mg/5 ml oral suspension, 100 ml", ingredient: "amoxicillin", category: "antibiotics", strength: "125 mg/5 ml", form: "oral suspension", pack: 100, priceCents: 520, rx: true},
    {sku: "HS-1500", title: "Levothyroxine 25 micrograms tablets", ingredient: "levothyroxine", category: "thyroid", strength: "25 micrograms", form: "tablets", pack: 28, priceCents: 255, rx: true},
    {sku: "HS-1501", title: "Levothyroxine 50 micrograms tablets", ingredient: "levothyroxine", category: "thyroid", strength: "50 micrograms", form: "tablets", pack: 28, priceCents: 265, rx: true},
    {sku: "HS-1502", title: "Levothyroxine 100 micrograms tablets", ingredient: "levothyroxine", category: "thyroid", strength: "100 micrograms", form: "tablets", pack: 28, priceCents: 285, rx: true},
    {sku: "HS-2001", title: "Harbour Paracetamol 500 mg caplets", ingredient: "paracetamol", category: "pain", strength: "500 mg", form: "tablets", pack: 16, priceCents: 129, rx: false},
    {sku: "HS-2002", title: "Harbour Paracetamol 500 mg tablets, pharmacy pack", ingredient: "paracetamol", category: "pain", strength: "500 mg", form: "tablets", pack: 32, priceCents: 199, rx: false},
    {sku: "HS-2003", title: "Harbour Paracetamol 120 mg/5 ml oral suspension for children, 100 ml", ingredient: "paracetamol", category: "pain", strength: "120 mg/5 ml", form: "oral suspension", pack: 100, priceCents: 349, rx: false},
    {sku: "HS-2010", title: "Harbour Ibuprofen 200 mg tablets", ingredient: "ibuprofen", category: "pain", strength: "200 mg", form: "tablets", pack: 16, priceCents: 159, rx: false},
    {sku: "HS-2011", title: "Harbour Ibuprofen 400 mg tablets", ingredient: "ibuprofen", category: "pain", strength: "400 mg", form: "tablets", pack: 24, priceCents: 349, rx: false},
    {sku: "HS-2012", title: "Harbour Ibuprofen 100 mg/5 ml oral suspension for children, 100 ml", ingredient: "ibuprofen", category: "pain", strength: "100 mg/5 ml", form: "oral suspension", pack: 100, priceCents: 429, rx: false},
    {sku: "HS-2100", title: "Harbour Dry Cough Syrup (dextromethorphan), 150 ml", ingredient: "dextromethorphan", category: "cold", strength: "7.5 mg/5 ml", form: "syrup", pack: 150, priceCents: 549, rx: false},
    {sku: "HS-2101", title: "Harbour Saline Nasal Spray, 20 ml", ingredient: "sodium_chloride", category: "cold", strength: "0.9%", form: "nasal spray", pack: 1, priceCents: 459, rx: false},
    {sku: "HS-2200", title: "Harbour Fabric Plasters, assorted, 40", ingredient: "plasters", category: "skin", strength: "", form: "plasters", pack: 40, priceCents: 299, rx: false},
    {sku: "HS-2201", title: "Harbour Emollient Cream, 500 g", ingredient: "emollient", category: "skin", strength: "", form: "cream", pack: 1, priceCents: 799, rx: false},
    {sku: "HS-2300", title: "Harbour Vitamin D3 25 micrograms (1000 IU), 90 tablets", ingredient: "vitamin_d", category: "vitamins", strength: "25 micrograms", form: "tablets", pack: 90, priceCents: 649, rx: false},
  ];

  /** Packs in stock when the demo starts, by SKU. */
  static SEED_STOCK = {
    "HS-1001": 14, "HS-1002": 18, "HS-1003": 9, "HS-1004": 3, "HS-1010": 11, "HS-1020": 0, "HS-1021": 7,
    "HS-1100": 16, "HS-1101": 5, "HS-1110": 6, "HS-1200": 0, "HS-1201": 8, "HS-1300": 3, "HS-1301": 1,
    "HS-1310": 40, "HS-1311": 25, "HS-1400": 10, "HS-1401": 12, "HS-1402": 0, "HS-1403": 0,
    "HS-1500": 9, "HS-1501": 15, "HS-1502": 6, "HS-2001": 60, "HS-2002": 24, "HS-2003": 12,
    "HS-2010": 45, "HS-2011": 18, "HS-2012": 0, "HS-2100": 14, "HS-2101": 9, "HS-2200": 30, "HS-2201": 7, "HS-2300": 16,
  };

  /** At or below this many packs a product shows "Few left". */
  static FEW_LEFT = 3;

  /** Notes on products Harbourside cannot get, by SKU. */
  static SUPPLY_NOTES = {
    "HS-1402": "National shortage of amoxicillin oral suspension since October 2026. Harbourside has none and no delivery date.",
    "HS-1403": "Out with the 250 mg/5 ml strength in the national shortage.",
    "HS-2012": "Back in stock from the next delivery, Thursday.",
  };

  /** Most packs of one over-the-counter product in a basket. */
  static MAX_PER_PRODUCT = 4;

  /** Most different products in a basket. */
  static MAX_LINES = 8;

  /** Opening hours by weekday (0 = Sunday), or null when closed. */
  static OPENING = {
    0: null,
    1: ["08:00", "20:00"],
    2: ["08:00", "20:00"],
    3: ["08:00", "20:00"],
    4: ["08:00", "20:00"],
    5: ["08:00", "20:00"],
    6: ["09:00", "18:00"],
  };

  /** Click and collect lockers, open 24 hours. Orders are loaded at 12:00 and 17:00. */
  static LOCKERS = {
    "quay-street": {name: "Quay Street lockers", where: "Outside the shop, 22 Quay Street", boxes: 12},
    "station": {name: "Alderbrook Station lockers", where: "Station forecourt, by the bike racks", boxes: 8},
  };

  /** Locker loading runs, local time. */
  static LOCKER_RUNS = ["12:00", "17:00"];

  /** How long an order waits in a locker or at the counter. */
  static HOLD_HOURS = 48;

  /** Home delivery zones for prescriptions, fee per delivery in cents; null fee = not served. */
  static ZONES = {
    harbour: {name: "Harbour and Old Town", feeCents: 0},
    riverside: {name: "Riverside and Weir Lane", feeCents: 250},
    northfield: {name: "Northfield and Linden Row", feeCents: 450},
    outside: {name: "Outside Alderbrook", feeCents: null},
  };

  /** Delivery windows, Monday to Saturday, with how many deliveries each takes. */
  static WINDOWS = [
    {id: "10-12", label: "10:00 to 12:00", start: "10:00", capacity: 4},
    {id: "14-16", label: "14:00 to 16:00", start: "14:00", capacity: 4},
    {id: "18-20", label: "18:00 to 20:00", start: "18:00", capacity: 3},
  ];

  /** Windows are offered this many days ahead and close this many minutes before they start. */
  static WINDOW_DAYS = 6;
  static WINDOW_CUTOFF_MINUTES = 120;

  /** Facts the page shows and the assistant reads, from this one object. */
  static FACTS = {
    demo: "This is a fictional demo site. Products, stock, prices and orders are made up, and nothing here is medical advice.",
    address: "22 Quay Street, Alderbrook harbour front",
    phone: "+00 555 017 700 (fictional)",
    hours: "Monday to Friday 08:00 to 20:00, Saturday 09:00 to 18:00, closed on Sunday. Lockers open 24 hours.",
    pharmacists: "Two pharmacists on duty at all times the shop is open.",
    clickAndCollect: "Over-the-counter products can be ordered here for collection at the counter or in a locker. Pay when you collect.",
    prescriptions: "Prescriptions arrive electronically from the Willow Street Family Clinic. Patients reserve collection, a locker or home delivery in the CareRelay patient hub, signed in with CareID. This page never shows anyone's prescription.",
    delivery: "Home delivery of prescriptions, Monday to Saturday, in three daily windows. Free in Harbour and Old Town, €2.50 in Riverside, €4.50 in Northfield. Booked with the prescription in the patient hub.",
    privacy: "Orders take no name, email or phone number. You get an order code and, for a locker, a PIN.",
  };

  /** The other Alderbrook pharmacies and the registry, with their pages. */
  static PARTNERS = [
    {name: "Linden Pharmacy", link: "https://pharmacy-linden.care.example.invalid/", offers: "small independent, compounding, private counselling"},
    {name: "Oakfield 24h Pharmacy", link: "https://pharmacy-oakfield.care.example.invalid/", offers: "open all night, emergency supply, shortage register"},
    {name: "Alderbrook Care Registry", link: "https://registry.care.example.invalid/", offers: "checks whether a care provider is verified"},
  ];
}
