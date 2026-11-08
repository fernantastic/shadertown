import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3017';
if (!['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Use an isolated local server');
const credentials = JSON.parse((await readFile('playwright/.auth/new-folding-user.json', 'utf8')).replace(/^\uFEFF/, ''));
const browser = await chromium.launch();
const contexts = [];
const ids = [];
const errors = [];
const shader = 'float helper(float x) {\n  if (x > 0.0) {\n    x *= 0.5;\n  }\n  return x;\n}\n\n/* multiline\n   comment */\nvoid main() {\n  fragColor = vec4(helper(0.37));\n}\n';
let owner;
async function open(id) {
  const context = await browser.newContext();
  contexts.push(context);
  assert((await context.request.post(`${base}/api/auth/login`, { data: credentials })).ok());
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  if (id) { await page.goto(`${base}/sketch/${id}`); await attach(page); }
  return page;
}
async function attach(page) {
  await page.locator('.monaco-editor').waitFor();
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(entry => /editor.*api/.test(entry.name) && !entry.name.includes('/src/')).name;
    const api = await import(url);
    window.testEditor = (api.editor ?? Object.values(api).find(value => value && typeof value.getEditors === 'function')).getEditors()[0];
  });
  await page.waitForFunction(async () => (await window.testEditor.getContribution('editor.contrib.folding').getFoldingModel())?.getRegionsInside(null).length === 4);
}
async function create(shared) {
  const response = await owner.context().request.post(`${base}/api/sketches`, { data: { title: 'Disposable new folding regression', shader, tweaks: { baseline: { sketch: {}, passes: {} } }, editableBy: shared ? 'everyone' : 'only_me' } });
  assert.equal(response.status(), 201);
  const id = (await response.json()).sketch.id;
  ids.push(id);
  return id;
}
async function fold(page, line, closed) {
  await page.evaluate(({ line, closed }) => window.testEditor.trigger('test', closed ? 'editor.fold' : 'editor.unfold', { selectionLines: [line - 1], levels: 1 }), { line, closed });
}
async function state(page, states) {
  await page.waitForFunction(async states => {
    const regions = (await window.testEditor.getContribution('editor.contrib.folding').getFoldingModel()).getRegionsInside(null);
    return Object.entries(states).every(([line, closed]) => regions.find(region => region.startLineNumber === Number(line))?.isCollapsed === closed);
  }, states);
}
async function source(page) { return page.evaluate(() => window.testEditor.getValue()); }
async function converge(a, b) {
  await b.waitForFunction(value => window.testEditor.getValue() === value, await source(a));
}
try {
  owner = await open();
  const shared = await create(true);
  await owner.goto(`${base}/sketch/${shared}`);
  await attach(owner);
  const other = await open(shared);
  await Promise.all([fold(owner, 1, true), fold(other, 8, true)]);
  await state(owner, { 1: true, 8: true });
  await state(other, { 1: true, 8: true });
  await converge(owner, other);
  await fold(other, 2, true);
  await state(owner, { 1: true, 2: true });
  console.log('independent concurrent folds and nested folds converge');
  await owner.evaluate(() => window.testEditor.trigger('test', 'editor.unfoldAll', {}));
  await state(other, { 1: false, 2: false, 8: false });
  await Promise.all([fold(owner, 1, true), fold(other, 1, true)]);
  await state(owner, { 1: true });
  await state(other, { 1: true });
  await converge(owner, other);
  await owner.waitForFunction(() => (window.testEditor.getValue().match(/\/\*-\*\//g) ?? []).length === 1);
  await other.waitForFunction(() => (window.testEditor.getValue().match(/\/\*-\*\//g) ?? []).length === 1);
  await converge(owner, other);
  await fold(owner, 1, false);
  await owner.waitForFunction(() => !window.testEditor.getValue().includes('/*-*/'));
  await other.waitForFunction(() => !window.testEditor.getValue().includes('/*-*/'));
  await state(other, { 1: false });
  assert.doesNotMatch(await source(other), /\/\*-\*\//);
  console.log('same-block concurrent folds converge and expand removes all markers');
  await owner.evaluate(() => { window.testEditor.setPosition({ lineNumber: 1, column: 1 }); window.testEditor.focus(); });
  await owner.keyboard.press('Control+ArrowLeft');
  await state(other, { 1: true });
  await other.evaluate(() => window.testEditor.executeEdits('test', [{ range: { startLineNumber: 3, startColumn: 5, endLineNumber: 3, endColumn: 5 }, text: ' ' }]));
  await state(owner, { 1: true });
  await converge(other, owner);
  await other.reload();
  await attach(other);
  await state(other, { 1: true });
  console.log('keyboard, remote content edits and collaborative reload preserve folds');
  const standalone = await create(false);
  await owner.goto(`${base}/sketch/${standalone}`);
  await attach(owner);
  await fold(owner, 1, true);
  await owner.waitForFunction(() => window.testEditor.getValue().includes('/*-*/'));
  await owner.locator('#code-save-sketch').click();
  await owner.waitForFunction(() => !document.querySelector('.code-tab.dirty'));
  await owner.reload();
  await attach(owner);
  await state(owner, { 1: true });
  const stored = await (await owner.context().request.get(`${base}/api/sketches/${standalone}`)).json();
  assert.match(stored.sketch.shader, /\/\*-\*\//);
  assert.equal(stored.sketch.tweaks.editor, undefined);
  const clean = await source(owner);
  await owner.evaluate(() => { window.testEditor.setPosition({ lineNumber: 11, column: 4 }); window.testEditor.setScrollTop(40); });
  assert.equal(await source(owner), clean);
  await owner.evaluate(async () => {
    window.testEditor.focus();
    const line = window.testEditor.getModel().getLineContent(11);
    window.testEditor.setPosition({ lineNumber: 11, column: line.indexOf('helper') + 2 });
    await window.testEditor.getAction('glsl-intellisense.jumpToDefinition').run();
  });
  await owner.waitForFunction(() => window.testEditor.getPosition().lineNumber === 1);
  await fold(owner, 8, true);
  const beforeReturn = await source(owner);
  await owner.evaluate(() => window.testEditor.getAction('glsl-intellisense.previousDefinitionLocation').run());
  await owner.waitForFunction(() => window.testEditor.getPosition().lineNumber === 11);
  assert.equal(await source(owner), beforeReturn);
  console.log('standalone save/reload, clean scroll/caret and definition return preserve source folding');
  const copy = await owner.context().request.post(`${base}/api/sketches`, { data: { title: 'Disposable folding save-as', shader: stored.sketch.shader, tweaks: stored.sketch.tweaks, action: 'save_as', sourceSketchId: standalone } });
  assert.equal(copy.status(), 201);
  const copyId = (await copy.json()).sketch.id;
  ids.push(copyId);
  await owner.goto(`${base}/sketch/${copyId}`);
  await attach(owner);
  await state(owner, { 1: true });
  console.log('save-as copy preserves folding without extra metadata');
  assert.deepEqual(errors, []);
} finally {
  if (owner) for (const id of ids) assert((await owner.context().request.delete(`${base}/api/sketches/${id}`)).ok());
  await Promise.all(contexts.map(context => context.close()));
  await browser.close();
}
