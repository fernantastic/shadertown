import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, firefox, webkit, request } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3002").origin;
assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(base).hostname));
const output = process.env.DEMO_LAYOUT_OUTPUT ?? "playwright/.auth/demo-layout";
await mkdir(output, { recursive: true });
const credentials = JSON.parse((await readFile(process.env.TEST_CREDENTIALS ?? "playwright/.auth/demo-local-user.json", "utf8")).replace(/^\uFEFF/, ""));
const api = await request.newContext({ baseURL: base });
const checks = [], failures = [], errors = [], cleanupErrors = [];
const check = (name, value = true) => { assert.ok(value, name); checks.push(name); console.log(`PASS ${name}`); };
async function json(path, method = "GET", data, status = 200) {
  const response = await api.fetch(path, { method, data }); const result = await response.json();
  assert.equal(response.status(), status, JSON.stringify(result)); return result;
}
await json("/api/auth/login", "POST", credentials);
let demo;
try {
  demo = (await json("/api/demos", "POST", { title: `Demo layout ${randomUUID().slice(0, 8)}` }, 201)).demo;
  const items = [4, 3, 5].map(duration => ({ id: randomUUID(), sketchId: null, duration, keyframes: Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`Uniforms / value_${index + 1}`, [{ id: randomUUID(), time: 0, value: 0, interpolation: "linear" }, { id: randomUUID(), time: duration, value: 1, interpolation: "linear" }]])) }));
  await json(`/api/demos/${demo.id}`, "PATCH", { items, fadeInDuration: 0, fadeOutDuration: 0 });
  for (const engine of (process.env.DEMO_TEST_BROWSERS ?? "chromium,firefox,webkit").split(",")) {
    const browser = await ({ chromium, firefox, webkit })[engine].launch();
    const context = await browser.newContext({ baseURL: base, storageState: await api.storageState() });
    try {
      for (const width of [1440, 390]) {
        const name = `${engine} ${width}px`;
        const page = await context.newPage(); await page.setViewportSize({ width, height: 1000 });
        page.on("pageerror", error => errors.push({ name, error: error.stack || error.message }));
        page.on("dialog", dialog => dialog.accept());
        try {
          await page.goto(`/demo/${demo.shortId}`);
          await page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
          await page.locator("#loading-overlay").waitFor({ state: "hidden" });
          const geometry = () => page.evaluate(() => {
            const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom }; };
            const content = document.querySelector(".demo-content"), lane = document.querySelector(".demo-timeline-scroll"), ruler = document.querySelector(".demo-ruler-scroll");
            return { toolbar: rect("#demo-panel > .demo-header > .code-header-row"), header: rect(".demo-timeline-header"), content: rect(".demo-content"), lane: rect(".demo-timeline-scroll"), ruler: rect(".demo-ruler-scroll"), status: rect(".demo-status"), slots: rect(".demo-slots"), vertical: content.scrollTop, overflow: content.scrollHeight - content.clientHeight, horizontal: lane.scrollLeft, rulerHorizontal: ruler.scrollLeft, pps: Number(document.querySelector(".demo-timeline").dataset.pixelsPerSecond), parent: document.querySelector(".demo-timeline-header").parentElement.className };
          });
          let before = await geometry();
          check(`${name}: header and ruler precede the tracks outside demo-content`, before.parent.includes("demo-header") && before.header.bottom <= before.content.y + 1 && before.toolbar.bottom <= before.header.y + 1 && before.overflow > 100);
          check(`${name}: ruler aligns with track edges`, Math.abs(before.lane.x - before.ruler.x) < 1 && Math.abs(before.lane.width - before.ruler.width) < 1);
          await page.screenshot({ path: `${output}/${engine}-${width}-before.png` });
          await page.mouse.move(before.lane.x + before.lane.width / 2, Math.min(before.content.bottom - 10, before.lane.y + 60));
          await page.mouse.wheel(0, 250);
          await page.waitForFunction(() => document.querySelector(".demo-content").scrollTop > 50);
          let after = await geometry();
          check(`${name}: wheel over tracks scrolls vertically without zoom`, after.pps === before.pps && after.vertical > 50);
          check(`${name}: toolbar, ruler, inspector and status stay fixed while tracks scroll`, ["toolbar", "header", "slots", "status"].every(key => Math.abs(before[key].y - after[key].y) < 1));
          await page.screenshot({ path: `${output}/${engine}-${width}-scrolled.png` });
          before = after;
          await page.mouse.move(before.ruler.x + before.ruler.width / 2, before.ruler.y + 10);
          await page.mouse.wheel(0, -180);
          await page.waitForFunction(pps => Number(document.querySelector(".demo-timeline").dataset.pixelsPerSecond) > pps * 1.1, before.pps);
          after = await geometry();
          check(`${name}: wheel over time bar zooms without vertical movement`, Math.abs(after.vertical - before.vertical) < 1);
          await page.locator(".demo-timeline-scroll").evaluate(element => { element.scrollLeft = Math.min(100, element.scrollWidth - element.clientWidth); });
          await page.waitForFunction(() => Math.abs(document.querySelector(".demo-ruler-scroll").scrollLeft - document.querySelector(".demo-timeline-scroll").scrollLeft) < 1);
          after = await geometry();
          check(`${name}: ruler stays synchronized with horizontal scrolling`, Math.abs(after.horizontal - after.rulerHorizontal) < 1);
          const scrubX = after.ruler.x + after.ruler.width / 3;
          const scrubTime = (after.horizontal + after.ruler.width / 3) / after.pps;
          await page.mouse.click(scrubX, after.ruler.y + 10);
          await page.waitForFunction(({ expected, tolerance }) => Math.abs(parseFloat(document.querySelector("#demo-panel .tl-time").textContent) - expected) < tolerance, { expected: scrubTime, tolerance: 1 / after.pps + 0.01 });
          check(`${name}: ruler scrubs correctly while tracks are vertically scrolled`, Math.abs((await geometry()).vertical - after.vertical) < 1);
          await page.locator(".demo-content").evaluate(element => { element.scrollTop = 0; });
          await page.getByRole("button", { name: "Zoom All", exact: true }).click();
          before = await geometry();
          const x = before.ruler.x + 4 * before.pps + 5;
          await page.keyboard.down("Shift"); await page.mouse.move(x, before.ruler.y + 10); await page.mouse.down(); await page.mouse.up(); await page.keyboard.up("Shift");
          await page.waitForFunction(() => parseFloat(document.querySelector("#demo-panel .tl-time").textContent) === 4);
          check(`${name}: detached time bar still scrubs and Shift-snaps to clip edges`);
          before = await geometry();
          await page.mouse.move(before.ruler.x + before.pps, before.ruler.y + 10); await page.mouse.down(); await page.mouse.move(before.ruler.x + before.pps * 2, before.ruler.y + 10, { steps: 5 }); await page.mouse.up();
          await page.waitForFunction(tolerance => Math.abs(parseFloat(document.querySelector("#demo-panel .tl-time").textContent) - 2) < tolerance, 1 / before.pps + 0.01);
          check(`${name}: detached time bar supports dragging the playhead`);
          if (width === 390) {
            check(`${name}: portrait keeps the existing hidden-sidebar behavior`, await page.locator("body").evaluate(body => body.classList.contains("panels-forced-hidden")));
            await page.setViewportSize({ width: 1000, height: 600 });
          }
          await page.getByRole("button", { name: "More actions", exact: true }).click();
          const buttons = page.locator("#code-more-menu button");
          check(`${name}: demo menu contains only the requested actions`, JSON.stringify(await buttons.allTextContents()) === JSON.stringify(["Save As", "Fork", "Revisions", "pop out"]));
          const icons = await buttons.evaluateAll(buttons => buttons.map(button => { const icon = button.querySelector(".icon-label"); return icon ? { name: icon.dataset.icon, mask: getComputedStyle(icon).maskImage, color: getComputedStyle(icon).backgroundColor, width: icon.getBoundingClientRect().width, height: icon.getBoundingClientRect().height } : null; }));
          check(`${name}: demo menu uses the matching sketch icons`, icons[0]?.name === "symbol folder container file open" && icons[1] === null && icons[2]?.name === "symbol reload reload refresh" && icons[3]?.name === "symbol external share link outside" && [0, 2, 3].every(index => icons[index].width > 0 && icons[index].height > 0 && icons[index].mask !== "none" && icons[index].color !== "rgba(0, 0, 0, 0)"));
          await page.screenshot({ path: `${output}/${engine}-${width}-menu.png` });
          check(`${name}: navigation and zoom keep the demo clean`, await page.locator("#demo-save").isDisabled());
        } catch (error) { failures.push({ name, error: error.stack }); console.error(error.stack); await page.screenshot({ path: `${output}/${engine}-${width}-failure.png` }).catch(() => {}); }
        finally { await page.close(); }
      }
    } finally { await context.close(); await browser.close(); }
  }
} finally {
  if (demo) { const response = await api.delete(`/api/demos/${demo.id}`); if (response.status() !== 200) cleanupErrors.push({ id: demo.id, status: response.status() }); }
  await api.dispose();
  await writeFile(`${output}/report.json`, JSON.stringify({ base, checks, failures, errors, cleanupErrors }, null, 2));
}
console.log(`${checks.length} checks; ${failures.length} failures; ${errors.length} browser errors; ${cleanupErrors.length} cleanup errors`);
if (failures.length || errors.length || cleanupErrors.length) process.exitCode = 1;
