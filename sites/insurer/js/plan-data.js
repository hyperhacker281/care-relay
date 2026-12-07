/**
 * Meridian Health Mutual's own reference data: its plans, the coverage rule of each plan
 * for each CareRelay service code, its provider network, the facts the page shows, and
 * the demo members and claim history the database starts with.
 *
 * Amounts are whole euro cents. Everything here is fictional.
 */
export class PlanData {
  /**
   * The staff code of the demo claims desk. It is shown openly on the page, like the
   * CareID demo passwords; the server's STAFF_CODE should be set to the same value.
   */
  static STAFF_DEMO_CODE = "alderbrook-staff-demo";

  /** The plan year every deductible, out-of-pocket total and visit count belongs to. */
  static PLAN_YEAR = 2026;

  /** The plans, cheapest first. */
  static PLANS = {
    basic: {
      name: "Meridian Basic",
      monthlyPremiumCents: 8900,
      deductibleCents: 120000,
      outOfPocketMaxCents: 450000,
      summary: "Low premium. You pay more when you use care, and MRI scans are not covered.",
    },
    silver: {
      name: "Meridian Silver",
      monthlyPremiumCents: 14800,
      deductibleCents: 60000,
      outOfPocketMaxCents: 300000,
      summary: "The middle way. Fixed fees for GP and emergency visits, and routine blood tests at no cost.",
    },
    gold: {
      name: "Meridian Gold",
      monthlyPremiumCents: 23500,
      deductibleCents: 20000,
      outOfPocketMaxCents: 150000,
      summary: "Highest premium, lowest bills. GP visits cost nothing and most other care has a small fixed fee.",
    },
  };

  /**
   * The CareRelay service codes and their list prices from the network contract.
   * perUnit says what one quantity is.
   */
  static SERVICES = {
    "GP-VISIT": {name: "GP visit", priceCents: 4500, perUnit: "visit", visit: true},
    "SPEC-VISIT": {name: "Specialist visit", priceCents: 9000, perUnit: "visit", visit: true},
    "ER-VISIT": {name: "Emergency department visit", priceCents: 16000, perUnit: "visit", visit: true, emergency: true},
    "ADMIT-DAY": {name: "Hospital stay, per day", priceCents: 42000, perUnit: "day"},
    "ICU-DAY": {name: "Intensive care, per day", priceCents: 145000, perUnit: "day", emergency: true},
    "LAB-CBC": {name: "Full blood count", priceCents: 1800, perUnit: "test"},
    "LAB-LIPID": {name: "Cholesterol (lipid) panel", priceCents: 2400, perUnit: "test"},
    "LAB-HBA1C": {name: "HbA1c (blood sugar) test", priceCents: 2200, perUnit: "test"},
    "LAB-XRAY-CHEST": {name: "Chest X-ray", priceCents: 5500, perUnit: "scan"},
    "LAB-MRI-KNEE": {name: "Knee MRI scan", priceCents: 31000, perUnit: "scan"},
    "RX-DISPENSE": {name: "Prescription dispensed (€4.50 fee plus the medicine)", priceCents: null, perUnit: "prescription"},
    "BLOOD-UNIT": {name: "Blood unit", priceCents: 0, perUnit: "unit"},
  };

