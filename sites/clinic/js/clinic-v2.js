import { ClinicData } from "./clinic-data.js";
import { ClinicRules } from "./clinic-rules.js";

/**
 * CareRelay v2 at the clinic (docs/care-v2.md): where the clinic is, its specialities and
 * what each treats, what the doctor usually wants shared, and the bookable slots. Pure
 * functions and constant data, shared by the page, the action bridge and the server, so
 * all three answer "who treats X" and "what is free" the same way.
 *
 * Slots are 30 minutes from each clinician's weekly sessions, from now up to
 * WINDOW_DAYS ahead. Times are the clinic's local time (kept as UTC, like ClinicRules).
 */
export class ClinicV2 {
  /** Days of slots kept open for booking, counting today. */
  static WINDOW_DAYS = 21;

  /** Where the clinic is, for "nearest" sorting in the hub. */
  static INFO = {
    name: "Willow Street Family Clinic",
    address: "14 Willow Street",
    city: "Alderbrook",
    lat: 52.04150,
    lon: -1.28500,
    phone: "Alderbrook 482 300",
  };

  /**
   * The specialities. conditions is what each treats (search by condition); needs is the
   * profile item kinds the doctor usually wants shared; serviceCode is what a visit costs.
   */
  static SPECIALITIES = [
    {
      code: "general-practice", name: "General practice", serviceCode: "GP-VISIT",
      conditions: ["cold", "flu", "fever", "cough", "sore throat", "earache", "back pain", "joint pain", "headache", "tiredness", "stomach ache", "diarrhoea", "urinary infection", "check-up", "vaccination", "minor injury", "sprain", "blood pressure check", "repeat prescription", "anxiety", "low mood", "sleep problems", "general"],
      needs: ["allergy", "medicine", "condition"],
    },
    {
      code: "respiratory", name: "Asthma and breathing", serviceCode: "SPEC-VISIT",
      conditions: ["asthma", "wheeze", "wheezing", "shortness of breath", "breathless", "chronic cough", "copd", "bronchitis", "hay fever", "allergies", "chest infection", "inhaler review", "respiratory"],
      needs: ["allergy", "medicine", "condition", "vaccination"],
    },
    {
      code: "dermatology", name: "Skin clinic", serviceCode: "SPEC-VISIT",
      conditions: ["rash", "eczema", "acne", "psoriasis", "mole", "mole check", "itching", "hives", "skin infection", "warts", "dermatitis", "hair loss", "skin"],
      needs: ["allergy", "medicine"],
    },
    {
      code: "paediatrics", name: "Children's health", serviceCode: "GP-VISIT",
      conditions: ["child", "children", "baby", "toddler", "childhood vaccination", "child fever", "child asthma", "growth", "colic", "teenager", "paediatrics", "pediatrics"],
      needs: ["allergy", "vaccination", "condition", "medicine"],
    },
    {
      code: "cardiology-lite", name: "Heart and blood pressure", serviceCode: "SPEC-VISIT",
      conditions: ["high blood pressure", "hypertension", "cholesterol", "palpitations", "heart", "heart health", "diabetes", "blood sugar", "cardiology"],
      needs: ["condition", "medicine", "allergy"],
    },
    {
      code: "womens-health", name: "Women's health", serviceCode: "GP-VISIT",
      conditions: ["contraception", "pregnancy", "pregnancy planning", "period problems", "periods", "menopause", "cervical screening", "pelvic pain", "breast check", "pcos", "women's health"],
      needs: ["condition", "medicine", "allergy"],
    },
  ];

  /** Words that mean "go to the Emergency Department, not a booked visit". */
  static EMERGENCY_WORDS = ["chest pain", "stroke", "severe bleeding", "heavy bleeding", "broken bone", "fracture", "unconscious", "can't breathe", "cannot breathe", "head injury", "overdose", "seizure", "suicidal"];

  /** Contract prices (EUR cents) for the services the clinic bills. */
  static PRICES = {"GP-VISIT": 4500, "SPEC-VISIT": 9000, "LAB-CBC": 1800, "LAB-LIPID": 2400, "LAB-HBA1C": 2200, "LAB-XRAY-CHEST": 5500};

  /** Demo PINs for the doctor portal, shown openly on the demo banner. The server stores only hashes. */
  static DEMO_PINS = {
    "dr-okafor": "2401", "dr-lindqvist": "2402", "dr-raman": "2403", "np-dubois": "2404",
    "dr-hale": "2405", "dr-brandt": "2406", "dr-osei": "2407",
  };

  static speciality(code) {
    return ClinicV2.SPECIALITIES.find((item) => item.code === code) || null;
  }

  static doctor(id) {
    return ClinicData.DOCTORS.find((doctor) => doctor.id === id) || null;
  }

  /** :return: A doctor as the public sees them. */
  static doctorView(doctor) {
    const speciality = ClinicV2.speciality(doctor.speciality);
    return {
      id: doctor.id, name: doctor.name, role: doctor.role, speciality: doctor.speciality,
      specialityName: speciality ? speciality.name : "", languages: [...doctor.languages], bio: doctor.bio || "",
    };
  }

