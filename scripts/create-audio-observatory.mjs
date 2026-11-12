import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const origin = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:3002');
assert(['127.0.0.1', 'localhost'].includes(origin.hostname), 'Use the local database');
const sketch = JSON.parse(await readFile('examples/audio-observatory/sketch.json', 'utf8'));
sketch.shader = await readFile('examples/audio-observatory/shader.frag', 'utf8');
sketch.visibility = 'professor';
const artifacts = 'playwright/audio-observatory';
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? 'playwright/.auth/audio-local-state.json', viewport: { width: 1600, height: 1000 } });
const page = await context.newPage();
page.setDefaultTimeout(30000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
let saved;
try {
 const created = await context.request.post(`${origin.origin}/api/sketches`, { data: sketch });
 if (!created.ok()) throw new Error(await created.text());
 saved = (await created.json()).sketch;
 const url = `${origin.origin}/sketch/${saved.shortId ?? saved.id}`;
 await writeFile(`${artifacts}/result.json`, JSON.stringify({ id: saved.id, url }, null, 2) + '\n');
 await page.goto(`${url}?gl-debug`, { waitUntil: 'networkidle' });
 const row = page.locator('.texture_picker').filter({ has: page.locator('[data-texture-selector-uniform="u_audio_music"]') });
 await row.locator('.texture_preview').waitFor();
 await page.waitForFunction(() => window.__hatchi?.canvas?.isShaderReady);
 assert(!await page.locator('#debug-error').isVisible(), await page.locator('#debug-error').textContent());
 await row.locator('.texture_actions button').first().click();
 await row.getByRole('button', { name: 'URL', exact: true }).click();
 await page.waitForFunction(() => {
  const audio = window.__hatchi.canvas.audioTextures.get('u_audio_music');
  return audio?.media && !audio.media.paused && audio.update()[1] > 0.01;
 });
 await row.locator('.texture_actions button').first().click();
 const state = await page.evaluate(() => {
  const renderer = window.__hatchi.canvas;
  renderer.render();
  const audio = renderer.audioTextures.get('u_audio_music');
  const pixels = audio.update();
  return { time: renderer.time, duration: audio.media.duration, playback: audio.media.currentTime, volume: pixels[1], peak: pixels[3], bpm: pixels[11], active: pixels[10], beat: pixels[13], thumbnail: document.querySelector('#canvas').toDataURL('image/jpeg', 0.9) };
 });
 assert.equal(state.active, 1);
 assert(state.volume > 0.01);
 assert(Math.abs(state.time % state.duration - state.playback) < 0.2);
 assert.deepEqual(errors, []);
 const thumbnail = await context.request.put(`${origin.origin}/api/sketches/${saved.id}/thumbnail`, { data: { canonicalDataUrl: state.thumbnail } });
 if (!thumbnail.ok()) throw new Error(await thumbnail.text());
 await page.locator('#canvas').screenshot({ path: `${artifacts}/canvas.png` });
 await page.screenshot({ path: `${artifacts}/editor.png` });
 await row.getByRole('button', { name: 'Audio settings', exact: true }).click();
 const dialog = page.getByRole('dialog', { name: 'Audio settings', exact: true });
 await dialog.waitFor();
 assert.equal(await dialog.locator('[data-audio-setting=bpm] input').inputValue(), '120');
 await page.screenshot({ path: `${artifacts}/settings.png` });
 delete state.thumbnail;
 await writeFile(`${artifacts}/result.json`, JSON.stringify({ id: saved.id, url, state }, null, 2) + '\n');
 console.log(JSON.stringify({ id: saved.id, url, state }, null, 2));
} catch (error) {
 console.log(JSON.stringify({ id: saved?.id, shaderError: await page.locator('#debug-error').textContent().catch(() => null), errors }));
 await page.screenshot({ path: `${artifacts}/failure.png` }).catch(() => {});
 throw error;
} finally {
 await browser.close();
}
