import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { chromium } from "playwright";
import { createLocalSession, localOrigin, useLocalSession } from "./fixtures/local-session.mjs";

if (process.argv.length > 2) throw new Error("This helper accepts no arguments and requires a local server");
const origin = localOrigin(process.env.BASE_URL ?? "http://127.0.0.1:8788");
const output = process.env.STORAGE_STATE ?? "playwright/.auth/local-state.json";
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });

try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await useLocalSession(context, origin, createLocalSession());
  await page.goto(`${origin}/browse`);
  await page.waitForURL(`${origin}/browse`);
  await mkdir(dirname(output), { recursive: true });
  await context.storageState({ path: output });
  console.log(`saved ${output}`);
} finally {
  await browser.close();
}
