// The hub page: CareID sign-in and five tabs, Home | Ask | Visits | My records | Claims.
// Home (home-views.js, next-step.js) shows the one next step and the notifications; Visits
// (visit-views.js, grouped by visits.js) one card per visit; My records (registry-views.js) the
// profile, reports, prescriptions and family, with sharing and messages folded in; Claims the
// three-step claim flow. Before sign-in only the sign-in card shows: no tabs and no assistant.
// The page's own buttons and the assistant's actions call the same methods on Hub.page. The
// CareID token never leaves CareIdClient and CareApi.
import { CareIdClient } from "./careid-client.js";
import { CareApi } from "./care-api.js";
import { HomeViews } from "./home-views.js";
import { HubData } from "./hub-data.js";
import { MedicineFinder } from "./medicine-finder.js";
import { ProfileApi } from "./profile-api.js";
import { ProviderFinder } from "./provider-finder.js";
import { RegistryViews } from "./registry-views.js";
import { SharingLog } from "./sharing-log.js";
import { VisitViews } from "./visit-views.js";
import { VisitChat } from "./visits.js";

/**
 * One hub page: owns the CareID session, the API client and the sharing log.
 */
export class HubPage {
  /**
   * :param options: careId, log, fetchFn (for tests).
   */
  constructor(options = {}) {
    this.careId = options.careId || new CareIdClient();
    this.log = options.log || new SharingLog();
    this.api = new CareApi(this.careId, this.log, options.fetchFn || null);
    this.api.onLapsed = () => this.lapsed();
    this.profileApi = new ProfileApi(this.api);
    this.finder = new ProviderFinder(this.api, this.profileApi);
    this.medicines = new MedicineFinder(this.api, this.profileApi, this.finder);
    this.views = new RegistryViews(this);
    // The Visits tab, and the patient's questions to the assistant that it files under visits.
    this.visitViews = new VisitViews(this);
    // Home: the next step, the start tiles and the finder cards.
    this.home = new HomeViews(this);
    // True while the page shows a signed-in person (it stays true when a token lapses, so the page and the chat are kept).
    this.uiIn = false;
    this.lastId = "";
    this.chat = new VisitChat(options.chatStorage);
    this.lastCare = null;
    // The notification poll (every POLL_MS while signed in) and the notifications
    // already shown in the chat.
    this.poller = null;
    this.seenNotes = new Set();
    // Set by site.js: shows a notification as an assistant message in the chat.
    this.onNotify = null;
    // Whose care the views show: "all" or one patient ID.
    this.who = "all";
    // Set by site.js: puts a question in the assistant's chat (and sends it when the chat is ready).
    this.sendToAssistant = null;
    // Set by site.js: runs one of the page's irreversible actions behind its own
    // confirmation dialog. Next-step buttons use it, so they need the same confirm.
    this.confirmFlow = null;
  }

  /** The app's views, in tab order. */
  static VIEWS = ["home", "assistant", "today", "profile", "basket"];

  /** Old tab names (links, bookmarks) and the tab that now holds them. */
  static ALIASES = {reports: "profile", sharing: "profile", messages: "profile", notifications: "home", family: "profile"};

  /** How often new notifications are read while signed in. */
  static POLL_MS = 30000;

  /** Most unread notifications shown in the chat at sign-in. */
  static GREET_NOTES = 3;

  /**
   * Wire the page's own forms and buttons, then render.
   */
  mount() {
    this.el = (id) => document.getElementById(id);
    this.el("signin-form").addEventListener("submit", this.onSignIn.bind(this));
    this.el("signout-button").addEventListener("click", this.signOut.bind(this));
    this.el("demo-load").addEventListener("click", () => (this.demoRun = this.demoData("load")));
    this.el("demo-clear").addEventListener("click", () => {
      this.el("demo-confirm").hidden = false;
      this.el("demo-clear-yes").focus?.();
    });
    this.el("demo-clear-no").addEventListener("click", () => {
      this.el("demo-confirm").hidden = true;
    });
    this.el("demo-clear-yes").addEventListener("click", () => (this.demoRun = this.demoData("clear")));
    this.el("log-clear").addEventListener("click", this.log.clear.bind(this.log));
    this.log.onChange(this.renderLog.bind(this));
    this.log.onChange(() => this.views.renderContacted());
    for (const view of HubPage.VIEWS) {
      this.el(`tab-${view}`).addEventListener("click", this.show.bind(this, view));
    }
    this.el("theme-toggle").addEventListener("click", this.toggleTheme.bind(this));
    this.applyTheme(HubPage.stored("carerelay.hub.theme"));
    this.views.mount();
    this.visitViews.mount();
    this.home.mount();
    this.mountFinder();
    this.el("session-form").addEventListener("submit", this.onSessionForm.bind(this));
    const hash = typeof location !== "undefined" ? location.hash.slice(1) : "";
    this.current = HubPage.VIEWS.includes(hash) ? hash : (HubPage.ALIASES[hash] || "home");
    this.renderLog();
    this.renderSession();
    this.views.render();
    if (this.api.patient()) {
      this.lastId = this.api.patient().id;
      this.getMyCare();
      this.loadRegistry().then(() => this.startPolling());
    }
  }

