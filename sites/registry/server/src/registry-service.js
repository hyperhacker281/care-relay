import { createHmac, randomBytes } from "node:crypto";
import { RegistryData } from "../../js/registry-data.js";
import { RegistryRules } from "../../js/registry-rules.js";
import { Passwords } from "./passwords.js";

/**
 * The registry's operations, independent of HTTP. Each returns {status, body}.
 */
export class RegistryService {
  /** The one answer for every failed sign-in, so it tells nothing about which part was wrong. */
  static LOGIN_REFUSED = "The patient ID or password is not right.";

  /**
   * :param repo: The repository.
   * :param signer: The CareIdSigner.
   * :param auditSalt: The secret for hashing client addresses in the audit log.
   */
  constructor(repo, signer, auditSalt = null) {
    this.repo = repo;
    this.signer = signer;
    this.auditSalt = auditSalt || randomBytes(32).toString("hex");
  }

  /** :return: Every listing with its public key, as a plain list. */
  async providers() {
    return {status: 200, body: await this.repo.listProviders()};
  }

  /** :return: The changelog, oldest first. */
  async changelog() {
    return {status: 200, body: await this.repo.changelog()};
  }

  /** :return: The CareID public keys. */
  jwks() {
    return {status: 200, body: this.signer.jwks(), headers: {"cache-control": "public, max-age=600"}};
  }

  /**
   * Check a site by origin, or a provider by site key.
   *
   * :param query: URLSearchParams with origin or key.
   * :return: {verified, provider, origin?, answer?, note?}.
   */
  async verify(query) {
    const origin = query.get("origin");
    const key = query.get("key");
    if ((origin === null) === (key === null)) {
      return RegistryService.refuse(422, "Give exactly one of origin or key.", "origin");
    }
    const listings = await this.repo.listProviders();
    if (key !== null) {
      const provider = listings.find((listing) => listing.key === key) || null;
      return {status: 200, body: {verified: Boolean(provider && provider.status === "verified"), provider: provider, key: key.slice(0, 64)}};
    }
    const checked = RegistryRules.verify(listings, origin);
    if (!checked.ok) {
      return RegistryService.refuse(422, checked.reason, checked.field);
    }
    const body = {verified: checked.verified, provider: checked.provider, origin: checked.origin, answer: checked.answer};
    if (checked.note) {
      body.note = checked.note;
    }
    return {status: 200, body: body};
  }

  /**
   * Check a sign-in body's shape.
   *
   * :param body: The parsed body.
   * :return: null, or a refusal answer.
   */
  static loginShape(body) {
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return RegistryService.refuse(422, "Send {patientId, password}.", "patientId");
    }
    for (const name of Object.keys(body)) {
      if (!["patientId", "password", "scope"].includes(name)) {
        return RegistryService.refuse(422, `Unknown field: ${name.slice(0, 40)}.`, name.slice(0, 40));
      }
    }
    if (typeof body.patientId !== "string" || body.patientId.length < 1 || body.patientId.length > 32) {
      return RegistryService.refuse(422, "patientId must be text of 1 to 32 characters.", "patientId");
    }
    if (typeof body.password !== "string" || body.password.length < 1 || body.password.length > 128) {
      return RegistryService.refuse(422, "password must be text of 1 to 128 characters.", "password");
    }
    if (body.scope !== undefined) {
      const known = Object.keys(RegistryData.SCOPES);
      if (!Array.isArray(body.scope) || body.scope.length < 1 || body.scope.length > known.length
        || body.scope.some((scope) => !known.includes(scope)) || new Set(body.scope).size !== body.scope.length) {
        return RegistryService.refuse(422, `scope must be a list of distinct scopes from: ${known.join(", ")}.`, "scope");
      }
    }
    return null;
  }

  /**
   * Sign a patient in and issue a CareID token.
   *
   * :param body: {patientId, password, scope?}.
   * :param clientKey: Who is asking, for the audit log (only its keyed hash is kept).
   * :return: 200 {ok, token, tokenType, expiresAt, patient: {id, name}, scope}, or 401
   *   with one generic reason.
   */
  async login(body, clientKey) {
    const shape = RegistryService.loginShape(body);
    if (shape) {
      return shape;
    }
    const id = body.patientId.trim().toUpperCase();
    const wellFormed = /^CR-\d{4}$/.test(id);
    const patient = wellFormed ? await this.repo.findPatient(id) : null;
    // Check a password either way, so an unknown ID takes as long as a wrong password.
    const matches = await Passwords.check(body.password, patient ? patient.passwordHash : await Passwords.dummy());
    const ok = Boolean(patient && matches);
    await this.repo.recordLogin({patientId: wellFormed ? id : null, ok: ok, ipHash: this.hashClient(clientKey)});
    if (!ok) {
      return RegistryService.refuse(401, RegistryService.LOGIN_REFUSED);
    }
    const scope = body.scope ? Object.keys(RegistryData.SCOPES).filter((name) => body.scope.includes(name)) : Object.keys(RegistryData.SCOPES);
    const issued = this.signer.issue(patient, scope);
    return {
      status: 200,
      body: {ok: true, token: issued.token, tokenType: "Bearer", expiresAt: issued.expiresAt, patient: {id: patient.id, name: patient.name}, scope: scope},
    };
  }

  /**
   * Issue a fresh token for the person a valid token belongs to.
   *
   * :param claims: The checked claims of the current token.
   * :return: 200 {ok, token, tokenType, expiresAt, patient, scope}.
   */
  refresh(claims) {
    const issued = this.signer.issue({id: claims.sub, name: claims.name, guardianOf: claims.guardian_of || []}, claims.scope);
    return {status: 200, body: {ok: true, token: issued.token, tokenType: "Bearer", expiresAt: issued.expiresAt, patient: {id: claims.sub, name: claims.name}, scope: claims.scope}};
  }

  /**
   * Say whether a token is active (for debugging).
   *
   * :param body: {token}.
   * :return: {active, sub, scope, exp, guardian_of?} or {active: false}.
   */
  introspect(body) {
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((name) => name !== "token") || typeof body.token !== "string" || body.token.length > 4096) {
      return RegistryService.refuse(422, "Send {token} with the token as text.", "token");
    }
    const claims = this.signer.check(body.token);
    if (!claims) {
      return {status: 200, body: {active: false}};
    }
    const answer = {active: true, sub: claims.sub, scope: claims.scope, exp: claims.exp};
    if (Array.isArray(claims.guardian_of)) {
      answer.guardian_of = claims.guardian_of;
    }
    return {status: 200, body: answer};
  }

  /**
   * :param clientKey: The client's address.
   * :return: A keyed hash, 16 hex characters.
   */
  hashClient(clientKey) {
    return createHmac("sha256", this.auditSalt).update(String(clientKey)).digest("hex").slice(0, 16);
  }

  /**
   * :param status: The HTTP status.
   * :param reason: The reason.
   * :param field: The field, if any.
   * :return: A refusal answer.
   */
  static refuse(status, reason, field = undefined) {
    const body = {ok: false, reason: reason};
    if (field) {
      body.field = field;
    }
    return {status: status, body: body};
  }
}
