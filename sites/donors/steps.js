// A numbered, one-step-at-a-time flow for staff workspaces. Load it as a module:
//   import { Steps } from "./steps.js";
// Mark each step in the page with <section data-step="id" data-title="Plain verb title">.
// Add data-optional to a step the person may skip. Every step keeps its own content and its own
// primary button; this file only opens, closes and summarises the steps. It has no imports, and
// this exact file is copied into each site that needs it, because sites are deployed separately.
// Without JavaScript every step stays open, one after the other.

/**
 * Builds the step bar and shows exactly one step open at a time. Finished steps collapse to one
 * line (title, a short summary and an Edit button). Steps after the current one are greyed out
 * until the ones before them are done or skipped.
 */
export class Steps {
  /** The class that marks a root as running, so the stylesheet only styles enhanced pages. */
  static ON_CLASS = "steps-on";

  /**
   * Wire up the steps inside one element.
   *
   * :param root: The element that holds the [data-step] sections, or null.
   * :param doc: The document, replaceable in tests.
   * :return: The Steps instance, or null when there is nothing to do.
   */
  static start(root, doc = document) {
    if (!root) {
      return null;
    }
    const nodes = Array.from(root.querySelectorAll("[data-step]"));
    if (!nodes.length) {
      return null;
    }
    const steps = new Steps(root, doc, nodes);
    steps.build();
    return steps;
  }

  /**
   * :param root: The element that holds the steps.
   * :param doc: The document.
   * :param nodes: The [data-step] elements, in order.
   */
  constructor(root, doc, nodes) {
    this.root = root;
    this.doc = doc;
    /** @type {{id: string, title: string, optional: boolean, node: Element, state: string, summary: string, head: HTMLElement, body: HTMLElement, chip: HTMLElement}[]} */
    this.list = nodes.map((node) => ({
      id: node.getAttribute("data-step"),
      title: node.getAttribute("data-title") || node.getAttribute("data-step"),
      optional: node.hasAttribute("data-optional"),
      node,
      state: "locked",
      summary: "",
      head: null,
      body: null,
      chip: null,
    }));
    this.bar = null;
    this.listeners = [];
  }

  /** :return: The id of the open step, or null. */
  get current() {
    const open = this.list.find((step) => step.state === "open");
    return open ? open.id : null;
  }

  /** :return: The state ("locked", "open" or "done") of every step, by id. */
  states() {
    return Object.fromEntries(this.list.map((step) => [step.id, step.state]));
  }

  /** Draw the bar and the step heads, then open the first step. */
  build() {
    const doc = this.doc;
    const bar = doc.createElement("ol");
    bar.className = "step-bar";
    bar.setAttribute("aria-label", "Steps");
    for (const [index, step] of this.list.entries()) {
      const item = doc.createElement("li");
      const chip = doc.createElement("button");
      chip.type = "button";
      chip.className = "step-chip";
      chip.innerHTML = '<span class="step-n"></span><span class="step-name"></span>';
      chip.querySelector(".step-n").textContent = String(index + 1);
      chip.querySelector(".step-name").textContent = step.title;
      chip.addEventListener("click", () => this.go(step.id));
      item.append(chip);
      bar.append(item);
      step.chip = chip;
      const head = doc.createElement("div");
      head.className = "step-head";
      head.innerHTML = '<span class="step-n"></span><span class="step-title"></span><span class="step-sum"></span><button type="button" class="step-edit quiet small">Edit</button>';
      head.querySelector(".step-n").textContent = String(index + 1);
      head.querySelector(".step-title").textContent = step.title;
      head.querySelector(".step-edit").addEventListener("click", () => this.go(step.id));
      step.head = head;
      const body = doc.createElement("div");
      body.className = "step-body";
      while (step.node.firstChild) {
        body.append(step.node.firstChild);
      }
      step.body = body;
      step.node.classList.add("step");
      step.node.append(head, body);
    }
    // The bar goes just above the first step, even when a form wraps some steps.
    let first = this.list[0].node;
    while (first.parentElement && first.parentElement !== this.root) {
      first = first.parentElement;
    }
    this.root.insertBefore(bar, first);
    this.bar = bar;
    this.root.classList.add(Steps.ON_CLASS);
    this.reset();
  }

