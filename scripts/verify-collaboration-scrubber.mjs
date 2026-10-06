import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://localhost:5173";
const sketchId = process.env.SKETCH_ID ?? "c6e3847d-f1e2-491a-a066-20593f06cb77";
const storageState = process.env.STORAGE_STATE;
const marker = `abc_scrubber_test_${Date.now()}`;

const browser = await chromium.launch();
const errors = [];

async function contextFor(suffix = "") {
  if (storageState) return browser.newContext({ storageState });
  const context = await browser.newContext();
  const page = await context.newPage();
  const username = process.env[`TEST_USERNAME${suffix}`] ?? process.env.TEST_USERNAME;
  const password = process.env[`TEST_PASSWORD${suffix}`] ?? process.env.TEST_PASSWORD;
  if (!username || !password) {
    throw new Error("Set STORAGE_STATE or TEST_USERNAME and TEST_PASSWORD");
  }
  await page.goto(`${baseUrl}/login`);
  await page.locator("#account-username").fill(username);
  await page.locator("#account-password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.close();
  return context;
}

async function openEditor(page) {
  await page.goto(`${baseUrl}/sketch/${sketchId}`);
  await page.locator(".monaco-editor").waitFor({ state: "visible", timeout: 20_000 });
  const button = page.locator("#code-editor-button");
  if (await button.isVisible()) await button.click();
  const input = page.locator(
    '.monaco-editor [role="textbox"][aria-label="Editor content"]',
  ).first();
  await input.waitFor({ state: "attached" });
  await input.focus();
  return input;
}

function watch(page, name) {
  page.on("pageerror", (error) => errors.push(`${name}: ${error.message}`));
}

let context1;
let context2;
let inserted = false;
try {
  context1 = await contextFor();
  context2 = await contextFor("_2");
  const page1 = await context1.newPage();
  const page2 = await context2.newPage();
  watch(page1, "user 1");
  watch(page2, "user 2");
  const input1 = await openEditor(page1);
  const input2 = await openEditor(page2);

  // Click the first number in the sketch's `vec3(0.37, ...)`, matching the
  // manual reproduction rather than relying on Monaco's platform-dependent
  // Find widget focus behaviour.
  const vectorLine = page1.locator(".view-line").filter({
    hasText: "vec3 col = vec3(0.37",
  }).first();
  await vectorLine.getByText("0.37", { exact: true }).click();
  await page1.locator(".code-scrubber").waitFor({ state: "visible" });
  // Visibility precedes completion of the temporary preview compilation.
  // Establish the user's steady open state before the collaborator edits.
  await page1.waitForTimeout(1000);
  if (!await page1.locator(".code-scrubber").isVisible()) {
    throw new Error("User 1's code scrubber did not remain open after its initial preview");
  }

  // A syntax error from the other client must propagate and fail compilation
  // without dismissing user 1's browser-local interaction.
  await input2.focus();
  await page2.keyboard.press("ControlOrMeta+End");
  await page2.keyboard.insertText(`\n${marker}\n`);
  inserted = true;
  await page1.locator("#code-status.error").waitFor({ state: "visible", timeout: 10_000 });
  if (!await page1.locator(".code-scrubber").isVisible()) {
    throw new Error("User 1's code scrubber closed after user 2 introduced a compile error");
  }

  const recursive = errors.find((message) => message.includes("deltaDecorations recursively"));
  if (recursive) throw new Error(recursive);
  console.log("collaboration scrubber remained open across a remote compile error");
} finally {
  // Collaborative edits are immediate, so always undo the deliberately bad
  // source before closing—even when an assertion above fails.
  if (inserted && context2) {
    const page = context2.pages().at(-1);
    await page?.locator(
      '.monaco-editor [role="textbox"][aria-label="Editor content"]',
    ).first().focus().catch(() => {});
    await page?.keyboard.press("ControlOrMeta+End").catch(() => {});
    await page?.keyboard.press("Backspace").catch(() => {});
    await page?.keyboard.press("Shift+Home").catch(() => {});
    await page?.keyboard.press("Backspace").catch(() => {});
    await page?.keyboard.press("Backspace").catch(() => {});
    await page?.waitForTimeout(1000).catch(() => {});
  }
  await context1?.close();
  await context2?.close();
  await browser.close();
}
