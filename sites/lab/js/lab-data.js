/**
 * Clearpath Diagnostics' fixed data: the test catalogue, the collection sites with their
 * opening hours, the home-collection areas and their time windows, and the lab's facts.
 *
 * The page, the action bridge and the lab's own server (server/) all read this one module,
 * so prices, preparation and hours never differ between them. Everything here is a
 * fictional demo; reference ranges are generic teaching values, not medical advice.
 */
export class LabData {
  /** Days of the week, Sunday first, as Date.getUTCDay() numbers them. */
  static DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  /**
   * The services a site can run, with the slot length and how many people one slot takes.
   * "draw" takes blood and urine samples; the two imaging services each have one scanner.
   */
  static SERVICES = {
    draw: {label: "Blood and urine samples", minutes: 15, capacity: 2},
    xray: {label: "X-ray", minutes: 20, capacity: 1},
    mri: {label: "MRI", minutes: 45, capacity: 1},
  };

  /** Fasting tests are booked only for slots that start at or before this time. */
  static FASTING_LATEST_START = "10:30";

  /** The first bookable day is this many days after today, the last this many. */
  static BOOK_FROM_DAYS = 1;
  static BOOK_TO_DAYS = 21;

  /** Home collection costs this much on top of the tests, and is never claimed. */
  static HOME_FEE_CENTS = 900;

  /**
   * The test catalogue, by code. Codes that start with a shared CareRelay service code
   * (LAB-CBC, LAB-LIPID, LAB-HBA1C, LAB-XRAY-CHEST, LAB-MRI-KNEE) are claimed from the
   * patient's insurer; the others are self-pay. Each analyte has a unit and a reference
   * range {low, high}, either end may be null; imaging reports are text.
   */
  static TESTS = {
    "LAB-CBC": {
      name: "Full blood count",
      service: "draw",
      sample: "Blood, 1 small tube from the arm",
      preparation: "No fasting needed. Drink water as usual and take your usual medicines.",
      fastingHours: null,
      turnaround: "Same working day, released by 18:00",
      priceCents: 1800,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: true,
      analytes: [
        {key: "haemoglobin", label: "Haemoglobin", unit: "g/dL", low: 12.0, high: 17.5},
        {key: "wbc", label: "White cells", unit: "×10⁹/L", low: 4.0, high: 11.0},
        {key: "platelets", label: "Platelets", unit: "×10⁹/L", low: 150, high: 400},
        {key: "mcv", label: "Mean cell volume", unit: "fL", low: 80, high: 100},
      ],
    },
    "LAB-LIPID": {
      name: "Lipid profile (cholesterol)",
      service: "draw",
      sample: "Blood, 1 tube from the arm",
      preparation: "Fast for 10–12 hours before the sample: water only, no food, no milk in tea or coffee. Take your usual medicines with water unless your doctor said otherwise. Book a morning slot.",
      fastingHours: "10–12",
      turnaround: "1 working day",
      priceCents: 2400,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: true,
      analytes: [
        {key: "total", label: "Total cholesterol", unit: "mmol/L", low: null, high: 5.0},
        {key: "ldl", label: "LDL cholesterol", unit: "mmol/L", low: null, high: 3.0},
        {key: "hdl", label: "HDL cholesterol", unit: "mmol/L", low: 1.0, high: null},
        {key: "triglycerides", label: "Triglycerides", unit: "mmol/L", low: null, high: 1.7},
      ],
    },
    "LAB-HBA1C": {
      name: "HbA1c (average blood sugar)",
      service: "draw",
      sample: "Blood, 1 small tube from the arm",
      preparation: "No fasting needed. It reflects the last 2–3 months, so eat as usual.",
      fastingHours: null,
      turnaround: "1 working day",
      priceCents: 2200,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: true,
      analytes: [
        {key: "hba1c", label: "HbA1c", unit: "mmol/mol", low: 20, high: 41},
      ],
    },
    "LAB-XRAY-CHEST": {
      name: "Chest X-ray",
      service: "xray",
      sample: "Imaging, 2 views, about 10 minutes",
      preparation: "No fasting. Wear a top without metal, or change into a gown. Tell the radiographer if you might be pregnant.",
      fastingHours: null,
      turnaround: "Radiologist's report within 2 working days",
      priceCents: 5500,
      homeCollection: false,
      referralRequired: true,
      preApproval: null,
      claimable: true,
      analytes: [
        {key: "findings", label: "Radiologist's findings", unit: null, text: true},
      ],
    },
    "LAB-MRI-KNEE": {
      name: "MRI of the knee",
      service: "mri",
      sample: "Imaging, about 30 minutes in the scanner",
      preparation: "No fasting. Remove all metal; complete the MRI safety form at the desk. Tell us about pacemakers, implants or metal fragments before you book.",
      fastingHours: null,
      turnaround: "Radiologist's report within 3 working days",
      priceCents: 31000,
      homeCollection: false,
      referralRequired: true,
      preApproval: "Needs a specialist's referral and Meridian Health Mutual pre-approval: the ordering doctor puts the pre-approval reference in the order note.",
      claimable: true,
      analytes: [
        {key: "findings", label: "Radiologist's findings", unit: null, text: true},
      ],
    },
    "CPD-TSH": {
      name: "Thyroid function (TSH)",
      service: "draw",
      sample: "Blood, 1 small tube from the arm",
      preparation: "No fasting. If you take thyroid tablets, take them after the sample that day.",
      fastingHours: null,
      turnaround: "1 working day",
      priceCents: 1900,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: false,
      analytes: [
        {key: "tsh", label: "TSH", unit: "mU/L", low: 0.4, high: 4.0},
      ],
    },
    "CPD-VITD": {
      name: "Vitamin D (25-OH)",
      service: "draw",
      sample: "Blood, 1 small tube from the arm",
      preparation: "No fasting. Stop vitamin D supplements for 2 days before, unless your doctor said otherwise.",
      fastingHours: null,
      turnaround: "2 working days",
      priceCents: 2900,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: false,
      analytes: [
        {key: "vitd", label: "25-OH vitamin D", unit: "nmol/L", low: 50, high: 175},
      ],
    },
    "CPD-FERRITIN": {
      name: "Ferritin (iron stores)",
      service: "draw",
      sample: "Blood, 1 small tube from the arm",
      preparation: "No fasting. Stop iron tablets for 24 hours before the sample.",
      fastingHours: null,
      turnaround: "1 working day",
      priceCents: 1600,
      homeCollection: true,
      referralRequired: false,
      preApproval: null,
      claimable: false,
      analytes: [
        {key: "ferritin", label: "Ferritin", unit: "µg/L", low: 30, high: 300},
      ],
    },
  };

