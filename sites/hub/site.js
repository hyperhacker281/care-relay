// Mounts the assistant inside the existing page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from assistant-section.html.
// Before each consent card, site.js checks the partner with the Alderbrook Care Registry
// (the verification gate) and notes every contact in the hub's sharing log.
import { DateWords } from "./js/date-words.js";
import { Hub } from "./js/hub-page.js";
import { HubData } from "./js/hub-data.js";

/**
 * Boots the browser runtime in the page's assistant section.
 *
 * It points the runtime at this folder, so the manifest, network and actions load from
 * the same place as the page. Before each irreversible action, it shows its own
 * confirmation dialog, written for the visitor.
 */
export class AssistantMount {
  /**
   * The first chat message once the visitor has a key: what the assistant can do here.
   */
  static GREETING = "Hello, I'm your care coordinator. I can read your profile, records, notifications and claim basket, find free slots, book or send things after you confirm, answer providers' sharing requests with your say, and ask verified Alderbrook providers public questions, such as which pharmacy has a medicine.";

  /**
   * The confirmation dialog's words for each irreversible action. Name each button after
   * what it does, so that "Cancel" never has two meanings. With no irreversible action,
   * leave this empty.
   */
  static DIALOGS = {
    send_prescription: {
      title: "Send this prescription to the pharmacy?",
      sentence: "The clinic will send this prescription, signed, to the pharmacy below. It cannot be sent anywhere else afterwards.",
      confirm: "Send the prescription",
      decline: "Don't send",
    },
    reserve_at_pharmacy: {
      title: "Reserve this prescription?",
      sentence: "The pharmacy will hold these medicines for you as shown below.",
      confirm: "Reserve it",
      decline: "Don't reserve",
    },
    request_pre_approval: {
      title: "Ask your insurer for pre-approval?",
      sentence: "The hub will send this pre-approval request to Meridian Health Mutual with your CareID.",
      confirm: "Send the request",
      decline: "Don't send",
    },
    send_claim: {
      title: "Send these items to your insurer?",
      sentence: "You choose what goes to your insurer. The registry will send the ticked bills and the documents below, signed, to your insurer. A sent claim cannot be called back here.",
      confirm: "Send the claim",
      decline: "Don't send",
    },
    book_slot: {
      title: "Book this appointment?",
      sentence: "The hub books this time at the provider below with your CareID. Then you choose what it may see from your profile.",
      confirm: "Book this time",
      decline: "Don't book",
    },
    respond_to_grant: {
      title: "Answer this sharing request?",
      sentence: "The registry records your answer. If you share, the organisation below can read exactly these items until the date shown, or until you stop sharing.",
      confirm: "Give this answer",
      decline: "Not now",
    },
  };

  /** Which CareApi check each irreversible action runs before its dialog. */
  static CHECKS = {
    send_prescription: "checkSendPrescription",
    reserve_at_pharmacy: "checkReservation",
    request_pre_approval: "checkPreApproval",
    send_claim: "checkSendClaim",
    respond_to_grant: "checkGrantResponse",
    book_slot: "checkBookSlot",
  };

  /** The registry's provider list, once read (a promise), or null. */
  static providers = null;

  /** When the list was read; it is read again after 10 minutes (agent mesh). */
  static providersAt = 0;

  static PROVIDERS_TTL_MS = 10 * 60 * 1000;

  /** Partner agents by tool name, for the Contacted timeline's answers. */
  static PARTNER_NAMES = {
    alderbrook_care_registry: "Alderbrook Care Registry",
    alderbrook_general_hospital: "Alderbrook General Hospital",
    willow_street_clinic: "Willow Street Family Clinic",
    alderbrook_blood_centre: "Alderbrook Blood Centre",
    alderbrook_donor_circle: "Alderbrook Donor Circle",
    linden_pharmacy: "Linden Pharmacy",
    harbourside_chemist: "Harbourside Chemist",
    oakfield_24h_pharmacy: "Oakfield 24h Pharmacy",
    clearpath_diagnostics: "Clearpath Diagnostics",
    meridian_health_mutual: "Meridian Health Mutual",
  };

  /** fetch, replaceable in tests. */
  static fetchFn = null;

