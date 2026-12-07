// Checks that Harbourside's network, manifest and actions work together, with the
// click and collect order as the irreversible action.
// Run: node --test "sites/pharmacy-harbour/tests/*.test.mjs"   (quote the glob)
import test from "node:test";
import { AgentifiedSiteTest, App, CHECK_ACTION, SPEC, assert, dispatchToolCall } from "./site_harness.mjs";
import { ScriptedModel } from "./scripted_model.mjs";

/**
 * :param fields: Values by element id.
 */
function fillForm(fields) {
  for (const [id, value] of Object.entries(fields)) {
    document.getElementById(id).value = value;
  }
}

/** The click and collect order, as the spec-driven tests need it. */
SPEC.current = {
  action: "place_order",
  storedCount: () => App.page.store.data.orders.length,
  /** Put 2 packs of paracetamol caplets in the basket, through the write action. */
  async arrange(registry) {
    if (App.page.basket["HS-2001"]) {
      return;
    }
    const plan = registry.prepare({kind: "action", action: AgentifiedSiteTest.ref(registry, "add_to_basket"), arguments: {sku: "HS-2001", quantity: 2}});
    const receipts = await registry.execute(plan, AgentifiedSiteTest.approve, "test-arrange");
    assert.equal(receipts[0].result.ok, true);
  },
  args(state) {
    return {collection: "locker", lockerId: "quay-street", expectedBasketVersion: state.basket.version};
  },
  refused(state) {
    const valid = SPEC.current.args(state);
    return [
      // A basket version the page has not reached.
      {...valid, expectedBasketVersion: valid.expectedBasketVersion + 1},
      // A locker order without a locker.
      {collection: "locker", expectedBasketVersion: valid.expectedBasketVersion},
    ];
  },
  dialogCase(state) {
    return {
      fillForm: () => fillForm({"order-collection": "locker", "order-locker": "station"}),
      clearForm: () => fillForm({"order-collection": "locker", "order-locker": "quay-street"}),
      args: {collection: "store", expectedBasketVersion: state.basket.version},
      details: {
        "Items": "2 × Harbour Paracetamol 500 mg caplets (€2.58)",
        "Total": "€2.58, paid when you collect",
        "Collect from": "At the counter, 22 Quay Street",
        "Ready from": "Tue 24 Nov 2026, from 10:00",
        "Held for": "48 hours",
      },
    };
  },
  async approved(result, before, registry) {
    assert.match(result.code, /^HSC-[A-Z0-9]{6}$/);
    assert.match(result.lockerPin, /^\d{4}$/);
    assert.equal(result.readyFrom, "Tue 24 Nov 2026, from 12:00");
    assert.equal(result.total, "€2.58");
    const after = await AgentifiedSiteTest.readState(registry);
    assert.deepEqual(after.basket.items, []);
    assert.equal(after.basket.version, before.basket.version + 1);
    assert.equal(after.catalogue.find((card) => card.sku === "HS-2001").packsInStock, 60 - 2);
    assert.equal(after.lockers.find((locker) => locker.lockerId === "quay-street").boxesFree, 11);
    assert.equal(after.latestOrderOnThisPage.code, result.code);
    assert.equal(document.getElementById("order-confirmation").hidden, false);
    const expected = {items: [{sku: "HS-2001", packs: 2}], collection: "locker", lockerId: "quay-street", totalCents: 258};
    assert.deepEqual(await App.page.store.order(result.code), {code: result.code, ...expected});
    // The page's own forms store the same order under another code.
    const card = document.getElementById("product-grid").children.find((item) => item.getAttribute("data-sku") === "HS-2001");
    const add = card.querySelectorAll("button")[0];
    add.dispatch("click");
    await AgentifiedSiteTest.settle();
    add.dispatch("click");
    await AgentifiedSiteTest.settle();
    assert.equal(document.getElementById("basket-count").textContent, "2");
    fillForm({"order-collection": "locker", "order-locker": "quay-street"});
    document.getElementById("order-error").textContent = "An earlier refusal.";
    document.getElementById("order-form").dispatch("submit");
    await AgentifiedSiteTest.settle();
    const byForm = (await AgentifiedSiteTest.readState(registry)).latestOrderOnThisPage;
    assert.notEqual(byForm.code, result.code);
    assert.deepEqual(await App.page.store.order(byForm.code), {code: byForm.code, ...expected});
    assert.equal(document.getElementById("order-error").textContent, "");
    // The tracker shows the steps and the locker PIN.
    const tracker = document.getElementById("order-confirmation");
    assert.equal(tracker.hidden, false);
    assert.deepEqual(tracker.children[2].children.map((step) => step.getAttribute("data-step")), ["done", "now", "next"]);
    assert.equal(tracker.children[3].children[1].textContent, byForm.lockerPin);
  },
};

