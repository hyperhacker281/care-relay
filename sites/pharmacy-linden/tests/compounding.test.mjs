// Checks the second irreversible action, the compounding request, with the same
// spec-driven tests as the booking. Runs in its own process, with its own page.
// Run: node --test "sites/pharmacy-linden/tests/*.test.mjs"
import test from "node:test";
import { AgentifiedSiteTest, App, SPEC, assert } from "./site_harness.mjs";

/** The compounding request, as the spec-driven tests need it. */
SPEC.current = {
  action: "request_compounding",
  storedCount: () => App.page.store.data.compounding.length,
  /** Check that the base capsules are in stock, so a valid request would succeed. */
  async arrange(registry) {
    const state = await AgentifiedSiteTest.readState(registry);
    assert.ok(state.catalogue.find((view) => view.productId === "amox-250c").packsInStock >= 1);
  },
  args(state) {
    return {formulaId: "amox-liquid-250", quantity: 1, neededBy: "2026-11-27", hasPrescription: true};
  },
  refused(state) {
    const valid = SPEC.current.args(state);
    return [
      {...valid, hasPrescription: false},
      {...valid, quantity: 4},
      // Before the earliest ready date, Thursday 26 November.
      {...valid, neededBy: "2026-11-25"},
      {...valid, neededBy: "2027-01-10"},
      {...valid, neededBy: "2026-02-30"},
      // 5 bottles would need 5 packs of capsules; there are 4, and 3 is the most anyway.
      {...valid, formulaId: "levo-liquid-25", quantity: 3, neededBy: "2026-11-24"},
    ];
  },
  dialogCase(state) {
    const set = (values) => {
      for (const [id, value] of Object.entries(values)) {
        document.getElementById(id).value = value;
      }
    };
    return {
      fillForm: () => set({"compound-formula": "hydrocortisone-cream-1", "compound-quantity": "3", "compound-needed": "2026-12-20"}),
      clearForm: () => set({"compound-formula": "amox-liquid-250", "compound-quantity": "1", "compound-needed": ""}),
      args: {formulaId: "omep-liquid-10", quantity: 2, neededBy: "2026-12-01", hasPrescription: true},
      details: {
        "Preparation": "Omeprazole 10 mg/5 ml oral liquid (100 ml)",
        "Quantity": "2",
        "Price": "€34.80, paid in the shop",
        "Ready from": "Thu 26 Nov 2026",
        "Needed by": "Tue 1 Dec 2026",
        "Keeps": "Keep in the fridge, use within 28 days.",
        "Bring": "Bring the prescription and the code when you collect. Pay in the shop.",
      },
    };
  },
  async approved(result, before, registry) {
    const args = SPEC.current.args(before);
    assert.match(result.code, /^LCX-[A-Z0-9]{4}$/);
    assert.equal(result.price, "€16.50");
    assert.equal(result.readyFrom, "Thu 26 Nov 2026");
    const after = await AgentifiedSiteTest.readState(registry);
    assert.equal(after.latestOnThisPage.compounding.code, result.code);
    assert.equal(document.getElementById("compound-confirmation").hidden, false);
    const expected = {formulaId: args.formulaId, quantity: 1, neededBy: args.neededBy, readyBy: "2026-11-26", priceCents: 1650};
    assert.deepEqual(await App.page.store.compoundingRequest(result.code), {code: result.code, ...expected});
    // The page's own form, with the same input, stores the same record under another code.
    for (const [id, value] of Object.entries({"compound-formula": args.formulaId, "compound-quantity": "1", "compound-needed": args.neededBy})) {
      document.getElementById(id).value = value;
    }
    document.getElementById("compound-rx").checked = true;
    document.getElementById("compound-form").dispatch("submit");
    await AgentifiedSiteTest.settle();
    const byForm = (await AgentifiedSiteTest.readState(registry)).latestOnThisPage.compounding;
    assert.notEqual(byForm.code, result.code);
    assert.deepEqual(await App.page.store.compoundingRequest(byForm.code), {code: byForm.code, ...expected});
    assert.equal(document.getElementById("compound-rx").checked, false);
  },
};

test("the compounding request needs confirmation and a decline changes nothing", AgentifiedSiteTest.testIrreversibleActionNeedsConfirmation);
test("the compounding dialog shows the real call and changes nothing", AgentifiedSiteTest.testDialogShowsTheRealCall);
test("only the compounding dialog's confirm button confirms", AgentifiedSiteTest.testDialogAnswers);
test("a compounding request the site would refuse opens no dialog", AgentifiedSiteTest.testRefusedCallsOpenNoDialog);
test("a partner's compounding action gets the runtime's dialog", AgentifiedSiteTest.testPartnerActionGetsRuntimeDialog);
test("a chat form that bundles the compounding request runs nothing", AgentifiedSiteTest.testBundledFormRunsNothing);
// This one changes the page for good, so it runs last.
test("an approved compounding request stores the record", AgentifiedSiteTest.testApprovedIrreversibleCall);
