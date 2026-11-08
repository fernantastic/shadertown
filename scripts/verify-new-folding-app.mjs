import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3017';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Use an isolated local backend');
const credentials = process.env.TEST_PASSWORD
  ? { username: process.env.TEST_USERNAME, password: process.env.TEST_PASSWORD }
  : JSON.parse((await readFile('playwright/.auth/new-folding-user.json', 'utf8')).replace(/^\uFEFF/, ''));
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
let sketchId;
const failures = [];
const shader = 'vec3 rotate(vec3 p, vec3 r) {\n  return p + r;\n}/*-*/\n\nvoid main() {\n  vec3 value = rotate(vec3(0.25), vec3(0.0));\n  fragColor = vec4(value, 1.0);\n}\n';

async function verify(name, run) {
  try { await run(); console.log(`PASS: ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL: ${name}: ${error.message}`); }
}

async function attach() {
  await page.locator('.monaco-editor').waitFor();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry => /editor.*api/.test(entry.name) && !entry.name.includes('/src/')).name;
    const api = await import(url);
    window.testEditor = (api.editor ?? Object.values(api).find(value => value && typeof value.getEditors === 'function')).getEditors()[0]; if (!window.testEditor) throw new Error('No editor in ' + url);
  });
  await page.locator('.code-folding-preview').first().waitFor();
}

async function moveToSymbol(line, word) {
  const point = await page.evaluate(({ line, word }) => {
    const editor = window.testEditor;
    const column = editor.getModel().getLineContent(line).indexOf(word) + 2;
    const position = editor.getScrolledVisiblePosition({ lineNumber: line, column });
    const bounds = editor.getDomNode().getBoundingClientRect();
    return { x: bounds.left + position.left, y: bounds.top + position.top + position.height / 2 };
  }, { line, word });
  await page.mouse.move(point.x, point.y);
}

