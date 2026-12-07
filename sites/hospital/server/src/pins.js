import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Doctor portal PINs, stored only as salted scrypt hashes: "scrypt$<salt>$<hash>"
 * (base64url).
 */
export class Pins {
  /** :return: The stored form of a PIN. */
  static hash(pin) {
    const salt = randomBytes(16);
    return `scrypt$${salt.toString("base64url")}$${scryptSync(String(pin), salt, 32).toString("base64url")}`;
  }

  /**
   * :param pin: The PIN given.
   * :param stored: The stored hash, or null.
   * :return: True when they match. Takes about as long when there is no stored hash.
   */
  static check(pin, stored) {
    const parts = typeof stored === "string" ? stored.split("$") : [];
    const salt = parts.length === 3 ? Buffer.from(parts[1], "base64url") : Buffer.alloc(16);
    const given = scryptSync(String(pin || ""), salt, 32);
    const expected = parts.length === 3 ? Buffer.from(parts[2], "base64url") : Buffer.alloc(32, 1);
    return expected.length === given.length && timingSafeEqual(given, expected) && parts.length === 3;
  }
}