  /**
   * The quiet inline sign-in shown when a token has lapsed: the page and the chat stay as they are.
   *
   * :param event: The submit event.
   */
  async onSessionForm(event) {
    event.preventDefault?.();
    const password = this.el("session-password").value;
    const message = this.el("session-message");
    message.textContent = "Signing in…";
    const result = await this.signIn(this.lastId, password);
    message.textContent = result.ok ? "" : result.reason;
    if (result.ok) {
      this.el("session-password").value = "";
    }
  }

  /**
   * A token is gone or refused while the page shows a signed-in person: ask for the password again,
   * in place. Nothing is cleared and nobody is signed out.
   */
  lapsed() {
    if (this.uiIn && this.el) {
      this.el("session-note").hidden = false;
    }
  }

  /**
   * The sign-in form's handler.
   *
   * :param event: The submit event.
   */
  async onSignIn(event) {
    event.preventDefault?.();
    const id = this.el("signin-id").value;
    const password = this.el("signin-password").value;
    const result = await this.signIn(id, password);
    if (result.ok) {
      this.el("signin-password").value = "";
    }
  }

  /**
   * Sign in with CareID. The token stays in this tab's sessionStorage.
   *
   * :param patientId: The CareID, such as CR-1001.
   * :param password: The password.
   * :return: {ok, patient} or {ok: false, reason}. Never the token.
   */
  async signIn(patientId, password) {
    const message = this.el("signin-message");
    message.textContent = "Signing in…";
    const result = await this.careId.login(patientId, password);
    this.log.add({kind: "api", org: HubData.nameOf("registry"), outcome: result.ok ? "sent" : "refused", detail: `CareID sign-in for ${String(patientId).trim()}`});
    this.api.forget();
    if (!result.ok) {
      message.textContent = result.reason;
      return {ok: false, reason: result.reason};
    }
    message.textContent = "";
    this.lastId = String(patientId).trim();
    this.el("session-note").hidden = true;
    this.renderSession();
    await this.getMyCare();
    await this.loadRegistry();
    this.startPolling();
    return {ok: true, patient: result.patient};
  }

  /**
   * Load or clear the demo data at every CareRelay organisation, all at once, showing
   * each one's result; then read the patient's care again when signed in.
   *
   * :param action: "load" or "clear".
   * :return: A promise of {ok, done, failed}: the organisations' names.
   */
  async demoData(action) {
    const message = this.el("demo-message");
    const box = this.el("demo-progress");
    const buttons = ["demo-load", "demo-clear", "demo-clear-yes"].map((id) => this.el(id));
    buttons.forEach((button) => (button.disabled = true));
    this.el("demo-confirm").hidden = true;
    const rows = new Map(HubData.SITES.map((site) => [site.key, HubPage.make("li", `${site.name}: working…`, "demo-row")]));
    box.replaceChildren(...rows.values());
    box.hidden = false;
    message.textContent = action === "load" ? "Loading the demo data at all ten organisations…" : "Clearing the demo data at all ten organisations…";
    const fetchFn = this.api.fetchFn || fetch;
    const results = await Promise.all(HubData.SITES.map(async (site) => {
      const result = await HubPage.demoCall(fetchFn, site.key, action);
      const row = rows.get(site.key);
      row.textContent = `${site.name}: ${result.ok ? (action === "load" ? "demo data loaded" : "cleared") : `not done (${result.reason})`}`;
      row.className = `demo-row ${result.ok ? "demo-ok" : "demo-failed"}`;
      return {...result, name: site.name};
    }));
    buttons.forEach((button) => (button.disabled = false));
    const done = results.filter((r) => r.ok).map((r) => r.name);
    const failed = results.filter((r) => !r.ok).map((r) => r.name);
    const what = action === "load" ? "Demo data loaded" : "Demo data cleared";
    message.textContent = failed.length
      ? `${what} at ${done.length} of ${results.length} organisations. Not done at ${failed.join(", ")}; try again in a minute.`
      : action === "load"
        ? `${what} at all ${results.length} organisations.${this.api.patient() ? "" : " Sign in as CR-1001 / deployment-supplied password (or CR-1003 / deployment-supplied password, guardian of CR-1004) to see it."}`
        : `${what} at all ${results.length} organisations. CR-1001 / deployment-supplied password is the only account, with no data.`;
    if (this.api.patient()) {
      this.api.forget();
      await this.getMyCare();
      await this.loadRegistry();
    }
    return {ok: failed.length === 0, done, failed};
  }

  /**
   * POST {} to one organisation's demo/load or demo/clear.
   *
   * :param fetchFn: fetch.
   * :param key: The site key.
   * :param action: "load" or "clear".
   * :return: A promise of {ok} or {ok: false, reason}.
   */
  static async demoCall(fetchFn, key, action) {
    try {
      const response = await fetchFn(`${HubData.apiBase(key)}/demo/${action}`, {method: "POST", headers: {"content-type": "application/json"}, body: "{}"});
      const data = await response.json().catch(() => null);
      if (response.ok && data && data.ok) {
        return {ok: true};
      }
      return {ok: false, reason: data && typeof data.reason === "string" ? data.reason : `answered ${response.status}`};
    } catch (error) {
      return {ok: false, reason: "could not be reached"};
    }
  }

  /**
   * Forget the token and what was read.
   */
  signOut() {
    this.uiIn = false;
    this.el("session-note").hidden = true;
    this.stopPolling();
    this.careId.logout();
    this.api.forget();
    this.profileApi.forget();
    this.seenNotes.clear();
    this.lastCare = null;
    this.who = "all";
    this.renderSession();
    this.renderCare(null);
    this.views.render();
  }

