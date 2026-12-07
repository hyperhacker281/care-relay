// Checks that Oakfield's network, manifest and actions work together, with the ward
// courier as the irreversible action.
// Run: node --test "sites/pharmacy-oakfield/tests/*.test.mjs"   (quote the glob)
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

/** The ward courier, as the spec-driven tests need it. */
SPEC.current = {
  action: "request_ward_courier",
  storedCount: () => App.page.store.data.couriers.length,
  /** The courier takes everything as arguments: check the inhalers are on hand. */
  async arrange(registry) {
    const state = await AgentifiedSiteTest.readState(registry);
    assert.ok(state.formulary.find((line) => line.code === "OAK-SAL100").packsOnHand >= 2);
  },
  args(state) {
    return {wardId: "agh-ward-4b", wardReference: "W4B-0193", code: "OAK-SAL100", packs: 2, urgency: "stat", expectedVersion: state.version};
  },
  refused(state) {
    const valid = SPEC.current.args(state);
    return [
      // A name, not a reference.
      {...valid, wardReference: "JaneSmith"},
      {...valid, wardReference: "W4B 0193"},
      // More than one courier carries.
      {...valid, packs: 6},
      // None on hand: adrenaline 0.3 mg.
      {...valid, code: "OAK-ADR030", packs: 1},
      // More than on hand: 2 bottles of amoxicillin suspension.
      {...valid, code: "OAK-AMX250S", packs: 3},
      {...valid, expectedVersion: valid.expectedVersion + 1},
    ];
  },
  dialogCase(state) {
    return {
      fillForm: () => fillForm({"courier-ref": "OTHER-1", "courier-packs": "4"}),
      clearForm: () => fillForm({"courier-ref": "", "courier-packs": "1"}),
      args: {wardId: "agh-childrens", wardReference: "  PAED-0042 ", code: "OAK-AMX250S", packs: 1, urgency: "urgent", expectedVersion: state.version},
      details: {
        "Ward": "Children's ward, Alderbrook General Hospital",
        "Ward reference": "PAED-0042",
        "Medicine": "1 × Amoxicillin 250 mg/5 ml oral suspension, 100 ml",
        "Speed": "Urgent",
        "Delivery": "Leaves within 45 minutes, at the ward within 90 minutes.",
        "Charge": "€5.80, to the hospital's account",
      },
    };
  },
  async approved(result, before, registry) {
    const args = SPEC.current.args(before);
    assert.match(result.code, /^OAK-C-[A-Z0-9]{4}$/);
    assert.equal(result.delivery, "Leaves within 15 minutes, at the ward within 30 minutes.");
    const after = await AgentifiedSiteTest.readState(registry);
    assert.equal(after.version, before.version + 1);
    assert.equal(after.formulary.find((line) => line.code === "OAK-SAL100").packsOnHand, 9 - 2);
    assert.equal(after.latestCourierOnThisPage.code, result.code);
    assert.equal(document.getElementById("courier-confirmation").hidden, false);
    const expected = {wardId: args.wardId, wardReference: "W4B-0193", lineCode: "OAK-SAL100", packs: 2, urgency: "stat"};
    assert.deepEqual(await App.page.store.courier(result.code), {code: result.code, ...expected});
    // The page's own form, with spaces around the reference, stores the same request.
    fillForm({"courier-ward": args.wardId, "courier-ref": " W4B-0193  ", "courier-code": args.code, "courier-packs": "2", "courier-urgency": "stat"});
    document.getElementById("courier-error").textContent = "An earlier refusal.";
    document.getElementById("courier-form").dispatch("submit");
    await AgentifiedSiteTest.settle();
    const byForm = (await AgentifiedSiteTest.readState(registry)).latestCourierOnThisPage;
    assert.notEqual(byForm.code, result.code);
    assert.deepEqual(await App.page.store.courier(byForm.code), {code: byForm.code, ...expected});
    assert.equal(document.getElementById("courier-error").textContent, "");
    assert.equal(document.getElementById("courier-ref").value, "");
  },
};

