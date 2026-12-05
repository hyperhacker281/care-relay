/**
 * The prescription picker of the doctors' workspace. A doctor never types a dose or a quantity:
 * each line is chosen from the formulary the server publishes (GET doctor/formulary) in this
 * order: medicine (a typeahead over the list), strength, form, dose pattern, units per dose
 * (only where the form allows a choice) and days. The page shows the quantity and the sentence
 * the server will work out, and sends only
 *   {medicine, strength, form, doseCode, unitsPerDose, days, note?}.
 * The preview copies the server's pack rule for information; the server stays the authority and
 * refuses anything outside the formulary. The same file is used by the clinic and the hospital.
 */
export class RxPicker {
  /** The id of the shared list that backs the medicine typeahead. */
  static LIST_ID = "rx-medicine-list";

  static WORDS = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight"];

  /**
   * :param page: The page, for element(tag, text, className) and its document.
   * :param container: The element that holds the lines.
   * :param addButton: The "Add another medicine" button, or null.
   */
  constructor(page, container, addButton) {
    this.page = page;
    this.container = container;
    this.addButton = addButton;
    this.catalog = null;
    /** @type {{state: object, node: Element}[]} */
    this.rows = [];
    if (addButton) {
      addButton.addEventListener("click", () => this.addLine());
    }
  }

  /**
   * Give the picker the formulary and start with one empty line.
   *
   * :param catalog: The server's {medicines, patterns, maxLines, noteMax, durations}.
   */
  load(catalog) {
    this.catalog = catalog;
    this.reset();
  }

  /** :return: True when the formulary has been loaded. */
  get ready() {
    return Boolean(this.catalog);
  }

  /** Remove every line, then add one empty line. */
  reset() {
    this.rows = [];
    const list = this.page.doc.createElement("datalist");
    list.id = RxPicker.LIST_ID;
    for (const medicine of this.catalog ? this.catalog.medicines : []) {
      const option = this.page.doc.createElement("option");
      option.value = medicine.name;
      list.append(option);
    }
    this.container.replaceChildren(list);
    if (this.catalog) {
      this.addLine();
    }
  }

  /** Add one empty line, up to the formulary's limit. */
  addLine() {
    if (!this.catalog || this.rows.length >= this.catalog.maxLines) {
      return;
    }
    const state = {medicine: null, form: null, strength: null, doseCode: null, unitsPerDose: null, days: null, note: ""};
    const row = {state, node: null, parts: {}};
    row.node = this.build(row);
    this.rows.push(row);
    this.container.append(row.node);
    this.renumber();
  }

  /**
   * Remove a line (never the last one).
   *
   * :param row: The row record.
   */
  removeLine(row) {
    if (this.rows.length < 2) {
      return;
    }
    this.rows = this.rows.filter((other) => other !== row);
    row.node.remove();
    this.renumber();
  }

  /** Refresh the line titles, the remove buttons and the add button. */
  renumber() {
    for (const [index, row] of this.rows.entries()) {
      row.parts.title.textContent = `Medicine ${index + 1}`;
      row.parts.remove.hidden = this.rows.length < 2;
    }
    if (this.addButton) {
      this.addButton.hidden = !this.catalog || this.rows.length >= this.catalog.maxLines;
    }
  }

  /**
   * Make a labelled field.
   *
   * :param row: The row record.
   * :param key: The field's name in row.parts.
   * :param text: The label.
   * :param control: The input or select.
   * :return: The wrapper element.
   */
  field(row, key, text, control) {
    const wrap = this.page.element("div");
    const label = this.page.element("label", text);
    control.id = `rx-${key}-${this.nextId()}`;
    label.setAttribute("for", control.id);
    wrap.append(label, control);
    row.parts[key] = control;
    row.parts[`${key}Wrap`] = wrap;
    return wrap;
  }

  /** :return: A counter that keeps element ids unique. */
  nextId() {
    RxPicker.counter = (RxPicker.counter || 0) + 1;
    return RxPicker.counter;
  }

