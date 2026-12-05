import { CareSeed } from "./care-seed.js";
import { CareTables } from "./care-tables.js";
import { Passwords } from "./passwords.js";
import { Seed } from "./seed.js";

/**
 * The registry's data in memory, with the same interface as PgRepository. Used by the
 * tests, which run without Postgres.
 */
export class MemoryRepository {
  constructor() {
    this.providers = Seed.providers();
    this.patients = new Map();
    this.audit = [];
    this.log = Seed.changelog();
    this.emptyCare();
  }

  /** Empty the v2 tables and restart their serials. */
  emptyCare() {
    this.tables = {};
    this.serials = {};
    for (const name of CareTables.RESET_ORDER) {
      this.tables[name] = new Map();
      this.serials[name] = 0;
    }
  }

  /**
   * :param list: Seed patients with demoPassword; their passwords are hashed here.
   */
  async addPatients(list) {
    for (const patient of list) {
      this.patients.set(patient.id, {id: patient.id, name: patient.name, dob: patient.dob, guardianOf: patient.guardianOf, passwordHash: await Passwords.hash(patient.demoPassword)});
    }
  }

  /** With no accounts yet, create the clean default: the one empty CR-1001 account. */
  async migrate() {
    if (this.patients.size === 0) {
      await this.addPatients(Seed.patientsFor(false));
    }
  }

  /**
   * Put the data back to a seed and empty the login audit.
   *
   * :param options: {demo}: true for the full demo seed, false (default) for the clean
   *   default (one empty account).
   * :return: A promise of {providers, patients, changelog} row counts.
   */
  async resetDemo({demo = false} = {}) {
    this.providers = Seed.providers();
    this.patients = new Map();
    this.audit = [];
    this.log = Seed.changelog();
    this.emptyCare();
    await this.addPatients(Seed.patientsFor(demo));
    if (demo) {
      await CareSeed.write(this);
    }
    return {providers: this.providers.length, patients: this.patients.size, changelog: this.log.length};
  }

  async ping() {
    return true;
  }

  async close() {}

  /** :return: A promise of every listing, a copy. */
  async listProviders() {
    return structuredClone(this.providers);
  }

  /** :return: A promise of the changelog, oldest first. */
  async changelog() {
    return structuredClone(this.log);
  }

  /**
   * :param id: A patient ID.
   * :return: A promise of the patient with passwordHash, or null.
   */
  async findPatient(id) {
    const found = this.patients.get(id);
    return found ? structuredClone(found) : null;
  }

  /**
   * :param entry: {patientId, ok, ipHash}.
   */
  async recordLogin(entry) {
    this.audit.push({...entry, at: new Date().toISOString()});
  }

  // ---- generic v2 table access (same interface as PgRepository) ------------------------

  /**
   * :param name: A table from CareTables.DEFS.
   * :return: The Map that holds it (patients share the CareID map).
   */
  store(name) {
    CareTables.def(name);
    return name === "patients" ? this.patients : this.tables[name];
  }

  /**
   * Copy a row so callers cannot change the stored one, keeping only the table's fields.
   *
   * :param name: The table.
   * :param row: A stored row.
   * :param omit: Fields to leave out.
   * :return: The copy.
   */
  static copy(name, row, omit = []) {
    const out = {};
    for (const field of CareTables.def(name).fields) {
      if (omit.includes(field)) {
        continue;
      }
      const value = row[field];
      if (Array.isArray(value)) {
        out[field] = [...value];
      } else if (value && typeof value === "object" && !Buffer.isBuffer(value)) {
        out[field] = JSON.parse(JSON.stringify(value));
      } else {
        out[field] = value === undefined ? null : value;
      }
    }
    return out;
  }

  /**
   * :param name: The table.
   * :param where: Field equalities.
   * :param options: {omit: [fields]}.
   * :return: A promise of the matching rows, by key.
   */
  async rows(name, where = {}, options = {}) {
    const found = [...this.store(name).values()].filter((row) => Object.entries(where).every(([field, value]) => row[field] === value));
    const key = CareTables.def(name).key;
    found.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0));
    return found.map((row) => MemoryRepository.copy(name, row, options.omit || []));
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :return: A promise of the row, or null.
   */
  async row(name, key) {
    const found = this.store(name).get(key);
    return found ? MemoryRepository.copy(name, found) : null;
  }

  /**
   * :param name: The table.
   * :param values: The fields to set.
   * :return: A promise of the new row.
   * :raises Error: With code "23505" when the key or a unique set is taken.
   */
  async insert(name, values) {
    const def = CareTables.def(name);
    const now = new Date().toISOString();
    const row = {createdAt: now, updatedAt: now, ...values};
    if (def.serial) {
      this.serials[name] += 1;
      row[def.key] = this.serials[name];
    }
    if (name === "recordCopies" && [...this.tables.recordCopies.values()].some((r) => r.issuerKey === row.issuerKey && r.issuerRef === row.issuerRef && r.version === row.version)) {
      throw Object.assign(new Error("duplicate record version"), {code: "23505"});
    }
    if (this.store(name).has(row[def.key])) {
      throw Object.assign(new Error("duplicate key"), {code: "23505"});
    }
    this.store(name).set(row[def.key], MemoryRepository.copy(name, row));
    return MemoryRepository.copy(name, row);
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :param values: The fields to change.
   * :return: A promise of the changed row, or null when there is none.
   */
  async update(name, key, values) {
    const store = this.store(name);
    const found = store.get(key);
    if (!found) {
      return null;
    }
    const changed = {...found, ...values};
    if (CareTables.def(name).fields.includes("updatedAt")) {
      changed.updatedAt = new Date().toISOString();
    }
    // Keep the CareID fields (passwordHash) on a patient.
    store.set(key, name === "patients" ? {...found, ...MemoryRepository.copy(name, changed)} : MemoryRepository.copy(name, changed));
    return MemoryRepository.copy(name, store.get(key));
  }

  /**
   * :param name: The table.
   * :param key: The primary key.
   * :return: A promise of true when a row was removed.
   */
  async remove(name, key) {
    return this.store(name).delete(key);
  }
}
