// Mounts the assistant inside the existing page. Load it with:
//   <script type="module" src="site.js"></script>
// The page needs the mount markup from assistant-section.html.
// reviewDetails() below uses the running page, imported by the URL index.html loads.
import { App } from "./js/app.js";
import { PartnerGate } from "./js/partner-gate.js";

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
  static GREETING = "I can search our shelves for a medicine, its price and other strengths, book the pharmacist for counselling or a medicine-use review, send a compounding request, and, if you agree, ask Harbourside Chemist and Oakfield 24h Pharmacy who has a medicine in stock. I never need your name.";

  /**
   * The line added to the front agent's instructions in memory while nobody is signed in. It
   * keeps the public assistant to general facts about the organisation (docs/ui-simplification.md
   * section 5).
   */
  static PUBLIC_LINE = "Public visitor, not signed in: answer only general information about this organisation (what it is, services, hours, address). For availability, slots, stock, prices, bookings or anyone's records say: patients sign in with CareID at the patient hub; staff sign in on the Staff tab. Never reveal stock levels, free times or personal data.";

  /** The line that replaces PUBLIC_LINE after a staff member signs in. */
  static STAFF_LINE = "Signed-in staff: you may use the tools.";

  /** The first chat message for a public visitor, who has no tools to use. */
  static PUBLIC_GREETING = "I can tell you about Linden Pharmacy: what we offer, our hours and address, and how to get your medicines. To order or collect, sign in with CareID at the patient hub and ask the assistant there. Staff sign in on the Staff sign in tab.";

  /** The roles that are signed in on this page ("doctor", "desk", ...). Empty means public mode. */
  static roles = new Set();

  /** True once the first chat message shows a greeting, so a mode change may reword it. */
  static greeted = false;

  /**
   * Put the right mode line into the front agent's instructions, in memory only, replacing the
   * other one. Call it after boot and whenever staff sign in or out.
   */
  static applyMode() {
    const engine = AssistantMount.engine;
    try {
      const net = engine && engine.top && engine.top.network;
      const spec = net && net.getAgentSpec(net.findFrontMan());
      if (!spec || typeof spec.instructions !== "string") {
        return;
      }
      const kept = spec.instructions.split("\n").filter((line) => line !== AssistantMount.PUBLIC_LINE && line !== AssistantMount.STAFF_LINE);
      kept.push(AssistantMount.roles.size ? AssistantMount.STAFF_LINE : AssistantMount.PUBLIC_LINE);
      spec.instructions = kept.join("\n");
    } catch {
      // The line is a safeguard on top of the tools' own checks; the page keeps working without it.
    }
  }

  /**
   * A staff member signed in or out (the page's scripts dispatch "staff-signed-in" and
   * "staff-signed-out" on the document).
   *
   * :param on: True for signed in.
   * :param event: The event, with detail.role.
   */
  static onRole(on, event) {
    const role = (event && event.detail && event.detail.role) || "staff";
    if (on) {
      AssistantMount.roles.add(role);
    } else {
      AssistantMount.roles.delete(role);
    }
    AssistantMount.applyMode();
    if (AssistantMount.greeted) {
      AssistantMount.greet();
    }
  }

  /**
   * The confirmation dialog's words for each irreversible action. Name each button after
   * what it does, so that "Cancel" never has two meanings. With no irreversible action,
   * leave this empty.
   */
  static DIALOGS = {
    book_pharmacist_appointment: {
      title: "Book this appointment with the pharmacist?",
      sentence: "Linden Pharmacy will keep this time for you and give you a code to bring to the counter.",
      confirm: "Book the appointment",
      decline: "Don't book",
    },
    request_compounding: {
      title: "Send this compounding request?",
      sentence: "Linden's compounding room will plan to make this preparation for you, on your prescription.",
      confirm: "Send the request",
      decline: "Don't send",
    },
  };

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
      // The model has no clock: add today's date to this assistant's instructions in memory.
      try {
        const net = booted.engine.top && booted.engine.top.network;
        const spec = net && net.getAgentSpec(net.findFrontMan());
        const d = new Date();
        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        if (spec && typeof spec.instructions === "string" && !spec.instructions.includes("Today is ")) {
          spec.instructions += `\nToday is ${d.toLocaleDateString("en-GB", {weekday: "long", day: "numeric", month: "long", year: "numeric"})} (${iso}). Use YYYY-MM-DD in tool calls; check weekdays against today.`;
        }
      } catch {
        // The date is a convenience; the tools still check dates.
      }
      AssistantMount.applyMode();
      AssistantMount.defaultReview = booted.engine.onActionConfirm;
      booted.engine.onActionConfirm = AssistantMount.review;
      AssistantMount.defaultConsent = booted.engine.onConsent;
      booted.engine.onConsent = AssistantMount.consent;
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
      first.textContent = AssistantMount.roles.size ? AssistantMount.GREETING : AssistantMount.PUBLIC_GREETING;
      AssistantMount.greeted = true;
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
      const content = await AssistantMount.dialogContent(items[0]);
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
    // The verification gate: no card, and no call, for a partner the registry does not
    // list as verified (js/partner-gate.js, this site's own copy).
    const check = await PartnerGate.check(info.peerOrigin);
    if (!check.verified) {
      AssistantMount.showBlocked(info.peerLabel || info.peerOrigin, check.reason);
      return "decline";
    }
    // Signed in and registry-verified partner: allowed without a card. The call carries no
    // personal identity, only the question, and the receiving site checks the registry again.
    return "allow";
  }

  /**
   * Say in the chat and the status line that a partner was blocked.
   *
   * :param label: The partner's name.
   * :param reason: Why.
   */
  static showBlocked(label, reason) {
    const text = `${reason} The assistant did not contact ${label}.`;
    const status = document.querySelector("#assistant-status");
    if (status) {
      status.textContent = text;
    }
    const messages = document.querySelector("#ns-msgs");
    if (messages) {
      const note = document.createElement("div");
      note.className = "ns-msg bot";
      note.textContent = text;
      messages.append(note);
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
   * details and the exact call. This is plain data, so tests can check it. It is async
   * because the page's check reads the stock store.
   *
   * :param item: An action waiting for confirmation, with action, origin, effect and
   *   arguments.
   * :return: A promise of the title, sentence, button labels, details, exact call text
   *   and the site's refusal, if any.
   */
  static async dialogContent(item) {
    let details = {};
    try {
      details = await AssistantMount.reviewDetails(item.action, item.arguments) || {};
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
   * :return: A promise of details by label, {refusal: reason}, or {} when the action
   *   has none.
   */
  static async reviewDetails(action, args) {
    if (action === "book_pharmacist_appointment") {
      const check = await App.page.checkBooking(args);
      if (!check.ok) {
        return {refusal: check.reason};
      }
      const summary = check.summary;
      return {
        "Appointment": summary.service,
        "When": summary.when,
        "Length": summary.length,
        "About": summary.topic,
        "Price": summary.price,
        "Where": summary.where,
        "Bring": summary.bring,
      };
    }
    if (action === "request_compounding") {
      const check = await App.page.checkCompounding(args);
      if (!check.ok) {
        return {refusal: check.reason};
      }
      const summary = check.summary;
      return {
        "Preparation": summary.preparation,
        "Quantity": String(summary.quantity),
        "Price": `${summary.price}, paid in the shop`,
        "Ready from": summary.readyFrom,
        "Needed by": summary.neededBy,
        "Keeps": summary.keeps,
        "Bring": summary.bring,
      };
    }
    return {};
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

// Boot only in a browser. Node tests import this file to check the dialog's words.
if (typeof window !== "undefined") {
  document.addEventListener("staff-signed-in", AssistantMount.onRole.bind(null, true));
  document.addEventListener("staff-signed-out", AssistantMount.onRole.bind(null, false));
  await AssistantMount.start();
}
