import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/shaderlibrary/demoWaveform.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
const { buildDemoWaveform, buildDemoWaveformFromReader, loadDemoWaveform, demoWaveformPath, waveformChunkIndexes } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const buffer = (...channels) => ({ duration: 1, length: channels[0].length, numberOfChannels: channels.length, getChannelData: index => channels[index] });

test("stereo channels combine into one peak envelope without phase cancellation", async () => {
  const waveform = await buildDemoWaveform(buffer(new Float32Array(1024).fill(0.25), new Float32Array(1024).fill(-0.75)));
  assert.ok(waveform.levels[0].every(peak => peak === 0.75));
  assert.equal(waveform.levels.at(-1)[0], 0.75);
});

test("processing yields asynchronously and bounds memory for long audio", async () => {
  let yielded = false;
  setTimeout(() => { yielded = true; }, 0);
  const samples = new Float32Array(2_000_000).fill(0.5);
  const waveform = await buildDemoWaveform({ ...buffer(samples), duration: 3600 });
  assert.ok(yielded);
  assert.ok(waveform.levels.reduce((sum, level) => sum + level.length, 0) <= 65550);
  assert.equal(waveform.levels.at(-1)[0], 0.5);
});

test("waveform drawing respects file duration, looping and the visible viewport", async () => {
  const waveform = await buildDemoWaveform(buffer(new Float32Array(1024).fill(0.5)));
  assert.equal(demoWaveformPath(waveform, 200, 300, 100, 0, 24, false), "");
  const looped = demoWaveformPath(waveform, 200, 300, 100, 0, 24, true);
  assert.ok(looped.startsWith("M200.0,"));
  assert.equal((looped.match(/M/g) ?? []).length, 50);
  assert.equal(demoWaveformPath({ ...waveform, duration: 0 }, 0, 300, 100, 0, 24, true), "");
});

test("waveforms cache concurrent loads and refresh keys trigger recomputation", async () => {
  let calls = 0;
  const load = async () => { calls++; return buffer(new Float32Array(512).fill(0.3)); };
  const [first, second] = await Promise.all([loadDemoWaveform("cached", load), loadDemoWaveform("cached", load)]);
  assert.equal(calls, 1);
  assert.equal(first, second);
  await loadDemoWaveform("refreshed", load);
  assert.equal(calls, 2);
});

test("failed or abandoned loads do not poison other tracks sharing the source", async () => {
  const failed = loadDemoWaveform("retry", async () => null);
  const retried = loadDemoWaveform("retry", async () => buffer(new Float32Array(256).fill(0.8)));
  assert.equal(await failed, null);
  assert.ok((await retried).levels.at(-1)[0] > 0.79);
});

test("silent audio produces no amplitude and invalid samples remain finite", async () => {
  const silent = await buildDemoWaveform(buffer(new Float32Array(512)));
  assert.equal(demoWaveformPath(silent, 0, 200, 100, 0, 24, true), "");
  const invalid = await buildDemoWaveform(buffer(Float32Array.from([NaN, Infinity, -Infinity, 2, -0.5])));
  assert.ok(invalid.levels[0].every(value => Number.isFinite(value) && value <= 1));
});


test("streamed waveform matches full-buffer peaks without full-file allocation", async () => {
  const rate = 8000;
  const samples = Float32Array.from({ length: rate * 3 + 71 }, (_, i) => Math.sin(i / 17) * (i < rate ? 0.2 : 0.8));
  const duration = samples.length / rate;
  const calls = [];
  const reader = {
    duration, nativeSampleRate: rate,
    async read(time, frames, loop, outputRate) {
      calls.push({ frames, loop, outputRate });
      const offset = Math.round(time * rate);
      return { numberOfChannels: 2, getChannelData: channel => channel ? samples.slice(offset, offset + frames).map(value => -value) : samples.slice(offset, offset + frames) };
    },
  };
  const streamed = await buildDemoWaveformFromReader(reader);
  const full = await buildDemoWaveform({ duration, length: samples.length, numberOfChannels: 1, getChannelData: () => samples });
  assert.deepEqual(streamed, full);
  assert.ok(calls.length === 4 && calls.every(call => call.frames <= rate && !call.loop && call.outputRate === rate));
});

test("extending the visible audio adds only intersecting chunks and wraps looped audio", () => {
  assert.deepEqual(waveformChunkIndexes(0, 8, 600, false), [0]);
  assert.deepEqual(waveformChunkIndexes(0, 17, 600, false), [0, 1, 2]);
  assert.deepEqual(waveformChunkIndexes(25, 35, 30, false), [3]);
  assert.deepEqual(waveformChunkIndexes(25, 35, 30, true), [3, 0]);
  assert.deepEqual(waveformChunkIndexes(32, 35, 30, false), []);
});

test("a visible waveform chunk reads only its source interval and leaves missing chunks blank", async () => {
  const calls = [];
  const reader = {
    duration: 600,
    nativeSampleRate: 1000,
    async read(time, frames) {
      calls.push([time, frames]);
      return buffer(new Float32Array(frames).fill(0.5));
    },
  };
  const chunk = await buildDemoWaveformFromReader(reader, 16, 18.25);
  assert.equal(chunk.duration, 2.25);
  assert.deepEqual(calls, [[16, 1000], [17, 1000], [18, 250]]);
  const waveform = { duration: 18.25, chunks: new Map([[2, chunk]]) };
  assert.equal(demoWaveformPath(waveform, 800, 1600, 100, 0, 24, false), "");
  assert.match(demoWaveformPath(waveform, 1600, 1700, 100, 0, 24, false), /^M1600\.0,/);
  assert.equal(demoWaveformPath(waveform, 1830, 1900, 100, 0, 24, false), "");
});
