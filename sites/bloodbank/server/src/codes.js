import { randomInt } from "node:crypto";

/** Letters for reservation codes, without ones that are easy to misread. */
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * Make a reservation code such as ABC-7K2Q, as the page's own store does.
 *
 * :return: The code.
 */
export function newCode() {
  let code = "ABC-";
  for (let i = 0; i < 4; i += 1) {
    code += LETTERS[randomInt(LETTERS.length)];
  }
  return code;
}
