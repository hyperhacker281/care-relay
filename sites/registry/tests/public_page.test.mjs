import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";

// The registry stays public (register, certificate list, site check, signed-message check, ledger)
// but follows the same layout rules as every site (docs/ui-simplification.md): no section links in
// the header, one tab bar, and the verification desk behind a staff sign-in.
const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
globalThis.document = StubDocument.fromHtml(html, "http://localhost:8080/");
globalThis.Option = StubOption;

class PublicPageTest {
  /** The header holds the brand, the hub link and the staff sign-in link, and no section links. */
  static testHeaderHasNoSectionLinks() {
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.ok(!header.includes("<nav"), "The masthead has no section navigation.");
    const links = [...header.matchAll(/<a [^>]*href="([^"]*)"/g)].map((match) => match[1]);
    assert.deepEqual(links.sort(), ["#signin", "./", "https://carerelay-hub.vercel.app"].sort());
  }

  /** The tabs are About, Register, Check a site, Ledger, then the staff sign-in, the desk and Ask. */
  static testTabs() {
    const tabs = [...new Set([...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]))];
    assert.deepEqual(tabs, ["About", "Register", "Check a site", "Ledger", "Staff sign in", "Verification desk", "Ask"]);
  }

  /** The desk is a three-step flow that only a signed-in clerk sees. */
  static testDeskIsThreeSteps() {
    assert.match(html, /id="desk"[^>]*data-staff-only/);
    const steps = [...html.matchAll(/data-step="([^"]+)" data-title="([^"]+)"/g)].map((match) => match[2]);
    assert.deepEqual(steps, ["Applications", "Check", "Approve or reject"]);
  }

  /** Nothing on the page says a provider sends anything to an insurer. */
  static testNoProviderToInsurerWording() {
    assert.doesNotMatch(html, /(sends?|sent)\s+(a |the |its |our )?(signed )?(claims?|bills?)\s+(directly )?to (the |your |their )?insurer/i);
  }

  /** The page script fills the public register without the desk. */
  static async testPageStarts() {
    const { App } = await import("../js/app.js");
    await App.page.ready;
    assert.ok(document.getElementById("dir-list").children.length >= 5, "The register lists the providers.");
    assert.ok(document.getElementById("changelog-list").children.length >= 1, "The ledger shows decisions.");
  }
}

test("the header holds only the brand, the patient hub and staff sign in", PublicPageTest.testHeaderHasNoSectionLinks);
test("the tabs are the public ones, then sign-in, the desk and Ask", PublicPageTest.testTabs);
test("the verification desk is three steps behind the staff sign-in", PublicPageTest.testDeskIsThreeSteps);
test("nothing says a provider sends anything to the insurer", PublicPageTest.testNoProviderToInsurerWording);
test("the page script fills the register", PublicPageTest.testPageStarts);
