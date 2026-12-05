// Care v2 in the hub (docs/care-v2.md §2 steps 2-4): find who treats a condition, sorted
// by distance from the patient's home, list free times as date/time chips, book one, then
// the share card: the patient ticks which profile items the clinic may see, the hub
// creates the grant at the registry and tells the clinic its code.
//
// The lab (Clearpath, lab v2) answers "where can I do this test" (tests by name, its
// location) and has visit slots in the same shape; its share card PATCHes me/bookings.
// The hospital (v2) answers in the clinic's shape: departments by condition, slots and
// booking + share grant the same way; it is suggested for serious illness or injury.
import { DateWords } from "./date-words.js";
import { HubData } from "./hub-data.js";

export class ProviderFinder {
  /** Providers searched by condition, with how to reach their public reads. */
  static PROVIDERS = ["clinic", "hospital"];

  /** Providers with slots in this shape (list_slots, book_slot). */
  static SLOT_PROVIDERS = ["clinic", "hospital", "lab"];


  static SLOT_LIMIT = 30;

  /**
   * :param api: The CareApi (call, safe, patient, forWhom).
   * :param profileApi: The ProfileApi (ready, profile, family).
   */
  constructor(api, profileApi) {
    this.api = api;
    this.profileApi = profileApi;
    this.slots = new Map();
    this.pending = null;
    this.onShare = null;
  }