  /**
   * Build one line.
   *
   * :param row: The row record.
   * :return: The line's element.
   */
  build(row) {
    const doc = this.page.doc;
    const card = this.page.element("div", "", "rx-line");
    const head = this.page.element("div", "", "rx-head");
    row.parts.title = this.page.element("h4", "Medicine");
    row.parts.remove = this.page.element("button", "Remove", "link-btn");
    row.parts.remove.type = "button";
    row.parts.remove.addEventListener("click", () => this.removeLine(row));
    head.append(row.parts.title, row.parts.remove);
    const medicine = doc.createElement("input");
    medicine.type = "text";
    medicine.setAttribute("list", RxPicker.LIST_ID);
    medicine.setAttribute("autocomplete", "off");
    medicine.placeholder = "Start typing, then pick from the list";
    medicine.addEventListener("input", () => this.onMedicine(row));
    medicine.addEventListener("change", () => this.onMedicine(row));
    const strength = doc.createElement("select");
    strength.addEventListener("change", () => this.onStrength(row));
    const form = doc.createElement("select");
    form.addEventListener("change", () => this.onForm(row));
    const dose = doc.createElement("select");
    dose.addEventListener("change", () => this.onDose(row));
    const units = doc.createElement("select");
    units.addEventListener("change", () => this.onUnits(row));
    const days = doc.createElement("select");
    days.addEventListener("change", () => this.onDays(row));
    const note = doc.createElement("input");
    note.type = "text";
    note.maxLength = this.catalog.noteMax;
    note.placeholder = "Short note for the pharmacy";
    note.addEventListener("input", () => {
      row.state.note = note.value;
    });
    const rows = [
      this.page.element("div", "", "rx-row"),
      this.page.element("div", "", "rx-row"),
      this.page.element("div", "", "rx-row"),
    ];
    rows[0].append(this.field(row, "strength", "Strength", strength), this.field(row, "form", "Form", form));
    rows[1].append(this.field(row, "dose", "How often", dose));
    rows[2].append(this.field(row, "units", "Each time", units), this.field(row, "days", "For how long", days));
    row.parts.fixed = this.page.element("p", "", "rx-fixed");
    row.parts.fixed.hidden = true;
    row.parts.preview = this.page.element("div", "", "rx-preview");
    const more = this.page.element("details", "", "more");
    const noteWrap = this.page.element("div");
    const noteLabel = this.page.element("label", "Note (optional)");
    note.id = `rx-note-${this.nextId()}`;
    noteLabel.setAttribute("for", note.id);
    noteWrap.append(noteLabel, note);
    more.append(this.page.element("summary", "Add a note"), noteWrap);
    row.parts.note = note;
    card.append(head, this.field(row, "medicine", "Medicine", medicine), rows[0], rows[1], rows[2], row.parts.fixed, more, row.parts.preview);
    this.fillOptions(row);
    return card;
  }

  /**
   * :param row: A row record.
   * :return: The formulary entry for the chosen medicine, or null.
   */
  medicineOf(row) {
    return row.state.medicine ? this.catalog.medicines.find((item) => item.name === row.state.medicine) || null : null;
  }

  /**
   * :param row: A row record.
   * :return: The chosen medicine's chosen form entry, or null.
   */
  formOf(row) {
    const medicine = this.medicineOf(row);
    return medicine ? medicine.forms.find((item) => item.form === row.state.form) || null : null;
  }

  /** The typed text changed: it counts only when it is exactly a listed medicine. */
  onMedicine(row) {
    const typed = row.parts.medicine.value.trim().toLowerCase();
    const found = this.catalog.medicines.find((item) => item.name.toLowerCase() === typed) || null;
    const same = found && found.name === row.state.medicine;
    if (same) {
      return;
    }
    row.state.medicine = found ? found.name : null;
    row.state.form = found ? found.forms[0].form : null;
    this.chooseDefaults(row);
    this.fillOptions(row);
  }

  /** Pick the first choice of everything under the form. */
  chooseDefaults(row) {
    const form = this.formOf(row);
    row.state.strength = form ? form.strengths[0] : null;
    row.state.doseCode = form ? form.doses[0].code : null;
    row.state.unitsPerDose = form ? form.unitsPerDose[0] : null;
    row.state.days = form ? form.days[Math.min(1, form.days.length - 1)] : null;
  }

  onForm(row) {
    row.state.form = row.parts.form.value;
    this.chooseDefaults(row);
    this.fillOptions(row);
  }

  onStrength(row) {
    row.state.strength = row.parts.strength.value;
    this.showPreview(row);
  }

  onDose(row) {
    row.state.doseCode = row.parts.dose.value;
    this.showPreview(row);
  }

  onUnits(row) {
    row.state.unitsPerDose = Number(row.parts.units.value);
    this.showPreview(row);
  }

  onDays(row) {
    row.state.days = Number(row.parts.days.value);
    this.showPreview(row);
  }

  /**
   * Fill the selects of one line from its medicine and form, and show the preview.
   *
   * :param row: A row record.
   */
  fillOptions(row) {
    const medicine = this.medicineOf(row);
    const form = this.formOf(row);
    const parts = row.parts;
    const options = (select, pairs, chosen) => {
      select.replaceChildren(...pairs.map(([value, label]) => {
        const option = this.page.doc.createElement("option");
        option.value = String(value);
        option.textContent = label;
        return option;
      }));
      select.disabled = !pairs.length;
      if (pairs.length) {
        select.value = String(chosen);
      }
    };
    options(parts.form, medicine ? medicine.forms.map((item) => [item.form, item.form]) : [], row.state.form);
    options(parts.strength, form ? form.strengths.map((item) => [item, item || "No strength"]) : [], row.state.strength);
    options(parts.dose, form ? form.doses.map((item) => [item.code, item.label]) : [], row.state.doseCode);
    options(parts.days, form ? form.days.map((item) => [item, `${item} days`]) : [], row.state.days);
    const single = form && form.unitsPerDose.length === 1;
    options(parts.units, form && !single ? form.unitsPerDose.map((item) => [item, RxPicker.unitText(form, item)]) : [], row.state.unitsPerDose);
    parts.unitsWrap.hidden = Boolean(single);
    parts.fixed.hidden = !single;
    parts.fixed.textContent = single ? `Each time: ${RxPicker.unitText(form, form.unitsPerDose[0])}` : "";
    this.showPreview(row);
  }

