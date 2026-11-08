import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const base = process.env.BASE_URL ?? 'http://127.0.0.1:3017';
try {
  await page.route('**/folding-fixture', route => route.fulfill({ contentType: 'text/html', body: '<div id="code-editor-mount" style="width:460px;height:800px"></div>' }));
  await page.goto(`${base}/folding-fixture`);
  await page.addStyleTag({ url: `${base}/src/page/css/variables.css` });
  await page.addStyleTag({ url: `${base}/src/page/css/components.css` });
  await page.evaluate(async () => {
    const monaco = await import('/node_modules/monaco-editor/esm/vs/editor/editor.api.js');
    await import('/node_modules/monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js');
    await import('/node_modules/monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js');
    const { registerGlsl } = await import('/src/shaderlibrary/editor/glslLanguage.ts');
    const { setupFolding } = await import('/src/shaderlibrary/editor/folding.ts');
    registerGlsl(monaco);
    window.monaco = monaco;
    window.editor = monaco.editor.create(document.querySelector('#code-editor-mount'), {
      value: 'vec3 rotate(\n  vec3 p,\n  float angle\n)\n{\n  return p;\n}\n\nstruct Result\n{\n  vec3 p;\n};\n\nvoid main() {\n  if (true) {\n    return;\n  }\n}',
      language: 'glsl', theme: 'vs-dark', scrollBeyondLastLine: false, wordWrap: 'on', fontSize: 20, folding: true, foldingStrategy: 'auto', foldingHighlight: false, showFoldingControls: 'always', minimap: { enabled: false }, automaticLayout: true,
    });
    setupFolding(monaco, window.editor);
    window.setSource = value => { window.editor.setModel(monaco.editor.createModel(value, 'glsl')); };
    window.regions = async () => (await window.editor.getContribution('editor.contrib.folding').getFoldingModel()).getRegionsInside(null).map(r => ({ start: r.startLineNumber, end: r.endLineNumber, closed: r.isCollapsed }));
  });
  await page.waitForFunction(async () => (await window.regions()).length === 4);
  await page.evaluate(() => { window.editor.setPosition({ lineNumber: 4, column: 1 }); window.editor.focus(); });
  await page.keyboard.press('Control+ArrowLeft');
  await page.waitForFunction(() => window.editor.getValue().includes('  /*-*/'));
  await page.waitForFunction(() => document.querySelector('.code-folding-preview'));
  assert.match((await page.locator('.code-folding-preview').first().innerText()).replaceAll('\u00a0', ' '), /\(vec3 p, float angle\) \{ \.\.\. \}/);
  assert.equal(await page.locator('.code-folding-declaration').first().evaluate(e => getComputedStyle(e).fontSize), '15px');
  await page.locator('.code-folding-preview').first().click();
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  console.log('keyboard and click passed');
  const original = await page.evaluate(() => window.editor.getValue());
  await page.evaluate(() => window.editor.trigger('test', 'editor.foldAll', {}));
  await page.waitForFunction(() => (window.editor.getValue().match(/\/\*-\*\//g) ?? []).length === 4);
  console.log('foldAll passed');
  const saved = await page.evaluate(() => window.editor.getValue());
  await page.evaluate(value => window.setSource(value), saved);
  await page.waitForFunction(async () => (await window.regions()).filter(r => r.closed).length === 4);
  await page.evaluate(() => window.editor.trigger('test', 'editor.unfoldAll', {}));
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  assert.equal(await page.evaluate(() => window.editor.getValue()), original);
  await page.evaluate(() => { window.editor.setSelection(new window.monaco.Selection(1, 1, 13, 1)); window.editor.focus(); });
  await page.keyboard.press('Control+ArrowLeft');
  await page.waitForFunction(() => (window.editor.getValue().match(/\/\*-\*\//g) ?? []).length === 2);
  await page.keyboard.press('Control+ArrowRight');
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  console.log('reload and selection passed');
  const longParameters = Array.from({ length: 20 }, (_, i) => `vec3 parameter${i}`).join(', ');
  const longSource = `vec3 long_name(${longParameters}) {\n return vec3(0.0);\n}  /*-*/`;
  await page.evaluate(source => window.setSource(source), longSource);
  await page.waitForFunction(() => [...document.querySelectorAll('.code-folding-preview')].some(e => e.textContent.includes('parameter19')));
  assert.equal(await page.locator('.view-line').count(), 1);
  await page.evaluate(() => window.editor.layout({ width: 280, height: 700 }));
  assert.equal(await page.locator('.view-line').count(), 1);
  await page.locator('.code-folding-preview').first().click({ position: { x: 5, y: 5 } });
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  await page.evaluate(() => { window.editor.trigger('test', 'undo', {}); });
  await page.waitForFunction(() => window.editor.getValue().includes('/*-*/'));
  await page.evaluate(() => window.editor.trigger('test', 'redo', {}));
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  await page.evaluate(() => window.setSource('vec3 short_name(vec3 p) { return p; }  /*-*/'));
  await page.waitForFunction(() => document.querySelector('.code-folding-preview')?.textContent.replaceAll('\u00a0', ' ').includes('(vec3 p)'));
  assert.equal(await page.locator('.view-line').count(), 1);
  await page.locator('.code-folding-preview').first().click({ position: { x: 5, y: 5 } });
  await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  await page.evaluate(() => window.setSource('/* braces { in comments } */\nvoid invalid() {\n bad token\n}  /*-*/\n/* multi\n line\n comment */'));
  await page.waitForFunction(async () => (await window.regions()).length === 2);
  assert.equal((await page.evaluate(() => window.regions()))[0].start, 2);
  await page.waitForFunction(async () => (await window.regions())[0].closed);
  await page.evaluate(() => {
    window.editor.executeEdits('test', [{ range: new window.monaco.Range(1, 1, 1, 1), text: '// inserted\n' }]);
  });
  await page.waitForFunction(async () => (await window.regions())[0].start === 3 && (await window.regions())[0].closed);
  await page.evaluate(() => {
    window.editor.updateOptions({ readOnly: true });
    window.beforeReadOnly = window.editor.getValue();
    window.editor.setPosition({ lineNumber: 3, column: 1 });
    window.editor.focus();
  });
  await page.keyboard.press('Control+ArrowRight');
  assert.equal(await page.evaluate(() => window.editor.getValue()), await page.evaluate(() => window.beforeReadOnly));
  await page.evaluate(() => {
    window.editor.updateOptions({ readOnly: false });
    window.setSource(Array.from({ length: 40 }, (_, i) => '// prefix ' + i).join('\n') + '\nvoid bottom() {\n' + Array.from({ length: 50 }, () => ' float x = 1.0;').join('\n') + '\n}');
  });
  await page.waitForFunction(async () => (await window.regions()).some(r => r.start === 41));
  await page.evaluate(() => { window.editor.setPosition({ lineNumber: 41, column: 2 }); window.editor.setScrollTop(window.editor.getTopForLineNumber(35)); window.beforeFoldScroll = window.editor.getScrollTop(); window.editor.focus(); });
  await page.keyboard.press('Control+ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.code-folding-preview'));
  assert(Math.abs(await page.evaluate(() => window.editor.getScrollTop() - window.beforeFoldScroll)) < 2, 'folding at the bottom must preserve scroll');
  await page.locator('.code-folding-preview').first().click({ position: { x: 5, y: 5 } });
  await page.waitForFunction(() => !document.querySelector('.code-folding-preview'));
  await page.evaluate(() => { window.beforeFoldScroll = window.editor.getScrollTop(); });
  await page.locator('.codicon-folding-expanded').first().click();
  await page.waitForFunction(() => document.querySelector('.code-folding-preview'));
  assert(Math.abs(await page.evaluate(() => window.editor.getScrollTop() - window.beforeFoldScroll)) < 2, 'gutter folding at the bottom must preserve scroll');
  await page.evaluate(() => window.setSource('vec3\n split_name\n( vec3 p )\n{\n return p;\n}  /*-*/'));
  await page.waitForFunction(() => document.querySelector('.code-folding-preview')?.textContent.includes('split_name'));
  assert.equal(await page.locator('.view-line').count(), 1);
  assert.match((await page.locator('.code-folding-preview').first().innerText()).replaceAll('\u00a0', ' '), /split_name\(vec3 p\) \{ \.\.\. \}/);
  await page.evaluate(() => window.editor.updateOptions({ readOnly: true }));
  const beforeSingleReadOnly = await page.evaluate(() => window.editor.getValue());
  await page.locator('.code-folding-preview').first().click({ position: { x: 5, y: 5 } });
  await page.waitForFunction(() => !document.querySelector('.code-folding-preview'));
  assert.equal(await page.evaluate(() => window.editor.getValue()), beforeSingleReadOnly);
  await page.evaluate(() => { window.editor.updateOptions({ readOnly: false }); window.editor.setPosition({ lineNumber: 2, column: 3 }); window.editor.focus(); });
  await page.keyboard.press('Meta+ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.code-folding-preview'));
  await page.screenshot({ path: 'playwright/folding/new-preview.png' });
  const indentedHeader = '  vec3 indented(   \n    vec3 p,\n    float angle\n  )   \n  {\n    return p;\n  }';
  for (const position of [{ lineNumber: 1, column: 1 }, { lineNumber: 1, column: 20 }, { lineNumber: 2, column: 1 }, { lineNumber: 4, column: 6 }, { lineNumber: 5, column: 1 }, { lineNumber: 7, column: 3 }]) {
    await page.evaluate(source => window.setSource(source), indentedHeader);
    await page.waitForFunction(async () => (await window.regions()).length === 1);
    await page.evaluate(position => { window.editor.setPosition(position); window.editor.focus(); }, position);
    await page.keyboard.press('Control+ArrowLeft');
    await page.waitForFunction(() => window.editor.getValue().includes('/*-*/'));
    await page.evaluate(() => { window.editor.setPosition({ lineNumber: 1, column: 1 }); window.editor.focus(); });
    await page.keyboard.press('Control+ArrowRight');
    await page.waitForFunction(() => !window.editor.getValue().includes('/*-*/'));
  }
  await page.evaluate(() => { window.editor.setPosition({ lineNumber: 6, column: 8 }); window.editor.focus(); });
  await page.keyboard.press('Control+ArrowLeft');
  assert(!await page.evaluate(() => window.editor.getValue().includes('/*-*/')));
  console.log('whole header lines, indentation, signature whitespace, braces and ordinary body navigation passed');
  assert.deepEqual(errors, []);
  console.log('folding: shortcuts, selection, markers, reload, nested blocks, comments, invalid GLSL, edits, long previews, narrow viewport, undo/redo and read-only passed');
} finally {
  await browser.close();
}
