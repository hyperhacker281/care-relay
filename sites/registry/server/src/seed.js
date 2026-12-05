import { readFileSync } from "node:fs";
import { RegistryData } from "../../js/registry-data.js";

/**
 * The registry's seed: every listing with its public key, from seed/public-keys.json
 * (a copy of docs/public-keys.json), the demo patients from seed/patients.json, and the
 * changelog. The database is filled from it once; later registry decisions are kept.
 */
export class Seed {
  /**
   * :return: The public keys by site key.
   */
  static keys() {
    return JSON.parse(readFileSync(process.env.CARERELAY_PUBLIC_KEYS_FILE || new URL("../seed/public-keys.json", import.meta.url), "utf8"));
  }

  /**
   * :return: Every listing, verified, with its public key, in directory order.
   * :raises Error: When a provider has no key in the seed, or the key id does not match.
   */
  static providers() {
    const keys = Seed.keys();
    return RegistryData.PROVIDERS.map((provider) => {
      const key = keys[provider.key];
      const listing = RegistryData.listing(provider, "verified", key ? {...key} : null);
      if (!key || key.kid !== listing.kid) {
        throw new Error(`The seed has no matching public key for ${provider.key}.`);
      }
      return listing;
    });
  }

  /**
   * :return: The demo patients, with their demo passwords (hashed before storing).
   */
  static patients() {
    return JSON.parse(readFileSync(new URL("../seed/patients.json", import.meta.url), "utf8"));
  }

  /** The one account that exists in the default (clean) state. */
  static DEFAULT_PATIENT = "CR-1001";

  /**
   * :param demo: True for the full demo seed (every demo patient), false for the clean
   *   default (only CR-1001, name and date of birth, nothing else).
   * :return: The patients to create.
   */
  static patientsFor(demo) {
    const passwords = JSON.parse(process.env.CARERELAY_PATIENT_PASSWORDS || "{}");
    const all = Seed.patients().flatMap(patient => {
      const password = passwords[patient.id];
      return typeof password === "string" && password.length >= 12 ? [{...patient, demoPassword: password}] : [];
    });
    return demo ? all : all.filter((p) => p.id === Seed.DEFAULT_PATIENT).map((p) => ({...p, guardianOf: []}));
  }

  /**
   * :return: The registry's public CareID key as published in the seed.
   */
  static careIdKey() {
    return Seed.keys().registry;
  }

  /**
   * :return: The changelog, oldest first.
   */
  static changelog() {
    return structuredClone(RegistryData.CHANGELOG);
  }
}