  // ---- registry v2: profile, notifications, basket, grants --------------------------------

  /**
   * Read the profile, records, grants, basket, notifications and messages from the
   * registry and show them; announce unread notifications in the chat.
   *
   * :param quiet: True to keep the reads out of the sharing log.
   * :return: The load result.
   */
  async loadRegistry(quiet = false) {
    const subject = this.who === "all" ? null : this.who;
    const result = await this.profileApi.load(subject, quiet);
    this.views.render();
    this.announce(true);
    return result;
  }

  /** Read new notifications every POLL_MS while signed in. */
  startPolling() {
    this.stopPolling();
    if (!this.api.patient()) {
      return;
    }
    this.poller = setInterval(this.poll.bind(this), HubPage.POLL_MS);
    // Under Node (the tests) the timer must not keep the process alive.
    this.poller?.unref?.();
  }

  stopPolling() {
    if (this.poller !== null) {
      clearInterval(this.poller);
      this.poller = null;
    }
  }

  /** One poll: read the notifications, update the badge, announce new ones. */
  async poll() {
    if (!this.api.patient()) {
      this.stopPolling();
      this.lapsed();
      return;
    }
    // Keep a session that is in use alive: swap the token for a fresh one when under 4 hours remain (it lasts 8).
    if (this.careId.secondsLeft() < 4 * 3600) {
      await this.careId.renew();
    }
    const before = this.profileApi.notes ? this.profileApi.notes.notifications.map((n) => n.id).join() : "";
    const notes = await this.profileApi.pollNotifications();
    if (!notes) {
      return;
    }
    this.views.renderNotifications();
    if (notes.notifications.map((n) => n.id).join() !== before) {
      // Something new arrived: the basket, records or grants may have changed too.
      await this.profileApi.load(this.profileApi.subject, true);
      this.views.render();
    }
    this.announce(false);
  }

  /**
   * Show unread notifications not shown yet as assistant messages in the chat.
   *
   * :param first: True at sign-in: show at most GREET_NOTES.
   */
  announce(first) {
    const notes = this.profileApi.notes;
    if (!notes) {
      return;
    }
    const fresh = notes.notifications.filter((n) => !n.read && !this.seenNotes.has(n.id)).reverse();
    for (const note of notes.notifications) {
      this.seenNotes.add(note.id);
    }
    for (const note of first ? fresh.slice(-HubPage.GREET_NOTES) : fresh) {
      const text = `${note.title}${note.body ? ` ${note.body}` : ""}`;
      try {
        this.onNotify?.(text, note);
      } catch (error) {
        // The badge on the Notifications tab still shows it.
      }
    }
  }

  /**
   * Run a ProfileApi operation, then show the result on the page.
   *
   * :param method: The ProfileApi method.
   * :param args: Its arguments.
   * :return: Its result.
   */
  async profileAct(method, args) {
    const result = await this.profileApi[method](args || {});
    this.views.render();
    if (result.ok && result.done) {
      this.el("care-status").textContent = `Done: ${result.done}.`;
    }
    return result;
  }

  /** Read the patient's registry profile (website_get_profile). */
  getProfile(args) {
    return this.profileAct("getProfile", args);
  }

  /** Add or change a self-reported profile item (website_update_profile_item). */
  updateProfileItem(args) {
    return this.profileAct("updateProfileItem", args);
  }

  /** Read the notifications (website_list_notifications). */
  listNotifications(args) {
    return this.profileAct("listNotifications", args);
  }

  /** Read the claim basket (website_get_basket). */
  getBasket(args) {
    return this.profileAct("getBasket", args);
  }

  /** Include or exclude a basket item, or choose its documents (website_set_basket_item). */
  setBasketItem(args) {
    return this.profileAct("setBasketItem", args);
  }

  /** Send the ticked basket items to the insurer (website_send_claim). */
  sendClaim(args) {
    return this.profileAct("sendClaim", args);
  }

  /** List record copies (website_list_record_copies). */
  listRecordCopies(args) {
    return this.profileAct("listRecordCopies", args);
  }

  /** Approve, decline or revoke a share grant (website_respond_to_grant). */
  respondToGrant(args) {
    return this.profileAct("respondToGrant", args);
  }

  /**
   * Read the patient's care from every provider and show it.
   *
   * :return: The summary from CareApi.getMyCare.
   */
  async getMyCare() {
    const status = this.el("care-status");
    if (!this.api.patient()) {
      if (this.uiIn) {
        // A lapsed token: keep what is on the page and ask again, quietly.
        this.lapsed();
      } else {
        this.renderSession();
        this.renderCare(null);
      }
      return this.api.getMyCare();
    }
    status.textContent = "Reading your records from each organisation…";
    const care = await this.api.getMyCare();
    this.lastCare = care;
    this.renderCare(care);
    return care;
  }

  /**
   * Put a question in the assistant's chat, as if the patient typed it, and show the Ask tab.
   * site.js sends it when the assistant has its key; otherwise it waits in the input.
   *
   * :param text: The question.
   */
  askAssistant(text) {
    if (this.sendToAssistant) {
      this.sendToAssistant(text);
    } else {
      this.show("assistant");
    }
  }

  /**
   * Go to the claim basket with one completed visit's bills ticked and marked.
   *
   * :param visit: A visit from Visits.build that is ready for the insurer.
   */
  openBasketForVisit(visit) {
    return this.visitViews.openBasket(visit);
  }

