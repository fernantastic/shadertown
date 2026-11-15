import assert from 'node:assert/strict';
import { chromium, request } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
const baseURL = 'http://127.0.0.1:3002';
const output = 'playwright/.auth/demo-current';
await mkdir(output, { recursive: true });
const credentials = JSON.parse((await readFile('playwright/.auth/demo-local-user.json', 'utf8')).replace(/^\uFEFF/, ''));
const api = await request.newContext({ baseURL });
const browser = await chromium.launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
const checks = [], errors = [], fixtures = { demos: [], sketches: [] };
let page;
const check = (name, value = true) => { assert.ok(value, name); checks.push(name); console.log('PASS', name); };
async function json(path, method = 'GET', data, status = 200, client = api) {
  const response = await client.fetch(path, { method, data });
  const body = await response.json();
  assert.equal(response.status(), status, `${method} ${path}: ${JSON.stringify(body)}`);
  return body;
}
async function ready(p = page) {
  await p.waitForFunction(() => document.querySelector('.demo-status')?.textContent.includes('Buffered'));
  await p.locator('#loading-overlay').waitFor({ state: 'hidden' });
}
async function snapshot(name) { await page.screenshot({ path: `${output}/${name}.png` }); }
async function drag(locator, dx) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2, { steps: 8 }); await page.mouse.up();
}
async function seek(time) {
  const pps = Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second'));
  const ruler = page.locator('.demo-ruler-scroll');
  const box = await ruler.boundingBox();
  const left = await page.locator('.demo-timeline-scroll').evaluate(e => e.scrollLeft);
  await page.mouse.click(box.x + time * pps - left, box.y + 10);
  await page.waitForFunction(time => Math.abs(parseFloat(document.querySelector('#demo-panel .tl-time').textContent) - time) < .05, time);
}
const wav = Buffer.alloc(44 + 8000 * 12 * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
for (let i = 0; i < 96000; i++) wav.writeInt16LE(Math.round(Math.sin(i / 8) * 12000), 44 + i * 2);
async function audioRoutes(context) {
  await context.route('**/demo-test-audio.wav', route => {
    const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
    if (!range) return route.fulfill({ contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes' }, body: wav });
    const start = Number(range[1]), end = range[2] ? Math.min(wav.length - 1, Number(range[2])) : wav.length - 1;
    return route.fulfill({ status: 206, contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${wav.length}` }, body: wav.subarray(start, end + 1) });
  });
  await context.addInitScript(() => {
    localStorage.setItem('demo_panel_height', '440');
    window.demoTestAudio = [];
    const OriginalAudio = window.Audio;
    window.Audio = function(...args) { const audio = new OriginalAudio(...args); window.demoTestAudio.push(audio); return audio; };
    window.Audio.prototype = OriginalAudio.prototype;
  });
}
try {
  await json('/api/auth/login', 'POST', credentials);
  const context = await browser.newContext({ baseURL, storageState: await api.storageState(), viewport: { width: 1440, height: 1000 }, permissions: ['clipboard-read', 'clipboard-write'] });
  await audioRoutes(context);
  page = await context.newPage();
  page.on('pageerror', e => errors.push(e.stack));
  page.on('dialog', dialog => dialog.accept());
  const sketches = [];
  for (const color of ['red', 'blue']) {
    const { sketch } = await json('/api/sketches', 'POST', { title: `Live demo ${color}`, shader: `uniform float u_amount;\nvoid main() { fragColor = vec4(${color === 'red' ? 'u_amount, 0., 0.' : '0., 0., u_amount'}, 1.); }`, tweaks: { baseline: {} }, isDraft: false }, 201);
    fixtures.sketches.push(sketch.id); sketches.push(sketch);
    await json(`/api/sketches/${sketch.id}/thumbnail`, 'PUT', { dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ8AAAAASUVORK5CYII=' });
  }
  const { demo } = await json('/api/demos', 'POST', { title: 'Live editor checks' }, 201);
  fixtures.demos.push(demo.id);
  check('New demos have default fade in/out enabled', demo.fadeInDuration === 2 && demo.fadeOutDuration === 5);
  const items = sketches.map((sketch, i) => ({ id: randomUUID(), sketchId: sketch.id, duration: 6, fadeInDuration: 2, fadeOutDuration: 2, keyframes: Object.fromEntries(Array.from({ length: i ? 3 : 10 }, (_, j) => [`Uniforms / ${j ? `value_${j}` : 'u_amount'}`, [{ id: randomUUID(), time: 1, value: .5, interpolation: 'ease-in-out' }, { id: randomUUID(), time: 5, value: 1, interpolation: 'linear' }]])) }));
  await json(`/api/demos/${demo.id}`, 'PATCH', { items, fadeInDuration: 0, fadeOutDuration: 0, note: 'Live playback and editor validation.' });
  await page.goto(`/demo/${demo.shortId}`); await ready();
  const sidebar = page.locator('#code-sketch-view');
  check('Unselected cover is empty', await sidebar.locator('button:visible,hr:visible,h2:visible').count() === 0);
  await page.getByRole('button', { name: '+ Add sketch at end', exact: true }).click();
  await page.locator('.demo-picker').waitFor();
  await page.locator('.demo-picker').getByRole('button', { name: 'Close', exact: true }).click();
  check('Cancelling Add Sketch creates no clip and stays clean', await page.locator('.demo-clip').count() === 2 && await page.locator('#demo-sidebar-save').isDisabled());
  await page.locator('.demo-clip').nth(0).click({ position: { x: 80, y: 25 } });
  check('Sketch clip selection leaves playhead untouched', parseFloat(await page.locator('#demo-panel .tl-time').textContent()) === 0);
  check('Sketch sidebar has name, reload and no duration', await sidebar.getByText(sketches[0].title, { exact: true }).isVisible() && await sidebar.getByRole('button', { name: 'Reload Sketch' }).isVisible() && await sidebar.getByLabel('Sketch duration (seconds)', { exact: true }).count() === 0);
  check('Sketch fade settings are below Reload Sketch and left aligned', await sidebar.evaluate(e => { const reload = [...e.querySelectorAll('button')].find(x => x.textContent === 'Reload Sketch'); const settings = e.querySelector('.demo-clip-settings'); return settings.getBoundingClientRect().top > reload.getBoundingClientRect().top && getComputedStyle(settings).textAlign === 'left'; }));
  const sketchFadeToggle = sidebar.getByText('Fade in/out', { exact: true });
  await sketchFadeToggle.click();
  check('Sketch fade toggle hides seconds fields', !await sidebar.getByLabel('Sketch fade in (seconds)', { exact: true }).isVisible());
  await sketchFadeToggle.click();
  check('Sketch fade toggle restores three-decimal seconds', await sidebar.getByLabel('Sketch fade in (seconds)', { exact: true }).inputValue() === '2.000');
  await snapshot('sketch-sidebar');
  if (await page.locator('#demo-sidebar-save').isEnabled()) await page.locator('#demo-sidebar-save').click(); await page.waitForFunction(() => document.querySelector('#demo-sidebar-save').disabled && !document.querySelector('#demo-sidebar-save').classList.contains('dirty'));
  await seek(7);
  check('Ruler scrubbing selects the sketch under current time', await page.locator('.demo-clip.active').getAttribute('data-index') === '1' && await sidebar.getByText(sketches[1].title, { exact: true }).isVisible());
  await page.locator('.demo-content').evaluate(e => { e.scrollTop = 0; });
  await page.locator('.demo-keyframe').first().click({ force: true });
  check('Keyframe is exclusive of sketch and audio selection', await page.locator('.demo-clip.active, .demo-audio-row.active').count() === 0);
  check('Keyframe sidebar only has uniform header, interpolation and delete', await sidebar.getByRole('heading', { name: 'Uniform: u_amount', exact: true }).isVisible() && await sidebar.getByRole('combobox', { name: 'Keyframe interpolation' }).isVisible() && await sidebar.getByRole('button', { name: 'Delete Keyframe', exact: true }).isVisible() && await sidebar.getByRole('button', { name: 'Edit sketch', exact: true }).count() === 0);
  await snapshot('keyframe-sidebar');
  const deletion = await sidebar.getByRole('button', { name: 'Delete Keyframe', exact: true }).boundingBox();
  const side = await sidebar.boundingBox();
  check('Delete Keyframe is horizontally centered', Math.abs(deletion.x + deletion.width / 2 - side.x - side.width / 2) < 3);
  await sidebar.getByRole('combobox', { name: 'Keyframe interpolation' }).selectOption('hold');
  await sidebar.getByRole('button', { name: 'Delete Keyframe', exact: true }).click();
  await page.keyboard.press('Control+z');
  check('Deleting and undoing a keyframe works', await page.locator('.demo-keyframe').count() === 26);
  await snapshot('keyframes-after-undo');
  await page.locator('.demo-transport').click({ position: { x: 200, y: 10 } });
  check('Empty transport deselects to empty cover', await sidebar.locator('button:visible,hr:visible,h2:visible').count() === 0);
  await page.locator('.demo-audio-row').first().getByRole('button', { name: '+ Add audio', exact: true }).click();
  check('Add sound creates selectable clip without a source', await page.locator('.demo-audio-row').first().getAttribute('role') === 'button' && await page.getByText('Load an audio URL on the sidebar', { exact: true }).isVisible());
  check('Empty audio lanes remain non-selectable', await page.locator('.demo-audio-row').nth(1).getAttribute('role') === null);
  check('Audio selector defaults to URL and hides name/icon', await sidebar.getByRole('textbox', { name: 'Audio URL' }).isVisible() && await sidebar.locator('.texture_value').count() === 0);
  check('Audio sidebar shows source indicator and Settings header', await sidebar.locator('.audio-source-status').textContent() === 'Set an audio URL' && await sidebar.getByRole('heading', { name: 'Settings', exact: true }).isVisible());
  const audioUrl = `${baseURL}/demo-test-audio.wav`;
  await sidebar.getByRole('textbox', { name: 'Audio URL' }).fill(audioUrl); await sidebar.getByRole('textbox', { name: 'Audio URL' }).press('Enter');
  await sidebar.locator('.audio-source-status.loaded').waitFor();
  await page.waitForFunction(() => (document.querySelector('.demo-audio-waveform')?.getAttribute('d')?.length ?? 0) > 0);
  check('Demo waveform is generated from the bounded audio reader');
  check('Audio actually loads and shows green status', await sidebar.locator('.audio-source-status.loaded').evaluate(e => getComputedStyle(e).color) === 'rgb(122, 203, 131)');
  check('Audio Library selector is hidden', await sidebar.getByRole('button', { name: 'Library', exact: true }).count() === 0);
  await sidebar.getByRole('button', { name: 'load', exact: true }).click();
  check('Audio URL stays populated when loading the source', await sidebar.getByRole('textbox', { name: 'Audio URL' }).inputValue() === audioUrl);
  await sidebar.getByRole('button', { name: 'recent', exact: true }).click();
  check('Recent audio URL can be reused', await sidebar.getByRole('button', { name: 'demo-test-audio.wav', exact: true }).isVisible());
  await sidebar.getByRole('button', { name: 'demo-test-audio.wav', exact: true }).click();
  await sidebar.locator('summary').filter({ hasText: 'Advanced' }).click();
  check('New audio clips have fades enabled by default', await sidebar.locator('details').getByText('Fade in and out', { exact: true }).locator('input').isChecked());
  await sidebar.getByLabel('Audio fade in (seconds)', { exact: true }).fill('1.23456'); await sidebar.getByLabel('Audio fade in (seconds)', { exact: true }).blur();
  await sidebar.getByLabel('Audio fade out (seconds)', { exact: true }).fill('2.5'); await sidebar.getByLabel('Audio fade out (seconds)', { exact: true }).blur();
  check('Audio fade duration display uses three decimals', await sidebar.getByLabel('Audio fade in (seconds)', { exact: true }).inputValue() === '1.235');
  await page.getByRole('button', { name: 'Zoom All', exact: true }).click();
  const pps = Number(await page.locator('.demo-timeline').getAttribute('data-pixels-per-second'));
  await drag(page.locator('.demo-audio-row').first().locator('[data-edge="start"]'), pps);
  await drag(page.locator('.demo-audio-row').first().locator('[data-edge="end"]'), -2 * pps);
  const range = await page.locator('.demo-audio-row').first().locator('rect').first().evaluate(e => ({ start: Number(e.getAttribute('x')) / Number(document.querySelector('.demo-timeline').dataset.pixelsPerSecond), length: Number(e.getAttribute('width')) / Number(document.querySelector('.demo-timeline').dataset.pixelsPerSecond) }));
  check('Audio edges change start and duration', Math.abs(range.start - 1) < .03 && Math.abs(range.length - 9) < .05);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+Shift+z');
  await snapshot('audio-sidebar-and-trim');
  if (await page.locator('#demo-sidebar-save').isEnabled()) await page.locator('#demo-sidebar-save').click(); await page.waitForFunction(() => document.querySelector('#demo-sidebar-save').disabled && !document.querySelector('#demo-sidebar-save').classList.contains('dirty'));
  await page.waitForFunction(() => document.querySelector('#demo-sidebar-save').disabled && !document.querySelector('#demo-sidebar-save').classList.contains('dirty'));
  const saved = (await json(`/api/demos/${demo.id}`)).demo;
  check('Saving preserves keyframes and audio clip timing/fades', saved.items[0].keyframes['Uniforms / u_amount'].length === 2 && Math.abs(saved.audio.startTime - 1) < .03 && Math.abs(saved.audio.duration - 9) < .05 && saved.audio.fadeInOut === true && saved.audio.fadeInDuration === 1.23456 && saved.audio.fadeOutDuration === 2.5);
  const audioRow = page.locator('.demo-audio-row').first();
  check('Selected audio has thick orange outline and 20% fill', await audioRow.locator('.demo-selected-clip-overlay').evaluate(e => getComputedStyle(e).fillOpacity === '0.2' && getComputedStyle(e).strokeWidth === '4px'));
  await page.locator('.demo-transport').click({ position: { x: 200, y: 10 } });
  check('Unselected audio has neutral background', await audioRow.locator('.demo-audio-clip').evaluate(e => getComputedStyle(e).fill === 'rgb(24, 24, 24)'));
  await page.getByRole('button', { name: 'Zoom All', exact: true }).click();
  const r = await page.locator('.demo-ruler-scroll').boundingBox();
  await page.mouse.move(r.x + r.width / 2, r.y + 10); await page.mouse.wheel(0, -250); await page.waitForTimeout(250);
  await page.locator('.demo-content').evaluate(e => { e.scrollTop = 120; });
  const laneBox = await page.locator('.demo-timeline-scroll').boundingBox();
  await page.mouse.move(laneBox.x + 200, r.y + 45); await page.mouse.wheel(130, 0); await page.waitForTimeout(250);
  check('Horizontal trackpad wheel pans the timeline', await page.locator('.demo-timeline-scroll').evaluate(e => e.scrollLeft) > 0);
  await audioRow.click({ position: { x: 150, y: 20 }, force: true });
  const view = await page.evaluate(() => ({ scale: document.querySelector('.demo-timeline').dataset.pixelsPerSecond, left: document.querySelector('.demo-timeline-scroll').scrollLeft, top: document.querySelector('.demo-content').scrollTop }));
  await page.waitForTimeout(220); await page.reload(); await ready();
  check('Reload restores zoom, both scroll positions, and audio selection', await page.evaluate(view => Math.abs(Number(document.querySelector('.demo-timeline').dataset.pixelsPerSecond) - Number(view.scale)) < .1 && Math.abs(document.querySelector('.demo-timeline-scroll').scrollLeft - view.left) < 2 && Math.abs(document.querySelector('.demo-content').scrollTop - view.top) < 2 && document.querySelector('.demo-audio-row.active')?.dataset.audioIndex === '0', view));
  await page.getByRole('button', { name: 'Zoom All', exact: true }).click();
  await page.evaluate(() => {
    window.demoReaderWindows = [];
    const AudioTransport = window.__hatchi.canvas.audioTransport.constructor;
    const tick = AudioTransport.prototype.tick;
    AudioTransport.prototype.tick = function(...args) {
      if (!window.demoReaderPatched) {
        const reader = [...this.tracks].find(source => source.reader)?.reader;
        if (reader) {
          window.demoReaderPatched = true;
          const read = reader.constructor.prototype.read;
          reader.constructor.prototype.read = function(time, frames, loop, rate, ...rest) {
            if (frames === 1024 && rate === 48000) window.demoReaderWindows.push(time);
            return read.call(this, time, frames, loop, rate, ...rest);
          };
        }
      }
      return tick.apply(this, args);
    };
  });
  await seek(4);
  await seek(.5);
  await page.waitForFunction(() => window.demoReaderWindows.some(time => time < 0 && time > -.02));
  check('Before clip start, paused audio analysis uses source time zero');
  await seek(3);
  await page.waitForFunction(() => window.demoReaderWindows.some(time => Math.abs(time - (2 - 512 / 48000)) < .002));
  check('Audio uses clip-local time with bounded analysis windows');
  await page.getByRole('button', { name: 'demo settings', exact: true }).click();
  const headings = await sidebar.locator('h3').allTextContents();
  check('Settings show Info then Share then Permissions', headings.indexOf('Info') < headings.indexOf('Share') && headings.indexOf('Share') < headings.indexOf('Permissions'));
  check('Editor hides default duration and places Quality before resolution controls', await sidebar.getByText('Default duration (seconds)', { exact: true }).count() === 0 && await sidebar.getByRole('heading', { name: 'Quality', exact: true }).isVisible() && await sidebar.getByLabel('Custom Resolution', { exact: true }).isVisible());
  check('Fixed resolution is hidden', await sidebar.getByLabel('Fixed resolution?', { exact: true }).count() === 0);
  await snapshot('demo-settings');
  await page.getByRole('button', { name: 'Zoom All', exact: true }).click();
  await seek(9);
  await page.getByRole('button', { name: 'demo settings', exact: true }).click();
  const thumbnailResponse = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes(`/api/demos/${demo.id}/thumbnail`));
  await sidebar.getByRole('button', { name: 'Regenerate thumbnail', exact: true }).click();
  assert.equal((await thumbnailResponse).status(), 200);
  await page.waitForFunction(() => Math.abs(parseFloat(document.querySelector('#demo-panel .tl-time').textContent) - 9) < .05);
  const thumbnailPixel = await page.evaluate(async id => {
    const blob = await (await fetch(`/api/demos/${id}/thumbnail`)).blob();
    const image = await createImageBitmap(blob); const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0); return [...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
  }, demo.id);
  check('Thumbnail regeneration captures 25% and restores playhead', thumbnailPixel[0] > 50 && thumbnailPixel[2] < 20);
  const bar = await page.locator('.demo-ruler-scroll').boundingBox();
  await page.mouse.move(bar.x + 200, bar.y + 10); await page.mouse.wheel(0, 2000); await page.waitForTimeout(250);
  check('Maximum zoom out shows at most 150% of demo duration', await page.evaluate(() => document.querySelector('.demo-timeline-scroll').clientWidth / Number(document.querySelector('.demo-timeline').dataset.pixelsPerSecond) <= 18.01));
  check('Ruler has post-end pattern and an end line aligned with tracks', await page.evaluate(() => document.querySelector('.demo-ruler rect[fill="url(#demo-empty-ruler-pattern)"]') !== null && document.querySelector('.demo-ruler .demo-end-line').getAttribute('x1') === document.querySelector('.demo-timeline .demo-end-line').getAttribute('x1')));
  await page.locator('.demo-transport').click({ position: { x: 200, y: 10 } });
  await page.getByRole('button', { name: 'Export Video', exact: true }).click();
  const dialog = page.getByRole('dialog'); await dialog.getByLabel('Width', { exact: true }).fill('160'); await dialog.getByLabel('Height', { exact: true }).fill('90');
  const download = page.waitForEvent('download', { timeout: 60000 });
  await dialog.getByRole('button', { name: 'Export Video', exact: true }).click();
  const video = await download; await video.saveAs(`${output}/export.mp4`);
  const videoBytes = await readFile(`${output}/export.mp4`);
  const audioLevels = await page.evaluate(async bytes => {
    const context = new OfflineAudioContext(2, 1, 48000);
    const audio = await context.decodeAudioData(new Uint8Array(bytes).buffer);
    const data = audio.getChannelData(0);
    return [.3, 1.1, 5, 9.8, 10.5].map(time => {
      const from = Math.round(time * audio.sampleRate), to = Math.min(data.length, from + Math.round(.04 * audio.sampleRate));
      let sum = 0; for (let i = from; i < to; i++) sum += data[i] ** 2;
      return Math.sqrt(sum / Math.max(1, to - from));
    });
  }, [...videoBytes]);
  check('Export audio preserves clip offset, duration, fade-in and fade-out', audioLevels[0] < .001 && audioLevels[4] < .001 && audioLevels[2] > .05 && audioLevels[1] < audioLevels[2] * .25 && audioLevels[3] < audioLevels[2] * .3);
  check('Export video downloads an MP4 with audio', videoBytes.length > 10000 && videoBytes.includes(Buffer.from('soun')) && videoBytes.includes(Buffer.from('vide')));
  await page.getByRole('button', { name: 'demo settings', exact: true }).click();
  await sidebar.getByRole('button', { name: 'MAKE PUBLIC LINK', exact: true }).click();
  await sidebar.getByRole('button', { name: 'COPY PUBLIC LINK', exact: true }).waitFor();
  await sidebar.getByRole('button', { name: 'COPY PUBLIC LINK', exact: true }).click();
  await sidebar.getByRole('button', { name: 'LINK COPIED', exact: true }).waitFor();
  check('Settings public sharing creates and copies the link', await sidebar.getByRole('button', { name: 'LINK COPIED', exact: true }).isVisible());
  const publicLink = (await json(`/api/demos/${demo.id}`)).demo.publicLink;
  const guest = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 } }); await audioRoutes(guest);
  const viewer = await guest.newPage(); viewer.on('pageerror', e => errors.push(e.stack));
  await viewer.goto(publicLink); await ready(viewer);
  check('Public demo opens paused in viewer mode with details and Edit demo', await viewer.locator('body').evaluate(e => e.classList.contains('demo-viewer')) && !await viewer.locator('#demo-panel').isVisible() && !await viewer.locator('#dev-panel').isVisible() && await viewer.getByRole('button', { name: 'Edit demo', exact: true }).isVisible() && await viewer.locator('#timecontrols-panel').isVisible() && await viewer.getByRole('button', { name: 'Start playback', exact: true }).isVisible());
  await viewer.screenshot({ path: `${output}/public-viewer.png` });
  await viewer.getByRole('button', { name: 'Start playback', exact: true }).click();
  await viewer.waitForTimeout(400);
  check('Viewer play overlay starts demo playback', await viewer.locator('#timecontrols-play').getAttribute('aria-label') === 'Pause playback');
  await viewer.locator('#timecontrols-play').click();
  await viewer.getByRole('button', { name: 'Edit demo', exact: true }).click();
  check('Edit demo reveals editor without granting write access', await viewer.locator('#demo-panel').isVisible() && !await viewer.locator('#demo-sidebar-save').isVisible());
  await guest.close();
  for (const [title, visibility] of [['Live class demo', 'class'], ['Live teacher demo', 'professor']]) {
    const { demo: entry } = await json('/api/demos', 'POST', { title }, 201); fixtures.demos.push(entry.id);
    await json(`/api/demos/${entry.id}`, 'PATCH', { visibility, sectionId: (await json('/api/sections')).sections[0].id, items: [items[0]] });
  }
  await page.goto('/browse?list=demos');
  await page.locator('#library-tabs [data-list="demos"]').waitFor();
  await page.locator(`.library-card:has(a[href="/demo/${demo.shortId}"])`).waitFor();
  await page.locator('#library-status').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
  const tabs = await page.locator('#library-tabs [data-demo-navigation]').allTextContents();
  check('Browse adds separator and three demo lists after Party Shaders', JSON.stringify(tabs) === JSON.stringify(['\u00b7', 'My Demos', 'Demos: Class Showcase', "Teacher's Demos"]));
  check('My Demos contains only demo links and has owned settings buttons', await page.locator('#library-sketches a').evaluateAll(entries => entries.every(entry => entry.pathname.startsWith('/demo/'))) && await page.locator(`.library-card:has(a[href="/demo/${demo.shortId}"])`).getByRole('button', { name: 'Settings', exact: true }).isVisible());
  await page.locator(`.library-card:has(a[href="/demo/${demo.shortId}"])`).getByRole('button', { name: 'Settings', exact: true }).click();
  const popup = page.getByRole('dialog');
  await popup.getByRole('heading', { name: 'Demo settings', exact: true }).waitFor();
  await snapshot('browse-demo-settings-popup');
  check('Demo Browse popup reuses metadata layout and excludes render/timing controls', await popup.locator('.popup-preview img').isVisible() && await popup.getByText('Info', { exact: true }).isVisible() && await popup.getByText('Share', { exact: true }).isVisible() && await popup.getByText('Permissions', { exact: true }).isVisible() && await popup.getByLabel(/Aspect|Fade|Default duration|Custom Resolution|Resolution scale/).count() === 0);
  await popup.getByLabel('note', { exact: true }).fill('Saved from Browse popup');
  await popup.getByRole('button', { name: 'SAVE SETTINGS', exact: true }).click(); await popup.waitFor({ state: 'detached' });
  const afterMetadata = (await json(`/api/demos/${demo.id}`)).demo;
  check('Browse metadata save preserves audio and keyframes', afterMetadata.note === 'Saved from Browse popup' && afterMetadata.audio.fadeInOut === true && afterMetadata.items[0].keyframes['Uniforms / u_amount'].length === 2);
  await page.getByRole('button', { name: 'Demos: Class Showcase', exact: true }).click();
  await page.locator('#library-status').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
  check('Demo Class Showcase filters demos and shares class grouping controls', await page.getByText('Live class demo', { exact: true }).isVisible() && await page.getByText('Live teacher demo', { exact: true }).count() === 0 && await page.locator('#library-filter').isVisible());
  await page.locator('#library-filter').getByRole('button', { name: 'Group by Assignments', exact: true }).click();
  await page.locator('#library-status').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
  check('Demo assignment grouping keeps demo links', await page.locator('#library-sketches a').evaluateAll(entries => entries.every(entry => entry.pathname.startsWith('/demo/'))));
  await page.getByRole('button', { name: "Teacher's Demos", exact: true }).click();
  await page.locator('#library-status').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
  check('Teacher demos exclude class/private demos', await page.getByText('Live teacher demo', { exact: true }).isVisible() && await page.getByText('Live class demo', { exact: true }).count() === 0);
  await snapshot('browse-teacher-demos');
  await page.getByRole('button', { name: 'My Shaders', exact: true }).click();
  await page.locator('#library-status').filter({ hasText: 'Loading' }).waitFor({ state: 'hidden' });
  await page.locator(`.library-card:has(a[href="/sketch/${sketches[0].shortId}"])`).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('dialog').getByRole('heading', { name: 'Sketch settings', exact: true }).waitFor();
  check('Sketch Browse settings still use their existing layout and export action', await page.getByRole('dialog').getByRole('button', { name: 'EXPORT SHADER', exact: true }).isVisible());
  await page.getByRole('dialog').getByRole('button', { name: 'CLOSE', exact: true }).click();
  check('No uncaught browser errors', errors.length === 0);
  await writeFile(`${output}/report.json`, JSON.stringify({ checks, errors }, null, 2));
} catch (e) {
  console.error(e.stack);
  if (page) await snapshot('failure').catch(() => {});
  await writeFile(`${output}/report.json`, JSON.stringify({ checks, errors, failure: e.stack }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
  for (const id of fixtures.demos) await api.delete(`/api/demos/${id}`);
  for (const id of fixtures.sketches) await api.delete(`/api/sketches/${id}`);
  await api.dispose();
}
