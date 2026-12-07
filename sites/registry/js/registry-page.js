import { KeyTools } from "./key-tools.js";
import { RegistryData } from "./registry-data.js";
import { RegistryRules } from "./registry-rules.js";

/**
 * Connects index.html to the registry store and the registry's rules.
 *
 * The page's directory filter and its "Check a site" form call the same operations the
 * assistant calls: getState, findProviders and verifyOrigin. All are async, because the
 * store may read the registry's own server, and none changes the page: the form and
 * filter handlers render their results. An operation returns {ok: false, reason, field}
 * when it refuses, and never moves focus.
 */
export class RegistryPage {
  /** The page elements that show the registry's facts, by fact name. */
  static FACT_IDS = {
    demo: "demo-note",
    role: "fact-role",
    address: "fact-address",
    phone: "fact-phone",
    hours: "fact-hours",
    listing: "fact-listing",
    privacy: "fact-privacy",
  };

  /**
   * Create the page controller.
   *
   * :param doc: The page's document.
   * :param store: The registry store.
   */
  constructor(doc, store) {
    this.doc = doc;
    this.store = store;
    // The directory filter the page shows, set only by the page's own controls.
    this.filter = {type: "any", name: ""};
    // The latest "Check a site" answer on this page.
    this.latestCheck = null;
    // The type filter buttons, by type.
    this.typeButtons = new Map();
    // Every listing with its key, by site key, and key fingerprints by kid; set by loadKeys.
    this.keyed = new Map();
    this.fingerprints = new Map();
    this.keysLoaded = null;
  }

  /**
   * Fill the facts and the filter, show the directory and the changelog, and connect the
   * page's controls.
   *
   * :return: A promise that settles once the directory shows the listings.
   */
  start() {
    for (const [name, id] of Object.entries(RegistryPage.FACT_IDS)) {
      this.byId(id).textContent = RegistryData.FACTS[name];
    }
    const types = this.byId("dir-types");
    for (const type of ["any", ...Object.keys(RegistryData.TYPES)]) {
      const button = this.element("button", type === "any" ? "All" : RegistryData.TYPES[type], "chip");
      button.setAttribute("type", "button");
      button.setAttribute("aria-pressed", String(type === "any"));
      button.addEventListener("click", this.onType.bind(this, type));
      this.typeButtons.set(type, button);
      types.append(button);
    }
    this.byId("dir-name").addEventListener("input", this.onName.bind(this));
    this.byId("dir-form").addEventListener("submit", this.onName.bind(this));
    this.byId("check-form").addEventListener("submit", this.onCheck.bind(this));
    this.byId("jws-form").addEventListener("submit", this.onVerifyJws.bind(this));
    return Promise.all([this.renderDirectory(), this.renderChangelog(), this.renderKeyed()]);
  }

  /**
   * Read the listings with their public keys once, and fingerprint each key in the
   * browser. A key that cannot be fingerprinted (or a missing crypto.subtle) leaves no
   * fingerprint; the rest of the page still works.
   *
   * :return: A promise that settles once keyed and fingerprints are filled.
   */
  loadKeys() {
    if (!this.keysLoaded) {
      this.keysLoaded = (async () => {
        for (const listing of await this.store.listings()) {
          this.keyed.set(listing.key, listing);
          try {
            const print = await KeyTools.fingerprint(listing.publicJwk);
            if (print) {
              this.fingerprints.set(listing.kid, print);
            }
          } catch (error) {
            // No Web Crypto here: show the key id only.
          }
        }
      })();
    }
    return this.keysLoaded;
  }

