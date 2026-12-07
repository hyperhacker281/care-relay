// Groups the patient's care into VISITS. A visit starts with a clinic or hospital
// appointment on a date; the lab tests, prescriptions (and their pharmacy status),
// diagnosis notes, bills in the claim basket and hospital bed or amenity stays that belong
// to it hang under it. Anything with no appointment behind it (a lab test booked directly,
// a pharmacy order) goes to "direct services" and never needs a visit.
//
// This module is pure: it reads the data CareApi.getMyCare and ProfileApi already hold and
// touches no page, no network and no token. The issuer still owns every original
// (docs/care-v2.md): a visit is only a view, and the claim basket stays the patient's.
//
// How a thing finds its visit: first an explicit reference it carries (appointmentRef,
// appointmentCode, visitId), then an ID it shares with something already placed (a
// pharmacy prescription and its clinic prescription share the rxCode, a lab booking and
// the clinic's lab order share the order code), then the same patient and a date within
// WINDOW_DAYS after the appointment. The providers' patient views do not send the
// appointment reference for every record yet, so the date window is the common case.

import { HubData } from "./hub-data.js";

/**
 * Builds the visit list from a care summary, the claim basket and the record copies.
 */
export class Visits {
  /** How many days after an appointment its tests, prescriptions and bills still belong to it. */
  static WINDOW_DAYS = 14;

  /** Most visits given to the assistant. */
  static COMPACT_LIMIT = 12;

  /** The statuses a visit can have, with the words the page shows. */
  static STATUS_LABELS = {
    upcoming: "Upcoming",
    in_progress: "In progress",
    completed: "Completed",
    ready: "Ready for your claim",
    sent: "Sent",
  };

  /** Appointment statuses that mean it will not happen. */
  static CLOSED = /cancel|no.?show/i;

  /** Statuses that mean a step is finished. */
  static DONE = /done|complet|attend|result|releas|dispens|\bcollected\b|checked.?out|discharg/i;

  /** Record kinds that show as the visit's diagnosis or notes step. */
  static NOTE_KINDS = ["visit_note", "diagnosis", "discharge", "referral"];

  // ---- dates ------------------------------------------------------------------------

