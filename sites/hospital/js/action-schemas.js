import { HospitalData } from "./hospital-data.js";

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute. All three only read.
 */
export class ActionSchemas {
  /**
   * :return: The read of the hospital's state, without execute.
   */
  static hospitalState() {
    return {
      name: "get_hospital_state",
      description: "Read Alderbrook General Hospital's live state: today's date, the emergency wait and people waiting, beds free by type (general, maternity, paediatric, ICU, isolation) and by ward, departments with locations and specialists (languages, clinic days), insurers billed directly, the hospital's facts (address, phone, emergency and booking rules) and partner links. Changes nothing. Call it before answering about any of these.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * :return: The read of the amenities, without execute.
   */
  static amenities() {
    return {
      name: "get_amenities",
      description: "Read the hospital's amenities and visiting rules: parking (spaces free now, fee), café hours, chapel and quiet room, interpreters and their languages, wheelchair loan, free wifi, on-site pharmacy hours, and visiting hours for each ward. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /**
   * :return: The v2 reads (who treats what, slots for the patient hub, wards and bookable
   *   amenities), without execute.
   */
  static v2() {
    const departments = HospitalData.DEPARTMENTS.filter((item) => item.bookable).map((item) => item.id);
    return [
      {
        name: "find_care",
        description: "Which hospital departments treat a condition or injury, with their specialists, price and what they usually want shared. Says when it sounds like an emergency. Changes nothing.",
        effect: "read",
        inputSchema: {type: "object", additionalProperties: false, required: ["condition"], properties: {condition: {type: "string", minLength: 2, maxLength: 120, description: "Only the condition or symptom words."}}},
      },
      {
        name: "list_free_times",
        description: "Free outpatient times as slotIds: earliest per specialist, all on a date, or whether a date and time is free (with the nearest alternatives). Books nothing: patients book in the CareRelay patient hub.",
        effect: "read",
        inputSchema: {
          type: "object", additionalProperties: false,
          properties: {
            speciality: {type: "string", enum: departments, description: "Department."},
            doctorId: {type: "string", maxLength: 40, description: "Specialist id."},
            date: {type: "string", maxLength: 10, description: "YYYY-MM-DD."},
            time: {type: "string", maxLength: 5, description: "HH:MM, with date."},
          },
        },
      },
      {
        name: "get_wards",
        description: "Wards with free beds now (after reservations), which wards take bed bookings, visiting hours, and the amenities a patient can book with prices. Changes nothing.",
        effect: "read",
        inputSchema: {type: "object", properties: {}, additionalProperties: false},
      },
    ];
  }
}
