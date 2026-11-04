import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const base = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const browser = await chromium.launch({ headless: process.env.HEADED !== '1' });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? 'playwright/.auth/definition-local.json', viewport: { width: 1500, height: 1000 } });
await context.addInitScript(() => {
  window.metrics = { sent: 0, received: 0, bytes: 0, durations: [], longTasks: [], batches: [], failures: 0 };
  new PerformanceObserver(list => window.metrics.longTasks.push(...list.getEntries().map(e => e.duration))).observe({ type: 'longtask', buffered: true });
  const Original = Worker;
  window.Worker = class extends Original {
    postMessage(data, ...args) {
      if (data.kind === 'definitions' && window.definitionFailure) {
        const failure = window.definitionFailure;
        window.definitionFailure = undefined;
        window.metrics.failures++;
        if (failure === 'error') setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: { id: data.id, error: 'Injected regression failure' } })), 0);
        if (failure === 'crash') setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'Injected worker crash' })), 0);
        return;
      }
      if (typeof data.source === 'string') {
        window.metrics.sent++;
        window.metrics.bytes += data.source.length * 2;
        if (data.kind === 'definitions') window.metrics.batches.push({ offsets: data.offsets, sourceLength: data.source.length });
        const start = performance.now();
        const listener = event => {
          if (event.data.id !== data.id) return;
          this.removeEventListener('message', listener);
          window.metrics.received++;
          window.metrics.durations.push(performance.now() - start);
        };
        this.addEventListener('message', listener);
      }
      return super.postMessage(data, ...args);
    }
  };
});
const page = await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.stack));
let id;
try {
  const response = await context.request.post(base + '/api/sketches', { data: { title: 'Disposable review performance', shader: 'void main() { fragColor = vec4(1.0); }', tweaks: { main: '', baseline: {}, variations: {} } } });
  if (!response.ok()) throw Error(await response.text());
  id = (await response.json()).sketch.id;
  await page.goto(base + '/sketch/' + id, { waitUntil: 'networkidle' });
  if (await page.locator('#code-editor-button').isVisible()) await page.locator('#code-editor-button').click();
  await page.locator('#code-editor-mount .monaco-editor').waitFor();
  await page.locator('#code-auto-input').uncheck();
  await page.locator('#code-suggestions-input').uncheck();
  await page.locator('#code-explain input').uncheck();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(r => /editor\.api-.*\.js/.test(r.name)).name;
    const m = await import(url);
    window.ed = m.editor.getEditors().find(e => e.getDomNode()?.closest('#code-editor-mount'));
  });
  for (const size of [100, 1000, 4000]) {
    await page.evaluate(size => {
      const declarations = Array.from({ length: size }, (_, i) => `float value${i} = ${i}.0;`);
      const uses = Array.from({ length: 40 }, (_, i) => `  float result${i} = value${i} + sin(value${i});`);
      ed.setValue([...declarations, 'void main() {', ...uses, '  fragColor = vec4(result0);', '}'].join('\n'));
      ed.setPosition({ lineNumber: size + 2, column: 22 });
      ed.revealLineInCenter(size + 2, 1);
      ed.focus();
    }, size);
    await page.waitForTimeout(300);
    await page.mouse.move(0, 0);
    await page.evaluate(() => { metrics.sent = metrics.received = metrics.bytes = 0; metrics.durations = []; metrics.longTasks = []; metrics.batches = []; });
    const start = Date.now();
    await page.keyboard.down('Control');
    let completed = true;
    try { await page.waitForFunction(() => document.querySelectorAll('.code-definition-symbol-link').length > 0, { timeout: 20000 }); } catch { completed = false; }
    const elapsed = Date.now() - start;
    assert(completed, 'Visible definition scan did not finish');
    assert(elapsed < 2000, `Cold visible scan exceeded 2 seconds: ${elapsed}ms`);
    const batchStats = await page.evaluate(() => {
      const e = window.ed;
      const model = e.getModel();
      return metrics.batches.map(batch => ({
        count: batch.offsets.length,
        allVisible: batch.offsets.every(offset => e.getVisibleRanges().some(range => range.containsPosition(model.getPositionAt(offset - batch.sourceLength + model.getValueLength())))),
      }));
    });
    assert.equal(batchStats.length, 1, 'Visible scan should send one batch');
    assert(batchStats[0].allVisible, 'Scan queried an offscreen identifier');
    assert(batchStats[0].count < 250, 'Request count must depend on viewport, not shader length');
    console.log(JSON.stringify({ size, coldElapsedMs: elapsed, completed, ...await page.evaluate(() => ({ sent: metrics.sent, received: metrics.received, bytes: metrics.bytes, maxRequestMs: Math.max(...metrics.durations), longTasks: metrics.longTasks, links: document.querySelectorAll('.code-definition-symbol-link').length })) }));
    await page.keyboard.up('Control');
    await page.waitForTimeout(100);
    const warmStart = Date.now();
    await page.keyboard.down('Control');
    if (completed) await page.waitForFunction(() => document.querySelectorAll('.code-definition-symbol-link').length > 0);
    assert.equal(await page.evaluate(() => metrics.batches.length), 1, 'Cached scan sent another request');
    console.log(JSON.stringify({ size, warmElapsedMs: Date.now() - warmStart, requests: await page.evaluate(() => metrics.sent) }));
    await page.keyboard.up('Control');
  }
  await page.evaluate(() => {
    ed.setValue(Array.from({ length: 4000 }, (_, i) => `float stale${i} = ${i}.0;`).join('\n') + '\nvoid main() { fragColor = vec4(stale1); }');
    ed.setPosition({ lineNumber: 4001, column: 35 }); ed.revealLineInCenter(4001, 1); ed.focus();
    metrics.batches = [];
  });
  await page.keyboard.down('Control');
  await page.waitForFunction(() => metrics.batches.length > 0);
  await page.evaluate(() => {
    ed.setValue('float replacementValue = 1.0;\nvoid main() { fragColor = vec4(replacementValue); }');
    ed.setPosition({ lineNumber: 2, column: 35 }); ed.setScrollTop(0);
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.code-definition-symbol-link')].some(node => node.textContent === 'replacementValue'));
  assert.deepEqual(await page.locator('.code-definition-symbol-link').allTextContents(), ['replacementValue']);
  await page.keyboard.up('Control');
  await page.waitForFunction(() => !document.querySelector('.code-definition-symbol-link'));
  await page.locator('#code-search-button').click();
  const inactiveRequests = await page.evaluate(() => metrics.sent);
  await page.keyboard.down('Control');
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => metrics.sent), inactiveRequests, 'Inactive editor scanned identifiers');
  await page.keyboard.up('Control');
  await page.keyboard.press('Escape');
  console.log('Canceled scans reject stale results; inactive editor does not scan');
  await page.evaluate(() => {
    ed.setValue('float foo(float x) { return x; }\nvoid main() {\n float y = foo(1.0);\n fragColor = vec4(y);\n}');
    ed.setPosition({ lineNumber: 3, column: 13 }); ed.focus();
  });
  await page.keyboard.press('Control+ArrowDown');
  await page.waitForFunction(() => ed.getPosition().lineNumber === 1);
  await page.keyboard.press('ArrowRight');
  const before = await page.evaluate(() => ed.getPosition());
  await page.keyboard.press('Control+ArrowUp');
  console.log(JSON.stringify({ historyAfterCaretMove: { before, after: await page.evaluate(() => ed.getPosition()) } }));
  assert.equal((await page.evaluate(() => ed.getPosition())).lineNumber, 3);
  await page.evaluate(() => {
    ed.setValue('#define SCALE 2.0\nvoid main() {\n // SCALE should remain a comment\n fragColor = vec4(SCALE);\n}');
    ed.setPosition({ lineNumber: 3, column: 6 }); ed.focus();
  });
  await page.keyboard.press('Control+ArrowDown');
  await page.waitForTimeout(300);
  console.log(JSON.stringify({ macroCommentJump: await page.evaluate(() => ed.getPosition()) }));
  assert.equal((await page.evaluate(() => ed.getPosition())).lineNumber, 3);
  for (const text of ['/* SCALE */', '"SCALE"', '/* unterminated SCALE']) {
    await page.evaluate(text => {
      ed.setValue('#define SCALE 2.0\n' + text);
      ed.setPosition({ lineNumber: 2, column: text.indexOf('SCALE') + 2 }); ed.focus();
    }, text);
    const position = await page.evaluate(() => ed.getPosition());
    await page.keyboard.press('Control+ArrowDown');
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => ed.getPosition()), position, text);
  }
  for (const failure of ['error', 'timeout', 'crash']) {
    await page.evaluate(failure => {
      ed.setValue('float uniqueValue = 0.3;\nvoid main() { fragColor = vec4(uniqueValue); }\n' + '\n'.repeat(metrics.failures));
      ed.setPosition({ lineNumber: 2, column: 45 }); ed.focus();
      window.definitionFailure = failure;
    }, failure);
    await page.keyboard.down('Control');
    await page.waitForFunction(() => !window.definitionFailure);
    await page.waitForTimeout(failure === 'timeout' ? 5300 : 200);
    assert.equal(await page.locator('.code-definition-symbol-link').count(), 0);
    await page.keyboard.up('Control');
    await page.keyboard.down('Control');
    await page.waitForFunction(() => document.querySelectorAll('.code-definition-symbol-link').length > 0);
    await page.keyboard.up('Control');
    console.log(`${failure}: retry recovered visible definitions`);
  }
  await page.evaluate(() => {
    ed.setValue('float uniqueValue = 0.3;\nvoid main() { fragColor = vec4(uniqueValue); }');
    ed.setPosition({ lineNumber: 2, column: 45 }); ed.focus();
  });
  await page.waitForFunction(() => !document.querySelector('#code-compile').disabled);
  const compilePosition = await page.evaluate(() => ed.getPosition());
  await page.keyboard.press('Control+Enter');
  await page.waitForFunction(() => document.querySelector('#code-compile').disabled);
  assert.deepEqual(await page.evaluate(() => ed.getPosition()), compilePosition, 'Compile shortcut navigated');
  console.log('Ctrl+Enter compiled pending edits and preserved caret');
  await page.evaluate(() => {
    ed.setValue('float foo(float x) { return x; }\nvoid main() {\n float y = foo(1.0);\n fragColor = vec4(y);\n}');
    ed.setPosition({ lineNumber: 3, column: 13 }); ed.focus();
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.evaluate(() => { ed.setPosition({ lineNumber: 3, column: 13 }); ed.focus(); });
  const start = Date.now();
  await page.keyboard.press('Control+ArrowDown');
  await page.waitForFunction(() => ed.getPosition().lineNumber === 1);
  console.log(JSON.stringify({ throttledKeyboardJumpMs: Date.now() - start, errors }));
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  await page.locator('#code-suggestions-input').check();
  await page.locator('#code-explain input').check();
  await page.evaluate(() => {
    ed.setValue('struct Surface { float distance; };\nfloat reviewCombine(float a, float b) { return a + b; }\nvoid main() {\n Surface surface;\n surface.\n}');
    ed.setPosition({ lineNumber: 5, column: 10 }); ed.focus();
  });
  await page.keyboard.press('Control+Space');
  await page.locator('.suggest-widget.visible .monaco-list-row').filter({ hasText: 'distance' }).waitFor();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    ed.setValue('float reviewCombine(float a, float b) { return a + b; }\nvoid main() {\n reviewCombine(1.0, );\n}');
    ed.setPosition({ lineNumber: 3, column: 21 }); ed.focus();
  });
  await page.keyboard.press('Control+Shift+Space');
  await page.locator('.parameter-hints-widget.visible').waitFor();
  assert.match(await page.locator('.parameter-hints-widget.visible').innerText(), /float a.*float b/s);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    ed.setValue('struct Surface { float distance; };\nvoid main() { Surface surface; fragColor = vec4(surface.distance); }');
    ed.setPosition({ lineNumber: 2, column: 23 }); ed.focus();
  });
  await page.waitForFunction(() => document.querySelector('#code-explanation')?.textContent?.includes('distance'));
  console.log('Struct completion, function signatures, and struct explanation passed');
  const disabled = await context.newPage();
  disabled.on('pageerror', error => errors.push(error.stack));
  await disabled.route('**/features.json', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), intellisense: false } });
  });
  await disabled.goto(base + '/sketch/' + id, { waitUntil: 'networkidle' });
  if (await disabled.locator('#code-editor-button').isVisible()) await disabled.locator('#code-editor-button').click();
  await disabled.locator('#code-editor-mount .monaco-editor').waitFor();
  await disabled.locator('#code-auto-input').uncheck();
  await disabled.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(r => /editor\.api-.*\.js/.test(r.name)).name;
    const m = await import(url);
    window.ed = m.editor.getEditors().find(e => e.getDomNode()?.closest('#code-editor-mount'));
    ed.setValue('void main() { fragColor = vec4(0.5); }'); ed.focus();
  });
  await disabled.waitForFunction(() => !document.querySelector('#code-compile').disabled);
  await disabled.keyboard.press('Control+Enter');
  await disabled.waitForFunction(() => document.querySelector('#code-compile').disabled);
  assert.equal(await disabled.locator('#code-suggestions-input').count(), 0);
  await disabled.close();
  console.log('Compile shortcut passed with IntelliSense disabled');
  assert.deepEqual(errors, []);
} finally {
  if (id) console.log('cleanup', (await context.request.delete(base + '/api/sketches/' + id)).status());
  await browser.close();
}




