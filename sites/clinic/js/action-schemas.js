import { ClinicData } from "./clinic-data.js";
import { ClinicV2 } from "./clinic-v2.js";

const DOCTOR = {
  type: "string",
  enum: ClinicData.DOCTORS.map((doctor) => doctor.id),
  description: "A clinician's id from website_list_doctors or website_find_care. Leave out for any clinician.",
};
const SPECIALITY = {
  type: "string",
  enum: ClinicV2.SPECIALITIES.map((item) => item.code),
  description: "A speciality code from website_find_care. Leave out for all.",
};
const DATE = {type: "string", format: "date", description: "The day, YYYY-MM-DD, from today up to 20 days ahead. Work out dates such as \"next Tuesday\" from today's date in the conversation."};

/**
 * The action definitions the page (site-actions.js) and the bridge
 * (bridge/bridge-actions.js) share, so both give the model the same names, words and
 * input. Each caller adds its own execute.
 */
export class ActionSchemas {
  /**
   * The read of the clinic's public facts.
   *
   * :return: The definition without execute.
   */
  static clinicState() {
    return {
      name: "get_clinic_state",
      description: "Read the Willow Street Family Clinic's public facts: address, phone, opening hours, what to do when the clinic is closed, each clinician with role, days, languages and special interests, the services and their prices, the lab tests it orders, how booking and repeat prescriptions work, the pharmacies it sends prescriptions to, and each partner site's link. No patient records. Changes nothing. Call it before answering about the clinic.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    };
  }

  /** :return: The definitions of the v2 reads (search by condition and stored slots). */
  static v2() {
    const read = (name, description, properties, required = []) => ({
      name, description, effect: "read",
      inputSchema: {type: "object", additionalProperties: false, required, properties},
    });
    return [
      read("find_care", "Find which of the clinic's specialities treat a condition or symptom, with their clinicians (languages, bio), the visit price and the profile items the doctor usually wants shared. Says when the words suggest an emergency. Changes nothing.",
        {condition: {type: "string", description: "The condition or symptom in a few plain words, such as \"asthma\" or \"rash on the arm\". No names or personal details."}}, ["condition"]),
      read("list_doctors", "List the clinic's clinicians with speciality, languages and a short bio, and the clinic's address and coordinates. Changes nothing.", {speciality: SPECIALITY}),
      read("earliest_slots", "The earliest free appointment times of each clinician (or one clinician, or one speciality), from now up to 3 weeks ahead. Each slot has date, time, mode, clinician and slot id. Books nothing: patients book in their CareRelay patient hub.",
        {doctorId: DOCTOR, speciality: SPECIALITY, count: {type: "integer", minimum: 1, maximum: 6, description: "Slots per clinician, default 3."}}),
      read("slots_on_date", "The free appointment times on one day, optionally for one clinician or speciality. Books nothing.", {date: DATE, doctorId: DOCTOR, speciality: SPECIALITY}, ["date"]),
      read("check_time", "Check whether a given date and time is free (for one clinician or speciality, or any); if not, the nearest free times that day. Books nothing.",
        {date: DATE, time: {type: "string", description: "HH:MM, 24-hour clock, such as 09:30."}, doctorId: DOCTOR, speciality: SPECIALITY}, ["date", "time"]),
    ];
  }
}
