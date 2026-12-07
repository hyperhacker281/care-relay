/**
 * Oakfield 24h Pharmacy's fixed data: the night-and-day facts, the formulary (each line
 * with packs on hand and a reorder level), the emergency supply rules by medicine, the
 * shortage register, and the hospital wards its courier serves.
 *
 * Everything here is a fictional demo in the fictional town of Alderbrook. No real
 * brands. The emergency supply rules are simplified for the demo and are not medical or
 * legal advice.
 */
export class OakfieldFormulary {
  static TIME_ZONE = "Europe/London";

  /** Medicines by key, with the names people search for. */
  static DRUGS = {
    atorvastatin: {name: "Atorvastatin", also: []},
    amlodipine: {name: "Amlodipine", also: []},
    metformin: {name: "Metformin", also: []},
    salbutamol: {name: "Salbutamol", also: ["albuterol", "blue inhaler", "reliever inhaler"]},
    ibuprofen: {name: "Ibuprofen", also: []},
    paracetamol: {name: "Paracetamol", also: ["acetaminophen"]},
    amoxicillin: {name: "Amoxicillin", also: ["amoxycillin"]},
    insulin_glargine: {name: "Insulin glargine", also: ["glargine", "basal insulin"]},
    adrenaline: {name: "Adrenaline", also: ["epinephrine", "epipen", "epi pen", "auto-injector", "adrenaline pen"]},
    levothyroxine: {name: "Levothyroxine", also: ["thyroxine"]},
    prednisolone: {name: "Prednisolone", also: ["steroid tablets"]},
    glucose: {name: "Glucose", also: ["glucose gel", "hypo"]},
    oral_rehydration: {name: "Oral rehydration salts", also: ["rehydration", "ors"]},
  };

  /**
   * The formulary. unitsPerPack counts dispensing units (tablets, capsules, inhalers,
   * pens, ml), as a prescription's quantity does. onHand is packs; price per pack in cents.
   */
  static LINES = [
    {code: "OAK-ATV10", drug: "atorvastatin", presentation: "Atorvastatin 10 mg tablets × 28", form: "tablets", strength: "10 mg", unitsPerPack: 28, priceCents: 420, rx: true, reorderAt: 4},
    {code: "OAK-ATV20", drug: "atorvastatin", presentation: "Atorvastatin 20 mg tablets × 28", form: "tablets", strength: "20 mg", unitsPerPack: 28, priceCents: 510, rx: true, reorderAt: 4},
    {code: "OAK-ATV40", drug: "atorvastatin", presentation: "Atorvastatin 40 mg tablets × 28", form: "tablets", strength: "40 mg", unitsPerPack: 28, priceCents: 630, rx: true, reorderAt: 2},
    {code: "OAK-AML05", drug: "amlodipine", presentation: "Amlodipine 5 mg tablets × 28", form: "tablets", strength: "5 mg", unitsPerPack: 28, priceCents: 300, rx: true, reorderAt: 4},
    {code: "OAK-AML10", drug: "amlodipine", presentation: "Amlodipine 10 mg tablets × 28", form: "tablets", strength: "10 mg", unitsPerPack: 28, priceCents: 345, rx: true, reorderAt: 2},
    {code: "OAK-MET500", drug: "metformin", presentation: "Metformin 500 mg tablets × 56", form: "tablets", strength: "500 mg", unitsPerPack: 56, priceCents: 360, rx: true, reorderAt: 4},
    {code: "OAK-SAL100", drug: "salbutamol", presentation: "Salbutamol 100 micrograms/dose inhaler, 200 doses", form: "inhaler", strength: "100 micrograms/dose", unitsPerPack: 1, priceCents: 730, rx: true, reorderAt: 4},
    {code: "OAK-IBU200", drug: "ibuprofen", presentation: "Ibuprofen 200 mg tablets × 16", form: "tablets", strength: "200 mg", unitsPerPack: 16, priceCents: 180, rx: false, reorderAt: 6},
    {code: "OAK-IBU400", drug: "ibuprofen", presentation: "Ibuprofen 400 mg tablets × 24", form: "tablets", strength: "400 mg", unitsPerPack: 24, priceCents: 360, rx: false, reorderAt: 3},
    {code: "OAK-PAR500", drug: "paracetamol", presentation: "Paracetamol 500 mg tablets × 16", form: "tablets", strength: "500 mg", unitsPerPack: 16, priceCents: 140, rx: false, reorderAt: 10},
    {code: "OAK-PAR120S", drug: "paracetamol", presentation: "Paracetamol 120 mg/5 ml oral suspension for infants, 100 ml", form: "oral suspension", strength: "120 mg/5 ml", unitsPerPack: 100, priceCents: 380, rx: false, reorderAt: 3},
    {code: "OAK-AMX250", drug: "amoxicillin", presentation: "Amoxicillin 250 mg capsules × 21", form: "capsules", strength: "250 mg", unitsPerPack: 21, priceCents: 410, rx: true, reorderAt: 3},
    {code: "OAK-AMX500", drug: "amoxicillin", presentation: "Amoxicillin 500 mg capsules × 21", form: "capsules", strength: "500 mg", unitsPerPack: 21, priceCents: 490, rx: true, reorderAt: 3},
    {code: "OAK-AMX250S", drug: "amoxicillin", presentation: "Amoxicillin 250 mg/5 ml oral suspension, 100 ml", form: "oral suspension", strength: "250 mg/5 ml", unitsPerPack: 100, priceCents: 580, rx: true, reorderAt: 4},
    {code: "OAK-GLA100", drug: "insulin_glargine", presentation: "Insulin glargine 100 units/ml pre-filled pens, box of 5", form: "pre-filled pen", strength: "100 units/ml", unitsPerPack: 5, priceCents: 4020, rx: true, reorderAt: 2},
    {code: "OAK-ADR030", drug: "adrenaline", presentation: "Adrenaline 0.3 mg auto-injector", form: "auto-injector", strength: "0.3 mg", unitsPerPack: 1, priceCents: 5700, rx: true, reorderAt: 2},
    {code: "OAK-ADR015", drug: "adrenaline", presentation: "Adrenaline 0.15 mg auto-injector (junior)", form: "auto-injector", strength: "0.15 mg", unitsPerPack: 1, priceCents: 5700, rx: true, reorderAt: 1},
    {code: "OAK-LEV025", drug: "levothyroxine", presentation: "Levothyroxine 25 micrograms tablets × 28", form: "tablets", strength: "25 micrograms", unitsPerPack: 28, priceCents: 260, rx: true, reorderAt: 2},
    {code: "OAK-LEV050", drug: "levothyroxine", presentation: "Levothyroxine 50 micrograms tablets × 28", form: "tablets", strength: "50 micrograms", unitsPerPack: 28, priceCents: 270, rx: true, reorderAt: 2},
    {code: "OAK-LEV100", drug: "levothyroxine", presentation: "Levothyroxine 100 micrograms tablets × 28", form: "tablets", strength: "100 micrograms", unitsPerPack: 28, priceCents: 290, rx: true, reorderAt: 2},
    {code: "OAK-PRD005", drug: "prednisolone", presentation: "Prednisolone 5 mg tablets × 28", form: "tablets", strength: "5 mg", unitsPerPack: 28, priceCents: 310, rx: true, reorderAt: 3},
    {code: "OAK-GLU40", drug: "glucose", presentation: "Glucose 40% oral gel, 3 × 25 g", form: "oral gel", strength: "40%", unitsPerPack: 3, priceCents: 690, rx: false, reorderAt: 2},
    {code: "OAK-ORS", drug: "oral_rehydration", presentation: "Oral rehydration salts, 20 sachets", form: "sachets", strength: "", unitsPerPack: 20, priceCents: 520, rx: false, reorderAt: 3},
  ];

