import { HospitalData } from "./hospital-data.js";
import { HospitalRules } from "./hospital-rules.js";

/**
 * CareRelay v2 at the hospital (docs/care-v2.md §6 step 5), the pure part shared by the
 * server and the page: where the hospital is, which department treats what, slots in
 * the clinic's shape (so the patient hub books both the same way), wards with free beds
 * and the amenities a patient can book.
 */
export class HospitalV2 {
  static INFO = {name: HospitalData.NAME, address: "1 Infirmary Road", city: "Alderbrook", lat: 52.0805, lon: -1.3145, phone: "555-0300"};

  /** What each department treats ("find?condition=") and what its doctors want shared. */
  static CARE = {
    emergency: {conditions: ["chest pain", "stroke", "serious injury", "severe bleeding", "heavy bleeding", "head injury", "broken bone", "fracture", "burn", "overdose", "seizure", "unconscious", "breathing difficulty", "accident", "poisoning", "appendicitis", "severe abdominal pain"], needs: ["allergy", "medicine", "condition"]},
    cardiology: {conditions: ["heart", "palpitations", "irregular heartbeat", "atrial fibrillation", "heart failure", "angina", "high blood pressure", "hypertension", "chest tightness", "heart murmur", "breathlessness"], needs: ["condition", "medicine", "allergy"]},
    orthopaedics: {conditions: ["fracture", "broken bone", "joint pain", "knee", "hip", "back pain", "sports injury", "sprain", "arthritis", "shoulder", "surgery", "joint replacement", "torn ligament"], needs: ["condition", "medicine", "allergy"]},
    maternity: {conditions: ["pregnancy", "pregnant", "antenatal", "birth", "labour", "postnatal", "miscarriage", "prenatal scan"], needs: ["condition", "medicine", "allergy", "vaccination"]},
    paediatrics: {conditions: ["child", "baby", "infant", "childhood asthma", "fever in a child", "growth", "child development", "bronchiolitis"], needs: ["allergy", "vaccination", "condition", "medicine"]},
    radiology: {conditions: ["x-ray", "scan", "ultrasound", "mri", "ct scan", "imaging"], needs: ["condition", "note"]},
    oncology: {conditions: ["cancer", "tumour", "lump", "chemotherapy", "radiotherapy", "leukaemia", "lymphoma"], needs: ["condition", "medicine", "allergy", "note"]},
  };

  static EMERGENCY_WORDS = ["chest pain", "stroke", "severe bleeding", "heavy bleeding", "unconscious", "can't breathe", "cannot breathe", "head injury", "overdose", "seizure", "suicidal", "poisoning", "accident"];

  /** Amenities a patient can book, with what they cost (cents; 0 is free). */
  static BOOKABLE = [
    {code: "parking-day", amenity: "parking", name: "Parking day pass (P1)", priceCents: 1200, serviceCode: "PARKING-DAY"},
    {code: "interpreter", amenity: "interpreters", name: "Interpreter for a visit", priceCents: 0, serviceCode: null},
    {code: "wheelchair", amenity: "wheelchairs", name: "Wheelchair waiting at the entrance", priceCents: 0, serviceCode: null},
    {code: "private-room", amenity: "private-room", name: "Private room upgrade (per night)", priceCents: 8500, serviceCode: "PRIVATE-ROOM"},
  ];

  /** Wards a patient may ask for a bed in (ICU is never booked ahead). */
  static BOOKABLE_BED_TYPES = ["general", "maternity", "paediatric", "isolation"];

  static WINDOW_DAYS = HospitalData.BOOKING_DAYS;

  static PRICE = HospitalData.SERVICE_CODES["SPEC-VISIT"].cents;

  /** Doctors' portal demo PINs (shown on the demo band): 2501 upwards, in list order. */
  static DEMO_PINS = Object.fromEntries(HospitalData.SPECIALISTS.map((item, i) => [item.id, String(2501 + i)]));

