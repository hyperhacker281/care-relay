import { randomInt } from "node:crypto";

/** Letters for codes, without ones that are easy to misread. */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Make a code such as APT-7K2Q9M.
 *
 * :param prefix: The code's prefix, such as "APT-".
 * :param length: How many random letters follow it.
 * :return: The code.
 */
export function newCode(prefix, length = 6) {
  let code = prefix;
  for (let i = 0; i < length; i += 1) {
    code += LETTERS[randomInt(LETTERS.length)];
  }
  return code;
}
