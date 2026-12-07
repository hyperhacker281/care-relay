// Checks that Linden's network, manifest and actions work together, with the booking as
// the irreversible action. compounding.test.mjs checks the compounding request.
// Run: node --test "sites/pharmacy-linden/tests/*.test.mjs"   (quote the glob)
import test from "node:test";
import { AgentifiedSiteTest, App, BASE, CHECK_ACTION, SPEC, assert, dispatchToolCall } from "./site_harness.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

/**
 * Set a page form's fields by id.
 *
 * :param fields: Values by element id.
 */
function fillForm(fields) {
  for (const [id, value] of Object.entries(fields)) {
    document.getElementById(id).value = value;
  }
}

/** The booking with the pharmacist, as the spec-driven tests need it. */
SPEC.current = {
  action: "book_pharmacist_appointment",
  storedCount: () => App.page.store.data.bookings.length,
  /**
   * The booking takes everything it acts on as arguments. Check instead that the slot is
   * open.
   */
  async arrange(registry) {
    const state = await AgentifiedSiteTest.readState(registry);
    assert.ok(state.openSlots.medicine_use_review.some((slot) => slot.slotStart === "2026-11-26T14:00"));
  },
  args(state) {
    return {service: "medicine_use_review", slotStart: "2026-11-26T14:00", topic: "all_regular_medicines"};
  },
  refused(state) {
    const valid = SPEC.current.args(state);
    return [
      // Not a review time (reviews are on Tuesday and Thursday afternoons).
      {...valid, slotStart: "2026-11-26T10:00"},
      // In the past.
      {...valid, slotStart: "2026-11-19T14:00"},
      // More than 14 days ahead.
      {...valid, slotStart: "2026-12-10T14:00"},
      // Not a calendar date.
      {...valid, slotStart: "2026-02-30T14:00"},
    ];
  },
  dialogCase(state) {
    return {
      fillForm: () => fillForm({"book-service": "medicine_use_review", "book-slot": "2026-11-24T16:00", "book-topic": "other"}),
      clearForm: () => fillForm({"book-service": "counselling", "book-topic": "new_medicine"}),
      args: {service: "counselling", slotStart: "2026-11-25T10:30", topic: "inhaler_technique"},
      details: {
        "Appointment": "Private counselling with the pharmacist",
        "When": "Wed 25 Nov 2026, 10:30",
        "Length": "20 minutes",
        "About": "Inhaler technique",
        "Price": "Free",
        "Where": "Consultation room, Linden Pharmacy, 3 Linden Row",
        "Bring": "Bring the code. Give it at the counter.",
      },
    };
  },
  async approved(result, before, registry) {
    const args = SPEC.current.args(before);
    assert.match(result.code, /^LIN-[A-Z0-9]{4}$/);
    assert.equal(result.when, "Thu 26 Nov 2026, 14:00");
    const after = await AgentifiedSiteTest.readState(registry);
    assert.equal(after.version, before.version + 1);
    assert.equal(after.latestOnThisPage.booking.code, result.code);
    assert.ok(!after.openSlots.medicine_use_review.some((slot) => slot.slotStart === args.slotStart), "The booked slot is still open.");
    assert.equal(document.getElementById("book-confirmation").hidden, false);
    assert.deepEqual(await App.page.store.booking(result.code), {code: result.code, ...args});
    // The same slot again is refused: it is taken.
    const again = await App.page.bookAppointment(args);
    assert.equal(again.ok, false);
    assert.match(again.reason, /just been booked/);
    // The page's own form stores the same kind of record for the next slot.
    document.getElementById("book-service").value = "medicine_use_review";
    await App.page.onServiceChange();
    fillForm({"book-slot": "2026-11-26T14:30", "book-topic": args.topic});
    document.getElementById("book-error").textContent = "An earlier refusal.";
    document.getElementById("book-form").dispatch("submit");
    await AgentifiedSiteTest.settle();
    const byForm = (await AgentifiedSiteTest.readState(registry)).latestOnThisPage.booking;
    assert.notEqual(byForm.code, result.code);
    assert.deepEqual(await App.page.store.booking(byForm.code), {code: byForm.code, ...args, slotStart: "2026-11-26T14:30"});
    assert.equal(document.getElementById("book-error").textContent, "");
  },
};

