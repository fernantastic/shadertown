import { site } from "./site-config.mjs";
import { chromium } from "playwright";

const remoteUrl = process.env.REMOTE_URL ?? site.testingOrigin;
const localUrl = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const storageState = process.env.STORAGE_STATE ?? "playwright/.auth/state.json";

const browser = await chromium.launch();
const context = await browser.newContext({ storageState });
const remotePage = await context.newPage();
await remotePage.goto(`${remoteUrl}/browse`, { waitUntil: "domcontentloaded" });
const cookies = await context.cookies(remoteUrl);
await context.addCookies(cookies.map(({ name, value, expires, httpOnly, sameSite }) => ({ name, value, expires, httpOnly, secure: false, sameSite, url: localUrl })));
const page = await context.newPage();
await page.goto(`${localUrl}/browse`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1000);
const body = await page.locator("body").innerText();
if (page.url() !== `${localUrl}/browse` || body.includes("Sign in")) throw new Error("Local remote-backed page did not remain authenticated");
console.log("local Vite page authenticated against remote backend");
await browser.close();
