import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:8790";
const sketchId = process.env.SKETCH_ID;
const textureCount = Number(process.env.TEXTURE_COUNT ?? 12);
const soakMs = Number(process.env.TEXTURE_SOAK_MS ?? 120000);
if (!sketchId) throw new Error("Set SKETCH_ID to a disposable collaborative sketch containing u_tex0 through u_tex11");
if (!Number.isInteger(textureCount) || textureCount < 1 || !Number.isFinite(soakMs) || soakMs < 0) {
  throw new Error("TEXTURE_COUNT must be a positive integer and TEXTURE_SOAK_MS must be nonnegative");
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
const expected = {};
const contexts = [];

async function open(suffix = "") {
  const storageState = process.env[`STORAGE_STATE${suffix}`] ?? process.env.STORAGE_STATE;
  const context = await browser.newContext({ storageState });
  contexts.push(context);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  if (!storageState) {
    const username = process.env[`TEST_USERNAME${suffix}`] ?? process.env.TEST_USERNAME;
    const password = process.env[`TEST_PASSWORD${suffix}`] ?? process.env.TEST_PASSWORD;
    if (!username || !password) throw new Error("Set TEST_USERNAME and TEST_PASSWORD for disposable local accounts");
    await page.goto(`${baseUrl}/login`);
    await page.locator("#account-username").fill(username);
    await page.locator("#account-password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  }
  await page.goto(`${baseUrl}/sketch/${sketchId}`);
  await page.locator(".monaco-editor").waitFor({ state: "visible" });
  const back = page.locator("#code-editor-button");
  if (await back.isVisible()) await back.click();
  await page.locator('[data-texture-selector-uniform="u_tex0"]').waitFor();
  return page;
}

function picker(page, name) {
  return page.locator(".texture_picker").filter({ has: page.locator(`[data-texture-selector-uniform="${name}"]`) });
}

async function selectTexture(page, name, key) {
  const row = picker(page, name);
  if (!await row.locator(".texture_browser").isVisible()) {
    await row.locator(".texture_preview .ui_button").click();
  }
  await row.locator(`img[data-texture-key=${JSON.stringify(key)}]`).click();
  await page.waitForFunction(({ name, key }) => document.querySelector(`[data-texture-selector-uniform="${name}"]`)?.getAttribute("alt") === key, { name, key });
}

async function check(page, stage) {
  const actual = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".texture_picker")].map((row) => {
    const preview = row.querySelector("[data-texture-selector-uniform]");
    return [preview?.dataset.textureSelectorUniform, preview?.getAttribute("alt")];
  })));
  const changed = Object.keys(expected).filter((name) => actual[name] !== expected[name]);
  if (changed.length) throw new Error(`Texture assignments reverted ${stage}: ${JSON.stringify(changed.map((name) => ({ name, expected: expected[name], actual: actual[name] })))}`);
  if (errors.length) throw new Error(errors.join("\n"));
}

try {
  const owner = await open();
  const peer = await open("_2");
  await owner.waitForTimeout(1000);
  await picker(owner, "u_tex0").locator(".texture_preview .ui_button").click();
  await picker(owner, "u_tex0").locator(".texture_library img").first().waitFor();
  const keys = await picker(owner, "u_tex0").locator(".texture_library img[data-texture-key]").evaluateAll((images) => images.map((image) => image.dataset.textureKey));
  if (keys.length <= textureCount) throw new Error("Not enough library textures for the fixture");
  for (let index = 0; index < textureCount; index++) {
    const name = `u_tex${index}`;
    await selectTexture(owner, name, keys[index + 1]);
    expected[name] = keys[index + 1];
    await owner.waitForTimeout(1000);
    await check(owner, `after assigning ${name}`);
    await check(peer, `in the other browser after assigning ${name}`);
  }
  console.log(`${textureCount} texture assignments synchronized without reverting`);
  const input = peer.locator('.monaco-editor [role="textbox"][aria-label="Editor content"]').first();
  for (let iteration = 0; iteration < 24; iteration++) {
    await input.focus();
    await peer.locator(".view-line").filter({ hasText: /^\s*}\s*$/ }).last().click();
    await peer.keyboard.press("ArrowRight");
    await peer.keyboard.insertText(`\n// texture collaboration edit ${iteration}`);
    await peer.waitForTimeout(1500);
    await check(owner, `after remote edit ${iteration}`);
    await check(peer, `in the other browser after edit ${iteration}`);
    if (iteration % 8 === 7) console.log(`${iteration + 1} remote edits preserved texture assignments`);
  }
  const until = Date.now() + soakMs;
  let nextProgress = Date.now() + 30000;
  while (Date.now() < until) {
    await owner.waitForTimeout(Math.min(1000, until - Date.now()));
    await check(owner, "during the idle soak");
    await check(peer, "in the other browser during the idle soak");
    if (Date.now() >= nextProgress) {
      console.log("texture assignments remain intact during the idle soak");
      nextProgress += 30000;
    }
  }
  await selectTexture(peer, "u_tex0", keys[textureCount]);
  expected.u_tex0 = keys[textureCount];
  await peer.waitForTimeout(1000);
  await check(owner, "after the other user assigned a texture");
  await check(peer, "after assigning from the other browser");
  await peer.getByText("Debug", { exact: true }).click();
  await selectTexture(owner, "u_tex0", keys[0]);
  expected.u_tex0 = keys[0];
  await owner.waitForTimeout(15000);
  await check(owner, "while the other user's texture panel was hidden");
  await peer.getByText("Values", { exact: true }).click();
  await peer.waitForTimeout(1500);
  await check(owner, "after the other user reopened the texture panel");
  await check(peer, "after reopening the texture panel");
  console.log("collaborative texture assignments survived remote compilation, idle time, and edits from both browsers");
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
}