  /**
   * The collection sites. Hours are per service: each entry gives the weekdays
   * (0 = Sunday) and the opening and closing time. A slot must end by closing time.
   */
  static SITES = {
    central: {
      name: "Clearpath Central",
      address: "3 Lantern Row, Alderbrook",
      note: "Main laboratory with X-ray and MRI. Step-free access, parking behind the building.",
      hours: {
        draw: [{days: [1, 2, 3, 4, 5], open: "07:00", close: "17:30"}, {days: [6], open: "08:00", close: "12:00"}],
        xray: [{days: [1, 2, 3, 4, 5], open: "08:00", close: "17:00"}],
        mri: [{days: [1, 3, 5], open: "08:00", close: "16:00"}],
      },
    },
    northgate: {
      name: "Clearpath Northgate",
      address: "Unit 6, Northgate Arcade, Alderbrook",
      note: "Sample collection only. Next to the bus stop for lines 2 and 7.",
      hours: {
        draw: [{days: [1, 2, 3, 4, 5], open: "07:30", close: "13:00"}],
      },
    },
    riverside: {
      name: "Clearpath Riverside",
      address: "41 Mill Quay, Alderbrook",
      note: "Sample collection only. Early mornings, ideal for fasting tests.",
      hours: {
        draw: [{days: [2, 4], open: "07:00", close: "11:00"}, {days: [6], open: "08:00", close: "11:00"}],
      },
    },
  };

  /**
   * Home-collection areas: a collector visits on these weekdays, in these windows.
   * Each window takes this many visits.
   */
  static HOME_AREAS = {
    north: {
      name: "North Alderbrook (Northgate, Hillcrest)",
      days: [1, 3, 5],
      windows: [{start: "07:00", end: "09:00"}, {start: "09:00", end: "11:00"}],
      capacity: 3,
    },
    south: {
      name: "South Alderbrook (Mill Quay, Weir Lane)",
      days: [2, 4],
      windows: [{start: "07:00", end: "09:00"}, {start: "09:00", end: "11:00"}, {start: "13:00", end: "15:00"}],
      capacity: 3,
    },
    villages: {
      name: "Outlying villages (Brackenford, Ashby Cross)",
      days: [6],
      windows: [{start: "08:00", end: "10:00"}],
      capacity: 2,
    },
  };

  /** Links the page shows and the assistant can give. */
  static LINKS = {
    hub: "https://carerelay-hub.vercel.app",
    insurer: "https://carerelay-insurer.vercel.app",
    registry: "https://carerelay-registry.vercel.app",
  };

  /** Facts the page shows and the assistant reads, from this one object. */
  static FACTS = {
    demo: "This is a fictional demo site. Tests, prices, slots and results are made up, and nothing here is medical advice.",
    address: "3 Lantern Row, Alderbrook (Clearpath Central)",
    phone: "+00 555 019 900 (fictional)",
    orders: "Most tests need an order from your doctor. Your clinic or hospital sends it to us electronically and signed; you then book a slot for it in your CareRelay patient hub, signed in with your CareID.",
    results: "Results are released only to your verified CareRelay patient hub, signed in with your CareID. We never send results by email, text or phone, and this website never shows them.",
    claims: "When your report is released, the invoice goes to your claim basket at the Alderbrook Care Registry; you choose in your hub what to send to Meridian Health Mutual. We never claim from your insurer ourselves. Self-pay tests (codes starting CPD-) and the home-collection fee are paid at the visit.",
    homeCollection: "A collector comes to your home in the window you book, for blood and urine tests only. We phone you the evening before to confirm the address.",
    walkIn: "Walk-ins for blood tests at Clearpath Central when a slot is free; booked patients go first.",
    disclaimer: "Results come with a plain-language summary, but only your doctor can say what they mean for you.",
  };

  /**
   * Format an amount in euro cents as the page shows it.
   *
   * :param cents: The amount in cents.
   * :return: Such as "€24.00".
   */
  static price(cents) {
    return `€${(cents / 100).toFixed(2)}`;
  }

  /**
   * Describe weekdays as a short range or list, such as "Mon–Fri" or "Tue, Thu".
   *
   * :param days: Weekday numbers, 0 = Sunday, ascending.
   * :return: The text.
   */
  static dayText(days) {
    const consecutive = days.length > 2 && days.every((day, i) => i === 0 || day === days[i - 1] + 1);
    if (consecutive) {
      return `${LabData.DAYS[days[0]]}–${LabData.DAYS[days[days.length - 1]]}`;
    }
    return days.map((day) => LabData.DAYS[day]).join(", ");
  }
}