  /** :return: The public catalogue: clinic info, specialities (with needs), doctors. */
  static catalog(dataSource) {
    return {
      ok: true,
      clinic: {...ClinicV2.INFO, openingHours: ClinicData.OPENING_HOURS.map((row) => ({...row}))},
      specialities: ClinicV2.SPECIALITIES.map((item) => ({code: item.code, name: item.name, conditions: [...item.conditions], needs: [...item.needs], serviceCode: item.serviceCode, priceCents: ClinicV2.PRICES[item.serviceCode]})),
      doctors: ClinicData.DOCTORS.map(ClinicV2.doctorView),
      bookingWindowDays: ClinicV2.WINDOW_DAYS,
      dataSource: dataSource,
    };
  }

  /**
   * Who treats a condition. Matches the words of the condition against each
   * speciality's list, either way round.
   *
   * :param condition: Free text such as "my child has eczema".
   * :return: {ok, condition, emergency, specialities: [...with doctors], note} or a refusal.
   */
  static findCare(condition, dataSource) {
    const text = typeof condition === "string" ? condition.trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (text.length < 2 || text.length > 120) {
      return {ok: false, reason: "Describe the condition or symptom in 2 to 120 characters, such as \"asthma\" or \"a rash\".", field: "condition"};
    }
    const words = text.split(/[^a-z']+/).filter((word) => word.length >= 3);
    const scored = ClinicV2.SPECIALITIES.map((item) => {
      let score = 0;
      for (const term of item.conditions) {
        if (text.includes(term)) {
          score += 3;
        } else if (words.some((word) => term.split(" ").includes(word) || (word.length >= 4 && term.startsWith(word)))) {
          score += 1;
        }
      }
      return {item, score};
    }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
    const emergency = ClinicV2.EMERGENCY_WORDS.some((word) => text.includes(word));
    const chosen = scored.length ? scored.map((row) => row.item) : [ClinicV2.speciality("general-practice")];
    return {
      ok: true,
      condition: text,
      emergency: emergency,
      note: emergency
        ? "This may be an emergency: call the emergency number or go to the Emergency Department at Alderbrook General Hospital now. Do not wait for a booked visit."
        : scored.length ? "" : "No speciality lists this exactly; a GP in general practice can assess it first.",
      specialities: chosen.map((item) => ({
        code: item.code, name: item.name, serviceCode: item.serviceCode, priceCents: ClinicV2.PRICES[item.serviceCode], needs: [...item.needs],
        doctors: ClinicData.DOCTORS.filter((doctor) => doctor.speciality === item.code).map(ClinicV2.doctorView),
      })),
      clinic: {...ClinicV2.INFO},
      dataSource: dataSource,
    };
  }

  /** A small stable hash of text, for the seeded "already booked" slots. */
  static hash(text) {
    let h = 2166136261;
    for (const char of text) {
      h ^= char.charCodeAt(0);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h;
  }

  /**
   * Every slot from today for `days` days, with the seed status: about one in four is
   * already booked by patients outside the demo.
   *
   * :param today: YYYY-MM-DD.
   * :param days: How many days.
   * :return: A list of {id, doctorId, startsAt, minutes, mode, status}.
   */
  static generate(today, days = ClinicV2.WINDOW_DAYS) {
    const slots = [];
    for (let offset = 0; offset < days; offset += 1) {
      const date = ClinicRules.addDays(today, offset);
      const weekday = ClinicRules.weekday(date);
      for (const doctor of ClinicData.DOCTORS) {
        if (!doctor.days.includes(weekday)) {
          continue;
        }
        const list = weekday === 6 && doctor.saturday ? doctor.saturday : doctor.sessions;
        for (const [time, mode] of list) {
          const id = ClinicRules.slotId(date, time, doctor.id);
          slots.push({id, doctorId: doctor.id, startsAt: `${date}T${time}:00.000Z`, minutes: 30, mode, status: ClinicV2.hash(id) % 4 === 0 ? "booked" : "open"});
        }
      }
    }
    return slots;
  }

  /**
   * The demo's seeded appointments for today, so the doctor portal has a list: up to
   * three clinicians working today get two demo patients each.
   *
   * :param slots: Today's generated slots.
   * :param today: YYYY-MM-DD.
   * :return: A list of appointments (status booked) for slots that become booked.
   */
  static seedAppointments(slots, today) {
    const patients = ["CR-1001", "CR-1002", "CR-1003", "CR-1004"];
    const reasons = ["Follow-up of a recent visit", "Persistent cough for two weeks", "Review of regular medicines", "Check-up"];
    const out = [];
    const doctors = ClinicData.DOCTORS.filter((doctor) => slots.some((slot) => slot.doctorId === doctor.id && slot.startsAt.startsWith(today))).slice(0, 3);
    doctors.forEach((doctor, i) => {
      const mine = slots.filter((slot) => slot.doctorId === doctor.id && slot.startsAt.startsWith(today));
      [1, 3].forEach((index, j) => {
        const slot = mine[index];
        if (!slot) {
          return;
        }
        const n = (i * 2 + j) % patients.length;
        out.push({code: `APT-S${today.slice(8, 10)}${i}${j}`, slotId: slot.id, patientId: patients[n], doctorId: doctor.id, reason: reasons[n], status: "booked", grantCode: null, bookedBy: "patient"});
      });
    });
    return out;
  }

  /** :return: A slot as callers see it. */
  static slotView(slot) {
    const doctor = ClinicV2.doctor(slot.doctorId);
    return {
      slotId: slot.id, date: slot.startsAt.slice(0, 10), time: slot.startsAt.slice(11, 16), minutes: slot.minutes, mode: slot.mode,
      doctorId: slot.doctorId, doctor: doctor ? doctor.name : slot.doctorId, speciality: doctor ? doctor.speciality : null,
    };
  }

  /**
   * Check a slot search's filters.
   *
   * :param args: {doctorId?, speciality?}.
   * :return: {ok, doctorIds} or a refusal.
   */
  static doctorFilter(args) {
    if (args.doctorId && !ClinicV2.doctor(args.doctorId)) {
      return {ok: false, reason: "No clinician here has that id.", field: "doctorId"};
    }
    if (args.speciality && !ClinicV2.speciality(args.speciality)) {
      return {ok: false, reason: `The speciality is one of: ${ClinicV2.SPECIALITIES.map((item) => item.code).join(", ")}.`, field: "speciality"};
    }
    const ids = ClinicData.DOCTORS.filter((doctor) => (!args.doctorId || doctor.id === args.doctorId) && (!args.speciality || doctor.speciality === args.speciality)).map((doctor) => doctor.id);
    return {ok: true, doctorIds: ids};
  }

  /**
   * :param date: Anything.
   * :param now: The clock's Date.
   * :return: null when the date is in the booking window, else a refusal.
   */
  static checkDate(date, now) {
    const today = now.toISOString().slice(0, 10);
    const last = ClinicRules.addDays(today, ClinicV2.WINDOW_DAYS - 1);
    if (!ClinicRules.isDate(date)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD.", field: "date"};
    }
    if (date < today || date > last) {
      return {ok: false, reason: `Slots can be booked from today (${today}) up to ${last}.`, field: "date"};
    }
    return null;
  }

  /**
   * The earliest free slots of each matching clinician.
   *
   * :param open: Free slots, sorted by time (already later than now).
   * :param args: {doctorId?, speciality?, count?}.
   */
  static earliest(open, args, dataSource) {
    const filter = ClinicV2.doctorFilter(args);
    if (!filter.ok) {
      return filter;
    }
    const count = Number.isInteger(args.count) ? Math.min(Math.max(args.count, 1), 6) : 3;
    return {
      ok: true,
      doctors: filter.doctorIds.map((id) => {
        const doctor = ClinicV2.doctor(id);
        return {...ClinicV2.doctorView(doctor), slots: open.filter((slot) => slot.doctorId === id).slice(0, count).map(ClinicV2.slotView)};
      }),
      dataSource: dataSource,
    };
  }

  /**
   * Free slots on one day.
   *
   * :param open: Free slots on that day, sorted.
   * :param args: {date, doctorId?, speciality?}.
   */
  static onDate(open, args, dataSource) {
    const filter = ClinicV2.doctorFilter(args);
    if (!filter.ok) {
      return filter;
    }
    const slots = open.filter((slot) => filter.doctorIds.includes(slot.doctorId) && slot.startsAt.startsWith(args.date)).map(ClinicV2.slotView);
    return {ok: true, date: args.date, slots: slots, count: slots.length, dataSource: dataSource};
  }

  /**
   * Is a date and time free? If not, the nearest free times that day.
   *
   * :param open: Free slots on that day, sorted.
   * :param args: {date, time, doctorId?, speciality?}.
   */
  static checkTime(open, args, dataSource) {
    if (typeof args.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(args.time)) {
      return {ok: false, reason: "Give the time as HH:MM, such as 09:30.", field: "time"};
    }
    const day = ClinicV2.onDate(open, args, dataSource);
    if (!day.ok) {
      return day;
    }
    const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const exact = day.slots.filter((slot) => slot.time === args.time);
    const nearest = [...day.slots].filter((slot) => slot.time !== args.time)
      .sort((a, b) => Math.abs(minutes(a.time) - minutes(args.time)) - Math.abs(minutes(b.time) - minutes(args.time))).slice(0, 4)
      .sort((a, b) => a.time.localeCompare(b.time));
    return {ok: true, date: args.date, time: args.time, free: exact.length > 0, slots: exact, alternatives: exact.length ? [] : nearest, dataSource: dataSource};
  }
}
