import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright";

const baseURL = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8788").origin;
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseURL).hostname), "Use the local Pages server");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_EXECUTABLE,
  headless: process.env.HEADED !== "1",
});
const run = randomUUID();
const credentials = { username: `demo-nav-${run.slice(0, 8)}`, password: run };
let owner, demo, sketch, viewerId;

async function json(response, status) {
  assert.equal(response.status(), status, await response.text());
  return response.json();
}

try {
  owner = await browser.newContext({ baseURL, storageState: process.env.STORAGE_STATE ?? "playwright/.auth/demo-exit-state.json", viewport: { width: 1440, height: 950 } });
  ({ sketch } = await json(await owner.request.post("/api/sketches", {
    data: { title: `Demo navigation ${run}`, shader: "void main(){fragColor=vec4(1.,0.,0.,1.);}", tweaks: { baseline: {} }, isDraft: false },
  }), 201));
  const page = await owner.newPage();
  page.setDefaultTimeout(12000);
  await page.goto("/new-demo");
  await page.getByRole("button", { name: /^\+ Add sketch/ }).first().click();
  await page.frameLocator(".demo-picker iframe").locator(`a[href="/sketch/${sketch.shortId}"] .library-card-title`).click();
  await page.locator(".demo-clip.active").waitFor();
  const [saved] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/demos"),
    page.locator("#demo-sidebar-save").click(),
  ]);
  ({ demo } = await json(saved, 201));
  await page.waitForURL(`**/demo/${demo.shortId}`);
  await page.locator(".demo-status").filter({ hasText: "Demo saved" }).waitFor();
  const original = await json(await owner.request.get(`/api/demos/${demo.id}`), 200);
  assert.equal(original.demo.items[0].sketchId, sketch.id);
  await page.locator("#header-browse").click();
  await page.waitForURL("**/browse?list=my");
  console.log("PASS saved demo opens Browse without a warning");

  const created = await json(await owner.request.post("/api/admin/users", {
    data: { ...credentials, displayName: "Demo navigation viewer", role: "admin", sectionId: null },
  }), 201);
  viewerId = created.id ?? created.user?.id;
  assert.ok(viewerId);
  const { sections } = await json(await owner.request.get("/api/sections"), 200);
  await json(await owner.request.patch(`/api/admin/users/${viewerId}`, {
    data: { role: "student", sectionId: sections[0].id },
  }), 200);
  const viewer = await browser.newContext({ baseURL, viewport: { width: 1440, height: 950 } });
  const other = await viewer.newPage();
  other.setDefaultTimeout(12000);
  await other.goto("/login?return=%2Fbrowse");
  await other.locator("#account-username").fill(credentials.username);
  await other.locator("#account-password").fill(credentials.password);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await other.waitForURL("**/browse");

  await other.goto(`/demo/${demo.shortId}`);
  await other.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
  await other.getByText("Use Save As to make your own version.", { exact: true }).waitFor();
  await other.locator("#header-browse").click();
  await other.waitForURL("**/browse?list=my");
  console.log("PASS read-only demo shows Save As wording and leaves without a warning");

  await json(await owner.request.patch(`/api/demos/${demo.id}`, {
    data: { editableBy: "everyone", baseVersion: original.demo.editVersion },
  }), 200);
  await other.goto(`/demo/${demo.shortId}`);
  await other.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
  await other.locator(".demo-clip").first().focus();
  await other.keyboard.press("Enter");
  await other.locator("#code-sketch-view").getByRole("button", { name: "Remove", exact: true }).click();
  await other.locator("#demo-sidebar-save.dirty").waitFor();
  const warning = other.getByRole("dialog", { name: "Unsaved demo changes" });
  await other.locator("#header-browse").click();
  await warning.getByText("Use Save As to make your own version.", { exact: false }).waitFor();
  await warning.getByRole("button", { name: "Cancel", exact: true }).click();
  await warning.waitFor({ state: "hidden" });
  assert.equal(new URL(other.url()).pathname, `/demo/${demo.shortId}`);
  assert.equal(await other.locator(".demo-clip").count(), 0);
  await other.locator("#header-browse").click();
  await warning.getByRole("button", { name: "Leave Demo", exact: true }).click();
  await other.waitForURL("**/browse?list=my");
  const unchanged = await json(await owner.request.get(`/api/demos/${demo.id}`), 200);
  assert.deepEqual(unchanged.demo.items, original.demo.items);
  console.log("PASS unsaved cross-user edits show the demo warning, Cancel keeps edits, and Leave Demo preserves the saved original");

  await page.goto(`/sketch/${sketch.shortId}`);
  await page.locator(".monaco-editor [role='textbox']").first().focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("void main(){fragColor=vec4(0.,1.,0.,1.);}");
  await page.locator("#code-save-sketch:enabled").waitFor({ state: "attached" });
  await page.locator("#header-browse").click();
  await page.getByRole("dialog", { name: "Unsaved shader changes" }).waitFor();
  console.log("PASS standalone shader edits still show the shader warning");
} finally {
  try {
    if (demo) assert.ok((await owner.request.delete(`/api/demos/${demo.id}`)).ok());
    if (sketch) assert.ok((await owner.request.delete(`/api/sketches/${sketch.id}`)).ok());
    if (viewerId) assert.ok((await owner.request.delete(`/api/admin/users/${viewerId}`)).ok());
  } finally {
    await browser.close();
  }
}