/**
 * The catalogue search answers with generic equivalents and changes nothing.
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
  let result = await find({query: "atorvastatin 20 mg"});
  assert.deepEqual(result.matches.map((card) => [card.sku, card.packsInStock, card.price]), [["HS-1002", 18, "€4.95"]]);
  assert.deepEqual(result.genericEquivalents.map((card) => card.sku), ["HS-1001", "HS-1003", "HS-1004"]);
  result = await find({query: "EpiPen", strength: "0.3 mg"});
  assert.deepEqual(result.matches.map((card) => [card.sku, card.packsInStock, card.availability]), [["HS-1300", 3, "Few left"]]);
  result = await find({query: "amoxicillin oral suspension 250mg/5ml"});
  assert.deepEqual(result.matches.map((card) => [card.sku, card.packsInStock]), [["HS-1402", 0]]);
  assert.match(result.matches[0].supplyNote, /National shortage/);
  assert.deepEqual(result.genericEquivalents.map((card) => card.sku), ["HS-1400", "HS-1401"]);
  result = await find({query: "allergy"});
  assert.equal(result.matches.length, 4);
  result = await find({query: "rosuvastatin"});
  assert.equal(result.found, false);
  await assert.rejects(dispatchToolCall(ctx, entry, {query: "ab"}, null, []), /Invalid arguments/);
  assert.deepEqual(AgentifiedSiteTest.focusedIds(), []);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  assert.deepEqual(document.snapshot(), page);
}

/**
 * The basket writes change the basket at once, refuse what the site refuses, and move no
 * focus.
 */
async function testBasketWrites() {
  const loaded = await AgentifiedSiteTest.load();
  const registry = await AgentifiedSiteTest.registry();
  const ctx = AgentifiedSiteTest.context(loaded, registry, new ScriptedModel([]), AgentifiedSiteTest.approve);
  const add = await AgentifiedSiteTest.tool(loaded, ctx, "add_to_basket");
  const remove = await AgentifiedSiteTest.tool(loaded, ctx, "remove_from_basket");
  const before = await AgentifiedSiteTest.readState(registry);
  AgentifiedSiteTest.clearFocus();
  let receipt = await dispatchToolCall(ctx, add, {sku: "HS-2101", quantity: 1}, null, []);
  assert.equal(receipt.status, "succeeded");
  assert.deepEqual(receipt.result.basket.items.map((item) => [item.sku, item.packs]), [["HS-2101", 1]]);
  assert.equal(receipt.result.basket.total, "€4.59");
  assert.match(document.getElementById("basket-list").children[0].children[0].textContent, /Saline Nasal Spray/);
  receipt = await dispatchToolCall(ctx, add, {sku: "HS-2101", quantity: 4}, null, []);
  assert.equal(receipt.result.ok, false);
  assert.match(receipt.result.reason, /at most 4 packs/);
  // A prescription-only SKU is not in the schema.
  await assert.rejects(dispatchToolCall(ctx, add, {sku: "HS-1002", quantity: 1}, null, []), /Invalid arguments/);
  receipt = await dispatchToolCall(ctx, remove, {sku: "HS-2101"}, null, []);
  assert.deepEqual(receipt.result.basket.items, []);
  receipt = await dispatchToolCall(ctx, remove, {sku: "HS-2101"}, null, []);
  assert.equal(receipt.result.ok, false);
  assert.deepEqual(AgentifiedSiteTest.focusedIds(), []);
  const after = await AgentifiedSiteTest.readState(registry);
  assert.equal(after.basket.version, before.basket.version + 2);
  assert.equal(document.getElementById("basket-list").children[0].textContent, "Your basket is empty.");
  // The page's own add form refuses a prescription-only product with the site's reason.
  const reason = await App.page.addToBasket({sku: "HS-1002", quantity: 1});
  assert.match(reason.reason, /prescription only/);
}

/**
 * The state lists the aisles, lockers and delivery windows, and the page shows them.
 */