  /**
   * Show the register's statistics and fill the "Signed by" choices.
   *
   * :return: A promise that settles once both show.
   */
  async renderKeyed() {
    await this.loadKeys();
    const listings = [...this.keyed.values()];
    const stats = [
      ["Entries", listings.length],
      ["Verified", listings.filter((l) => l.status === "verified").length],
      ["Suspended", listings.filter((l) => l.status === "suspended").length],
    ];
    for (const [type, label] of Object.entries(RegistryData.TYPES)) {
      const count = listings.filter((l) => l.type === type).length;
      if (count) {
        stats.push([label, count]);
      }
    }
    this.byId("stat-list").replaceChildren(...stats.map(([label, count]) => {
      const item = this.element("div", "", "stat");
      item.append(this.element("dt", label), this.element("dd", String(count)));
      return item;
    }));
    const select = this.byId("jws-provider");
    const signers = listings.filter((l) => l.publicJwk);
    select.replaceChildren(...signers.map((listing) => {
      const option = this.element("option", `${listing.name} (${listing.kid})`);
      option.value = listing.key;
      return option;
    }));
    const usable = signers.length > 0;
    for (const id of ["jws-provider", "jws-input", "jws-submit"]) {
      this.byId(id).disabled = !usable;
    }
    this.byId("jws-error").textContent = usable ? "" : "Provider keys come from the live register, which could not be reached, so messages cannot be checked here right now.";
  }

  /**
   * Describe the registry without a page, as the bridge needs.
   *
   * :param listings: Every listing.
   * :param changelog: The changelog, oldest first.
   * :param dataSource: Where the data comes from.
   * :return: The registry's facts, pages, providers, counts, scopes and changelog.
   */
  static stateOf(listings, changelog, dataSource) {
    return {
      dataSource: dataSource,
      registry: {name: "Alderbrook Care Registry", origin: RegistryData.ISSUER, ...RegistryData.FACTS},
      pages: RegistryData.PAGES,
      providerTypes: RegistryData.TYPES,
      counts: RegistryRules.counts(listings),
      providers: listings.map(RegistryRules.summary),
      careId: {
        what: "CareID is the patient sign-in the providers trust. A patient signs in on the registry's CareID page or in the patient hub, and gets a short-lived signed token that stays in their own browser.",
        tokenMinutes: RegistryData.TOKEN_SECONDS / 60,
        scopes: RegistryData.SCOPES,
        publicKeys: `${RegistryData.ISSUER}/.well-known/jwks.json`,
        demoAccounts: "Four demo patient accounts are shown on the CareID page.",
      },
      changelog: changelog,
    };
  }

  /**
   * Read the page's state: the registry, and what the page itself shows.
   *
   * :return: A promise of plain JSON data.
   */
  async getState() {
    const [listings, changelog] = await Promise.all([this.store.listings(), this.store.changelog()]);
    return {
      ...RegistryPage.stateOf(listings, changelog, this.store.dataSource),
      directoryFilterOnPage: {...this.filter},
      latestCheckOnThisPage: this.latestCheck ? structuredClone(this.latestCheck) : null,
    };
  }

  /**
   * Search the directory. Changes nothing.
   *
   * :param listings: Every listing.
   * :param args: type, name and status.
   * :param dataSource: Where the data comes from.
   * :return: The answer without keys, or a refusal.
   */
  static findOf(listings, args, dataSource) {
    const found = RegistryRules.find(listings, args);
    return found.ok ? {...found, providers: found.providers.map(RegistryRules.summary), dataSource: dataSource} : found;
  }

  /**
   * Check one site. Changes nothing.
   *
   * :param listings: Every listing.
   * :param args: origin.
   * :param dataSource: Where the data comes from.
   * :return: The answer without keys, or a refusal.
   */
  static verifyOf(listings, args, dataSource) {
    const checked = RegistryRules.verify(listings, args.origin);
    if (!checked.ok) {
      return checked;
    }
    return {...checked, provider: checked.provider ? RegistryRules.summary(checked.provider) : null, dataSource: dataSource};
  }

  /**
   * Search the directory. Changes nothing, not even the page's filter.
   *
   * :param args: type, name and status.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async findProviders(args) {
    return RegistryPage.findOf(await this.store.listings(), args, this.store.dataSource);
  }

  /**
   * Check whether an address belongs to a verified provider. Changes nothing.
   *
   * :param args: origin.
   * :return: A promise of the answer, or of {ok: false, reason, field}.
   */
  async verifyOrigin(args) {
    return RegistryPage.verifyOf(await this.store.listings(), args, this.store.dataSource);
  }

