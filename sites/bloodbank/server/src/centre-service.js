// The centre's business operations on its own database. The rules are the same module
// the page and the agents use (../../js/blood-rules.js), so the server and the page
// always agree. In the container, the Dockerfile copies those files to /app/js/.
import { timingSafeEqual } from "node:crypto";
import { BloodData } from "../../js/blood-data.js";
import { BloodRules } from "../../js/blood-rules.js";
import { CentrePage } from "../../js/centre-page.js";

/**
 * Validates requests and runs them on a repository (PgRepository or MemoryRepository).
 */
export class CentreService {
  /** Where the stock comes from, as the page and agents describe it. */
  static DATA_SOURCE = "live stock from the centre's server";

  /** The fields each request takes, with their JSON types. Nothing else is accepted. */
  static CHECK_FIELDS = {
    recipientGroup: "string",
    component: "string",
    units: "integer",
    urgency: "string",
  };

  static RESERVATION_FIELDS = {
    hospitalId: "string",
    requestReference: "string",
    recipientGroup: "string",
    unitGroup: "string",
    component: "string",
    units: "integer",
    urgency: "string",
    expectedVersion: "integer",
  };

  /** Longest string any field may hold; the rules refuse longer ones too. */
  static MAX_STRING = 64;

  /**
   * :param repo: The repository: ping, snapshot, reserve and resetDemo.
   * :param staffCode: The code staff calls need in X-Staff-Code; "" turns them off.
   */
  constructor(repo, staffCode = "") {
    this.repo = repo;
    this.staffCode = staffCode;
  }

  /**
   * Refuse a staff call without the right X-Staff-Code.
   *
   * :param headers: The request headers.
   * :return: null when allowed, else {status, body}.
   */
  staffRefusal(headers) {
    if (!this.staffCode) {
      return {status: 503, body: {ok: false, reason: "Staff tools are not configured on this server."}};
    }
    const given = Buffer.from(String(headers["x-staff-code"] || ""));
    const expected = Buffer.from(this.staffCode);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      return {status: 401, body: {ok: false, reason: "That staff code is not right."}};
    }
    return null;
  }

  /**
   * Put the demo back as it started: seed stock, no reservations, stock version 0, all
   * in one transaction.
   *
   * :param headers: The request headers.
   * :return: A promise of {status, body}.
   */
  async resetDemo(headers) {
    const refused = this.staffRefusal(headers);
    if (refused) {
      return refused;
    }
    const result = await this.repo.resetDemo(CentreService.seedRows());
    return {status: 200, body: {ok: true, reset: true, ...result}};
  }

  /**
   * The public state: the centre's facts, the stock by component and group, the board
   * rows with levels and the stock version. No reservations: they are private.
   *
   * :return: A promise of the state.
   */
  async state() {
    const snapshot = await this.repo.snapshot();
    const view = CentrePage.stateOf(snapshot, CentreService.DATA_SOURCE);
    return {ok: true, ...view, board: view.stock, stock: snapshot.stock};
  }

  /**
   * Check availability. Changes nothing.
   *
   * :param body: The parsed JSON body.
   * :return: A promise of {status, body}.
   */
  async check(body) {
    const invalid = CentreService.validate(body, CentreService.CHECK_FIELDS);
    if (invalid) {
      return {status: 400, body: invalid};
    }
    const answer = BloodRules.availability(await this.repo.snapshot(), body);
    if (!answer.ok) {
      return {status: 422, body: answer};
    }
    return {status: 200, body: {...answer, dataSource: CentreService.DATA_SOURCE}};
  }

  /**
   * Reserve units: the whole check and the stock change run in one transaction.
   *
   * :param body: The parsed JSON body.
   * :return: A promise of {status, body}.
   */
  async reserve(body) {
    const invalid = CentreService.validate(body, CentreService.RESERVATION_FIELDS);
    if (invalid) {
      return {status: 400, body: invalid};
    }
    const result = await this.repo.reserve((snapshot) => {
      const check = BloodRules.checkReservation(snapshot, body);
      if (!check.ok) {
        return check;
      }
      return {
        ok: true,
        summary: check.summary,
        record: {
          hospitalId: body.hospitalId,
          requestReference: check.summary.requestReference,
          recipientGroup: body.recipientGroup,
          unitGroup: body.unitGroup,
          component: body.component,
          units: body.units,
          urgency: body.urgency,
        },
      };
    });
    if (!result.ok) {
      // A changed version or stock taken meanwhile is a conflict; other refusals are about
      // the request itself.
      const conflict = result.field === "expectedVersion"
        || (result.field === "units" && /in stock|no longer/.test(result.reason));
      return {status: conflict ? 409 : 422, body: {ok: false, reason: result.reason, field: result.field}};
    }
    return {status: 201, body: {ok: true, code: result.code, version: result.version, ...result.summary}};
  }

  /**
   * Check a body's fields and JSON types. The rules check the values.
   *
   * :param body: The parsed body.
   * :param fields: Field name to "string" or "integer".
   * :return: null when the shape is right, else {ok: false, reason, field}.
   */
  static validate(body, fields) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return {ok: false, reason: "Send a JSON object.", field: null};
    }
    for (const key of Object.keys(body)) {
      if (!Object.hasOwn(fields, key)) {
        return {ok: false, reason: `Unknown field "${key.slice(0, 40)}".`, field: key.slice(0, 40)};
      }
    }
    for (const [key, type] of Object.entries(fields)) {
      const value = body[key];
      if (value === undefined) {
        return {ok: false, reason: `"${key}" is required.`, field: key};
      }
      if (type === "integer" && (!Number.isInteger(value) || value < 0 || value > 1_000_000)) {
        return {ok: false, reason: `"${key}" must be a whole number.`, field: key};
      }
      if (type === "string" && (typeof value !== "string" || value.length > CentreService.MAX_STRING)) {
        return {ok: false, reason: `"${key}" must be text of at most ${CentreService.MAX_STRING} characters.`, field: key};
      }
    }
    return null;
  }

  /**
   * The seed rows for a new database: one per component and group.
   *
   * :return: A list of {component, group, units}.
   */
  static seedRows() {
    const rows = [];
    for (const component of Object.keys(BloodData.COMPONENTS)) {
      for (const group of BloodData.GROUPS) {
        rows.push({component: component, group: group, units: BloodData.SEED_STOCK[component][group]});
      }
    }
    return rows;
  }
}
