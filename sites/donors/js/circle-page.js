import { CircleBoard } from "./circle-board.js";
import { CircleData } from "./circle-data.js";
import { EligibilityRules } from "./eligibility-rules.js";
import { SignupRules } from "./signup-rules.js";

/**
 * Connects index.html to the circle's store and rules.
 *
 * The page's own forms call the same operations the assistant calls: getState,
 * checkEligibility and findSessions (all reads). The sign-up (signUp) is the page's own:
 * it carries a contact, so the assistant never gets it. An operation returns
 * {ok: false, reason, field} when it refuses and changes nothing then. Operations never
 * move focus or reset a form: the form handlers do that.
 */
export class CirclePage {
  /** The page elements that show the circle's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    about: "fact-about",
    howCallsWork: "fact-calls",
    privacy: "fact-privacy",
    joining: "fact-joining",
    contact: "fact-contact",
  };

  /**
   * :param doc: The page's document.
   * :param store: The circle's store (LiveCircleStore or DemoCircleStore).
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The availability checkboxes of the sign-up form, by id.
    this.availabilityBoxes = {};
    // The latest sign-up made in this tab: only its volunteer code, never the contact.
    this.latestSignup = null;
  }

  /**
   * Fill the facts and form choices, connect the forms, and show the board and sessions.
   *
   * :return: A promise that settles once the board and sessions show.
   */
  start() {
    for (const [name, id] of Object.entries(CirclePage.FACT_IDS)) {
      const fact = this.maybe(id);
      if (fact) {
        fact.textContent = CircleData.FACTS[name];
      }
    }
    this.fill("sessions-area", [["", "All areas"], ...Object.entries(CircleData.AREAS)]);
    this.byId("sessions-area").addEventListener("change", this.onSessionsArea.bind(this));
    // The public page has no eligibility quiz and no sign-up form: patients join through the
    // patient hub. The code stays for a page that has them.
    this.liveTools = Boolean(this.maybe("check-form") && this.maybe("join-form"));
    if (this.liveTools) {
      this.fill("check-weight", Object.entries(EligibilityRules.WEIGHT_BRACKETS));
      this.fill("join-group", [
        ...CircleData.GROUPS.map((group) => [group, group]),
        [SignupRules.UNKNOWN_GROUP, "Not known yet"],
      ]);
      this.fill("join-area", Object.entries(CircleData.AREAS));
      this.fill("join-method", Object.entries(CircleData.CONTACT_METHODS));
      this.byId("check-weight").value = "50kg_or_more";
      const boxes = this.byId("join-availability");
      for (const [value, label] of Object.entries(CircleData.AVAILABILITY)) {
        const box = this.element("input");
        box.type = "checkbox";
        box.name = "availability";
        box.value = value;
        box.id = `join-avail-${value}`;
        const wrap = this.element("label", "", "check");
        wrap.append(box, this.element("span", label));
        boxes.append(wrap);
        this.availabilityBoxes[value] = box;
      }
      this.byId("check-form").addEventListener("submit", this.onCheck.bind(this));
      this.byId("join-form").addEventListener("submit", this.onJoin.bind(this));
      this.byId("quiz-next-1").addEventListener("click", this.showStep.bind(this, 2, "check-age"));
      this.byId("quiz-next-2").addEventListener("click", this.showStep.bind(this, 3, "check-weight"));
      this.byId("quiz-back-2").addEventListener("click", this.showStep.bind(this, 1, ""));
      this.byId("quiz-back-3").addEventListener("click", this.showStep.bind(this, 2, ""));
      this.byId("quiz-restart").addEventListener("click", this.onRestart.bind(this));
      this.showStep(1, "");
    }
    return Promise.all([this.renderBoard(), this.renderSessions()]);
  }

  /**
   * :param id: An element id.
   * :return: The element, or null when this page does not have it (a test document throws for
   *   an unknown id, so that is caught too).
   */
  maybe(id) {
    try {
      return this.doc.getElementById(id);
    } catch {
      return null;
    }
  }