/**
 * The medicine search answers from the shelves with alternatives, changes nothing on the
 * page, and refuses what the site refuses.
 */
async function testFindMedicine() {
  const loaded = await AgentifiedSiteTest.load();
  const registry = await AgentifiedSiteTest.registry();
  const ctx = AgentifiedSiteTest.context(loaded, registry, new ScriptedModel([]), AgentifiedSiteTest.approve);
  const entry = await AgentifiedSiteTest.tool(loaded, ctx, CHECK_ACTION);
  const before = await AgentifiedSiteTest.readState(registry);
  const page = document.snapshot();
  AgentifiedSiteTest.clearFocus();
  const find = async (args) => (await dispatchToolCall(ctx, entry, args, null, [])).result;
  // Atorvastatin 20 mg: none in stock (the v2 list-check demo); the other strengths as alternatives.
  let result = await find({query: "Atorvastatin 20mg"});
  assert.deepEqual(result.matches.map((view) => [view.productId, view.packsInStock, view.price]), [["atorva-20", 0, "€4.60"]]);
  assert.equal(result.inStock, false);
  assert.deepEqual(result.alternatives.map((view) => view.productId), ["atorva-10", "atorva-40"]);
  assert.equal(result.matches[0].nextExpiry, null);
  // The strength may come as its own argument.
  result = await find({query: "atorvastatin", strength: "40 mg"});
  assert.deepEqual(result.matches.map((view) => view.productId), ["atorva-40"]);
  // Amoxicillin suspension: none, a shortage note, and the liquid Linden can make.
  result = await find({query: "amoxicillin oral suspension 250mg/5ml"});
  assert.deepEqual(result.matches.map((view) => [view.productId, view.packsInStock, view.status]), [["amox-susp", 0, "Out of stock"]]);
  assert.match(result.matches[0].supplyNote, /National shortage/);
  assert.deepEqual(result.compounding.map((formula) => formula.formulaId), ["amox-liquid-250"]);
  assert.deepEqual(result.alternatives.map((view) => view.productId), ["amox-250c", "amox-500c"]);
  // A brand-style name finds the generic: no adrenaline auto-injector here.
  result = await find({query: "EpiPen 0.3 mg"});
  assert.deepEqual(result.matches.map((view) => [view.productId, view.packsInStock]), [["adr-03", 0]]);
  // Only an expired batch of metformin 850: it does not count.
  result = await find({query: "metformin 850"});
  assert.equal(result.matches[0].packsInStock, 0);
  assert.match(result.matches[0].supplyNote, /expired batch/);
  // A medicine Linden never stocks.
  result = await find({query: "rosuvastatin"});
  assert.equal(result.found, false);
  assert.match(result.note, /does not stock/);
  await assert.rejects(dispatchToolCall(ctx, entry, {query: "ab"}, null, []), /Invalid arguments/);
  assert.deepEqual(AgentifiedSiteTest.focusedIds(), []);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  assert.deepEqual(document.snapshot(), page);
}

/**
 * The state lists every medicine, the batches with their state and the open slots, and
 * the shelves show them.
 */