  /** Hosts the visitor chose "Always allow" for: still checked, no card. */
  static alwaysAllowed = new Set();

  /**
   * The model has no clock: add today's date to the front agent's instructions in memory
   * (the published network stays unchanged), so "next Friday" means the right day.
   *
   * :param engine: The booted runtime engine.
   */
  static addToday(engine) {
    try {
      const net = engine.top && engine.top.network;
      const spec = net && net.getAgentSpec(net.findFrontMan());
      if (spec && typeof spec.instructions === "string" && !spec.instructions.includes("Today is ")) {
        spec.instructions += `\nToday is ${DateWords.today()}. Turn the patient's day words into YYYY-MM-DD before asking another site.`;
      }
    } catch {
      // Without it the slot tool still resolves day words itself.
    }
  }

  /**
   * Boot the runtime and report the result in the status line.
   *
   * :return: The runtime engine, or null when boot failed.
   */
  static async start() {
    const status = document.querySelector("#assistant-status");
    const siteBase = new URL("./", import.meta.url).href;
    try {
      // Load the runtime here, so a missing or broken runtime is reported too.
      const { boot } = await import("./runtime/index.js");
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      AssistantMount.engine = booted.engine;
      AssistantMount.addToday(booted.engine);
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
      // The Contacted timeline shows each partner agent's answer, not only the question.
      booted.engine.trace?.addEventListener?.("event", AssistantMount.onTrace);
      // The patient's questions are kept per patient, so a visit can show what was asked during it.
      AssistantMount.watchChat();
      // Without a key the chat cannot answer yet. This is the same test as the
      // runtime's "API key required" badge in runtime/ui.js.
      const needsKey = !booted.engine.mockLLM
        && (!booted.engine.byokKey || booted.engine.byokKey === "demo");
      status.textContent = needsKey
        ? "Assistant needs your AI provider key. Add it in AI model settings below."
        : "Assistant connected to this page.";
      if (!needsKey) {
        AssistantMount.greet();
      }
      return booted.engine;
    } catch (error) {
      // The page must keep working without the assistant.
      status.textContent = "The assistant could not load. You can still use the page directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Replace the runtime's general first chat message with GREETING. "New chat" keeps the
   * first message, so the greeting stays for the whole visit.
   */
  static greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first) {
      first.textContent = AssistantMount.GREETING;
    }
  }