  /**
   * Run one of CareApi's sending operations, then refresh the dashboard on success.
   *
   * :param method: The CareApi method name.
   * :param args: Its arguments.
   * :return: Its receipt.
   */
  async act(method, args) {
    const receipt = await this.api[method](args);
    if (receipt.ok) {
      await this.getMyCare();
      this.el("care-status").textContent = `Done: ${receipt.done}.`;
    }
    return receipt;
  }

  // ---- care v2: find care, slot chips, share card ------------------------------------

  /** website_find_providers */
  async findProviders(args) {
    const result = await this.finder.findProviders(args);
    if (result.ok && this.el) {
      this.renderProviders(result);
    }
    return result;
  }

  /** website_find_medicines: three pharmacy options, also shown as a card in Reports. */
  async findMedicines(args) {
    const result = await this.medicines.find(args);
    if (result.ok && this.el && this.el("med-finder")) {
      this.renderMedicines(this.medicines.last);
    }
    return result;
  }

  /** The medicine finder card: the three options, then each shop's answer per item. */
  renderMedicines(r) {
    const card = this.el("med-finder");
    const km = (x) => (x === null || x === undefined ? "" : ` · ${x} km`);
    const nodes = [HubPage.make("h3", `Where to get: ${r.items.join(", ")}`), HubPage.make("p", `From ${r.source}; distances from ${r.distanceFrom}.`, "hint")];
    const list = HubPage.make("ol", "", "med-options");
    const option = (label, text) => {
      const li = HubPage.make("li");
      li.append(HubPage.make("strong", `${label}: `), HubPage.make("span", text));
      list.append(li);
    };
    const whole = (o) => (o ? `${o.shop}${km(o.km)} · ${o.total}` : "no shop has every item");
    option("Nearest with everything", whole(r.nearestWithAll));
    option("Nearest combination", r.nearestCombination ? r.nearestCombination.map((p) => `${p.shop}${km(p.km)}: ${p.items.join(", ")}`).join("; ") : "the items are not all in stock nearby");
    option("Farther shop with everything", whole(r.fartherWithAll));
    nodes.push(list);
    for (const shop of r.shops) {
      const p = HubPage.make("p", `${shop.name}${km(shop.km)}: ${shop.items.map((i) => `${i.name} ${i.inStock ? `✓ ${i.price}${i.band === "low" ? " (low)" : ""}` : `✗${i.alternative ? ` (has ${i.alternative})` : ""}`}`).join(" · ")}`, "item-detail");
      nodes.push(p);
    }
    if (r.missingEverywhere.length) {
      nodes.push(HubPage.make("p", `Not in stock anywhere: ${r.missingEverywhere.join(", ")}.`, "fc-alert"));
    }
    for (const u of r.unavailable) {
      nodes.push(HubPage.make("p", `${u.name}: ${u.reason}`, "hint"));
    }
    card.replaceChildren(...nodes);
    card.hidden = false;
  }

  /** website_list_slots */
  listSlots(args) {
    return this.finder.listSlots(args);
  }

  /** website_book_slot (behind its dialog in site.js) */
  async bookSlot(args) {
    const receipt = await this.finder.bookSlot(args);
    if (receipt.ok) {
      await this.getMyCare();
      this.el("care-status").textContent = `Done: ${receipt.done}. Choose what the doctor may see on the card below.`;
    }
    return receipt;
  }

  /** Wire the Find care form and the share card. */
  mountFinder() {
    this.finder.onShare = (pending) => this.renderShareCard(pending);
    this.finder.onSlots = (result) => {
      this.home.showFind(true);
      this.renderChips(this.el("fc-result"), result.slots, result.note);
    };
    this.el("fc-form").addEventListener("submit", async (event) => {
      event.preventDefault?.();
      await this.findProviders({condition: this.el("fc-condition").value});
    });
    this.el("share-go").addEventListener("click", async () => {
      const ids = (this.shareBoxes || []).filter((box) => box.checked).map((box) => Number(box.value));
      const who = this.finder.pending && this.finder.pending.provider === "lab" ? "The lab" : "The clinic";
      const result = await this.finder.share(ids);
      this.el("share-message").textContent = result.ok
        ? `Shared. ${who} can read the ticked items for this appointment (share ${result.grantCode}); you can stop sharing under Sharing in My records.`
        : result.reason;
      if (result.ok || result.grantCode) {
        this.el("share-go").disabled = true;
        this.loadRegistry?.();
      }
    });
    this.el("share-skip").addEventListener("click", () => {
      this.finder.skip();
      this.el("share-card").hidden = true;
    });
  }

