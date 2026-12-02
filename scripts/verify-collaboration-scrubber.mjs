import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:5173";
const sketchId = process.env.SKETCH_ID ?? "c6e3847d-f1e2-491a-a066-20593f06cb77";
const storageState = process.env.STORAGE_STATE ?? "playwright/.auth/local-state.json";
const marker = `abc_scrubber_test_${Date.now()}`;

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];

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

async function remoteHighlights(page) {
  return page.locator('.monaco-editor [class*="yRemoteSelection"]').evaluateAll((nodes) => nodes.map((node) => {
    const style = getComputedStyle(node);
    return {
      className: node.className,
      visible: node.checkVisibility() && style.visibility !== "hidden",
      background: style.backgroundColor,
      border: style.borderLeftWidth,
    };
  }));
}

let context1;
let context2;
let inserted = false;
try {
  context1 = await browser.newContext({ storageState });
  context2 = await browser.newContext({ storageState: process.env.STORAGE_STATE_2 ?? storageState });
  const page1 = await context1.newPage();
  const page2 = await context2.newPage();
  watch(page1, "user 1");
  watch(page2, "user 2");
  const input1 = await openEditor(page1);
  const input2 = await openEditor(page2);

  const showOthers = page1.locator("#code-show-others-input");
  if (!await page1.locator("#code-show-others").isVisible()) {
    throw new Error("Browser 1 must be logged in as an admin for the show others regression");
  }
  await showOthers.check();
  await input2.focus();
  await page2.keyboard.press("ControlOrMeta+A");
  await page1.waitForFunction(() => [...document.querySelectorAll('.monaco-editor [class*="yRemoteSelection-"]')].some((node) => {
    const style = getComputedStyle(node);
    return node.checkVisibility() && style.backgroundColor !== "rgba(0, 0, 0, 0)";
  }));
  await showOthers.uncheck();
  const hiddenHighlights = await remoteHighlights(page1);
  if (hiddenHighlights.some((item) => item.visible && (item.background !== "rgba(0, 0, 0, 0)" || item.border !== "0px"))) {
    throw new Error(`Admin still sees remote highlights with show others off: ${JSON.stringify(hiddenHighlights)}`);
  }
  const assertOthersHidden = async (stage) => {
    const highlights = await remoteHighlights(page1);
    if (await showOthers.isChecked() || highlights.some((item) => item.visible && (item.background !== "rgba(0, 0, 0, 0)" || item.border !== "0px"))) {
      throw new Error(`Remote highlights returned ${stage}: ${JSON.stringify(highlights)}`);
    }
  };
  for (let iteration = 0; iteration < 3; iteration++) {
    await input1.focus();
    await assertOthersHidden("when focusing the editor");
    await page1.keyboard.press("ControlOrMeta+Enter");
    await page1.locator("#code-status.ok").waitFor({ state: "visible" });
    await page1.waitForTimeout(200);
    await assertOthersHidden("after compiling");
    await showOthers.focus();
    await assertOthersHidden("when leaving the editor");
    await input1.focus();
    await assertOthersHidden("when refocusing after compiling");
  }
  await page1.locator("#code-font-inc").click();
  await assertOthersHidden("after changing the font size");
  await page1.locator("#code-font-dec").click();
  await showOthers.check();
  await page1.waitForFunction(() => [...document.querySelectorAll(".yRemoteSelection")].some((node) => node.checkVisibility() && getComputedStyle(node).backgroundColor !== "rgba(0, 0, 0, 0)"));
  await showOthers.uncheck();
  await assertOthersHidden("after toggling show others back off");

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
  await page1.evaluate(() => {
    window.scrubberDetached = false;
    const popup = document.querySelector(".code-scrubber");
    window.scrubberObserver = new MutationObserver((records) => {
      if (records.some((record) => [...record.removedNodes].some((node) => node === popup || node.contains?.(popup)))) {
        window.scrubberDetached = true;
      }
    });
    window.scrubberObserver.observe(popup.parentElement, { childList: true });
  });

  // A syntax error from the other client must propagate and fail compilation
  // without dismissing user 1's browser-local interaction.
  await input2.focus();
  await page2.locator(".view-line").filter({ hasText: /^\s*}\s*$/ }).last().click();
  await page2.keyboard.press("ArrowRight");
  await page2.keyboard.insertText(`\n${marker}\n`);
  inserted = true;
  await page1.locator("#code-status.error").waitFor({ state: "visible", timeout: 10_000 });
  if (!await page1.locator(".code-scrubber").isVisible()) {
    throw new Error("User 1's code scrubber closed after user 2 introduced a compile error");
  }
  if (await page1.evaluate(() => window.scrubberDetached)) {
    throw new Error("Remote compilation detached the open scrubber");
  }
  const updatedHighlights = await remoteHighlights(page1);
  if (updatedHighlights.some((item) => item.visible && (item.background !== "rgba(0, 0, 0, 0)" || item.border !== "0px"))) {
    throw new Error(`Remote edit restored hidden highlights: ${JSON.stringify(updatedHighlights)}`);
  }

  if (errors.length) throw new Error(errors.join("\n"));
  console.log("collaboration scrubber remained open across a remote compile error");
  console.log("admin show others off hid remote selections and cursors across a remote edit");
} finally {
  // Collaborative edits are immediate, so always undo the deliberately bad
  // source before closing—even when an assertion above fails.
  try {
    if (inserted && context2) {
      const page = context2.pages().at(-1);
      if (page) {
        await page.locator(".view-line").filter({ hasText: marker }).click();
        await page.keyboard.press("Home");
        await page.keyboard.press("Shift+End");
        await page.keyboard.press("Backspace");
        await page.waitForFunction((value) => !document.querySelector(".monaco-editor .view-lines")?.textContent.includes(value), marker);
      }
    }
  } finally {
    await context1?.close();
    await context2?.close();
    await browser.close();
  }
}