async function testStateShowsShelves() {
  const registry = await AgentifiedSiteTest.registry();
  const state = await AgentifiedSiteTest.readState(registry);
  assert.equal(state.today, "2026-11-24");
  assert.equal(state.catalogue.length, 21);
  assert.equal(state.batches.find((batch) => batch.batch === "MF85-2410").status, "expired");
  assert.equal(state.batches.find((batch) => batch.batch === "AT10-2604").status, "short-dated");
  assert.equal(state.openSlots.medicine_use_review[0].slotStart, "2026-11-24T14:00");
  assert.equal(state.openSlots.counselling[0].label, "Wed 25 Nov 2026, 10:00");
  assert.equal(state.compoundingFormulas[0].readyFrom, "Thu 26 Nov 2026");
  assert.deepEqual(state.partners.map((partner) => partner.name), ["Harbourside Chemist", "Oakfield 24h Pharmacy", "Alderbrook Care Registry"]);
  assert.deepEqual(state.latestOnThisPage, {booking: null, compounding: null});
  const rows = document.getElementById("stock-rows").children;
  assert.equal(rows.length, 21);
  assert.equal(rows[0].children[0].textContent, "Atorvastatin 10 mg tablets");
  assert.equal(rows[0].children[2].children[1].textContent, "9 packs on hand");
  // Two batches; the first expires in 52 days, so it shows amber.
  const batches = rows[0].children[3].children;
  assert.equal(batches.length, 2);
  assert.equal(batches[0].children[0].textContent, "AT10-2604");
  assert.equal(batches[0].children[2].textContent, "52 days · 3 packs");
  assert.equal(batches[0].className, "soon");
  assert.ok(!batches[1].className);
  assert.equal(rows[13].className, "jar status-out");
  assert.equal(document.getElementById("stock-summary").textContent, "17 of 21 medicines in stock today.");
}

/**
 * The page's own booking form shows the site's reason for a refusal and changes nothing.
 */