  /** Show who treats the condition, nearest first, each clinician with a "free times" button. */
  renderProviders(result) {
    this.home.showFind(true);
    const box = this.el("fc-result");
    const nodes = result.distanceNote ? [HubPage.make("p", result.distanceNote, "hint")] : [];
    for (const provider of result.providers) {
      const card = HubPage.make("article", "", "card fc-provider");
      const where = provider.distanceKm === null || provider.distanceKm === undefined ? "" : ` · ${provider.distanceKm} km from ${result.distanceFrom}`;
      card.append(HubPage.make("h3", `${provider.name}${where}`));
      if (provider.note) {
        card.append(HubPage.make("p", provider.note, provider.emergency ? "fc-alert" : "hint"));
      }
      if (provider.unavailable) {
        card.append(HubPage.make("p", provider.unavailable, "hint"));
      }
      for (const speciality of provider.specialities || []) {
        card.append(HubPage.make("h4", `${speciality.name} · ${speciality.price}`));
        for (const doctor of speciality.doctors) {
          const row = HubPage.make("div", "", "fc-doctor");
          row.append(HubPage.make("p", `${doctor.name} · speaks ${doctor.languages}`));
          const chips = HubPage.make("div");
          row.append(HubPage.button("Earliest free times", async () => {
            const slots = await this.finder.listSlots({provider: provider.provider, doctorId: doctor.doctorId});
            this.renderChips(chips, slots.ok ? slots.slots : [], slots.ok ? "" : slots.reason);
          }, "quiet"));
          const other = HubPage.make("label", "Other date ", "fc-other");
          const date = HubPage.make("input");
          date.type = "date";
          date.addEventListener("change", async () => {
            const slots = await this.finder.listSlots({provider: provider.provider, doctorId: doctor.doctorId, date: date.value});
            this.renderChips(chips, slots.ok ? slots.slots : [], slots.ok ? "" : slots.reason);
          });
          other.append(date);
          row.append(other, chips);
          card.append(row);
        }
      }
      nodes.push(card);
    }
    if (result.notSearched) {
      nodes.push(HubPage.make("p", result.notSearched, "hint"));
    }
    box.replaceChildren(...nodes);
  }

  /** Free times as date/time chips; a chip books through the same confirmation dialog. */
  renderChips(box, slots, note = "") {
    const list = HubPage.make("ul", "", "slot-chips");
    for (const slot of slots) {
      const item = HubPage.make("li");
      const chip = HubPage.button(`${slot.date.slice(5)} ${slot.time} · ${slot.doctor}`, () => this.runFlow("book_slot", {slotId: slot.slotId}, chip), "quiet");
      item.append(chip);
      list.append(item);
    }
    const nodes = note ? [HubPage.make("p", note, "hint")] : [];
    box.replaceChildren(...nodes, slots.length ? list : HubPage.make("p", "No free times.", "hint"));
  }

  /** The share card after a booking: profile items, the clinic's usual needs pre-ticked. */
  renderShareCard(pending) {
    const a = pending.appointment;
    this.el("share-intro").textContent = pending.provider === "lab"
      ? `Booked ${a.date} ${a.time} at Clearpath Diagnostics (${a.code}): ${(a.tests || []).map((t) => t.name).join(", ")}. The lab usually wants the ticked items (medicines can change results). Untick anything you do not want to share. Nothing is shared until you press Share.`
      : `Booked ${a.date} ${a.time} with ${a.doctor} (${a.code}). ${a.specialityName ? `For ${a.specialityName} the doctor usually wants` : "The doctor usually wants"} the ticked items. Untick anything you do not want to share. Nothing is shared until you press Share.`;
    this.shareBoxes = [];
    const items = pending.items.map((item) => {
      const li = HubPage.make("li");
      const label = HubPage.make("label");
      const box = HubPage.make("input");
      box.type = "checkbox";
      box.value = String(item.id);
      box.checked = item.ticked;
      this.shareBoxes.push(box);
      label.append(box, HubPage.make("span", `${item.label} (${item.kind})`));
      li.append(label);
      return li;
    });
    this.el("share-items").replaceChildren(...(items.length ? items : [HubPage.make("li", "Your profile has no items yet. Add allergies, conditions and medicines in My records.", "hint")]));
    this.el("share-message").textContent = "";
    this.el("share-go").disabled = !items.length;
    this.el("share-card").hidden = false;
  }

  /** Send a clinic prescription to a pharmacy. */
  sendPrescription(args) {
    return this.act("sendPrescription", args);
  }

  /** Reserve a prescription at a pharmacy. */
  reserveAtPharmacy(args) {
    return this.act("reserveAtPharmacy", args);
  }

  /** Ask the insurer for pre-approval. */
  requestPreApproval(args) {
    return this.act("requestPreApproval", args);
  }

  // ---- rendering --------------------------------------------------------------------

