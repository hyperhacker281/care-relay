import { CircleData } from "./circle-data.js";
import { EligibilityRules } from "./eligibility-rules.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute. All three only read: nothing here signs a
 * volunteer up or touches anyone's contact.
 */
export class ActionSchemas {
  /**
   * The read of the circle's facts and the "donors ready now" board.
   *
   * :return: The definition without execute.
   */
  static circleState() {
    return {
      name: "get_circle_state",
      description: "Read the Alderbrook Donor Circle: today's date, how many volunteers can give blood now by blood group and by area (counts only, never people), open calls from the hospital (group, units, area, needed by, replies), the eligibility rules, how joining and calls work, privacy, and links (join form, My invitations page, the blood centre and the care registry). Changes nothing. Call it before answering about the circle or donor numbers.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * The eligibility check from a visitor's own answers.
   *
   * :return: The definition without execute.
   */
  static checkEligibility() {
    return {
      name: "check_eligibility",
      description: "Check whether someone can give whole blood now, from answers they give you: age, weight bracket and the date of their last donation (leave it out if they never gave). Returns eligible yes or no, the reasons and the next date they can give. Stores nothing and signs nobody up. Ask for any answer you do not have.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["age", "weightBracket"],
        properties: {
          age: {
            type: "integer",
            minimum: 0,
            maximum: 120,
            description: "Age in whole years, from the visitor.",
          },
          weightBracket: {
            type: "string",
            enum: Object.keys(EligibilityRules.WEIGHT_BRACKETS),
            description: "under_50kg or 50kg_or_more, from the visitor.",
          },
          lastDonationDate: {
            type: "string",
            maxLength: 10,
            description: "Date of their last whole-blood donation as YYYY-MM-DD, from the visitor. Leave out if they never gave.",
          },
        },
      },
    };
  }

  /**
   * The upcoming donation sessions.
   *
   * :return: The definition without execute.
   */
  static findSessions() {
    return {
      name: "find_sessions",
      description: "List the upcoming donation sessions the circle runs with the Alderbrook Blood Centre for the next four weeks: date with weekday, times, place, area and slots left. Optionally only one area, or only from a date. Changes nothing and books nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          area: {
            type: "string",
            enum: Object.keys(CircleData.AREAS),
            description: "Only sessions in this area id, from get_circle_state. Leave out for all areas.",
          },
          fromDate: {
            type: "string",
            maxLength: 10,
            description: "Only sessions on or after this date, YYYY-MM-DD. Leave out to start today.",
          },
        },
      },
    };
  }
}