  /**
   * The coverage rule of each plan for each service code.
   *
   * kind:
   * - "copay": the member pays a fixed fee per unit (never more than the amount), and the
   *   deductible does not apply;
   * - "coinsurance": the member pays the deductible first, then the plan pays coveredPct
   *   of the rest;
   * - "excluded": the plan pays nothing.
   * annualLimit: how many units a year the plan pays for, or null for no limit.
   * preApproval: "always", "unless-emergency" or null.
   */
  static RULES = {
    basic: {
      "GP-VISIT": {kind: "copay", copayCents: 2500, annualLimit: 4},
      "SPEC-VISIT": {kind: "coinsurance", coveredPct: 60, annualLimit: 3},
      "ER-VISIT": {kind: "copay", copayCents: 8000},
      "ADMIT-DAY": {kind: "coinsurance", coveredPct: 70, preApproval: "unless-emergency"},
      "ICU-DAY": {kind: "coinsurance", coveredPct: 70},
      "LAB-CBC": {kind: "coinsurance", coveredPct: 70},
      "LAB-LIPID": {kind: "coinsurance", coveredPct: 70},
      "LAB-HBA1C": {kind: "coinsurance", coveredPct: 70},
      "LAB-XRAY-CHEST": {kind: "coinsurance", coveredPct: 60},
      "LAB-MRI-KNEE": {kind: "excluded", note: "MRI scans are not part of Meridian Basic."},
      "RX-DISPENSE": {kind: "coinsurance", coveredPct: 50},
      "BLOOD-UNIT": {kind: "copay", copayCents: 0},
    },
    silver: {
      "GP-VISIT": {kind: "copay", copayCents: 1500, annualLimit: 8},
      "SPEC-VISIT": {kind: "coinsurance", coveredPct: 80, annualLimit: 6},
      "ER-VISIT": {kind: "copay", copayCents: 5000},
      "ADMIT-DAY": {kind: "coinsurance", coveredPct: 80, preApproval: "unless-emergency"},
      "ICU-DAY": {kind: "coinsurance", coveredPct: 80},
      "LAB-CBC": {kind: "copay", copayCents: 0},
      "LAB-LIPID": {kind: "copay", copayCents: 0},
      "LAB-HBA1C": {kind: "copay", copayCents: 0},
      "LAB-XRAY-CHEST": {kind: "coinsurance", coveredPct: 80},
      "LAB-MRI-KNEE": {kind: "coinsurance", coveredPct: 80, preApproval: "always"},
      "RX-DISPENSE": {kind: "coinsurance", coveredPct: 70},
      "BLOOD-UNIT": {kind: "copay", copayCents: 0},
    },
    gold: {
      "GP-VISIT": {kind: "copay", copayCents: 0},
      "SPEC-VISIT": {kind: "copay", copayCents: 2000, annualLimit: 12},
      "ER-VISIT": {kind: "copay", copayCents: 2500},
      "ADMIT-DAY": {kind: "coinsurance", coveredPct: 90, preApproval: "unless-emergency"},
      "ICU-DAY": {kind: "coinsurance", coveredPct: 90},
      "LAB-CBC": {kind: "copay", copayCents: 0},
      "LAB-LIPID": {kind: "copay", copayCents: 0},
      "LAB-HBA1C": {kind: "copay", copayCents: 0},
      "LAB-XRAY-CHEST": {kind: "copay", copayCents: 1000},
      "LAB-MRI-KNEE": {kind: "coinsurance", coveredPct: 90, preApproval: "always"},
      "RX-DISPENSE": {kind: "copay", copayCents: 500},
      "BLOOD-UNIT": {kind: "copay", copayCents: 0},
    },
  };

  /** What the plan pays, after the deductible, for non-emergency care outside the network. */
  static OUT_OF_NETWORK_PCT = 40;

  /**
   * The provider network: every CareRelay provider is in network. The key is the
   * provider's CareRelay site key, which a signed claim names.
   */
  static NETWORK = {
    "hospital": {name: "Alderbrook General Hospital", type: "Hospital", bills: "Emergency visits, specialist visits, hospital and intensive care days, X-rays"},
    "clinic": {name: "Willow Street Family Clinic", type: "Family clinic", bills: "GP visits"},
    "lab": {name: "Clearpath Diagnostics", type: "Diagnostics lab", bills: "Blood tests, X-rays, MRI scans"},
    "pharmacy-linden": {name: "Linden Pharmacy", type: "Pharmacy", bills: "Prescriptions dispensed"},
    "pharmacy-harbour": {name: "Harbourside Chemist", type: "Pharmacy", bills: "Prescriptions dispensed"},
    "pharmacy-oakfield": {name: "Oakfield 24h Pharmacy", type: "Pharmacy, open all night", bills: "Prescriptions dispensed"},
    "bloodbank": {name: "Alderbrook Blood Centre", type: "Blood centre", bills: "Blood units (covered in full)"},
    "donors": {name: "Alderbrook Donor Circle", type: "Donor network", bills: "Nothing: donors are volunteers"},
  };