  /**
   * :param form: A formulary form entry.
   * :param count: Units in one dose.
   * :return: "1 tablet", "2 tablets", "5 ml".
   */
  static unitText(form, count) {
    if (form.unit === "ml" || form.unit === "units") {
      return `${count} ${form.unit === "units" && count === 1 ? "unit" : form.unit}`;
    }
    return `${count} ${count === 1 ? form.unit.replace(/s$/, "") : form.unit}`;
  }

  /**
   * The quantity the server will work out for a line (the same pack rule, for information).
   *
   * :param form: A formulary form entry.
   * :param pattern: The dose pattern, {code, kind, perDay}.
   * :param unitsPerDose: Units in one dose.
   * :param days: How many days.
   * :return: The quantity in the dispensing unit.
   */
  static quantityOf(form, pattern, unitsPerDose, days) {
    const fixed = /^always (\d+)$/.exec(form.quantityRule || "");
    if (fixed) {
      return Number(fixed[1]);
    }
    const perDay = pattern.perDay || 0;
    const doses = pattern.kind === "weekly" ? Math.ceil(days / 7) : perDay * days;
    const total = doses * unitsPerDose;
    const item = /whole items of (\d+)/.exec(form.quantityRule || "");
    return item ? Math.max(1, Math.ceil(total / Number(item[1]))) : total;
  }

  /**
   * The preview sentence for a line, such as "Two tablets, twice daily, for 7 days".
   *
   * :param form: A formulary form entry.
   * :param pattern: {kind, label}.
   * :param unitsPerDose: Units in one dose.
   * :param days: How many days.
   * :return: The sentence.
   */
  static sentenceOf(form, pattern, unitsPerDose, days) {
    const text = RxPicker.unitText(form, unitsPerDose);
    const dose = /^\d+ ml$|^\d+ units?$/.test(text) ? text : `${RxPicker.WORDS[unitsPerDose] || unitsPerDose} ${text.split(" ").slice(1).join(" ")}`;
    const when = pattern.label.charAt(0).toLowerCase() + pattern.label.slice(1);
    return `${dose}, ${when}${pattern.kind === "once" ? "" : `, for ${days} days`}.`;
  }

  /**
   * Show the computed quantity and sentence under a line, or say what is missing.
   *
   * :param row: A row record.
   * :return: True when the line is complete and within the allowed quantity.
   */
  showPreview(row) {
    const form = this.formOf(row);
    const box = row.parts.preview;
    box.classList.remove("bad");
    if (!form) {
      box.textContent = "Pick a medicine from the list to see the dose options.";
      return false;
    }
    const pattern = this.catalog.patterns.find((item) => item.code === row.state.doseCode);
    const quantity = RxPicker.quantityOf(form, pattern, row.state.unitsPerDose, row.state.days);
    const packs = /always|whole items/.test(form.quantityRule || "");
    const unit = packs ? (quantity === 1 ? "pack" : "packs") : (quantity === 1 ? form.unit.replace(/s$/, "") : form.unit);
    const sentence = RxPicker.sentenceOf(form, pattern, row.state.unitsPerDose, row.state.days);
    const strong = this.page.element("strong", `Quantity: ${quantity} ${unit}`);
    if (quantity > form.maxQuantity) {
      box.classList.add("bad");
      box.replaceChildren(strong, this.page.element("span", `That is more than the ${form.maxQuantity} allowed. Choose fewer days or a smaller dose.`));
      return false;
    }
    box.replaceChildren(strong, this.page.element("span", `${sentence} The server writes the final wording.`));
    return true;
  }

  /** :return: How many lines have a medicine chosen. */
  filled() {
    return this.rows.filter((row) => row.state.medicine).length;
  }

  /**
   * Collect the lines in the request's shape.
   *
   * :return: {ok: true, items} or {ok: false, reason}.
   */
  collect() {
    if (!this.catalog) {
      return {ok: false, reason: "The formulary has not loaded yet."};
    }
    const items = [];
    for (const [index, row] of this.rows.entries()) {
      const state = row.state;
      if (!state.medicine) {
        return {ok: false, reason: `Line ${index + 1}: pick a medicine from the list.`};
      }
      if (!this.showPreview(row)) {
        return {ok: false, reason: `Line ${index + 1}: choose fewer days or a smaller dose.`};
      }
      const line = {medicine: state.medicine, strength: state.strength, form: state.form, doseCode: state.doseCode, unitsPerDose: state.unitsPerDose, days: state.days};
      if (state.note.trim()) {
        line.note = state.note.trim();
      }
      items.push(line);
    }
    return {ok: true, items};
  }

  /** :return: A short summary, such as "Salbutamol, Amoxicillin". */
  names() {
    return this.rows.map((row) => row.state.medicine).filter(Boolean).join(", ");
  }
}