/**
 * The search answers with the shortage register and emergency rule, and changes nothing.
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
  assert.deepEqual(result.matches.map((view) => [view.code, view.packsOnHand, view.level]), [["OAK-ATV20", 3, "Below reorder level"]]);
  assert.match(result.matches[0].shortage, /Delivery delayed/);
  assert.deepEqual(result.sameMedicineInStock.map((view) => view.code), ["OAK-ATV10", "OAK-ATV40"]);
  assert.equal(result.emergencySupply.maxSupply, "up to 7 days");
  result = await find({query: "amoxicillin oral suspension 250mg/5ml"});
  assert.deepEqual(result.matches.map((view) => [view.code, view.packsOnHand]), [["OAK-AMX250S", 2]]);
  assert.equal(result.inStock, true);
  assert.equal(result.shortages[0].status, "National shortage");
  assert.equal(result.emergencySupply.allowed, false);
  result = await find({query: "EpiPen", strength: "0.3 mg"});
  assert.deepEqual(result.matches.map((view) => [view.code, view.packsOnHand]), [["OAK-ADR030", 0]]);
  result = await find({query: "rosuvastatin"});
  assert.equal(result.found, false);
  await assert.rejects(dispatchToolCall(ctx, entry, {query: "ab"}, null, []), /Invalid arguments/);
  assert.deepEqual(AgentifiedSiteTest.focusedIds(), []);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  assert.deepEqual(document.snapshot(), page);
}

/**
 * The emergency supply check gives the rule, the conditions and the night hatch.
 */