  /** The page's facts, also given to the assistant. */
  static FACTS = {
    demo: "Fictional demo. Meridian Health Mutual is not a real insurer and nothing here is medical or financial advice.",
    address: "4 Meridian Row, Alderbrook",
    phone: "+00 555 0140 (members' line, weekdays 08:00 to 18:00)",
    claims: "Providers never send anything to us. Each bill from a clinic, hospital, lab or pharmacy is added to your claim basket in the CareRelay patient hub, and you choose what to send us. You never fill in a claim form, and we decide each claim by the plan's rules within seconds. If a document is missing, we ask you, not the provider.",
    preApproval: "A knee MRI (Silver and Gold) and a planned hospital stay (all plans) need pre-approval first. Emergency admissions never do. Members ask for pre-approval in the CareRelay patient hub, signed in with CareID; our staff decide.",
    outOfNetwork: "Outside the network, the plan pays 40% after the deductible for non-emergency care, with no fixed fees. Emergency care is paid as in network.",
    privacy: "Your claims and usage are shown only to you (and a guardian for a child) after CareID sign-in, in the CareRelay patient hub. The public page and the assistant never see them.",
    planYear: "Deductibles, out-of-pocket totals and visit limits run from 1 January to 31 December 2026.",
    mutual: "A mutual: owned by its members, with no shareholders. Surpluses go back into lower premiums.",
  };

  /** Links the page shows, also given to the assistant. */
  static LINKS = {
    registry: "https://carerelay-registry.vercel.app/",
    hub: "https://carerelay-hub.vercel.app/",
  };

  /**
   * The demo members, one per CareRelay demo patient. Usage starts at zero; the seed
   * claims below add it, through the same rules as every new claim.
   */
  static MEMBERS = [
    {patientId: "CR-1001", memberNumber: "MHM-55102", plan: "silver", guardianPatientId: null},
    {patientId: "CR-1002", memberNumber: "MHM-55217", plan: "gold", guardianPatientId: null},
    {patientId: "CR-1003", memberNumber: "MHM-55388", plan: "basic", guardianPatientId: null},
    {patientId: "CR-1004", memberNumber: "MHM-55401", plan: "gold", guardianPatientId: "CR-1003"},
  ];