try {
  const login = await context.request.post(`${base}/api/auth/login`, { data: credentials });
  assert(login.ok());
  const created = await context.request.post(`${base}/api/sketches`, { data: { title: 'Disposable folding hover regression', shader, tweaks: { baseline: { sketch: {}, passes: {} } } } });
  assert(created.ok());
  sketchId = (await created.json()).sketch.id;
  await page.addInitScript(() => {
    localStorage.setItem('explain_code', '1');
    if (!localStorage.getItem('code_explanation_height')) localStorage.setItem('code_explanation_height', '100');
    localStorage.setItem('code_font_size', '20');
  });
  await page.goto(`${base}/sketch/${sketchId}`);
  await attach();
  await verify('folded clickable preview changes background on hover', async () => {
    await page.mouse.move(1000, 800);
    const label = page.locator('.code-folding-preview').first();
    const before = await label.evaluate(element => getComputedStyle(element).backgroundColor);
    await label.hover();
    const after = await label.evaluate(element => getComputedStyle(element).backgroundColor);
    assert.notEqual(after, before);
  });
  await verify('expanded call site shows the rotate explanation', async () => {
    await moveToSymbol(6, 'rotate');
    await page.locator('[data-popup-trigger="hover"]').filter({ hasText: 'vec3 rotate' }).waitFor({ timeout: 3000 });
    assert.match(await page.locator('[data-popup-trigger="hover"]').innerText(), /This file \(Line 1\)/);
    if (!process.env.EXPECT_BROKEN) {
      await mkdir('playwright/folding', { recursive: true });
      await page.screenshot({ path: 'playwright/folding/folded-hover-popup.png' });
    }
  });
  await page.mouse.move(1000, 800);
  await verify('folded declaration name shows the same rotate explanation', async () => {
    await moveToSymbol(1, 'rotate');
    await page.locator('[data-popup-trigger="hover"]').filter({ hasText: 'vec3 rotate' }).waitFor({ timeout: 3000 });
    assert.match(await page.locator('[data-popup-trigger="hover"]').innerText(), /This file \(Line 1\)/);
  });
  await page.mouse.move(1000, 800);
  await verify('explanation dock keeps its saved height on blank lines', async () => {
    await page.evaluate(() => window.testEditor.setPosition({ lineNumber: 6, column: 18 }));
    await page.waitForFunction(() => document.querySelector('#code-explanation')?.textContent.includes('rotate'));
    await page.evaluate(() => window.testEditor.setPosition({ lineNumber: 4, column: 1 }));
    await page.waitForFunction(() => document.querySelector('#code-explanation')?.textContent === '');
    const dock = await page.locator('#code-explanation').evaluate(element => ({ height: element.getBoundingClientRect().height, hidden: element.hidden, lineHeight: getComputedStyle(element).lineHeight }));
    console.log('empty dock:', JSON.stringify(dock));
    assert(!dock.hidden && dock.height >= 90, `dock collapsed: ${JSON.stringify(dock)}`);
  });
  if (!process.env.EXPECT_BROKEN) {
    await verify('folded hover survives font changes and comments shifting lines', async () => {
      await page.evaluate(() => window.testEditor.executeEdits('hover-regression', [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: '// shifted declaration\n' }]));
      for (let index = 0; index < 3; index++) {
        await page.locator('#code-font-inc').click();
        await moveToSymbol(2, 'rotate');
        await page.locator('[data-popup-trigger="hover"]').filter({ hasText: 'Source: This file (Line 2)' }).waitFor();
        await page.mouse.move(1000, 800);
      }
      await moveToSymbol(2, 'rotate');
      await page.locator('[data-popup-trigger="hover"]').waitFor();
      await page.screenshot({ path: 'playwright/folding/folded-hover-popup.png' });
      assert(await page.locator('[data-popup-trigger="hover"]').isVisible());
    });
    await page.mouse.move(1000, 800);
    await verify('explanation toggle hides and restores dock and folded hover', async () => {
      await page.locator('#code-explain input').uncheck();
      assert(await page.locator('#code-explanation').isHidden());
      await moveToSymbol(2, 'rotate');
      assert.equal(await page.locator('[data-popup-trigger="hover"]').count(), 0);
      await page.mouse.move(1000, 800);
      await page.locator('#code-explain input').check();
      await moveToSymbol(2, 'rotate');
      await page.locator('[data-popup-trigger="hover"]').waitFor();
      assert(await page.locator('#code-explanation').isVisible());
    });
    await page.mouse.move(1000, 800);
    await verify('resized dock stays visible across blank lines and reload', async () => {
      const handle = await page.locator('#code-explanation-resize-handle').boundingBox();
      const initial = await page.locator('#code-explanation').evaluate(element => element.getBoundingClientRect().height);
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2 + 40, { steps: 4 });
      await page.mouse.up();
      const resized = await page.locator('#code-explanation').evaluate(element => element.getBoundingClientRect().height);
      assert(Math.abs(resized - initial - 40) < 2);
      await page.evaluate(() => window.testEditor.setPosition({ lineNumber: 5, column: 1 }));
      await page.waitForFunction(() => document.querySelector('#code-explanation').textContent === '');
      assert(Math.abs(await page.locator('#code-explanation').evaluate(element => element.getBoundingClientRect().height) - resized) < 2);
      await page.reload();
      await attach();
      assert(Math.abs(await page.locator('#code-explanation').evaluate(element => element.getBoundingClientRect().height) - resized) < 2);
    });
    await verify('explanations work with suggestions disabled and multiline folded signatures', async () => {
      await page.locator('#code-suggestions-input').uncheck();
      await page.evaluate(() => window.testEditor.setValue('vec3 rotate(\n  vec3 p,\n  vec3 r\n) {\n  return p + r;\n}/*-*/\n\nvoid main() {\n  fragColor = vec4(1.0);\n}'));
      await page.waitForFunction(() => window.testEditor.getModel().getLineDecorations(1).some(d => d.options.inlineClassName === 'code-folding-declaration'));
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await moveToSymbol(1, 'rotate');
      await page.locator('[data-popup-trigger="hover"]').filter({ hasText: 'vec3 rotate' }).waitFor();
      assert.match(await page.locator('[data-popup-trigger="hover"]').innerText(), /This file \(Line 1\)/);
      await page.mouse.move(1000, 800);
      await page.locator('.code-folding-preview').first().click();
      await page.waitForFunction(() => !document.querySelector('.code-folding-preview'));
      await moveToSymbol(1, 'rotate');
      await page.waitForFunction(() => !document.querySelector('[data-popup-trigger="hover"]'));
    });
  }
  await verify('split return type and name retain hover on the compact preview', async () => {
    await page.evaluate(() => window.testEditor.setValue('vec3\nrotate\n(vec3 p, vec3 r)\n{\n return p + r;\n}  /*-*/\nvoid main() { fragColor = vec4(1.0); }'));
    await page.waitForFunction(() => document.querySelector('.code-folding-preview')?.textContent.includes('rotate'));
    await page.mouse.move(1000, 800);
    await page.locator('.code-folding-preview').first().hover();
    await page.locator('[data-popup-trigger="hover"]').filter({ hasText: 'rotate' }).waitFor();
  });
  await mkdir('playwright/folding', { recursive: true });
  await page.screenshot({ path: `playwright/folding/hover-${process.env.EXPECT_BROKEN ? 'before' : 'after'}.png` });
  assert.deepEqual(errors, []);
  if (process.env.EXPECT_BROKEN) assert.deepEqual(failures, ['folded clickable preview changes background on hover', 'folded declaration name shows the same rotate explanation', 'explanation dock keeps its saved height on blank lines']);
  else assert.deepEqual(failures, []);
} finally {
  await page.close();
  if (sketchId) assert((await context.request.delete(`${base}/api/sketches/${sketchId}`)).ok());
  await browser.close();
}
