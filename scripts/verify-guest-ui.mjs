import assert from "node:assert/strict";
import { chromium } from "playwright";

// Use a built Pages app and a disposable local GALLERY database. No API mocks,
// app imports, seeded browser storage, or direct calls to the persistence layer.
const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:8799";
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: [
  "--enable-unsafe-swiftshader", "--disable-blink-features=FileSystemAccessLocal",
] });
const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 960 } });
const errors = new Set();
const writes = [];
context.setDefaultTimeout(15000);
context.on("page", page => page.on("pageerror", error => {
  console.error(page.url(), error.stack);
  errors.add(error.message);
}));
context.on("response", response => {
  const url = new URL(response.url());
  if (url.origin !== new URL(baseURL).origin) return;
  if (response.status() >= 500) errors.add(`${response.status()} ${url.pathname}`);
  if (url.pathname.startsWith("/api/") && response.request().method() !== "GET") writes.push(url.pathname);
});
let page = await context.newPage();
const click = selector => page.locator(selector).click();
const tab = list => click(`#library-tabs [data-list="${list}"]`);
const saved = () => page.locator('#code-save-sketch[title="No changes to save"]').waitFor();
const button = name => page.getByRole("button", { name, exact: true });
const code = "void main() { fragColor = vec4(0.25, 0.50, 0.75, 1.0); }";
try {
  assert.deepEqual(await context.storageState(), { cookies: [], origins: [] });
  await page.goto("/");
  await page.locator("#header-signin-name", { hasText: "Anonymous" }).waitFor();
  await page.getByText("No sketches here yet.", { exact: true }).waitFor();
  await button("Store on GitHub").click();
  await button("Connect GitHub").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await tab("class");
  await page.locator('#library-tabs [data-list="class"].active', { hasText: "Public Shaders" }).waitFor();
  await page.locator("#library-status", { hasText: "No sketches here yet." }).or(page.locator(".library-card-title").first()).first().waitFor();
  await tab("demos-class");
  await page.locator("#library-status", { hasText: "No demos here yet." }).or(page.locator(".library-card-title").first()).first().waitFor();
  await tab("my");
  await click("#header-signin");
  await click("#user-logout");
  await page.getByText("Continue as Anonymous").click();
  await page.locator("#browse-new").waitFor();
  console.log("PASS fresh homepage, anonymous browse, gallery and GitHub dialog");

  await click("#browse-new");
  await page.locator('.monaco-editor [role="textbox"]').first().focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(code);
  await page.locator(".view-lines").getByText(/0\.75/).first().waitFor();
  await click("#code-save-sketch");
  await page.waitForURL(/\/sketch\//);
  await saved();
  const shaderURL = page.url();
  await page.reload();
  await saved();
  await page.locator(".view-lines").getByText(/0\.75/).first().waitFor();
  await click("#header-browse");
  await tab("my");
  await page.locator(".library-card-actions").getByRole("button", { name: "Settings" }).click();
  const settings = page.locator("dialog.sketch-settings-popup");
  page.once("dialog", dialog => dialog.accept());
  await settings.getByRole("button", { name: "PUBLISH TO GALLERY" }).click();
  await settings.getByText("Connect GitHub before publishing.").waitFor();
  await settings.getByLabel("name", { exact: true }).fill("Evening sky");
  await settings.getByRole("button", { name: "SAVE SETTINGS", exact: true }).click();
  await page.locator(".library-card-title", { hasText: "Evening sky" }).waitFor();
  if (await settings.isVisible()) await page.keyboard.press("Escape");
  await page.locator(".library-card-title", { hasText: "Evening sky" }).click();
  await page.waitForURL(shaderURL);
  await saved();
  console.log("PASS shader edit, save, reload, rename and reopen");

  await click("#header-browse");
  await click("#browse-new-demo");
  await button("+ Add sketch at end").click();
  const picker = page.frameLocator(".demo-picker iframe");
  await picker.locator('#library-tabs [data-list="my"]').click();
  await picker.locator(".library-card-title", { hasText: "Evening sky" }).click();
  await page.locator(".demo-clip").first().waitFor();
  await click("#demo-sidebar-save");
  await page.waitForURL(/\/demo\//);
  await page.locator("#demo-sidebar-save:disabled:not(.dirty)").waitFor();
  const demoURL = page.url();
  await page.reload();
  await page.locator(".demo-clip").first().waitFor();
  assert.equal(await page.locator(".demo-clip").count(), 1);
  console.log("PASS new demo, shader picker, save and reload");

  await page.close();
  page = await context.newPage();
  await page.goto("/");
  await tab("demos");
  await click(".library-card-demo-play");
  const player = page.frameLocator(".demo-playback-popup iframe");
  await player.locator("#canvas").waitFor();
  await player.locator("#timecontrols-time", { hasText: /0:0[1-9]/ }).waitFor({ state: "attached" });
  await button("EDIT DEMO").click();
  await page.waitForURL(demoURL);
  await page.locator(".demo-clip").first().waitFor();
  await click("#header-browse");
  await tab("my");
  await page.locator(".library-card-title", { hasText: "Evening sky" }).waitFor();
  console.log("PASS new tab, demo playback, reopen editor and return to library");

  await click("#library-export-all");
  await page.locator("#export-select-all:enabled").check();
  assert.equal(await page.locator("#export-shaders input:checked").count(), 2);
  const download = page.waitForEvent("download");
  await click("#export-initiate");
  const zip = await download;
  assert.equal(await zip.failure(), null);
  assert.equal(zip.suggestedFilename(), "my-shaders.zip");
  assert.match(await page.locator("#export-status").innerText(), /Exported 2 of 2 items\.$/);
  await click("#export-close");
  console.log("PASS export of both local projects");

  const other = await browser.newPage({ baseURL });
  await other.goto("/");
  await other.getByText("No sketches here yet.", { exact: true }).waitFor();
  await other.locator('#library-tabs [data-list="demos"]').click();
  await other.getByText("No demos here yet.", { exact: true }).waitFor();
  await other.close();
  for (const [list, kind] of [["demos", "DEMO"], ["my", "SHADER"]]) {
    await tab(list);
    await page.locator(".library-card-actions").getByRole("button", { name: "Settings" }).click();
    page.once("dialog", dialog => dialog.accept());
    await button(`DELETE ${kind}`).click();
    await page.locator("#library-status", { hasText: /No .* here yet/ }).waitFor();
  }
  await page.reload();
  await page.getByText("No sketches here yet.", { exact: true }).waitFor();
  console.log("PASS delete local demo and shader");

  if (process.env.GALLERY_FIXTURES === "1") {
    await tab("class");
    await page.getByText("Fixture Sky", { exact: true }).click();
    await click("#code-save-sketch");
    await page.waitForURL(/\/sketch\/(?!gallery-)/);
    await saved();
    await click("#header-browse");
    await tab("demos-class");
    await page.getByText("Fixture Timeline", { exact: true }).click();
    await button("SHOW IN EDITOR").click();
    await page.locator(".demo-clip").first().waitFor();
    await click("#demo-sidebar-save");
    await page.waitForURL(/\/demo\/(?!gallery-)/);
    await page.locator("#demo-sidebar-save:disabled:not(.dirty)").waitFor();
    await page.reload();
    await page.locator(".demo-clip").first().waitFor();
    await page.locator(".demo-status", { hasText: "Buffered" }).first().waitFor({ state: "attached" });
    await click("#header-browse");
    await tab("demos");
    await page.getByText("Fixture Timeline", { exact: true }).waitFor();
    await tab("my");
    await page.locator(".library-card-title", { hasText: "Fixture Sky" }).nth(1).waitFor();
    console.log("PASS anonymous remixes of a public shader and demo, including a local dependency copy");
  }
  assert.deepEqual(writes, []);
  assert.deepEqual([...errors], []);
  console.log("PASS clean second profile, no account writes or server errors");
} catch (error) {
  console.error(page.url(), [...errors], writes, (await page.locator("body").innerText()).slice(0, 850));
  throw error;
} finally {
  await browser.close();
}