async function testPageFormShowsRefusal() {
  const registry = await AgentifiedSiteTest.registry();
  const before = await AgentifiedSiteTest.readState(registry);
  fillForm({"book-service": "medicine_use_review", "book-slot": "2026-11-26T10:00", "book-topic": "other"});
  document.getElementById("book-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("book-error").textContent, /no medicine-use review at that time/);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  fillForm({"book-service": "counselling", "book-topic": "new_medicine"});
  // The staff desk needs the live server; in the demo it says so.
  fillForm({"staff-rx": "WS-RX-7F3K", "staff-code": "alderbrook-staff-demo"});
  document.getElementById("dispense-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /live server/);
  fillForm({"staff-rx": ""});
}

/**
 * The finder sets the asked-for medicine beside the same generic, and points to the
 * neighbours when it is not in stock.
 */
async function testFinderComparesAndPointsToNeighbours() {
  fillForm({"search-query": "atorvastatin 10 mg", "search-strength": ""});
  await App.page.onSearch({preventDefault() {}});
  const panel = document.getElementById("search-result");
  const compare = panel.children[1];
  assert.equal(compare.className, "compare");
  assert.equal(compare.children[0].children[1].children[0].children[0].textContent, "Atorvastatin 10 mg tablets");
  assert.equal(compare.children[1].children[1].children.length, 1);
  assert.ok(!panel.children.some((child) => child.className === "neighbours"));
  fillForm({"search-query": "EpiPen"});
  await App.page.onSearch({preventDefault() {}});
  const last = panel.children[panel.children.length - 1];
  assert.equal(last.className, "neighbours");
  assert.match(last.textContent, /Harbourside Chemist and Oakfield 24h Pharmacy/);
  fillForm({"search-query": ""});
  panel.replaceChildren();
}

/**
 * The counselling week shows Monday to Saturday; open times fill the form, and the
 * week moves only within the booking window.
 */
async function testCounsellingWeek() {
  await App.page.ready;
  fillForm({"book-service": "counselling"});
  await App.page.onServiceChange();
  const grid = document.getElementById("slot-grid");
  assert.equal(grid.children.length, 6);
  assert.equal(document.getElementById("week-label").textContent, "Mon 23 Nov 2026 to Sat 28 Nov 2026");
  assert.equal(document.getElementById("week-prev").disabled, true);
  // Wednesday 25 Nov: five counselling times, all open.
  const wednesday = grid.children[2].children[1].children;
  assert.equal(wednesday.length, 5);
  assert.equal(wednesday[1].className, "slot");
  App.page.chooseSlot("2026-11-25T10:30");
  assert.equal(document.getElementById("book-slot").value, "2026-11-25T10:30");
  assert.equal(grid.children[2].children[1].children[1].className, "slot chosen");
  App.page.moveWeek(1);
  App.page.moveWeek(1);
  assert.equal(document.getElementById("week-label").textContent, "Mon 7 Dec 2026 to Sat 12 Dec 2026");
  assert.equal(document.getElementById("week-next").disabled, true);
  // 8 Dec is past the 14-day window.
  assert.equal(grid.children[2].children[1].children[0].className, "slot gone");
  App.page.moveWeek(-2);
}

/**
 * The staff reset needs the code, and in the demo it resets this browser's data.
 */
async function testStaffReset() {
  fillForm({"staff-code": ""});
  await App.page.onStaffReset();
  assert.equal(document.getElementById("staff-result").textContent, "Give the staff code first.");
  fillForm({"staff-code": "alderbrook-staff-demo"});
  await App.page.onStaffReset();
  assert.match(document.getElementById("staff-result").textContent, /^Demo data reset in this browser/);
  assert.equal(document.getElementById("staff-code").value, "");
  assert.equal(App.page.latestBooking, null);
  assert.deepEqual((await App.page.store.snapshot()).booked, []);
}

test("network is valid, has no demo mode and keeps its grounding and partner rules", AgentifiedSiteTest.testNetworkIsValid);
test("agentTools are local-only page actions or shared bridge actions, with no TODO left", AgentifiedSiteTest.testActionsMatchManifest);
test("front agent reads page state through a website tool", AgentifiedSiteTest.testReadActionRunsAsTool);
test("the medicine search answers from the shelves and changes nothing", testFindMedicine);
test("the state shows the shelves, batches and open slots", testStateShowsShelves);
test("the page's own form shows a refusal and changes nothing", testPageFormShowsRefusal);
test("the finder sets alternatives side by side and points to the neighbours", testFinderComparesAndPointsToNeighbours);
test("the counselling week fills the form and stays in the booking window", testCounsellingWeek);
test("irreversible action needs confirmation and a decline changes nothing", AgentifiedSiteTest.testIrreversibleActionNeedsConfirmation);
test("each irreversible action has its own dialog words", AgentifiedSiteTest.testDialogWordsAreFilledIn);
test("the page has no template text left", AgentifiedSiteTest.testAssistantSectionIsFilledIn);
test("the dialog shows the real call and changes nothing", AgentifiedSiteTest.testDialogShowsTheRealCall);
test("only the dialog's confirm button confirms", AgentifiedSiteTest.testDialogAnswers);
test("a call the site would refuse opens no dialog", AgentifiedSiteTest.testRefusedCallsOpenNoDialog);
test("a partner's action with the same name gets the runtime's dialog", AgentifiedSiteTest.testPartnerActionGetsRuntimeDialog);
test("a chat form that bundles the irreversible action runs nothing", AgentifiedSiteTest.testBundledFormRunsNothing);
test("other chat forms with several actions get the runtime's dialog", AgentifiedSiteTest.testOtherBundlesGetRuntimeDialog);
// This one changes the page for good, so it runs last.
test("an approved booking stores the record", AgentifiedSiteTest.testApprovedIrreversibleCall);
// This one resets the page's demo data, so it runs last.
test("the staff desk resets the demo data with the code", testStaffReset);

// Agent mesh: the verification gate in site.js (js/partner-gate.js, this site's copy).
test("the gate refuses an unverified or suspended partner, and lets a verified one through with no card", async () => {
  const { AssistantMount: Mount } = await import("./site_harness.mjs");
  const before = Mount.defaultConsent;
  let cards = 0;
  Mount.defaultConsent = async () => {
    cards += 1;
    return "allow";
  };
  document.provide("#ns-msgs", []);
  document.provide("#ns-msgs .ns-consent", []);
  try {
    for (const host of ["suspended.example", "rogue-pharmacy.example"]) {
      assert.equal(await Mount.consent({kind: "network", peerLabel: "Rogue", peerOrigin: host, requestText: "Stock?"}), "decline");
    }
    assert.equal(cards, 0, "A card was shown for an unverified partner.");
    assert.equal(await Mount.consent({kind: "network", peerLabel: "Alderbrook Care Registry", peerOrigin: "carerelay-registry.vercel.app", requestText: "Verified?"}), "allow");
    assert.equal(cards, 0);
  } finally {
    Mount.defaultConsent = before;
  }
});