  /**
   * :param text: Any text with a date: "2026-11-24 10:30", "Tue, Nov 24, 2026 10:30".
   * :return: The date as a whole day number (days since 1970, local calendar), or NaN.
   */
  static dayIndex(text) {
    const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(String(text || ""));
    if (iso) {
      return Math.round(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])) / 86400000);
    }
    const parsed = Date.parse(String(text || "").replace(/^[A-Za-z]{3},\s*/, "").replace(/\s\d{1,2}:\d{2}.*$/, ""));
    if (Number.isNaN(parsed)) {
      return NaN;
    }
    const date = new Date(parsed);
    return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  }

  /**
   * :param ms: A time in milliseconds.
   * :return: The local calendar day as a day number.
   */
  static dayOfTime(ms) {
    const date = new Date(ms);
    return Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  }

  /**
   * :param day: A day number.
   * :return: "YYYY-MM-DD".
   */
  static isoDay(day) {
    return Number.isFinite(day) ? new Date(day * 86400000).toISOString().slice(0, 10) : "";
  }

  /**
   * :param text: A date and time such as "2026-11-24 10:30".
   * :return: "HH:MM", or "" when there is no time.
   */
  static clock(text) {
    const match = /\b(\d{1,2}:\d{2})\b/.exec(String(text || ""));
    return match ? match[1].padStart(5, "0") : "";
  }

  // ---- building -----------------------------------------------------------------------

  /**
   * Group the care into visits and direct services.
   *
   * :param input: {care, basket, records, patientId, subject, now}. care is the summary from
   *   CareApi.getMyCare. basket is the registry's claim basket answer ({items}) or null when
   *   it was not read. records are the registry's record copies or null. patientId limits
   *   the result to one person (null: everyone in the summary). subject is the person
   *   the basket and records were read for. now is a time in milliseconds.
   * :return: {visits, direct, billsKnown}. visits are newest first; each has id, org, patient,
   *   date, time, title, with, where, status (upcoming, in_progress, completed, ready, sent),
   *   statusLabel, completed, readyForInsurer, steps [{kind, label, detail, done, ...}], bills
   *   [{id, description, amount, status}], readyItemIds (draft basket items) and contacts [].
   *   direct is a list of {kind, id, label, detail, status, date, patient, org, bills}.
   */
  static build(input) {
    const care = input && input.care;
    if (!care || care.ok === false || !care.hospital || !care.clinic) {
      return {visits: [], direct: [], billsKnown: false};
    }
    const today = Visits.dayOfTime(input.now === undefined ? Date.now() : input.now);
    const subject = input.subject || (care.patient && care.patient.id) || null;
    const wanted = (patient) => !input.patientId || !patient || patient === input.patientId;
    const same = (a, b) => !a || !b || a === b;
    const billsKnown = Boolean(input.basket && Array.isArray(input.basket.items));

    const anchors = Visits.anchors(care).filter((a) => wanted(a.patient));
    const byId = new Map(anchors.map((a) => [a.id, a]));
    const direct = [];

    const near = (item, org) => {
      for (const ref of item.refs) {
        const hit = byId.get(ref);
        if (hit && same(hit.patient, item.patient)) {
          return hit;
        }
      }
      if (!Number.isFinite(item.day)) {
        return null;
      }
      let found = anchors.filter((a) => same(a.patient, item.patient) && a.day <= item.day && item.day <= a.day + Visits.WINDOW_DAYS);
      const preferred = org ? found.filter((a) => a.org === org) : [];
      found = preferred.length ? preferred : found;
      found.sort((a, b) => b.day - a.day || String(b.time).localeCompare(String(a.time)));
      return found[0] || null;
    };

    // Lab tests: the lab's orders and bookings, merged with the clinic's own order record.
    const labs = Visits.labEntries(care).filter((e) => wanted(e.patient));
    for (const entry of labs) {
      entry.anchor = entry.direct ? (Visits.refHit(entry, byId, same) || null) : near(entry, null);
    }
    const reports = (care.lab && care.lab.reports || []).filter((r) => wanted(r.patient)).map((r) => ({
      id: r.id, patient: r.patient, label: r.test || "Lab result", day: Visits.dayIndex(r.released), summary: r.summary, flags: r.flags || [],
      bookingCode: r.bookingCode || null, testCode: r.testCode || null, refs: Visits.refs(r),
    }));
    for (const report of reports) {
      const entry = labs.find((e) => report.bookingCode && e.codes.has(report.bookingCode))
        || labs.find((e) => !report.bookingCode && report.testCode && same(e.patient, report.patient) && e.testCodes.has(report.testCode)
          && (!Number.isFinite(e.day) || (e.day <= report.day && report.day <= e.day + Visits.WINDOW_DAYS)));
      report.entry = entry || null;
      if (entry) {
        entry.reports.push(report);
      } else {
        report.anchor = near(report, null);
      }
    }

    // Prescriptions: the clinic's, merged with where each one reached a pharmacy.
    const rxs = Visits.rxEntries(care).filter((e) => wanted(e.patient));
    for (const entry of rxs) {
      entry.anchor = entry.direct ? (Visits.refHit(entry, byId, same) || null) : near(entry, null);
    }

    // Hospital beds and amenities.
    const stays = (care.hospital.appointments || []).filter((a) => Visits.isStay(a) && !Visits.CLOSED.test(a.status || "") && wanted(a.patient)).map((a) => ({
      id: a.id, patient: a.patient, org: "hospital", label: `${a.department}: ${a.specialist || a.where || ""}`.replace(/:\s*$/, ""), where: a.where,
      day: Visits.dayIndex(a.when), end: Visits.endDay(a.when), status: a.status, refs: Visits.refs(a),
    }));
    for (const stay of stays) {
      stay.anchor = near(stay, "hospital");
    }

    // Diagnosis and notes from the record copies.
    const notes = (input.records || []).filter((r) => Visits.NOTE_KINDS.includes(r.kind) && !r.superseded && wanted(r.patientId || subject)).map((r) => ({
      id: r.id, patient: r.patientId || subject, label: r.title || r.kind, day: Visits.dayIndex(r.summary && r.summary.date || r.createdAt),
      refs: [...Visits.refs(r.summary || {}), ...(byId.has(r.issuerRef) ? [r.issuerRef] : [])],
    }));
    for (const note of notes) {
      note.anchor = near(note, null);
    }

    // Bills in the claim basket.
    const bills = ((input.basket && input.basket.items) || []).filter((b) => wanted(b.patientId || subject)).map((b) => ({
      id: b.id, patient: b.patientId || subject, org: b.providerKey, description: b.description, amount: b.amount, status: b.status,
      ref: b.providerRef || "", day: Visits.dayIndex(b.serviceDate), refs: Visits.refs(b),
    }));
    for (const bill of bills) {
      const entry = Visits.entryOfBill(bill, labs, rxs, stays);
      if (entry) {
        bill.anchor = entry.anchor || null;
        bill.entry = entry;
        (entry.bills = entry.bills || []).push(bill);
      } else {
        bill.anchor = near(bill, bill.org);
        if (!bill.anchor) {
          direct.push({kind: "bill", id: `bill-${bill.id}`, org: bill.org, patient: bill.patient, label: bill.description, detail: `${bill.amount || ""} in your claim basket`.trim(),
            status: bill.status, date: Visits.isoDay(bill.day), bills: [bill]});
        }
      }
    }

    // Hang everything under its visit.
    for (const entry of labs) {
      if (entry.anchor) {
        entry.anchor.labs.push(entry);
      } else {
        direct.push(Visits.directLab(entry, today));
      }
    }
    for (const entry of rxs) {
      if (entry.anchor) {
        entry.anchor.rxs.push(entry);
      } else {
        direct.push(Visits.directRx(entry));
      }
    }
    for (const report of reports.filter((r) => !r.entry)) {
      if (report.anchor) {
        report.anchor.reports.push(report);
      } else {
        direct.push({kind: "lab", id: `report-${report.id}`, org: "lab", patient: report.patient, label: `Lab result: ${report.label}`, detail: report.summary || "", status: report.flags.length ? "flagged" : "in range", date: Visits.isoDay(report.day), bills: []});
      }
    }
    for (const stay of stays) {
      if (stay.anchor) {
        stay.anchor.stays.push(stay);
      } else {
        direct.push({kind: "stay", id: stay.id, org: "hospital", patient: stay.patient, label: stay.label, detail: stay.where ? String(stay.where) : "", status: stay.status || "", date: Visits.isoDay(stay.day), bills: []});
      }
    }
    for (const note of notes.filter((n) => n.anchor)) {
      note.anchor.notes.push(note);
    }
    for (const bill of bills.filter((b) => b.anchor)) {
      bill.anchor.bills.push(bill);
    }

    // The basket is read for one person; for anyone else it says nothing about their bills.
    const billsFor = (patient) => billsKnown && (!patient || !subject || patient === subject);
    const visits = anchors.map((anchor) => Visits.finish(anchor, today, billsFor(anchor.patient))).sort((a, b) => b.date.localeCompare(a.date) || String(b.time).localeCompare(String(a.time)));
    direct.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return {visits, direct, billsKnown};
  }

  /**
   * :param care: The care summary.
   * :return: The appointment anchors (clinic visits, clinic appointments, hospital appointments).
   */
  static anchors(care) {
    const make = (org, a, title, where, who) => ({
      id: a.id, org, patient: a.patient, day: Visits.dayIndex(a.when), time: Visits.clock(a.when), when: a.when, title, where: where || "", who: who || "", status: a.status || "",
      claim: a.claim || null, labs: [], rxs: [], stays: [], notes: [], reports: [], bills: [],
    });
    return [
      ...(care.hospital.appointments || []).filter((a) => !Visits.isStay(a)).map((a) => make("hospital", a, `${a.department} with ${a.specialist}`, a.where, a.specialist)),
      ...(care.clinic.visits || []).map((v) => make("clinic", v, `${v.reason || "Visit"} with ${v.doctor}`, v.type, v.doctor)),
    ].filter((a) => Number.isFinite(a.day) && !Visits.CLOSED.test(a.status));
  }

  /**
   * :param a: A hospital "appointment" row.
   * :return: True when it is a bed or amenity booking, not an appointment.
   */
  static isStay(a) {
    return a.kind === "bed" || a.kind === "amenity" || /^(bed reservation|amenity)$/i.test(a.department || "");
  }

  /**
   * :param text: A date range such as "2026-11-25 to 2026-11-28".
   * :return: The last day of the range as a day number, or NaN.
   */
  static endDay(text) {
    const all = [...String(text || "").matchAll(/\d{4}-\d{2}-\d{2}/g)];
    return all.length > 1 ? Visits.dayIndex(all[all.length - 1][0]) : NaN;
  }

  /**
   * :param row: Anything a provider sent.
   * :return: The appointment IDs it names itself, if the provider sent any.
   */
  static refs(row) {
    return [row.appointmentRef, row.appointmentCode, row.visitId, row.appointment].filter((v) => typeof v === "string" && v);
  }

  /**
   * :param entry: A lab or prescription entry.
   * :param byId: The anchors by ID.
   * :param same: Compares two patient IDs.
   * :return: The anchor the entry names itself, or undefined.
   */
  static refHit(entry, byId, same) {
    for (const ref of entry.refs) {
      const hit = byId.get(ref);
      if (hit && same(hit.patient, entry.patient)) {
        return hit;
      }
    }
    return undefined;
  }

  /**
   * Merge the lab's orders and bookings with the clinic's own lab order records.
   *
   * :param care: The care summary.
   * :return: Lab entries: {key, codes, patient, names, tests, bookings, day, direct, refs, reports}.
   */
  static labEntries(care) {
    const entries = new Map();
    const labKey = (code) => [...entries.values()].find((e) => e.codes.has(code));
    const ensure = (row, key) => {
      let entry = labKey(key) || (row.orderCode && labKey(row.orderCode));
      if (!entry) {
        entry = {key, codes: new Set(), testCodes: new Set(), patient: row.patient, tests: [], names: [], bookings: [], day: NaN, direct: true, refs: [], reports: [], clinicOrder: false, anchor: null};
        entries.set(key, entry);
      }
      entry.codes.add(key);
      if (row.orderCode) {
        entry.codes.add(row.orderCode);
      }
      return entry;
    };
    for (const o of (care.clinic.labOrders || [])) {
      const entry = ensure(o, o.code);
      entry.clinicOrder = true;
      entry.direct = false;
      entry.created = Visits.dayIndex(o.created);
      for (const code of String(o.tests || "").split(/,\s*/).filter(Boolean)) {
        entry.testCodes.add(code);
        if (!entry.names.length) {
          entry.fallbackNames = [...(entry.fallbackNames || []), code];
        }
      }
      entry.refs.push(...Visits.refs(o));
    }
    for (const o of (care.lab && care.lab.orders || [])) {
      const entry = ensure(o, o.orderCode || o.code);
      entry.codes.add(o.code);
      if (o.from !== "You booked" || o.orderCode) {
        entry.direct = false;
      }
      for (const t of o.tests || []) {
        entry.tests.push(t);
        entry.names.push(t.name || t.code);
        entry.testCodes.add(t.code);
      }
      for (const b of o.bookings || []) {
        entry.bookings.push({id: b.id, day: Visits.dayIndex(b.when), when: b.when, status: b.status});
        entry.codes.add(b.id);
      }
      entry.refs.push(...Visits.refs(o));
    }
    const result = [...entries.values()];
    for (const entry of result) {
      const days = entry.bookings.map((b) => b.day).filter(Number.isFinite);
      entry.day = days.length ? Math.min(...days) : (Number.isFinite(entry.created) ? entry.created : NaN);
      entry.names = [...new Set(entry.names.length ? entry.names : (entry.fallbackNames || []))];
    }
    return result;
  }

  /**
   * Merge the clinic's prescriptions with their pharmacy copies.
   *
   * :param care: The care summary.
   * :return: Prescription entries: {code, patient, medicines, day, status, sentTo, pharmacy, direct, refs}.
   */
  static rxEntries(care) {
    const entries = new Map();
    for (const r of care.clinic.prescriptions || []) {
      entries.set(r.code, {code: r.code, patient: r.patient, medicines: r.medicines, day: Visits.dayIndex(r.issued), status: r.status || "", sentTo: r.sentTo || null,
        pharmacy: null, direct: false, refs: Visits.refs(r), anchor: null});
    }
    for (const shop of care.pharmacies || []) {
      for (const r of shop.prescriptions || []) {
        let entry = entries.get(r.rxCode);
        if (!entry) {
          entry = {code: r.rxCode, patient: r.patient, medicines: r.medicines, day: NaN, status: "", sentTo: shop.name, pharmacy: null, direct: true, refs: Visits.refs(r), anchor: null};
          entries.set(r.rxCode, entry);
        }
        entry.pharmacy = {key: shop.pharmacy, name: shop.name, status: r.status || "", reserved: Boolean(r.collection)};
      }
    }
    return [...entries.values()];
  }

  /**
   * Find the lab test, prescription or stay a bill is for.
   *
   * :param bill: A claim basket bill.
   * :param labs: The lab entries.
   * :param rxs: The prescription entries.
   * :param stays: The stays.
   * :return: The entry, or null when the bill names no such thing.
   */
  static entryOfBill(bill, labs, rxs, stays) {
    const base = String(bill.ref).replace(/-\d+$/, "");
    const named = (entry) => bill.ref && [...(entry.codes || [entry.code || entry.id])].some((c) => c === bill.ref || c === base);
    const known = [...labs, ...rxs, ...stays].find(named);
    if (known) {
      return known;
    }
    const same = (entry) => !entry.patient || !bill.patient || entry.patient === bill.patient;
    if (bill.org === "lab" && Number.isFinite(bill.day)) {
      return labs.find((e) => same(e) && e.bookings.some((b) => Number.isFinite(b.day) && Math.abs(b.day - bill.day) <= 1)) || null;
    }
    if (String(bill.org).startsWith("pharmacy-") && Number.isFinite(bill.day)) {
      return rxs.find((e) => same(e) && e.pharmacy && e.pharmacy.key === bill.org && Number.isFinite(e.day) && e.day <= bill.day && bill.day <= e.day + Visits.WINDOW_DAYS) || null;
    }
    return null;
  }

  /** :return: The direct-services row for a lab entry. */
  static directLab(entry, today) {
    const step = Visits.labStep(entry, today);
    return {kind: "lab", id: entry.key, org: "lab", patient: entry.patient, label: `Lab test: ${entry.names.join(", ") || entry.key}`, detail: step.detail,
      status: step.done ? "done" : "open", date: Visits.isoDay(entry.day), bills: entry.bills || []};
  }

  /** :return: The direct-services row for a prescription entry. */
  static directRx(entry) {
    const step = Visits.rxStep(entry);
    return {kind: "pharmacy", id: entry.code, org: entry.pharmacy ? entry.pharmacy.key : "clinic", patient: entry.patient, label: `Prescription ${entry.code}: ${entry.medicines}`,
      detail: step.detail, status: step.done ? "done" : "open", date: Visits.isoDay(entry.day), bills: entry.bills || []};
  }

  // ---- steps and status ---------------------------------------------------------------

  /**
   * :param entry: A lab entry.
   * :param today: Today's day number.
   * :return: {done, detail}: done when every test has a result.
   */
  static labStep(entry, today) {
    const statuses = [...entry.tests.map((t) => t.status), ...entry.bookings.map((b) => b.status)];
    const done = entry.reports.length > 0 || (statuses.length > 0 && entry.tests.length > 0 && entry.tests.every((t) => Visits.DONE.test(t.status || "")));
    if (done) {
      return {done: true, detail: entry.reports.length ? "result ready" : "done"};
    }
    const future = entry.bookings.find((b) => Number.isFinite(b.day) && b.day > today);
    if (future) {
      return {done: false, detail: `booked for ${Visits.isoDay(future.day)}`};
    }
    return {done: false, detail: entry.bookings.length ? "result pending" : "not booked yet"};
  }

  /**
   * :param entry: A prescription entry.
   * :return: {done, detail, skip}: done when it was collected or dispensed; skip when it expired.
   */
  static rxStep(entry) {
    const shop = entry.pharmacy;
    if (Visits.DONE.test(entry.status) || (shop && Visits.DONE.test(shop.status))) {
      return {done: true, detail: `collected${shop ? ` at ${shop.name}` : ""}`};
    }
    if (/expired|cancel/i.test(entry.status)) {
      return {done: true, detail: entry.status, skip: true};
    }
    if (!shop && !entry.sentTo) {
      return {done: false, detail: "not sent to a pharmacy yet"};
    }
    if (shop && shop.reserved) {
      return {done: false, detail: `reserved at ${shop.name}, not collected`};
    }
    return {done: false, detail: `at ${shop ? shop.name : entry.sentTo}, not collected`};
  }

  /**
   * Turn one anchor and everything hung under it into the visit the page shows.
   *
   * :param anchor: The anchor with its labs, rxs, stays, notes, reports and bills.
   * :param today: Today's day number.
   * :param billsKnown: False when the claim basket was not read.
   * :return: The visit.
   */
  static finish(anchor, today, billsKnown) {
    const steps = [];
    const past = anchor.day < today;
    const attended = Visits.DONE.test(anchor.status) || past;
    steps.push({kind: "appointment", label: `Appointment on ${Visits.isoDay(anchor.day)}${anchor.time ? ` ${anchor.time}` : ""}`, detail: attended ? "attended" : (anchor.day === today ? "today" : "booked"), done: attended});
    for (const note of anchor.notes) {
      steps.push({kind: "note", label: `Diagnosis or notes: ${note.label}`, detail: "written", done: true});
    }
    for (const lab of anchor.labs) {
      const step = Visits.labStep(lab, today);
      steps.push({kind: "lab", label: `Lab test: ${lab.names.join(", ") || lab.key}`, detail: step.detail, done: step.done, booked: lab.bookings.length > 0, test: lab.names[0] || ""});
    }
    for (const report of anchor.reports) {
      steps.push({kind: "lab", label: `Lab result: ${report.label}`, detail: "result ready", done: true});
    }
    for (const rx of anchor.rxs) {
      const step = Visits.rxStep(rx);
      if (!step.skip) {
        steps.push({kind: "prescription", label: `Prescription ${rx.code}: ${rx.medicines}`, detail: step.detail, done: step.done, rxCode: rx.code,
          shop: rx.pharmacy ? rx.pharmacy.key : null, reserved: Boolean(rx.pharmacy && rx.pharmacy.reserved), atShop: Boolean(rx.pharmacy || rx.sentTo)});
      }
    }
    for (const stay of anchor.stays) {
      const over = Number.isFinite(stay.end) ? stay.end < today : stay.day < today;
      const done = over || Visits.DONE.test(stay.status || "");
      steps.push({kind: "stay", label: stay.label, detail: done ? "finished" : (stay.day > today ? "booked" : "now"), done: done});
    }
    const bills = anchor.bills.map((b) => ({id: b.id, description: b.description, amount: b.amount, status: b.status}));
    if (anchor.day <= today && (billsKnown || anchor.claim)) {
      const billed = bills.length > 0 || Boolean(anchor.claim);
      steps.push({kind: "bill", label: "Bill", detail: billed ? (bills.length ? `${bills.length} in your claim basket` : `claim ${typeof anchor.claim === "string" ? anchor.claim : (anchor.claim.status || anchor.claim.code || "sent")}`) : "not generated yet", done: billed});
    }
    const readyItemIds = bills.filter((b) => b.status === "draft").map((b) => b.id);
    const completed = anchor.day <= today && steps.every((s) => s.done);
    let status = "upcoming";
    if (anchor.day <= today) {
      status = completed ? "completed" : "in_progress";
    }
    if (completed && readyItemIds.length) {
      status = "ready";
    } else if (completed && bills.length && !readyItemIds.length) {
      status = "sent";
    }
    return {
      id: anchor.id, org: anchor.org, patient: anchor.patient, date: Visits.isoDay(anchor.day), time: anchor.time, when: anchor.when, title: anchor.title,
      with: anchor.who, where: anchor.where, status, statusLabel: Visits.STATUS_LABELS[status], completed, readyForInsurer: status === "ready",
      steps, bills, readyItemIds, contacts: [],
    };
  }

  // ---- progress line and the one next button -------------------------------------------

  /**
   * The one-line progress of a visit: Booked, Seen, Tests, Medicines, Bill. Tests and Medicines
   * only appear when the visit has some. The first stage that is not done is "now".
   *
   * :param visit: A visit from build().
   * :return: [{key, label, state}] with state "done", "now" or "todo".
   */
  static progress(visit) {
    const of = (kind) => visit.steps.filter((s) => s.kind === kind);
    const seen = of("appointment").every((s) => s.done);
    const stages = [{key: "booked", label: "Booked", done: true}, {key: "seen", label: "Seen", done: seen}];
    if (of("lab").length) {
      stages.push({key: "tests", label: "Tests", done: of("lab").every((s) => s.done)});
    }
    if (of("prescription").length) {
      stages.push({key: "medicines", label: "Medicines", done: of("prescription").every((s) => s.done)});
    }
    stages.push({key: "bill", label: "Bill", done: of("bill").length > 0 && of("bill").every((s) => s.done)});
    let marked = false;
    return stages.map((stage) => {
      let state = "done";
      if (!stage.done) {
        state = marked ? "todo" : "now";
        marked = true;
      }
      return {key: stage.key, label: stage.label, state};
    });
  }

  /**
   * The one thing the patient can do next in a visit, or only a line to read.
   *
   * :param visit: A visit from build().
   * :return: {text, action} where text says what happens next and action is null or
   *   {type, label, ...}: claim-visit, find-medicine, reserve, ask.
   */
  static primary(visit) {
    if (visit.status === "ready") {
      return {text: "The bills are ready. You choose what goes to your insurer.", action: {type: "claim-visit", label: "Add to claim", visitId: visit.id}};
    }
    if (visit.status === "sent") {
      return {text: "You sent this claim.", action: null};
    }
    if (visit.status === "upcoming") {
      return {text: `Next: your visit${visit.with ? ` with ${visit.with}` : ""} on ${visit.date}.`, action: {type: "ask", label: "Ask about this visit", ask: `Tell me about my visit on ${visit.date}${visit.with ? ` with ${visit.with}` : ""}. Is there anything I should prepare or share?`}};
    }
    const open = visit.steps.find((s) => !s.done && s.kind !== "bill");
    if (open && open.kind === "lab") {
      return {text: `Next: ${open.label.replace(/^Lab test: /, "")} (${open.detail}).`, action: open.booked ? null : {type: "ask", label: "Book the test", ask: `Book my ${open.test || "lab test"} at Clearpath Diagnostics. What are the earliest free times?`}};
    }
    if (open && open.kind === "prescription") {
      if (!open.atShop) {
        return {text: `Next: choose where to get your medicine (${open.rxCode}).`, action: {type: "find-medicine", label: "Find a pharmacy", rxCode: open.rxCode}};
      }
      return {text: `Next: ${open.detail}.`, action: open.shop && !open.reserved ? {type: "reserve", label: "Reserve for collection", pharmacy: open.shop, rxCode: open.rxCode} : null};
    }
    if (open) {
      return {text: `Next: ${open.label} (${open.detail}).`, action: null};
    }
    return {text: visit.completed ? "Next: the bill arrives in your claims." : "Next: your bill arrives in your claims.", action: null};
  }

  // ---- contacts and the assistant's view ----------------------------------------------

  /**
   * Put the "Contacted" entries and the chat questions under the visit they happened in:
   * the latest visit that began on or before the day and not more than WINDOW_DAYS before it.
   *
   * :param visits: The visits from build().
   * :param entries: Rows {time (ISO), org, what, outcome, kind ("contact" or "turn")}.
   * :return: The same visits, with contacts filled in (oldest first).
   */
  static attachContacts(visits, entries) {
    for (const visit of visits) {
      visit.contacts = [];
    }
    const sorted = [...entries].sort((a, b) => String(a.time).localeCompare(String(b.time)));
    for (const entry of sorted) {
      const day = Visits.dayOfTime(Date.parse(entry.time));
      if (!Number.isFinite(day)) {
        continue;
      }
      const home = visits
        .map((v) => ({v, day: Visits.dayIndex(v.date)}))
        .filter((x) => x.day <= day && day <= x.day + Visits.WINDOW_DAYS)
        .sort((a, b) => b.day - a.day)[0];
      if (home) {
        home.v.contacts.push(entry);
      }
    }
    return visits;
  }

  /**
   * Choose the sharing-log rows and chat questions worth showing inside a visit: what the
   * assistant asked other organisations and what this tab sent (bookings, prescriptions,
   * claims), not plain reads.
   *
   * :param logEntries: SharingLog entries.
   * :param turns: VisitChat turns.
   * :return: Rows for attachContacts.
   */
  static contactRows(logEntries, turns) {
    const rows = [];
    for (const e of logEntries || []) {
      if (e.kind === "partner" || (e.kind === "api" && e.outcome === "sent")) {
        rows.push({time: e.time, kind: "contact", org: e.org, what: e.detail, outcome: e.outcome});
      }
    }
    for (const t of turns || []) {
      rows.push({time: t.time, kind: "turn", org: "You asked", what: t.text, outcome: ""});
    }
    return rows;
  }

  /**
   * The visits as the assistant sees them: short and without IDs of other records.
   *
   * :param result: The result of build().
   * :param care: The care summary (dependants decide whether each visit names its patient).
   * :return: [{id, date, with, status, steps, readyForInsurer}], newest first, at most COMPACT_LIMIT.
   */
  static compact(result, care) {
    const people = Boolean(care && care.dependants && care.dependants.length);
    return result.visits.slice(0, Visits.COMPACT_LIMIT).map((v) => {
      const row = {
        id: v.id,
        date: v.date,
        with: [v.with, HubData.nameOf(v.org)].filter(Boolean).join(", "),
        status: v.status,
        steps: v.steps.map((s) => `${s.done ? "done" : "open"}: ${s.label}${s.done ? "" : ` (${s.detail})`}`.slice(0, 90)),
        readyForInsurer: v.readyForInsurer,
      };
      if (people) {
        row.patient = v.patient;
      }
      return row;
    });
  }
}

