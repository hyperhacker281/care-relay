import { RegistryData } from "./registry-data.js";
import { RegistryRules } from "./registry-rules.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute. All three are reads: the registry's listings
 * change only by a registry decision, and CareID sign-in is never an agent action.
 */
export class ActionSchemas {
  /**
   * The read of the registry's facts, listings, scopes and changelog.
   *
   * :return: The definition without execute.
   */
  static registryState() {
    return {
      name: "get_registry_state",
      description: "Read the Alderbrook Care Registry: its facts (address, phone, hours, how listing works, privacy), its pages, every listed provider (name, type, origin, network URL, API base, licence ID, status, key id, verified since), counts by type, the CareID scopes and the changelog of registry decisions. Changes nothing. Call it before answering about the registry, CareID or the providers, and again in each turn that needs it.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * The directory search.
   *
   * :return: The definition without execute.
   */
  static findProviders() {
    return {
      name: "find_providers",
      description: "Search the provider directory by type, part of the name and status. Returns the matching listings with origin, network URL, licence ID and status. Changes nothing, not even the page's own filter.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          type: {
            type: "string",
            enum: ["any", ...Object.keys(RegistryData.TYPES)],
            description: "Provider type, or any. Default any.",
          },
          name: {
            type: "string",
            maxLength: RegistryRules.MAX_NAME,
            description: "Part of the provider's name, from the visitor, any case. Leave out to match every name.",
          },
          status: {
            type: "string",
            enum: ["any", ...Object.keys(RegistryData.STATUSES)],
            description: "verified, suspended or any. Default any.",
          },
        },
      },
    };
  }

  /**
   * The check of one site.
   *
   * :return: The definition without execute.
   */
  static verifyOrigin() {
    return {
      name: "verify_origin",
      description: "Check whether a web address belongs to a verified provider. Takes an origin, a full URL such as a network URL, or a host name, and answers verified true or false with the listing it matched, or none. Only a verified listing may be trusted. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["origin"],
        properties: {
          origin: {
            type: "string",
            minLength: 1,
            maxLength: RegistryRules.MAX_ORIGIN,
            description: "The address to check, exactly as the visitor gave it.",
          },
        },
      },
    };
  }
}
