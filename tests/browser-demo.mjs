import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const baseURL = process.env.BASE_URL || "http://127.0.0.1:8080";
const localOrigin = new URL(baseURL).origin;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: {width: 1440, height: 1100},
  reducedMotion: "reduce",
  colorScheme: "light",
});
const outbound = [];
const pageErrors = [];
const badLocalResponses = [];
await context.route("**/*", async (route) => {
  const url = route.request().url();
  if (url.startsWith(`${localOrigin}/`) || url === localOrigin) {
    return route.continue();
  }
  outbound.push(url);
  return route.abort("blockedbyclient");
});

try {
  const page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("response", (response) => {
    if (response.url().startsWith(localOrigin) && response.status() >= 400) {
      badLocalResponses.push(`${response.status()} ${response.url()}`);
    }
  });

  await page.goto(baseURL, {waitUntil: "networkidle"});
  await page.locator("#department-list button").first().waitFor({state: "attached"});
  assert.match(await page.locator("#demo-note").textContent(), /Synthetic demo/);
  assert.equal(await page.locator("#department-list button").count(), 7);
  assert.equal(await page.locator("link[href^='http'], script[src^='http'], a[href^='http']").count(), 0);

  await page.getByRole("button", {name: "Dark signs", exact: true}).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.getByRole("button", {name: "Light signs", exact: true}).click();

  await page.getByRole("tab", {name: "Care & availability", exact: true}).click();
  await page.locator('button[data-department="cardiology"]').click();
  await page.locator("#dept-panel").waitFor({state: "visible"});
  assert.match(await page.locator("#dept-panel").textContent(), /Dr Helena Marsh/);
  await page.locator("#slot-department").selectOption("cardiology");
  await page.locator("#slot-language").fill("Polish");
  await page.getByRole("button", {name: "Find synthetic times", exact: true}).click();
  await page.locator("#slot-result li").first().waitFor();
  assert.ok(await page.locator("#slot-result li").count() > 0);
  assert.match(await page.locator("#slot-result").textContent(), /read-only/);

  await page.locator('a[href="#signin"]').first().click();
  await page.locator("#staff-code").fill("wrong");
  await page.getByRole("button", {name: "Open synthetic workspace", exact: true}).click();
  assert.match(await page.locator("#staff-error").textContent(), /visible front-desk demo code/);
  await page.locator("#staff-code").fill("front-desk-demo");
  await page.getByRole("button", {name: "Open synthetic workspace", exact: true}).click();
  await page.locator("#staff-panel").waitFor({state: "visible"});
  assert.equal(await page.locator("#staff-appointments tr").count(), 3);

  await page.locator("#status-wait").fill("95");
  await page.locator("#status-patients").fill("7");
  await page.getByRole("button", {name: "Update synthetic status", exact: true}).click();
  assert.match(await page.locator("#staff-message").textContent(), /updated locally/);
  await page.getByRole("tab", {name: "Public page", exact: true}).click();
  assert.equal(await page.locator("#er-wait").textContent(), "about 1 h 35 min");
  await page.getByRole("tab", {name: "Front desk", exact: true}).click();

  await page.getByRole("button", {name: "Mark completed", exact: true}).first().click();
  assert.match(await page.locator("#staff-message").textContent(), /DEMO-BILL-001/);
  assert.equal(await page.locator("#staff-claims tr").count(), 1);

  await page.getByText("Local blood requests", {exact: true}).click();
  await page.locator("#blood-urgency").selectOption("routine");
  await page.getByRole("button", {name: "Record local request", exact: true}).click();
  assert.match(await page.locator("#staff-message").textContent(), /DEMO-BLOOD-002/);
  assert.equal(await page.locator("#staff-blood tr").count(), 1);

  await page.reload({waitUntil: "networkidle"});
  await page.locator('a[href="#signin"]').first().click();
  await page.locator("#staff-code").fill("front-desk-demo");
  await page.getByRole("button", {name: "Open synthetic workspace", exact: true}).click();
  await page.locator("#staff-panel").waitFor({state: "visible"});
  assert.equal(await page.locator("#staff-claims tr").count(), 1);
  assert.equal(await page.locator("#staff-blood tr").count(), 1);

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", {name: "Reset demo data", exact: true}).click();
  assert.match(await page.locator("#staff-message").textContent(), /Demo data reset: 3 seeded appointments/);
  assert.match(await page.locator("#staff-blood").textContent(), /No blood requests yet/);
  assert.match(await page.locator("#staff-claims").textContent(), /No synthetic bills yet/);
  assert.equal(await page.locator("#staff-appointments tr").count(), 3);
  await page.getByRole("tab", {name: "Public page", exact: true}).click();
  assert.equal(await page.locator("#er-wait").textContent(), "about 45 min");
  await page.getByRole("tab", {name: "Front desk", exact: true}).click();
  await page.getByRole("button", {name: "Close workspace", exact: true}).click();
  await page.getByRole("tab", {name: "About", exact: true}).click();
  await page.evaluate(() => window.scrollTo(0, 0));

  await mkdir(new URL("../docs/", import.meta.url), {recursive: true});
  await page.screenshot({path: new URL("../docs/demo-preview.png", import.meta.url).pathname, fullPage: false});

  await page.setViewportSize({width: 390, height: 844});
  await page.goto(baseURL, {waitUntil: "networkidle"});
  const sizes = await page.evaluate(() => ({width: innerWidth, content: document.documentElement.scrollWidth}));
  assert.ok(sizes.content <= sizes.width, `mobile page overflow: ${sizes.content}px > ${sizes.width}px`);

  assert.deepEqual(outbound, [], `unexpected outbound requests: ${outbound.join(", ")}`);
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`);
  assert.deepEqual(badLocalResponses, [], `bad local responses: ${badLocalResponses.join(", ")}`);
  console.log(JSON.stringify({
    result: "PASS",
    checks: ["local assets", "synthetic notice", "theme", "department", "slot filter", "wrong code", "front desk", "status update", "visit completion", "blood request", "reload persistence", "reset", "desktop screenshot", "mobile overflow"],
    outboundRequests: outbound.length,
    pageErrors: pageErrors.length,
    badLocalResponses: badLocalResponses.length,
    screenshot: new URL("../docs/demo-preview.png", import.meta.url).pathname,
  }, null, 2));
} finally {
  await browser.close();
}
