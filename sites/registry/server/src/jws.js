import { createPublicKey, verify } from "node:crypto";

/**
 * Compact JWS with ES256 (P-256, SHA-256, raw r||s signatures), using only Node crypto.
 * The same pattern the providers use (e.g. sites/pharmacy-linden/server/src/jws.js),
 * copied here as the contract asks.
 */
export class Jws {
  /**
   * :param data: A string or Buffer.
   * :return: Its base64url form.
   */
  static b64(data) {
    return Buffer.from(data).toString("base64url");
  }

  /**
   * :param token: The compact JWS.
   * :return: {header, payloadText, signingInput, signature} or null.
   */
  static parse(token) {
    if (typeof token !== "string" || token.length > 8192) {
      return null;
    }
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) {
      return null;
    }
    try {
      const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      return {
        header: header,
        payloadText: Buffer.from(parts[1], "base64url").toString("utf8"),
        signingInput: `${parts[0]}.${parts[1]}`,
        signature: Buffer.from(parts[2], "base64url"),
      };
    } catch (error) {
      return null;
    }
  }

  /**
   * :param parsed: The result of parse().
   * :param jwk: The public EC P-256 JWK.
   * :return: True when the signature is good.
   */
  static verifyWith(parsed, jwk) {
    if (!parsed || !parsed.header || parsed.header.alg !== "ES256" || parsed.signature.length !== 64) {
      return false;
    }
    try {
      const key = createPublicKey({key: {kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y}, format: "jwk"});
      return verify("sha256", Buffer.from(parsed.signingInput), {key: key, dsaEncoding: "ieee-p1363"}, parsed.signature);
    } catch (error) {
      return false;
    }
  }
}

/**
 * Checks a signed server-to-server message from a CareRelay provider, exactly as the
 * providers check each other (contract §3b): the sender named in X-CareRelay-Provider
 * must be "verified" in this registry, of an allowed type, and X-CareRelay-Signature
 * must be a compact JWS ES256 by its registered key (kid must match) over the exact
 * body. A detached JWS (empty payload part) is accepted too. The registry reads the
 * listings from its own database instead of over HTTP.
 */
export class SenderVerifier {
  /** How old a signed GET may be, in seconds. */
  static MAX_AGE_SECONDS = 300;

  /**
   * :param repo: The repository (listProviders).
   * :param now: Milliseconds clock, for tests.
   */
  constructor(repo, now = Date.now) {
    this.repo = repo;
    this.now = now;
  }

  /**
   * :param headers: The request headers.
   * :param types: Provider types allowed to send this message.
   * :return: A promise of {ok: true, provider} or {ok: false, status, reason}.
   */
  async sender(headers, types) {
    const key = String(headers["x-carerelay-provider"] || "");
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(key)) {
      return {ok: false, status: 401, reason: "Name the sender in X-CareRelay-Provider."};
    }
    const provider = (await this.repo.listProviders()).find((item) => item.key === key);
    if (!provider || provider.status !== "verified" || !provider.publicJwk) {
      return {ok: false, status: 401, reason: "The sender is not a verified CareRelay provider."};
    }
    if (!types.includes(provider.type)) {
      return {ok: false, status: 403, reason: "This sender may not send this message."};
    }
    return {ok: true, provider: provider};
  }

  /**
   * :param provider: The sender's listing.
   * :param header: The X-CareRelay-Signature value.
   * :param bodyText: The exact body (for a detached JWS).
   * :return: The parsed JWS when its signature and kid are good, else null.
   */
  static signed(provider, header, bodyText) {
    let parsed = Jws.parse(String(header || ""));
    if (!parsed && typeof header === "string") {
      const parts = header.split(".");
      if (parts.length === 3 && parts[1] === "") {
        parsed = Jws.parse(`${parts[0]}.${Jws.b64(bodyText)}.${parts[2]}`);
      }
    }
    const kid = provider.kid || provider.publicJwk.kid;
    if (!parsed || (parsed.header.kid && kid && parsed.header.kid !== kid) || !Jws.verifyWith(parsed, provider.publicJwk)) {
      return null;
    }
    return parsed;
  }

  /**
   * Check a signed POST.
   *
   * :param headers: The request headers.
   * :param bodyText: The exact body received.
   * :param types: Provider types allowed to send it.
   * :return: A promise of {ok: true, provider} or {ok: false, status, reason}.
   */
  async verify(headers, bodyText, types) {
    const who = await this.sender(headers, types);
    if (!who.ok) {
      return who;
    }
    const parsed = SenderVerifier.signed(who.provider, headers["x-carerelay-signature"], bodyText);
    if (!parsed || parsed.payloadText !== bodyText) {
      return {ok: false, status: 401, reason: "The message signature is not valid."};
    }
    return who;
  }

  /**
   * Check a signed GET. A GET has no body, so the sender signs the JSON text
   * {"method":"GET","path":"<exact path>","iat":<unix seconds>}; the path must be this
   * request's path and iat at most MAX_AGE_SECONDS old (and not in the future).
   *
   * :param headers: The request headers.
   * :param path: The request path.
   * :param types: Provider types allowed.
   * :return: A promise of {ok: true, provider} or {ok: false, status, reason}.
   */
  async verifyGet(headers, path, types) {
    const who = await this.sender(headers, types);
    if (!who.ok) {
      return who;
    }
    const parsed = SenderVerifier.signed(who.provider, headers["x-carerelay-signature"], "");
    let claim = null;
    try {
      claim = parsed ? JSON.parse(parsed.payloadText) : null;
    } catch (error) {
      claim = null;
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    if (!claim || claim.method !== "GET" || claim.path !== path || !Number.isInteger(claim.iat)
      || claim.iat > nowSeconds + 30 || nowSeconds - claim.iat > SenderVerifier.MAX_AGE_SECONDS) {
      return {ok: false, status: 401, reason: "The request signature is not valid or has expired."};
    }
    return who;
  }
}
