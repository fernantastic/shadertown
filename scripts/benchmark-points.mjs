import { chromium } from 'playwright';
import { readFile, writeFile } from 'node:fs/promises';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:8790';
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) throw new Error('Use an isolated local server for this benchmark');
const state = process.env.STORAGE_STATE ?? 'playwright/.auth/local-point-state.json';
const output = process.env.BENCH_REPORT ?? 'playwright/.auth/points-performance.json';
const trials = Number(process.env.BENCH_TRIALS ?? 8);
if (!Number.isInteger(trials) || trials < 2) throw new Error('BENCH_TRIALS must be an integer of at least 2');
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: state, viewport: { width: 1440, height: 950 }, permissions: ['clipboard-read', 'clipboard-write'] });
await context.addInitScript(() => {
  const sources = new WeakMap();
  const programs = new WeakMap();
  window.pointBench = { active: false, events: [], frames: [], longTasks: [] };
  const record = (event) => { if (window.pointBench.active) window.pointBench.events.push(event); };
  const prototype = WebGL2RenderingContext.prototype;
  const shaderSource = prototype.shaderSource;
  prototype.shaderSource = function (shader, source) { sources.set(shader, { type: this.getShaderParameter(shader, this.SHADER_TYPE), source }); return shaderSource.call(this, shader, source); };
  for (const method of ['compileShader', 'getShaderParameter']) {
    const original = prototype[method];
    prototype[method] = function (shader, ...args) {
      const start = performance.now(); const result = original.call(this, shader, ...args);
      const info = sources.get(shader);
      if (method === 'compileShader' || args[0] === this.COMPILE_STATUS) record({ method, start, end: performance.now(), kind: info?.type === this.VERTEX_SHADER ? 'vertex' : info?.source.includes('rouPointOutput') ? 'point' : 'main' });
      return result;
    };
  }
  const link = prototype.linkProgram;
  prototype.linkProgram = function (program) {
    const shaders = this.getAttachedShaders(program).map(shader => sources.get(shader));
    const source = shaders.find(shader => shader?.type === this.FRAGMENT_SHADER)?.source ?? '';
    programs.set(program, { kind: source.includes('rouPointOutput') ? 'point' : 'main', ready: false });
    const start = performance.now(); const result = link.call(this, program);
    record({ method: 'linkProgram', start, end: performance.now(), kind: programs.get(program).kind });
    return result;
  };
  const query = prototype.getProgramParameter;
  prototype.getProgramParameter = function (program, parameter) {
    const start = performance.now(); const result = query.call(this, program, parameter); const info = programs.get(program);
    if (parameter === this.LINK_STATUS && info) {
      record({ method: 'getProgramParameter', start, end: performance.now(), kind: info.kind });
      if (result && !info.ready) { info.ready = true; record({ method: 'ready', start, end: performance.now(), kind: info.kind }); }
    }
    return result;
  };
  new PerformanceObserver(list => { if (window.pointBench.active) for (const entry of list.getEntries()) window.pointBench.longTasks.push({ start: entry.startTime, duration: entry.duration }); }).observe({ type: 'longtask', buffered: false });
  const frame = (time) => { if (window.pointBench.active) window.pointBench.frames.push(time); requestAnimationFrame(frame); }; requestAnimationFrame(frame);
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') console.log(message.text()); });
const scenarios = [{ name: '0 points / Debug open', count: 0, debug: true }, { name: '3 points / Debug open', count: 3, debug: true }, { name: '4 points / Debug open', count: 4, debug: true }, { name: '4 points / Debug closed', count: 4, debug: false }];
function sourceFor(count, workload, variant) {
  const salt = (0.123 + variant / 100003).toFixed(9);
  const calculation = workload === 'simple' ? 'float field = sin(uv.x * 6.0 + u_time) + cos(uv.y * 4.0 + phase);' : `vec2 p = uv * 2.0 - 1.0;\n  float field = 0.0;\n  for (int i = 0; i < 24; i++) { p = mat2(0.8, -0.6, 0.6, 0.8) * p * 1.013 + vec2(sin(p.y + phase), cos(p.x - phase)) * 0.03; field += sin(p.x * float(i + 1) + p.y) / float(i + 1); }`;
  const markers = ['uv', 'field', 'col', 'sin(u_time + field)'].slice(0, count).map(expression => `  // point ${expression}`).join('\n');
  return `void main() {\n  vec2 uv = gl_FragCoord.xy / u_resolution;\n  float phase = ${salt};\n  ${calculation}\n  vec3 col = 0.5 + 0.5 * cos(vec3(field, field + 2.0, field + 4.0) + phase);\n${markers}\n  fragColor = vec4(col, 1.0);\n}`;
}
const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  if (fraction === 0.5) return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
};
let id;
try {
  const tweaks = JSON.parse(await readFile('src/shaderlibrary/assets/default/tweaks.json', 'utf8'));
  const response = await context.request.post(base + '/api/sketches', { data: { title: 'Disposable point compilation benchmark', shader: sourceFor(0, 'simple', 0), tweaks, isDraft: false } });
  const data = await response.json(); if (!response.ok()) throw new Error(JSON.stringify(data)); id = data.sketch.id;
  await page.goto(base + '/sketch/' + id, { waitUntil: 'networkidle' });
  await page.locator('.monaco-editor').waitFor({ state: 'visible' });
  await page.locator('#code-auto-input').check();
  const environment = await page.locator('#canvas').evaluate(canvas => { const gl = canvas.getContext('webgl2'); const info = gl.getExtension('WEBGL_debug_renderer_info'); return { renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), parallelCompile: !!gl.getExtension('KHR_parallel_shader_compile'), userAgent: navigator.userAgent }; });
  const records = [];
  let variant = 1000;
  for (const workload of ['simple', 'iterative']) {
    for (let repetition = -1; repetition < trials; repetition++) {
      const order = scenarios.map((_, index) => scenarios[(index + repetition + 1) % scenarios.length]);
      for (const scenario of order) {
        await page.getByText(scenario.debug ? 'Debug' : 'Values', { exact: true }).click();
        await page.waitForTimeout(100);
        const box = await page.locator('#canvas').boundingBox(); await page.mouse.move(box.x + box.width * 0.63, box.y + box.height * 0.43);
        const input = page.locator('.monaco-editor [role="textbox"][aria-label="Editor content"]').first(); await input.focus(); await page.keyboard.press('ControlOrMeta+A');
        await page.evaluate(() => { window.pointBench.events = []; window.pointBench.frames = []; window.pointBench.longTasks = []; window.pointBench.active = true; });
        await page.evaluate(source => navigator.clipboard.writeText(source), sourceFor(scenario.count, workload, ++variant));
        await page.keyboard.press('ControlOrMeta+V');
        await page.waitForFunction(({ debug, count }) => { const events = window.pointBench.events; return events.some(event => event.kind === 'main' && event.method === 'ready') && (!debug || !count || events.some(event => event.kind === 'point' && event.method === 'ready' && event.start >= events.find(event => event.kind === 'main' && event.method === 'ready').end)) && document.querySelector('#code-status')?.classList.contains('ok') && (!debug || document.querySelectorAll('.point-test').length === count); }, scenario, { timeout: 10000 }).catch(async error => { console.log(JSON.stringify({ scenario, status: await page.locator('#code-status').textContent(), diagnostic: await page.evaluate(() => ({ events: window.pointBench.events, code: document.querySelector('.monaco-editor .view-lines')?.textContent, tests: document.querySelectorAll('.point-test').length, errors: [...document.querySelectorAll('.point-test-error')].map(e => e.textContent) })) }, null, 2)); throw error; });
        await page.waitForTimeout(100);
        const result = await page.evaluate(() => {
          window.pointBench.active = false; const { events, frames, longTasks } = window.pointBench;
          const start = Math.min(...events.filter(event => event.method === 'compileShader' && event.kind === 'main').map(event => event.start));
          const ready = events.filter(event => event.method === 'ready' && event.end >= start); const end = Math.max(...ready.map(event => event.end));
          const blocking = events.filter(event => event.start >= start && ['compileShader', 'linkProgram', 'getShaderParameter', 'getProgramParameter'].includes(event.method));
          const sum = (items) => items.reduce((total, event) => total + event.end - event.start, 0);
          const gaps = frames.slice(1).map((time, index) => time - frames[index]).filter((_, index) => frames[index] >= start - 50 && frames[index] <= end + 100);
          return { compileWallMs: end - start, mainReadyMs: Math.max(...ready.filter(event => event.kind === 'main').map(event => event.end)) - start, pointBlockingMs: sum(blocking.filter(event => event.kind === 'point')), totalBlockingMs: sum(blocking), maxFrameGapMs: Math.max(0, ...gaps), longTaskMs: longTasks.filter(task => task.start >= start - 50 && task.start <= end + 100).reduce((total, task) => total + task.duration, 0), programs: ready.map(event => event.kind), details: blocking.map(event => ({ kind: event.kind, method: event.method, ms: event.end - event.start })) };
        });
        if (!scenario.debug && result.programs.includes('point')) throw new Error('Points compiled with Debug closed');
        if (await page.locator('.point-test-error').count()) throw new Error(await page.locator('.point-test-error').allTextContents());
        if (repetition >= 0) records.push({ workload, scenario: scenario.name, ...result });
      }
      console.log(`${workload}: ${repetition < 0 ? 'warmup' : `trial ${repetition + 1}/${trials}`} complete`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
  const summary = [];
  for (const workload of ['simple', 'iterative']) for (const scenario of scenarios) {
    const rows = records.filter(row => row.workload === workload && row.scenario === scenario.name);
    const metrics = {};
    for (const key of ['compileWallMs', 'mainReadyMs', 'pointBlockingMs', 'totalBlockingMs', 'maxFrameGapMs', 'longTaskMs']) metrics[key] = { median: percentile(rows.map(row => row[key]), 0.5), p95: percentile(rows.map(row => row[key]), 0.95) };
    summary.push({ workload, scenario: scenario.name, trials: rows.length, ...metrics });
  }
  await writeFile(output, JSON.stringify({ environment, summary, records, errors }, null, 2));
  console.log(JSON.stringify({ environment, summary, output }, null, 2));
} finally {
  try {
    if (id) {
      const response = await context.request.delete(base + '/api/sketches/' + id);
      if (!response.ok()) throw new Error('Could not delete the disposable benchmark sketch: ' + response.status());
    }
  } finally {
    await browser.close();
  }
}
