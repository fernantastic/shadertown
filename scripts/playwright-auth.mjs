import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://localhost:5173";
const username = process.env.TEST_USERNAME;
const password = process.env.TEST_PASSWORD;
const output = process.env.STORAGE_STATE ?? "playwright/.auth/state.json";

if (!username || !password) throw new Error("Set TEST_USERNAME and TEST_PASSWORD");

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
await page.goto(`${baseUrl}/login?return=%2Fbrowse`, { waitUntil: "networkidle" });
await page.locator("#account-username").fill(username);
await page.locator("#account-password").fill(password);
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForURL("**/browse", { waitUntil: "networkidle" });
await context.storageState({ path: output });
await browser.close();
console.log(`saved ${output}`);