  /**
   * Show one card of the eligibility quiz. Without scripts, all three cards show.
   *
   * :param step: The card to show, 1 to 3.
   * :param checkId: The field to check before leaving the current card, or "".
   */
  showStep(step, checkId) {
    const field = checkId ? this.byId(checkId) : null;
    if (field && typeof field.reportValidity === "function" && field.reportValidity() === false) {
      return;
    }
    for (let i = 1; i <= 3; i += 1) {
      this.byId(`quiz-step-${i}`).hidden = i !== step;
      this.byId(`quiz-dot-${i}`).className = i <= step ? "on" : "";
    }
  }

  /** Clear the quiz answer and go back to the first card. */
  onRestart() {
    this.byId("check-result").replaceChildren();
    this.byId("quiz-restart").hidden = true;
    this.showStep(1, "");
    this.byId("check-age").focus();
  }

  /**
   * Fill a select with options.
   *
   * :param id: The select's id.
   * :param pairs: A list of [value, label].
   */
  fill(id, pairs) {
    const select = this.byId(id);
    for (const [value, label] of pairs) {
      select.append(new Option(label, value));
    }
    select.value = pairs[0][0];
  }

  /**
   * Describe the circle and its board without a page, as the bridge needs.
   *
   * :param state: The store's state: today, board, openCalls, volunteersRegistered.
   * :param dataSource: Where the counts come from.
   * :return: Plain JSON data with counts only.
   */
  static stateOf(state, dataSource) {
    const areaNames = CircleData.AREAS;
    return {
      dataSource: dataSource,
      today: state.today,
      todayDay: EligibilityRules.readable(state.today),
      circle: {name: "Alderbrook Donor Circle", ...CircleData.FACTS},
      links: {...CircleData.LINKS},
      eligibilityRules: {
        ageRange: `${EligibilityRules.MIN_AGE} to ${EligibilityRules.MAX_AGE} (demo range)`,
        minimumWeight: "50 kg",
        daysBetweenWholeBloodDonations: EligibilityRules.GAP_DAYS,
        temporaryDeferrals: "Some volunteers are on a temporary deferral, such as after travel or an illness; they are not counted until it ends.",
      },
      donorsReadyNow: {
        total: state.board.total,
        byGroup: {...state.board.byGroup},
        byArea: Object.entries(state.board.byArea).map(([area, counts]) => ({area: area, areaName: areaNames[area] || area, ...counts})),
      },
      volunteersRegistered: state.volunteersRegistered,
      openCalls: (state.openCalls || []).map((call) => ({...call, areaName: areaNames[call.area] || "any area"})),
      areas: {...areaNames},
    };
  }

  /**
   * Pick sessions by area and date, as find_sessions does.
   *
   * :param sessions: All upcoming sessions.
   * :param args: area and fromDate, both optional.
   * :param today: Today's date.
   * :param dataSource: Where the sessions come from.
   * :return: {ok: true, today, sessions, dataSource} or {ok: false, reason, field}.
   */
  static pickSessions(sessions, args, today, dataSource) {
    const from = args.fromDate ? String(args.fromDate).trim() : today;
    if (!EligibilityRules.isDate(from)) {
      return {ok: false, reason: "Give the date as YYYY-MM-DD.", field: "fromDate"};
    }
    const picked = sessions.filter((session) => session.date >= from && session.date >= today && (!args.area || session.area === args.area));
    return {
      ok: true,
      today: today,
      todayDay: EligibilityRules.readable(today),
      sessions: CircleBoard.describeSessions(picked),
      note: picked.length ? "Walk in during the session times; slots are first come, first served. Bring photo ID." : "No session matches. Try another area or date.",
      dataSource: dataSource,
    };
  }

