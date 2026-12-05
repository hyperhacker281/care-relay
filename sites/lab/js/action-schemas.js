import { LabData } from "./lab-data.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute. All three only read.
 */
export class ActionSchemas {
  /**
   * The read of the lab's facts, catalogue, sites, hours and home-collection areas.
   *
   * :return: The definition without execute.
   */
  static labState() {
    return {
      name: "get_lab_state",
      description: "Read Clearpath Diagnostics' facts: today's date and the bookable date range, every test with code, price, sample, fasting and home collection, the collection sites with opening hours per service, the home-collection areas with days and time windows, how orders, results and insurer claims work, and links to the CareRelay hub and partners. No patient data. Changes nothing. Call it first in each turn that needs dates, tests or sites.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * The read of one test's full details.
   *
   * :return: The definition without execute.
   */
  static testInfo() {
    return {
      name: "get_test_info",
      description: "Read one test's full details: what it measures, sample, preparation (such as fasting), turnaround, price, whether home collection is possible and its fee, whether a referral or insurer pre-approval is needed, whether it is claimed from the insurer, and the sites and hours where it is done. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["testCode"],
        properties: {
          testCode: {
            type: "string",
            enum: Object.keys(LabData.TESTS),
            description: "The test code, from website_get_lab_state.",
          },
        },
      },
    };
  }

  /** v2: find tests by name. */
  static findTests() {
    return {
      name: "find_tests",
      description: "Find Clearpath tests by everyday words (\"cholesterol\", \"chest x-ray\"): code, price, preparation, turnaround hours, plus the lab's address and hours. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {query: {type: "string", minLength: 2, maxLength: 80, description: "Test name or words."}},
      },
    };
  }

  /** v2: the earliest free visit slots at Clearpath Central. */
  static earliestSlots() {
    return {
      name: "earliest_slots",
      description: "The earliest free visit times at Clearpath Central (30 minutes, any tests), with slotIds. Changes nothing; patients book in their CareRelay hub with CareID.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {tests: {type: "array", maxItems: 4, items: {type: "string", enum: Object.keys(LabData.TESTS)}, description: "Test codes; fasting tests only fit visits by 10:30. Leave out for any test."}, count: {type: "integer", minimum: 1, maximum: 12, description: "How many, default 6."}},
      },
    };
  }

  /** v2: free visit slots on one date. */
  static slotsOnDate() {
    return {
      name: "slots_on_date",
      description: "Free visit times at Clearpath Central on one date (today up to three weeks ahead), with slotIds. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["date"],
        properties: {date: {type: "string", format: "date", description: "YYYY-MM-DD."}, tests: {type: "array", maxItems: 4, items: {type: "string", enum: Object.keys(LabData.TESTS)}, description: "Test codes; fasting tests only fit visits by 10:30. Leave out for any test."}},
      },
    };
  }

  /** v2: is a date and time free? */
  static checkSlot() {
    return {
      name: "check_slot",
      description: "Is a visit at this date and time free at Clearpath Central? If not, the nearest free times that day. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["date", "time"],
        properties: {date: {type: "string", format: "date", description: "YYYY-MM-DD."}, time: {type: "string", minLength: 5, maxLength: 5, description: "HH:MM."}, tests: {type: "array", maxItems: 4, items: {type: "string", enum: Object.keys(LabData.TESTS)}, description: "Test codes; fasting tests only fit visits by 10:30. Leave out for any test."}},
      },
    };
  }

  /** :return: The v2 reads, in order. */
  static v2() {
    return [ActionSchemas.findTests(), ActionSchemas.earliestSlots(), ActionSchemas.slotsOnDate(), ActionSchemas.checkSlot()];
  }
}
