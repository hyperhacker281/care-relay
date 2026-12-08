// Splits a long page into tabs. Load it with:
//   <script type="module" src="sections.js"></script>
// Mark each block of the page with <section data-tab="Label">. Sections that share a label
// form one tab. This site's own copy: sites are deployed separately, so no site imports it
// from another. Without JavaScript every section stays visible, one after the other.
//
// Staff mode: the page says a staff member signed in by dispatching the document event
// "staff-signed-in" ({detail: {role}}) and out with "staff-signed-out". Then
//   - a section with data-staff-only="role" shows (its tab comes first) and is hidden otherwise,
//   - a section with data-staff-hide (the sign-in card) is hidden,
//   - every other public section joins one "Public page" tab, with the Ask tab kept last.

/**
 * Turns the page's data-tab sections into a sticky tab bar. Only the open tab's sections
 * show. The URL hash remembers the open tab for this visit only: #assistant, or the id of
 * any other tabbed section, opens the tab it belongs to, so the masthead links keep working.
 */
export class Sections {
  /** The class that marks the page as tabbed; the stylesheet only hides sections under it. */
  static ON_CLASS = "st-on";

  /** The tab holding the assistant, which the "Ask assistant" button and the chips open. */
  static ASK_ID = "assistant";

  /** The one tab that holds the whole public page while staff are signed in. */
  static PUBLIC_LABEL = "Public page";

  /**
   * Wire up the page. It does nothing when the page has no data-tab section.
   *
   * :param doc: The document, replaceable in tests.
   * :return: The Sections instance, or null when there was nothing to do.
   */
  static start(doc = document) {
    const panels = Array.from(doc.querySelectorAll("main [data-tab]"));
    if (!panels.length) {
      return null;
    }
    const sections = new Sections(doc, panels);
    sections.build();
    return sections;
  }

  /**
   * :param doc: The document.
   * :param panels: The data-tab elements, in page order.
   */
  constructor(doc, panels) {
    this.doc = doc;
    this.panels = panels;
    /** @type {{label: string, slug: string, panels: Element[], button: HTMLElement|null}[]} */
    this.tabs = [];
    this.bar = null;
    this.lead = [];
    this.pill = null;
    this.current = null;
    /** The roles that are signed in. Empty means the public page. */
    this.roles = new Set();
  }

  /**
   * :param label: A tab label.
   * :return: A lower-case, dash-separated id fragment.
   */
  static slugOf(label) {
    return String(label).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "tab";
  }

  /** Group the sections, draw the bar, and open the tab the hash names (or the first). */
  build() {
    this.layout();
    this.drawPill();
    this.doc.documentElement.classList.add(Sections.ON_CLASS);
    this.measure();
    this.doc.defaultView.addEventListener("resize", this.measure.bind(this));
    this.doc.defaultView.addEventListener("hashchange", this.onHashChange.bind(this));
    this.doc.addEventListener("click", this.onClick.bind(this));
    this.doc.addEventListener("staff-signed-in", (event) => this.setRole(event.detail && event.detail.role || "staff", true));
    this.doc.addEventListener("staff-signed-out", (event) => this.setRole(event.detail && event.detail.role || "staff", false));
    const target = this.targetFromHash();
    this.show(target ? target.tab : this.tabs[0], {scrollTo: target ? target.element : null});
    for (const chips of this.doc.querySelectorAll(".st-chips[hidden]")) {
      chips.hidden = false;
    }
  }

  /** Group the panels for the current mode and draw a fresh bar. */
  layout() {
    if (this.bar) {
      this.bar.remove();
    }
    this.tabs = [];
    this.groupPanels();
    this.drawBar();
  }

  /**
   * A staff member signed in or out: rebuild the tabs for the new mode and open the first one.
   *
   * :param role: The role that changed, such as "doctor" or "desk".
   * :param on: True for signed in.
   */
  setRole(role, on) {
    if (on) {
      this.roles.add(role);
    } else {
      this.roles.delete(role);
    }
    this.doc.documentElement.classList.toggle("st-staff", this.roles.size > 0);
    this.layout();
    this.show(this.tabs[0]);
    this.remember(this.tabs[0]);
    this.scrollToTop();
  }