  /**
   * Show the directory for the page's filter.
   *
   * :return: A promise that settles once the list shows.
   */
  async renderDirectory() {
    await this.loadKeys();
    const found = await this.findProviders({type: this.filter.type, name: this.filter.name});
    const note = this.byId("data-note");
    note.textContent = this.store.notice;
    note.hidden = !this.store.notice;
    for (const [type, button] of this.typeButtons) {
      button.setAttribute("aria-pressed", String(type === this.filter.type));
    }
    if (!found.ok) {
      this.byId("dir-summary").textContent = found.reason;
      this.byId("dir-list").replaceChildren();
      return;
    }
    this.byId("dir-list").replaceChildren(...found.providers.map((provider) => this.card(provider)));
    const all = await this.findProviders({});
    this.byId("dir-summary").textContent = found.count === all.count
      ? `${all.count} listings, ${all.providers.filter((p) => p.status === "verified").length} verified.`
      : `Showing ${found.count} of ${all.count} listings.`;
  }

  /**
   * Make one directory card.
   *
   * :param provider: A listing summary.
   * :return: The card element.
   */
  card(provider) {
    const card = this.element("li", "", `card cert status-${provider.status}`);
    const inner = this.element("div", "", "cert-inner");
    const head = this.element("div", "", "card-head");
    const title = this.element("div", "", "cert-title");
    title.append(this.element("p", `Certificate of registration · ${provider.typeLabel}`, "cert-kind"), this.element("h3", provider.name));
    head.append(title, this.badge(provider));
    const list = this.element("dl", "", "cert-fields");
    const site = this.element("a", provider.origin.replace(/^https:\/\//, ""));
    site.setAttribute("href", provider.origin);
    const print = this.fingerprints.get(provider.kid);
    const rows = [
      ["Licence ID", provider.licenceId],
      ["Type", provider.typeLabel],
      ["Origin", site],
      ["Agent network", provider.networkUrl],
      ["Verified since", provider.verifiedSince],
      ["Key ID", provider.kid],
      ["Key fingerprint", print || "Published in the live register"],
    ];
    for (const [label, value] of rows) {
      const description = this.element("dd");
      if (typeof value === "string") {
        description.textContent = value;
      } else {
        description.append(value);
      }
      if (label === "Key fingerprint") {
        description.className = print ? "fingerprint" : "fingerprint is-missing";
        if (print) {
          description.setAttribute("title", "SHA-256 JWK thumbprint, first 16 bytes");
        }
      }
      list.append(this.element("dt", label), description);
    }
    const seal = this.element("div", "", "seal");
    seal.setAttribute("aria-hidden", "true");
    seal.append(this.element("span", provider.status === "verified" ? "Registered" : "Suspended"));
    inner.append(head, list, seal);
    card.append(inner);
    return card;
  }

  /**
   * Make a listing's status badge.
   *
   * :param provider: A listing summary.
   * :return: The badge element.
   */
  badge(provider) {
    const badge = this.element("span", provider.statusLabel, `badge badge-${provider.status}`);
    return badge;
  }

  /**
   * Show the changelog, newest first.
   *
   * :return: A promise that settles once it shows.
   */
  async renderChangelog() {
    const entries = await this.store.changelog();
    this.byId("changelog-list").replaceChildren(...entries.map((entry, index) => {
      const row = this.element("tr");
      const date = this.element("td");
      const time = this.element("time", entry.date);
      time.setAttribute("datetime", entry.date);
      date.append(time);
      row.append(this.element("td", `No. ${String(index + 1).padStart(3, "0")}`, "entry-no"), date, this.element("td", entry.decision));
      return row;
    }).reverse());
  }

  /**
   * Show a "Check a site" answer.
   *
   * :param result: The answer from verifyOrigin.
   */
  renderCheck(result) {
    const panel = this.byId("check-result");
    const error = this.byId("check-error");
    if (!result.ok) {
      error.textContent = result.reason;
      panel.replaceChildren();
      panel.hidden = true;
      return;
    }
    error.textContent = "";
    const verdict = result.verified ? "Verified provider" : result.provider ? `Listing ${result.provider.status}` : "Unknown site";
    panel.className = `check-result ${result.verified ? "is-verified" : "is-unknown"}`;
    const parts = [this.element("p", verdict, "verdict"), this.element("p", result.answer, "answer")];
    if (result.note) {
      parts.push(this.element("p", result.note, "note"));
    }
    if (result.provider) {
      parts.push(this.element("p", `Signing key ${result.provider.kid} · network ${result.provider.networkUrl}`, "note"));
    }
    panel.replaceChildren(...parts);
    panel.hidden = false;
  }

  /**
   * Handle a type filter button.
   *
   * :param type: The type, or "any".
   * :return: A promise that settles once the directory shows.
   */
  onType(type) {
    this.filter.type = type;
    return this.renderDirectory();
  }

  /**
   * Handle the name filter.
   *
   * :param event: The input or submit event.
   * :return: A promise that settles once the directory shows.
   */
  onName(event) {
    if (event && event.type === "submit") {
      event.preventDefault();
    }
    this.filter.name = String(this.byId("dir-name").value || "").slice(0, RegistryRules.MAX_NAME);
    return this.renderDirectory();
  }

  /**
   * Handle the "Check a site" form.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onCheck(event) {
    event.preventDefault();
    const input = this.byId("check-origin");
    const result = await this.verifyOrigin({origin: String(input.value || "")});
    this.latestCheck = result.ok ? {origin: result.origin, verified: result.verified, answer: result.answer} : null;
    input.setAttribute("aria-invalid", String(!result.ok));
    this.renderCheck(result);
    if (!result.ok) {
      input.focus();
    }
  }

  /**
   * Handle the "Verify a signed message" form. Runs only in the browser; changes nothing.
   *
   * :param event: The submit event.
   * :return: A promise that settles once the answer shows.
   */
  async onVerifyJws(event) {
    event.preventDefault();
    await this.loadKeys();
    const input = this.byId("jws-input");
    const error = this.byId("jws-error");
    const panel = this.byId("jws-result");
    const listing = this.keyed.get(String(this.byId("jws-provider").value || ""));
    let result;
    try {
      result = listing ? await KeyTools.verifyJws(input.value, listing.publicJwk) : {ok: false, reason: "Choose the provider that signed the message."};
    } catch (failure) {
      result = {ok: false, reason: "This browser could not check the signature."};
    }
    input.setAttribute("aria-invalid", String(!result.ok));
    if (!result.ok) {
      error.textContent = result.reason;
      panel.replaceChildren();
      panel.hidden = true;
      input.focus();
      return;
    }
    error.textContent = "";
    panel.className = `check-result ${result.valid ? "is-verified" : "is-unknown"}`;
    const parts = [
      this.element("p", result.valid ? "Signature valid" : "Signature invalid", "verdict"),
      this.element("p", result.valid
        ? `Signed with the registered key of ${listing.name} (${listing.kid}).`
        : `This message was not signed by ${listing.name}'s registered key, or it was changed after signing.`, "answer"),
    ];
    if (!result.kidMatches) {
      parts.push(this.element("p", `The message names key ${result.header.kid}, not ${listing.kid}.`, "note"));
    }
    if (listing.status !== "verified") {
      parts.push(this.element("p", `${listing.name}'s listing is ${listing.status}.`, "note"));
    }
    parts.push(this.element("p", "Decoded payload", "payload-label"));
    parts.push(this.element("pre", typeof result.payload === "string" ? result.payload : JSON.stringify(result.payload, null, 2), "payload"));
    panel.replaceChildren(...parts);
    panel.hidden = false;
  }

  /**
   * Return a page element by id.
   *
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
