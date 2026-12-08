import { HospitalData } from "./hospital-data.js";

/**
 * Alderbrook General Hospital's rules, as plain functions of the data: dates and clinic
 * slots, the beds board, the public state, the slot search, claims for completed visits
 * and the checks on staff input. The page, the action bridge and the server all use
 * them, so every place gives the same answer. Nothing here reads a page or a database.
 */
export class HospitalRules {
  /** A date as the actions take it. */
  static DATE = /^\d{4}-\d{2}-\d{2}$/;

  /** The most slots one search returns. */
  static MAX_SLOTS = 30;

  /**
   * Today's date and time on the hospital's clock.
   *
   * :param now: The current time.
   * :return: {date: "2026-11-24", time: "14:05", label: "Tue, Nov 24, 2026"}.
   */
  static today(now = new Date()) {
    const parts = {};
    const format = new Intl.DateTimeFormat("en-CA", {
      timeZone: HospitalData.TIME_ZONE,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
    for (const part of format.formatToParts(now)) {
      parts[part.type] = part.value;
    }
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    return {date: date, time: `${parts.hour}:${parts.minute}`, label: HospitalRules.dateLabel(date)};
  }

  /**
   * Say whether a text is a real calendar date in the form 2026-11-24.
   *
   * :param text: The text.
   * :return: True for a real date.
   */
  static isDate(text) {
    if (typeof text !== "string" || !HospitalRules.DATE.test(text)) {
      return false;
    }
    const day = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === text;
  }

  /**
   * :param date: A date such as "2026-11-24".
   * :return: Its weekday, such as "Tue".
   */
  static weekday(date) {
    return HospitalData.WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  }

  /**
   * :param date: A date such as "2026-11-24".
   * :return: The date with its weekday, such as "Tue, Nov 24, 2026".
   */
  static dateLabel(date) {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
      timeZone: "UTC", weekday: "short", month: "short", day: "numeric", year: "numeric",
    });
  }

