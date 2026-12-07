import { Jws } from "./jws.js";

/**
 * Checks CareID tokens from the Alderbrook Care Registry against its JWKS (cached for
 * 10 minutes): signature, issuer, audience, expiry and scope. A request for private data
 * carries one as "Authorization: Bearer <token>".
 */
export class CareIdVerifier {
  static ISSUER = "https://carerelay-registry.vercel.app";
  static AUDIENCE = "carerelay";
  static JWKS_URL = "https://carerelay-api.ritechy.com/registry/api/jwks";
  static CACHE_MS = 10 * 60 * 1000;
  /** Unknown kids refetch the keys at most this often. */
  static REFETCH_MS = 60 * 1000;

  /**
   * :param options: jwksUrl, fetchFn, now (ms clock), jwks (async function returning
   *   {keys}, for tests).
   */
  constructor(options = {}) {
    this.jwksUrl = options.jwksUrl || CareIdVerifier.JWKS_URL;
    this.fetchFn = options.fetchFn || fetch;
    this.now = options.now || Date.now;
    this.loadJwks = options.jwks || this.fetchJwks.bind(this);
    this.keys = new Map();
    this.loadedAt = 0;
  }

  /**
   * :return: A promise of the registry's {keys}.
   */
  async fetchJwks() {
    const response = await this.fetchFn(this.jwksUrl, {headers: {accept: "application/json"}, signal: AbortSignal.timeout(5000)});
    if (!response.ok) {
      throw new Error(`JWKS answered ${response.status}`);
    }
    return response.json();
  }

  /**
   * :param kid: The token's key id.
   * :return: A promise of the public JWK, or undefined.
   */
  async key(kid) {
    const age = this.now() - this.loadedAt;
    if (age > CareIdVerifier.CACHE_MS || (!this.keys.has(kid) && age > CareIdVerifier.REFETCH_MS)) {
      try {
        const jwks = await this.loadJwks();
        this.keys = new Map((jwks.keys || []).filter((jwk) => jwk && jwk.kid).map((jwk) => [jwk.kid, jwk]));
        this.loadedAt = this.now();
      } catch (error) {
        // Keep the keys we have; a token signed with an unknown key is refused below.
      }
    }
    return this.keys.get(kid);
  }

  /**
   * Check a request's bearer token.
   *
   * :param header: The Authorization header.
   * :param scope: The scope the endpoint needs.
   * :return: A promise of {ok: true, identity: {sub, scope, guardianOf}} or
   *   {ok: false, status, reason}.
   */
  async verify(header, scope) {
    const match = /^Bearer\s+(\S+)$/i.exec(String(header || ""));
    if (!match) {
      return {ok: false, status: 401, reason: "Sign in with CareID: send Authorization: Bearer <CareID token>."};
    }
    const parsed = Jws.parse(match[1]);
    const jwk = parsed && typeof parsed.header.kid === "string" ? await this.key(parsed.header.kid) : undefined;
    if (!jwk || !Jws.verifyWith(parsed, jwk)) {
      return {ok: false, status: 401, reason: "The CareID token is not valid."};
    }
    let claims;
    try {
      claims = JSON.parse(parsed.payloadText);
    } catch (error) {
      return {ok: false, status: 401, reason: "The CareID token is not valid."};
    }
    const seconds = Math.floor(this.now() / 1000);
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== CareIdVerifier.ISSUER || !audience.includes(CareIdVerifier.AUDIENCE)
      || typeof claims.sub !== "string" || !/^CR-\d{4}$/.test(claims.sub)) {
      return {ok: false, status: 401, reason: "The CareID token is not valid."};
    }
    if (!Number.isInteger(claims.exp) || claims.exp + 30 < seconds) {
      return {ok: false, status: 401, reason: "The CareID token has expired. Sign in again."};
    }
    const scopes = Array.isArray(claims.scope) ? claims.scope : String(claims.scope || "").split(" ");
    if (!scopes.includes(scope)) {
      return {ok: false, status: 403, reason: `The CareID token does not allow ${scope}.`};
    }
    const guardianOf = Array.isArray(claims.guardian_of) ? claims.guardian_of.filter((id) => /^CR-\d{4}$/.test(id)) : [];
    return {ok: true, identity: {sub: claims.sub, scope: scopes, guardianOf: guardianOf}};
  }
}
