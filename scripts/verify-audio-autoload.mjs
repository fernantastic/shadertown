import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname));
const storageState = process.env.STORAGE_STATE ?? 'playwright/.auth/audio-local-state.json';
const allowed = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const setup = await allowed.newContext({ storageState });
const rate = 8000;
const frames = rate * 8;
const wav = Buffer.alloc(44 + frames * 2);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(16000 * Math.sin(i * 2 * Math.PI * 440 / rate)), 44 + i * 2);
const audioUrl = `${baseUrl}/autoload-audio.wav`;
const shader = 'uniform sampler2D u_audio_music; void main() { AudioHelper a = read_audio_data(u_audio_music); fragColor = vec4(a.volume, a.isActive, a.beatPhase, 1.0); }';
let id;
const contexts = [];
const errors = [];
const serve = route => {
 const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
 const start = range ? Number(range[1]) : 0;
 const end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
 const body = wav.subarray(start, end + 1);
 return route.fulfill({ status: range ? 206 : 200, contentType: 'audio/wav', headers: { 'Accept-Ranges': 'bytes', 'Content-Length': String(body.length), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${wav.length}` } : {}) }, body });
};
const open = async (browser, deniedPlay = false, suspended = false) => {
 const context = await browser.newContext({ storageState });
 contexts.push(context);
 await context.addInitScript(({ deniedPlay, suspended }) => {
  let gestures = 0;
  document.addEventListener('pointerdown', event => { if (event.isTrusted) gestures++; }, { capture: true });
  window.audioPlayAttempts = [];
  const NativeAudioContext = window.AudioContext;
  window.AudioContext = class extends NativeAudioContext {
   constructor(...args) { super(...args); if (suspended || deniedPlay) void this.suspend(); }
   resume() {
    if ((suspended && !gestures) || (deniedPlay && gestures < 2)) return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
    return super.resume();
   }
   createBufferSource() {
    const node = super.createBufferSource(), start = node.start.bind(node);
    node.start = (when, offset, duration) => {
     const reader = window.__hatchi?.canvas.audioTextures.get("u_audio_music")?.reader;
     const block = reader && [...reader.blocks].find(([, buffer]) => buffer === node.buffer);
     window.audioPlayAttempts.push({ time: (block ? block[0] * reader.blockFrames / reader.nativeSampleRate : 0) + (offset ?? 0), when, master: window.__hatchi?.canvas.time });
     return start(when, offset, duration);
    };
    return node;
   }
  };
 }, { deniedPlay, suspended });
 const page = await context.newPage();
 page.setDefaultTimeout(20000);
 page.on('pageerror', error => errors.push(error.message));
 return { context, page };
};
const playing = page => page.waitForFunction(() => {
 const canvas = window.__hatchi?.canvas;
 const source = canvas?.audioTextures.get('u_audio_music');
 return source?.context?.state === 'running' && canvas.audioTransport.running && source.scheduled && source.update()[1] > 0.2 && Math.abs(source.update()[18] - canvas.time % source.reader.duration) < 0.02;
});
try {
 const response = await setup.request.post(`${baseUrl}/api/sketches`, { data: { title: 'Disposable audio autoload regression', shader, tweaks: { main: '', baseline: { sketch: { Uniforms: { u_audio_music: { source: audioUrl, bpm: 120, bpm_samples_delay: 0, loop: true } } } }, variations: {} }, isDraft: false } });
 assert(response.ok(), await response.text());
 id = (await response.json()).sketch.id;
 const url = `${baseUrl}/sketch/${id}?gl-debug`;
 const automatic = await open(allowed);
 let release;
 const gate = new Promise(resolve => { release = resolve; });
 let requested;
 const request = new Promise(resolve => { requested = resolve; });
 await automatic.context.route('**/autoload-audio.wav', async route => { requested(); await gate; await serve(route); });
 await automatic.page.goto(url, { waitUntil: 'domcontentloaded' });
 await request;
 await automatic.page.getByRole("button", { name: "Start playback", exact: true }).waitFor();
 await automatic.page.waitForTimeout(180);
 assert.equal(await automatic.page.evaluate(() => window.__hatchi.canvas.time), 0);
 assert.equal(await automatic.page.evaluate(() => window.audioPlayAttempts.length), 0);
 release();
 await automatic.page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get("u_audio_music")?.ready);
 assert.equal(await automatic.page.evaluate(() => window.audioPlayAttempts.length), 0);
 await automatic.page.locator("#timecontrols-seek").evaluate(input => { input.value="1.5";input.dispatchEvent(new Event("input", { bubbles:true })); });
 await automatic.page.getByRole("button", { name: "Start playback", exact: true }).click();
 await playing(automatic.page);
 const first = await automatic.page.evaluate(() => window.audioPlayAttempts[0]);
 assert(first.master >= 1.5);
 assert(Math.abs(first.time - first.master % 8) < 0.12, JSON.stringify(first));
 assert.equal(await automatic.page.getByRole('button', { name: 'Enable audio', exact: true }).count(), 0);
 await automatic.page.reload({ waitUntil: 'domcontentloaded' });
 await automatic.page.getByRole('button', {name:'Start playback',exact:true}).click();
 await playing(automatic.page);
 console.log('Saved URL preloads without interaction; delayed load seeks before first playback; reload waits for Start playback');
 const blocked = await open(allowed, false, true);
 await blocked.context.route('**/autoload-audio.wav', serve);
 await blocked.page.goto(url, { waitUntil: 'domcontentloaded' });
 await blocked.page.waitForFunction(() => window.__hatchi?.canvas.audioTextures.get('u_audio_music')?.ready);
 const blockedState = await blocked.page.evaluate(() => {
  const audio = window.__hatchi.canvas.audioTextures.get('u_audio_music');
  return { context: audio.context.state, paused: !window.__hatchi.canvas.audioTransport.running };
 });
 assert.equal(blockedState.context, 'suspended');
 assert(blockedState.paused);
 await blocked.page.getByRole('button', {name:'Start playback',exact:true}).click();
 await playing(blocked.page);
 console.log('Simulated suspended autoplay context preloads and recovers on an ordinary click');
 const denied = await open(allowed, true);
 await denied.context.route('**/autoload-audio.wav', serve);
 await denied.page.goto(url, { waitUntil: 'domcontentloaded' });
 await denied.page.getByRole('button', {name:'Start playback',exact:true}).click();
 await denied.page.waitForFunction(() => window.__hatchi?.canvas.audioTransport.requested && window.__hatchi.canvas.audioTransport.context.state === 'suspended');
 await denied.page.mouse.click(500, 500);
 await playing(denied.page);
 console.log('AudioContext permission denial recovers without an Enable audio button');
 assert.deepEqual(errors, []);
} finally {
 if (id) {
  const response = await setup.request.delete(`${baseUrl}/api/sketches/${id}`);
  assert(response.ok(), 'Fixture cleanup failed');
 }
 await Promise.all(contexts.map(context => context.close()));
 await setup.close();
 await allowed.close();
}