  /**
   * :param date: A date such as "2026-11-24".
   * :param days: Days to add, may be negative.
   * :return: The new date.
   */
  static addDays(date, days) {
    const day = new Date(`${date}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
  }

  /**
   * :param cents: An amount in cents.
   * :return: The amount as the page shows it, such as "€12.40".
   */
  static euro(cents) {
    const whole = Math.floor(cents / 100).toLocaleString("en-US");
    return `€${whole}.${String(cents % 100).padStart(2, "0")}`;
  }

  /**
   * Every clinic slot between two dates, both included, from the specialists' clinic
   * days. Slot ids are fixed, such as "marsh-20261126-0930", so making them twice gives
   * the same slots.
   *
   * :param fromDate: The first date.
   * :param toDate: The last date.
   * :param specialists: The specialists, by default the seed list.
   * :return: A list of {id, specialistId, departmentId, date, time, minutes}.
   */
  static slotRows(fromDate, toDate, specialists = HospitalData.SPECIALISTS) {
    const rows = [];
    for (let date = fromDate; date <= toDate; date = HospitalRules.addDays(date, 1)) {
      const weekday = HospitalRules.weekday(date);
      for (const specialist of specialists) {
        if (!specialist.clinicDays.includes(weekday)) {
          continue;
        }
        for (const time of HospitalData.SLOT_TIMES) {
          rows.push({
            id: `${specialist.id}-${date.replaceAll("-", "")}-${time.replace(":", "")}`,
            specialistId: specialist.id,
            departmentId: specialist.departmentId,
            date: date,
            time: time,
            minutes: HospitalData.SLOT_MINUTES,
          });
        }
      }
    }
    return rows;
  }

  /**
   * The seed data in the shape the stores and the server keep it.
   *
   * :return: {departments, wards, er, amenities, specialists, insurers}, a copy.
   */
  static seedSnapshot() {
    return structuredClone({
      departments: HospitalData.DEPARTMENTS,
      wards: HospitalData.WARDS,
      er: {...HospitalData.ER_SEED, updatedAt: null},
      amenities: HospitalData.AMENITIES,
      specialists: HospitalData.SPECIALISTS,
      insurers: HospitalData.INSURERS,
    });
  }

  /**
   * Beds by type: total, occupied, being cleaned and free, summed over the wards.
   *
   * :param wards: The wards with total, occupied and cleaning.
   * :return: One row per bed type, in board order.
   */
  static bedBoard(wards) {
    return Object.entries(HospitalData.BED_TYPES).map(([type, label]) => {
      const row = {type: type, label: label, total: 0, occupied: 0, cleaning: 0, free: 0};
      for (const ward of wards) {
        if (ward.type === type) {
          row.total += ward.total;
          row.occupied += ward.occupied;
          row.cleaning += ward.cleaning;
        }
      }
      row.free = Math.max(0, row.total - row.occupied - row.cleaning);
      return row;
    });
  }

  /**
   * :param waitMinutes: The emergency wait in minutes.
   * :return: The wait as the page shows it, such as "about 45 min" or "about 1 h 20 min".
   */
  static waitLabel(waitMinutes) {
    if (waitMinutes < 60) {
      return `about ${waitMinutes} min`;
    }
    const minutes = waitMinutes % 60;
    return `about ${Math.floor(waitMinutes / 60)} h${minutes ? ` ${minutes} min` : ""}`;
  }

  /**
   * The amenities as the page and the assistant show them, with the visiting hours of
   * each ward.
   *
   * :param snapshot: The hospital's data.
   * :return: {amenities, visitingHours, visitingNote}.
   */
  static amenitiesView(snapshot) {
    const amenities = snapshot.amenities.map((amenity) => {
      const view = {key: amenity.key, name: amenity.name, summary: amenity.summary};
      const data = amenity.data || {};
      if (data.hours) {
        view.hours = data.hours;
      }
      if (data.languages) {
        view.languages = [...data.languages];
      }
      if (amenity.key === "parking") {
        view.spacesFree = data.spacesFree;
        view.spacesTotal = data.spacesTotal;
        view.fee = `${HospitalRules.euro(data.feePerHourCents)} per hour, at most ${HospitalRules.euro(data.dailyCapCents)} a day`;
      }
      return view;
    });
    const departments = new Map(snapshot.departments.map((department) => [department.id, department.name]));
    return {
      amenities: amenities,
      visitingHours: snapshot.wards.map((ward) => ({
        ward: ward.name,
        bedType: HospitalData.BED_TYPES[ward.type],
        department: departments.get(ward.departmentId),
        hours: ward.visiting,
      })),
      visitingNote: HospitalData.FACTS.visiting,
    };
  }

  /**
   * Everything the public may see: facts, today, the emergency wait, beds, wards,
   * departments with their specialists, amenities, insurers and partner links. No
   * appointment and no patient.
   *
   * :param snapshot: The hospital's data.
   * :param now: The current time.
   * :return: Plain JSON data.
   */
  static publicState(snapshot, now = new Date()) {
    const beds = HospitalRules.bedBoard(snapshot.wards);
    const departmentNames = new Map(snapshot.departments.map((department) => [department.id, department.name]));
    return {
      hospital: {name: HospitalData.NAME, ...HospitalData.FACTS},
      today: HospitalRules.today(now),
      er: {
        waitMinutes: snapshot.er.waitMinutes,
        waitLabel: HospitalRules.waitLabel(snapshot.er.waitMinutes),
        patientsWaiting: snapshot.er.patientsWaiting,
        updatedAt: snapshot.er.updatedAt,
      },
      bedsFree: beds.reduce((sum, row) => sum + row.free, 0),
      beds: beds,
      wards: snapshot.wards.map((ward) => ({
        id: ward.id,
        name: ward.name,
        bedType: ward.type,
        department: departmentNames.get(ward.departmentId),
        total: ward.total,
        occupied: ward.occupied,
        cleaning: ward.cleaning,
        free: Math.max(0, ward.total - ward.occupied - ward.cleaning),
      })),
      departments: snapshot.departments.map((department) => ({
        id: department.id,
        name: department.name,
        location: department.location,
        about: department.about,
        bookable: department.bookable,
        specialists: snapshot.specialists
          .filter((specialist) => specialist.departmentId === department.id)
          .map((specialist) => ({name: specialist.name, languages: [...specialist.languages], clinicDays: [...specialist.clinicDays]})),
      })),
      ...HospitalRules.amenitiesView(snapshot),
      insurers: snapshot.insurers.map((insurer) => ({name: insurer.name, plans: [...insurer.plans], directBilling: insurer.directBilling})),
      partners: HospitalData.PARTNERS.map((partner) => ({...partner})),
    };
  }

  /**
   * Check a slot search. Changes nothing.
   *
   * :param args: department, and optional date and language.
   * :param now: The current time.
   * :return: {ok: true, department, from, to, language} or {ok: false, reason, field}.
   */
  static checkSlotQuery(args, now = new Date()) {
    const department = HospitalData.DEPARTMENTS.find((item) => item.id === args.department);
    if (!department) {
      return {ok: false, reason: "Choose a department.", field: "department"};
    }
    if (!department.bookable) {
      return {ok: false, reason: "The Emergency department has no booked appointments: come in, or call your local emergency number.", field: "department"};
    }
    const today = HospitalRules.today(now).date;
    const last = HospitalRules.addDays(today, HospitalData.BOOKING_DAYS - 1);
    let from = today;
    let to = HospitalRules.addDays(today, 6);
    if (args.date !== undefined && args.date !== null && args.date !== "") {
      if (!HospitalRules.isDate(args.date)) {
        return {ok: false, reason: "Give the date as YYYY-MM-DD, such as 2026-11-26.", field: "date"};
      }
      if (args.date < today) {
        return {ok: false, reason: `That date has passed. Today is ${HospitalRules.dateLabel(today)}.`, field: "date"};
      }
      if (args.date > last) {
        return {ok: false, reason: `Clinics are open for booking up to ${HospitalRules.dateLabel(last)}.`, field: "date"};
      }
      from = args.date;
      to = args.date;
    }
    const language = typeof args.language === "string" ? args.language.trim() : "";
    if (language.length > 40) {
      return {ok: false, reason: "Give the language as one word, such as Polish.", field: "language"};
    }
    return {ok: true, department: department, from: from, to: to, language: language};
  }

  /**
   * Find free clinic slots. Changes nothing and books nothing.
   *
   * :param freeRows: The slots nobody has booked, from slotRows() or the database.
   * :param specialists: The specialists.
   * :param args: department, and optional date and language.
   * :param now: The current time.
   * :return: {ok: true, ...} with the slots, or {ok: false, reason, field}.
   */
  static findSlots(freeRows, specialists, args, now = new Date()) {
    const query = HospitalRules.checkSlotQuery(args, now);
    if (!query.ok) {
      return query;
    }
    const today = HospitalRules.today(now);
    const byId = new Map(specialists.map((specialist) => [specialist.id, specialist]));
    const wanted = query.language.toLowerCase();
    const found = freeRows
      .filter((row) => row.departmentId === query.department.id && row.date >= query.from && row.date <= query.to)
      .filter((row) => row.date > today.date || row.time > today.time)
      .filter((row) => !wanted || byId.get(row.specialistId)?.languages.some((language) => language.toLowerCase() === wanted))
      .sort((a, b) => (a.date + a.time + a.specialistId).localeCompare(b.date + b.time + b.specialistId));
    const slots = found.slice(0, HospitalRules.MAX_SLOTS).map((row) => ({
      slotId: row.id,
      date: row.date,
      dateLabel: HospitalRules.dateLabel(row.date),
      time: row.time,
      minutes: row.minutes,
      specialist: byId.get(row.specialistId)?.name,
      languages: [...(byId.get(row.specialistId)?.languages || [])],
    }));
    const languages = new Set();
    for (const specialist of specialists) {
      if (specialist.departmentId === query.department.id) {
        specialist.languages.forEach(languages.add.bind(languages));
      }
    }
    return {
      ok: true,
      department: query.department.name,
      location: query.department.location,
      dateFrom: query.from,
      dateTo: query.to,
      language: query.language || null,
      languagesInDepartment: [...languages].sort(),
      count: found.length,
      shown: slots.length,
      slots: slots,
      howToBook: "These synthetic times are read-only: this static demo does not book or contact a patient hub.",
    };
  }

  /**
   * The services and amounts of a completed appointment.
   *
   * :param completion: {viaEmergency, admitDays, icuDays}.
   * :return: {services: [{code, label, quantity, unitCents, amountCents, amount}], totalCents, total}.
   */
  static services(completion) {
    const lines = [[completion.viaEmergency ? "ER-VISIT" : "SPEC-VISIT", 1]];
    if (completion.admitDays > 0) {
      lines.push(["ADMIT-DAY", completion.admitDays]);
    }
    if (completion.icuDays > 0) {
      lines.push(["ICU-DAY", completion.icuDays]);
    }
    const services = lines.map(([code, quantity]) => {
      const unit = HospitalData.SERVICE_CODES[code].cents;
      return {
        code: code,
        label: HospitalData.SERVICE_CODES[code].label,
        quantity: quantity,
        unitCents: unit,
        amountCents: unit * quantity,
        amount: HospitalRules.euro(unit * quantity),
      };
    });
    const totalCents = services.reduce((sum, line) => sum + line.amountCents, 0);
    return {services: services, totalCents: totalCents, total: HospitalRules.euro(totalCents)};
  }

  /**
   * Check the staff's completion of an appointment.
   *
   * :param body: {viaEmergency?, admitDays?, icuDays?}.
   * :return: {ok: true, completion} or {ok: false, reason, field}.
   */
  static checkCompletion(body) {
    const known = new Set(["viaEmergency", "admitDays", "icuDays"]);
    for (const key of Object.keys(body || {})) {
      if (!known.has(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    const completion = {viaEmergency: false, admitDays: 0, icuDays: 0, ...body};
    if (typeof completion.viaEmergency !== "boolean") {
      return {ok: false, reason: "viaEmergency must be true or false.", field: "viaEmergency"};
    }
    for (const field of ["admitDays", "icuDays"]) {
      if (!Number.isInteger(completion[field]) || completion[field] < 0 || completion[field] > 60) {
        return {ok: false, reason: `${field} must be a whole number from 0 to 60.`, field: field};
      }
    }
    return {ok: true, completion: completion};
  }

  /**
   * Check a blood request from the staff.
   *
   * :param body: {bloodGroup, component, units, urgency, wardId?}.
   * :param now: The current time.
   * :return: {ok: true, request} with neededBy, or {ok: false, reason, field}.
   */
  static checkBloodRequest(body, now = new Date()) {
    const known = new Set(["bloodGroup", "component", "units", "urgency", "wardId"]);
    for (const key of Object.keys(body || {})) {
      if (!known.has(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    body = body || {};
    if (!HospitalData.BLOOD_GROUPS.includes(body.bloodGroup)) {
      return {ok: false, reason: "Choose a blood group, such as O-.", field: "bloodGroup"};
    }
    if (!Object.hasOwn(HospitalData.BLOOD_COMPONENTS, body.component)) {
      return {ok: false, reason: "Choose red_cells, platelets or plasma.", field: "component"};
    }
    if (!Number.isInteger(body.units) || body.units < 1 || body.units > 20) {
      return {ok: false, reason: "Units must be a whole number from 1 to 20.", field: "units"};
    }
    if (!Object.hasOwn(HospitalData.BLOOD_URGENCY, body.urgency)) {
      return {ok: false, reason: "Choose emergency, urgent or routine.", field: "urgency"};
    }
    if (body.wardId !== undefined && body.wardId !== null && !HospitalData.WARDS.some((ward) => ward.id === body.wardId)) {
      return {ok: false, reason: "Choose one of the hospital's wards.", field: "wardId"};
    }
    const hours = HospitalData.BLOOD_URGENCY[body.urgency].neededWithinHours;
    return {
      ok: true,
      request: {
        bloodGroup: body.bloodGroup,
        component: body.component,
        units: body.units,
        urgency: body.urgency,
        wardId: body.wardId ?? null,
        neededBy: new Date(now.getTime() + hours * 3600000).toISOString(),
        asksDonors: body.urgency === "emergency" || body.urgency === "urgent",
      },
    };
  }

  /**
   * Check a new emergency wait from the staff.
   *
   * :param body: {waitMinutes, patientsWaiting}.
   * :return: {ok: true, er} or {ok: false, reason, field}.
   */
  static checkErUpdate(body) {
    body = body || {};
    for (const key of Object.keys(body)) {
      if (!["waitMinutes", "patientsWaiting"].includes(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    if (!Number.isInteger(body.waitMinutes) || body.waitMinutes < 0 || body.waitMinutes > 1440) {
      return {ok: false, reason: "waitMinutes must be a whole number from 0 to 1440.", field: "waitMinutes"};
    }
    if (!Number.isInteger(body.patientsWaiting) || body.patientsWaiting < 0 || body.patientsWaiting > 500) {
      return {ok: false, reason: "patientsWaiting must be a whole number from 0 to 500.", field: "patientsWaiting"};
    }
    return {ok: true, er: {waitMinutes: body.waitMinutes, patientsWaiting: body.patientsWaiting}};
  }

  /**
   * Check new bed counts for a ward from the staff.
   *
   * :param ward: The ward as stored, with total.
   * :param body: {occupied, cleaning}.
   * :return: {ok: true, beds} or {ok: false, reason, field}.
   */
  static checkWardUpdate(ward, body) {
    body = body || {};
    for (const key of Object.keys(body)) {
      if (!["occupied", "cleaning"].includes(key)) {
        return {ok: false, reason: `Unknown field: ${key}.`, field: key};
      }
    }
    for (const field of ["occupied", "cleaning"]) {
      if (!Number.isInteger(body[field]) || body[field] < 0) {
        return {ok: false, reason: `${field} must be a whole number, 0 or more.`, field: field};
      }
    }
    if (body.occupied + body.cleaning > ward.total) {
      return {ok: false, reason: `${ward.name} has ${ward.total} beds: occupied and cleaning together cannot be more.`, field: "occupied"};
    }
    return {ok: true, beds: {occupied: body.occupied, cleaning: body.cleaning}};
  }
}
