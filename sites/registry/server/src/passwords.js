import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * Password hashes: scrypt with a random salt, stored as
 * scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>.
 */
export class Passwords {
  static N = 16384;
  static R = 8;
  static P = 1;
  static LENGTH = 32;

  /**
   * :param password: The password.
   * :param salt: The salt.
   * :param params: {N, r, p}.
   * :return: A promise of the derived key.
   */
  static derive(password, salt, params) {
    return new Promise((resolve, reject) => {
      scrypt(String(password).normalize("NFKC"), salt, Passwords.LENGTH, {N: params.N, r: params.r, p: params.p, maxmem: 64 * 1024 * 1024}, (error, key) => {
        if (error) {
          reject(error);
        } else {
          resolve(key);
        }
      });
    });
  }

  /**
   * Hash a password.
   *
   * :param password: The password.
   * :return: A promise of the stored hash text.
   */
  static async hash(password) {
    const salt = randomBytes(16);
    const key = await Passwords.derive(password, salt, {N: Passwords.N, r: Passwords.R, p: Passwords.P});
    return ["scrypt", Passwords.N, Passwords.R, Passwords.P, salt.toString("base64url"), key.toString("base64url")].join("$");
  }

  /**
   * Check a password against a stored hash, in constant time for the comparison.
   *
   * :param password: The password.
   * :param stored: The stored hash text.
   * :return: A promise of true when it matches.
   */
  static async check(password, stored) {
    const parts = String(stored || "").split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      return false;
    }
    const [N, r, p] = parts.slice(1, 4).map(Number);
    const expected = Buffer.from(parts[5], "base64url");
    const key = await Passwords.derive(password, Buffer.from(parts[4], "base64url"), {N: N, r: r, p: p});
    return key.length === expected.length && timingSafeEqual(key, expected);
  }

  /** A hash of a random password, to check against when the patient is unknown. */
  static DUMMY = null;

  /**
   * :return: A promise of a hash no password matches, made once.
   */
  static async dummy() {
    Passwords.DUMMY ??= await Passwords.hash(randomBytes(24).toString("base64url"));
    return Passwords.DUMMY;
  }
}
