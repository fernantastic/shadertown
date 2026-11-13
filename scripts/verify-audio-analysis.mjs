import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const output = resolve('playwright/audio-playback/windowed-analysis');
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? 'playwright/.auth/audio-local-state.json' });
await context.addInitScript(() => {
  window.fullAudioDecodes = 0;
  const decode = AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData = function (...args) { window.fullAudioDecodes++; return decode.apply(this, args); };
});
const page = await context.newPage();
page.setDefaultTimeout(60000);
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const audioUrl = 'https://upload.wikimedia.org/wikipedia/commons/f/f5/Arpeggio_Dreamer.ogg';
const audioBytes = await readFile(resolve('playwright/audio-playback/bounded-transport/arpeggio.ogg'));
let id;
await context.route('https://upload.wikimedia.org/**', async route => {
  const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
  const first = range ? Number(range[1]) : 0;
  const last = range?.[2] ? Math.min(Number(range[2]), audioBytes.length - 1) : audioBytes.length - 1;
  await route.fulfill({ status: range ? 206 : 200, contentType: 'audio/ogg', body: audioBytes.subarray(first, last + 1), headers: { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'Content-Range,Content-Length,Accept-Ranges', 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${first}-${last}/${audioBytes.length}` } : {}) } }).catch(() => {});
});
const state = () => page.evaluate(() => {
  const c = window.__hatchi.canvas;
  const readers = [...new Set([...c.audioTextures.values()].map(s => s.reader).filter(Boolean))];
  return {
    fullDecodes: window.fullAudioDecodes,
    playbackBuffers: [...c.audioTextures.values()].reduce((sum, s) => sum + s.playback.size, 0),
    readerCount: readers.length,
    cachedBytes: readers.reduce((total, r) => total + [...r.blocks.values()].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0), 0),
    sources: [...c.audioTextures.values()].map(s => ({ time: s.time, position: s.position(), windowTime: s.windowTime, active: s.update()[10], smallWindow: s.audioWindow?.buffer.length, fullBuffer: !!s.decodedAudio })),
  };
});
const seek = time => page.locator('#timecontrols-seek').evaluate((input, time) => {
  input.value = String(time);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}, time);
const readyAt = time => page.waitForFunction(time => {
  const c = window.__hatchi.canvas;
  return Math.abs(c.time - time) < 0.001 && [...c.audioTextures.values()].every(s => s.windowTime === s.position() && s.update()[10] === 1 && !s.analysisLoad);
}, time);
try {
  const response = await context.request.post(`${base}/api/sketches`, { data: {
    title: 'Disposable windowed audio analysis',
    shader: 'uniform sampler2D u_audio_a; uniform sampler2D u_audio_b; void main(){AudioHelper a=read_audio_data(u_audio_a);AudioHelper b=read_audio_data(u_audio_b);fragColor=vec4(a.volume,b.currentTime/360.0,a.isActive,1.0);}',
    tweaks: { baseline: { duration: 360, sketch: { Uniforms: { u_audio_a: { source: audioUrl, loop: true, volume: 0.1 }, u_audio_b: { source: audioUrl, loop: true, volume: 0.1 } } } }, variations: {} },
    isDraft: false,
  } });
  assert(response.ok(), await response.text());
  id = (await response.json()).sketch.id;
  await page.goto(`${base}/sketch/${id}?gl-debug`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady);
  await readyAt(0);
  const initial = await state();
  assert.equal(initial.fullDecodes, 0);
  assert.equal(initial.playbackBuffers, 0);
  assert.equal(initial.readerCount, 1);
  assert(initial.sources.every(s => s.smallWindow === 1024 && !s.fullBuffer));
  await page.evaluate(() => {
    const reader = window.__hatchi.canvas.audioTextures.get('u_audio_a').reader;
    const original = reader.block.bind(reader);
    const gate = new Promise(resolve => { window.releaseAnalysisGate = resolve; });
    reader.block = async index => {
      const start = index * reader.blockFrames / reader.nativeSampleRate;
      if (start >= 119 && start < 121) { window.analysisBlocked = true; await gate; }
      return original(index);
    };
  });
  await seek(120);
  await page.waitForFunction(() => window.analysisBlocked);
  await seek(180);
  await page.waitForFunction(() => window.__hatchi.canvas.time === 180);
  assert((await state()).sources.every(s => s.active === 0 && s.windowTime !== 120));
  await page.evaluate(() => window.releaseAnalysisGate());
  await readyAt(180);
  const sought = await state();
  assert.equal(sought.fullDecodes, 0);
  assert(sought.cachedBytes <= 16 * 1024 * 1024);
  await page.getByRole('button', { name: 'Start playback', exact: true }).click();
  await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running);
  assert.equal((await state()).fullDecodes, 0);
  await page.locator('#timecontrols-play').click();
  await page.waitForTimeout(3500);
  const paused = await state();
  assert.equal(paused.playbackBuffers, 0);
  assert(paused.sources.every(s => !s.fullBuffer && s.smallWindow === 1024));
  assert.equal(paused.fullDecodes, 0);
  await page.screenshot({ path: join(output, 'paused.png') });
  assert.deepEqual(errors, []);
  await writeFile(join(output, 'results.json'), JSON.stringify({ initial, sought, paused }, null, 2));
  console.log('Five-minute scrubbing uses bounded windows, shares readers, ignores stale seeks, and releases idle playback buffers');
} finally {
  await page.evaluate(() => window.releaseAnalysisGate?.()).catch(() => {});
  if (id) { const response = await context.request.delete(`${base}/api/sketches/${id}`); assert(response.ok(), 'Fixture cleanup failed'); }
  await browser.close();
}
