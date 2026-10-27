import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use a local server and local disposable account");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
const results = [];
await mkdir("playwright/point-circle", { recursive: true });
const shader = `vec4 render(vec2 p) {
    p *= 1.568;
    float d1 = length(p) - 0.219;
    //circle d1, p
    //circle(0.75, 0.5) d1, p
    //circle 0.1
    //point p
    //circle vec2(0.2, 0.3), p
    return vec4(vec3(d1 > 0.0 ? 0.1 : 0.9), 1.0);
}
void main() {
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
    fragColor = render(st);
}`;

async function geometry(page) {
  return page.locator("#canvas").evaluate((canvas) => {
    const box = canvas.getBoundingClientRect();
    const scale = getComputedStyle(canvas).objectFit === "contain" ? Math.min(box.width / canvas.width, box.height / canvas.height) : null;
    const width = scale === null ? box.width : canvas.width * scale;
    const height = scale === null ? box.height : canvas.height * scale;
    return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height, elementTop: box.top, elementHeight: box.height };
  });
}

async function verify(page, name, x) {
  await page.waitForTimeout(350);
  const rect = await geometry(page);
  await page.mouse.move(rect.left + x * rect.width, rect.top + 0.5 * rect.height);
  await page.waitForFunction(() => document.querySelector(".point-probe:not(.point-probe-pinned):not([hidden]) svg")?.querySelectorAll("ellipse").length === 2);
  await page.waitForTimeout(250);
  const state = await page.evaluate(() => {
    const overlays = [...document.querySelectorAll(".point-probe:not([hidden])")];
    return overlays.map((overlay) => ({ pinned: overlay.classList.contains("point-probe-pinned"), text: overlay.textContent, rect: (() => {const r=overlay.querySelector("svg").getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height};})(), circles: [...overlay.querySelectorAll("ellipse")].map((circle) => Object.fromEntries(["cx", "cy", "rx", "ry"].map((key) => [key, Number(circle.getAttribute(key))]))) }));
  });
  const cursor = state.find((overlay) => !overlay.pinned);
  const pinned = state.find((overlay) => overlay.pinned);
  assert(cursor && pinned, `${name}: cursor and pinned overlays visible`);
  const distance = Number(/d1 \(([^)]+)\)/.exec(cursor.text)[1]);
  const expected = Math.abs(distance) / 1.568 * Math.min(rect.width, rect.height);
  for (const key of ["rx", "ry"]) {
    assert(Math.abs(cursor.circles[0][key] - expected) < 0.1, `${name}: scaled SDF ${key}`);
    assert(Math.abs(cursor.circles[1][key] - 0.1 * (key === "rx" ? rect.width : rect.height)) < 0.1, `${name}: default units ${key}`);
  }
  assert.equal(cursor.circles.length, 2, `${name}: vectors do not draw circles`);
  assert(Math.abs(cursor.circles[0].cx - x * rect.width) < 0.1, `${name}: center tracks cursor`);
  assert(Math.abs(cursor.rect.top - rect.top) < 0.1 && Math.abs(cursor.rect.height - rect.height) < 0.1, `${name}: letterbox clipping ${JSON.stringify({actual:cursor.rect,expected:rect})}`);
  const pinnedDistance = Number(/d1 \(([^)]+)\)/.exec(pinned.text)[1]);
  assert(Math.abs(pinned.circles[0].rx - Math.abs(pinnedDistance) / 1.568 * Math.min(rect.width, rect.height)) < 0.1, `${name}: pinned radius`);
  assert(Math.abs(pinned.circles[0].cx - 0.75 * rect.width) < 0.1, `${name}: pinned position`);
  if (x === 0.5) assert(distance < 0, `${name}: signed inside value preserved`);
  if (x === 0.65) assert(distance > 0, `${name}: outside value positive`);
  results.push({ name, distance, expectedRadius: expected, state });
  await page.screenshot({ path: `playwright/point-circle/${name}.png` });
  if (rect.top > rect.elementTop + 10) {
    await page.mouse.move(rect.left + rect.width / 2, rect.elementTop + 3);
    await page.waitForFunction(() => document.querySelector(".point-probe:not(.point-probe-pinned)")?.hidden);
  }
}

try {
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json", viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr });
    let id;
    try {
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable point-circle verification", shader, tweaks: { main: "", baseline: { sketch: {}, aspect: 1.5, downsample: 1, fixedResolution: 1200 }, variations: {} } } });
      assert(created.ok(), await created.text());
      id = (await created.json()).sketch.id;
      await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
      await page.locator("#canvas").waitFor();
      const editorButton = page.locator("#code-editor-button");
      if (await editorButton.isVisible()) await editorButton.click();
      await verify(page, `dpr-${dpr}-outside`, 0.65);
      await verify(page, `dpr-${dpr}-inside`, 0.5);
      await page.setViewportSize({ width: 1200, height: 800 });
      await verify(page, `dpr-${dpr}-resized`, 0.65);
      const fullSize = await page.evaluate(() => window.__hatchi.canvas.passPixelSize("main"));
      await page.evaluate(() => { window.__hatchi.canvas.fixedPassResolution = null; window.__hatchi.canvas.passSettings.main.downsample = 0.5; });
      const reducedSize = await page.evaluate(() => window.__hatchi.canvas.passPixelSize("main"));
      assert(reducedSize.width < fullSize.width && reducedSize.height < fullSize.height, "Downsampling reduces the actual shader pass resolution");
      await verify(page, `dpr-${dpr}-downsampled`, 0.65);
      await page.getByRole("button", { name: "Debug", exact: true }).click();
      const pinnedRow = page.locator(".point-test").filter({ has: page.getByRole("button", { name: "Unpin", exact: true }) }).first();
      await pinnedRow.getByRole("button", { name: "Unpin", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector(".point-probe-pinned"));
      const row = page.locator(".point-test").filter({ hasText: "d1" }).nth(1);
      await row.getByRole("button", { name: "Pin", exact: true }).click();
      await page.waitForTimeout(500);
      const rect = await geometry(page);
      await page.mouse.click(rect.left + 0.75 * rect.width, rect.top + 0.5 * rect.height);
      await page.waitForTimeout(1000);
      await page.waitForFunction(() => document.querySelector(".point-probe-pinned:not([hidden]) ellipse"));
      await verify(page, `dpr-${dpr}-repinned`, 0.65);
    } finally {
      if (id) {
        const deleted = await context.request.delete(`${base.origin}/api/sketches/${id}`);
        assert(deleted.ok(), `Failed to remove disposable sketch ${id}: ${await deleted.text()}`);
      }
      await context.close();
    }
  }
  assert.deepEqual(errors, [], "No uncaught browser errors");
  await writeFile("playwright/point-circle/results.json", JSON.stringify({ results, errors }, null, 2));
  console.log(`point-circle passed ${results.length} checks: scaled SDF units, default units, signed values, vector fallback, clipping, DPR, resize, downsampling, and pin/unpin`);
} finally {
  await browser.close();
}