  /**
   * Great-circle distance.
   *
   * :return: Kilometres between two points, one decimal.
   */
  static km(a, b) {
    const rad = (deg) => deg * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLon = rad(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
    return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)) * 10) / 10;
  }

  /**
   * Where to measure from: "lat,lon" given, else the signed-in patient's home address,
   * else (no address in the profile) Alderbrook town centre.
   *
   * :param near: Optional "lat,lon".
   * :return: A promise of {lat, lon, from} or null.
   */
  async origin(near) {
    const match = typeof near === "string" ? /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(near) : null;
    if (match) {
      return {lat: Number(match[1]), lon: Number(match[2]), from: "the place given"};
    }
    if (!this.api.patient()) {
      return null;
    }
    if (!this.profileApi.profile) {
      await this.profileApi.ready();
    }
    const home = this.profileApi.profile && this.profileApi.profile.patient;
    const usable = home && home.lat !== null && home.lon !== null && Number.isFinite(Number(home.lat)) && Number.isFinite(Number(home.lon));
    return usable ? {lat: Number(home.lat), lon: Number(home.lon), from: "your home address"} : {...ProviderFinder.TOWN_CENTRE};
  }

  /** Where distances are measured from when the profile has no address yet. */
  static TOWN_CENTRE = {lat: 52.0430, lon: -1.2880, from: "Alderbrook town centre (52.0430, -1.2880)",
    note: "Your profile has no home address yet, so distances are from Alderbrook town centre. Add your address in your profile for distances from home."};

  /**
   * website_find_providers: who treats a condition, or where to do a test, nearest first.
   *
   * :param args: {condition?, test?, near?}.
   */
  async findProviders(args) {
    const condition = typeof args.condition === "string" ? args.condition.trim() : "";
    const testText = typeof args.test === "string" ? args.test.trim() : "";
    if (condition.length < 2 && testText.length < 2) {
      return {ok: false, reason: "Say the condition or symptom, or the test, in a few words.", field: "condition"};
    }
    const from = await this.origin(args.near);
    const found = [];
    if (testText.length >= 2) {
      found.push(await this.findLab(testText, from));
    }
    for (const org of condition.length >= 2 ? ProviderFinder.PROVIDERS : []) {
      const answer = await this.api.call(org, "GET", `find?condition=${encodeURIComponent(condition)}`, {auth: false, what: "Who treats a condition (public)"});
      if (!answer.ok) {
        found.push({provider: org, name: HubData.nameOf(org), unavailable: answer.reason});
        continue;
      }
      const data = answer.data;
      found.push({
        provider: org, name: HubData.nameOf(org), address: data.clinic ? `${data.clinic.address}, ${data.clinic.city}` : undefined,
        distanceKm: from && data.clinic ? ProviderFinder.km(from, data.clinic) : null,
        emergency: Boolean(data.emergency), note: data.note || undefined,
        specialities: (data.specialities || []).map((s) => ({
          code: s.code, name: s.name, price: `€${(s.priceCents / 100).toFixed(2)}`, needs: s.needs,
          doctors: (s.doctors || []).map((d) => ({doctorId: d.id, name: d.name, languages: d.languages.join(", ")})),
        })),
      });
    }
    found.sort((a, b) => (a.distanceKm ?? 1e9) - (b.distanceKm ?? 1e9));
    return this.api.safe({ok: true, condition: condition || undefined, test: testText || undefined, distanceFrom: from ? from.from : "unknown (sign in to sort by distance from home)", distanceNote: from && from.note ? from.note : undefined, providers: found});
  }

  /**
   * Where to do a test: the lab's tests matching the words, with its distance.
   *
   * :return: A promise of one provider entry.
   */
  async findLab(text, from) {
    const answer = await this.api.call("lab", "GET", `tests?q=${encodeURIComponent(text)}`, {auth: false, what: "Where to do a test (public)"});
    if (!answer.ok) {
      return {provider: "lab", name: HubData.nameOf("lab"), unavailable: answer.reason};
    }
    const lab = answer.data.lab || {};
    const tests = (answer.data.tests || []).slice(0, 4);
    return {
      provider: "lab", name: HubData.nameOf("lab"), kind: "laboratory", address: lab.address ? `${lab.address}, ${lab.city}` : undefined, hours: lab.hours,
      distanceKm: from && Number.isFinite(lab.lat) ? ProviderFinder.km(from, lab) : null,
      tests: tests.map((t) => ({code: t.code, name: t.name, price: t.price, prep: t.prep, fasting: t.fasting, turnaroundHours: t.turnaroundHours})),
      note: tests.length ? "Book with website_list_slots (provider lab, test code) then website_book_slot." : "Clearpath lists no test by that name.",
    };
  }

  /**
   * The provider, date and time a v2 slotId names: clinic 2026-11-27-0830-dr-lindqvist,
   * hospital marsh-20261126-1000, lab CPS-2026-11-26-0715. The same ids come from
   * website_list_slots and from each provider agent's slot tools.
   *
   * :return: {provider, date, time, doctorId?} or null.
   */
  static parseSlotId(slotId) {
    let m;
    if ((m = /^(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})-([a-z]+(?:-[a-z]+)*)$/.exec(slotId))) {
      return {provider: "clinic", date: m[1], time: `${m[2]}:${m[3]}`, doctorId: m[4]};
    }
    if ((m = /^([a-z]+(?:-[a-z]+)*)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(slotId))) {
      return {provider: "hospital", date: `${m[2]}-${m[3]}-${m[4]}`, time: `${m[5]}:${m[6]}`, doctorId: m[1]};
    }
    if ((m = /^CPS-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})$/.exec(slotId))) {
      return {provider: "lab", date: m[1], time: `${m[2]}:${m[3]}`};
    }
    return null;
  }

  /**
   * A listed slot, or one rebuilt from a slotId a provider agent gave (such as a slot it
   * holds under a REF code, which public lists leave out). The provider has the final say.
   *
   * :return: The slot, or null.
   */
  slotFor(slotId) {
    const known = this.slots.get(slotId);
    const parsed = known || typeof slotId !== "string" ? null : ProviderFinder.parseSlotId(slotId);
    if (!parsed) {
      return known || null;
    }
    return parsed.provider === "lab"
      ? {slotId, provider: "lab", date: parsed.date, time: parsed.time, mode: "lab visit", doctor: "Clearpath Central", where: "Clearpath Central", tests: []}
      : {slotId, provider: parsed.provider, date: parsed.date, time: parsed.time, mode: "in-person", doctor: parsed.doctorId, doctorId: parsed.doctorId};
  }

  /** :return: A slot as the hub keeps and shows it. */
  remember(slot, provider, tests = []) {
    const kept = provider === "lab"
      ? {slotId: slot.slotId, provider, date: slot.date, time: slot.time, mode: "lab visit", doctor: "Clearpath Central", where: slot.where, tests}
      : {slotId: slot.slotId, provider, date: slot.date, time: slot.time, mode: slot.mode, doctor: slot.doctor, doctorId: slot.doctorId};
    this.slots.set(slot.slotId, kept);
    return kept;
  }

  /**
   * website_list_slots: earliest free times, the times on a date, or whether a date and
   * time is free.
   *
   * :param args: {provider, doctorId?, speciality?, test?, date?, time?}.
   * :param quiet: True to leave the Find care chips as they are (the lab order card).
   */
  async listSlots(args, quiet = false) {
    if (!ProviderFinder.SLOT_PROVIDERS.includes(args.provider)) {
      return {ok: false, reason: `Slots by date come only from ${ProviderFinder.SLOT_PROVIDERS.map(HubData.nameOf).join(", ")} .`, field: "provider"};
    }
    args = {...args};
    if (args.date) {
      const date = DateWords.parseDate(args.date);
      if (!date) {
        return {ok: false, reason: `Could not read the date "${args.date}". Today is ${DateWords.today()}. Give it as YYYY-MM-DD or words like "tomorrow", "next Friday", "5 Dec".`, field: "date"};
      }
      args.date = date;
    }
    if (args.time) {
      const time = DateWords.parseTime(args.time);
      if (!time) {
        return {ok: false, reason: `Could not read the time "${args.time}". Use HH:MM or "3pm".`, field: "time"};
      }
      args.time = time;
    }
    if (args.time && !args.date) {
      return {ok: false, reason: `Give the date too. Today is ${DateWords.today()}.`, field: "date"};
    }
    const query = new URLSearchParams();
    const lab = args.provider === "lab";
    for (const [key, name] of lab ? [["test", "test"], ["date", "date"], ["time", "time"]] : [["doctorId", "doctor"], ["speciality", "speciality"], ["date", "date"], ["time", "time"]]) {
      if (args[key]) {
        query.set(name, args[key]);
      }
    }
    const path = args.time ? "slots/check" : args.date ? "slots/day" : "slots/earliest";
    let answer = await this.api.call(args.provider, "GET", `${path}?${query}`, {auth: false, what: `Free times (${query || "earliest"})`});
    if (!answer.ok) {
      return {ok: false, reason: answer.reason};
    }
    let shownDate = args.date;
    // A full day: look at the next 6 days so the patient gets the nearest free times.
    if (path === "slots/day" && !(answer.data.slots || []).length) {
      const start = new Date(`${args.date}T12:00:00`);
      for (let i = 1; i <= 6; i++) {
        const next = DateWords.iso(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
        query.set("date", next);
        const more = await this.api.call(args.provider, "GET", `slots/day?${query}`, {auth: false, what: `Free times (${next})`});
        if (more.ok && (more.data.slots || []).length) {
          answer = more;
          shownDate = next;
          break;
        }
      }
    }
    const data = answer.data;
    let slots;
    if (path === "slots/earliest") {
      slots = lab ? data.slots || [] : (data.doctors || []).flatMap((d) => d.slots);
    } else if (path === "slots/check") {
      slots = data.free ? data.slots : data.alternatives;
    } else {
      slots = data.slots || [];
    }
    const kept = slots.slice(0, ProviderFinder.SLOT_LIMIT).map((slot) => this.remember(slot, args.provider, lab && args.test ? [args.test] : []));
    const result = {ok: true, provider: HubData.nameOf(args.provider), today: DateWords.today(), slots: kept};
    if (path === "slots/day") {
      result.date = args.date;
      if (shownDate !== args.date) {
        result.note = kept.length ? `Nothing free on ${args.date}; the nearest free day is ${shownDate}.` : `Nothing free on ${args.date} or the 6 days after.`;
      } else if (!kept.length) {
        result.note = `Nothing free on ${args.date} or the 6 days after.`;
      }
    }
    if (lab && data.note) {
      result.note = data.note;
    }
    if (path === "slots/check") {
      result.free = data.free;
      result.note = data.free ? `${args.time} on ${args.date} is free.` : `${args.time} on ${args.date} is not free; these are the nearest free times that day.`;
    }
    const safe = this.api.safe(result);
    if (this.onSlots && !quiet) {
      this.onSlots(safe);
    }
    return safe;
  }

  /**
   * The read-only check before book_slot (site.js builds its dialog from it).
   *
   * :param args: {slotId, reason?, patientId?, tests?, orderCode?, ref?}.
   */
  checkBookSlot(args) {
    const self = this.api.patient();
    if (!self) {
      return {ok: false, reason: this.api.constructor.SIGN_IN_FIRST};
    }
    const slot = this.slotFor(args.slotId);
    if (!slot) {
      return {ok: false, reason: `${args.slotId} is not a slotId from website_list_slots or a provider's agent. List the free times first.`};
    }
    if (args.ref !== undefined && !/^REF-[A-Z0-9]{6}$/.test(args.ref)) {
      return {ok: false, reason: "ref is the hold's code: REF- and 6 capital letters or digits.", field: "ref"};
    }
    const family = this.profileApi.family.length ? this.profileApi.family : [self.id];
    if (args.patientId && !family.includes(args.patientId)) {
      return {ok: false, reason: `${args.patientId} is not you or one of your dependants.`};
    }
    const forWhom = args.patientId && args.patientId !== self.id ? args.patientId : `${self.name || self.id} (you)`;
    if (slot.provider === "lab") {
      const tests = args.tests && args.tests.length ? args.tests : slot.tests;
      if (!tests || !tests.length) {
        return {ok: false, reason: "Give the lab test codes (tests), or list the lab's free times with a test code first (website_list_slots, provider lab, test)."};
      }
      return {ok: true, details: {
        "Lab": HubData.nameOf("lab"), "When": `${slot.date} ${slot.time}`, "Where": slot.where || "Clearpath Central", "Tests": tests.join(", "),
        "Doctor's order": args.orderCode || "", "Referral hold": args.ref || "", "For": forWhom, "Next": "You choose what to share with the lab on the card that opens after booking.",
      }};
    }
    return {ok: true, details: {
      [slot.provider === "hospital" ? "Hospital" : "Clinic"]: HubData.nameOf(slot.provider), "When": `${slot.date} ${slot.time}`, "With": slot.doctor, "Visit type": slot.mode,
      "Reason": args.reason || "", "Referral hold": args.ref || "", "For": args.patientId && args.patientId !== self.id ? args.patientId : `${self.name || self.id} (you)`,
      "Next": `You choose what to share with the ${slot.provider === "hospital" ? "hospital" : "clinic"} on the card that opens after booking.`,
    }};
  }

  /**
   * website_book_slot: book, then open the share card in the page. A slot a partner holds
   * is booked with its REF code (ref). If the provider refuses, the same date is listed
   * again and the nearest free times come back as alternatives.
   *
   * :param args: {slotId, reason?, patientId?, tests?, orderCode?, ref?}.
   */
  async bookSlot(args) {
    const check = this.checkBookSlot(args);
    if (!check.ok) {
      return check;
    }
    const slot = this.slotFor(args.slotId);
    const lab = slot.provider === "lab";
    const body = {slotId: args.slotId};
    if (args.ref) {
      body.ref = args.ref;
    }
    if (args.reason) {
      body[lab ? "note" : "reason"] = args.reason;
    }
    if (args.patientId) {
      body.patientId = args.patientId;
    }
    if (lab) {
      body.tests = args.tests && args.tests.length ? args.tests : slot.tests;
      if (args.orderCode) {
        body.orderCode = args.orderCode;
      }
    }
    const answer = await this.api.call(slot.provider, "POST", lab ? "me/bookings" : "appointments", {body, what: `Booked ${slot.date} ${slot.time} ${lab ? `at ${HubData.nameOf("lab")}` : `with ${slot.doctor}`}`});
    if (!answer.ok) {
      this.slots.delete(args.slotId);
      return this.alternatives(slot, answer.reason, lab ? body.tests[0] : null);
    }
    const data = lab ? {...answer.data, appointment: answer.data.booking} : answer.data;
    this.slots.delete(args.slotId);
    const patientId = data.appointment.patientId;
    await this.profileApi.ready(patientId === this.api.patient().id ? undefined : patientId);
    const items = (this.profileApi.profile && this.profileApi.profile.items) || [];
    this.pending = {
      provider: slot.provider, appointment: data.appointment, share: data.share, patientId,
      items: items.filter((item) => item.status !== "rejected").map((item) => ({id: item.id, kind: item.kind, label: item.label, ticked: data.needs.includes(item.kind)})),
    };
    if (this.onShare) {
      this.onShare(this.pending);
    }
    return this.api.safe({
      ok: true, done: `Booked ${slot.date} ${slot.time} ${lab ? `at ${HubData.nameOf("lab")}` : `with ${slot.doctor}`}`,
      record: lab
        ? {code: data.appointment.code, date: data.appointment.date, time: data.appointment.time, tests: data.appointment.tests.map((t) => t.name), status: data.appointment.status}
        : {code: data.appointment.code, date: data.appointment.date, time: data.appointment.time, doctor: data.appointment.doctor, status: data.appointment.status},
      note: `A share card is now open on the page: the patient ticks what the ${lab ? "lab" : "clinic"} may see. Nothing is shared until they press Share.`,
    });
  }

  /**
   * After a refused booking: list that date again and offer the nearest free times.
   *
   * :return: {ok: false, reason, alternatives, note}.
   */
  async alternatives(slot, reason, test) {
    const again = await this.listSlots(test ? {provider: "lab", test, date: slot.date} : {provider: slot.provider, date: slot.date});
    const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const near = again.ok ? [...again.slots].sort((a, b) => Math.abs(minutes(a.time) - minutes(slot.time)) - Math.abs(minutes(b.time) - minutes(slot.time))).slice(0, 5) : [];
    return this.api.safe({
      ok: false, reason, alternatives: near.map((s) => ({slotId: s.slotId, date: s.date, time: s.time, doctor: s.doctor})),
      note: near.length ? `Listed ${slot.date} again: offer these nearest free times.` : `No free times left on ${slot.date}; list another date.`,
    });
  }

  /**
   * The share card's button: create the grant at the registry, then tell the clinic.
   *
   * :param itemIds: The ticked profile item IDs.
   * :return: A promise of {ok, grantCode} or {ok: false, reason}.
   */
  async share(itemIds) {
    const pending = this.pending;
    if (!pending) {
      return {ok: false, reason: "No booking is waiting for a share."};
    }
    if (!itemIds.length) {
      return {ok: false, reason: "Tick at least one item, or choose Not now."};
    }
    const body = {granteeKey: pending.share.granteeKey, purpose: pending.share.purpose, appointmentRef: pending.share.appointmentRef, itemIds, days: 30};
    if (pending.patientId !== this.api.patient().id) {
      body.patientId = pending.patientId;
    }
    const grant = await this.api.call("registry", "POST", "me/grants", {body, what: `Shared ${itemIds.length} item(s) with ${HubData.nameOf(pending.provider)}`});
    if (!grant.ok) {
      return {ok: false, reason: grant.reason};
    }
    const code = grant.data.grant.code;
    const where = pending.provider === "lab" ? "me/bookings" : "appointments";
    const told = await this.api.call(pending.provider, "PATCH", `${where}/${encodeURIComponent(pending.appointment.code)}`, {body: {grantCode: code}, what: `Told ${HubData.nameOf(pending.provider)} the share code`});
    this.pending = null;
    return told.ok ? {ok: true, grantCode: code} : {ok: false, reason: `The share ${code} was created, but ${HubData.nameOf(pending.provider)} could not be told: ${told.reason}`, grantCode: code};
  }

  /** The share card's "Not now". */
  skip() {
    this.pending = null;
  }
}
