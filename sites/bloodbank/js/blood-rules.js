import { BloodData } from "./blood-data.js";

/**
 * The centre's rules: stock levels, compatible groups, availability checks and the
 * check before a reservation. They work on a stock snapshot from StockStore.snapshot()
 * and change nothing.
 */
export class BloodRules {
  /** Why a reservation is refused when the stock changed after it was read. */
  static STALE_STOCK = "The stock has changed since it was read. Read it again and check the units with the visitor.";

  /** Why a request reference is refused. */
  static BAD_REFERENCE = "Give the hospital's request reference, 4 to 24 letters, digits or hyphens with at least one digit, such as AGH-2231. Never a patient's name.";

  /**
   * Name the stock level of a number of units.
   *
   * :param component: A component id.
   * :param units: Units in stock.
   * :return: "critical", "low" or "good".
   */
  static level(component, units) {
    const limits = BloodData.LEVELS[component];
    if (units <= limits.critical) {
      return "critical";
    }
    return units <= limits.low ? "low" : "good";
  }

  /**
   * List the groups a recipient can receive for a component, best match first.
   *
   * :param component: A component id.
   * :param recipientGroup: The recipient's blood group.
   * :return: A list of {group, identical, note}.
   */
  static compatibleGroups(component, recipientGroup) {
    let groups;
    if (component === "red_cells") {
      groups = BloodData.RED_CELL_DONORS[recipientGroup];
    } else if (component === "plasma") {
      const allowed = BloodData.PLASMA_DONOR_ABO[BloodRules.abo(recipientGroup)];
      groups = [recipientGroup, ...BloodData.GROUPS.filter((group) => group !== recipientGroup && allowed.includes(BloodRules.abo(group)))];
    } else {
      groups = [recipientGroup, ...BloodData.GROUPS.filter((group) => group !== recipientGroup)];
    }
    return groups.map((group) => ({
      group: group,
      identical: group === recipientGroup,
      note: BloodRules.matchNote(component, recipientGroup, group),
    }));
  }

  /**
   * Explain how a group matches the recipient.
   *
   * :param component: A component id.
   * :param recipientGroup: The recipient's group.
   * :param group: The group of the units.
   * :return: A short note.
   */
  static matchNote(component, recipientGroup, group) {
    if (group === recipientGroup) {
      return "Same group.";
    }
    if (component === "platelets") {
      return BloodRules.abo(group) === BloodRules.abo(recipientGroup)
        ? "Same ABO group, different RhD. The hospital team decides."
        : "Not ABO-identical. The hospital team decides.";
    }
    return "Compatible under the standard table.";
  }

  /**
   * Return the ABO part of a group, such as "AB" for "AB-".
   *
   * :param group: A blood group.
   * :return: The ABO group.
   */
  static abo(group) {
    return group.slice(0, -1);
  }

  /**
   * Check a request's group, component, units and urgency.
   *
   * :param args: The request.
   * :return: null when it is valid, else {ok: false, reason, field}.
   */
  static checkRequest(args) {
    if (!BloodData.GROUPS.includes(args.recipientGroup)) {
      return {ok: false, reason: "Choose the recipient's blood group, such as O- or AB+.", field: "recipientGroup"};
    }
    if (!Object.hasOwn(BloodData.COMPONENTS, args.component)) {
      return {ok: false, reason: "Choose red cells, platelets or plasma.", field: "component"};
    }
    if (!Number.isInteger(args.units) || args.units < 1 || args.units > BloodData.MAX_UNITS) {
      return {ok: false, reason: `Ask for 1 to ${BloodData.MAX_UNITS} units.`, field: "units"};
    }
    if (!Object.hasOwn(BloodData.URGENCY, args.urgency)) {
      return {ok: false, reason: "Choose emergency, urgent or routine.", field: "urgency"};
    }
    return null;
  }

