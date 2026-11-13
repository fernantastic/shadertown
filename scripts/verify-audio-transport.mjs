import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const base = process.env.BASE_URL ?? 'http://127.0.0.1:3002';
assert(['127.0.0.1', 'localhost'].includes(new URL(base).hostname));
const output = resolve('playwright/audio-playback/bounded-transport');
await mkdir(output, { recursive: true });
const report = { profiles: [], memory: [], sources: [
  { page: 'https://commons.wikimedia.org/wiki/File:Arpeggio_Dreamer.ogg', url: 'https://upload.wikimedia.org/wikipedia/commons/f/f5/Arpeggio_Dreamer.ogg', file: 'arpeggio.ogg' },
  { page: 'https://commons.wikimedia.org/wiki/File:Kevin_MacLeod_-_Limit_70.ogg', url: 'https://upload.wikimedia.org/wikipedia/commons/8/88/Kevin_MacLeod_-_Limit_70.ogg', file: 'limit70.ogg' },
] };
const mode = process.env.AUDIO_TRANSPORT_MODE ?? 'all';
const save = () => writeFile(join(output, mode === 'all' ? 'results.json' : `results-${mode}.json`), JSON.stringify(report, null, 2));
for (const source of report.sources) {
  try { await readFile(join(output, source.file)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const response = await fetch(source.url);
    assert(response.ok, `Unable to download ${source.url}: ${response.status}`);
    await writeFile(join(output, source.file), Buffer.from(await response.arrayBuffer()));
  }
}
const tone = hz => {
  const rate = 48000, frames = rate * 8, wav = Buffer.alloc(44 + frames * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(8000 * Math.sin(i * 2 * Math.PI * hz / rate)), 44 + i * 2);
  return wav;
};
const counts = new Map();
const fullRequests = new Map();
const tones = { '/a.wav': tone(220), '/b.wav': tone(330), '/late.wav': tone(440), '/retry.wav': tone(550) };
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const key = url.pathname + url.search;
  const count = (counts.get(key) ?? 0) + 1; counts.set(key, count);
  if (!req.headers.range) fullRequests.set(key, (fullRequests.get(key) ?? 0) + 1);
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    if (url.pathname === '/missing.wav') { res.writeHead(404); res.end('Missing'); return; }
    if (url.pathname === '/retry.wav' && count < 3) { res.writeHead(503); res.end('Retry'); return; }
    if (url.pathname === '/b.wav' || url.pathname === '/late.wav') await new Promise(r => setTimeout(r, 1800));
    if (url.searchParams.has('hold') && count === 1) await new Promise(r => setTimeout(r, 10000));
    const bytes = tones[url.pathname] ?? await readFile(join(output, url.pathname.slice(1)));
    if (res.destroyed) return;
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    const body = bytes.subarray(start, end + 1);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Content-Length,Accept-Ranges');
    if (range) { res.statusCode = 206; res.setHeader('Content-Range', `bytes ${start}-${end}/${bytes.length}`); }
    res.setHeader('Content-Type', url.pathname.endsWith('.wav') ? 'audio/wav' : 'audio/ogg');
    res.setHeader('Content-Length', body.length);
    if (url.searchParams.has('slow')) {
      for (let offset = 0; offset < body.length && !res.destroyed; offset += 262144) {
        res.write(body.subarray(offset, offset + 262144));
        await new Promise(r => setTimeout(r, 100));
      }
      res.end();
    } else res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'] });
const setup = await browser.newContext({ storageState: 'playwright/.auth/audio-local-state.json' });
const ids = [];
const shader = 'uniform sampler2D u_audio_a; uniform sampler2D u_audio_b; uniform sampler2D u_audio_c; uniform sampler2D u_audio_late; void main(){AudioHelper a=read_audio_data(u_audio_a);AudioHelper b=read_audio_data(u_audio_b);AudioHelper c=read_audio_data(u_audio_c);AudioHelper d=read_audio_data(u_audio_late);fragColor=vec4(a.volume+b.volume+c.volume+d.volume,fract(u_time/4.0),a.currentTime/8.0,1.0);}';
const create = async (name, urls, duration = 4) => {
  const uniforms = Object.fromEntries(['a', 'b', 'c', 'late'].map((key, i) => [`u_audio_${key}`, { source: urls[i] ?? '', volume: 0.2, loop: true, bpm: 120 }]));
  const response = await setup.request.post(`${base}/api/sketches`, { data: { title: `Disposable transport ${name}`, shader, tweaks: { baseline: { aspect: 1, duration, sketch: { Uniforms: uniforms } }, variations: {} }, isDraft: false } });
  assert(response.ok(), await response.text());
  const id = (await response.json()).sketch.id; ids.push(id); return id;
};
const install = () => {
  window.audioMetrics = { starts: [], decodes: [], contexts: [], seeks: 0, pending: 0, maxPending: 0, bufferIds: new WeakMap(), nextBufferId: 0 };
  const Native = window.AudioContext;
  window.AudioContext = class extends Native {
    constructor(...args) { super(...args); this.testId = window.audioMetrics.contexts.length; window.audioMetrics.contexts.push(new WeakRef(this)); }
    createBufferSource() {
      const source = super.createBufferSource(); const start = source.start.bind(source); const contextId = this.testId; const context = this;
      source.start = (when, offset, duration) => {
        const m = window.audioMetrics, buffer = source.buffer;
        if (buffer && !m.bufferIds.has(buffer)) m.bufferIds.set(buffer, m.nextBufferId++);
        const owner = [...(window.__hatchi?.canvas.audioTextures.values() ?? [])].find(s => [...s.playback].some(entry => entry.source === source));
        const block = owner?.reader ? [...owner.reader.blocks].find(([, b]) => b === buffer)?.[0] : undefined;
        const fileTime = block === undefined ? null : block * owner.reader.blockFrames / owner.reader.nativeSampleRate + offset;
        m.starts.push({ when, offset, duration, contextId, issuedAt: context.currentTime, seconds: buffer?.duration, bufferId: buffer ? m.bufferIds.get(buffer) : -1, uniformName: owner?.uniformName, fileTime });
        return start(when, offset, duration);
      };
      return source;
    }
    async decodeAudioData(...args) {
      window.audioMetrics.pending++; window.audioMetrics.maxPending = Math.max(window.audioMetrics.maxPending, window.audioMetrics.pending);
      try { const buffer = await super.decodeAudioData(...args); window.audioMetrics.decodes.push({ weak: new WeakRef(buffer), duration: buffer.duration, channels: buffer.numberOfChannels, rate: buffer.sampleRate, bytes: buffer.length * buffer.numberOfChannels * 4 }); return buffer; }
      finally { window.audioMetrics.pending--; }
    }
  };
  const current = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { ...current, set(value) { if (this.tagName === 'AUDIO') window.audioMetrics.seeks++; return current.set.call(this, value); } });
};
const open = async (id, options = {}) => {
  const context = await browser.newContext({ storageState: 'playwright/.auth/audio-local-state.json', acceptDownloads: true, viewport: { width: 1365, height: 850 }, ...options });
  await context.addInitScript(install);
  const page = await context.newPage(); page.setDefaultTimeout(30000); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/sketch/${id}?gl-debug`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp, errors };
};
const ready = page => page.waitForFunction(() => [...window.__hatchi.canvas.audioTextures.values()].filter(s => s.key).every(s => s.ready));
const snapshot = page => page.evaluate(() => {
  const canvas = window.__hatchi.canvas, transport = canvas.audioTransport;
  return { time: canvas.time, clock: transport.context?.currentTime, running: transport.running, requested: transport.requested, state: transport.context?.state, cache: transport.readers.size, starts: window.audioMetrics.starts, decodes: window.audioMetrics.decodes.map(({ weak, ...entry }) => entry), maxPending: window.audioMetrics.maxPending, seeks: window.audioMetrics.seeks, sources: [...canvas.audioTextures.values()].map(s => ({ key: s.key, ready: s.ready, failed: s.failed, status: s.status, pending: s.reader?.pending.size, scheduled: s.scheduled, nodes: s.playback.size, time: s.update()[18] })) };
});
const seek = async (page, time) => {
  await page.locator('#timecontrols-seek').evaluate((input, value) => { input.value = String(value); input.dispatchEvent(new Event('input', { bubbles: true })); }, time);
  await page.waitForFunction(time => Math.abs(window.__hatchi.canvas.time - time) < 0.02, time);
  await page.waitForFunction(() => [...window.__hatchi.canvas.audioTextures.values()].filter(s => s.key).every(s => s.windowTime === s.position() && !s.analysisLoad));
};
const startRecording = page => page.evaluate(async () => {
  const c = window.__hatchi.canvas, ctx = c.audioTransport.context;
  const destination = ctx.createMediaStreamDestination();
  for (const source of c.audioTextures.values()) source.outputGain?.connect(destination);
  const recorder = new MediaRecorder(destination.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
  const chunks = []; recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  window.recordedAudio = { recorder, chunks, destination };
  await new Promise(resolve => { recorder.onstart = resolve; recorder.start(); });
});
const finishRecording = async (page, name) => {
  const encoded = await page.evaluate(async () => {
    const { recorder, chunks, destination } = window.recordedAudio;
    await new Promise(resolve => { recorder.onstop = resolve; recorder.stop(); });
    for (const s of window.__hatchi.canvas.audioTextures.values()) s.outputGain?.disconnect(destination);
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    window.recordedAudio = null; return btoa(binary);
  });
  const file = join(output, `${name}.webm`); await writeFile(file, Buffer.from(encoded, 'base64'));
  const bytes = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '48000', 'pipe:1'], { maxBuffer: 32e6 });
  const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  let silent = 0, longest = 0, blocks = 0, minimum = Infinity;
  for (let i = 4800; i + 960 < pcm.length - 4800; i += 960) {
    let sum = 0; for (let j = i; j < i + 960; j++) sum += pcm[j] * pcm[j];
    const rms = Math.sqrt(sum / 960); minimum = Math.min(minimum, rms); blocks++;
    silent = rms < 0.0001 ? silent + 1 : 0; longest = Math.max(longest, silent);
  }
  return { seconds: pcm.length / 48000, longestSilentSeconds: longest * 0.02, minimumRms: minimum, blocks };
};
async function profile(name, options, throttle, frameInterval = 0) {
  const a = `${origin}/a.wav?case=${name}`, b = `${origin}/b.wav?case=${name}`;
  const id = await create(name, [a, b, a]);
  const { context, page, cdp, errors } = await open(id, options);
  try {
    await page.getByRole('button', { name: 'Start playback', exact: true }).click();
    const initial = await snapshot(page);
    if (!initial.running) {
      assert.match(await page.evaluate(() => window.__hatchi.canvas.audioPlaybackStatus), /Loading audio|Buffering audio/);
      await page.waitForTimeout(350); assert((await snapshot(page)).time < 0.03);
    }
    await ready(page); await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running);
    const loaded = await snapshot(page);
    assert.equal(loaded.decodes.length, 0);
    const firstStarts = ['a', 'b', 'c'].map(name => loaded.starts.find(s => s.uniformName === `u_audio_${name}`));
    assert(firstStarts.every(Boolean));
    assert.equal(new Set(firstStarts.map(s => s.when)).size, 1);
    assert(loaded.starts.every(s => s.seconds <= 0.501));
    assert.equal(new Set(loaded.starts.map(s => s.contextId)).size, 1);
    assert(counts.get(`/a.wav?case=${name}`) >= 1);
    assert.equal(await page.evaluate(() => window.__hatchi.canvas.audioTransport.readers.size), 2);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    if (frameInterval) await page.evaluate(interval => {
      const frame = requestAnimationFrame.bind(window), cancel = cancelAnimationFrame.bind(window), tickets = new Map(); let next = 0;
      window.requestAnimationFrame = callback => {
        const id = ++next, ticket = {};
        ticket.timer = setTimeout(() => { ticket.frame = frame(now => { tickets.delete(id); callback(now); }); }, interval);
        tickets.set(id, ticket); return id;
      };
      window.cancelAnimationFrame = id => { const ticket = tickets.get(id); if (!ticket) return cancel(id); clearTimeout(ticket.timer); if (ticket.frame) cancel(ticket.frame); tickets.delete(id); };
    }, frameInterval);
    await page.evaluate(() => {
      const c = window.__hatchi.canvas, render = c.render.bind(c);
      window.frameMetrics = { frames: 0, maxClockError: 0, maxUniformError: 0 };
      c.render = () => {
        const m = window.frameMetrics; m.frames++;
        if (c.audioTransport.running) {
          const error = Math.abs(c.audioTransport.position() - c.time);
          m.maxClockError = Math.max(m.maxClockError, Math.min(error, Math.abs(error - c.playbackSettings.duration)));
        }
        render();
        const gl = c.webglContext, location = gl.getUniformLocation(c.program, 'u_time');
        if (location) m.maxUniformError = Math.max(m.maxUniformError, Math.abs(gl.getUniform(c.program, location) - c.time));
      };
    });
    await seek(page, 1.25); const paused = await snapshot(page); assert(!paused.running);
    const first = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_a').update()]);
    await page.waitForTimeout(300);
    const second = await page.evaluate(() => [...window.__hatchi.canvas.audioTextures.get('u_audio_a').update()]); assert.deepEqual(first, second); assert.equal(first[18], 1.25); assert(first[1] > 0.1);
    await page.locator('#timecontrols-play').click(); await page.waitForTimeout(300);
    const bar = await page.locator('#timecontrols-seek').boundingBox();
    if (options.isMobile) await page.touchscreen.tap(bar.x + bar.width * 0.5, bar.y + bar.height / 2);
    else await page.mouse.click(bar.x + bar.width * 0.5, bar.y + bar.height / 2);
    assert.equal(await page.locator('#timecontrols-play').getAttribute('aria-label'), 'Pause playback');
    await page.waitForTimeout(300); await page.screenshot({ path: join(output, `${name}.png`) });
    await startRecording(page);
    await page.evaluate(() => { const end = performance.now() + 2200; while (performance.now() < end) Math.sqrt(Math.random()); });
    await page.waitForTimeout(6000);
    const recorded = await finishRecording(page, name); assert.equal(recorded.longestSilentSeconds, 0, JSON.stringify(recorded));
    const beforeSuspend = await snapshot(page);
    await page.evaluate(() => window.__hatchi.canvas.audioTransport.context.suspend());
    await page.waitForFunction(() => { const c = window.__hatchi.canvas; return Math.abs(c.audioTransport.position() - c.time) < 0.005; });
    const frozen = await snapshot(page); await page.waitForTimeout(400); assert(Math.abs((await snapshot(page)).time - frozen.time) < 0.005);
    await page.locator('#timecontrols-mute').click(); await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.context.state === 'running');
    await page.locator('#timecontrols-mute').click();
    const final = await snapshot(page); assert.equal(final.seeks, 0); assert(final.starts.every(s => s.seconds <= 0.501)); assert(final.sources.every(s => s.nodes < 18));
    const frames = await page.evaluate(() => window.frameMetrics); assert(frames.maxClockError < 0.1, JSON.stringify(frames)); assert(frames.maxUniformError < 0.0001);
    assert.deepEqual(errors, []);
    const result = { name, throttle, frameInterval, viewport: page.viewportSize(), loadingHeldPosition: !initial.running, sharedStarts: firstStarts, recorded, frames, totalStarts: final.starts.length, seeks: final.seeks, clockAdvanced: beforeSuspend.clock - loaded.clock };
    report.profiles.push(result); await save(); console.log('PROFILE', JSON.stringify(result));
  } catch (error) { await page.screenshot({ path: join(output, `${name}-failure.png`) }); console.log('STATE', JSON.stringify(await snapshot(page))); throw error; }
  finally { await context.close(); }
}
async function memorySample(page, cdp, label) {
  await cdp.send('HeapProfiler.collectGarbage');
  const heap = await cdp.send('Runtime.getHeapUsage');
  const native = await page.evaluate(() => {
    const c = window.__hatchi.canvas;
    const readers = [...c.audioTransport.readers.values()].map(entry => entry.reader);
    const buffers = new Set(readers.flatMap(reader => [...reader.blocks.values()]));
    for (const source of c.audioTextures.values()) {
      if (source.audioWindow) buffers.add(source.audioWindow.buffer);
      for (const entry of source.playback) if (entry.source.buffer) buffers.add(entry.source.buffer);
    }
    return { bufferCount: buffers.size, pcmBytes: [...buffers].reduce((sum, b) => sum + b.length * b.numberOfChannels * 4, 0), cacheBytes: readers.reduce((sum, r) => sum + r.cachedBytes, 0), cacheEntries: readers.length, contextStates: window.audioMetrics.contexts.map(ref => ref.deref()?.state ?? 'collected'), durations: readers.map(reader => reader.duration), maxBufferDuration: Math.max(0, ...[...buffers].map(buffer => buffer.duration)), fullDecodes: window.audioMetrics.decodes.length };
  });
  const system = await browser.newBrowserCDPSession();
  const processes = (await system.send('SystemInfo.getProcessInfo')).processInfo.filter(p => p.type === 'renderer').map(p => p.id); await system.detach();
  const os = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process -Id ${processes.join(',')} -ErrorAction SilentlyContinue | Select-Object Id,WorkingSet64,PrivateMemorySize64 | ConvertTo-Json -Compress`], { encoding: 'utf8' }));
  const result = { label, heap, native, renderers: Array.isArray(os) ? os : [os] };
  report.memory.push(result); await save(); console.log('MEMORY', JSON.stringify(result)); return result;
}
async function recovery() {
  const a = `${origin}/a.wav?case=recovery`, retry = `${origin}/retry.wav?case=recovery`;
  const id = await create('recovery', [a, retry, a]);
  const { context, page, cdp, errors } = await open(id);
  try {
    await page.getByRole('button', { name: 'Start playback', exact: true }).click();
    await ready(page); await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running);
    assert(counts.get('/retry.wav?case=recovery') >= 3);
    await page.evaluate(() => {
      const gate = new Promise(resolve => { window.releaseBufferGate = resolve; });
      for (const source of window.__hatchi.canvas.audioTextures.values()) {
        const prepare = source.preparePlayback.bind(source);
        source.preparePlayback = async (...args) => { if (window.blockBuffering) await gate; return prepare(...args); };
      }
      window.blockBuffering = true;
    });
    await page.waitForFunction(() => { const t = window.__hatchi.canvas.audioTransport; return t.requested && !t.running; });
    const frozen = await snapshot(page); await page.waitForTimeout(350);
    assert.equal((await snapshot(page)).time, frozen.time);
    await page.evaluate(() => { window.blockBuffering = false; window.releaseBufferGate(); });
    await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running);
    const anchor = await page.evaluate(() => window.__hatchi.canvas.audioTransport.anchorClock);
    const anchorPosition = await page.evaluate(() => window.__hatchi.canvas.audioTransport.anchorTime);
    const picker = page.locator('.texture_picker').filter({ has: page.locator('[data-texture-selector-uniform="u_audio_late"]') });
    await picker.locator('.texture_actions .ui_button').first().click();
    await picker.getByRole('button', { name: 'URL', exact: true }).click();
    const url = `${origin}/late.wav?case=recovery`;
    await picker.locator('.texture_url_controls input').fill(url); await picker.locator('.texture_url_controls input').press('Enter');
    await page.waitForFunction(url => window.__hatchi.canvas.audioTextures.get('u_audio_late')?.key === url, url);
    const pending = await snapshot(page); await page.waitForTimeout(400); const advancing = await snapshot(page);
    assert(advancing.clock > pending.clock + 0.25); assert(advancing.running);
    await ready(page); await page.waitForFunction(() => window.__hatchi.canvas.audioTextures.get('u_audio_late').scheduled);
    assert.equal(await page.evaluate(() => window.__hatchi.canvas.audioTransport.anchorClock), anchor);
    const state = await snapshot(page), joined = state.starts.find(s => s.uniformName === 'u_audio_late');
    assert(joined); const expected = (anchorPosition + joined.when - anchor) % 4; assert(Math.abs(joined.fileTime - expected) < 0.01, JSON.stringify({ joined, expected }));
    const missingId = await create('missing', [a, `${origin}/missing.wav`, a]);
    await page.goto(`${base}/sketch/${missingId}?gl-debug`);
    await page.getByRole('button', { name: 'Start playback', exact: true }).click();
    await page.waitForFunction(() => window.__hatchi?.canvas.audioTextures.get('u_audio_b')?.failed);
    await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running && window.__hatchi.canvas.time > 0.2);
    assert.equal(await page.evaluate(() => window.__hatchi.canvas.audioPlaybackStatus), 'Audio unavailable'); assert.deepEqual(errors, []);
    report.recovery = { requestsUntilRecovered: counts.get('/retry.wav?case=recovery'), anchorUnchangedOnLateJoin: true, joined, failedTrackDoesNotBlockOthers: true, bufferingFreezesTogether: true }; await save();
    console.log('RECOVERY', JSON.stringify(report.recovery));
  } finally { await context.close(); }
}
async function longExport() {
  const url = `${origin}/arpeggio.ogg?hold=1&export=1`;
  const id = await create('long-export', [url, url, url], 360);
  const { context, page, cdp, errors } = await open(id);
  try {
    await page.evaluate(id => localStorage.setItem(`shaderlibrary_capture:${id}`, JSON.stringify({ width: 160, height: 160, length: 2, fps: 24, bitrate: 10000000, videoFormat: 'mp4', fullRes: true, overrideAspect: false })), id);
    await page.locator('#code-more').click(); await page.locator('#code-capture').click();
    await page.getByRole('button', { name: 'record MP4', exact: true }).click();
    await page.waitForTimeout(300); assert.equal(await page.getByRole('button', { name: 'cancel capture', exact: true }).isEnabled(), true);
    const cancelledAt = Date.now(); await page.getByRole('button', { name: 'cancel capture', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#code-status')?.textContent.includes('capture cancelled'));
    const cancelMs = Date.now() - cancelledAt; assert(cancelMs < 2000, `Cancellation took ${cancelMs}ms`);
    const download = page.waitForEvent('download', { timeout: 60000 });
    await page.getByRole('button', { name: 'record MP4', exact: true }).click();
    const item = await download; const file = join(output, 'long-mixed-export.mp4'); await item.saveAs(file);
    const metadata = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { encoding: 'utf8' }));
    assert(metadata.streams.some(s => s.codec_type === 'audio')); assert(Math.abs(Number(metadata.format.duration) - 2) < 0.1);
    const actualBytes = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-f', 'f32le', '-ac', '1', '-ar', '48000', 'pipe:1'], { maxBuffer: 4e6 });
    const referenceBytes = execFileSync('ffmpeg', ['-v', 'error', '-i', join(output, 'arpeggio.ogg'), '-t', '2', '-f', 'f32le', '-ac', '1', '-ar', '48000', 'pipe:1'], { maxBuffer: 4e6 });
    const expected = new Float32Array(referenceBytes.buffer, referenceBytes.byteOffset, referenceBytes.length / 4);
    for (let i = 0; i < expected.length; i++) expected[i] *= 0.6;
    const actual = new Float32Array(actualBytes.buffer, actualBytes.byteOffset, actualBytes.length / 4);
    let dot = 0, xx = 0, yy = 0; for (let i = 4800; i < Math.min(actual.length, expected.length) - 4800; i++) { dot += actual[i] * expected[i]; xx += actual[i] ** 2; yy += expected[i] ** 2; }
    const correlation = dot / Math.sqrt(xx * yy); assert(correlation > 0.98, `Mixed long-file correlation ${correlation}`);
    assert.equal((await snapshot(page)).decodes.length, 0); assert.deepEqual(errors, []);
    report.longExport = { cancelMs, seconds: metadata.format.duration, codec: metadata.streams.find(s => s.codec_type === 'audio').codec_name, correlation, sharedReaderCount: 1 }; await save();
    console.log('LONG EXPORT', JSON.stringify(report.longExport));
  } finally { await context.close(); }
}
async function longAudio() {
  const a = `${origin}/arpeggio.ogg`, b = `${origin}/limit70.ogg`;
  const id = await create('long-mobile', [a, b, a], 360);
  const { context, page, cdp, errors } = await open(id, devices['Pixel 7']);
  try {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 8 });
    const baseline = await memorySample(page, cdp, 'loading');
    await ready(page);
    await page.waitForFunction(() => [...window.__hatchi.canvas.audioTextures.values()].filter(s => s.key).every(s => s.windowTime === 0 && s.update()[10] === 1));
    const paused = await memorySample(page, cdp, 'paused-analysis-without-full-decodes');
    assert.equal(paused.native.fullDecodes, 0); assert(paused.native.pcmBytes < 4 * 1024 * 1024);
    await page.getByRole('button', { name: 'Start playback', exact: true }).click();
    await page.waitForFunction(() => window.__hatchi.canvas.audioTransport.running);
    const loaded = await memorySample(page, cdp, 'loaded-two-unique-three-tracks');
    assert.equal(loaded.native.cacheEntries, 2); assert.equal(loaded.native.fullDecodes, 0); assert(loaded.native.durations.every(d => d >= 300)); assert(loaded.native.pcmBytes < 20 * 1024 * 1024);
    assert.equal(await page.evaluate(() => window.__hatchi.canvas.audioTextures.get('u_audio_a').reader === window.__hatchi.canvas.audioTextures.get('u_audio_c').reader), true);
    await page.waitForTimeout(1000);
    await seek(page, 299); const atEnd = await snapshot(page); assert(atEnd.sources.filter(s => s.key).every(s => Math.abs(s.time - 299) < 0.02));
    await page.locator('#timecontrols-play').click(); await page.waitForTimeout(6000);
    await seek(page, 340); const nearEnd = await snapshot(page); assert(Math.abs(nearEnd.sources[0].time - 340) < 0.02); assert(nearEnd.sources[1].time < 40);
    await seek(page, 0); await page.locator('#timecontrols-play').click();
    const seconds = Number(process.env.AUDIO_SOAK_SECONDS ?? 305);
    const started = Date.now();
    while (Date.now() - started < seconds * 1000) {
      await page.waitForTimeout(Math.min(30000, seconds * 1000 - (Date.now() - started)));
      const elapsed = (Date.now() - started) / 1000;
      const state = await snapshot(page);
      assert(state.running); assert.equal(state.seeks, 0);
      assert(Math.abs(state.time - elapsed) < 1.5, `Audio clock drift ${state.time} vs ${elapsed}`);
      const sample = await memorySample(page, cdp, `soak-${Math.round(elapsed)}s`);
      assert.equal(sample.native.fullDecodes, 0); assert(sample.native.cacheBytes <= 16 * 1024 * 1024); assert(sample.native.pcmBytes < 24 * 1024 * 1024); assert(sample.native.maxBufferDuration <= 0.501);
    }
    await page.screenshot({ path: join(output, 'mobile-long-audio.png') });
    const beforeRelease = await memorySample(page, cdp, 'before-release');
    await page.evaluate(() => { const c = window.__hatchi.canvas; c.applyTweaks = () => {}; c.resetForLoad(''); });
    await page.waitForTimeout(500); const released = await memorySample(page, cdp, 'after-release');
    assert.equal(released.native.cacheEntries, 0); assert.equal(released.native.bufferCount, 0); assert(released.native.contextStates.every(s => s === 'closed' || s === 'collected'));
    assert.deepEqual(errors, []);
    report.longAudio = { soakSeconds: seconds, baseline, loaded, beforeRelease, released }; await save();
  } catch (error) { console.log('LONG AUDIO STATE', JSON.stringify(await snapshot(page))); throw error; }
  finally { await context.close(); }
}
try {
  if (mode === 'all' || mode === 'profiles') {
    await profile('desktop-6x', {}, 6);
    await profile('mobile-8x', devices['Pixel 7'], 8);
  }
  if (mode === 'all' || mode === 'low-fps') await profile('mobile-8x-3fps', devices['Pixel 7'], 8, 300);
  if (mode === 'all' || mode === 'recovery') { await recovery(); await longExport(); }
  if (mode === 'all' || mode === 'memory-cleanup') await longAudio();
  console.log('TRANSPORT REGRESSION PASSED');
} finally {
  for (const id of ids) { const response = await setup.request.delete(`${base}/api/sketches/${id}`); assert(response.ok(), 'Fixture cleanup failed'); }
  await setup.close(); await browser.close(); server.close(); await save();
}