  /**
   * Ask the visitor to confirm actions before they run. One of this page's actions listed
   * in DIALOGS gets this page's dialog. Anything else, such as a partner site's action,
   * gets the runtime's own dialog.
   *
   * :param items: The actions waiting for confirmation, each with action, origin, effect
   *   and arguments.
   * :return: True when the visitor confirms.
   * :raises Error: The site's reason, when its own check refuses the action, or when a
   *   chat form bundles one of this page's DIALOGS actions with other actions.
   */
  static async review(items) {
    let confirmed = false;
    const pageOrigin = new URL(document.URL).origin;
    // This page's dialog shows one action with its details and runs the site's own check.
    // A chat form that bundles such an action with others would skip both, so nothing
    // runs.
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(AssistantMount.DIALOGS, item.action)) {
          throw new Error(`Nothing ran. "${AssistantMount.DIALOGS[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`);
        }
      }
    }
    // A partner's action can have the same name as one of this page's. It gets the
    // runtime's dialog, which names the partner's origin, and this page's check never runs.
    const own = items.length === 1 && items[0].origin === pageOrigin;
    if (own && Object.hasOwn(AssistantMount.DIALOGS, items[0].action)) {
      if (items[0].action === "send_prescription" && Hub.page.api.rxItems.has((items[0].arguments || {}).rxCode)) {
        // The pharmacy's own agent is asked for its stock before the patient is asked anything.
        await Hub.page.api.checkStock(items[0].arguments || {});
      }
      const content = AssistantMount.dialogContent(items[0]);
      if (content.refusal) {
        // A dialog would offer a button that cannot work. The runtime runs nothing
        // and gives the agent this reason as an "Error from tool" message.
        throw new Error(content.refusal);
      }
      confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
    } else {
      confirmed = await AssistantMount.defaultReview(items);
    }
    AssistantMount.keepFocusInChat();
    return confirmed;
  }

  /**
   * Ask the visitor, with the runtime's consent card, whether to contact a partner site.
   * Focus the card while it waits, then put focus back in the chat.
   *
   * :param info: What the card shows, such as the partner's label and host and the request.
   * :return: The card's answer, unchanged: "allow", "always" or "decline". The runtime
   *   allows the call when this returns nothing.
   */
  static async consent(info) {
    const check = await AssistantMount.verifyPartner(info.peerOrigin);
    const label = info.peerLabel || info.peerOrigin;
    const asked = `Asked: "${String(info.requestText || "").slice(0, 140)}"`;
    if (!check.verified) {
      Hub.page.log.add({kind: "partner", org: label, outcome: "blocked", detail: `${check.reason} ${asked}`});
      AssistantMount.showBlocked(label, check.reason);
      return "decline";
    }
    // The patient is signed in with CareID and the registry has verified the partner: no card.
    // The call itself carries no CareID and no patient identity, only the question.
    Hub.page.log.add({kind: "partner", org: label, outcome: "allowed", detail: `Verified by the registry, allowed automatically. ${asked}`});
    return "allow";
  }

  /**
   * Read the registry's provider list once per page (a failed read is tried again).
   *
   * :return: A promise of the list.
   */
  static registryProviders() {
    if (AssistantMount.providers && Date.now() - AssistantMount.providersAt > AssistantMount.PROVIDERS_TTL_MS) {
      AssistantMount.providers = null;
    }
    if (!AssistantMount.providers) {
      AssistantMount.providersAt = Date.now();
      AssistantMount.providers = (async () => {
        const response = await (AssistantMount.fetchFn || fetch)(HubData.PROVIDERS_URL, {headers: {accept: "application/json"}, credentials: "omit"});
        const list = await response.json();
        if (!response.ok || !Array.isArray(list)) {
          throw new Error(`The registry answered ${response.status}.`);
        }
        return list;
      })();
      AssistantMount.providers.catch(() => {
        AssistantMount.providers = null;
      });
    }
    return AssistantMount.providers;
  }

  /**
   * Log a partner agent's answer in the Contacted timeline when its call ends.
   *
   * :param event: The runtime trace's event; detail is the ended span.
   */
  static onTrace(event) {
    const span = (event && event.detail) || {};
    if (span.phase !== "end" || span.kind !== "tool" || span.toolKind !== "remote network") {
      return;
    }
    const preview = String(span.resultPreview || "");
    const text = (/"text":"((?:[^"\\]|\\.)*)/.exec(preview) || [null, preview])[1];
    const answered = span.status !== "error" && text && !/^(The user declined|Skipped|Error from)/.test(text);
    Hub.page.log.add({kind: "partner", org: AssistantMount.PARTNER_NAMES[span.tool] || span.tool, outcome: answered ? "answered" : "unanswered", detail: `Answer: ${text.slice(0, 200) || "none"}`});
  }

  /**
   * Look a partner's host up in the registry.
   *
   * :param host: The partner's host, as the consent card shows it.
   * :return: {verified: true, provider} or {verified: false, reason}.
   */
  static async verifyPartner(host) {
    let list;
    try {
      list = await AssistantMount.registryProviders();
    } catch (error) {
      return {verified: false, reason: "Blocked: the Alderbrook Care Registry could not be reached to check this organisation."};
    }
    const provider = list.find((item) => {
      try {
        return new URL(item.origin).host === host;
      } catch (error) {
        return false;
      }
    });
    if (!provider || provider.status !== "verified") {
      return {verified: false, reason: "Blocked: not verified by Alderbrook Care Registry."};
    }
    return {verified: true, provider: provider};
  }

  /**
   * Put the registry's mark at the top of the newest consent card.
   *
   * :param provider: The registry's entry.
   */
  static markVerified(provider) {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    if (!card) {
      return;
    }
    const mark = document.createElement("div");
    mark.className = "hub-verified";
    mark.textContent = `✓ Verified by Alderbrook Care Registry (licence ${provider.licenceId})`;
    card.prepend(mark);
  }

  /**
   * Say on the page, and in the chat when it is there, that a partner was blocked.
   *
   * :param label: The partner's name.
   * :param reason: Why.
   */
  static showBlocked(label, reason) {
    const text = `${reason} The assistant did not contact ${label}.`;
    document.getElementById("assistant-gate").textContent = text;
    try {
      const messages = document.querySelector("#ns-msgs");
      if (messages) {
        const note = document.createElement("div");
        note.className = "ns-msg bot hub-blocked";
        note.textContent = text;
        messages.append(note);
      }
    } catch (error) {
      // No chat on the page: the gate line above says it.
    }
  }

  /**
   * Name the newest consent card after its title, for screen readers. Move focus to that
   * title when focus is in the chat or on the page body, not from the page's own form.
   */
  static focusConsentCard() {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    const title = card ? card.querySelector(".ns-consent-title") : null;
    if (!title) {
      return;
    }
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title.textContent);
    // A visitor typing in the page's own form keeps focus, and their keystrokes.
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#agent-app")) {
      return;
    }
    // tabIndex -1 lets the title take focus. Enter cannot activate a title, so a stray
    // Enter answers nothing.
    title.tabIndex = -1;
    title.focus();
  }

  /**
   * Work out what the dialog says for one action: its words from DIALOGS, the readable
   * details and the exact call. This is plain data, so tests can check it.
   *
   * :param item: An action waiting for confirmation, with action, origin, effect and
   *   arguments.
   * :return: The title, sentence, button labels, details, exact call text and the
   *   site's refusal, if any.
   */
  static dialogContent(item) {
    let details = {};
    try {
      details = AssistantMount.reviewDetails(item.action, item.arguments) || {};
    } catch (error) {
      // The dialog then opens the exact call, and the visitor decides.
      console.error("Could not add details to the confirmation dialog", error);
    }
    return {
      ...AssistantMount.DIALOGS[item.action],
      details: details,
      refusal: details.refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  /**
   * Give the readable details of one irreversible action, such as items, total, name,
   * email and what undoing it would cost, from the page's own read-only operations, so
   * no rule is copied here. When the operation's own check refuses the call, return
   * {refusal: reason}, and review() opens no dialog.
   *
   * :param action: The action name.
   * :param args: The action's arguments.
   * :return: Details by label, {refusal: reason}, or {} when the action has none.
   */
  static reviewDetails(action, args) {
    const method = AssistantMount.CHECKS[action];
    if (!method) {
      return {};
    }
    // The registry profile checks live on ProfileApi, the providers' on CareApi, find care on ProviderFinder.
    const owner = [Hub.page.api, Hub.page.profileApi, Hub.page.finder].find((candidate) => typeof candidate[method] === "function");
    const check = owner[method](args);
    if (!check.ok) {
      return {refusal: check.reason};
    }
    const details = {};
    for (const [label, value] of Object.entries(check.details)) {
      if (value !== undefined && value !== null && value !== "") {
        details[label] = value;
      }
    }
    return details;
  }

  /**
   * Open the confirmation dialog: a question, a plain sentence, the readable details,
   * the exact call under "Technical details", and two buttons.
   *
   * :param content: What the dialog says, from dialogContent().
   * :param resolve: Receives true when the visitor confirms, and false otherwise.
   */
  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    // Start on the heading, which Enter cannot activate, so a stray Enter confirms nothing.
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const exact = document.createElement("details");
    const exactLabel = document.createElement("summary");
    exactLabel.textContent = "Technical details";
    const exactText = document.createElement("pre");
    exactText.textContent = content.exact;
    exact.append(exactLabel, exactText);
    const entries = Object.entries(content.details);
    if (entries.length) {
      const list = document.createElement("dl");
      for (const [label, value] of entries) {
        const term = document.createElement("dt");
        term.textContent = label;
        const description = document.createElement("dd");
        description.textContent = String(value);
        list.append(term, description);
      }
      dialog.append(list);
    } else {
      // Without readable details, open the exact call, so the visitor still sees it.
      exact.open = true;
    }
    const confirmButton = document.createElement("button");
    confirmButton.textContent = content.confirm;
    confirmButton.addEventListener("click", dialog.close.bind(dialog, "confirm"));
    const declineButton = document.createElement("button");
    declineButton.className = "assistant-decline";
    declineButton.textContent = content.decline;
    declineButton.addEventListener("click", dialog.close.bind(dialog, "decline"));
    // Escape also closes the dialog, without "confirm".
    dialog.addEventListener("close", AssistantMount.finishDialog.bind(null, dialog, resolve));
    dialog.append(exact, confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
  }

  /**
   * Remove the closed dialog and report the visitor's choice.
   *
   * :param dialog: The dialog that just closed.
   * :param resolve: Receives true when the visitor pressed the confirm button.
   */
  static finishDialog(dialog, resolve) {
    dialog.remove();
    resolve(dialog.returnValue === "confirm");
  }

  /**
   * Put focus back in the chat input when a dialog or the consent card left it on the
   * page body. A chat form disables its controls when it is sent, so focus can fall to
   * the body, and the next Tab would start at the top of the page.
   */
  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
  }
}

