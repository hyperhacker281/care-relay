// Browser smoke test for the built single-origin demo.
// Docker (Playwright image): npm install --prefix /tmp/pw playwright@1.49.1, then run this file.
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "/tmp/pw/node_modules/playwright/index.mjs";

const ROOT = path.resolve("dist");
const OUT = path.resolve("demo-results");
const TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2"};
const server = http.createServer(async (req, res) => {
  try {
    let pathname = decodeURIComponent(new URL(req.url, "http://local").pathname);
    if (pathname.endsWith("/")) pathname += "index.html";
    const file = path.resolve(ROOT, `.${pathname}`);
    if (!file.startsWith(`${ROOT}${path.sep}`)) throw new Error("bad path");
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {"content-type": TYPES[path.extname(file)] || "application/octet-stream"});
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
});
await new Promise((resolve) => server.listen(4173, "127.0.0.1", resolve));

const browser = await chromium.launch({headless: true});
const errors = [];
const external = [];
const SITES = ["hub", "registry", "hospital", "clinic", "bloodbank", "donors", "pharmacy-linden", "pharmacy-harbour", "pharmacy-oakfield", "lab", "insurer"];

try {
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}, deviceScaleFactor: 1, reducedMotion: "reduce"});
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && !["127.0.0.1", "localhost", "fonts.googleapis.com", "fonts.gstatic.com"].includes(url.hostname)) {
      external.push(request.url());
    }
  });
  await page.goto("http://127.0.0.1:4173/", {waitUntil: "networkidle"});
  assert.equal(await page.locator("h1").innerText(), "Care,\nconnected.");
  await page.screenshot({path: path.join(OUT, "landing-desktop.png"), fullPage: true});
  // The tour must begin without a click once the map is in view.
  await page.locator(".relay-shell").scrollIntoViewIfNeeded();
  await page.waitForSelector(".message", {timeout: 8000});
  await page.getByRole("button", {name: /Pause/}).click();
  assert.ok((await page.locator(".message").count()) >= 1, "automatic tour produced no messages");
  await page.locator('#chapter-strip [data-act="1"] button').click();
  await page.waitForFunction(() => document.querySelectorAll(".message").length === 1);
  await page.getByRole("button", {name: "Next step"}).click();
  await page.waitForFunction(() => document.querySelectorAll(".message").length === 2);
  assert.match(await page.locator("#caption-text").innerText(), /free slots/);
  await page.screenshot({path: path.join(OUT, "relay-active.png"), fullPage: true});
  await page.locator("#grant-approve").click();
  assert.match(await page.locator("#grant-result").innerText(), /approved/);
  assert.equal(await page.locator(".site-row").count(), 11);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
  await page.setViewportSize({width: 390, height: 844});
  await page.goto("http://127.0.0.1:4173/", {waitUntil: "networkidle"});
  await page.screenshot({path: path.join(OUT, "landing-mobile.png"), fullPage: true});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1), "landing has horizontal overflow on mobile");
  await page.setViewportSize({width: 1440, height: 1000});

  for (const site of SITES) {
    const response = await page.goto(`http://127.0.0.1:4173/${site}/`, {waitUntil: "domcontentloaded"});
    assert.equal(response.status(), 200, site);
    await page.waitForTimeout(site === "hub" ? 1200 : 400);
    assert.equal(await page.evaluate(() => Boolean(window.CareRelayDemo)), true, `${site} has no local demo network`);
    assert.equal(await page.locator("h1").count() > 0, true, `${site} has no heading`);
    assert.equal(await page.locator("body").innerText().then((text) => text.includes("Failed to fetch")), false, `${site} has a network failure`);
    console.log(`PASS /${site}/ — ${await page.title()}`);
  }

  await page.goto("http://127.0.0.1:4173/hub/", {waitUntil: "networkidle"});
  // The original control loads the sample set at all ten orgs before signing in.
  await page.locator("#demo-data summary").click();
  await page.locator("#demo-load").click();
  await page.waitForFunction(() => document.getElementById("demo-message").textContent.includes("all 10 organisations"), {timeout: 10000});
  console.log("PASS demo data load across ten organisations");
  await page.locator("#signin-id").fill("CR-1003");
  await page.locator("#signin-password").fill("demo-rossi");
  await page.locator("#signin-form button[type=submit]").click();
  await page.waitForSelector("#signed-in:not([hidden])", {timeout: 10000});
  assert.match(await page.locator("#signed-in-name").innerText(), /Maria Rossi/);
  await page.locator("#tab-today").click();
  await page.waitForTimeout(250);
  assert.equal(await page.locator("#today").isVisible(), true);
  await page.locator("#tab-profile").click();
  await page.waitForTimeout(250);
  assert.match(await page.locator("#profile").innerText(), /Type 2 diabetes/);
  await page.locator("#tab-basket").click();
  await page.waitForTimeout(250);
  assert.match(await page.locator("#basket").innerText(), /€22.00/);
  await page.screenshot({path: path.join(OUT, "hub-signed-in.png"), fullPage: true});
  console.log("PASS CareID sign-in and Visits, My records, Claims tabs");

  // The sample-data control was exercised before sign-in, where the original page places it.
  assert.deepEqual(external, [], `Unexpected external requests: ${external.join("\n")}`);
  assert.deepEqual(errors, [], `Browser errors: ${errors.join("\n")}`);
  console.log("PASS no non-font external requests; no uncaught browser errors");
} finally {
  await browser.close();
  server.close();
}
