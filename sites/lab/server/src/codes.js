import { randomInt } from "node:crypto";

/** Letters for codes, without ones that are easy to misread. */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Make a code such as CPD-BK-7K2Q.
 *
 * :param prefix: The code's prefix, such as "CPD-BK-".
 * :param length: How many letters after the prefix.
 * :return: The code.
 */
export function newCode(prefix, length = 4) {
  let code = prefix;
  for (let i = 0; i < length; i += 1) {
    code += LETTERS[randomInt(LETTERS.length)];
  }
  return code;
}