  /**
   * Say whether a request can be filled: the same group first, then compatible groups.
   * Changes nothing.
   *
   * :param snapshot: The stock snapshot.
   * :param args: recipientGroup, component, units and urgency.
   * :return: The answer, or {ok: false, reason, field}.
   */
  static availability(snapshot, args) {
    const refusal = BloodRules.checkRequest(args);
    if (refusal) {
      return refusal;
    }
    const options = BloodRules.compatibleGroups(args.component, args.recipientGroup).map((match) => {
      const units = snapshot.stock[args.component][match.group];
      return {
        group: match.group,
        unitsInStock: units,
        level: BloodData.LEVEL_LABELS[BloodRules.level(args.component, units)],
        sameGroup: match.identical,
        note: match.note,
      };
    });
    const sameGroup = options[0];
    const compatibleTotal = options.reduce((sum, option) => sum + option.unitsInStock, 0);
    let answer;
    if (sameGroup.unitsInStock >= args.units) {
      answer = `Yes: ${args.units} of ${sameGroup.unitsInStock} ${args.recipientGroup} units in stock.`;
    } else if (compatibleTotal >= args.units) {
      answer = `Not all from ${args.recipientGroup} (${sameGroup.unitsInStock} in stock), but compatible groups together have ${compatibleTotal}.`;
    } else {
      answer = `No: only ${compatibleTotal} compatible units in stock.`;
    }
    return {
      ok: true,
      request: {
        recipientGroup: args.recipientGroup,
        component: BloodData.COMPONENTS[args.component],
        units: args.units,
        urgency: BloodData.URGENCY[args.urgency].label,
      },
      answer: answer,
      sameGroupCovers: sameGroup.unitsInStock >= args.units,
      compatibleCovers: compatibleTotal >= args.units,
      compatibleUnitsInStock: compatibleTotal,
      options: options,
      dispatch: BloodData.URGENCY[args.urgency].dispatch,
      note: BloodData.FACTS.compatibility,
    };
  }

  /**
   * Check a reservation without changing anything.
   *
   * :param snapshot: The stock snapshot.
   * :param args: hospitalId, requestReference, recipientGroup, unitGroup, component,
   *   units, urgency and expectedVersion.
   * :return: {ok: true, summary} or {ok: false, reason, field}.
   */
  static checkReservation(snapshot, args) {
    if (!Object.hasOwn(BloodData.HOSPITALS, args.hospitalId)) {
      return {ok: false, reason: "Only registered hospitals can reserve units. Choose one from the list.", field: "hospitalId"};
    }
    const reference = String(args.requestReference ?? "").trim();
    // An agent-mesh partner's non-personal REF code (REF- and 6 capitals or digits) is fine too.
    if (!/^REF-[A-Z0-9]{6}$/.test(reference) && (!/^[A-Za-z0-9-]{4,24}$/.test(reference) || !/[0-9]/.test(reference))) {
      return {ok: false, reason: BloodRules.BAD_REFERENCE, field: "requestReference"};
    }
    const refusal = BloodRules.checkRequest(args);
    if (refusal) {
      return refusal;
    }
    if (!BloodData.GROUPS.includes(args.unitGroup)) {
      return {ok: false, reason: "Choose the blood group of the units to reserve.", field: "unitGroup"};
    }
    const match = BloodRules.compatibleGroups(args.component, args.recipientGroup).find((option) => option.group === args.unitGroup);
    if (!match) {
      return {ok: false, reason: `${args.unitGroup} ${BloodData.COMPONENTS[args.component].toLowerCase()} are not compatible with a ${args.recipientGroup} recipient.`, field: "unitGroup"};
    }
    const inStock = snapshot.stock[args.component][args.unitGroup];
    if (inStock < args.units) {
      return {ok: false, reason: `Only ${inStock} ${args.unitGroup} ${BloodData.COMPONENTS[args.component].toLowerCase()} units are in stock.`, field: "units"};
    }
    if (args.expectedVersion !== snapshot.version) {
      return {ok: false, reason: BloodRules.STALE_STOCK, field: "expectedVersion"};
    }
    return {
      ok: true,
      summary: {
        hospital: BloodData.HOSPITALS[args.hospitalId],
        requestReference: reference,
        component: BloodData.COMPONENTS[args.component],
        units: args.units,
        unitGroup: args.unitGroup,
        recipientGroup: args.recipientGroup,
        match: match.note,
        urgency: BloodData.URGENCY[args.urgency].label,
        dispatch: BloodData.URGENCY[args.urgency].dispatch,
        held: BloodData.HOLD,
      },
    };
  }

}
