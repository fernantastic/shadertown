import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use disposable local data");
const output = process.env.POINT_REPORT_DIR ?? "playwright/point-clipping";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const reports = [];
const errors = [];
const cases = [
  { name: "circle-right", kind: "circle", origin: [1.4, 0.5], radius: 0.65 },
  { name: "circle-left", kind: "circle", origin: [-0.4, 0.5], radius: 0.65 },
  { name: "circle-above", kind: "circle", origin: [0.5, -0.4], radius: 0.65 },
  { name: "circle-below", kind: "circle", origin: [0.5, 1.4], radius: 0.65 },
  { name: "circle-corner", kind: "circle", origin: [1.2, -0.2], radius: 0.5 },
  { name: "circle-enclosing", kind: "circle", origin: [2.0, 0.5], radius: 5.0, empty: true },
  { name: "circle-disjoint", kind: "circle", origin: [2.0, 0.5], radius: 0.2, empty: true },
  { name: "circle-negative-radius", kind: "circle", origin: [-0.4, 0.5], radius: -0.65 },
  { name: "circle-edge", kind: "circle", origin: [1.0, 0.5], radius: 0.2 },
  { name: "line-horizontal", kind: "line", origin: [-2.0, 0.5], points: [[2.0, 0.5]] },
  { name: "line-vertical", kind: "line", origin: [0.5, -2.0], points: [[0.5, 2.0]] },
  { name: "line-diagonal", kind: "line", origin: [-1.0, -1.0], points: [[2.0, 2.0]] },
  { name: "line-reentry", kind: "line", origin: [-1.0, 0.25], points: [[2.0, 0.25], [2.0, 0.75], [-1.0, 0.75]] },
  { name: "line-disjoint", kind: "line", origin: [2.0, 0.25], points: [[2.0, 0.75]], empty: true },
  { name: "ray-right-to-left", kind: "ray", origin: [2.0, 0.5], direction: [-1, 0] },
  { name: "ray-left-to-right", kind: "ray", origin: [-1.0, 0.5], direction: [1, 0] },
  { name: "ray-down", kind: "ray", origin: [0.5, -1.0], direction: [0, 1] },
  { name: "ray-up", kind: "ray", origin: [0.5, 2.0], direction: [0, -1] },
  { name: "ray-diagonal", kind: "ray", origin: [-1.0, -1.0], direction: [1, 1] },
  { name: "ray-away", kind: "ray", origin: [2.0, 0.5], direction: [1, 0], empty: true },
  { name: "ray-misses", kind: "ray", origin: [-1.0, -0.1], direction: [1, 0], empty: true },
  { name: "ray-zero-outside", kind: "ray", origin: [2.0, 0.5], direction: [0, 0], empty: true },
  { name: "point-outside", kind: "point", origin: [1.1, 0.5], empty: true },
  { name: "point-edge", kind: "point", origin: [1.0, 0.5] },
  { name: "point-corner", kind: "point", origin: [0, 0] },
  { name: "point-partial", kind: "point", origin: [1.0, 0.5], offset: [3, 0] },
  { name: "point-inside", kind: "point", origin: [0.5, 0.5] },
];

const views = [
  ["landscape", null, null],
  ["portrait", { width: 700, height: 1000 }, null],
  ["contain", { width: 800, height: 800 }, { x: 0, y: 200, w: 800, h: 400 }],
  ["cover-offset", { width: 800, height: 800 }, { x: -300, y: 100, w: 1400, h: 500 }],
];

