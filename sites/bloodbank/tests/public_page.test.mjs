import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";

// The public page shows information only (docs/ui-simplification.md): no stock wall, no
// availability checker, no dispatch planner, no reserve form. They live in the staff workspace.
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
  /** The live tools are only in the staff-only sections. */
  static testLiveToolsAreStaffOnly() {
    const {publicHtml, staffHtml} = split();
    for (const id of ["stock-wall", "stock-rows", "check-form", "check-result", "plan-timeline", "plan-hospital", "reserve-form", "res-reference", "needs-list", "kpi-red", "reset-demo"]) {
      assert.ok(!publicHtml.includes(`id="${id}"`), `#${id} must not be on the public page.`);
      assert.ok(staffHtml.includes(`id="${id}"`), `#${id} belongs in the staff workspace.`);
    }
  }

  /** The header holds the brand, the hub link and the staff sign-in link, and no section links. */
  static testHeaderHasNoSectionLinks() {
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.ok(!header.includes("<nav"), "The masthead has no section navigation.");
    const links = [...header.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(links.sort(), ["#signin", "./", "https://hub.care.example.invalid"].sort());
  }

  /** The tabs are About, What we offer, Visit us, Get blood, then sign-in, the workspace, Stock and Ask. */
  static testTabs() {
    const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(tabs, ["About", "What we offer", "Visit us", "Get blood", "Staff sign in", "Blood centre workspace", "Stock", "Ask"]);
  }

  /** The workspace is Requests, Check stock, Reserve or dispatch. */
  static testWorkspaceSteps() {
    const steps = [...html.matchAll(/data-step="([^"]+)" data-title="([^"]+)"/g)].map((match) => match[2]);
    assert.deepEqual(steps, ["Requests", "Check stock", "Reserve or dispatch"]);
  }

  /** The static compatibility chart shows no stock numbers until staff sign in. */
  static async testChartHasNoStockForThePublic() {
    const { App } = await import("../js/app.js");
    await App.page.ready;
    const page = App.page;
    page.showCompat("red_cells", "O+");
    const detail = document.getElementById("compat-detail");
    const text = detail.children.map((node) => node.textContent).join(" ");
    assert.doesNotMatch(text, /in stock|compatible units/);
    page.showStockInChart(true);
    assert.match(document.getElementById("compat-detail").children.map((node) => node.textContent).join(" "), /compatible units on the shelf/);
    page.showStockInChart(false);
  }
}

test("the live tools are in the staff-only sections", PublicPageTest.testLiveToolsAreStaffOnly);
test("the header holds only the brand, the patient hub and staff sign in", PublicPageTest.testHeaderHasNoSectionLinks);
test("the tabs are the public ones, then sign-in, the workspace, Stock and Ask", PublicPageTest.testTabs);
test("the workspace is Requests, Check stock, Reserve or dispatch", PublicPageTest.testWorkspaceSteps);
test("the public compatibility chart shows no stock", PublicPageTest.testChartHasNoStockForThePublic);
