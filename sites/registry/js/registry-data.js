/**
 * The Alderbrook Care Registry's published records: the provider listings, the public
 * changelog of registry decisions, the CareID scopes and the registry's own facts.
 *
 * The page shows these when the registry's server cannot be reached (the published
 * snapshot), and the server seeds its own database from them, together with the public
 * keys in server/seed/public-keys.json. Everything here is fictional.
 */
export class RegistryData {
  /** The registry's own origin: the CareID token issuer. */
  static SITE_ORIGINS = {
    "bloodbank": "https://bloodbank.care.example.invalid",
    "clinic": "https://clinic.care.example.invalid",
    "donors": "https://donors.care.example.invalid",
    "hospital": "https://hospital.care.example.invalid",
    "hub": "https://hub.care.example.invalid",
    "insurer": "https://insurer.care.example.invalid",
    "lab": "https://lab.care.example.invalid",
    "pharmacy-harbour": "https://pharmacy-harbour.care.example.invalid",
    "pharmacy-linden": "https://pharmacy-linden.care.example.invalid",
    "pharmacy-oakfield": "https://pharmacy-oakfield.care.example.invalid",
    "registry": "https://registry.care.example.invalid"
  };
  static ISSUER = "https://registry.care.example.invalid";

  /** The public API host every CareRelay server answers on. */
  static API_HOST = "https://api.care.example.invalid";

  /** The kid of the registry's CareID signing key. */
  static CAREID_KID = "careid-registry-2026-11";

  /** Provider types, with the label the page shows. */
  static TYPES = {
    registry: "Registry",
    hospital: "Hospital",
    clinic: "Clinic",
    blood_centre: "Blood centre",
    donor_network: "Donor network",
    pharmacy: "Pharmacy",
    laboratory: "Laboratory",
    insurer: "Insurer",
  };

  /** Listing statuses, with the label the page shows. */
  static STATUSES = {
    verified: "Verified",
    suspended: "Suspended",
  };

  /**
   * The provider listings, without their public keys (the server adds those). Each
   * provider's network URL is its origin plus its network name.
   */
  static PROVIDERS = [
    {key: "registry", name: "Alderbrook Care Registry", type: "registry", network: "alderbrook_care_registry", licenceId: "ACR-RG-0001", verifiedSince: "2026-11-01"},
    {key: "hospital", name: "Alderbrook General Hospital", type: "hospital", network: "alderbrook_general_hospital", licenceId: "ACR-HO-0102", verifiedSince: "2026-11-03"},
    {key: "clinic", name: "Willow Street Family Clinic", type: "clinic", network: "willow_street_clinic", licenceId: "ACR-GP-0215", verifiedSince: "2026-11-03"},
    {key: "bloodbank", name: "Alderbrook Blood Centre", type: "blood_centre", network: "alderbrook_blood_centre", licenceId: "ACR-BC-0031", verifiedSince: "2026-11-02"},
    {key: "donors", name: "Alderbrook Donor Circle", type: "donor_network", network: "alderbrook_donor_circle", licenceId: "ACR-DN-0044", verifiedSince: "2026-11-04"},
    {key: "pharmacy-linden", name: "Linden Pharmacy", type: "pharmacy", network: "linden_pharmacy", licenceId: "ACR-PH-0417", verifiedSince: "2026-11-04"},
    {key: "pharmacy-harbour", name: "Harbourside Chemist", type: "pharmacy", network: "harbourside_chemist", licenceId: "ACR-PH-0422", verifiedSince: "2026-11-04"},
    {key: "pharmacy-oakfield", name: "Oakfield 24h Pharmacy", type: "pharmacy", network: "oakfield_24h_pharmacy", licenceId: "ACR-PH-0438", verifiedSince: "2026-11-05"},
    {key: "lab", name: "Clearpath Diagnostics", type: "laboratory", network: "clearpath_diagnostics", licenceId: "ACR-LB-0156", verifiedSince: "2026-11-05"},
    {key: "insurer", name: "Meridian Health Mutual", type: "insurer", network: "meridian_health_mutual", licenceId: "ACR-IN-0089", verifiedSince: "2026-11-06"},
  ];

