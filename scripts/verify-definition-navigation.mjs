import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:8791';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const browser = await chromium.launch({ headless: process.env.HEADED !== '1' });
const source = ['#define SCALE 2.0', 'struct Surface { float value; };', 'float amount = 0.5;', 'float shade(float value) { return value; }', 'void main() {', '  float amount = 0.7;', '  Surface surface;', '  float result = shade(amount) * SCALE;', '  fragColor = vec4(sin(result) + u_time);', '}'].join('\n');
const errors = [];
try {
  for (const mac of [false, true]) {
    const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? 'playwright/.auth/definition-local.json', viewport: { width: 1500, height: 1000 } });
    await context.addInitScript(() => {
      window.__definitionRequests = 0;
      const OriginalWorker = window.Worker;
      window.Worker = class extends OriginalWorker {
        postMessage(data, ...args) {
          if (data.kind === 'definitions') window.__definitionRequests++;
          return super.postMessage(data, ...args);
        }
      };
    });
    if (mac) await context.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36' }));
    const page = await context.newPage();
    await page.route('**/features.json', async route => {
      const response = await route.fetch();
      const features = await response.json();
      features.intellisenseSettings = { ...features.intellisenseSettings, popupOnHover: true };
      await route.fulfill({ response, json: features });
    });
    page.on('pageerror', error => errors.push(error.message));
    let id;
    try {
      const response = await context.request.post(base + '/api/sketches', { data: { title: 'Disposable definition navigation regression', shader: source, tweaks: { main: '', baseline: {}, variations: {} } } });
      assert(response.ok(), await response.text());
      id = (await response.json()).sketch.id;
      await page.goto(base + '/sketch/' + id, { waitUntil: 'networkidle' });
      if (await page.locator('#code-editor-button').isVisible()) await page.locator('#code-editor-button').click();
      await page.locator('#code-editor-mount .monaco-editor').waitFor();
      await page.locator('#code-auto-input').uncheck();
      await page.locator('#code-suggestions-input').uncheck();
      await page.locator('#code-explain input').uncheck();
      const api = await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name).find(n => /editor\.api-.*\.js/.test(n)));
      await page.evaluate(async url => { const m = await import(url); window.__definitionEditor = m.editor.getEditors().find(e => e.getDomNode()?.closest('#code-editor-mount')); }, api);
      if (process.env.SHORTCUTS_REPORT === '1') await writeFile(`playwright/.auth/shortcuts-${mac ? 'mac' : 'windows'}.json`, JSON.stringify(await page.evaluate(() => window.__definitionEditor._standaloneKeybindingService.getKeybindings().map(binding => ({ command: binding.command, key: binding.resolvedKeybinding?.getLabel(), when: binding.when?.serialize() }))), null, 2));
      {
        await page.evaluate(() => {
          const e = window.__definitionEditor;
          e.setValue(Array.from({ length: 400 }, (_, i) => `float value${i} = ${i}.0;`).join('\n'));
          e.setScrollTop(0);
        });
        const slider = page.locator('#code-editor-mount .editor-scrollable > .scrollbar.vertical > .slider');
        await slider.waitFor({ state: 'visible' });
        for (let repeat = 0; repeat < 3; repeat++) {
          if (repeat === 1) await page.locator('#code-explain input').check();
          else await page.locator('#code-explain input').uncheck();
          await page.evaluate(() => window.__definitionEditor.setScrollTop(0));
          await page.waitForTimeout(100);
          const box = await slider.boundingBox();
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          const positions = [];
          try {
            for (let step = 1; step <= 8; step++) {
              await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + step * 15);
              await page.waitForTimeout(80);
              positions.push(await page.evaluate(() => window.__definitionEditor.getScrollTop()));
            }
          } finally {
            await page.mouse.up();
          }
          console.log(JSON.stringify({ mac, repeat, scrollbarPositions: positions }));
          assert(positions.every((position, index) => index === 0 || position > positions[index - 1]), 'Scrollbar stopped before mouse release');
        }
        if (process.env.SCROLL_ONLY === '1') continue;
        await page.locator('#code-explain input').uncheck();
        await page.evaluate(source => { const e = window.__definitionEditor; e.setValue(source); e.setPosition({ lineNumber: 1, column: 1 }); e.setScrollTop(0); e.focus(); }, source);
      }
      const modifier = mac ? 'Meta' : 'Control';
      const link = page.locator('#code-editor-mount .goto-definition-link');
      const allLinks = page.locator('#code-editor-mount .code-definition-symbol-link');
      await page.mouse.move(0, 0);
      await page.keyboard.down(modifier);
      await page.waitForFunction(() => {
        const links = [...document.querySelectorAll('#code-editor-mount .code-definition-symbol-link')].map(node => node.textContent);
        return ['shade', 'amount', 'SCALE', 'Surface'].every(word => links.includes(word));
      });
      assert.equal(await allLinks.filter({ hasText: /^(sin|u_time|vec4)$/ }).count(), 0);
      assert.deepEqual(await page.evaluate(() => {
        const model = window.__definitionEditor.getModel();
        return model.getAllDecorations()
          .filter(decoration => decoration.options.inlineClassName === 'code-definition-symbol-link' && decoration.range.startLineNumber <= 3)
          .map(decoration => model.getValueInRange(decoration.range));
      }), []);
      await page.keyboard.up(modifier);
      await allLinks.first().waitFor({ state: 'detached' });
      const requests = await page.evaluate(() => window.__definitionRequests);
      await page.keyboard.down(modifier);
      await allLinks.first().waitFor({ state: 'visible' });
      assert.equal(await page.evaluate(() => window.__definitionRequests), requests, 'Unchanged underline scan should use cached results');
      await page.keyboard.up(modifier);
      await allLinks.first().waitFor({ state: 'detached' });
      const point = async (lineNumber, word) => page.evaluate(async ({ lineNumber, word }) => {
        const e = window.__definitionEditor;
        const column = e.getModel().getLineContent(lineNumber).indexOf(word) + 2;
        e.focus();
        e.revealPositionInCenterIfOutsideViewport({ lineNumber, column }, 1);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        e.revealPositionInCenter({ lineNumber, column }, 1);
        await new Promise(resolve => requestAnimationFrame(resolve));
        const p = e.getScrolledVisiblePosition({ lineNumber, column });
        const bounds = e.getDomNode().getBoundingClientRect();
        return { x: bounds.left + p.left + 2, y: bounds.top + p.top + p.height / 2 };
      }, { lineNumber, word });
      for (let repeat = 0; repeat < 3; repeat++) {
        for (const test of [{ line: 8, word: 'shade', target: 4 }, { line: 8, word: 'amount', target: 6 }, { line: 8, word: 'SCALE', target: 1 }, { line: 7, word: 'Surface', target: 2 }, { line: 4, word: 'value;', target: 4 }]) {
          const p = await point(test.line, test.word);
          await page.mouse.move(p.x, p.y);
          await page.keyboard.down(modifier);
          await link.waitFor({ state: 'visible' });
          assert.equal(await link.evaluate(node => getComputedStyle(node).textDecorationLine), 'underline');
          await page.keyboard.up(modifier);
          await link.waitFor({ state: 'detached' });
          await page.keyboard.down(modifier);
          await link.waitFor({ state: 'visible' });
          await page.evaluate(() => {
            const listener = window.__definitionEditor.onMouseUp(event => {
              window.__definitionClickOrigin = event.target.position;
              listener.dispose();
            });
          });
          await page.mouse.click(p.x, p.y);
          await page.keyboard.up(modifier);
          await page.waitForFunction(({ target, word }) => {
            const e = window.__definitionEditor;
            const p = e.getPosition();
            return p.lineNumber === target && p.column === e.getModel().getLineContent(target).indexOf(word.replace(';', '')) + 1;
          }, test);
          assert.equal(await page.evaluate(() => {
            const e = window.__definitionEditor;
            return e.getModel().getWordAtPosition(e.getPosition())?.word;
          }), test.word.replace(';', ''));
          const state = await page.evaluate(() => ({ text: window.__definitionEditor.getValue(), selections: window.__definitionEditor.getSelections().length }));
          assert.equal(state.text, source);
          assert.equal(state.selections, 1);
          await page.keyboard.press(modifier + '+ArrowUp');
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), await page.evaluate(() => window.__definitionClickOrigin));
        }
        for (const word of ['sin', 'u_time', 'vec4']) {
          const p = await point(9, word);
          await page.mouse.move(p.x, p.y);
          await page.keyboard.down(modifier);
          await page.waitForTimeout(350);
          assert.equal(await link.count(), 0, word);
          await page.mouse.click(p.x, p.y);
          await page.keyboard.up(modifier);
          assert.equal(await page.evaluate(() => window.__definitionEditor.getPosition().lineNumber), 9);
        }
        const p = await point(8, 'shade');
        await page.mouse.click(p.x, p.y);
        assert.equal(await page.evaluate(() => window.__definitionEditor.getPosition().lineNumber), 8);
      }
      await page.mouse.move(0, 0);
      for (const test of [{ line: 8, word: 'shade', target: 4 }, { line: 8, word: 'amount', target: 6 }, { line: 8, word: 'SCALE', target: 1 }, { line: 7, word: 'Surface', target: 2 }]) {
        for (const edge of ['start', 'end']) {
          await page.evaluate(({ line, word, edge }) => {
            const e = window.__definitionEditor;
            const start = e.getModel().getLineContent(line).indexOf(word) + 1;
            e.setPosition({ lineNumber: line, column: start + (edge === 'end' ? word.length : 0) });
            e.focus();
          }, { ...test, edge });
          const origin = await page.evaluate(() => window.__definitionEditor.getPosition());
          await page.keyboard.press(modifier + '+ArrowDown');
          await page.waitForFunction(target => window.__definitionEditor.getPosition().lineNumber === target, test.target);
          await page.keyboard.press(modifier + '+ArrowUp');
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), origin);
        }
      }
      for (let repeat = 0; repeat < 3; repeat++) {
        for (const shortcut of ['ArrowDown']) {
          await page.evaluate(() => {
            const e = window.__definitionEditor;
            e.setPosition({ lineNumber: 8, column: e.getModel().getLineContent(8).indexOf('shade') + 3 });
            e.focus();
          });
          const outerOrigin = await page.evaluate(() => window.__definitionEditor.getPosition());
          await page.keyboard.press(modifier + '+' + shortcut);
          await page.waitForFunction(() => window.__definitionEditor.getPosition().lineNumber === 4);
          await page.evaluate(() => {
            const e = window.__definitionEditor;
            e.setPosition({ lineNumber: 4, column: e.getModel().getLineContent(4).indexOf('value;') + 2 });
          });
          const nestedOrigin = await page.evaluate(() => window.__definitionEditor.getPosition());
          await page.keyboard.press(modifier + '+' + shortcut);
          await page.waitForFunction(() => {
            const e = window.__definitionEditor;
            return e.getPosition().lineNumber === 4 && e.getPosition().column === e.getModel().getLineContent(4).indexOf('value') + 1;
          });
          const definition = await page.evaluate(() => window.__definitionEditor.getPosition());
          await page.keyboard.press(modifier + '+' + shortcut);
          await page.waitForTimeout(150);
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), definition);
          await page.keyboard.press('Control+ArrowUp');
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), nestedOrigin);
          await page.keyboard.press(modifier + '+ArrowUp');
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), outerOrigin);
          assert.equal(await page.evaluate(() => window.__definitionEditor.getValue()), source);
          await page.evaluate(() => {
            const e = window.__definitionEditor;
            e.setPosition({ lineNumber: 9, column: e.getModel().getLineContent(9).indexOf('sin') + 2 });
          });
          const builtinOrigin = await page.evaluate(() => window.__definitionEditor.getPosition());
          await page.keyboard.press(modifier + '+' + shortcut);
          await page.waitForTimeout(150);
          assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), builtinOrigin);
          assert.equal(await page.evaluate(() => window.__definitionEditor.getValue()), source);
        }
      }
      await page.evaluate(() => {
        const e = window.__definitionEditor;
        const column = e.getModel().getLineContent(8).indexOf('amount') + 2;
        e.setSelection({ selectionStartLineNumber: 8, selectionStartColumn: column + 2, positionLineNumber: 8, positionColumn: column });
        e.focus();
      });
      const selectedOrigin = await page.evaluate(() => window.__definitionEditor.getSelection());
      await page.keyboard.press(modifier + '+ArrowDown');
      await page.waitForFunction(() => window.__definitionEditor.getPosition().lineNumber === 6);
      await page.keyboard.press(modifier + '+ArrowUp');
      assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getSelection()), selectedOrigin);
      await page.keyboard.press(modifier + '+ArrowDown');
      await page.waitForFunction(() => window.__definitionEditor.getPosition().lineNumber === 6);
      await page.evaluate(() => window.__definitionEditor.executeEdits('regression', [{ range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }, text: '\n' }]));
      const editedPosition = await page.evaluate(() => window.__definitionEditor.getPosition());
      await page.keyboard.press(modifier + '+ArrowUp');
      assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), editedPosition);
      await page.locator('#code-explain input').check();
      await page.evaluate(source => window.__definitionEditor.setValue(source.replace('void main()', '\n'.repeat(80) + 'void main()')), source);
      const distant = await point(88, 'shade');
      await page.mouse.move(distant.x, distant.y);
      const hoverPopup = page.locator('[data-popup-trigger="hover"]');
      await hoverPopup.waitFor({ state: 'visible' });
      const interactivePopupStyle = await page.addStyleTag({ content: '.monaco-editor .code-popup-floating, .monaco-editor .code-popup-floating * { pointer-events: auto !important; }' });
      const popupId = await hoverPopup.locator('[data-code-popup]').getAttribute('data-code-popup');
      const popupBounds = await hoverPopup.boundingBox();
      await page.mouse.move(popupBounds.x + 8, popupBounds.y + popupBounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(popupBounds.x + 40, popupBounds.y + popupBounds.height / 2, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      assert.equal(await hoverPopup.locator('[data-code-popup]').getAttribute('data-code-popup'), popupId, 'Interacting with the popup must preserve it');
      await interactivePopupStyle.evaluate(node => node.remove());
      const jumpPoint = await point(88, 'shade');
      await page.mouse.move(jumpPoint.x, jumpPoint.y);
      await page.keyboard.down(modifier);
      await link.waitFor({ state: 'visible' });
      await page.mouse.click(jumpPoint.x, jumpPoint.y);
      await page.keyboard.up(modifier);
      await page.waitForFunction(() => {
        const e = window.__definitionEditor;
        return e.getPosition().lineNumber === 4 && e.getVisibleRanges().some(range => range.startLineNumber <= 4 && range.endLineNumber >= 4);
      });
      await hoverPopup.waitFor({ state: 'detached' });
      await page.locator('#code-explain input').uncheck();
      await page.evaluate(source => {
        const e = window.__definitionEditor;
        e.setValue(source + '\n');
        e.setPosition({ lineNumber: 8, column: 20 });
        e.focus();
      }, source);
      await page.waitForFunction(() => !document.querySelector('#code-compile').disabled);
      const compilePosition = await page.evaluate(() => window.__definitionEditor.getPosition());
      await page.keyboard.press(modifier + '+Enter');
      await page.waitForFunction(() => document.querySelector('#code-compile').disabled);
      assert.deepEqual(await page.evaluate(() => window.__definitionEditor.getPosition()), compilePosition);
      console.log(`${mac ? 'Cmd' : 'Ctrl'}: passed scrollbar dragging, mouse and keyboard jumps, history across caret moves, history clearing on edits, caret restoration, cached underlines, popup interaction and hover refresh`);
    } finally {
      if (id) assert((await context.request.delete(base + '/api/sketches/' + id)).ok());
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
