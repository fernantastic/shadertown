import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = process.env.BASE_URL ?? "http://127.0.0.1:8790";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const shader = await readFile("scripts/fixtures/drawing-compile.glsl", "utf8");
const output = process.env.POINT_REPORT_DIR ?? "playwright/drawing-compile";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json" });
let id;
try {
  const created = await context.request.post(`${base}/api/sketches`, { data: { title: "Disposable drawing compile benchmark", shader: "void main() { fragColor = vec4(0.1); }" } });
  assert(created.ok(), await created.text());
  id = (await created.json()).sketch.id;
  const page = await context.newPage();
  page.on("console", message => { if (message.text().startsWith("benchmark:")) console.log(message.text()); });
  page.setDefaultTimeout(120000);
  await page.goto(`${base}/sketch/${id}`, { waitUntil: "networkidle" });
  console.log(`benchmark: opened ${page.url()}`);
  await page.waitForFunction(() => window.__hatchi?.canvas);
  console.log("benchmark: canvas available");
  const result = await page.evaluate(async ({ shader }) => {
    const c = window.__hatchi.canvas;
    const records = [];
    const calls = [];
    const method = "createProgramAsync";
    const original = c[method];
    c[method] = function(vs, fs) {
      const start = performance.now();
      try { return original.call(this, vs, fs); }
      finally { calls.push({ kind: fs.includes("rouPointUserMain") ? "markers" : "other", ms: performance.now() - start, bytes: fs.length }); }
    };
    const variants = {
      none: shader.replace(/^.*\/\/(?:point(?:-circle)?|circle|line|ray)\b.*$/gm, ""),
      points: shader.replace(/^.*\/\/(?:point-circle|circle|line|ray)\b.*$/gm, ""),
      exact: shader,
      current: shader.replace("//point-circle d", "//circle d"),
      noLoop: shader.replace("//point-circle d", "//circle d").replace("i < 8", "i < 1"),
    };
    const renderer = c._gl.getExtension("WEBGL_debug_renderer_info");
    const environment = { userAgent: navigator.userAgent, renderer: renderer && c._gl.getParameter(renderer.UNMASKED_RENDERER_WEBGL), parallel: !!c.extParallel };
    const seed = Math.random() * .001;
    for (let trial = 0; trial < 6; trial++) for (const [name, source] of trial % 2 ? Object.entries(variants).reverse() : Object.entries(variants)) {
      c._gl.finish();
      const edited = source.replace("0.195", String(0.19 + seed + (trial * 5 + Object.keys(variants).indexOf(name)) * 0.000017));
      const offset = calls.length;
      const start = performance.now();
      let failure;
      c.startShaderRecompile(edited, () => {}, error => { failure = error; });
      const submitMs = performance.now() - start;
      while (c.pendingRecompile) {
        if (performance.now() - start > 30000) throw new Error(`Compile timeout: ${name}`);
        c.finalizePendingRecompile();
        if (c.pendingRecompile) await new Promise(resolve => setTimeout(resolve, 1));
      }
      const ready = performance.now() - start;
      if (failure) throw new Error(failure);
      const sampleStart = performance.now();
      let sample = c.samplePoints(.5, .5, true, "compile-benchmark");
      let sampleMs = performance.now() - sampleStart;
      while (sample.pending) {
        if (performance.now() - start > 30000) throw new Error(`Marker compile timeout: ${name}`);
        await new Promise(resolve => setTimeout(resolve, 1));
        const callStart = performance.now();
        sample = c.samplePoints(.5, .5, true, "compile-benchmark");
        sampleMs = Math.max(sampleMs, performance.now() - callStart);
      }
      const markerReady = performance.now() - start;
      const events = calls.slice(offset);
      if (sample.error || sample.errors?.some(Boolean)) throw new Error(JSON.stringify(sample));
      c.releasePointSample("compile-benchmark");
      records.push({ name, trial, ready, markerReady, submitMs, sampleMs, events });
      console.log(`benchmark: ${name} ${trial}: ready ${ready.toFixed(1)}ms, markers ${markerReady.toFixed(1)}ms, sample ${sampleMs.toFixed(1)}ms`);
    }
    c[method] = original;
    return { environment, seed, records };
  }, { shader });
  await writeFile(`${output}/baseline.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result.environment));
  for (const name of [...new Set(result.records.map(r => r.name))]) {
    const rows = result.records.filter(r => r.name === name && r.trial > 0);
    const median = values => values.sort((a,b) => a-b)[Math.floor(values.length / 2)];
    console.log(JSON.stringify({ name, readyMedian: median(rows.map(r => r.ready)), markerReadyMedian: median(rows.map(r => r.markerReady)), submitMedian: median(rows.map(r => r.submitMs)), markerSubmitMedian: median(rows.map(r => r.events.filter(e => e.kind === "markers").reduce((s,e) => s+e.ms, 0))), sampleMedian: median(rows.map(r => r.sampleMs)), markerCompiles: rows.map(r => r.events.filter(e => e.kind === "markers").length) }));
  }
} finally {
  if (id) { const deleted = await context.request.delete(`${base}/api/sketches/${id}`); assert(deleted.ok(), await deleted.text()); }
  await browser.close();
}