  /** Tests the doctors can order at Clearpath Diagnostics (the lab's codes). */
  static LAB_TESTS = {"LAB-CBC": "Full blood count", "LAB-LIPID": "Cholesterol (lipid profile)", "LAB-HBA1C": "HbA1c (long-term blood sugar)", "LAB-XRAY-CHEST": "Chest X-ray"};

  static PHARMACIES = {"pharmacy-linden": "Linden Pharmacy", "pharmacy-harbour": "Harbourside Chemist", "pharmacy-oakfield": "Oakfield 24h Pharmacy"};

  static doctor(id) {
    return HospitalData.SPECIALISTS.find((item) => item.id === id) || null;
  }

  static doctorView(doctor) {
    return {id: doctor.id, name: doctor.name, speciality: doctor.departmentId, languages: [...doctor.languages], days: [...doctor.clinicDays]};
  }

  static speciality(department) {
    const care = HospitalV2.CARE[department.id];
    return {
      code: department.id, name: department.name, bookable: department.bookable, location: department.location, conditions: [...care.conditions], needs: [...care.needs],
      serviceCode: department.bookable ? "SPEC-VISIT" : "ER-VISIT", priceCents: department.bookable ? HospitalV2.PRICE : HospitalData.SERVICE_CODES["ER-VISIT"].cents,
      doctors: HospitalData.SPECIALISTS.filter((item) => item.departmentId === department.id).map(HospitalV2.doctorView),
    };
  }

  static catalog(dataSource) {
    return {ok: true, clinic: {...HospitalV2.INFO}, specialities: HospitalData.DEPARTMENTS.map(HospitalV2.speciality), bookable: HospitalV2.BOOKABLE.map((item) => ({...item})), bookingWindowDays: HospitalV2.WINDOW_DAYS, dataSource};
  }

