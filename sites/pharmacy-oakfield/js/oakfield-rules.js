import { OakfieldClock } from "./oakfield-clock.js";
import { OakfieldFormulary } from "./oakfield-formulary.js";

/**
 * Oakfield 24h Pharmacy's rules: formulary lines with reorder levels, the search with
 * shortage and emergency supply answers, the night window, and the check before a ward
 * courier.
 *
 * They work on a snapshot and change nothing:
 *   {onHand: {code: packs}, held: {code: packs}, version}
 * "held" counts packs set aside for prescriptions patients have reserved.
 */
export class OakfieldRules {
  static BY_CODE = new Map(OakfieldFormulary.LINES.map((line) => [line.code, line]));

  static FORM_WORDS = {
    tablet: "tablets", tablets: "tablets", capsule: "capsules", capsules: "capsules",
    suspension: "oral suspension", liquid: "oral suspension", syrup: "oral suspension",
    inhaler: "inhaler", pen: "pen", pens: "pen", injector: "auto-injector", gel: "oral gel",
  };

  /** Why a courier is refused when the stock changed after it was read. */
  static STALE = "The stock has changed since it was read. Read it again and check the request with the visitor.";

  static euro(cents) {
    return `€${(cents / 100).toFixed(2)}`;
  }

  /**
   * :param snapshot: The snapshot.
   * :param code: A formulary code.
   * :return: Packs free to supply.
   */
  static free(snapshot, code) {
    return Math.max(0, (snapshot.onHand[code] || 0) - (snapshot.held[code] || 0));
  }

  /**
   * :param code: A formulary code.
   * :return: The shortage register entry, or undefined.
   */
  static shortageOf(code) {
    return OakfieldFormulary.SHORTAGES.find((entry) => entry.code === code);
  }

  /**
   * Describe a formulary line as the night board shows it.
   *
   * :param snapshot: The snapshot.
   * :param line: A formulary line.
   * :return: Plain data.
   */
  static lineView(snapshot, line) {
    const packs = OakfieldRules.free(snapshot, line.code);
    const view = {
      code: line.code,
      presentation: line.presentation,
      medicine: OakfieldFormulary.DRUGS[line.drug].name,
      strength: line.strength,
      form: line.form,
      price: OakfieldRules.euro(line.priceCents),
      prescriptionOnly: line.rx,
      packsOnHand: packs,
      level: packs === 0 ? "Out" : packs <= line.reorderAt ? "Below reorder level" : "OK",
    };
    const shortage = OakfieldRules.shortageOf(line.code);
    if (shortage) {
      view.shortage = `${shortage.status} since ${shortage.since}, expected back ${shortage.expectedRestock}.`;
    }
    return view;
  }

  static normal(text) {
    return String(text).toLowerCase().replace(/[^a-z0-9./%+ -]/g, " ").replace(/\s+/g, " ").trim();
  }

  static number(text) {
    const found = /(\d+(?:\.\d+)?)/.exec(String(text || ""));
    return found ? Number(found[1]) : null;
  }

  /**
   * :param query: Normalised text.
   * :return: The medicine key it names, or null.
   */
  static drugOf(query) {
    for (const [key, drug] of Object.entries(OakfieldFormulary.DRUGS)) {
      if ([key.replace(/_/g, " "), drug.name.toLowerCase(), ...drug.also].some((name) => query.includes(name))) {
        return key;
      }
    }
    return null;
  }

  /**
   * :param lines: Candidate lines.
   * :param query: Normalised text.
   * :param strength: An explicit strength, or "".
   * :return: The lines that fit the strength and form named.
   */
  static narrow(lines, query, strength) {
    let list = lines;
    const wanted = OakfieldRules.number(strength) ?? OakfieldRules.number(query);
    if (wanted !== null) {
      list = list.filter((line) => OakfieldRules.number(line.strength) === wanted);
    }
    const form = Object.entries(OakfieldRules.FORM_WORDS).find(([word]) => query.split(" ").includes(word));
    if (form) {
      list = list.filter((line) => line.form.includes(form[1]));
    }
    return list;
  }