async function testEmergencySupply() {
  const loaded = await AgentifiedSiteTest.load();
  const registry = await AgentifiedSiteTest.registry();
  const ctx = AgentifiedSiteTest.context(loaded, registry, new ScriptedModel([]), AgentifiedSiteTest.approve);
  const entry = await AgentifiedSiteTest.tool(loaded, ctx, "check_emergency_supply");
  const check = async (medicine) => (await dispatchToolCall(ctx, entry, {medicine: medicine}, null, [])).result;
  let result = await check("levothyroxine");
  assert.equal(result.allowed, true);
  assert.equal(result.maxSupply, "up to 7 days");
  assert.equal(result.conditions.length, 4);
  assert.match(result.openNow, /night hatch/);
  result = await check("amoxicillin");
  assert.equal(result.allowed, false);
  assert.match(result.why, /Antibiotics/);
  result = await check("paracetamol");
  assert.equal(result.maxSupply, "no prescription needed");
  result = await check("xyz123");
  assert.equal(result.ok, false);
  // The page's own form shows the same answer.
  fillForm({"supply-medicine": "salbutamol"});
  document.getElementById("supply-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("supply-result").children[0].textContent, /Salbutamol: can be supplied in an emergency, 1 inhaler/);
}

/**
 * The state shows the night board, the open status and the shortage register.
 */
async function testStateShowsBoard() {
  const registry = await AgentifiedSiteTest.registry();
  const state = await AgentifiedSiteTest.readState(registry);
  assert.equal(state.formulary.length, 23);
  assert.match(state.openNow, /night window/);
  assert.equal(state.now, "Tue 24 Nov 2026, 02:00");
  assert.deepEqual(state.shortageRegister.map((entry) => entry.code), ["OAK-AMX250S", "OAK-ADR030", "OAK-ATV20"]);
  assert.equal(state.latestCourierOnThisPage, null);
  assert.equal(document.getElementById("formulary-rows").children.length, 23);
  assert.equal(document.getElementById("shortage-rows").children.length, 3);
  assert.equal(document.getElementById("stock-summary").textContent, "2 of 23 lines out tonight.");
  assert.match(document.getElementById("open-status").textContent, /ring the bell/);
}

/**
 * The page's own courier form shows the site's reason and changes nothing.
 */
async function testPageFormShowsRefusal() {
  const registry = await AgentifiedSiteTest.registry();
  const before = await AgentifiedSiteTest.readState(registry);
  fillForm({"courier-ref": "Jane Smith"});
  document.getElementById("courier-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("courier-error").textContent, /Never a patient's name/);
  assert.deepEqual(await AgentifiedSiteTest.readState(registry), before);
  fillForm({"courier-ref": "", "staff-rx": "WS-RX-7F3K", "staff-code": "alderbrook-staff-demo"});
  document.getElementById("dispense-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /live server/);
  fillForm({"staff-rx": ""});
  document.getElementById("courier-error").textContent = "";
}

/**
 * The hero clock, the night mode, the courier timeline, the departures board and the wizard.
 */
async function testNightDesign() {
  await App.page.ready;
  assert.equal(document.getElementById("clock-time").textContent, "02:00");
  assert.equal(document.getElementById("mode-label").textContent, "NIGHT HATCH");
  assert.match(document.getElementById("mode-detail").textContent, /reopens at 07:00 \(in 5 h 00 min\)/);
  assert.equal(document.getElementById("dial-now").getAttribute("style"), "--now: 8.33%");
  const timeline = document.getElementById("courier-timeline").children;
  assert.deepEqual(timeline.map((item) => item.children[0].children[1].textContent), ["Leaves by 02:15 · at the ward by 02:30", "Leaves by 02:45 · at the ward by 03:30", "Next run 07:00"]);
  timeline[1].children[0].dispatch("click");
  assert.equal(document.getElementById("courier-urgency").value, "urgent");
  assert.equal(document.getElementById("courier-timeline").children[1].children[0].getAttribute("aria-pressed"), "true");
  document.getElementById("courier-urgency").value = "stat";
  App.page.renderTimeline();
  const first = document.getElementById("shortage-rows").children[0];
  assert.equal(first.children.length, 5);
  assert.equal(first.children[1].getAttribute("aria-label"), "2026-10-06");
  assert.equal(first.children[1].children[0].children.length, 10);
  assert.equal(first.children[4].children[0].textContent, "NATIONAL SHORTAGE");
  assert.equal(document.getElementById("supply-picks").children.length, 9);
  document.getElementById("supply-picks").children[0].dispatch("click");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("supply-result").children[0].textContent, /Atorvastatin: can be supplied in an emergency, up to 7 days/);
  assert.equal(document.getElementById("wiz-step-3").getAttribute("aria-current"), "step");
  fillForm({"supply-medicine": "amoxicillin"});
  document.getElementById("supply-form").dispatch("submit");
  await AgentifiedSiteTest.settle();
  assert.equal(document.getElementById("wiz-step-2").getAttribute("aria-current"), "step");
  fillForm({"supply-medicine": ""});
}

/**
 * The staff desk's reset puts this browser's demo stock back and needs the staff code.
 */
async function testResetDemo() {
  const registry = await AgentifiedSiteTest.registry();
  const before = await AgentifiedSiteTest.readState(registry);
  await App.page.store.dispatchCourier({wardId: "agh-ed", wardReference: "ED-1", lineCode: "OAK-AMX250S", packs: 1, urgency: "stat"});
  document.getElementById("staff-reset").dispatch("click");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /Give the staff code/);
  fillForm({"staff-code": "alderbrook-staff-demo"});
  document.getElementById("staff-reset").dispatch("click");
  await AgentifiedSiteTest.settle();
  assert.match(document.getElementById("staff-result").textContent, /Demo data reset in this browser: 23 lines restocked/);
  assert.equal(document.getElementById("staff-code").value, "");
  const after = await AgentifiedSiteTest.readState(registry);
  assert.equal(after.formulary.find((line) => line.code === "OAK-AMX250S").packsOnHand, 2);
  assert.deepEqual(App.page.store.data.couriers, []);
  assert.equal(after.version, before.version + 2);
  document.getElementById("staff-result").textContent = "";
}

test("network is valid, has no demo mode and keeps its grounding and partner rules", AgentifiedSiteTest.testNetworkIsValid);
test("agentTools are local-only page actions or shared bridge actions, with no TODO left", AgentifiedSiteTest.testActionsMatchManifest);
test("front agent reads page state through a website tool", AgentifiedSiteTest.testReadActionRunsAsTool);
test("the search answers with shortages and the emergency rule, and changes nothing", testFindMedicine);
test("the emergency supply check gives the rule and the night hatch", testEmergencySupply);
test("the state shows the night board and the shortage register", testStateShowsBoard);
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
test("the night design shows the clock, the courier timeline, the departures board and the wizard", testNightDesign);
test("the staff desk resets the demo data", testResetDemo);
// This one changes the page for good, so it runs last.
test("an approved courier stores the request", AgentifiedSiteTest.testApprovedIrreversibleCall);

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
