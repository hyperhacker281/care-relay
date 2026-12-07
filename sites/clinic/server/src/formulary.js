/**
 * The prescribing formulary (the same file lives in the clinic's and the hospital's
 * server, copied so each site stays independent).
 *
 * A doctor never types a medicine, a quantity or a dosage. A prescription line is
 *
 *   {medicine, strength, form, doseCode, unitsPerDose, days, note?}
 *
 * and every field must be a choice listed here. The server then COMPUTES the quantity
 * (doses per day x unitsPerDose x days, by the form's pack rule) and the dosage text
 * ("One tablet, twice a day for 7 days"). Free-text dosage or quantity is refused.
 *
 * Names, strengths and forms match what the three Alderbrook pharmacies stock, so a
 * pharmacy can match a prescribed line to its shelf. Fictional demo data; not medical
 * advice. Strength "" is the only strength of a product that has none (a cream, salts).
 */
export class Formulary {
  /** Duration choices in days (each medicine allows some of these). */
  static DURATIONS = [3, 5, 7, 10, 14, 28, 30, 60, 90];

  /** Longest free note on a line. */
  static NOTE_MAX = 120;

  /** Most lines on one prescription. */
  static MAX_LINES = 6;

  static WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];

  /**
   * Dose patterns. kind "daily": perDay doses a day. kind "prn": taken when needed, at most
   * maxPerDay a day (the quantity assumes the maximum). kind "weekly": perWeek doses a week.
   * kind "once": a single emergency or rescue use (the form fixes the quantity, no duration
   * in the text).
   */
  static PATTERNS = {
    "OD-AM": {label: "Once daily, morning", text: "once a day in the morning", kind: "daily", perDay: 1},
    "NOCTE": {label: "Once daily, at night", text: "once a day at night", kind: "daily", perDay: 1},
    "BD": {label: "Twice daily", text: "twice a day", kind: "daily", perDay: 2},
    "TDS": {label: "Three times daily", text: "three times a day", kind: "daily", perDay: 3},
    "QDS": {label: "Four times daily", text: "four times a day", kind: "daily", perDay: 4},
    "PRN-6H": {label: "When needed, at most every 6 hours", text: "when needed, at most every 6 hours (no more than 4 times in 24 hours)", kind: "prn", maxPerDay: 4},
    "PRN-8H": {label: "When needed, at most every 8 hours", text: "when needed, at most every 8 hours (no more than 3 times in 24 hours)", kind: "prn", maxPerDay: 3},
    "WEEKLY": {label: "Once a week", text: "once a week, on the same day each week", kind: "weekly", perWeek: 1},
    "EMERGENCY": {label: "Emergency use only", text: "in a severe allergic reaction: inject into the outer thigh, repeat once after 5 minutes if needed, and call emergency services", kind: "once"},
    "LOW-SUGAR": {label: "Low blood sugar only", text: "when blood sugar is low: take it, and repeat once after 15 minutes if still low", kind: "once"},
  };

  static CHRONIC = [28, 30, 60, 90];
  static SHORT = [3, 5, 7, 10, 14];
  static ANALGESIC = [3, 5, 7, 10, 14, 28];

  /**
   * The medicines. Each form: unit [one, many] and numeric (true when a dose is a number of
   * ml or units rather than "One tablet"), strengths, doseCodes, unitsPerDose choices, days
   * choices, packSize (the usual pack, for information), maxQuantity (the most one line may
   * come to), and the pack rule: perItem (a whole item holds this many doses, quantity is
   * items, rounded up, at least 1) or fixedQuantity (always this many).
   */
  static MEDICINES = [
    {name: "Adrenaline", group: "Emergency allergy", route: "injection", rxOnly: true, forms: [
      {form: "auto-injector", unit: ["injection", "injections"], strengths: ["0.15 mg", "0.3 mg"], doseCodes: ["EMERGENCY"], unitsPerDose: [1], days: [90], packSize: 1, maxQuantity: 2, fixedQuantity: 2},
    ]},
    {name: "Alendronic acid", group: "Bone health", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["70 mg"], doseCodes: ["WEEKLY"], unitsPerDose: [1], days: [28, 60, 90], packSize: 4, maxQuantity: 16},
    ]},
    {name: "Amlodipine", group: "Blood pressure", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["5 mg", "10 mg"], doseCodes: ["OD-AM"], unitsPerDose: [1], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 90},
    ]},
    {name: "Amoxicillin", group: "Antibiotic", route: "oral", rxOnly: true, forms: [
      {form: "capsules", unit: ["capsule", "capsules"], strengths: ["250 mg", "500 mg"], doseCodes: ["BD", "TDS"], unitsPerDose: [1, 2], days: Formulary.SHORT, packSize: 21, maxQuantity: 84},
      {form: "oral suspension", unit: ["ml", "ml"], numeric: true, strengths: ["125 mg/5 ml", "250 mg/5 ml"], doseCodes: ["BD", "TDS"], unitsPerDose: [5, 10], days: [3, 5, 7, 10], packSize: 100, maxQuantity: 300},
    ]},
    {name: "Atorvastatin", group: "Cholesterol", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["10 mg", "20 mg", "40 mg", "80 mg"], doseCodes: ["NOCTE", "OD-AM"], unitsPerDose: [1], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 90},
    ]},
    {name: "Azithromycin", group: "Antibiotic", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["250 mg", "500 mg"], doseCodes: ["OD-AM"], unitsPerDose: [1, 2], days: [3, 5], packSize: 3, maxQuantity: 10},
    ]},
    {name: "Beclometasone", group: "Asthma preventer", route: "inhaled", rxOnly: true, forms: [
      {form: "inhaler", unit: ["puff", "puffs"], strengths: ["100 micrograms/dose"], doseCodes: ["BD"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 1, maxQuantity: 3, perItem: 200},
    ]},
    {name: "Bisoprolol", group: "Heart and blood pressure", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["1.25 mg", "2.5 mg", "5 mg", "10 mg"], doseCodes: ["OD-AM"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 180},
    ]},
    {name: "Cetirizine", group: "Allergy", route: "oral", rxOnly: false, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["10 mg"], doseCodes: ["OD-AM", "NOCTE"], unitsPerDose: [1], days: [7, 14, 28, 30, 60], packSize: 30, maxQuantity: 60},
    ]},
    {name: "Dextromethorphan", group: "Cough", route: "oral", rxOnly: false, forms: [
      {form: "syrup", unit: ["ml", "ml"], numeric: true, strengths: ["7.5 mg/5 ml"], doseCodes: ["TDS", "QDS"], unitsPerDose: [5, 10], days: [3, 5, 7], packSize: 150, maxQuantity: 300},
    ]},
    {name: "Doxycycline", group: "Antibiotic", route: "oral", rxOnly: true, forms: [
      {form: "capsules", unit: ["capsule", "capsules"], strengths: ["100 mg"], doseCodes: ["OD-AM", "BD"], unitsPerDose: [1, 2], days: Formulary.SHORT, packSize: 8, maxQuantity: 56},
    ]},
    {name: "Emollient", group: "Skin", route: "skin", rxOnly: false, forms: [
      {form: "cream", unit: ["application", "applications"], strengths: [""], doseCodes: ["OD-AM", "BD"], unitsPerDose: [1], days: [14, 28, 30, 60], packSize: 1, maxQuantity: 1, fixedQuantity: 1},
    ]},
    {name: "Flucloxacillin", group: "Antibiotic", route: "oral", rxOnly: true, forms: [
      {form: "capsules", unit: ["capsule", "capsules"], strengths: ["500 mg"], doseCodes: ["QDS"], unitsPerDose: [1], days: [5, 7, 10, 14], packSize: 28, maxQuantity: 56},
    ]},
    {name: "Gliclazide", group: "Diabetes", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["40 mg", "80 mg"], doseCodes: ["OD-AM", "BD"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 180},
    ]},
    {name: "Glucose", group: "Diabetes rescue", route: "oral", rxOnly: false, forms: [
      {form: "oral gel", unit: ["tube", "tubes"], strengths: ["40%"], doseCodes: ["LOW-SUGAR"], unitsPerDose: [1], days: [90], packSize: 3, maxQuantity: 3, fixedQuantity: 1},
    ]},
    {name: "Ibuprofen", group: "Pain and inflammation", route: "oral", rxOnly: false, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["200 mg", "400 mg"], doseCodes: ["TDS", "PRN-8H"], unitsPerDose: [1, 2], days: Formulary.SHORT, packSize: 24, maxQuantity: 84},
      {form: "oral suspension", unit: ["ml", "ml"], numeric: true, strengths: ["100 mg/5 ml"], doseCodes: ["TDS", "PRN-8H"], unitsPerDose: [5, 10], days: [3, 5, 7], packSize: 100, maxQuantity: 300},
    ]},
    {name: "Insulin glargine", group: "Diabetes", route: "injection", rxOnly: true, forms: [
      {form: "pre-filled pen", unit: ["unit", "units"], numeric: true, strengths: ["100 units/ml"], doseCodes: ["OD-AM", "NOCTE"], unitsPerDose: [10, 15, 20, 25, 30, 40], days: Formulary.CHRONIC, packSize: 5, maxQuantity: 10, perItem: 300},
    ]},
    {name: "Levothyroxine", group: "Thyroid", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["25 micrograms", "50 micrograms", "100 micrograms"], doseCodes: ["OD-AM"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 180},
    ]},
    {name: "Loratadine", group: "Allergy", route: "oral", rxOnly: false, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["10 mg"], doseCodes: ["OD-AM"], unitsPerDose: [1], days: [7, 14, 28, 30, 60], packSize: 30, maxQuantity: 60},
    ]},
    {name: "Metformin", group: "Diabetes", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["500 mg", "850 mg", "1000 mg"], doseCodes: ["OD-AM", "BD", "TDS"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 56, maxQuantity: 180},
    ]},
    {name: "Montelukast", group: "Asthma and allergy", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["10 mg"], doseCodes: ["NOCTE"], unitsPerDose: [1], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 90},
    ]},
    {name: "Naproxen", group: "Pain and inflammation", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["250 mg", "500 mg"], doseCodes: ["BD"], unitsPerDose: [1, 2], days: Formulary.ANALGESIC, packSize: 28, maxQuantity: 112},
    ]},
    {name: "Omeprazole", group: "Stomach acid", route: "oral", rxOnly: true, forms: [
      {form: "capsules", unit: ["capsule", "capsules"], strengths: ["20 mg"], doseCodes: ["OD-AM", "BD"], unitsPerDose: [1, 2], days: [14, 28, 30, 60], packSize: 28, maxQuantity: 120},
    ]},
    {name: "Oral rehydration salts", group: "Dehydration", route: "oral", rxOnly: false, forms: [
      {form: "sachets", unit: ["sachet", "sachets"], strengths: [""], doseCodes: ["TDS", "QDS"], unitsPerDose: [1, 2], days: [3, 5], packSize: 20, maxQuantity: 40},
    ]},
    {name: "Paracetamol", group: "Pain and fever", route: "oral", rxOnly: false, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["500 mg"], doseCodes: ["QDS", "PRN-6H"], unitsPerDose: [1, 2], days: Formulary.ANALGESIC, packSize: 32, maxQuantity: 200},
      {form: "oral suspension", unit: ["ml", "ml"], numeric: true, strengths: ["120 mg/5 ml"], doseCodes: ["QDS", "PRN-6H"], unitsPerDose: [5, 10], days: [3, 5, 7], packSize: 100, maxQuantity: 400},
    ]},
    {name: "Prednisolone", group: "Steroid", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["5 mg"], doseCodes: ["OD-AM"], unitsPerDose: [1, 2, 4, 6, 8], days: Formulary.SHORT, packSize: 28, maxQuantity: 112},
    ]},
    {name: "Ramipril", group: "Blood pressure", route: "oral", rxOnly: true, forms: [
      {form: "capsules", unit: ["capsule", "capsules"], strengths: ["2.5 mg", "5 mg", "10 mg"], doseCodes: ["OD-AM", "NOCTE"], unitsPerDose: [1, 2], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 180},
    ]},
    {name: "Salbutamol", group: "Asthma reliever", route: "inhaled", rxOnly: true, forms: [
      {form: "inhaler", unit: ["puff", "puffs"], strengths: ["100 micrograms/dose"], doseCodes: ["PRN-6H", "QDS"], unitsPerDose: [1, 2], days: [7, 14, 28], packSize: 1, maxQuantity: 3, perItem: 200},
    ]},
    {name: "Simvastatin", group: "Cholesterol", route: "oral", rxOnly: true, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["10 mg", "20 mg", "40 mg"], doseCodes: ["NOCTE"], unitsPerDose: [1], days: Formulary.CHRONIC, packSize: 28, maxQuantity: 90},
    ]},
    {name: "Sodium chloride", group: "Cold and congestion", route: "nasal", rxOnly: false, forms: [
      {form: "nasal spray", unit: ["spray", "sprays"], strengths: ["0.9%"], doseCodes: ["BD", "TDS"], unitsPerDose: [1, 2], days: [3, 5, 7, 14], packSize: 1, maxQuantity: 1, fixedQuantity: 1},
    ]},
    {name: "Vitamin D3", group: "Vitamins", route: "oral", rxOnly: false, forms: [
      {form: "tablets", unit: ["tablet", "tablets"], strengths: ["25 micrograms"], doseCodes: ["OD-AM"], unitsPerDose: [1], days: [60, 90], packSize: 90, maxQuantity: 90},
    ]},
  ];

  /** Fields a prescription line may carry. Anything else (dosage, qty, quantity ...) is refused. */
  static LINE_FIELDS = ["medicine", "strength", "form", "doseCode", "unitsPerDose", "days", "note"];

  static refuse(path, field, reason) {
    return {ok: false, status: 422, field: `${path}.${field}`, reason: reason};
  }

  /** :return: The medicine whose name matches (ignoring case and spaces at the ends), or null. */
  static medicine(name) {
    const wanted = typeof name === "string" ? name.trim().toLowerCase() : "";
    return Formulary.MEDICINES.find((item) => item.name.toLowerCase() === wanted) ?? null;
  }

  /**
   * :param form: A medicine's form entry.
   * :param count: A dose, in the form's unit.
   * :return: "One tablet", "Two puffs", "5 ml".
   */
  static doseText(form, count) {
    if (form.numeric) {
      return `${count} ${form.unit[1]}`;
    }
    return `${Formulary.WORDS[count] ?? count} ${count === 1 ? form.unit[0] : form.unit[1]}`;
  }

  /**
   * Check one prescription line and compute what the doctor never types.
   *
   * :param line: {medicine, strength, form, doseCode, unitsPerDose, days, note?}.
   * :param path: Names the line in a refusal, such as "items[0]".
   * :return: {ok: true, name, strength, form, doseCode, unitsPerDose, days, quantity,
   *   dosage, note} or {ok: false, status: 422, field, reason}.
   */
  static resolve(line, path = "items[0]") {
    if (!line || typeof line !== "object" || Array.isArray(line)) {
      return Formulary.refuse(path, "medicine", "Each line is {medicine, strength, form, doseCode, unitsPerDose, days, note?}.");
    }
    for (const key of Object.keys(line)) {
      if (!Formulary.LINE_FIELDS.includes(key)) {
        const typed = ["dosage", "qty", "quantity", "dosageText"].includes(key);
        return Formulary.refuse(path, key.slice(0, 40), typed
          ? `${key} is not accepted: choose doseCode, unitsPerDose and days from the formulary; the server works out the quantity and the dosage text.`
          : `Unknown field "${key.slice(0, 40)}".`);
      }
    }
    const medicine = Formulary.medicine(line.medicine);
    if (!medicine) {
      return Formulary.refuse(path, "medicine", "medicine is not in the formulary. Choose one from GET formulary.");
    }
    const form = typeof line.form === "string" ? medicine.forms.find((item) => item.form === line.form.trim()) : undefined;
    if (!form) {
      return Formulary.refuse(path, "form", `form must be one of: ${medicine.forms.map((item) => item.form).join(", ")} (for ${medicine.name}).`);
    }
    const strength = typeof line.strength === "string" ? line.strength.trim() : null;
    if (strength === null || !form.strengths.includes(strength)) {
      return Formulary.refuse(path, "strength", `strength must be one of: ${form.strengths.map((item) => item || "(none)").join(", ")} (for ${medicine.name} ${form.form}).`);
    }
    const pattern = Formulary.PATTERNS[line.doseCode];
    if (typeof line.doseCode !== "string" || !pattern || !Object.hasOwn(Formulary.PATTERNS, line.doseCode) || !form.doseCodes.includes(line.doseCode)) {
      return Formulary.refuse(path, "doseCode", `doseCode must be one of: ${form.doseCodes.join(", ")} (for ${medicine.name} ${form.form}).`);
    }
    if (!form.unitsPerDose.includes(line.unitsPerDose)) {
      return Formulary.refuse(path, "unitsPerDose", `unitsPerDose must be one of: ${form.unitsPerDose.join(", ")} ${form.unit[1]} (for ${medicine.name} ${form.form}).`);
    }
    if (!form.days.includes(line.days)) {
      return Formulary.refuse(path, "days", `days must be one of: ${form.days.join(", ")} (for ${medicine.name} ${form.form}).`);
    }
    let note = "";
    if (line.note !== undefined && line.note !== null) {
      if (typeof line.note !== "string" || line.note.trim().length > Formulary.NOTE_MAX) {
        return Formulary.refuse(path, "note", `note is optional text of up to ${Formulary.NOTE_MAX} characters.`);
      }
      note = line.note.trim();
    }
    const quantity = Formulary.quantity(form, pattern, line.unitsPerDose, line.days);
    if (quantity > form.maxQuantity) {
      return Formulary.refuse(path, "days", `That comes to ${quantity} ${form.perItem ? "packs" : form.unit[1]}, more than the ${form.maxQuantity} allowed for ${medicine.name} ${form.form}. Choose fewer days or a smaller dose.`);
    }
    const dose = Formulary.doseText(form, line.unitsPerDose);
    const sentence = pattern.kind === "once" ? `${dose}, ${pattern.text}` : `${dose}, ${pattern.text} for ${line.days} days`;
    const dosage = `${sentence}.${note ? ` Note: ${note}` : ""}`.slice(0, 300);
    return {ok: true, name: medicine.name, strength: strength, form: form.form, doseCode: line.doseCode, unitsPerDose: line.unitsPerDose, days: line.days, quantity: quantity, dosage: dosage, note: note};
  }

  /**
   * The pack rule: doses = doses a day (or the daily maximum when needed) x days; units =
   * doses x unitsPerDose; then a form with perItem counts whole items (rounded up, at least
   * one), and one with fixedQuantity always gives that many.
   *
   * :return: The quantity, in the form's dispensing unit.
   */
  static quantity(form, pattern, unitsPerDose, days) {
    if (form.fixedQuantity) {
      return form.fixedQuantity;
    }
    const perDay = pattern.kind === "daily" ? pattern.perDay : pattern.kind === "prn" ? pattern.maxPerDay : 0;
    const doses = pattern.kind === "weekly" ? Math.ceil(days / 7) * pattern.perWeek : perDay * days;
    const total = doses * unitsPerDose;
    return form.perItem ? Math.max(1, Math.ceil(total / form.perItem)) : total;
  }

  /**
   * Check a prescription's lines.
   *
   * :param items: The request's items.
   * :return: {ok: true, medicines: [{name, strength, form, quantity, dosage}]} or the refusal.
   */
  static resolveAll(items) {
    if (!Array.isArray(items) || !items.length || items.length > Formulary.MAX_LINES) {
      return {ok: false, status: 422, field: "items", reason: `items is a list of 1 to ${Formulary.MAX_LINES} lines {medicine, strength, form, doseCode, unitsPerDose, days, note?}, all chosen from the formulary.`};
    }
    const medicines = [];
    for (const [index, line] of items.entries()) {
      const done = Formulary.resolve(line, `items[${index}]`);
      if (!done.ok) {
        return done;
      }
      if (medicines.some((item) => item.name === done.name && item.strength === done.strength && item.form === done.form)) {
        return {ok: false, status: 422, field: `items[${index}].medicine`, reason: `${done.name} ${done.strength} ${done.form} is already on this prescription.`};
      }
      medicines.push({name: done.name, strength: done.strength, form: done.form, quantity: done.quantity, dosage: done.dosage});
    }
    return {ok: true, medicines: medicines};
  }

  /** :return: The formulary as the doctors' screen and assistant read it. */
  static catalog() {
    return {
      durations: [...Formulary.DURATIONS],
      noteMax: Formulary.NOTE_MAX,
      maxLines: Formulary.MAX_LINES,
      patterns: Object.entries(Formulary.PATTERNS).map(([code, pattern]) => ({code, label: pattern.label, kind: pattern.kind, perDay: pattern.perDay ?? pattern.maxPerDay ?? null})),
      medicines: Formulary.MEDICINES.map((medicine) => ({
        name: medicine.name, group: medicine.group, route: medicine.route, rxOnly: medicine.rxOnly,
        forms: medicine.forms.map((form) => ({
          form: form.form, unit: form.unit[1], strengths: [...form.strengths], unitsPerDose: [...form.unitsPerDose], days: [...form.days],
          doses: form.doseCodes.map((code) => ({code, label: Formulary.PATTERNS[code].label})),
          packSize: form.packSize, maxQuantity: form.maxQuantity,
          quantityRule: form.fixedQuantity ? `always ${form.fixedQuantity}` : form.perItem ? `doses x ${form.unit[1]} per dose, in whole items of ${form.perItem}` : `doses a day x ${form.unit[1]} per dose x days`,
        })),
      })),
    };
  }
}
