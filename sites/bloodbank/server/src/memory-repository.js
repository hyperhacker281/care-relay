import { CentreService } from "./centre-service.js";
import { newCode } from "./codes.js";

/**
 * The centre's data in memory, with the same interface as PgRepository. Used by the
 * tests, which run without Postgres. Operations run one at a time, like the database's
 * row lock.
 */
export class MemoryRepository {
  constructor() {
    this.stock = {};
    for (const row of CentreService.seedRows()) {
      this.stock[row.component] ??= {};
      this.stock[row.component][row.group] = row.units;
    }
    this.version = 0;
    this.reservations = [];
    this.queue = Promise.resolve();
  }

  /** Nothing to create. */
  async migrate() {}

  /** Always reachable. */
  async ping() {
    return true;
  }

  /** Nothing to close. */
  async close() {}

  /**
   * :return: A promise of a copy of {stock, version}.
   */
  async snapshot() {
    return structuredClone({stock: this.stock, version: this.version});
  }

  /**
   * Put the seed stock back, drop every reservation and set the version to 0.
   *
   * :param rows: The seed rows: {component, group, units}.
   * :return: A promise of {stockLines, version}.
   */
  resetDemo(rows) {
    const run = async () => {
      for (const row of rows) {
        this.stock[row.component][row.group] = row.units;
      }
      this.reservations = [];
      this.version = 0;
      return {stockLines: rows.length, version: 0};
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /**
   * Check and reserve in one step.
   *
   * :param decide: Called with the snapshot; returns {ok: false, ...} or
   *   {ok: true, record, summary}.
   * :return: A promise of the refusal, or {ok: true, code, version, summary}.
   */
  reserve(decide) {
    const run = async () => {
      const decision = decide(await this.snapshot());
      if (!decision.ok) {
        return decision;
      }
      const record = decision.record;
      let code;
      do {
        code = newCode();
      } while (this.reservations.some((existing) => existing.code === code));
      this.stock[record.component][record.unitGroup] -= record.units;
      this.reservations.push({code: code, ...record, createdAt: new Date().toISOString()});
      this.version += 1;
      return {ok: true, code: code, version: this.version, summary: decision.summary};
    };
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
}