  /**
   * :param tag: A tag name.
   * :param text: Its text.
   * :param className: An optional class.
   * :return: The new element.
   */
  static make(tag, text = "", className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) {
      element.className = className;
    }
    return element;
  }

  /**
   * Show the sign-in card or the app. Signed out, only the sign-in card shows: no tabs, no views
   * and no assistant. A lapsed token (the page still shows a person) changes nothing here.
   */
  renderSession() {
    const patient = this.api.patient();
    if (!patient && this.uiIn) {
      this.lapsed();
      return;
    }
    this.uiIn = Boolean(patient);
    this.el("signin").hidden = Boolean(patient);
    this.el("signed-in").hidden = !patient;
    this.el("signed-in-name").textContent = patient ? `${patient.name} (${patient.id})` : "";
    this.el("rail").hidden = !patient;
    this.el("app-tabs").hidden = !patient;
    this.el("agent-app").hidden = !patient;
    if (patient) {
      this.show(this.current || "home");
    } else {
      for (const view of HubPage.VIEWS) {
        this.el(view).hidden = true;
      }
    }
  }

  /**
   * Show the status line under the header, and draw the views that read the care summary.
   *
   * :param care: The summary, or null when signed out.
   */
  renderCare(care) {
    const status = this.el("care-status");
    this.renderViews(care && care.ok ? care : null);
    if (!care || !care.ok) {
      status.textContent = care && care.reason ? care.reason : "";
      return;
    }
    const missing = care.unavailable.length ? ` Could not read: ${care.unavailable.map((u) => u.organisation).join(", ")}.` : "";
    status.textContent = `Up to date for ${care.patient.name}${care.dependants.length ? ` and dependant ${care.dependants.join(", ")}` : ""}.${missing}`;
  }

  // ---- app shell ----------------------------------------------------------------------

  /**
   * Show one view and mark its tab.
   *
   * :param name: One of VIEWS (an old tab name opens the tab that holds it now).
   */
  show(name) {
    // Signed out, nothing shows (the login gate) and the choice is not kept.
    if (!this.uiIn) {
      return;
    }
    name = HubPage.VIEWS.includes(name) ? name : (HubPage.ALIASES[name] || "home");
    this.current = name;
    if (name === "today" || name === "home") {
      // Pick up contacts and questions made since the tab was last drawn.
      this.renderVisits();
    }
    for (const view of HubPage.VIEWS) {
      const on = view === name;
      this.el(view).hidden = !on;
      const tab = this.el(`tab-${view}`);
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    try {
      if (typeof history !== "undefined" && typeof location !== "undefined") {
        history.replaceState(null, "", `#${name}`);
      }
    } catch (error) {
      // The view still shows.
    }
  }

  /**
   * Go to My records with the Sharing section open (a sharing request is waiting, or the
   * patient wants to see or stop what a provider can read).
   */
  openSharing() {
    this.show("profile");
    const fold = this.el("sharing-fold");
    fold.open = true;
    fold.scrollIntoView?.({block: "start"});
  }

  /**
   * :param key: A localStorage key.
   * :return: Its value, or null when storage is unavailable.
   */
  static stored(key) {
    try {
      return globalThis.localStorage ? globalThis.localStorage.getItem(key) : null;
    } catch (error) {
      return null;
    }
  }

  /**
   * :param theme: "light", "dark" or null for the system's choice.
   */
  applyTheme(theme) {
    const root = document.documentElement;
    if (root && (theme === "light" || theme === "dark")) {
      root.dataset.theme = theme;
    }
  }

  /** Switch between light and dark and remember it in this browser. */
  toggleTheme() {
    const root = document.documentElement;
    if (!root) {
      return;
    }
    const dark = root.dataset.theme
      ? root.dataset.theme === "dark"
      : Boolean(globalThis.matchMedia && globalThis.matchMedia("(prefers-color-scheme: dark)").matches);
    const next = dark ? "light" : "dark";
    this.applyTheme(next);
    try {
      globalThis.localStorage?.setItem("carerelay.hub.theme", next);
    } catch (error) {
      // Only this visit keeps the theme.
    }
  }

  /**
   * Choose whose care to show.
   *
   * :param who: "all" or a patient ID.
   */
  setWho(who) {
    this.who = who;
    this.renderViews(this.lastCare && this.lastCare.ok ? this.lastCare : null);
    if (this.api.patient() && this.profileApi.subject !== (who === "all" ? this.api.patient().id : who)) {
      this.loadRegistry(true);
    }
  }

  /**
   * :param item: Anything with a patient field.
   * :return: True when the chosen person's care includes it.
   */
  mine(item) {
    return this.who === "all" || !item.patient || item.patient === this.who;
  }

  /**
   * :param care: The summary.
   * :param id: A patient ID.
   * :return: A short name for that person.
   */
  static personName(care, id) {
    return id === care.patient.id ? care.patient.name.split(" ")[0] : id;
  }

  /**
   * Render every view that reads the care summary.
   *
   * :param care: The summary, or null when signed out.
   */
  renderViews(care) {
    const patient = this.api.patient();
    const hour = new Date().getHours();
    const part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    this.el("greeting").textContent = patient ? `${part}, ${patient.name.split(" ")[0]}.` : "Hello there.";
    this.renderSwitch(care);
    this.renderVisits(care);
    this.renderSpend(care);
    this.renderFamily(care);
  }

  /**
   * Show the Visits tab and Home (the next step follows the visits).
   *
   * :param care: The summary, null when signed out, or undefined for the one read last.
   */
  renderVisits(care = undefined) {
    const source = care === undefined ? (this.lastCare && this.lastCare.ok ? this.lastCare : null) : care;
    this.visitViews.render(source);
    this.home.render(source);
  }

  /** The family switcher chips. */
  renderSwitch(care) {
    const box = this.el("family-switch");
    box.hidden = !care || !care.dependants.length;
    if (box.hidden) {
      box.replaceChildren();
      return;
    }
    const people = [["all", "Everyone"], [care.patient.id, "Me"], ...care.dependants.map((id) => [id, id])];
    box.replaceChildren(...people.map(([id, label]) => {
      const chip = HubPage.make("button", label, "chip");
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(this.who === id));
      chip.addEventListener("click", this.setWho.bind(this, id));
      return chip;
    }));
  }

  /**
   * :param text: A date such as "2026-11-24 10:30" or "Tue, Nov 24, 2026 10:30".
   * :return: Milliseconds, or NaN.
   */
  static time(text) {
    const iso = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}:\d{2}))?/.exec(String(text || ""));
    if (iso) {
      return Date.parse(`${iso[1]}T${iso[2] || "00:00"}:00`);
    }
    return Date.parse(String(text || "").replace(/^[A-Za-z]{3},\s*/, ""));
  }

  /**
   * :param text: Money such as "€1,210.50".
   * :return: The number, or 0.
   */
  static money(text) {
    const value = Number(String(text || "").replace(/[^\d.-]/g, ""));
    return Number.isFinite(value) ? value : 0;
  }

  /**
   * :param key: A site key.
   * :return: A small organisation badge.
   */
  static badge(key) {
    const tag = HubPage.make("span", HubData.nameOf(key), `org org-${String(key).replace(/^pharmacy-.*/, "pharmacy")}`);
    return tag;
  }

  /**
   * :param name: An organisation name.
   * :return: Its site key, or null.
   */
  static keyOf(name) {
    return HubData.CARE_PROVIDERS.concat(["insurer"]).find((key) => HubData.nameOf(key) === name) || null;
  }

  /**
   * Run one irreversible action through site.js's confirmation dialog.
   *
   * :param action: The action name, such as send_prescription.
   * :param args: Its arguments.
   * :param button: The button pressed, disabled while it runs.
   */
  async runFlow(action, args, button) {
    const status = this.el("care-status");
    if (!this.confirmFlow) {
      status.textContent = "Confirmation could not load on this page. Reload and try again.";
      return;
    }
    button.disabled = true;
    try {
      const result = await this.confirmFlow(action, args);
      if (!result.ok) {
        status.textContent = result.reason;
      }
    } finally {
      button.disabled = false;
    }
  }

  /**
   * :param label: The button's words.
   * :param handler: Its click handler.
   * :param className: An optional class.
   * :return: The button.
   */
  static button(label, handler, className = "") {
    const button = HubPage.make("button", label, className);
    button.type = "button";
    button.addEventListener("click", handler);
    return button;
  }

  /** The spending summary under Claims. */
  renderSpend(care) {
    const box = this.el("spend");
    if (!care) {
      box.replaceChildren(HubPage.make("p", "Your claims and deductible show here after you sign in.", "empty"));
      return;
    }
    const claims = care.insurer.claims.filter((c) => this.mine(c));
    const sample = claims.map((c) => String(c.youPay || "")).concat(care.insurer.coverage.filter(Boolean).map((c) => String(c.deductibleLeft || ""))).find((t) => /\d/.test(t)) || "";
    const symbol = (/^[^\d-]+/.exec(sample) || [""])[0];
    const fmt = (n) => `${symbol}${n.toLocaleString("en-GB", {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
    const insurer = claims.reduce((sum, c) => sum + HubPage.money(c.insurerPays), 0);
    const you = claims.reduce((sum, c) => sum + HubPage.money(c.youPay), 0);
    const total = insurer + you;
    const split = HubPage.make("div", "", "spend-split");
    const insurerBox = HubPage.make("div", "", "spend-figure spend-insurer");
    insurerBox.append(HubPage.make("span", "Insurer paid"), HubPage.make("strong", fmt(insurer)));
    const youBox = HubPage.make("div", "", "spend-figure spend-you");
    youBox.append(HubPage.make("span", "You paid"), HubPage.make("strong", fmt(you)));
    split.append(insurerBox, youBox);
    const bar = HubPage.make("div", "", "bar bar-split");
    bar.setAttribute("style", `--p:${total ? Math.round(insurer / total * 100) : 0}%`);
    bar.setAttribute("aria-hidden", "true");
    const parts = [split, bar, HubPage.make("p", `${claims.length} ${claims.length === 1 ? "claim" : "claims"} so far.`, "hint")];
    for (const plan of care.insurer.coverage.filter((c) => c && this.mine(c))) {
      const totalDeductible = HubPage.money(plan.deductible);
      const left = HubPage.money(plan.deductibleLeft);
      const used = plan.deductibleUsed !== undefined ? HubPage.money(plan.deductibleUsed) : Math.max(0, totalDeductible - left);
      const pct = totalDeductible ? Math.min(100, Math.round(used / totalDeductible * 100)) : (left === 0 ? 100 : 0);
      const row = HubPage.make("div", "", "deductible");
      row.append(HubPage.make("p", `${plan.plan} · ${HubPage.personName(care, plan.patient)}: deductible ${plan.deductibleLeft} left${totalDeductible ? ` of ${plan.deductible}` : ""}`));
      const meter = HubPage.make("div", "", "bar bar-progress");
      meter.setAttribute("role", "progressbar");
      meter.setAttribute("aria-label", `Deductible met for ${plan.patient}`);
      meter.setAttribute("aria-valuemin", "0");
      meter.setAttribute("aria-valuemax", "100");
      meter.setAttribute("aria-valuenow", String(pct));
      meter.setAttribute("style", `--p:${pct}%`);
      row.append(meter);
      parts.push(row);
    }
    const rows = [...claims, ...care.insurer.preApprovals.filter((p) => this.mine(p)).map((p) => ({...p, preApproval: true}))];
    if (rows.length) {
      const list = HubPage.make("ul", "", "claim-rows");
      for (const c of rows) {
        const row = HubPage.make("li");
        row.append(HubPage.make("strong", c.preApproval ? `Pre-approval ${c.id} · ${c.service}` : `${c.code} · ${c.provider}`),
          HubPage.make("span", c.preApproval ? `${c.provider} · asked ${c.requested}` : `${c.date} · insurer ${c.insurerPays}, you ${c.youPay}`, "care-detail"),
          HubPage.make("span", c.status, `pill pill-${String(c.status).replace(/[^a-z]/gi, "-").toLowerCase()}`));
        const service = c.preApproval ? "" : String(c.services).split(/,\s*/).find((code) => HubData.SERVICE_CODES.includes(code));
        const provider = HubPage.keyOf(c.provider);
        const open = care.insurer.preApprovals.some((p) => p.service === service && p.patient === c.patient && p.status === "pending");
        if (!c.preApproval && /pre-?approval/i.test(c.status || "") && service && provider && !open) {
          const ask = HubPage.button("Ask for pre-approval", () => this.runFlow("request_pre_approval", {serviceCode: service, provider: provider, patientId: c.patient}, ask), "quiet small");
          row.append(ask);
        }
        list.append(row);
      }
      parts.push(list);
    }
    box.replaceChildren(...parts);
  }

  /**
   * :param care: The summary.
   * :return: Every event across organisations, newest first, undated last.
   */
  events(care) {
    const events = [];
    const add = (org, kind, when, title, detail, status, patient) => {
      events.push({org, kind, when, at: HubPage.time(when), title, detail, status, patient});
    };
    for (const a of care.hospital.appointments) {
      add("hospital", "Visit", a.when, `${a.department} · ${a.specialist}`, a.where, a.status, a.patient);
    }
    for (const v of care.clinic.visits) {
      add("clinic", "Visit", v.when, `${v.reason} · ${v.doctor}`, v.type, v.status, v.patient);
    }
    for (const r of care.clinic.prescriptions) {
      add("clinic", "Prescription", r.issued, `Prescription ${r.code}`, `${r.medicines}${r.sentTo ? ` · sent to ${r.sentTo}` : ""}`, r.status, r.patient);
    }
    for (const p of care.pharmacies) {
      for (const r of p.prescriptions) {
        const issued = care.clinic.prescriptions.find((c) => c.code === r.rxCode);
        add(p.pharmacy, "Dispensing", issued ? issued.issued : "", `${r.rxCode} at ${p.name}`, r.medicines, r.collection ? "reserved" : r.status, r.patient);
      }
    }
    for (const o of care.lab.orders) {
      for (const b of o.bookings) {
        add("lab", "Lab visit", b.when, `${o.tests.map((t) => t.name).join(", ")}`, b.where, b.status, o.patient);
      }
    }
    for (const r of care.lab.reports) {
      add("lab", "Lab result", r.released, r.test, r.summary, r.flags.length ? "flagged" : "in range", r.patient);
    }
    for (const c of care.insurer.claims) {
      add("insurer", "Claim", c.date, `${c.code} · ${c.provider}`, `${c.services} · insurer ${c.insurerPays}, you ${c.youPay}`, c.status, c.patient);
    }
    for (const p of care.insurer.preApprovals) {
      add("insurer", "Pre-approval", p.requested, `${p.id} · ${p.service}`, p.provider, p.status, p.patient);
    }
    return events.sort((a, b) => (Number.isNaN(b.at) ? -Infinity : b.at) - (Number.isNaN(a.at) ? -Infinity : a.at));
  }

  /** The Family view's people. */
  renderFamily(care) {
    const box = this.el("family-cards");
    if (!care) {
      box.replaceChildren(HubPage.make("p", "Sign in to see your family.", "empty"));
      return;
    }
    const events = this.events(care);
    const people = [care.patient.id, ...care.dependants];
    box.replaceChildren(...people.map((id) => {
      const card = HubPage.make("article", "", "person");
      const own = events.filter((e) => e.patient === id);
      const plan = care.insurer.coverage.find((c) => c && c.patient === id);
      const name = id === care.patient.id ? `${care.patient.name}` : id;
      card.append(
        HubPage.make("span", name.slice(0, 1), "avatar"),
        HubPage.make("h3", name),
        HubPage.make("p", `${id === care.patient.id ? "You" : "Dependant"} · ${id}${plan ? ` · ${plan.plan}` : ""}`, "hint"),
        HubPage.make("p", `${own.length} ${own.length === 1 ? "record" : "records"} across ${new Set(own.map((e) => HubData.nameOf(e.org))).size} organisations`),
      );
      const pick = HubPage.button(this.who === id ? "Showing only them" : "Show only their care", () => {
        this.setWho(id);
        this.show("today");
      }, this.who === id ? "" : "quiet");
      pick.setAttribute("aria-pressed", String(this.who === id));
      card.append(pick);
      return card;
    }));
  }

  /**
   * Show the sharing log, newest first.
   */
  renderLog() {
    const entries = this.log.entries().reverse();
    const list = this.el("log-list");
    this.el("log-empty").hidden = entries.length > 0;
    list.replaceChildren(...entries.map((entry) => {
      const row = HubPage.make("li", "", `log-${entry.kind}`);
      const time = new Date(entry.time);
      row.append(
        HubPage.make("time", Number.isNaN(time.getTime()) ? entry.time : time.toLocaleTimeString()),
        HubPage.make("span", entry.kind === "partner" ? "Assistant contact" : "Private data", "log-kind"),
        HubPage.make("strong", entry.org),
        HubPage.make("span", entry.outcome, `pill pill-${entry.outcome}`),
        HubPage.make("span", entry.detail, "log-detail"),
      );
      return row;
    }));
  }
}

/**
 * Holds the one page object the page, site.js and the actions share.
 */
export class Hub {
  /** The page object. */
  static page = new HubPage();
}

Hub.page.mount();
