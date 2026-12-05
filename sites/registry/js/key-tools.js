/**
 * Key checks the registry page runs in the visitor's browser with crypto.subtle: a short
 * fingerprint of a provider's public JWK, and ES256 verification of a compact JWS.
 * Nothing here sends data anywhere.
 */
export class KeyTools {
  /** Largest compact JWS the page accepts, in characters. */
  static MAX_JWS = 20000;

  /**
   * The SHA-256 JWK thumbprint (RFC 7638) of an EC public key, shortened for display.
   *
   * :param jwk: An EC P-256 public JWK.
   * :return: A promise of 16 bytes as colon-grouped hex ("ab12:cd34:..."), or null.
   */
  static async fingerprint(jwk) {
    if (!jwk || jwk.kty !== "EC" || !jwk.crv || !jwk.x || !jwk.y) {
      return null;
    }
    const canonical = JSON.stringify({crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y});
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
    const hex = Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
    return hex.match(/.{4}/g).join(":");
  }

  /**
   * Decode one base64url part.
   *
   * :param text: The part.
   * :return: Its bytes.
   * :raises Error: When the part is not base64url.
   */
  static bytes(text) {
    if (!/^[A-Za-z0-9_-]*$/.test(text)) {
      throw new Error("not base64url");
    }
    const base64 = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  }

  /**
   * Verify a compact JWS signed with ES256 against a public JWK.
   *
   * :param token: The compact JWS.
   * :param jwk: The signer's public JWK.
   * :return: A promise of {ok: false, reason} for input that cannot be checked, or
   *   {ok: true, valid, header, payload, kidMatches}. payload is parsed JSON when it is
   *   JSON, else text.
   */
  static async verifyJws(token, jwk) {
    const text = String(token || "").trim();
    if (!text) {
      return {ok: false, reason: "Paste a signed message first."};
    }
    if (text.length > KeyTools.MAX_JWS) {
      return {ok: false, reason: "That message is too long to check here."};
    }
    const parts = text.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[2]) {
      return {ok: false, reason: "A compact JWS has three parts separated by dots."};
    }
    let header;
    let payloadBytes;
    let signature;
    try {
      header = JSON.parse(new TextDecoder().decode(KeyTools.bytes(parts[0])));
      payloadBytes = KeyTools.bytes(parts[1]);
      signature = KeyTools.bytes(parts[2]);
    } catch (error) {
      return {ok: false, reason: "The message is not a valid compact JWS (bad base64url or header)."};
    }
    if (!header || header.alg !== "ES256") {
      return {ok: false, reason: `Only ES256 signatures can be checked here; this one says ${JSON.stringify(header && header.alg)}.`};
    }
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256") {
      return {ok: false, reason: "That provider has no P-256 public key in the register here."};
    }
    const decoded = new TextDecoder().decode(payloadBytes);
    let payload = decoded;
    try {
      payload = JSON.parse(decoded);
    } catch (error) {
      // Not JSON: show the text.
    }
    let valid = false;
    if (signature.length === 64) {
      const key = await crypto.subtle.importKey("jwk", {kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, ext: true}, {name: "ECDSA", namedCurve: "P-256"}, false, ["verify"]);
      valid = await crypto.subtle.verify({name: "ECDSA", hash: "SHA-256"}, key, signature, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    }
    return {ok: true, valid: valid, header: header, payload: payload, kidMatches: !header.kid || header.kid === jwk.kid};
  }
}