  /** Packs on hand when the demo starts. */
  static SEED_ON_HAND = {
    "OAK-ATV10": 6, "OAK-ATV20": 3, "OAK-ATV40": 4, "OAK-AML05": 10, "OAK-AML10": 5, "OAK-MET500": 12,
    "OAK-SAL100": 9, "OAK-IBU200": 20, "OAK-IBU400": 8, "OAK-PAR500": 40, "OAK-PAR120S": 6,
    "OAK-AMX250": 6, "OAK-AMX500": 8, "OAK-AMX250S": 2, "OAK-GLA100": 3, "OAK-ADR030": 0, "OAK-ADR015": 0,
    "OAK-LEV025": 4, "OAK-LEV050": 6, "OAK-LEV100": 5, "OAK-PRD005": 10, "OAK-GLU40": 5, "OAK-ORS": 10,
  };

  /**
   * What the pharmacist may supply without a prescription in an emergency, by medicine
   * (simplified demo rules). Medicines that are not prescription-only need no rule.
   */
  static EMERGENCY_SUPPLY = {
    atorvastatin: {allowed: true, maxSupply: "up to 7 days", maxDays: 7},
    amlodipine: {allowed: true, maxSupply: "up to 7 days", maxDays: 7},
    metformin: {allowed: true, maxSupply: "up to 7 days", maxDays: 7},
    levothyroxine: {allowed: true, maxSupply: "up to 7 days", maxDays: 7},
    prednisolone: {allowed: true, maxSupply: "up to 5 days", maxDays: 5},
    salbutamol: {allowed: true, maxSupply: "1 inhaler", maxDays: null},
    insulin_glargine: {allowed: true, maxSupply: "the smallest pack: 1 box of pens", maxDays: null},
    adrenaline: {allowed: true, maxSupply: "1 auto-injector", maxDays: null},
    amoxicillin: {allowed: false, maxSupply: "none", maxDays: 0, why: "Antibiotics need a new assessment by a prescriber. Call the out-of-hours doctor, or go to the Emergency Department if it is urgent."},
  };