  /**
   * Put every step back to the start: the first is open and the rest are greyed out.
   * Call it when a new patient, claim or visit begins.
   */
  reset() {
    for (const step of this.list) {
      step.state = "locked";
      step.summary = "";
    }
    this.list[0].state = "open";
    this.paint();
  }

  /**
   * Open a step, unless it is still greyed out. A done step reopens for editing.
   *
   * :param id: The step's id.
   * :return: True when the step opened.
   */
  go(id) {
    const step = this.find(id);
    if (!step || (step.state === "locked" && !this.unlocked(step))) {
      return false;
    }
    for (const other of this.list) {
      if (other.state === "open") {
        // A step that was open but not finished returns to its earlier state.
        other.state = other.summary ? "done" : "locked";
      }
    }
    step.state = "open";
    this.paint();
    this.reveal(step);
    return true;
  }

  /**
   * Mark a step finished with a one-line summary, then open the next one.
   *
   * :param id: The step's id.
   * :param summary: What happened, in a few words ("Note saved").
   * :param options: {advance: false} to stay where you are.
   */
  done(id, summary, options = {}) {
    const step = this.find(id);
    if (!step) {
      return;
    }
    step.state = "done";
    step.summary = summary || "Done";
    // Open the next step that is not finished yet (editing an early step skips the done ones).
    const next = options.advance === false ? undefined : this.list.slice(this.list.indexOf(step) + 1).find((other) => other.state !== "done");
    if (next) {
      for (const other of this.list) {
        if (other.state === "open") {
          other.state = other.summary ? "done" : "locked";
        }
      }
      next.state = "open";
    }
    this.paint();
    if (next) {
      this.reveal(next);
    }
  }

  /**
   * Skip an optional step.
   *
   * :param id: The step's id.
   * :param summary: Defaults to "Skipped".
   */
  skip(id, summary = "Skipped") {
    this.done(id, summary);
  }

  /**
   * Whether a step may open: every step before it is done (an optional one counts when skipped).
   *
   * :param step: A step record.
   * :return: True when it may open.
   */
  unlocked(step) {
    const index = this.list.indexOf(step);
    return this.list.slice(0, index).every((before) => before.state === "done");
  }

  /** :return: The step record with this id, or undefined. */
  find(id) {
    return this.list.find((step) => step.id === id);
  }

  /** Apply the states to the bar and to every step. */
  paint() {
    for (const step of this.list) {
      const reachable = step.state !== "locked" || this.unlocked(step);
      step.node.setAttribute("data-state", step.state);
      step.node.setAttribute("aria-current", step.state === "open" ? "step" : "false");
      step.body.hidden = step.state !== "open";
      step.head.querySelector(".step-sum").textContent = step.state === "done" ? step.summary : "";
      step.head.querySelector(".step-edit").hidden = step.state !== "done";
      step.chip.setAttribute("data-state", step.state);
      step.chip.setAttribute("aria-current", step.state === "open" ? "step" : "false");
      step.chip.disabled = !reachable;
    }
  }

  /**
   * Bring the open step into view and move focus to its first field or button, so the
   * keyboard follows the flow.
   *
   * :param step: The step that just opened.
   */
  reveal(step) {
    const view = this.doc.defaultView;
    if (!view || typeof step.node.scrollIntoView !== "function") {
      return;
    }
    view.requestAnimationFrame(() => {
      step.node.scrollIntoView({block: "start", behavior: "instant"});
      const target = step.body.querySelector("input:not([type=hidden]), select, textarea, button:not(.quiet)");
      if (target && typeof target.focus === "function") {
        target.focus({preventScroll: true});
      }
    });
  }
}