  /**
   * Describe the emergency supply rule for a medicine.
   *
   * :param drug: A medicine key.
   * :return: Plain data.
   */
  static supplyRule(drug) {
    const lines = OakfieldFormulary.LINES.filter((line) => line.drug === drug);
    if (!lines.some((line) => line.rx)) {
      return {allowed: true, maxSupply: "no prescription needed", conditions: []};
    }
    const rule = OakfieldFormulary.EMERGENCY_SUPPLY[drug];
    if (!rule || !rule.allowed) {
      return {allowed: false, maxSupply: "none", why: rule ? rule.why : "Not supplied without a prescription at Oakfield.", conditions: []};
    }
    return {allowed: true, maxSupply: rule.maxSupply, conditions: OakfieldFormulary.EMERGENCY_CONDITIONS};
  }

  /**
   * Search the formulary by medicine name, with an optional strength: lines on hand,
   * the same medicine in other strengths or forms, the shortage register and the
   * emergency supply rule.
   *
   * :param snapshot: The snapshot.
   * :param args: {query, strength?}.
   * :return: The answer, or {ok: false, reason, field}.
   */
  static search(snapshot, args) {
    const query = OakfieldRules.normal(args.query || "");
    if (query.length < 3 || query.length > 60) {
      return {ok: false, reason: "Give a medicine name of 3 to 60 characters, such as atorvastatin 20 mg.", field: "query"};
    }
    const drug = OakfieldRules.drugOf(query);
    const family = drug ? OakfieldFormulary.LINES.filter((line) => line.drug === drug) : [];
    if (!family.length) {
      return {ok: true, pharmacy: "Oakfield 24h Pharmacy", query: args.query, found: false, inStock: false, matches: [], sameMedicineInStock: [], shortages: [], emergencySupply: null,
        note: "Oakfield 24h Pharmacy does not stock that medicine. Ask the other Alderbrook pharmacies."};
    }
    const matched = OakfieldRules.narrow(family, query, args.strength || "");
    const matches = matched.map((line) => OakfieldRules.lineView(snapshot, line));
    const inStock = matches.some((view) => view.packsOnHand > 0);
    let note;
    if (!matches.length) {
      note = "Oakfield does not stock that strength or form. Other strengths or forms of the same medicine are listed; only the prescriber can change a prescription.";
    } else if (inStock) {
      note = "On hand at Oakfield 24h Pharmacy, day and night.";
    } else {
      note = "None on hand at Oakfield 24h Pharmacy. See the shortage register and the same medicine in other strengths or forms; only the prescriber can change a prescription.";
    }
    return {
      ok: true,
      pharmacy: "Oakfield 24h Pharmacy",
      query: args.query,
      found: matches.length > 0,
      inStock: inStock,
      matches: matches,
      sameMedicineInStock: family.filter((line) => !matched.includes(line) && OakfieldRules.free(snapshot, line.code) > 0).map((line) => OakfieldRules.lineView(snapshot, line)),
      shortages: OakfieldFormulary.SHORTAGES.filter((entry) => family.some((line) => line.code === entry.code)),
      emergencySupply: OakfieldRules.supplyRule(drug),
      note: note,
    };
  }

  /**
   * Say whether Oakfield is in its night window (the hatch) at an instant.
   *
   * :param now: The current instant.
   * :return: True between 22:00 and 07:00.
   */
  static isNight(now) {
    const minutes = OakfieldClock.local(now).minutes;
    return minutes >= OakfieldClock.minutes(OakfieldFormulary.NIGHT[0]) || minutes < OakfieldClock.minutes(OakfieldFormulary.NIGHT[1]);
  }

