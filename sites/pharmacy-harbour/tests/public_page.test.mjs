import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { LiveTools } from "./live_tools.mjs";

// The public page shows information only (docs/ui-simplification.md): no product search, no
// stock, no prices, no shelf, no basket, no delivery places left. They live in the staff workspace or in the hub.
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
globalThis.document = StubDocument.fromHtml(html, "http://localhost:8080/");
globalThis.Option = StubOption;

/**
 * :return: {publicHtml, staffHtml}: the markup of the sections everybody sees, and of the ones
 *   only signed-in staff see (data-staff-only).
 */
function split() {
  const chunks = html.split(/(?=<section id=")/);
  const publicParts = [];
  const staffParts = [];
  for (const chunk of chunks.slice(1)) {
    (/^<section id="[^"]+"[^>]*data-staff-only/.test(chunk) ? staffParts : publicParts).push(chunk);
  }
  return {publicHtml: publicParts.join(""), staffHtml: staffParts.join("")};
}

class PublicPageTest {
  /** None of the removed tools' ids is in the markup. */
  static testNoLiveToolsInTheMarkup() {
    for (const id of LiveTools.IDS) {
      assert.ok(!html.includes(`id="${id}"`), `#${id} is a live tool and must not be on the page.`);
    }
  }

  /** The finder, the shelf and every stock or price line are only in the staff-only sections. */
  static testStockIsStaffOnly() {
    const {publicHtml, staffHtml} = split();
    for (const id of ["search-form", "search-result", "product-grid", "basket", "order-form", "stock-summary", "stock-check", "dispense-form", "rx-list"]) {
      assert.ok(!publicHtml.includes(`id="${id}"`), `#${id} must not be on the public page.`);
      assert.ok(staffHtml.includes(`id="${id}"`), `#${id} belongs in the staff workspace.`);
    }
  }

  /** The header holds the brand, the hub link and the staff sign-in link, and no section links. */
  static testHeaderHasNoSectionLinks() {
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.ok(!header.includes("<nav"), "The masthead has no section navigation.");
    const links = [...header.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(links.sort(), ["#signin", "./", "https://carerelay-hub.vercel.app"].sort());
  }

  /** The tabs are About, What we offer, Visit us, Get medicines, then sign-in, workspace, Shelf and Ask. */
  static testTabs() {
    const tabs = [...new Set([...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]))];
    assert.deepEqual(tabs, ["About", "What we offer", "Visit us", "Get medicines", "Staff sign in", "Pharmacy workspace", "Shelf", "Ask"]);
  }

  /** The workspace is Incoming, Check stock, Dispense, Done. */
  static testWorkspaceSteps() {
    const steps = [...html.matchAll(/data-step="([^"]+)" data-title="([^"]+)"/g)].map((match) => match[2]);
    assert.deepEqual(steps, ["Incoming", "Check stock", "Dispense", "Done"]);
  }

  /** The bill goes to the patient's claim basket: nothing says the pharmacy sends a claim to the insurer. */
  static testNoProviderToInsurerWording() {
    assert.doesNotMatch(html, /(sends?|sent)\s+(a |the |its |our )?(signed )?(insurer )?(claims?|bills?)\s*(directly )?(to (the |your |their )?insurer)?\s*automatically/i);
    assert.doesNotMatch(html, /sends? the insurer claim/i);
    assert.match(html, /Insurance is handled by the patient/);
  }

  /** The page script starts and fills the information without the tools' elements. */
  static async testPageStartsWithoutTheTools() {
    const { ShopStore } = await import("../js/shop-store.js");
    const { HarbourPage } = await import("../js/harbour-page.js");
    const page = new HarbourPage(document, new ShopStore());
    await page.start();
    assert.ok(document.getElementById("partner-links").children.length >= 2);
    assert.ok(document.getElementById("fact-address").textContent.length > 5);
    assert.equal(document.getElementById("lockers-list").children.length, 2);
    assert.doesNotMatch(document.getElementById("lockers-list").children[0].textContent, /boxes free/, "Free boxes are live availability.");
    // The delivery window picker is not on the page; rendering draws into a loose element.
    assert.ok(page.byId("windows-list"));
  }
}

test("the page carries none of the delivery window tools", PublicPageTest.testNoLiveToolsInTheMarkup);
test("the shop, the basket and the shelf are staff-only", PublicPageTest.testStockIsStaffOnly);
test("the header holds only the brand, the patient hub and staff sign in", PublicPageTest.testHeaderHasNoSectionLinks);
test("the tabs are the public ones, then sign-in, workspace, Shelf and Ask", PublicPageTest.testTabs);
test("the workspace is Incoming, Check stock, Dispense, Done", PublicPageTest.testWorkspaceSteps);
test("nothing says the pharmacy sends a claim to the insurer", PublicPageTest.testNoProviderToInsurerWording);
test("the page script starts without the tools' elements", PublicPageTest.testPageStartsWithoutTheTools);