async function testStateShowsShop() {
  const registry = await AgentifiedSiteTest.registry();
  const state = await AgentifiedSiteTest.readState(registry);
  assert.equal(state.catalogue.length, 34);
  assert.deepEqual(state.lockers.map((locker) => [locker.lockerId, locker.boxesFree]), [["quay-street", 12], ["station", 8]]);
  // 10:00 is less than 2 hours away at 09:00, so the first window is 14:00.
  assert.equal(state.deliveryWindows[0].slotId, "2026-11-24@14-16");
  assert.equal(state.deliveryZones.find((zone) => zone.name === "Riverside and Weir Lane").fee, "€2.50");
  assert.equal(state.counterReady, "Tue 24 Nov 2026, from 10:00");
  assert.deepEqual(state.basket, {version: state.basket.version, items: [], total: "€0.00"});
  assert.equal(document.getElementById("stock-summary").textContent, "29 of 34 products in stock.");
  const grid = document.getElementById("product-grid");
  assert.equal(grid.children.length, 34);
  assert.equal(grid.children[0].className, "product");
  // Chips narrow the shelf, sort orders it, and the typed filter searches it.
  const chips = document.getElementById("category-chips").children;
  chips.find((chip) => chip.getAttribute("data-category") === "cold").dispatch("click");
  assert.deepEqual(document.getElementById("product-grid").children.map((card) => card.getAttribute("data-sku")), ["HS-2100", "HS-2101"]);
  document.getElementById("category-chips").children[0].dispatch("click");
  fillForm({"sort-select": "price-asc"});
  document.getElementById("sort-select").dispatch("change");
  const prices = document.getElementById("product-grid").children.map((card) => Number(card.children.at(-1).children[0].textContent.replace(/[^0-9]/g, "")));
  assert.equal(prices.length, 34);
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  fillForm({"sort-select": "featured", "search-query": "paracet"});
  document.getElementById("search-query").dispatch("input");
  assert.ok(document.getElementById("product-grid").children.every((card) => /Paracetamol/.test(card.children[2].textContent)));
  fillForm({"search-query": ""});
  document.getElementById("search-query").dispatch("input");
  document.getElementById("sort-select").dispatch("change");
  // Few-left and prescription badges.
  const badges = (sku) => document.getElementById("product-grid").children.find((card) => card.getAttribute("data-sku") === sku).children[0].children[0].children.map((badge) => badge.textContent);
  assert.deepEqual(badges("HS-1004"), ["Only 3 left", "Rx only"]);
  assert.deepEqual(badges("HS-1402"), ["Out of stock", "Rx only"]);
  assert.equal(document.getElementById("lockers-list").children.length, 2);
  assert.equal(document.getElementById("zone-fee-harbour").textContent, "Free");
  assert.equal(document.getElementById("zone-fee-outside").textContent, "Not served");
  // Tuesday 09:00 in Alderbrook: open, closing at 20:00.
  assert.equal(document.getElementById("open-badge").textContent, "Open now · closes at 20:00");
  assert.equal(document.getElementById("hours-list").children[1].className, "today");
}

/**
 * The page's own order form refuses an empty basket and changes nothing.
 */
async function testPageFormShowsRefusal() {
  const registry = await AgentifiedSiteTest.registry();
  const before = await AgentifiedSiteTest.readState(registry);
  fillForm({"order-collection": "store"});
  document.getElementById("order-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("order-error").textContent, /basket is empty/);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  fillForm({"order-collection": "locker", "staff-rx": "WS-RX-7F3K", "staff-code": "alderbrook-staff-demo"});
  document.getElementById("dispense-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /live server/);
  fillForm({"staff-rx": ""});
  document.getElementById("order-error").textContent = "";
  // Without the live server, Reset demo data and Mark collected change only this browser.
  fillForm({"staff-code": "alderbrook-staff-demo", "staff-order": "HSC-ZZZZZZ"});
  document.getElementById("staff-collect").dispatch("click");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /No order with that code/);
  fillForm({"staff-code": "alderbrook-staff-demo", "staff-order": ""});
  document.getElementById("staff-reset").dispatch("click");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /reset in this browser/);
  assert.equal((await AgentifiedSiteTest.readState(registry)).catalogue.find((card) => card.sku === "HS-2001").packsInStock, 60);
}

test("network is valid, has no demo mode and keeps its grounding and partner rules", AgentifiedSiteTest.testNetworkIsValid);
test("agentTools are local-only page actions or shared bridge actions, with no TODO left", AgentifiedSiteTest.testActionsMatchManifest);
test("front agent reads page state through a website tool", AgentifiedSiteTest.testReadActionRunsAsTool);
test("the catalogue search answers with generic equivalents and changes nothing", testFindMedicine);
test("the basket writes change the basket and refuse what the site refuses", testBasketWrites);
test("the state shows the aisles, lockers and delivery windows", testStateShowsShop);
test("the page's own form shows a refusal and changes nothing", testPageFormShowsRefusal);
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
test("an approved order stores the record", AgentifiedSiteTest.testApprovedIrreversibleCall);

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