  /**
   * :param panel: A tabbed section.
   * :return: The tab label it belongs to in the current mode, or null when it is hidden.
   */
  labelOf(panel) {
    const staffMode = this.roles.size > 0;
    // The assistant is for signed-in staff only: its tab does not exist on the public page.
    if (!staffMode && panel.id === Sections.ASK_ID) {
      return null;
    }
    const only = panel.getAttribute("data-staff-only");
    if (only !== null) {
      return staffMode && (only === "" || this.roles.has(only)) ? panel.getAttribute("data-tab").trim() : null;
    }
    if (!staffMode) {
      return panel.getAttribute("data-tab").trim();
    }
    if (panel.hasAttribute("data-staff-hide")) {
      return null;
    }
    return panel.id === Sections.ASK_ID ? panel.getAttribute("data-tab").trim() : Sections.PUBLIC_LABEL;
  }

  /**
   * Collect the panels into tabs in order of first appearance. In staff mode the workspace
   * tabs come first, then the public page, then Ask. A panel with no tab in this mode is hidden.
   */
  groupPanels() {
    const used = new Set();
    for (const panel of this.panels) {
      const label = this.labelOf(panel);
      panel.setAttribute("data-tab-off", label === null ? "yes" : "no");
      if (label === null) {
        panel.hidden = true;
        continue;
      }
      let tab = this.tabs.find((candidate) => candidate.label === label);
      if (!tab) {
        let slug = Sections.slugOf(label);
        while (used.has(slug)) {
          slug += "-2";
        }
        used.add(slug);
        tab = {label, slug, panels: [], button: null, lead: false};
        this.tabs.push(tab);
      }
      tab.panels.push(panel);
    }
    if (this.roles.size) {
      const rank = (tab) => (tab.label === Sections.PUBLIC_LABEL ? 1 : tab.panels.some((panel) => panel.id === Sections.ASK_ID) ? 2 : 0);
      this.tabs.sort((a, b) => rank(a) - rank(b));
    }
    // The hero above the first tab belongs to the public page: its first tab.
    const publicTab = this.tabs.find((tab) => tab.label === Sections.PUBLIC_LABEL) || this.tabs.find((tab) => tab.panels.some((panel) => !panel.hasAttribute("data-staff-only")));
    if (publicTab) {
      publicTab.lead = true;
    }
  }

  /** Build the tab bar and put it ahead of the first tabbed section's top-level block. */
  drawBar() {
    const doc = this.doc;
    const main = doc.querySelector("main");
    const bar = doc.createElement("div");
    bar.className = "st-bar";
    const scroller = doc.createElement("div");
    scroller.className = main.classList.contains("wrap") ? "st-scroll" : "st-scroll wrap";
    scroller.setAttribute("role", "tablist");
    scroller.setAttribute("aria-label", "Page sections");
    scroller.addEventListener("keydown", this.onKey.bind(this));
    for (const tab of this.tabs) {
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "st-tab";
      button.id = `st-tab-${tab.slug}`;
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", "false");
      button.tabIndex = -1;
      button.textContent = tab.label;
      button.addEventListener("click", this.onTabClick.bind(this, tab));
      tab.button = button;
      scroller.append(button);
      for (const panel of tab.panels) {
        panel.setAttribute("role", "tabpanel");
        if (!panel.hasAttribute("data-heading")) {
          panel.setAttribute("data-heading", panel.getAttribute("aria-labelledby") || "");
        }
        const heading = panel.getAttribute("data-heading");
        panel.setAttribute("aria-labelledby", heading ? `${button.id} ${heading}` : button.id);
      }
    }
    bar.append(scroller);
    let anchor = this.panels[0];
    while (anchor.parentElement && anchor.parentElement !== main) {
      anchor = anchor.parentElement;
    }
    // Whatever sits above the first tab (the hero) belongs to the first tab only.
    this.lead = Array.from(main.children).filter((child) => child !== bar && child.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING);
    main.insertBefore(bar, anchor);
    this.bar = bar;
  }

