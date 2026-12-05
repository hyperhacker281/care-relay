import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from "node:crypto";
import { RegistryData } from "../../js/registry-data.js";

/**
 * Issues and checks CareID tokens: compact JWS, ES256, with the registry's signing key.
 *
 * Payload: iss (the registry's origin), sub (patient ID), name, scope (list), aud
 * "carerelay", iat, exp (15 minutes later), jti, and guardian_of (list of dependants'
 * patient IDs) when the patient is a guardian.
 */
export class CareIdSigner {
  /** The audience every CareRelay provider checks. */
  static AUDIENCE = "carerelay";

  /**
   * :param privateJwk: The registry's private EC P-256 JWK, with kid. Either an object or
   *   the JSON text (REGISTRY_SIGNING_JWK).
   * :param options: issuer, lifetimeSeconds, now (seconds clock), for tests.
   * :raises Error: When the key is not a usable P-256 private JWK with a kid. The message
   *   never contains the key.
   */
  constructor(privateJwk, options = {}) {
    let jwk = privateJwk;
    if (typeof jwk === "string") {
      try {
        jwk = JSON.parse(jwk);
      } catch (error) {
        throw new Error("The signing key is not valid JSON.");
      }
    }
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.d !== "string" || typeof jwk.kid !== "string" || !jwk.kid) {
      throw new Error("The signing key must be an EC P-256 private JWK with a kid.");
    }
    try {
      this.privateKey = createPrivateKey({key: {kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d}, format: "jwk"});
      this.publicKey = createPublicKey(this.privateKey);
    } catch (error) {
      throw new Error("The signing key could not be loaded.");
    }
    const exported = this.publicKey.export({format: "jwk"});
    // Self-test: a signature made with d must verify with x and y.
    const probe = Buffer.from("careid-key-check");
    const probeSignature = sign("sha256", probe, {key: this.privateKey, dsaEncoding: "ieee-p1363"});
    if (jwk.d.length !== 43 || !verify("sha256", probe, {key: this.publicKey, dsaEncoding: "ieee-p1363"}, probeSignature)) {
      throw new Error("The signing key's private and public parts do not match.");
    }
    this.kid = jwk.kid;
    this.publicJwk = {kty: "EC", x: exported.x, y: exported.y, crv: "P-256", kid: jwk.kid, alg: "ES256", use: "sig"};
    this.issuer = options.issuer ?? RegistryData.ISSUER;
    this.lifetime = options.lifetimeSeconds ?? RegistryData.TOKEN_SECONDS;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  /**
   * :return: The public key set, {keys: [jwk]}.
   */
  jwks() {
    return {keys: [{...this.publicJwk}]};
  }

  /**
   * Issue a token for a patient.
   *
   * :param patient: {id, name, guardianOf}.
   * :param scope: The granted scopes.
   * :return: {token, expiresAt (ISO), claims}.
   */
  issue(patient, scope) {
    const iat = this.now();
    const claims = {
      iss: this.issuer,
      sub: patient.id,
      name: patient.name,
      scope: [...scope],
      aud: CareIdSigner.AUDIENCE,
      iat: iat,
      exp: iat + this.lifetime,
      jti: randomUUID(),
    };
    if (patient.guardianOf && patient.guardianOf.length) {
      claims.guardian_of = [...patient.guardianOf];
    }
    const header = {alg: "ES256", typ: "JWT", kid: this.kid};
    const input = `${CareIdSigner.part(header)}.${CareIdSigner.part(claims)}`;
    const signature = sign("sha256", Buffer.from(input), {key: this.privateKey, dsaEncoding: "ieee-p1363"});
    return {token: `${input}.${signature.toString("base64url")}`, expiresAt: new Date(claims.exp * 1000).toISOString(), claims: claims};
  }

  /**
   * Sign a server-to-server message body (contract §3b) with the registry's key, whose
   * public half is the registry's listing key (kid careid-registry-2026-11).
   *
   * :param bodyText: The exact body that will be sent.
   * :return: The compact JWS for X-CareRelay-Signature.
   */
  signMessage(bodyText) {
    const input = `${CareIdSigner.part({alg: "ES256", kid: this.kid})}.${Buffer.from(bodyText).toString("base64url")}`;
    const signature = sign("sha256", Buffer.from(input), {key: this.privateKey, dsaEncoding: "ieee-p1363"});
    return `${input}.${signature.toString("base64url")}`;
  }

  /**
   * Check a token: its form, alg, kid, signature, issuer, audience and expiry.
   *
   * :param token: The compact JWS.
   * :return: The claims, or null when the token is not active. Never throws.
   */
  check(token) {
    if (typeof token !== "string" || token.length > 4096) {
      return null;
    }
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
      return null;
    }
    let header;
    let claims;
    try {
      header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    } catch (error) {
      return null;
    }
    if (!header || header.alg !== "ES256" || header.kid !== this.kid || !claims || typeof claims !== "object") {
      return null;
    }
    const signature = Buffer.from(parts[2], "base64url");
    if (signature.length !== 64) {
      return null;
    }
    const valid = verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), {key: this.publicKey, dsaEncoding: "ieee-p1363"}, signature);
    if (!valid || claims.iss !== this.issuer || claims.aud !== CareIdSigner.AUDIENCE
      || !Number.isInteger(claims.exp) || claims.exp <= this.now() || typeof claims.sub !== "string" || !Array.isArray(claims.scope)) {
      return null;
    }
    return claims;
  }

  /**
   * :param value: A JSON value.
   * :return: Its base64url JSON text.
   */
  static part(value) {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
  }
}