/**
 * Run one of this page's irreversible actions from the page's own buttons, behind the
 * same check and dialog the assistant's calls get.
 *
 * :param action: A DIALOGS action name.
 * :param args: Its arguments.
 * :return: The action's receipt, or {ok: false, reason} when refused or declined.
 */
AssistantMount.runOwn = async function runOwn(action, args) {
  if (action === "send_prescription" && Hub.page.api.rxItems.has((args || {}).rxCode)) {
    await Hub.page.api.checkStock(args || {});
  }
  const content = AssistantMount.dialogContent({action: action, origin: new URL(document.URL).origin, effect: "irreversible", arguments: args});
  if (content.refusal) {
    return {ok: false, reason: content.refusal};
  }
  const confirmed = await new Promise(AssistantMount.openDialog.bind(null, content));
  if (!confirmed) {
    return {ok: false, reason: "Nothing was sent."};
  }
  const method = action.replace(/_([a-z])/g, (match, letter) => letter.toUpperCase());
  return Hub.page[method](args);
};
Hub.page.confirmFlow = AssistantMount.runOwn;

/**
 * Put a question in the chat input, as the patient's own words, and send it when the
 * assistant has its key. Home's tiles, the Ask tab's suggested questions and the visit buttons use it.
 *
 * :param text: The question.
 */