  /** The floating "Ask assistant" button, shown on every tab but the assistant's own. */
  drawPill() {
    if (!this.askTab()) {
      return;
    }
    const pill = this.doc.createElement("button");
    pill.type = "button";
    pill.className = "st-pill";
    pill.hidden = true;
    pill.textContent = "Ask assistant";
    pill.setAttribute("aria-label", "Ask the assistant");
    pill.addEventListener("click", this.openAsk.bind(this));
    this.doc.body.append(pill);
    this.pill = pill;
  }

  /** :return: The tab that holds the assistant section, or null. */
  askTab() {
    return this.tabs.find((tab) => tab.panels.some((panel) => panel.id === Sections.ASK_ID)) || null;
  }

  /** Publish the masthead height and the bar's height, so anchors land below both. */
  measure() {
    const root = this.doc.documentElement;
    const top = this.stickyTop();
    root.style.setProperty("--st-top", `${top}px`);
    root.style.setProperty("--st-bar-h", `${this.bar.offsetHeight}px`);
  }

  /** :return: The height of a sticky masthead above the bar, or 0 when it scrolls away. */
  stickyTop() {
    const view = this.doc.defaultView;
    for (const header of this.doc.querySelectorAll("header, .masthead, .topbar")) {
      if (header.contains(this.bar)) {
        continue;
      }
      if (view.getComputedStyle(header).position === "sticky" || view.getComputedStyle(header).position === "fixed") {
        return header.offsetHeight;
      }
    }
    return 0;
  }

