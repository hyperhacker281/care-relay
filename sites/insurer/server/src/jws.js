import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

/**
 * Compact JWS with ES256 (P-256, SHA-256, raw r||s signatures), using only Node crypto.
 * Meridian Health Mutual checks signed provider claims and CareID tokens with it (copied from the lab site).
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
   * Split a compact JWS into its parts, or return null when it is not one.
   *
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
   * Check an ES256 signature against a public JWK.
   *
   * :param parsed: The result of parse().
   * :param jwk: The public EC P-256 JWK.
   * :return: True when the signature is good.
   */
  static verifyWith(parsed, jwk) {
    if (!parsed || parsed.header.alg !== "ES256" || parsed.signature.length !== 64) {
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
 * Signs server-to-server messages (used by the tests to act as a provider) with its provider key
 * (PROVIDER_PRIVATE_JWK): a compact JWS over the exact body, with the key's kid.
 */
export class ProviderSigner {
  /** The kid registered for the insurer in docs/public-keys.json. */
  static DEFAULT_KID = "provider-insurer-2026-11";

  /**
   * :param jwk: The private EC P-256 JWK, as an object or JSON text.
   * :raises Error: When it is not a usable P-256 private key.
   */
  constructor(jwk) {
    const key = typeof jwk === "string" ? JSON.parse(jwk) : jwk;
    if (!key || key.kty !== "EC" || key.crv !== "P-256" || typeof key.d !== "string") {
      throw new Error("PROVIDER_PRIVATE_JWK must be an EC P-256 private JWK.");
    }
    this.key = createPrivateKey({key: {kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d}, format: "jwk"});
    this.kid = key.kid || ProviderSigner.DEFAULT_KID;
  }

  /**
   * Make a signer from the environment, or null when the key is missing or unusable.
   *
   * :param text: The PROVIDER_PRIVATE_JWK value.
   * :param log: Logger for an unusable key.
   * :return: The signer or null.
   */
  static fromEnv(text, log) {
    if (!text) {
      return null;
    }
    try {
      return new ProviderSigner(text);
    } catch (error) {
      log({level: "error", msg: "PROVIDER_PRIVATE_JWK is not usable"});
      return null;
    }
  }

  /**
   * :param bodyText: The exact body that will be sent.
   * :return: The compact JWS for the X-CareRelay-Signature header.
   */
  sign(bodyText) {
    const input = `${Jws.b64(JSON.stringify({alg: "ES256", kid: this.kid}))}.${Jws.b64(bodyText)}`;
    const signature = sign("sha256", Buffer.from(input), {key: this.key, dsaEncoding: "ieee-p1363"});
    return `${input}.${signature.toString("base64url")}`;
  }
}

/**
 * Checks a signed server-to-server message from another CareRelay provider: the sender
 * named in X-CareRelay-Provider must be "verified" in the Alderbrook Care Registry
 * (GET /registry/api/providers, cached 10 minutes), and X-CareRelay-Signature must be a
 * compact JWS ES256 by that provider's registered key over the exact body. A detached
 * JWS (empty payload part) is accepted too.
 */
export class SenderVerifier {
  static PROVIDERS_URL = "https://carerelay-api.ritechy.com/registry/api/providers";
  static CACHE_MS = 10 * 60 * 1000;
  /** An unknown sender refetches the list at most this often. */
  static REFETCH_MS = 60 * 1000;

  /**
   * :param options: providersUrl, fetchFn, now (ms clock), providers (async function
   *   returning the registry's list, for tests).
   */
  constructor(options = {}) {
    this.providersUrl = options.providersUrl || SenderVerifier.PROVIDERS_URL;
    this.fetchFn = options.fetchFn || fetch;
    this.now = options.now || Date.now;
    this.loadProviders = options.providers || this.fetchProviders.bind(this);
    this.byKey = new Map();
    this.loadedAt = 0;
  }

  /**
   * :return: A promise of the registry's provider list (a plain JSON array).
   */
  async fetchProviders() {
    const response = await this.fetchFn(this.providersUrl, {headers: {accept: "application/json"}, signal: AbortSignal.timeout(5000)});
    if (!response.ok) {
      throw new Error(`providers answered ${response.status}`);
    }
    const body = await response.json();
    return Array.isArray(body) ? body : body.providers;
  }

  /**
   * :param key: A provider's site key.
   * :return: A promise of the registry's record, undefined when unknown, or null when
   *   the registry could not be read and nothing is cached.
   */
  async provider(key) {
    const age = this.now() - this.loadedAt;
    if (age > SenderVerifier.CACHE_MS || (!this.byKey.has(key) && age > SenderVerifier.REFETCH_MS)) {
      try {
        const list = await this.loadProviders();
        this.byKey = new Map((list || []).filter((item) => item && typeof item.key === "string").map((item) => [item.key, item]));
        this.loadedAt = this.now();
      } catch (error) {
        if (!this.loadedAt) {
          return null;
        }
      }
    }
    return this.byKey.get(key);
  }

  /**
   * Check a message.
   *
   * :param headers: The request's headers.
   * :param bodyText: The exact body received.
   * :param types: The provider types allowed to send this message, such as ["clinic"].
   * :return: A promise of {ok: true, provider} or {ok: false, status, reason}.
   */
  async verify(headers, bodyText, types) {
    const key = String(headers["x-carerelay-provider"] || "");
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(key)) {
      return {ok: false, status: 401, reason: "Name the sender in X-CareRelay-Provider."};
    }
    const provider = await this.provider(key);
    if (provider === null) {
      return {ok: false, status: 503, reason: "The registry cannot be reached to check the sender. Try again shortly."};
    }
    if (!provider || provider.status !== "verified" || !provider.publicJwk) {
      return {ok: false, status: 401, reason: "The sender is not a verified CareRelay provider."};
    }
    if (!types.includes(provider.type)) {
      return {ok: false, status: 403, reason: "This sender may not send this message."};
    }
    let parsed = Jws.parse(String(headers["x-carerelay-signature"] || ""));
    if (!parsed && typeof headers["x-carerelay-signature"] === "string") {
      // A detached JWS has an empty payload part: sign over the body itself.
      const parts = headers["x-carerelay-signature"].split(".");
      if (parts.length === 3 && parts[1] === "") {
        parsed = Jws.parse(`${parts[0]}.${Jws.b64(bodyText)}.${parts[2]}`);
      }
    }
    const kid = provider.kid || provider.publicJwk.kid;
    if (!parsed || (parsed.header.kid && kid && parsed.header.kid !== kid)
      || parsed.payloadText !== bodyText || !Jws.verifyWith(parsed, provider.publicJwk)) {
      return {ok: false, status: 401, reason: "The message signature is not valid."};
    }
    return {ok: true, provider: provider};
  }
}
