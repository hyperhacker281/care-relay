import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { LiveTools } from "./live_tools.mjs";

// The public page shows information only (docs/ui-simplification.md): no live tool, no section
// links in the header, and the page script must start without the tools' elements.
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
globalThis.document = StubDocument.fromHtml(html, "http://localhost:8080/");
globalThis.Option = StubOption;

class PublicPageTest {
  /** None of the removed tools' ids is in the markup. */
  static testNoLiveToolsInTheMarkup() {
    for (const id of LiveTools.IDS) {
      assert.ok(!html.includes(`id="${id}"`), `#${id} is a live tool and must not be on the public page.`);
    }
  }

  /** The header holds the brand, the hub link and the staff sign-in link, and no section links. */
  static testHeaderHasNoSectionLinks() {
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.ok(!header.includes("<nav"), "The masthead has no section navigation.");
    const links = [...header.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(links.sort(), ["#signin", "./", "https://hub.care.example.invalid/"].sort());
  }

  /** The tabs are About, What we offer, Visit us, Get care, then the staff sign-in, workspaces and Ask. */
  static testPublicTabs() {
    const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(tabs, ["About", "What we offer", "Visit us", "Get care", "Staff sign in", "Doctor workspace", "Front desk", "Ask"]);
  }

  /** Nothing on the page says a provider sends anything to an insurer. */
  static testNoProviderToInsurerWording() {
    assert.doesNotMatch(html, /(sends?|sent)\s+(a |the |its |our )?(signed )?(claims?|bills?)\s+(directly )?to (the |your |their )?insurer/i);
    assert.match(html, /Insurance is handled by the patient: this bill is added to their claim basket\./);
  }

  /** The page script starts and fills the information without the live tools' elements. */
  static async testPageStartsWithoutTheTools() {
    const { ClinicPage } = await import("../js/clinic-page.js");
    const { ClinicStore } = await import("../js/clinic-store.js");
    const page = new ClinicPage(document, ClinicStore.forPage());
    await page.start();
    assert.equal(document.getElementById("doctor-list").children.length, 7);
    assert.equal(page.liveTools, false);
    assert.equal(page.nextChips.size, 0, "The doctor cards show no next-free time.");
    assert.ok(document.getElementById("hub-cta").href.startsWith("https://"));
  }
}

test("the public page carries none of the live tools", PublicPageTest.testNoLiveToolsInTheMarkup);
test("the header holds only the brand, the patient hub and staff sign in", PublicPageTest.testHeaderHasNoSectionLinks);
test("the tabs are the public ones, then sign-in, workspaces and Ask", PublicPageTest.testPublicTabs);
test("nothing says a provider sends anything to the insurer", PublicPageTest.testNoProviderToInsurerWording);
test("the page script starts without the tools' elements", PublicPageTest.testPageStartsWithoutTheTools);
