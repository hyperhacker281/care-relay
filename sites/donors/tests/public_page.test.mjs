import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { StubDocument } from "./stub_document.mjs";
import { StubOption } from "./stub_option.mjs";
import { LiveTools } from "./live_tools.mjs";

// The public page shows information only (docs/ui-simplification.md): no live "donors ready now"
// counts, no eligibility quiz, no sign-up form. The board moves into the staff workspace.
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

  /** The board of donors ready now is only in the staff workspace. */
  static testBoardIsStaffOnly() {
    const {publicHtml, staffHtml} = split();
    for (const id of ["ready-total", "board-groups", "area-map", "open-calls", "staff-requests"]) {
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

  /** The tabs are the public ones, then the staff sign-in, the workspace and Ask. */
  static testTabs() {
    const tabs = [...html.matchAll(/data-tab="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(tabs, ["About", "Why give blood", "How a call reaches you", "Sessions", "Become a donor", "Staff sign in", "Circle workspace", "Ask"]);
  }

  /** The workspace is Open requests, Match volunteers, Invite. */
  static testWorkspaceSteps() {
    const steps = [...html.matchAll(/data-step="([^"]+)" data-title="([^"]+)"/g)].map((match) => match[2]);
    assert.deepEqual(steps, ["Open requests", "Match volunteers", "Invite"]);
  }

  /** Becoming a donor is three steps that end at the patient hub. */
  static testBecomeADonorEndsAtTheHub() {
    const join = split().publicHtml.match(/<section id="join"[\s\S]*?<\/section>/)[0];
    assert.equal((join.match(/class="care-n"/g) || []).length, 3);
    assert.match(join, /Sign in with CareID at the patient hub/);
  }

  /** The page script starts and fills the sessions without the tools' elements. */
  static async testPageStartsWithoutTheTools() {
    const { CirclePage } = await import("../js/circle-page.js");
    const { LiveCircleStore } = await import("../js/circle-store.js");
    const page = new CirclePage(document, LiveCircleStore.create());
    await page.start();
    assert.equal(page.liveTools, false);
    assert.ok(document.getElementById("sessions-list").children.length >= 1, "The sessions show.");
  }
}

test("the page carries none of the live tools", PublicPageTest.testNoLiveToolsInTheMarkup);
test("the board of donors ready now is staff-only", PublicPageTest.testBoardIsStaffOnly);
test("the header holds only the brand, the patient hub and staff sign in", PublicPageTest.testHeaderHasNoSectionLinks);
test("the tabs are the public ones, then sign-in, the workspace and Ask", PublicPageTest.testTabs);
test("the workspace is Open requests, Match volunteers, Invite", PublicPageTest.testWorkspaceSteps);
test("becoming a donor is three steps that end at the patient hub", PublicPageTest.testBecomeADonorEndsAtTheHub);
test("the page script starts without the tools' elements", PublicPageTest.testPageStartsWithoutTheTools);
