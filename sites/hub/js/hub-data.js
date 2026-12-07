// Fixed facts the hub page shows and the assistant reads: the CareRelay organisations,
// their API bases and the vocabulary their APIs accept. No patient data lives here.

/**
 * The CareRelay network as the hub sees it (docs/network-contract.md).
 */
export class HubData {
  /** The public API host every provider serves under its own prefix. */
  static API_HOST = "https://carerelay-api.ritechy.com";

  /** The registry's provider list, used by the consent gate in site.js. */
  static PROVIDERS_URL = "https://carerelay-api.ritechy.com/registry/api/providers";

  /** Every CareRelay site: key, name, what it does, website and network URL. */
  static SITES = [
    {key: "registry", name: "Alderbrook Care Registry", does: "Checks providers and signs patients in with CareID", origin: "https://carerelay-registry.vercel.app", network: "alderbrook_care_registry"},
    {key: "hospital", name: "Alderbrook General Hospital", does: "Emergency care, wards and specialist appointments", origin: "https://carerelay-hospital.vercel.app", network: "alderbrook_general_hospital"},
    {key: "clinic", name: "Willow Street Family Clinic", does: "GP visits, prescriptions and test orders", origin: "https://carerelay-clinic.vercel.app", network: "willow_street_clinic"},
    {key: "bloodbank", name: "Alderbrook Blood Centre", does: "Blood stock for hospitals", origin: "https://carerelay-bloodbank.vercel.app", network: "alderbrook_blood_centre"},
    {key: "donors", name: "Alderbrook Donor Circle", does: "Volunteer blood donors", origin: "https://carerelay-donors.vercel.app", network: "alderbrook_donor_circle"},
    {key: "pharmacy-linden", name: "Linden Pharmacy", does: "Small pharmacy: compounding and counselling", origin: "https://carerelay-pharmacy-linden.vercel.app", network: "linden_pharmacy"},
    {key: "pharmacy-harbour", name: "Harbourside Chemist", does: "Home delivery, lockers, click and collect", origin: "https://carerelay-pharmacy-harbour.vercel.app", network: "harbourside_chemist"},
    {key: "pharmacy-oakfield", name: "Oakfield 24h Pharmacy", does: "Open all night, emergency supply", origin: "https://carerelay-pharmacy-oakfield.vercel.app", network: "oakfield_24h_pharmacy"},
    {key: "lab", name: "Clearpath Diagnostics", does: "Blood tests and scans, home collection", origin: "https://carerelay-lab.vercel.app", network: "clearpath_diagnostics"},
    {key: "insurer", name: "Meridian Health Mutual", does: "Health plans, claims and pre-approvals", origin: "https://carerelay-insurer.vercel.app", network: "meridian_health_mutual"},
  ];

  /** The three pharmacies, by key. */
  static PHARMACIES = ["pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield"];

  /** Clinic visit reasons (the clinic's own categories). */
  static CLINIC_REASONS = {
    "check-up": "General check-up",
    "new-problem": "A new illness or symptom",
    "long-term-review": "Review of a long-term condition",
    "medication-review": "Medicine or repeat prescription review",
    "test-results": "Talk about test results",
    "vaccination": "Vaccination",
    "child-health": "Child health check",
    "mental-health": "Mental health and wellbeing",
  };

  /** Hospital departments that take appointments. */
  static HOSPITAL_DEPARTMENTS = ["cardiology", "orthopaedics", "maternity", "paediatrics", "radiology", "oncology"];

  /** Lab tests the lab books. */
  static LAB_TESTS = ["LAB-CBC", "LAB-LIPID", "LAB-HBA1C", "LAB-XRAY-CHEST", "LAB-MRI-KNEE", "CPD-TSH", "CPD-VITD", "CPD-FERRITIN"];

  /** Shared service codes (network contract, section 4). */
  static SERVICE_CODES = ["GP-VISIT", "SPEC-VISIT", "ER-VISIT", "ADMIT-DAY", "ICU-DAY", "LAB-CBC", "LAB-LIPID", "LAB-HBA1C", "LAB-XRAY-CHEST", "LAB-MRI-KNEE", "RX-DISPENSE", "BLOOD-UNIT"];

  /** Providers a pre-approval can name. */
  static CARE_PROVIDERS = ["hospital", "clinic", "lab", "pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield"];

  /**
   * :param key: A site key.
   * :return: The site, or undefined.
   */
  static site(key) {
    return HubData.SITES.find((site) => site.key === key);
  }

  /**
   * :param key: A site key.
   * :return: The organisation's name, or the key.
   */
  static nameOf(key) {
    const site = HubData.site(key);
    return site ? site.name : key;
  }

  /**
   * :param key: A site key.
   * :return: The site's public API base.
   */
  static apiBase(key) {
    return `${HubData.API_HOST}/${key}/api`;
  }

  /**
   * :return: Each site's name and page link, for the assistant.
   */
  static siteLinks() {
    return HubData.SITES.map((site) => ({name: site.name, link: `${site.origin}/`}));
  }
}
