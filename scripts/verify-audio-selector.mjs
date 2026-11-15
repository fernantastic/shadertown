import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname), 'Use an isolated local database');
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? 'playwright/.auth/audio-local-state.json', viewport: { width: 1440, height: 1000 }, permissions: ['microphone'] });
const page = await context.newPage();
page.setDefaultTimeout(15000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const shader = `uniform sampler2D u_audio_music;
uniform sampler2D u_audio_voice;
uniform sampler2D u_texture;
void main() {
 vec2 uv = gl_FragCoord.xy / u_resolution;
 AudioHelper music = read_audio_data(u_audio_music);
 float spectrum = audio_spectrum(u_audio_music, uv.x);
 float wave = audio_waveform(u_audio_voice, uv.x);
 fragColor = vec4(texture(u_texture, uv).rgb * 0.3 + vec3(spectrum, music.volume + wave * 0.1, music.beatPulse), 1.0);
}`;
let id;
const audioDialog = page.getByRole('dialog', { name: 'Audio settings', exact: true });
const picker = name => page.locator('.texture_picker').filter({ has: page.locator(`[data-texture-selector-uniform="${name}"]`) });
const source = async (row, name) => {
 if (!await row.locator('.texture_source_header').isVisible()) await row.locator('.texture_actions .ui_button').first().click();
 await row.getByRole('button', { name, exact: true }).click();
};
try {
 await page.goto(`${baseUrl}/browse`, { waitUntil: 'networkidle' });
 id = await page.evaluate(async shader => {
  const response = await fetch('/api/sketches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Disposable audio selector regression', shader, tweaks: { main: '', baseline: {}, variations: {} }, isDraft: false }) });
  if (!response.ok) throw new Error(await response.text());
  return (await response.json()).sketch.id;
 }, shader);
 await page.goto(`${baseUrl}/sketch/${id}?gl-debug`, { waitUntil: 'networkidle' });
 await picker('u_audio_music').waitFor();
 const music = picker('u_audio_music');
 const voice = picker('u_audio_voice');
 const texture = picker('u_texture');
 assert.equal(await music.locator('.texture_actions .ui_button').count(), 2);
 assert.equal(await texture.locator('.texture_actions .ui_button').count(), 4);
 assert.equal(await music.locator('[data-icon="audio waveform"]').count(), 1);
 assert.equal(await music.locator('.category_file_row').count(), 0);
 await music.locator('.texture_actions .ui_button').first().click();
 assert.deepEqual(await music.locator('.texture_source_header button').allTextContents(), ['Library', 'Microphone', 'URL']);
 await music.getByText('No audio files in the library yet.', { exact: true }).waitFor();
 await page.screenshot({ path: 'playwright/audio-selector-library.png' });
 await source(voice, 'Microphone');
 await voice.getByRole('button', { name: 'Ask for microphone', exact: true }).click();
 await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_voice')?.stream?.active);
 await page.getByRole('button', {name:'Start playback',exact:true}).click();
 console.log('Audio selectors: prefix routing, menu, thumbnail, independent microphone source passed');
 await voice.locator('.texture_actions .ui_button').nth(1).click();
 assert(await audioDialog.locator('[data-audio-setting=loop] input').isDisabled());
 assert(!await voice.locator('.texture_source_header').isVisible());
 await page.keyboard.press('Escape');
 await audioDialog.waitFor({ state: 'hidden' });
 await source(voice, 'Library');
 await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_voice')?.key === '' && !window.__hatchi.canvas.audioTextures.get('u_audio_voice')?.stream);
 const rate = 8000;
 const wav = Buffer.alloc(44 + rate * 2);
 wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(rate * 2, 40);
 for (let i = 0; i < rate; i++) wav.writeInt16LE(Math.round(16000 * Math.sin(i * 2 * Math.PI * 440 / rate)), 44 + i * 2);
 const audioUrl = `${baseUrl}/audio-selector-test.wav`;
 await page.route('**/audio-selector-test.wav', route => {
  const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
  const body = wav.subarray(start, end + 1);
  return route.fulfill({ status: range ? 206 : 200, contentType: 'audio/wav', headers: {
   'Accept-Ranges': 'bytes', 'Content-Length': String(body.length),
   ...(range ? { 'Content-Range': `bytes ${start}-${end}/${wav.length}` } : {}),
  }, body });
 });
 await source(music, 'URL');
 await music.locator('.texture_url_controls input').fill(audioUrl);
 await music.locator('.texture_url_controls input').press('Enter');
 await page.waitForFunction(url => window.__hatchi.canvas.audioTextures.get('u_audio_music')?.key === url, audioUrl);
 if (await page.getByRole('button', {name:'Start playback',exact:true}).isVisible()) await page.getByRole('button', {name:'Start playback',exact:true}).click();
 await page.waitForFunction(() => {
  const source = window.__hatchi.canvas.audioTextures.get('u_audio_music');
  return source?.scheduled && window.__hatchi.canvas.audioTransport.running && source.update()[1] > 0.2;
 });
 console.log('Audio URL: playback and frequency data passed; Library releases microphone');
 await music.getByRole('button', { name: 'Audio settings', exact: true }).click();
 await music.locator('.texture_source_header').waitFor({ state: 'hidden' });
 assert.equal(Number(await audioDialog.locator('[data-audio-setting=bpm] input').inputValue()), 120);
 assert.equal(await audioDialog.locator('[data-audio-setting=delay] input').inputValue(), '0');
 assert(await audioDialog.locator('[data-audio-setting=loop] input').isChecked());
 await audioDialog.locator('[data-audio-setting=bpm] input').fill('90');
 await audioDialog.locator('[data-audio-setting=bpm] input').press('Tab');
 const sampleRate = await page.evaluate(() => window.__hatchi.canvas.audioTextures.get('u_audio_music').sampleRate);
 await audioDialog.locator('[data-audio-setting=delay] input').fill(String(sampleRate / 4));
 await audioDialog.locator('[data-audio-setting=delay] input').press('Tab');
 await audioDialog.locator('[data-audio-setting=loop] input').uncheck();
 await page.waitForFunction(delay => {
  const settings = window.__hatchi.canvas.audioTextures.get('u_audio_music').settings;
  return settings.bpm === 90 && settings.bpm_samples_delay === delay && !settings.loop;
 }, sampleRate / 4);
 await audioDialog.getByText(/0.250 s at/).waitFor();
 await page.screenshot({ path: 'playwright/audio-selector-settings.png' });
 await audioDialog.getByRole('button', { name: 'CLOSE', exact: true }).click();
 await audioDialog.waitFor({ state: 'hidden' });
 await page.locator('#code-more').click();
 await page.locator('#code-capture').click();
 const scrub = page.locator('.code-capture-scrub');
 const seek = async time => {
  await scrub.evaluate((input, time) => { input.value = String(time); input.dispatchEvent(new Event('input', { bubbles: true })); }, time);
  await page.waitForFunction(time => Math.abs(window.__hatchi.canvas.time - time) < 0.02 && !window.__hatchi.canvas.audioPlaying, time);
  await page.waitForFunction(time => {
   const source = window.__hatchi.canvas.audioTextures.get('u_audio_music');
   const duration = source.reader?.duration || source.reader?.duration || Infinity;
   return !window.__hatchi.canvas.audioTransport.running && Math.abs(source.update()[18] - Math.min(time, duration)) < 0.03 && (time >= duration && !source.settings.loop || source.windowTime === source.position());
  }, time);
 };
 await seek(0.1);
 let state = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_music').update()]);
 assert.equal(state[13], 0);
 assert.equal(state[15], 0);
 await seek(0.5);
 state = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_music').update()]);
 assert(Math.abs(state[13] - 0.375) < 0.03, `Beat position ${state[13]}`);
 assert(Math.abs(state[14] - 0.375) < 0.03);
 assert.equal(state[10], 1);
 assert.equal(state[11], 90);
 await page.evaluate(() => new Promise((resolve, reject) => {
  window.__hatchi.canvas.startShaderRecompile('uniform sampler2D u_audio_music; void main() { AudioHelper a = read_audio_data(u_audio_music); fragColor = vec4(a.beatPhase, a.isActive, a.bpm / 200.0, 1.0); }', resolve, reject);
 }));
 const pixel = await page.evaluate(() => {
  const canvas = window.__hatchi.canvas;
  canvas.render();
  return [...canvas.readPixels().slice(0, 4)];
 });
 assert(Math.abs(pixel[0] / 255 - 0.375) < 0.03, `GPU beat phase ${pixel}`);
 assert.equal(pixel[1], 255);
 assert(Math.abs(pixel[2] / 255 - 0.45) < 0.02);
 await page.evaluate(source => new Promise((resolve, reject) => window.__hatchi.canvas.startShaderRecompile(source, resolve, reject)), shader);
 await seek(1.5);
 state = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_music').update()]);
 assert.equal(state[10], 0);
 assert.equal(state[1], 0);
 assert.equal(state[15], 0);
 await music.getByRole('button', { name: 'Audio settings', exact: true }).click();
 await audioDialog.locator('[data-audio-setting=loop] input').check();
 await audioDialog.getByRole('button', { name: 'CLOSE', exact: true }).click();
 await page.waitForFunction(() => Math.abs(window.__hatchi.canvas.audioTextures.get('u_audio_music').update()[18] - 0.5) < 0.03);
 await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_music').update()[10] === 1);
 state = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_music').update()]);
 assert(Math.abs(state[13] - 0.375) < 0.03);
 await seek(0);
 await page.getByTitle('Play the preview', { exact: true }).click();
 await page.waitForFunction(() => {
  const canvas = window.__hatchi.canvas;
  const source = canvas.audioTextures.get('u_audio_music');
  return canvas.audioPlaying && canvas.audioTransport.running && source.scheduled && Math.abs(source.update()[18] - canvas.time % source.reader.duration) < 0.12;
 });
 await page.getByTitle('Pause the preview', { exact: true }).click();
 await page.waitForFunction(() => !window.__hatchi.canvas.audioTransport.running);
 await page.locator('#code-editor-button').click();
 console.log('Gear settings, microphone loop disabled, master seek/restart/play/pause, loop/end, delayed beats and GPU AudioHelper values passed');

 const original = await texture.locator('.texture_preview img').getAttribute('alt');
 await texture.locator('.texture_actions .ui_button').nth(2).click();
 await page.waitForFunction(original => document.querySelector('[data-texture-selector-uniform="u_texture"]').getAttribute('alt') !== original, original);
 await texture.locator('.texture_actions .ui_button').nth(1).click();
 await page.waitForFunction(original => document.querySelector('[data-texture-selector-uniform="u_texture"]').getAttribute('alt') === original, original);
 await texture.locator('.texture_actions .ui_button').nth(3).click();
 await source(texture, 'Library');
 const chosen = await texture.locator('.texture_library img').nth(2).getAttribute('data-texture-key');
 await texture.locator('.texture_library img').nth(2).click();
 await page.waitForFunction(key => document.querySelector('[data-texture-selector-uniform="u_texture"]').getAttribute('alt') === key, chosen);
 await source(texture, 'URL');
 await texture.locator('.texture_url_controls input').fill('invalid-url');
 await texture.locator('.texture_url_controls input').press('Enter');
 await texture.getByText('The URL could not be loaded.', { exact: true }).waitFor();
 await source(texture, 'Webcam');
 await texture.locator('video[data-webcam-preview]').waitFor();
 await source(texture, 'Library');
 await texture.locator('.texture_library img').nth(2).click();
 assert.equal(await texture.locator('.texture_preview img').getAttribute('alt'), chosen);
 console.log('Texture regression: next, previous, random, library, URL validation, Webcam and Library restoration passed');
 assert.equal(await music.locator('.texture_name').textContent(), 'audio-selector-test');
 await page.screenshot({ path: 'playwright/audio-selector-url.png' });
 assert.deepEqual(errors, []);
 const error = await page.locator('#debug-error').textContent();
 assert(!await page.locator('#debug-error').isVisible(), error);
 console.log('No uncaught browser errors or shader/GL error overlay');
 await source(music, 'URL');
 await page.locator('#code-save-sketch').click();
 await page.waitForFunction(() => document.querySelector('#code-save-sketch').disabled);
 await page.reload({ waitUntil: 'networkidle' });
 await picker('u_audio_music').waitFor();
 await page.waitForFunction(url => window.__hatchi.canvas.audioTextures.get('u_audio_music')?.key === url, audioUrl);
 assert.equal(await texture.locator('.texture_preview img').getAttribute('alt'), chosen);
 await music.getByRole('button', { name: 'Audio settings', exact: true }).click();
 assert.equal(Number(await audioDialog.locator('[data-audio-setting=bpm] input').inputValue()), 90);
 assert.equal(await audioDialog.locator('[data-audio-setting=delay] input').inputValue(), String(sampleRate / 4));
 assert(await audioDialog.locator('[data-audio-setting=loop] input').isChecked());
 await page.keyboard.press('Escape');
 await audioDialog.waitFor({ state: 'hidden' });
 await source(music, 'URL');
 await page.getByRole('button', {name:'Start playback',exact:true}).click();
 await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_music')?.scheduled);
 await page.evaluate(source => new Promise((resolve, reject) => {
  window.__hatchi.canvas.startShaderRecompile(source.replace('0.3', '0.4'), resolve, reject);
 }), shader);
 await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_music')?.context?.state === 'running');
 assert.equal(await texture.locator('.texture_preview img').getAttribute('alt'), chosen);
 assert.deepEqual(errors, []);
 console.log('Saved audio URL, BPM, delay, loop and texture survive reload; compile preserves active audio');
} catch (error) {
 console.log(JSON.stringify(await page.evaluate(() => ({ time: window.__hatchi.canvas.time, playing: window.__hatchi.canvas.audioPlaying, icons: [...document.querySelectorAll('.audio_picker .texture_preview span, .audio_picker .texture_actions span')].map(el => ({ html: el.outerHTML, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, color: getComputedStyle(el).color, mask: getComputedStyle(el).maskImage })), audio: [...window.__hatchi.canvas.audioTextures].map(([name, source]) => ({ name, key: source.key, context: source.context?.state, enabled: source.enabled, sourceTime: source.time, settings: source.settings, media: source.media && { duration: source.media.duration, readyState: source.media.readyState, seeking: source.media.seeking, seekable: source.media.seekable.length ? [source.media.seekable.start(0), source.media.seekable.end(0)] : [], paused: source.media.paused, error: source.media.error?.message, time: source.media.currentTime }, level: Math.max(...source.update().slice(0, 512)) })), error: document.querySelector('#debug-error')?.textContent })), null, 2));
 await page.screenshot({ path: 'playwright/audio-selector-failure.png' });
 throw error;
} finally {
 if (id) await page.evaluate(async id => { const response = await fetch(`/api/sketches/${id}`, { method: 'DELETE' }); if (!response.ok) throw new Error('Fixture cleanup failed'); }, id);
 await browser.close();
}
