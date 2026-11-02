import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { chromium } from "playwright";
import { parseGIF, decompressFrames } from "gifuct-js";

const dist = resolve("dist");
const id = "gif-timing-fixture";
const shader = `void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float wave = 0.5 + 0.5 * sin(u_time * 6.2831853);
  fragColor = vec4(uv.x * wave, uv.y, 1.0 - wave, 1.0);
}`;
const sketch = { id, title: "GIF Timing Fixture", shader, tweaks: { main: "", baseline: { aspect: 1 }, variations: {} }, owned: true, editable: true, manageable: true, ownerName: "GIF Timing Test", category: "", visibility: "private", editableBy: "only_me", purpose: null, room: null, isDraft: false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), savedAt: new Date().toISOString(), thumbnailUrl: "", provenance: [] };
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname === "/api/auth/me") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ user: { username: "gif-test", displayName: "GIF Timing Test", role: "student", className: "", sectionId: null } }));
    return;
  }
  if (pathname === "/api/sketches") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ sketches: [sketch] }));
    return;
  }
  if (pathname === `/api/sketches/${id}`) {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ sketch }));
    return;
  }
  if (pathname.startsWith("/api/")) {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ categories: [], rooms: [], packs: [], textures: [] }));
    return;
  }
  try {
    const file = pathname.includes(".") ? resolve(dist, `.${decodeURIComponent(pathname)}`) : join(dist, "index.html");
    assert(file.startsWith(dist));
    const types = { js: "text/javascript", css: "text/css", html: "text/html", png: "image/png", jpg: "image/jpeg", wasm: "application/wasm", woff2: "font/woff2", ttf: "font/ttf" };
    response.setHeader("content-type", types[file.split(".").at(-1)] ?? "application/octet-stream");
    response.end(await readFile(file));
  } catch {
    response.statusCode = 404;
    response.end();
  }
});
await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1200, height: 900 } });
await context.addInitScript(({ id }) => {
  localStorage.setItem(`shaderlibrary_capture:${id}`, JSON.stringify({ width: 160, height: 160, length: 1, fps: 24, bitrate: 40000000, crop: "stretch", cropCustomized: false, referenceAspect: 1, format: "gif", videoFormat: "gif", stillFormat: "png", fullRes: true, overrideAspect: false }));
}, { id });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto(`${base}/sketch/${id}`, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__hatchi?.canvas?.isShaderReady, null, { timeout: 30000 });
  await page.locator("#code-more").click();
  await page.locator("#code-capture").click();
  await page.locator("#code-capture-view").waitFor({ state: "visible" });
  await page.locator("#code-capture-view details").evaluate((element) => { element.open = true; });
  const seconds = page.locator('#code-capture-view label').filter({ hasText: /^seconds/ }).locator('input');
  const fps = page.locator('#code-capture-view label').filter({ hasText: /^frame rate/ }).locator('select');
  const rows = [];
  for (const [length, rate] of [[1, 24], [1.37, 24], [3.142, 24], [5.2, 24], [1.37, 30], [3.142, 30], [5.2, 30], [1.37, 60], [3.142, 60], [5.2, 60]]) {
    await seconds.fill(String(length));
    await seconds.dispatchEvent("change");
    await fps.selectOption(String(rate));
    const downloadPromise = page.waitForEvent("download").catch(() => null);
    await page.getByRole("button", { name: "record GIF" }).last().click();
    const download = await Promise.race([downloadPromise, page.waitForTimeout(5000).then(() => null)]);
    if (!download) throw new Error(`No GIF download for ${length}s at ${rate}fps: ${await page.locator("#code-status").textContent()}`);
    const bytes = await readFile(await download.path());
    const frames = decompressFrames(parseGIF(bytes), true);
    const delays = frames.map((frame) => frame.delay);
    const actualMs = delays.reduce((sum, delay) => sum + delay, 0);
    const expectedFrames = Math.max(1, Math.round(length * rate));
    const totalDelay = Math.round(length * 100);
    const expectedDelays = Array.from({ length: expectedFrames }, (_, i) => (Math.round((i + 1) * totalDelay / expectedFrames) - Math.round(i * totalDelay / expectedFrames)) * 10);
    assert.equal(frames.length, expectedFrames, `${length}s at ${rate}fps frame count`);
    assert.deepEqual(delays, expectedDelays, `${length}s at ${rate}fps per-frame delays`);
    assert.equal(actualMs, totalDelay * 10, `${length}s at ${rate}fps total duration`);
    rows.push({ length, fps: rate, frames: frames.length, delaysMs: [...new Set(delays)], totalMs: actualMs, requestedMs: length * 1000 });
    await page.waitForFunction(() => [...document.querySelectorAll("#code-capture-view button")].some((button) => button.textContent === "record GIF" && !button.disabled));
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ rows, errors }, null, 2));
} finally {
  await browser.close();
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
}