/**
 * The questions the patient asked the assistant, kept in sessionStorage per patient, so a
 * visit can show what was asked while it was going on. The assistant's replies are not
 * kept: the chat widget keeps no history this page could read. Never holds a token.
 */
export class VisitChat {
  /** The sessionStorage key prefix; the patient ID follows. */
  static KEY = "carerelay.hub.visit-chat.";

  /** Most questions kept per patient. */
  static LIMIT = 100;

  /**
   * :param storage: Storage to use (default sessionStorage; null keeps it in memory).
   */
  constructor(storage = undefined) {
    this.memory = new Map();
    if (storage !== undefined) {
      this.storage = storage;
    } else {
      try {
        this.storage = typeof sessionStorage === "undefined" ? null : sessionStorage;
      } catch (error) {
        this.storage = null;
      }
    }
  }

  /**
   * :param patientId: A CareID.
   * :return: A copy of that patient's questions, oldest first.
   */
  turns(patientId) {
    if (!this.memory.has(patientId)) {
      let list = [];
      try {
        list = this.storage ? JSON.parse(this.storage.getItem(VisitChat.KEY + patientId) || "[]") : [];
      } catch (error) {
        list = [];
      }
      this.memory.set(patientId, Array.isArray(list) ? list : []);
    }
    return this.memory.get(patientId).map((t) => ({...t}));
  }

  /**
   * Remember one question.
   *
   * :param patientId: The signed-in patient's CareID.
   * :param text: What was asked.
   * :return: The stored turn {time, role, text}.
   */
  add(patientId, text) {
    const turn = {time: new Date().toISOString(), role: "user", text: String(text || "").slice(0, 200)};
    const list = this.turns(patientId);
    list.push(turn);
    const kept = list.slice(-VisitChat.LIMIT);
    this.memory.set(patientId, kept);
    try {
      if (this.storage) {
        this.storage.setItem(VisitChat.KEY + patientId, JSON.stringify(kept));
      }
    } catch (error) {
      // Storage blocked: the questions stay in memory for this page.
    }
    return turn;
  }

  /**
   * Forget one patient's questions.
   *
   * :param patientId: A CareID.
   */
  clear(patientId) {
    this.memory.set(patientId, []);
    try {
      if (this.storage) {
        this.storage.removeItem(VisitChat.KEY + patientId);
      }
    } catch (error) {
      // Nothing more to clear.
    }
  }
}
