import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3017';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Use an isolated local backend');
const credentials = process.env.TEST_PASSWORD
  ? { username: process.env.TEST_USERNAME, password: process.env.TEST_PASSWORD }
  : JSON.parse((await readFile('playwright/.auth/new-folding-user.json', 'utf8')).replace(/^\uFEFF/, ''));
const browser = await chromium.launch();
const contexts = [];
const ids = [];
const errors = [];
const failures = [];
let owner;
let peerId;
const source = '#define SCALE 2.0\nstruct Surface { float value; };\nfloat shade(float value) {\n  return value;\n}/*-*/\nvoid main() {\n  float amount = 0.5;\n  Surface surface;\n  float result = shade(amount) * SCALE;\n  fragColor = vec4(result);\n}\n';

async function verify(name, run) {
  try { await run(); console.log(`PASS: ${name}`); }
  catch (error) { failures.push(name); console.error(`FAIL: ${name}: ${error.message}`); }
}

async function account(peer = false) {
  let login = credentials;
  if (peer) {
    login = { username: `affordances-${randomUUID()}`, password: randomUUID() };
    const created = await owner.request.post(`${base}/api/admin/users`, { data: { ...login, displayName: 'Disposable Affordance Peer', role: 'admin' } });
    assert(created.ok(), await created.text());
    peerId = (await created.json()).id;
  }
  const context = await browser.newContext({ viewport: { width: 1500, height: 1100 } });
  contexts.push(context);
  assert((await context.request.post(`${base}/api/auth/login`, { data: login })).ok());
  return context;
}

async function create(collaborative = false) {
  const response = await owner.request.post(`${base}/api/sketches`, { data: { title: 'Disposable editor affordance regression', shader: source, tweaks: { baseline: { sketch: {}, passes: {} } }, editableBy: collaborative ? 'everyone' : 'only_me' } });
  assert(response.ok(), await response.text());
  const id = (await response.json()).sketch.id;
  ids.push(id);
  return id;
}