try {
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json", viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr });
    let id;
    try {
      const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable annotation clipping verification", shader: "void main() { fragColor = vec4(0., 0., 0., 1.); }", tweaks: { main: "", baseline: { aspect: 1.5, downsample: 1 }, variations: {} } } });
      assert(created.ok(), await created.text());
      id = (await created.json()).sketch.id;
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
      if (await page.locator("#code-editor-button").isVisible()) await page.locator("#code-editor-button").click();
      await page.mouse.move(5, 5);
      await page.addStyleTag({ content: ".point-probe-values { visibility: hidden !important; }" });
      for (const [view, size, crop] of views) {
        await page.evaluate(async ({ size, crop }) => { document.querySelector("#canvas-parent").classList.toggle("letterboxed", !!size); const c = window.__hatchi.canvas; c.setCaptureSize(size); c.setCaptureViewport(crop); await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); }, { size, crop });
        const geometry = await page.evaluate(() => { const c = window.__hatchi.canvas; const { image, visible } = c.pointPresentation(); const rect = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height }); return { image: rect(image), visible: rect(visible) }; });
        const { image, visible } = geometry;
        const units = Math.min(image.width, image.height);
        const point = ([u, v]) => [visible.left + u * visible.width, visible.top + v * visible.height];
        const glslPoint = ([x, y]) => `vec2(${((x - image.left) / image.width).toFixed(9)}, ${(1 - (y - image.top) / image.height).toFixed(9)})`;
        for (const scenario of cases) {
          const name = `dpr-${dpr}-${view}-${scenario.name}`;
          const origin = point(scenario.origin).map((value, axis) => value + (scenario.offset?.[axis] ?? 0));
          const radiusScale = /circle-(?:right|left|negative-radius)$/.test(scenario.name) ? visible.width : /circle-(?:above|below)$/.test(scenario.name) ? visible.height : scenario.name === "circle-corner" ? Math.hypot(visible.width, visible.height) : Math.min(visible.width, visible.height);
          const radius = Math.abs(scenario.radius ?? 0) * radiusScale;
          const points = [origin, ...(scenario.points ?? []).map(point)];
          const direction = scenario.direction?.map((value, axis) => value * (axis ? visible.height : visible.width));
          const suffix = scenario.kind === "circle" ? `${(Math.sign(scenario.radius) * radius / units).toFixed(9)}, (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y)` : scenario.kind === "line" ? points.slice(1).map(glslPoint).join(", ") : scenario.kind === "ray" ? `vec2(${(direction[0] / image.width).toFixed(9)}, ${(-direction[1] / image.height).toFixed(9)})` : "vec2(0.)";
          const annotation = scenario.kind === "line" || scenario.kind === "ray" ? `//${scenario.kind}(${glslPoint(origin)}, ${suffix})` : `//${scenario.kind}(${glslPoint(origin)}) ${suffix}`;
          await page.evaluate((source) => window.__hatchi.canvas.loadShader(`void main() {\n ${source}\n fragColor = vec4(0., 0., 0., 1.);\n}`), annotation);
          await page.waitForFunction(({ annotation, origin, radius }) => {
            const c = window.__hatchi.canvas;
            if (!c.program || c.pendingRecompile || !c.fragSource.includes(annotation)) return false;
            const overlay = document.querySelector(".point-probe-pinned:not([hidden])");
            if (!overlay) return false;
            const dot = overlay.querySelector(".point-probe-dot").getBoundingClientRect();
            if (Math.abs(dot.left + dot.width / 2 - origin[0]) > 1.2 || Math.abs(dot.top + dot.height / 2 - origin[1]) > 1.2) return false;
            const ellipse = overlay.querySelector("ellipse");
            if (radius && (!ellipse || Math.abs(Number(ellipse.getAttribute("rx")) - radius) > 1.2)) return false;
            return true;
          }, { annotation, origin, radius }, { timeout: 10000 }).catch(async error => {
            console.log(JSON.stringify({ name, annotation, origin, radius, state: await page.evaluate(() => ({ overlays: [...document.querySelectorAll(".point-probe-pinned")].map(e => ({ hidden: e.hidden, text: e.textContent, dot: e.querySelector(".point-probe-dot").getBoundingClientRect().toJSON(), ellipse: e.querySelector("ellipse")?.outerHTML })), sample: window.__hatchi.canvas.samplePoints(.5,.5,false).errors })) }));
            throw error;
          });
          const overlay = page.locator(".point-probe-pinned:not([hidden])");
          const state = await overlay.evaluate((element) => { const svg = element.querySelector("svg"); const dot = element.querySelector(".point-probe-dot"); const c = window.__hatchi.canvas; return { clipped: getComputedStyle(svg).overflow === "hidden" && svg.contains(dot), labelHidden: element.querySelector(".point-probe-values").hidden, markerVisible: getComputedStyle(dot).visibility === "visible", dotRadius: dot.getBoundingClientRect().width / 2, color: getComputedStyle(dot).backgroundColor.match(/[\d.]+/g).slice(0, 3).map(Number), errors: c.samplePoints(0.5, 0.5, false).errors?.filter(Boolean), glError: c._glErrorReported || c._gl.getError() !== c._gl.NO_ERROR }; });
          assert(state.clipped, `${name}: all markers and shapes share the viewport clip`);
          assert(!state.glError && !state.errors?.length, `${name}: no shader or WebGL errors`);
          const originInside = origin[0] >= visible.left && origin[0] <= visible.left + visible.width && origin[1] >= visible.top && origin[1] <= visible.top + visible.height;
          assert.equal(state.markerVisible, scenario.kind === "point", `${name}: only point annotations draw markers`);
          if (!originInside || scenario.kind !== "point") assert(state.labelHidden, `${name}: offscreen origins do not produce stray labels`);
          const screenshot = await overlay.locator("svg").screenshot();
          const pixels = await page.evaluate(async ({ png, visible, origin, radius, points, direction, kind, dotRadius, color }) => {
            const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
            const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
            const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0);
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const sx = canvas.width / visible.width, sy = canvas.height / visible.height;
            const segment = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1]; const length = dx * dx + dy * dy; const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); };
            const distance = (x, y) => {
              let d = kind === "point" ? Math.max(0, Math.hypot(x - origin[0], y - origin[1]) - dotRadius + 1) : Infinity;
              if (kind === "circle") d = Math.min(d, Math.abs(Math.hypot(x - origin[0], y - origin[1]) - radius));
              if (kind === "line") for (let i = 1; i < points.length; i++) d = Math.min(d, segment(x, y, points[i - 1], points[i]));
              if (kind === "ray" && (direction[0] || direction[1])) { const length = direction[0] ** 2 + direction[1] ** 2; const t = Math.max(0, ((x - origin[0]) * direction[0] + (y - origin[1]) * direction[1]) / length); d = Math.min(d, Math.hypot(x - origin[0] - t * direction[0], y - origin[1] - t * direction[1])); }
              return d;
            };
            const painted = (x, y) => { if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return false; const offset = (y * canvas.width + x) * 4; const alpha = (data[offset] * color[0] + data[offset + 1] * color[1] + data[offset + 2] * color[2]) / color.reduce((sum, value) => sum + value * value, 0); return alpha > 0.05 && color.every((value, axis) => Math.abs(data[offset + axis] - alpha * value) < 3); };
            let count = 0, stray = 0, expected = 0, missing = 0;
            for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
              const px = visible.left + (x + 0.5) / sx, py = visible.top + (y + 0.5) / sy;
              const d = distance(px, py);
              if (painted(x, y)) { count++; if (d > 2.2) stray++; }
              if (x % 3 || y % 3 || x < 3 || y < 3 || x >= canvas.width - 3 || y >= canvas.height - 3 || d > 0.2) continue;
              expected++;
              let found = false;
              for (let dy = -Math.ceil(sy); dy <= Math.ceil(sy); dy++) for (let dx = -Math.ceil(sx); dx <= Math.ceil(sx); dx++) if (painted(x + dx, y + dy)) found = true;
              if (!found) missing++;
            }
            return { count, stray, expected, missing };
          }, { png: screenshot.toString("base64"), visible, origin, radius, points, direction, kind: scenario.kind, dotRadius: state.dotRadius, color: state.color });
          if (pixels.stray || pixels.missing) await writeFile(`${output}/${name}-failure.png`, screenshot);
          assert.equal(pixels.stray, 0, `${name}: no incorrect segments or arcs: ${JSON.stringify(pixels)}`);
          assert.equal(pixels.missing, 0, `${name}: every expected arc or segment is rendered: ${JSON.stringify(pixels)}`);
          if (scenario.empty) assert.equal(pixels.count, 0, `${name}: fully clipped geometry paints nothing`);
          else if (!pixels.count) { await writeFile(`${output}/${name}-failure.png`, screenshot); console.log(JSON.stringify({name,geometry,origin,radius,state})); }
          if (!scenario.empty) assert(pixels.count > 0, `${name}: overlapping geometry is visible`);
          if (["circle-right", "line-reentry", "point-partial", "ray-right-to-left"].includes(scenario.name)) await writeFile(`${output}/${name}.png`, screenshot);
          reports.push({ name, ...pixels });
        }
        console.log(`Passed DPR ${dpr}, ${view}: ${cases.length} rendered clipping cases`);
      }
    } finally {
      if (id) assert((await context.request.delete(`${base.origin}/api/sketches/${id}`, { maxRetries: 2 })).ok(), "Remove local clipping fixture");
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(`${output}/results.json`, JSON.stringify({ reports, errors }, null, 2));
  console.log(`Passed ${reports.length} rendered clipping checks for circles, points, polylines, rays, capture crops, and DPR`);
} finally {
  await browser.close();
}
