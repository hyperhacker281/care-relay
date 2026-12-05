// What the patient should do next, chosen from the data the hub already holds. Pure: no page, no
// network and no token, so it can be tested on its own. The Home tab shows the one step it picks,
// and the Ask tab shows three suggested questions that follow it.

/**
 * The single most useful next step, and the suggested questions that go with it.
 */
export class NextStep {
  /** The four "Start something" tiles, each a question for the assistant or the finder. */
  static START = [
    {id: "visit", title: "Find a clinic or hospital", hint: "Who treats it, nearest first", ask: null},
    {id: "lab", title: "Book a test", hint: "Blood tests and scans", ask: "I'd like to book a lab test directly, without a doctor's visit. Which tests can I book at Clearpath Diagnostics, and what are the earliest free times?"},
    {id: "pharmacy", title: "Find a medicine", hint: "Which pharmacy has it", ask: "Which Alderbrook pharmacy has my medicines in stock, nearest first? Ask me which medicine if you need to."},
    {id: "blood", title: "Donate blood", hint: "Join the donor circle", ask: "I'd like to donate blood. Please ask the Alderbrook Donor Circle how I can sign up and when the next drive is."},
  ];

  /** The questions the Ask tab suggests when nothing is more relevant. */
  static BASE_CHIPS = ["Book a GP visit next Friday at 10", "Where can I get my prescription?", "What is in my claim basket?"];

  /** Questions that go first when the next step is of this kind. */
  static KIND_CHIPS = {
    grant: ["Who can see my records right now?"],
    claim: ["What is in my claim basket?"],
    bill: ["What is in my claim basket?"],
    prescription: ["Where can I get my prescription?"],
    pickup: ["Where can I get my prescription?"],
    test: ["Book my lab test for next week"],
    start: [],
  };

  /** Prescription or order statuses that mean nothing is left to do. */
  static OVER = /expired|cancel|dispens|collect|complet|done|result/i;

  /**
   * Choose the one step to show.
   *
   * :param input: {grants: registry share grants, visits: visits from Visits.build, basketItems:
   *   claim basket items, care: the care summary or null, mine: a function telling whether an
   *   item belongs to the person shown (default: everything)}.
   * :return: {kind, title, detail, action} where kind is grant, claim, bill, prescription, pickup,
   *   test or start, and action is {type, label, ...} (type: sharing, claim-visit, claims,
   *   find-medicine, reserve, visits, ask) or null for "start".
   */
  static pick(input) {
    const grants = input.grants || [];
    const visits = input.visits || [];
    const items = input.basketItems || [];
    const care = input.care || null;
    const mine = input.mine || (() => true);

    const grant = grants.find((g) => g.status === "pending");
    if (grant) {
      return {kind: "grant", title: "Choose what the doctor may see", detail: `${grant.granteeName || "A provider"} asked to see part of your profile${grant.purpose ? ` for ${grant.purpose}` : ""}. Nothing is shared until you choose.`,
        action: {type: "sharing", label: "Choose what to share", code: grant.code}};
    }
    const ready = visits.find((v) => v.status === "ready");
    if (ready) {
      const count = ready.readyItemIds.length;
      return {kind: "claim", title: "Send to your insurer", detail: `${ready.title} on ${ready.date}: ${count} ${count === 1 ? "bill is" : "bills are"} ready. You choose what goes to your insurer.`,
        action: {type: "claim-visit", label: "Add to claim", visitId: ready.id}};
    }
    const draft = items.find((i) => i.status === "draft");
    if (draft) {
      const more = items.filter((i) => i.status === "draft").length - 1;
      return {kind: "bill", title: "A bill is waiting for you", detail: `${[draft.description, draft.providerName, draft.amount].filter(Boolean).join(", ")}${more > 0 ? ` and ${more} more` : ""}. It stays in your claims until you send it.`,
        action: {type: "claims", label: "Open your claims"}};
    }
    if (care) {
      const clinic = (care.clinic && care.clinic.prescriptions) || [];
      const fresh = clinic.find((r) => mine(r) && !r.sentTo && !NextStep.OVER.test(r.status || ""));
      if (fresh) {
        return {kind: "prescription", title: "Choose where to get your medicine", detail: `${fresh.medicines} (${fresh.code}), valid until ${fresh.validUntil}.`,
          action: {type: "find-medicine", label: "Find a pharmacy", rxCode: fresh.code}};
      }
      for (const shop of care.pharmacies || []) {
        const rx = (shop.prescriptions || []).find((r) => mine(r) && !NextStep.OVER.test(r.status || "") && !r.collection);
        if (rx) {
          return {kind: "pickup", title: "Pick up your medicine", detail: `${rx.medicines} reached ${shop.name}. Reserve it and collect when you are ready.`,
            action: {type: "reserve", label: "Reserve for collection", pharmacy: shop.pharmacy, rxCode: rx.rxCode}};
        }
      }
      for (const order of (care.lab && care.lab.orders) || []) {
        const test = mine(order) && !(order.bookings || []).length ? (order.tests || []).find((t) => !NextStep.OVER.test(t.status || "")) : null;
        if (test) {
          return {kind: "test", title: `Book your ${test.name}`, detail: `Your doctor ordered it${test.fasting ? ". Do not eat before the test" : ""}. The assistant finds a free time.`,
            action: {type: "ask", label: "Find a time", ask: `Book my ${test.name} at Clearpath Diagnostics. What are the earliest free times?`}};
        }
      }
    }
    return {kind: "start", title: "What would you like to do?", detail: "Nothing is waiting for you right now. Pick one and the assistant helps.", action: null};
  }

  /**
   * The three questions the Ask tab suggests: the one that fits the next step first.
   *
   * :param next: A step from pick(), or null.
   * :return: Three different questions.
   */
  static chips(next) {
    const first = (next && NextStep.KIND_CHIPS[next.kind]) || [];
    return [...new Set([...first, ...NextStep.BASE_CHIPS])].slice(0, 3);
  }
}
