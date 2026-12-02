import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { chromium } from "playwright";
import { createLocalAtprotoSession, localOrigin, useLocalAtprotoSession } from "./fixtures/atproto-session.mjs";

if (process.argv.length > 2) throw new Error("This helper accepts no arguments and requires a local server");
const origin = localOrigin(process.env.BASE_URL ?? "http://127.0.0.1:8788");
const handle = process.env.TEST_ATPROTO_HANDLE;
const output = process.env.STORAGE_STATE ?? "playwright/.auth/local-state.json";
const browser = await chromium.launch({ headless: !handle, executablePath: process.env.CHROME_PATH || undefined });

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  if (handle) {
    await page.goto(`${origin}/login?return=%2Fbrowse`);
    await page.locator("#account-handle").fill(handle);
    await page.getByRole("button", { name: "Sign in with atproto", exact: true }).click();
    await page.waitForURL(`${origin}/browse`, { timeout: 180_000 });
    const response = await context.request.get(`${origin}/api/auth/me`);
    if (!response.ok() || !(await response.json()).user) throw new Error("AT Protocol sign-in did not create an app session");
  } else {
    await useLocalAtprotoSession(context, origin, createLocalAtprotoSession());
    await page.goto(`${origin}/browse`);
    await page.waitForURL(`${origin}/browse`);
  }
  await mkdir(dirname(output), { recursive: true });
  await context.storageState({ path: output });
  console.log(`saved ${output}`);
} finally {
  await browser.close();
}