  /**
   * :return: {tab, element} for the element the hash names (an id, or a tab's slug), or null.
   */
  targetFromHash() {
    const id = decodeURIComponent(this.doc.defaultView.location.hash.replace(/^#/, ""));
    if (!id) {
      return null;
    }
    const element = this.doc.getElementById(id);
    if (element) {
      const tab = this.tabs.find((candidate) => candidate.panels.some((panel) => panel === element || panel.contains(element)));
      if (tab) {
        return {tab, element};
      }
    }
    const bySlug = this.tabs.find((candidate) => candidate.slug === id);
    return bySlug ? {tab: bySlug, element: null} : null;
  }

  /**
   * Open a tab: show its sections, hide the rest, and mark the bar.
   *
   * :param tab: The tab to open.
   * :param options: {scrollTo: an element to scroll to, or null}.
   */
  show(tab, options = {}) {
    this.current = tab;
    for (const other of this.tabs) {
      const open = other === tab;
      other.button.setAttribute("aria-selected", String(open));
      other.button.tabIndex = open ? 0 : -1;
      for (const panel of other.panels) {
        panel.hidden = !open;
      }
    }
    this.tidyWrappers();
    for (const block of this.lead) {
      block.classList.toggle("st-lead-hidden", !tab.lead);
    }
    if (this.pill) {
      this.pill.hidden = tab === this.askTab();
    }
    this.measure();
    this.keepTabInView(tab);
    if (options.scrollTo) {
      this.doc.defaultView.requestAnimationFrame(() => this.scrollToElement(options.scrollTo));
    }
  }

  /**
   * Wrappers that hold several tabbed sections (two-column grids) hide with their last
   * section, and a grid with one section left shows it full width.
   */
  tidyWrappers() {
    const main = this.doc.querySelector("main");
    const wrappers = new Set();
    for (const panel of this.panels) {
      let parent = panel.parentElement;
      while (parent && parent !== main && !parent.classList.contains("stack") && !parent.classList.contains("wrap")) {
        wrappers.add(parent);
        parent = parent.parentElement;
      }
    }
    for (const wrapper of wrappers) {
      const inside = this.panels.filter((panel) => wrapper.contains(panel));
      const shown = inside.filter((panel) => !panel.hidden).length;
      wrapper.classList.toggle("st-wrap-hidden", shown === 0);
      wrapper.classList.toggle("st-partial", shown > 0 && shown < inside.length);
    }
  }

  /** Scroll a long tab bar sideways so the open tab shows. */
  keepTabInView(tab) {
    const scroller = tab.button.parentElement;
    if (scroller.scrollWidth <= scroller.clientWidth) {
      return;
    }
    const left = tab.button.offsetLeft - (scroller.clientWidth - tab.button.offsetWidth) / 2;
    scroller.scrollLeft = Math.max(0, left);
  }

  /**
   * Put a tab's name in the URL without adding history, so a reload or a shared link
   * opens the same tab. The first section's id is used where there is one.
   */
  remember(tab) {
    const first = tab.panels.find((panel) => panel.id);
    const hash = first ? `#${first.id}` : `#${tab.slug}`;
    try {
      this.doc.defaultView.history.replaceState(null, "", hash);
    } catch (error) {
      // A page opened from a file: URL may refuse. The tab still opens.
    }
  }

  /**
   * Scroll so an element's top sits just below the sticky bars. This is done by hand because
   * scrollIntoView ignores scroll-margin on some layouts and animates on pages that smooth-scroll.
   *
   * :param element: The element to bring into view.
   */
  scrollToElement(element) {
    const view = this.doc.defaultView;
    const offset = this.stickyTop() + this.bar.offsetHeight + 12;
    view.scrollTo({top: Math.max(0, view.scrollY + element.getBoundingClientRect().top - offset), behavior: "instant"});
  }

  /** Bring the top of the open tab into view when the bar is stuck above the fold. */
  scrollToTop() {
    const view = this.doc.defaultView;
    const top = this.bar.getBoundingClientRect().top;
    const stuck = this.stickyTop();
    if (top < stuck + 1) {
      view.scrollTo({top: view.scrollY + top - stuck, behavior: "instant"});
    }
  }

  /** :param tab: The tab whose button was pressed. */
  onTabClick(tab) {
    this.show(tab);
    this.remember(tab);
    this.scrollToTop();
  }

  /** The hash changed (a masthead link, a pasted URL, back or forward). */
  onHashChange() {
    const target = this.targetFromHash();
    if (target) {
      this.show(target.tab, {scrollTo: target.element});
    }
  }

  /** :param event: Arrow keys, Home and End move between tabs and open the one reached. */
  onKey(event) {
    const keys = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1};
    const index = this.tabs.indexOf(this.current);
    let next = -1;
    if (event.key in keys) {
      next = (index + keys[event.key] + this.tabs.length) % this.tabs.length;
    } else if (event.key === "Home") {
      next = 0;
    } else if (event.key === "End") {
      next = this.tabs.length - 1;
    }
    if (next < 0) {
      return;
    }
    event.preventDefault();
    const tab = this.tabs[next];
    this.show(tab);
    this.remember(tab);
    tab.button.focus();
  }

  /** Open the assistant's tab from the floating button. */
  openAsk() {
    const tab = this.askTab();
    this.show(tab);
    this.remember(tab);
    this.scrollToTop();
  }

  /**
   * One click handler for the suggested-question chips: a chip puts its text in the chat
   * box and focuses it. It never sends.
   *
   * :param event: A click anywhere on the page.
   */
  onClick(event) {
    const link = event.target.closest && event.target.closest("a[href^='#']");
    if (link) {
      // A link to the tab that is already in the address bar fires no hashchange.
      setTimeout(() => this.onHashChange(), 0);
      return;
    }
    const chip = event.target.closest && event.target.closest("[data-ask]");
    if (!chip) {
      return;
    }
    const input = this.doc.querySelector("#ns-input");
    if (!input) {
      const status = this.doc.querySelector("#assistant-status");
      if (status) {
        status.scrollIntoView({block: "center"});
      }
      return;
    }
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value");
    if (setter && setter.set) {
      setter.set.call(input, chip.getAttribute("data-ask"));
    } else {
      input.value = chip.getAttribute("data-ask");
    }
    input.dispatchEvent(new Event("input", {bubbles: true}));
    input.focus();
    if (typeof input.setSelectionRange === "function") {
      const end = input.value.length;
      input.setSelectionRange(end, end);
    }
  }
}

try {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => Sections.start());
  } else {
    Sections.start();
  }
} catch (error) {
  // The page keeps every section visible when the tabs fail to build.
  console.error("Tabs failed to start", error);
}