  /**
   * Read the page's state: the circle's facts and the board of counts.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    const state = CirclePage.stateOf(await this.store.state(), this.store.dataSource);
    return {...state, latestSignupOnThisPage: this.latestSignup ? {...this.latestSignup} : null};
  }

  /**
   * Check eligibility from a visitor's answers. Stores nothing.
   *
   * :param args: age, weightBracket and lastDonationDate.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async checkEligibility(args) {
    return EligibilityRules.check(args, EligibilityRules.today());
  }

  /**
   * List upcoming sessions, optionally for one area or from a date.
   *
   * :param args: area and fromDate, both optional.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findSessions(args) {
    const sessions = await this.store.sessions();
    return CirclePage.pickSessions(sessions, args, EligibilityRules.today(), this.store.dataSource);
  }

  /**
   * Sign a volunteer up: check, send to the circle's server, show the codes.
   *
   * :param fields: The sign-up fields.
   * :return: A promise of {ok: true, volunteerId, manageCode, ...} or a refusal.
   */
  async signUp(fields) {
    const check = SignupRules.check(fields, EligibilityRules.today());
    if (!check.ok) {
      return check;
    }
    const answer = await this.store.signUp(fields);
    if (answer.ok === false) {
      return {ok: false, reason: answer.reason, field: answer.field || ""};
    }
    this.latestSignup = {volunteerId: answer.volunteerId};
    this.byId("join-error").textContent = "";
    this.renderJoined(answer);
    await this.renderBoard();
    return answer;
  }

  /**
   * Show the board of donors ready now, and the open calls.
   *
   * :return: A promise that settles once the board shows.
   */
  async renderBoard() {
    const state = CirclePage.stateOf(await this.store.state(), this.store.dataSource);
    const ready = state.donorsReadyNow;
    const tiles = [];
    for (const group of CircleData.GROUPS) {
      const count = ready.byGroup[group];
      const tile = this.element("li", "", count === 0 ? "tile none" : count <= 2 ? "tile few" : "tile");
      tile.append(this.element("span", group, "tile-group"), this.element("span", String(count), "tile-count"), this.element("span", count === 1 ? "donor ready" : "donors ready", "tile-label"));
      tiles.push(tile);
    }
    this.byId("board-groups").replaceChildren(...tiles);
    const areas = [];
    for (const row of ready.byArea) {
      const total = CircleData.GROUPS.reduce((sum, group) => sum + (row[group] || 0), 0);
      const area = this.element("li", "", `area area-${row.area}${total ? "" : " empty"}`);
      const head = this.element("p", "", "area-head");
      head.append(this.element("span", row.areaName, "area-name"), this.element("span", String(total), "area-total"));
      const chips = this.element("ul", "", "area-chips");
      for (const group of CircleData.GROUPS) {
        if (row[group]) {
          chips.append(this.element("li", `${group} × ${row[group]}`, "chip"));
        }
      }
      if (!total) {
        chips.append(this.element("li", "Nobody ready today", "chip muted"));
      }
      area.append(head, chips);
      areas.push(area);
    }
    this.byId("area-map").replaceChildren(...areas);
    this.byId("ready-total").textContent = String(ready.total);
    this.byId("board-summary").textContent = `${ready.total} neighbours can give blood today (${state.todayDay}).`;
    const calls = state.openCalls.map((call) => this.element("li", `${call.units} × ${call.bloodGroup} for ${call.areaName}, needed by ${EligibilityRules.readable(call.neededBy)} (${call.urgency}). ${call.invited} invited, ${call.accepted} said yes.`));
    if (!calls.length) {
      calls.push(this.element("li", "No open calls from the hospital right now.", "muted"));
    }
    this.byId("open-calls").replaceChildren(...calls);
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
  }

  /**
   * Show the upcoming sessions for the area chosen above the list.
   *
   * :return: A promise that settles once the list shows.
   */
  async renderSessions() {
    const area = this.byId("sessions-area").value;
    const answer = await this.findSessions(area ? {area: area} : {});
    const items = [];
    for (const session of answer.sessions) {
      const item = this.element("li", "", "session");
      const date = new Date(`${session.date}T00:00:00Z`);
      const stamp = this.element("p", "", "session-date");
      stamp.append(
        this.element("span", date.toLocaleDateString("en-US", {month: "short", timeZone: "UTC"}), "session-month"),
        this.element("span", String(date.getUTCDate()), "session-day"),
        this.element("span", date.toLocaleDateString("en-US", {weekday: "short", timeZone: "UTC"}), "session-weekday"),
      );
      const body = this.element("div", "", "session-body");
      const when = this.element("p", "", "session-when");
      when.append(this.element("strong", session.day), this.element("span", ` ${session.start}–${session.end}`));
      body.append(when, this.element("p", session.place, "session-place"), this.element("p", `${session.areaName} · walk in`, "session-meta"));
      item.append(stamp, body);
      items.push(item);
    }
    if (!items.length) {
      items.push(this.element("li", answer.note, "muted"));
    }
    this.byId("sessions-list").replaceChildren(...items);
  }