  /**
   * Which departments treat a condition, best match first; serious illness or injury
   * points to the Emergency Department.
   */
  static findCare(condition, dataSource) {
    const text = typeof condition === "string" ? condition.trim().toLowerCase().replace(/\s+/g, " ") : "";
    if (text.length < 2 || text.length > 120) {
      return {ok: false, reason: "Describe the condition or symptom in 2 to 120 characters, such as \"knee injury\".", field: "condition"};
    }
    const words = text.split(/[^a-z'-]+/).filter((word) => word.length >= 3);
    const scored = HospitalData.DEPARTMENTS.map((department) => {
      let score = text.includes(department.name.toLowerCase()) ? 5 : 0;
      for (const term of HospitalV2.CARE[department.id].conditions) {
        if (text.includes(term)) {
          score += 3;
        } else if (words.some((word) => term.split(" ").includes(word) || (word.length >= 4 && term.startsWith(word)))) {
          score += 1;
        }
      }
      return {department, score};
    }).filter((row) => row.score > 0).sort((a, b) => b.score - a.score);
    const emergency = HospitalV2.EMERGENCY_WORDS.some((word) => text.includes(word));
    return {
      ok: true, condition: text, emergency,
      note: emergency ? "This may be an emergency: call the emergency number or come to the Emergency Department (ground floor, east entrance, open 24 hours) now. Do not wait for a booked visit."
        : scored.length ? "" : "No department lists this. A GP (Willow Street Clinic) can assess it first and refer you.",
      specialities: scored.map((row) => HospitalV2.speciality(row.department)),
      clinic: {...HospitalV2.INFO},
      dataSource,
    };
  }

  /** A stored slot row in the clinic's slot shape. */
  static slotView(row) {
    const doctor = HospitalV2.doctor(row.specialistId);
    return {slotId: row.id, date: row.date, time: row.time, minutes: row.minutes, mode: "in-person", doctorId: row.specialistId, doctor: doctor ? doctor.name : row.specialistId, speciality: row.departmentId};
  }

  static doctorFilter(args) {
    if (args.doctorId && !HospitalV2.doctor(args.doctorId)) {
      return {ok: false, reason: "No specialist here has that id.", field: "doctorId"};
    }
    const bookable = HospitalData.DEPARTMENTS.filter((item) => item.bookable).map((item) => item.id);
    if (args.speciality && !bookable.includes(args.speciality)) {
      return {ok: false, reason: `The department is one of: ${bookable.join(", ")}.`, field: "speciality"};
    }
    return {ok: true, doctorIds: HospitalData.SPECIALISTS.filter((item) => (!args.doctorId || item.id === args.doctorId) && (!args.speciality || item.departmentId === args.speciality)).map((item) => item.id)};
  }

  static checkDate(date, now) {
    const today = HospitalRules.today(now).date;
    const last = HospitalRules.addDays(today, HospitalV2.WINDOW_DAYS - 1);
    if (!HospitalRules.isDate(date)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD.", field: "date"};
    }
    if (date < today || date > last) {
      return {ok: false, reason: `Slots can be booked from today (${today}) up to ${last}.`, field: "date"};
    }
    return null;
  }

  /** Earliest free slots per specialist. `open` is sorted and already later than now. */
  static earliest(open, args, dataSource) {
    const filter = HospitalV2.doctorFilter(args);
    if (!filter.ok) {
      return filter;
    }
    const count = Number.isInteger(args.count) ? Math.min(Math.max(args.count, 1), 6) : 3;
    return {ok: true, doctors: filter.doctorIds.map((id) => ({...HospitalV2.doctorView(HospitalV2.doctor(id)), slots: open.filter((row) => row.specialistId === id).slice(0, count).map(HospitalV2.slotView)})), dataSource};
  }

  static onDate(open, args, dataSource) {
    const filter = HospitalV2.doctorFilter(args);
    if (!filter.ok) {
      return filter;
    }
    const slots = open.filter((row) => filter.doctorIds.includes(row.specialistId) && row.date === args.date).map(HospitalV2.slotView);
    return {ok: true, date: args.date, slots, count: slots.length, dataSource};
  }

  static checkTime(open, args, dataSource) {
    if (typeof args.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(args.time)) {
      return {ok: false, reason: "Give the time as HH:MM, such as 09:30.", field: "time"};
    }
    const day = HospitalV2.onDate(open, args, dataSource);
    if (!day.ok) {
      return day;
    }
    const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const exact = day.slots.filter((slot) => slot.time === args.time);
    const nearest = day.slots.filter((slot) => slot.time !== args.time)
      .sort((a, b) => Math.abs(minutes(a.time) - minutes(args.time)) - Math.abs(minutes(b.time) - minutes(args.time))).slice(0, 4)
      .sort((a, b) => a.time.localeCompare(b.time));
    return {ok: true, date: args.date, time: args.time, free: exact.length > 0, slots: exact, alternatives: exact.length ? [] : nearest, dataSource};
  }

  /**
   * Wards with free beds: beds not occupied, not being cleaned and not reserved.
   *
   * :param wards: The snapshot's wards.
   * :param reserved: Reserved bed bookings ({wardId}).
   */
  static wards(wards, reserved, dataSource) {
    return {
      ok: true,
      wards: wards.map((ward) => {
        const held = reserved.filter((row) => row.wardId === ward.id).length;
        return {id: ward.id, name: ward.name, type: ward.type, department: ward.departmentId, total: ward.total, free: Math.max(0, ward.total - ward.occupied - ward.cleaning - held), bookable: HospitalV2.BOOKABLE_BED_TYPES.includes(ward.type), visiting: ward.visiting};
      }),
      amenities: HospitalV2.BOOKABLE.map((item) => ({code: item.code, name: item.name, price: item.priceCents ? HospitalRules.euro(item.priceCents) : "free"})),
      dataSource,
    };
  }
}