async function open(context, id) {
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/sketch/${id}`);
  await page.locator('.monaco-editor').waitFor();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry => /editor.*api/.test(entry.name)).name;
    const api = await import(url);
    window.testEditor = (api.editor ?? Object.values(api).find(value => value && typeof value.getEditors === 'function')).getEditors()[0];
  });
  return page;
}

async function point(page, line, word) {
  return page.evaluate(async ({ line, word }) => {
    const editor = window.testEditor;
    const column = editor.getModel().getLineContent(line).indexOf(word) + 2;
    editor.focus();
    editor.revealPositionInCenterIfOutsideViewport({ lineNumber: line, column }, 1);
    await new Promise(requestAnimationFrame);
    const position = editor.getScrolledVisiblePosition({ lineNumber: line, column });
    const bounds = editor.getDomNode().getBoundingClientRect();
    return { x: bounds.left + position.left, y: bounds.top + position.top + position.height / 2 };
  }, { line, word });
}

try {
  owner = await account();
  const page = await open(owner, await create());
  for (const enabled of [false, true]) {
    await page.locator('#code-suggestions-input').setChecked(enabled);
    await page.locator('#code-explain input').setChecked(enabled);
    await verify(`Ctrl shows every definition link with explain ${enabled}`, async () => {
      await page.evaluate(() => window.testEditor.focus());
      await page.mouse.move(1000, 800);
      await page.keyboard.down('Control');
      try {
        await page.waitForFunction(() => document.querySelectorAll('.code-definition-symbol-link').length > 0);
        const links = await page.locator('.code-definition-symbol-link').evaluateAll(nodes => nodes.map(node => ({ text: node.textContent, decoration: getComputedStyle(node).textDecorationLine, cursor: getComputedStyle(node).cursor })));
        assert(['shade', 'amount', 'Surface', 'SCALE'].every(word => links.some(link => link.text === word)));
        assert(links.every(link => link.decoration.includes('underline') && link.cursor === 'pointer'), JSON.stringify(links));
      } finally { await page.keyboard.up('Control'); }
      await page.waitForFunction(() => !document.querySelector('.code-definition-symbol-link'));
    });
    await verify(`Ctrl-click jumps to functions, variables, macros and structs with explain ${enabled}`, async () => {
      for (const test of [{ line: 9, word: 'shade', target: 3 }, { line: 9, word: 'amount', target: 7 }, { line: 9, word: 'SCALE', target: 1 }, { line: 8, word: 'Surface', target: 2 }]) {
        const p = await point(page, test.line, test.word);
        await page.mouse.move(p.x, p.y);
        await page.keyboard.down('Control');
        try {
          await page.locator('.goto-definition-link').waitFor();
          await page.mouse.click(p.x, p.y);
        } finally { await page.keyboard.up('Control'); }
        await page.waitForFunction(target => window.testEditor.getPosition().lineNumber === target, test.target);
      }
    });
  }
  await page.mouse.move(1000, 800);
  await verify('search results have visible highlights', async () => {
    await page.locator('#code-search-button').click();
    await page.locator('#code-search-input').fill('shade');
    await page.waitForFunction(() => document.querySelectorAll('.code-search-match').length >= 2);
    assert.equal(await page.locator('#code-search-count').textContent(), '1/2');
    assert(await page.locator('.code-search-match').evaluateAll(nodes => nodes.every(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')));
  });
  await page.locator('#code-search-close').click();
  await verify('compiler type errors have visible token outlines', async () => {
    await page.evaluate(() => window.testEditor.setValue('float sdCircle(vec2 p, float r) { return length(p) - r; }\nvoid main() {\n vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);\n fragColor = vec4(1.0);\n}'));
    await page.locator('#code-status.error').waitFor();
    await page.locator('.clearer-error-token').first().waitFor();
    assert.equal(await page.locator('.clearer-error-token').first().evaluate(node => getComputedStyle(node).outlineStyle), 'solid');
  });
  await verify('point probes have visible markers', async () => {
    await page.evaluate(() => window.testEditor.setValue('void main() {\n //point(0.5, 0.5) vec2(0.0)\n fragColor = vec4(0.0, 0.0, 0.0, 1.0);\n}'));
    const dot = page.locator('.point-probe-pinned:not([hidden]) .point-probe-dot').first();
    await dot.waitFor();
    assert.notEqual(await dot.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert(await dot.evaluate(node => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0));
  });
  await verify('circle annotations have visible unfilled strokes', async () => {
    await page.evaluate(() => window.testEditor.setValue('void main() {\n //circle(0.5, 0.5) 0.2, (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y)\n fragColor = vec4(0.0, 0.0, 0.0, 1.0);\n}'));
    const circle = page.locator('.point-probe-pinned:not([hidden]) ellipse').first();
    await circle.waitFor();
    const style = await circle.evaluate(node => ({ stroke: getComputedStyle(node).stroke, fill: getComputedStyle(node).fill }));
    assert(style.stroke !== 'none' && style.fill === 'none', JSON.stringify(style));
    await page.evaluate(() => window.testEditor.setValue('void main() {\n //circle(0.5, 0.5) -0.2, (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y)\n fragColor = vec4(0.0, 0.0, 0.0, 1.0);\n}'));
    await page.locator('.point-probe-negative').waitFor();
    assert.notEqual(await page.locator('.point-probe-negative').first().evaluate(node => getComputedStyle(node).strokeDasharray), 'none');
  });
  const sharedId = await create(true);
  const first = await open(owner, sharedId);
  const second = await open(await account(true), sharedId);
  await verify('show others off hides collaborator selections and cursors', async () => {
    await first.locator('#code-show-others-input').check();
    await second.evaluate(() => {
      window.testEditor.setSelection({ startLineNumber: 7, startColumn: 3, endLineNumber: 7, endColumn: 20 });
      window.testEditor.focus();
    });
    await first.waitForFunction(() => [...document.querySelectorAll('[class*="yRemoteSelection-"]')].some(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    await first.locator('#code-show-others-input').uncheck();
    const styles = await first.locator('[class*="yRemoteSelection-"] , [class*="yRemoteSelectionHead-"]').evaluateAll(nodes => nodes.map(node => ({ visible: node.checkVisibility() && getComputedStyle(node).visibility !== 'hidden', background: getComputedStyle(node).backgroundColor, border: getComputedStyle(node).borderLeftWidth })));
    assert(styles.every(style => !style.visible || (style.background === 'rgba(0, 0, 0, 0)' && style.border === '0px')), JSON.stringify(styles));
    await second.evaluate(() => {
      window.testEditor.executeEdits('remote-visibility-regression', [{ range: { startLineNumber: 7, startColumn: 1, endLineNumber: 7, endColumn: 1 }, text: ' ' }]);
      window.testEditor.setSelection({ startLineNumber: 8, startColumn: 3, endLineNumber: 8, endColumn: 12 });
    });
    await first.waitForFunction(() => window.testEditor.getModel().getLineContent(7).startsWith('   float'));
    await first.waitForFunction(() => { const nodes = [...document.querySelectorAll('[class*="yRemoteSelection-"]')]; return nodes.length > 0 && nodes.every(node => getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)'); });
    await first.locator('#code-show-others-input').check();
    await first.waitForFunction(() => [...document.querySelectorAll('[class*="yRemoteSelection-"]')].some(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)'));
  });
  assert.deepEqual(errors, []);
  if (process.env.EXPECT_BROKEN) assert.equal(failures.length, 7, JSON.stringify(failures));
  else assert.deepEqual(failures, []);
} finally {
  for (const context of contexts) for (const page of context.pages()) await page.close();
  if (owner) for (const id of ids) assert((await owner.request.delete(`${base}/api/sketches/${id}`)).ok());
  if (peerId) assert((await owner.request.delete(`${base}/api/admin/users/${peerId}`)).ok());
  await browser.close();
}
