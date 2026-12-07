import { RegistryData } from "./registry-data.js";

/**
 * The registry's rules: how an origin is read, when a site counts as verified, and how
 * the directory is searched. The page, the bridge and the server all use these, so a
 * check gives the same answer everywhere.
 *
 * Each function refuses bad input by returning {ok: false, reason, field}.
 */
export class RegistryRules {
  /** Longest origin or URL accepted, in characters. */
  static MAX_ORIGIN = 200;

  /** Longest name search accepted, in characters. */
  static MAX_NAME = 80;

  /**
   * Read the origin from what a visitor pasted: an origin, a full URL such as a network
   * URL, or a bare host name (https is assumed).
   *
   * :param text: The pasted text.
   * :return: {ok: true, origin} or {ok: false, reason, field}.
   */
  static normalizeOrigin(text) {
    const refuse = (reason) => ({ok: false, reason: reason, field: "origin"});
    if (typeof text !== "string" || !text.trim()) {
      return refuse("Enter a site's address, such as https://carerelay-hospital.vercel.app.");
    }
    const trimmed = text.trim();
    if (trimmed.length > RegistryRules.MAX_ORIGIN) {
      return refuse(`An address can have at most ${RegistryRules.MAX_ORIGIN} characters.`);
    }
    if (/\s/.test(trimmed)) {
      return refuse("An address cannot contain spaces.");
    }
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let url;
    try {
      url = new URL(withScheme);
    } catch (error) {
      return refuse("That is not a web address. Use one such as https://carerelay-hospital.vercel.app.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      return refuse("Only http and https addresses can be checked.");
    }
    if (url.username || url.password) {
      return refuse("An address with a user name or password in it is never a registered site.");
    }
    return {ok: true, origin: url.origin};
  }

  /**
   * The listing as an assistant or the page sees it: everything but the key itself.
   *
   * :param listing: A listing.
   * :return: A copy without publicJwk.
   */
  static summary(listing) {
    const {publicJwk, ...rest} = listing;
    return {...rest, typeLabel: RegistryData.TYPES[listing.type] || listing.type, statusLabel: RegistryData.STATUSES[listing.status] || listing.status};
  }

  /**
   * Check whether an origin belongs to a verified provider.
   *
   * :param listings: Every listing.
   * :param text: The origin, URL or host to check.
   * :return: {ok: true, origin, verified, provider, answer, note?} or a refusal. provider
   *   is the full listing (with its key) or null.
   */
  static verify(listings, text) {
    const read = RegistryRules.normalizeOrigin(text);
    if (!read.ok) {
      return read;
    }
    const origin = read.origin;
    const provider = listings.find((listing) => listing.origin === origin) || null;
    const verified = Boolean(provider && provider.status === "verified");
    let answer;
    if (verified) {
      answer = `${origin} is ${provider.name}, a verified ${(RegistryData.TYPES[provider.type] || provider.type).toLowerCase()} (licence ${provider.licenceId}).`;
    } else if (provider) {
      answer = `${origin} is ${provider.name}, but its listing is ${provider.status}. Do not trust its signed messages.`;
    } else {
      answer = `${origin} is not a registered provider. Treat it as unknown.`;
    }
    const result = {ok: true, origin: origin, verified: verified, provider: provider, answer: answer};
    if (!provider && RegistryData.KNOWN_APPS[origin]) {
      result.note = RegistryData.KNOWN_APPS[origin];
    }
    if (!provider && read.origin.startsWith("http:")) {
      result.note = "Registered sites use https only.";
    }
    return result;
  }

  /**
   * Search the directory by type, name and status.
   *
   * :param listings: Every listing.
   * :param args: type (or "any"), name (part of the name, any case), status (or "any").
   * :return: {ok: true, count, providers, filters} or a refusal.
   */
  static find(listings, args = {}) {
    const type = args.type ?? "any";
    const status = args.status ?? "any";
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (type !== "any" && !Object.hasOwn(RegistryData.TYPES, type)) {
      return {ok: false, reason: `Unknown provider type. Use one of: ${Object.keys(RegistryData.TYPES).join(", ")}.`, field: "type"};
    }
    if (status !== "any" && !Object.hasOwn(RegistryData.STATUSES, status)) {
      return {ok: false, reason: "Unknown status. Use verified or suspended.", field: "status"};
    }
    if (args.name !== undefined && typeof args.name !== "string") {
      return {ok: false, reason: "The name search must be text.", field: "name"};
    }
    if (name.length > RegistryRules.MAX_NAME) {
      return {ok: false, reason: `A name search can have at most ${RegistryRules.MAX_NAME} characters.`, field: "name"};
    }
    const needle = name.toLowerCase();
    const providers = listings.filter((listing) => (type === "any" || listing.type === type)
      && (status === "any" || listing.status === status)
      && (!needle || listing.name.toLowerCase().includes(needle)));
    return {ok: true, count: providers.length, providers: providers, filters: {type: type, name: name, status: status}};
  }

  /**
   * Count the listings by type and status.
   *
   * :param listings: Every listing.
   * :return: {total, verified, suspended, byType}.
   */
  static counts(listings) {
    const byType = {};
    for (const type of Object.keys(RegistryData.TYPES)) {
      byType[type] = listings.filter((listing) => listing.type === type).length;
    }
    return {
      total: listings.length,
      verified: listings.filter((listing) => listing.status === "verified").length,
      suspended: listings.filter((listing) => listing.status === "suspended").length,
      byType: byType,
    };
  }
}
