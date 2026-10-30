import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const base = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:3001');
assert(['127.0.0.1', 'localhost'].includes(base.hostname));
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: 'playwright/.auth/intellisense-local.json', viewport: { width: 1700, height: 1100 } });
await context.route('**/features.json', async route => {
  const response = await route.fetch();
  await route.fulfill({ response, json: { ...await response.json(), intellisense: true, intellisenseSettings: { popupOnHover: true } } });
});
await context.addInitScript(() => {
  window.benchmarkWorkerTimes = [];
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    requests = new Map();
    constructor(...args) {
      super(...args);
      this.addEventListener('message', ({ data }) => {
        const request = this.requests.get(data.id);
        if (!request) return;
        this.requests.delete(data.id);
        window.benchmarkWorkerTimes.push({ kind: request.kind, ms: performance.now() - request.start, error: data.error });
      });
    }
    postMessage(message, ...args) {
      if (message?.kind) this.requests.set(message.id, { kind: message.kind, start: performance.now() });
      return super.postMessage(message, ...args);
    }
  };
});
const errors = [];
const samples = [];
let id;
try {
  const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: 'Disposable IntelliSense benchmark', shader: 'void main() { fragColor=vec4(1.); }', tweaks: { main: '', baseline: {}, variations: {} } } });
  assert(created.ok(), await created.text());
  id = (await created.json()).sketch.id;
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'warning' && message.text().includes('IntelliSense')) errors.push(message.text()); });
  await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: 'networkidle' });
  if (await page.locator('#code-editor-button').isVisible()) await page.locator('#code-editor-button').click();
  await page.locator('#code-editor-mount .monaco-editor').waitFor();
  await page.locator('#code-auto-input').uncheck();
  await page.evaluate(async () => {
    const resource = performance.getEntriesByType('resource').find(r => /editor.*api.*\.js/.test(r.name));
    if (!resource) throw new Error('Monaco module not found');
    const module = await import(resource.name);
    const api = module.editor ?? Object.values(module).find(value => value && typeof value.getEditors === 'function');
    window.benchmarkEditor = api.getEditors().find(editor => editor.getDomNode()?.closest('#code-editor-mount'));
  });
  for (const size of [0, 250, 1000]) {
    const filler = Array.from({ length: size }, (_, i) => `float helper${i}(float value) { return value * ${i + 1}.0; }`).join('\n');
    const source = `#include "iq.frag"\n${filler}\nstruct Surface { vec3 color; float distance; };\nvoid main() {\n  vec2 lookCenter = vec2(0.);\n  vec2 uv = gl_FragCoord.xy / u_resolution;\n  vec3 worldLight = normalize(vec3(-1., 1., -1.));\n  float irisAngle = atan((uv-lookCenter).y);\n  Surface surface;\n  float lightAmount = dot(vec3(uv, irisAngle), worldLight);\n  fragColor = vec4(surface.color * lightAmount, 1.);\n}`;
    await page.mouse.move(1200, 15);
    await page.evaluate(source => {
      const editor = window.benchmarkEditor;
      editor.getContribution('editor.contrib.contentHover')?.hideContentHover();
      editor.setValue(source);
    }, source);
    for (let round = 0; round < 4; round++) {
      for (const [symbol, location] of [['lookCenter', 'use'], ['worldLight', 'use'], ['irisAngle', 'use'], ['surface', 'use'], ['worldLight', 'definition'], ['u_resolution', 'use']]) {
        await page.mouse.move(1200, 15);
        const point = await page.evaluate(async ({ symbol, location }) => {
          const editor = window.benchmarkEditor;
          editor.getContribution('editor.contrib.contentHover')?.hideContentHover();
          const model = editor.getModel();
          const source = model.getValue();
          const offset = (location === 'definition' ? source.indexOf(symbol) : source.lastIndexOf(symbol)) + 2;
          const position = model.getPositionAt(offset);
          editor.revealPositionInCenter(position, 1);
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const visible = editor.getScrolledVisiblePosition(position);
          const bounds = editor.getDomNode().getBoundingClientRect();
          window.benchmarkHover = { start: null, end: null };
          window.benchmarkWorkerStart = window.benchmarkWorkerTimes.length;
          const start = () => { window.benchmarkHover.start = performance.now(); };
          editor.getDomNode().addEventListener('mousemove', start, { once: true });
          const observer = new MutationObserver(() => {
            const popup = [...document.querySelectorAll('.monaco-hover')].find(node => node.checkVisibility() && node.textContent?.includes(symbol === 'surface' ? 'Surface' : symbol));
            if (popup && window.benchmarkHover.start !== null) {
              requestAnimationFrame(() => { window.benchmarkHover.end ??= performance.now(); });
              observer.disconnect();
            }
          });
          observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
          window.benchmarkObserver?.disconnect();
          window.benchmarkObserver = observer;
          return { x: bounds.left + visible.left + 2, y: bounds.top + visible.top + visible.height / 2 };
        }, { symbol, location });
        await page.mouse.move(point.x, point.y);
        if (location === 'definition') {
          await page.waitForTimeout(100);
          assert.equal(await page.locator('.monaco-hover:visible').count(), 0, 'Definitions must not show their own popup');
          assert.equal(await page.locator('#code-editor-mount .clearer-error-token').count(), 0, 'Definitions must not outline themselves');
          continue;
        }
        await page.waitForFunction(() => window.benchmarkHover.end !== null, undefined, { timeout: 10000 }).catch(async error => {
          await page.screenshot({ path: 'playwright/intellisense/benchmark-failure.png' });
          throw new Error(`Popup timed out: ${size} helpers, round ${round}, ${symbol} ${location}; ${errors.join('; ')}; ${error.message}`);
        });
        const measurement = await page.evaluate(() => ({ ms: window.benchmarkHover.end - window.benchmarkHover.start, worker: window.benchmarkWorkerTimes.slice(window.benchmarkWorkerStart).filter(item => item.kind === 'hover') }));
        samples.push({ helpers: size, round, symbol, location, ...measurement });
      }
    }
  }
  assert.deepEqual(errors, []);
  const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const summary = [0, 250, 1000].map(helpers => {
    const rows = samples.filter(row => row.helpers === helpers);
    const warm = rows.filter(row => row.round > 0);
    return { helpers, firstPopupMs: rows[0].ms, warmMedianMs: median(warm.map(row => row.ms)), warmWorkerMedianMs: median(warm.flatMap(row => row.worker.map(w => w.ms))), warmMaxMs: Math.max(...warm.map(row => row.ms)) };
  });
  await mkdir('playwright/intellisense', { recursive: true });
  const output = `playwright/intellisense/benchmark-${process.env.BENCHMARK_LABEL ?? 'baseline'}.json`;
  await writeFile(output, JSON.stringify({ summary, samples, errors }, null, 2));
  console.log(JSON.stringify({ summary, output }, null, 2));
} finally {
  if (id) assert((await context.request.delete(`${base.origin}/api/sketches/${id}`)).ok());
  await browser.close();
}