  /**
   * Show the eligibility answer.
   *
   * :param result: The answer from checkEligibility.
   */
  renderEligibility(result) {
    const panel = this.byId("check-result");
    if (!result.ok) {
      panel.replaceChildren(this.element("p", result.reason, "error"));
      return;
    }
    const headline = result.eligible
      ? "Yes, you can give blood today."
      : result.nextEligibleDate
        ? `Not yet. You can give again from ${result.nextEligibleDay}.`
        : "Not at the moment.";
    const parts = [this.element("p", headline, result.eligible ? "answer yes" : "answer no")];
    if (result.reasons.length) {
      const list = this.element("ul");
      for (const reason of result.reasons) {
        list.append(this.element("li", reason));
      }
      parts.push(list);
    }
    if (!result.eligible && result.nextEligibleDate) {
      const sticker = this.element("p", "", "date-sticker");
      sticker.append(this.element("span", "Next eligible", "date-sticker-label"), this.element("strong", result.nextEligibleDay));
      parts.push(sticker);
    }
    parts.push(this.element("p", result.note, "note"));
    panel.replaceChildren(...parts);
    this.byId("quiz-restart").hidden = false;
  }

  /**
   * Show a new volunteer's codes, once.
   *
   * :param answer: The server's sign-up answer.
   */
  renderJoined(answer) {
    const box = this.byId("join-result");
    const list = this.element("dl");
    list.append(
      this.element("dt", "Your volunteer code"), this.element("dd", answer.volunteerId, "code"),
      this.element("dt", "Your private manage code"), this.element("dd", answer.manageCode, "code"),
    );
    const when = answer.eligibleNow
      ? "You can give blood now, so you count on the board from today."
      : answer.nextEligibleDate
        ? `You count on the board from ${EligibilityRules.readable(answer.nextEligibleDate)}.`
        : "You count on the board once we know your blood group.";
    box.replaceChildren(
      this.element("h3", "Welcome to the circle"),
      list,
      this.element("p", "Write the manage code down now: it is shown only once, and you need it to answer invitations on the My invitations page."),
      this.element("p", when),
    );
    box.hidden = false;
  }

  /**
   * Handle the eligibility form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onCheck(event) {
    event.preventDefault();
    const last = this.byId("check-last").value.trim();
    const args = {
      age: Number(this.byId("check-age").value),
      weightBracket: this.byId("check-weight").value,
    };
    if (last) {
      args.lastDonationDate = last;
    }
    this.renderEligibility(await this.checkEligibility(args));
  }

  /**
   * Handle the session area filter.
   *
   * :return: A promise that settles once the list shows.
   */
  onSessionsArea() {
    return this.renderSessions();
  }

  /**
   * Handle the sign-up form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the result shows.
   */
  async onJoin(event) {
    event.preventDefault();
    const availability = Object.entries(this.availabilityBoxes).filter(([, box]) => box.checked).map(([value]) => value);
    const year = this.byId("join-birth-year").value.trim();
    const result = await this.signUp({
      bloodGroup: this.byId("join-group").value,
      area: this.byId("join-area").value,
      birthYear: /^\d+$/.test(year) ? Number(year) : NaN,
      lastDonationDate: this.byId("join-last").value.trim(),
      availability: availability,
      contactMethod: this.byId("join-method").value,
      contact: this.byId("join-contact").value,
      consent: this.byId("join-consent").checked === true,
    });
    if (!result.ok) {
      this.byId("join-error").textContent = result.reason;
      return;
    }
    this.byId("join-contact").value = "";
    this.byId("join-result").focus();
  }

  /**
   * :param id: The element's id.
   * :return: The element.
   */
  byId(id) {
    return this.doc.getElementById(id);
  }

  /**
   * Make an element with text and a class.
   *
   * :param tag: The tag name.
   * :param text: Its text.
   * :param className: Its class, if any.
   * :return: The element.
   */
  element(tag, text = "", className = "") {
    const node = this.doc.createElement(tag);
    if (text) {
      node.textContent = text;
    }
    if (className) {
      node.className = className;
    }
    return node;
  }
}