  /**
   * Sites of the network that are not providers: they hold no provider key, so the
   * registry does not list them, but a check of their origin says what they are.
   */
  static KNOWN_APPS = {
    "https://hub.care.example.invalid": "The CareRelay patient hub: a browser-only app that patients use. It is not a provider, holds no provider key and sends no signed messages, so it is not listed.",
  };

  /** The public changelog of registry decisions, oldest first. */
  static CHANGELOG = [
    {date: "2026-11-01", decision: "Registry opened. CareID signing key careid-registry-2026-11 published."},
    {date: "2026-11-02", decision: "Alderbrook Blood Centre verified (ACR-BC-0031)."},
    {date: "2026-11-03", decision: "Alderbrook General Hospital (ACR-HO-0102) and Willow Street Family Clinic (ACR-GP-0215) verified."},
    {date: "2026-11-04", decision: "Alderbrook Donor Circle (ACR-DN-0044), Linden Pharmacy (ACR-PH-0417) and Harbourside Chemist (ACR-PH-0422) verified."},
    {date: "2026-11-05", decision: "Oakfield 24h Pharmacy (ACR-PH-0438) and Clearpath Diagnostics (ACR-LB-0156) verified."},
    {date: "2026-11-06", decision: "Meridian Health Mutual verified (ACR-IN-0089). All provider keys for 2026-11 registered."},
  ];

  /** The CareID scopes a token can carry, with what each allows. */
  static SCOPES = {
    "records:read": "See the patient's own records at any provider.",
    "appointments:write": "Book or change the patient's appointments.",
    "prescriptions:send": "Let a clinic send a prescription to the pharmacy the patient picked.",
    "claims:submit": "Let the patient send items from their own claim basket to their insurer. Providers never send claims themselves.",
    "consent:share": "Let one provider pass the patient's data to another provider.",
  };

  /** How long a CareID token lasts, in seconds. */
  static TOKEN_SECONDS = 28800;

  /** The registry's facts, which the page shows and the read action returns. */
  static FACTS = {
    demo: "This is a fictional demo site. Every organisation, person and record here is made up. Nothing here is medical advice.",
    role: "The Alderbrook Care Registry keeps the list of verified care providers in Alderbrook and their public signing keys, and runs CareID, the patient sign-in the providers trust.",
    address: "Civic Hall, 1 Market Square, Alderbrook",
    phone: "+00 555 0100",
    hours: "Registry desk: Monday to Friday, 09:00 to 16:00",
    listing: "Providers are listed only after the registry checks their licence and registers their public key. A listing is changed only by a registry decision, published in the changelog.",
    privacy: "The registry never shares patient records. CareID tokens go only to the patient's own browser, never to an assistant.",
  };

  /** The site's other pages, which the read action points visitors to. */
  static PAGES = {
    directory: "./#directory",
    checkSite: "./#check",
    careid: "./careid.html",
    howItWorks: "./how.html",
  };

  /**
   * Build one provider's full listing.
   *
   * :param provider: A row of PROVIDERS.
   * :param status: verified or suspended.
   * :param publicJwk: The public key, or null when it is not known here.
   * :return: The listing as the registry API gives it.
   */
  static listing(provider, status = "verified", publicJwk = null) {
    const origin = RegistryData.SITE_ORIGINS[provider.key];
    return {
      key: provider.key,
      name: provider.name,
      type: provider.type,
      origin: origin,
      networkUrl: `${origin}/${provider.network}`,
      apiBase: `${RegistryData.API_HOST}/${provider.key}/api`,
      licenceId: provider.licenceId,
      status: status,
      kid: provider.type === "registry" ? RegistryData.CAREID_KID : `provider-${provider.key}-2026-11`,
      publicJwk: publicJwk,
      verifiedSince: provider.verifiedSince,
    };
  }

  /**
   * The published snapshot of every listing, without keys.
   *
   * :return: A fresh list.
   */
  static snapshot() {
    return RegistryData.PROVIDERS.map((provider) => RegistryData.listing(provider));
  }
}