  /**
   * Answer whether a medicine can be supplied in an emergency without a prescription.
   *
   * :param snapshot: The snapshot.
   * :param args: {medicine}.
   * :param now: The current instant.
   * :return: The answer, or {ok: false, reason, field}.
   */
  static emergencySupply(snapshot, args, now) {
    const query = OakfieldRules.normal(args.medicine || "");
    const drug = query.length >= 3 ? OakfieldRules.drugOf(query) : null;
    if (!drug) {
      return {ok: false, reason: "Name a medicine Oakfield stocks, such as levothyroxine or salbutamol.", field: "medicine"};
    }
    const rule = OakfieldRules.supplyRule(drug);
    const lines = OakfieldRules.narrow(OakfieldFormulary.LINES.filter((line) => line.drug === drug), query, "");
    return {
      ok: true,
      medicine: OakfieldFormulary.DRUGS[drug].name,
      ...rule,
      onHand: lines.map((line) => OakfieldRules.lineView(snapshot, line)),
      openNow: OakfieldRules.isNight(now) ? "Open now through the night hatch: ring the bell." : "Open now: come to the counter.",
      note: "The pharmacist decides at the counter after talking with you. This is not medical advice.",
    };
  }

  /**
   * Match a prescribed medicine to one formulary line.
   *
   * :param item: {name, strength, form}.
   * :return: The line, or null.
   */
  static matchPrescribed(item) {
    const text = OakfieldRules.normal(`${item.name} ${item.form || ""}`);
    const drug = OakfieldRules.drugOf(text);
    if (!drug) {
      return null;
    }
    const list = OakfieldRules.narrow(OakfieldFormulary.LINES.filter((line) => line.drug === drug), text, item.strength || "");
    return list.length === 1 ? list[0] : null;
  }

  static packsFor(line, quantity) {
    return Math.max(1, Math.ceil(quantity / line.unitsPerPack));
  }

  /**
   * Check a courier request to a hospital ward without changing anything.
   *
   * :param snapshot: The snapshot.
   * :param args: {wardId, wardReference, code, packs, urgency, expectedVersion}.
   * :return: {ok: true, record, summary} or {ok: false, reason, field}.
   */
  static checkCourier(snapshot, args) {
    if (!Object.hasOwn(OakfieldFormulary.WARDS, args.wardId)) {
      return {ok: false, reason: "Choose one of the hospital wards the courier serves.", field: "wardId"};
    }
    const reference = String(args.wardReference || "").trim();
    if (!/^(?=.*\d)[A-Za-z0-9-]{4,24}$/.test(reference)) {
      return {ok: false, reason: "Give the ward's request reference, 4 to 24 letters, digits or hyphens with at least one digit, such as W4B-0193. Never a patient's name.", field: "wardReference"};
    }
    const line = OakfieldRules.BY_CODE.get(args.code);
    if (!line) {
      return {ok: false, reason: "Choose a medicine from Oakfield's formulary.", field: "code"};
    }
    if (!Object.hasOwn(OakfieldFormulary.COURIER, args.urgency)) {
      return {ok: false, reason: "Choose stat, urgent or scheduled.", field: "urgency"};
    }
    if (!Number.isInteger(args.packs) || args.packs < 1 || args.packs > OakfieldFormulary.MAX_COURIER_PACKS) {
      return {ok: false, reason: `One courier request carries 1 to ${OakfieldFormulary.MAX_COURIER_PACKS} packs.`, field: "packs"};
    }
    if (args.expectedVersion !== snapshot.version) {
      return {ok: false, reason: OakfieldRules.STALE, field: "expectedVersion"};
    }
    if (OakfieldRules.free(snapshot, line.code) < args.packs) {
      return {ok: false, reason: `Oakfield has only ${OakfieldRules.free(snapshot, line.code)} packs of ${line.presentation} on hand.`, field: "packs"};
    }
    const courier = OakfieldFormulary.COURIER[args.urgency];
    return {
      ok: true,
      record: {wardId: args.wardId, wardReference: reference, lineCode: line.code, packs: args.packs, urgency: args.urgency},
      summary: {
        ward: OakfieldFormulary.WARDS[args.wardId],
        wardReference: reference,
        medicine: `${args.packs} × ${line.presentation}`,
        urgency: courier.label,
        delivery: courier.promise,
        charge: `${OakfieldRules.euro(line.priceCents * args.packs)}, to the hospital's account`,
      },
    };
  }
}