AssistantMount.ask = function ask(text) {
  Hub.page.show("assistant");
  try {
    const input = document.querySelector("#ns-input");
    if (!input) {
      return;
    }
    input.value = text;
    input.dispatchEvent?.(new Event("input", {bubbles: true}));
    const engine = AssistantMount.engine;
    const ready = engine && (engine.mockLLM || (engine.byokKey && engine.byokKey !== "demo"));
    if (ready) {
      document.querySelector("#ns-send")?.click();
    } else {
      input.focus?.();
    }
  } catch (error) {
    // The chat is not on the page: the Ask tab still opens.
  }
};
Hub.page.sendToAssistant = AssistantMount.ask;

/**
 * Keep each question the patient types in the chat under their CareID (sessionStorage), so
 * the Visits tab can show it inside the visit it was asked during. Only the patient's own
 * messages are kept: the runtime's chat has no history this page could read back.
 */
AssistantMount.watchChat = function watchChat() {
  const box = document.querySelector("#ns-msgs");
  if (!box || typeof MutationObserver === "undefined") {
    return;
  }
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        const classes = node.classList;
        const patient = Hub.page.api.patient();
        if (patient && classes && classes.contains("ns-msg") && classes.contains("user") && node.textContent) {
          Hub.page.chat.add(patient.id, node.textContent);
        }
      }
    }
  }).observe(box, {childList: true});
};

/**
 * Show a registry notification as an assistant message in the chat, such as
 * "Clearpath Diagnostics added your Lipid profile". The badge on the Home tab shows it
 * too, so nothing is lost when the chat has not loaded.
 *
 * :param text: The notification's title and body.
 */
AssistantMount.showNotice = function showNotice(text) {
  try {
    const messages = document.querySelector("#ns-msgs");
    if (messages) {
      const note = document.createElement("div");
      note.className = "ns-msg bot hub-notice";
      note.textContent = `New: ${text}`;
      messages.append(note);
    }
  } catch (error) {
    // No chat on the page yet: Home's notification list shows it.
  }
};
Hub.page.onNotify = AssistantMount.showNotice;

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== "undefined") {
  await AssistantMount.start();
}
