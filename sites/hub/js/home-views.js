// Renders the hub's Home tab: ONE "Your next step" card (chosen by next-step.js from the
// patient's own data), the four "Start something" tiles, and the finder cards that the tiles
// and buttons open. It also draws the three suggested questions on the Ask tab, which follow the
// same next step. The notification list on Home is drawn by registry-views.js.
import { NextStep } from "./next-step.js";

/**
 * The Home tab of one HubPage.
 */
export class HomeViews {
  /**
   * :param page: The HubPage.
   */
  constructor(page) {
    this.page = page;
    // The step Home shows now, and the visits it was chosen from.
    this.next = null;
    this.visits = [];
  }

  /** :return: The element with this id. */
  el(id) {
    return document.getElementById(id);
  }

  /** Make an element (HubPage.make). */
  make(tag, text = "", className = "") {
    return this.page.constructor.make(tag, text, className);
  }

  /** Wire the four tiles. */
  mount() {
    this.el("tile-visit").addEventListener("click", () => this.showFind(this.el("find-care").hidden));
    this.el("tile-lab").addEventListener("click", () => this.page.askAssistant(this.question("lab")));
    this.el("tile-blood").addEventListener("click", () => this.page.askAssistant(this.question("blood")));
    this.el("tile-pharmacy").addEventListener("click", () => this.findMedicine({}));
  }

  /**
   * :param id: A tile id from NextStep.START.
   * :return: The question that tile asks the assistant.
   */
  question(id) {
    return NextStep.START.find((tile) => tile.id === id).ask;
  }

  /**
   * Open or fold the find-care panel.
   *
   * :param open: True to show it and focus its field.
   */
  showFind(open) {
    this.el("find-care").hidden = !open;
    this.el("tile-visit").setAttribute("aria-expanded", String(open));
    if (open) {
      this.el("fc-condition").focus?.();
    }
  }

  /**
   * Show where to get a medicine. With no prescription to look up, ask the assistant instead.
   *
   * :param args: {rxCode} or {}.
   */
  async findMedicine(args) {
    const result = await this.page.findMedicines(args);
    if (result.ok) {
      this.page.show("home");
      this.el("med-finder").scrollIntoView?.({block: "nearest"});
    } else {
      this.page.askAssistant(this.question("pharmacy"));
    }
  }

  /**
   * Draw Home's next step and the Ask tab's questions.
   *
   * :param care: The care summary, or null when signed out.
   */
  render(care) {
    const box = this.el("next-step");
    const more = this.el("start-more");
    if (!care) {
      this.next = null;
      this.visits = [];
      box.replaceChildren(this.make("p", "Sign in to see your next step.", "empty"));
      more.open = false;
      more.className = "more start-more";
      this.renderChips();
      return;
    }
    const page = this.page;
    const basket = page.profileApi.basketData;
    this.visits = page.visitViews.visitsFor(care);
    this.next = NextStep.pick({
      grants: page.profileApi.grants || [],
      visits: this.visits,
      basketItems: basket && Array.isArray(basket.items) ? basket.items : [],
      care: care,
      mine: (item) => page.mine(item),
    });
    const next = this.next;
    const nodes = [this.make("h2", next.title, "next-title"), this.make("p", next.detail, "next-detail")];
    if (next.action) {
      const button = this.make("button", next.action.label, "next-go");
      button.type = "button";
      button.addEventListener("click", () => this.act(next.action, button));
      nodes.push(button);
    }
    box.replaceChildren(...nodes);
    // With nothing waiting, "Start something" IS the card: the tiles open and the fold-out label goes.
    const starting = next.kind === "start";
    if (starting) {
      more.open = true;
    } else if (more.className.includes("is-start")) {
      more.open = false;
    }
    more.className = `more start-more${starting ? " is-start" : ""}`;
    this.renderChips();
  }

  /** The three suggested questions on the Ask tab. */
  renderChips() {
    const row = this.el("ask-chips");
    const questions = NextStep.chips(this.next);
    row.replaceChildren(...questions.map((text) => {
      const chip = this.make("button", text, "ask-chip");
      chip.type = "button";
      chip.addEventListener("click", () => this.page.askAssistant(text));
      return chip;
    }));
  }

  /**
   * Do what the next-step button says.
   *
   * :param action: An action from NextStep.pick.
   * :param button: The button pressed.
   */
  async act(action, button) {
    const page = this.page;
    if (action.type === "sharing") {
      page.openSharing();
    } else if (action.type === "claim-visit") {
      const visit = this.visits.find((v) => v.id === action.visitId);
      if (visit) {
        await page.openBasketForVisit(visit);
      }
    } else if (action.type === "claims") {
      page.views.setClaimStep(1);
      page.show("basket");
    } else if (action.type === "find-medicine") {
      await this.findMedicine({rxCode: action.rxCode});
    } else if (action.type === "reserve") {
      await page.runFlow("reserve_at_pharmacy", {pharmacy: action.pharmacy, rxCode: action.rxCode, mode: "collect"}, button);
    } else if (action.type === "ask") {
      page.askAssistant(action.ask);
    }
  }
}