  /** The conditions for every emergency supply. */
  static EMERGENCY_CONDITIONS = [
    "The medicine was prescribed for you before by a doctor or nurse prescriber, at the same dose.",
    "You need it now and cannot get a prescription in time.",
    "The pharmacist talks with you in private and records the supply.",
    "You pay the full price; an emergency supply is not claimed from an insurer.",
  ];

  /** The shortage register: medicines Oakfield cannot get normally. */
  static SHORTAGES = [
    {
      code: "OAK-AMX250S",
      medicine: "Amoxicillin 250 mg/5 ml oral suspension",
      since: "2026-10-06",
      expectedRestock: "2027-01-15",
      status: "National shortage",
      note: "Oakfield holds its last 2 bottles for urgent and night prescriptions.",
      alternatives: [
        "Amoxicillin 250 mg capsules, if the patient can swallow them (the prescriber decides).",
        "A compounded amoxicillin oral liquid made from capsules: ask Linden Pharmacy.",
      ],
    },
    {
      code: "OAK-ADR030",
      medicine: "Adrenaline 0.3 mg auto-injector",
      since: "2026-11-02",
      expectedRestock: "2026-12-10",
      status: "Supplier out of stock",
      note: "The junior 0.15 mg pens are out too.",
      alternatives: ["Ask Harbourside Chemist, which keeps a larger allergy stock."],
    },
    {
      code: "OAK-ATV20",
      medicine: "Atorvastatin 20 mg tablets",
      since: "2026-11-18",
      expectedRestock: "2026-11-27",
      status: "Delivery delayed",
      note: "The wholesaler's delivery to Oakfield is late; the last 3 packs are kept for prescriptions.",
      alternatives: ["Two atorvastatin 10 mg tablets a day, only if the prescriber agrees."],
    },
  ];

  /** Hospital wards the urgent courier delivers to. */
  static WARDS = {
    "agh-ed": "Emergency Department, Alderbrook General Hospital",
    "agh-ward-4b": "Ward 4B (medical), Alderbrook General Hospital",
    "agh-ward-6": "Ward 6 (surgical), Alderbrook General Hospital",
    "agh-childrens": "Children's ward, Alderbrook General Hospital",
  };

  /** Courier speeds. */
  static COURIER = {
    stat: {label: "Stat", promise: "Leaves within 15 minutes, at the ward within 30 minutes."},
    urgent: {label: "Urgent", promise: "Leaves within 45 minutes, at the ward within 90 minutes."},
    scheduled: {label: "Scheduled", promise: "On the next scheduled run, at 07:00 or 19:00."},
  };

  /** Most packs in one courier request. */
  static MAX_COURIER_PACKS = 5;

  /** The night window: the shop door closes and the pharmacist serves through the hatch. */
  static NIGHT = ["22:00", "07:00"];

  /** Facts the page shows and the assistant reads, from this one object. */
  static FACTS = {
    demo: "This is a fictional demo site. Medicines, stock, prices and couriers are made up, and nothing here is medical or legal advice.",
    address: "1 Oakfield Road, by the Alderbrook General Hospital roundabout",
    phone: "+00 555 018 024 (fictional), answered day and night",
    hours: "Open 24 hours, 7 days a week, including public holidays.",
    nightWindow: "From 22:00 to 07:00 the door is closed: ring the bell at the night hatch and the pharmacist serves you through it.",
    emergencySupply: "In an emergency the pharmacist can supply some medicines you were prescribed before, without a new prescription, for a short time. Antibiotics cannot be supplied this way.",
    prescriptions: "Prescriptions arrive electronically from the Willow Street Family Clinic and the hospital. Patients reserve collection in the CareRelay patient hub with CareID, at any hour. This page never shows anyone's prescription.",
    courier: "A courier takes urgent medicines to Alderbrook General Hospital's wards, day and night, on a ward's request reference.",
    privacy: "Courier requests carry the ward's reference only, never a patient's name.",
  };

  /** The other Alderbrook pharmacies and the registry, with their pages. */
  static PARTNERS = [
    {name: "Linden Pharmacy", link: "https://carerelay-pharmacy-linden.vercel.app/", offers: "small independent, compounding, private counselling"},
    {name: "Harbourside Chemist", link: "https://carerelay-pharmacy-harbour.vercel.app/", offers: "larger shop, home delivery, click and collect lockers"},
    {name: "Alderbrook Care Registry", link: "https://carerelay-registry.vercel.app/", offers: "checks whether a care provider is verified"},
  ];
}