  /**
   * The claim history the database starts with, oldest first. Each runs through the
   * adjudication rules on first start, in this order.
   */
  static SEED_CLAIMS = [
    {claimCode: "CLM-CLINIC-26-0112", provider: "clinic", patientId: "CR-1001", memberNumber: "MHM-55102", serviceDate: "2026-02-09", receivedAt: "2026-02-09T10:41:00Z", lines: [{code: "GP-VISIT", quantity: 1, amountCents: 4500}]},
    {claimCode: "CLM-LAB-26-0207", provider: "lab", patientId: "CR-1001", memberNumber: "MHM-55102", serviceDate: "2026-02-11", receivedAt: "2026-02-11T15:02:00Z", lines: [{code: "LAB-CBC", quantity: 1, amountCents: 1800}, {code: "LAB-LIPID", quantity: 1, amountCents: 2400}]},
    {claimCode: "CLM-HOSP-26-0388", provider: "hospital", patientId: "CR-1002", memberNumber: "MHM-55217", serviceDate: "2026-04-18", receivedAt: "2026-04-18T22:15:00Z", emergency: true, lines: [{code: "ER-VISIT", quantity: 1, amountCents: 16000}, {code: "LAB-XRAY-CHEST", quantity: 1, amountCents: 5500}]},
    {claimCode: "CLM-CLINIC-26-0241", provider: "clinic", patientId: "CR-1003", memberNumber: "MHM-55388", serviceDate: "2026-03-02", receivedAt: "2026-03-02T09:20:00Z", lines: [{code: "GP-VISIT", quantity: 1, amountCents: 4500}]},
    {claimCode: "CLM-LAB-26-0266", provider: "lab", patientId: "CR-1003", memberNumber: "MHM-55388", serviceDate: "2026-03-04", receivedAt: "2026-03-04T11:05:00Z", lines: [{code: "LAB-HBA1C", quantity: 1, amountCents: 2200}]},
    {claimCode: "CLM-HOSP-26-0512", provider: "hospital", patientId: "CR-1001", memberNumber: "MHM-55102", serviceDate: "2026-06-03", receivedAt: "2026-06-03T14:30:00Z", lines: [{code: "SPEC-VISIT", quantity: 1, amountCents: 9000}]},
    {claimCode: "RXC-LINDEN-26-0098", provider: "pharmacy-linden", patientId: "CR-1001", memberNumber: "MHM-55102", serviceDate: "2026-06-03", receivedAt: "2026-06-03T17:12:00Z", lines: [{code: "RX-DISPENSE", quantity: 1, amountCents: 1640}]},
    {claimCode: "CLM-HOSP-26-0730", provider: "hospital", patientId: "CR-1003", memberNumber: "MHM-55388", serviceDate: "2026-07-14", receivedAt: "2026-07-16T08:55:00Z", emergency: true, lines: [{code: "ER-VISIT", quantity: 1, amountCents: 16000}, {code: "ADMIT-DAY", quantity: 2, amountCents: 84000}]},
    {claimCode: "CLM-CLINIC-26-0802", provider: "clinic", patientId: "CR-1004", memberNumber: "MHM-55401", serviceDate: "2026-08-21", receivedAt: "2026-08-21T10:10:00Z", lines: [{code: "GP-VISIT", quantity: 1, amountCents: 4500}]},
    {claimCode: "RXC-HARBOUR-26-0311", provider: "pharmacy-harbour", patientId: "CR-1004", memberNumber: "MHM-55401", serviceDate: "2026-08-21", receivedAt: "2026-08-21T12:48:00Z", lines: [{code: "RX-DISPENSE", quantity: 1, amountCents: 980}]},
    {claimCode: "CLM-CLINIC-26-0955", provider: "clinic", patientId: "CR-1002", memberNumber: "MHM-55217", serviceDate: "2026-09-29", receivedAt: "2026-09-29T16:00:00Z", lines: [{code: "GP-VISIT", quantity: 1, amountCents: 4500}]},
    {claimCode: "CLM-LAB-26-1104", provider: "lab", patientId: "CR-1001", memberNumber: "MHM-55102", serviceDate: "2026-11-10", receivedAt: "2026-11-10T13:37:00Z", lines: [{code: "LAB-MRI-KNEE", quantity: 1, amountCents: 31000}]},
    {claimCode: "CLM-LAB-26-1121", provider: "lab", patientId: "CR-1003", memberNumber: "MHM-55388", serviceDate: "2026-11-12", receivedAt: "2026-11-12T09:12:00Z", lines: [{code: "LAB-MRI-KNEE", quantity: 1, amountCents: 31000}]},
  ];

  /** Pre-approval requests the database starts with, waiting for a decision. */
  static SEED_PRE_APPROVALS = [
    {id: "PA-26-0041", patientId: "CR-1001", serviceCode: "LAB-MRI-KNEE", provider: "lab", note: "Knee pain after a fall; GP referral for MRI.", requestedAt: "2026-11-10T09:02:00Z"},
  ];

  /** What the seed claims show as their sender check. */
  static SEED_VERIFICATION = {result: "verified", detail: "Signature checked against the registry key at receipt (seeded history).", kid: null};
}
