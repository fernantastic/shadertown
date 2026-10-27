import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "http://127.0.0.1:8790";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const output = process.env.SCRUB_REPORT_DIR ?? "playwright/scrubber-performance";
await mkdir(output, { recursive: true });
const fixture = (await readFile("scripts/fixtures/drawing-compile.glsl", "utf8")).replace("//point-circle d", "//circle d");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" });
const context = await browser.newContext({ storageState: "playwright/.auth/point-circle-local.json", viewport: { width: 1600, height: 1000 } });
const errors = [];
const reports = [];
try {
  for (const markers of process.env.MARKERS_ONLY ? [true] : [false, true]) {
    let id;
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    try {
      const shader = markers ? fixture : fixture.replace(/^.*\/\/(?:point|circle|line|ray)\b.*$/gm, "");
      const created = await context.request.post(`${base}/api/sketches`, { data: { title: "Disposable scrubber performance benchmark", shader, tweaks: { main: "", baseline: { aspect: 1.5 }, variations: {} } } });
      assert(created.ok(), await created.text());
      id = (await created.json()).sketch.id;
      await page.goto(`${base}/sketch/${id}`, { waitUntil: "networkidle" });
      if (await page.locator("#code-editor-button").isVisible()) await page.locator("#code-editor-button").click();
      await page.getByRole("button", { name: "Debug", exact: true }).click();
      await page.getByRole("button", { name: "shader.frag", exact: true }).click();
      await page.locator("#code-search-button").click();
      await page.locator("#code-search-input").fill("blendAmount");
      await page.locator("#code-search-input").press("Enter");
      await page.locator("#code-search-close").click();
      const line = page.locator(".view-line").filter({ hasText: "blendAmount" }).first();
      await line.waitFor({ timeout: 5000 }).catch(async error => {
        console.log(JSON.stringify({ url: page.url(), lines: await page.locator(".view-line").allTextContents(), find: await page.locator(".find-widget input").evaluateAll(nodes => nodes.map(n => ({ label: n.getAttribute("aria-label"), value: n.value }))) }));
        await page.screenshot({ path: `${output}/setup-failure.png` });
        throw error;
      });
      await page.waitForTimeout(700);
      const cdp = await context.newCDPSession(page);
      await cdp.send("Performance.enable");
      await cdp.send("Profiler.enable");
      await page.evaluate(disableErrorPolling => {
        const c = window.__hatchi.canvas;
        if (disableErrorPolling) c.debugCheckGlError = false;
        const b = window.__scrubBench = { phase: "idle", events: [], frames: [], tasks: [], samples: [] };
        for (const name of ["startShaderRecompile", "createProgramAsync", "compileProgram", "finalizePendingRecompile", "renderGraphSource", "samplePoints"]) {
          const original = c[name];
          c[name] = function(...args) {
            const start = performance.now();
            try { return original.apply(this, args); }
            finally {
              const ms = performance.now() - start;
              const fs = typeof args[1] === "string" ? args[1] : "";
              if (ms >= .5 || ["startShaderRecompile", "createProgramAsync", "compileProgram"].includes(name)) b.events.push({ phase: b.phase, name, at: start, ms, kind: fs.includes("rouPointUserMain") ? "markers" : fs.includes("graphPanel") ? "graph" : "main" });
            }
          };
        }
        const gl = c._gl;
        for (const name of ["getProgramParameter", "getShaderParameter", "getUniformLocation", "getActiveUniform", "readPixels", "getBufferSubData", "drawArrays", "getError"]) {
          const original = gl[name].bind(gl);
          gl[name] = (...args) => {
            const start = performance.now();
            try { return original(...args); }
            finally { const ms = performance.now() - start; if (ms >= 1) b.events.push({ phase: b.phase, name: `gl.${name}`, at: start, ms, parameter: typeof args[1] === "number" ? args[1] : undefined }); }
          };
        }
        new PerformanceObserver(list => { for (const task of list.getEntries()) b.tasks.push({ at: task.startTime, ms: task.duration }); }).observe({ type: "longtask", buffered: false });
        let last = performance.now();
        const frame = now => {
          b.frames.push({ phase: b.phase, at: now, gap: now - last, visible: document.querySelectorAll(".point-probe-pinned:not([hidden])").length, preview: c.resolvedSource.includes("u_scrub_preview"), uniform: c.lastUniformValues.get("u_scrub_preview"), pending: c._pointSamplers.some(s => !!s.pending) });
          last = now;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }, !!process.env.DISABLE_GL_ERROR_POLL);
      const phases = [];
      const phase = async (name, action) => {
        console.log(`benchmark: markers=${markers}, ${name}`);
        if (name === "rapid-open-close") { await cdp.send("Profiler.setSamplingInterval", { interval: 1000 }); await cdp.send("Profiler.start"); }
        const before = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
        const start = await page.evaluate(name => { window.__scrubBench.phase = name; return performance.now(); }, name);
        await action();
        await page.waitForTimeout(650);
        const end = await page.evaluate(() => performance.now());
        const after = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
        phases.push({ name, start, end, cpu: Object.fromEntries(["TaskDuration", "ScriptDuration", "LayoutDuration", "RecalcStyleDuration"].map(key => [key, (after[key] - before[key]) * 1000])) });
        if (name === "rapid-open-close") { const { profile } = await cdp.send("Profiler.stop"); await writeFile(`${output}/rapid-${markers}.cpuprofile`, JSON.stringify(profile)); }
      };
      await phase("idle", async () => {});
      let value = "0.195";
      for (let trial = 0; trial < 4; trial++) {
        await phase(`noop-open-${trial}`, async () => {
          await line.getByText(value, { exact: true }).click();
          await page.locator(".code-scrubber").waitFor({ state: "visible" });
        });
        await phase(`noop-close-${trial}`, async () => {
          await page.keyboard.press("Home");
          await page.locator(".code-scrubber").waitFor({ state: "hidden" });
        });
      }
      await phase("edit-open", async () => { await line.getByText(value, { exact: true }).click(); await page.locator(".code-scrubber-slider").first().waitFor(); });
      await phase("edit-change", async () => {
        await page.locator(".code-scrubber-slider").first().evaluate(input => { input.value = "0.215"; input.dispatchEvent(new Event("input", { bubbles: true })); });
      });
      await phase("edit-close", async () => { await page.locator(".code-scrubber-close").click(); await page.locator(".code-scrubber").waitFor({ state: "hidden" }); });
      await phase("rapid-open-close", async () => {
        await line.getByText("0.215", { exact: true }).click();
        await page.locator(".code-scrubber").waitFor({ state: "visible" });
        await page.keyboard.press("Home");
        await page.locator(".code-scrubber").waitFor({ state: "hidden" });
      });
      if (markers) {
        await page.locator("#code-search-button").click();
        await page.locator("#code-search-input").fill("//circle(pp)");
        await page.locator("#code-search-input").press("Enter");
        await page.locator("#code-search-close").click();
        const circleLine = page.locator(".view-line").filter({ hasText: "//circle(pp)" }).first();
        await phase("annotation-open", async () => {
          const point = await circleLine.evaluate(element => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const node = walker.currentNode;
              const index = node.textContent.indexOf(".2");
              if (index < 0) continue;
              const range = document.createRange();
              range.setStart(node, index);
              range.setEnd(node, index + 2);
              const rect = range.getBoundingClientRect();
              return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            }
            throw new Error("Annotation literal not rendered");
          });
          await page.mouse.click(point.x, point.y);
          await page.locator(".code-scrubber").waitFor({ state: "visible" });
        });
        await phase("annotation-close", async () => { await page.keyboard.press("Home"); await page.locator(".code-scrubber").waitFor({ state: "hidden" }); });
        await phase("idle-cached-samples", async () => {
          await page.evaluate(() => {
            const c = window.__hatchi.canvas;
            const original = c.samplePoints;
            c.samplePoints = (x, y, request, key) => original.call(c, x, y, false, key);
          });
        });
        await phase("idle-cached-samples-and-positions", async () => {
          await page.evaluate(() => {
            const original = KeyframeEffect.prototype.setKeyframes;
            KeyframeEffect.prototype.setKeyframes = function(...args) {
              if (this.target?.closest(".point-probe")) return;
              return original.apply(this, args);
            };
          });
        });
      }
      const data = await page.evaluate(() => {
        const c = window.__hatchi.canvas;
        const ext = c._gl.getExtension("WEBGL_debug_renderer_info");
        return { ...window.__scrubBench, environment: { renderer: c._gl.getParameter(ext.UNMASKED_RENDERER_WEBGL), userAgent: navigator.userAgent, errorPolling: c.debugCheckGlError } };
      });
      const summary = phases.map(p => {
        const frames = data.frames.filter(f => f.at >= p.start && f.at <= p.end);
        const events = data.events.filter(e => e.phase === p.name);
        const sorted = frames.map(f => f.gap).sort((a,b) => a-b);
        const transitions = frames.filter((f, i) => !i || f.visible !== frames[i-1].visible).map(f => ({ at: f.at - p.start, visible: f.visible }));
        return { phase: p.name, cpu: p.cpu, medianFrameGap: sorted[Math.floor(sorted.length * .5)], p95FrameGap: sorted[Math.floor(sorted.length * .95)], maxFrameGap: Math.max(0, ...sorted), markerTransitions: transitions, minMarkers: Math.min(...frames.map(f => f.visible)), maxMarkers: Math.max(0, ...frames.map(f => f.visible)), longTasks: data.tasks.filter(t => t.at >= p.start && t.at < p.end).map(t => t.ms), compiles: events.filter(e => e.name === "createProgramAsync" || e.name === "compileProgram"), slowCalls: events.filter(e => e.ms > 5) };
      });
      reports.push({ markers, phases, data, summary });
      console.log(JSON.stringify({ markers, summary }));
    } finally {
      if (id) assert((await context.request.delete(`${base}/api/sketches/${id}`)).ok());
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(`${output}/baseline.json`, JSON.stringify({ reports, errors }, null, 2));
} finally {
  await browser.close();
}
