import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/shaderlibrary/utils/audioTextures.ts"],
  bundle: true, write: false, format: "iife", globalName: "audio",
  plugins: [{ name: "analysis-fixtures", setup(build) {
    build.onResolve({ filter: /^\.\/textures$/ }, () => ({ path: "textures", namespace: "test" }));
    build.onResolve({ filter: /^\.\/audioReader$/ }, () => ({ path: "reader", namespace: "test" }));
    build.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export const setTextureUrlFailure = () => {}; export class AudioReader {}" }));
  } }],
});

function fixture() {
  const scope = { EventTarget, Event, window: new EventTarget(), document: { addEventListener() {}, removeEventListener() {} }, performance: { now: () => 1000 }, AbortController, setInterval, clearInterval };
  runInNewContext(bundle.outputFiles[0].text, scope);
  const runtime = scope.audio;
  const transport = new runtime.AudioTransport();
  const source = new runtime.AudioTextureSource("u_audio_test", "tone.wav", 0, runtime.audioSettings({ volume: 1, loop: false }), transport);
  source.enabled = true;
  source.context = { sampleRate: 48000, state: "suspended" };
  source.analyser = { minDecibels: -100, maxDecibels: -30 };
  source.windowTime = 0;
  source.windowLoop = false;
  source.audioWindow = { sample(time, loop, waveform, frequency, magnitudes) {
    for (let i = 0; i < waveform.length; i++) waveform[i] = 0.5 * Math.sin(2 * Math.PI * i * 8 / 1024);
    frequency.fill(160);
    magnitudes.fill(-56);
  } };
  return { runtime, source };
}

const close = (actual, expected) => assert(Math.abs(actual - expected) < 1e-6, `${actual} != ${expected}`);

test("volume and fade scale cached paused analysis while volumeRaw stays unfiltered", () => {
  const { source } = fixture();
  const original = Float32Array.from(source.update(0, false));
  source.settings = { ...source.settings, volume: 0.5 };
  source.setPlaybackGain(0.5);
  const quiet = Float32Array.from(source.update(0, false));
  for (const index of [1, 2, 3]) close(quiet[index], original[index] * 0.25);
  close(quiet[19], original[19]);
  for (const index of [0, 5, 6, 7]) assert(quiet[index] < original[index]);
  close(quiet[513 * 4] - 0.5, (original[513 * 4] - 0.5) * 0.25);
  const again = source.update(0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 19]) close(again[index], quiet[index]);
  source.setPlaybackGain(0);
  const silent = source.update(0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 9]) close(silent[index], 0);
  close(silent[19], original[19]);
  close(silent[513 * 4], 0.5);
  source.settings = { ...source.settings, volume: 1 };
  source.setPlaybackGain(1);
  const restored = source.update(0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 19]) close(restored[index], original[index]);
});

test("inactive audio clears both raw and gained levels", () => {
  const { source } = fixture();
  source.update(0, false);
  source.enabled = false;
  const pixels = source.update(0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 9, 10, 19]) close(pixels[index], 0);
});

test("combined audio mixes samples with each source gain and preserves raw RMS", () => {
  const { runtime, source: a } = fixture();
  const { source: b } = fixture();
  a.settings = { ...a.settings, volume: 0.5 };
  b.settings = { ...b.settings, volume: 0.25 };
  a.setPlaybackGain(0.5);
  b.setPlaybackGain(0.5);
  const aPixels = Float32Array.from(a.update(0, false));
  b.update(0, false);
  const mixed = new runtime.CombinedAudioTexture();
  const pixels = Float32Array.from(mixed.update([a, b], 0, false));
  close(pixels[1], aPixels[19] * 0.375);
  close(pixels[3], 0.5 * 0.375);
  close(pixels[19], aPixels[19] * 2);
  assert.equal(pixels[10], 1);
  for (const index of [11, 13, 14, 15, 17, 18]) close(pixels[index], 0);
  const repeated = mixed.update([a, b], 0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 19]) close(repeated[index], pixels[index]);
  a.setPlaybackGain(0);
  b.setPlaybackGain(0);
  a.update(0, false);
  b.update(0, false);
  const silent = mixed.update([a, b], 0, true);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 9]) close(silent[index], 0);
  close(silent[19], pixels[19]);
  const empty = mixed.update([], 0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 9, 10, 19]) close(empty[index], 0);
});

test("combined FFT includes both tones and cancels opposite waveforms", () => {
  const { runtime, source: a } = fixture();
  const { source: b } = fixture();
  a.update(0, false);
  b.update(0, false);
  for (let i = 0; i < b.waveform.length; i++) b.waveform[i] = 0.25 * Math.sin(2 * Math.PI * i * 32 / 1024);
  const mixed = new runtime.CombinedAudioTexture();
  const pixels = mixed.update([a, b], 0, false);
  assert(pixels[8 * 4] > pixels[20 * 4]);
  assert(pixels[32 * 4] > pixels[20 * 4]);
  close(pixels[1], Math.sqrt((0.5 ** 2 + 0.25 ** 2) / 2));
  for (let i = 0; i < b.waveform.length; i++) b.waveform[i] = -a.waveform[i];
  const cancelled = mixed.update([a, b], 0, false);
  for (const index of [0, 1, 2, 3, 5, 6, 7, 9, 19]) close(cancelled[index], 0);
  close(cancelled[513 * 4], 0.5);
  b.enabled = false;
  b.update(0, false);
  close(mixed.update([a, b], 0, false)[1], a.update(0, false)[1]);
});

const parserBundle = await build({
  entryPoints: ["src/shaderlibrary/UniformParser.ts"],
  bundle: true, write: false, format: "iife", globalName: "parser",
  plugins: [{ name: "parser-fixtures", setup(build) {
    build.onResolve({ filter: /tweaks\/tweaks\/tweaks$|utils\/tweakTypes$|utils\/textures$/ }, () => ({ path: "dependencies", namespace: "test" }));
    build.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: 'export const Float = () => {}; export const Int = () => {}; export const TweakRegister = {}; export const AudioTexture = () => {}; export const Color = () => {}; export const Texture = () => {}; export const DEFAULT_TEXTURE_KEY = "default"; export const WEBCAM_TEXTURE_KEY = "webcam";' }));
  } }],
});

test("combined sampler is reserved and excluded from tweak textures", async () => {
  const { readFile } = await import("node:fs/promises");
  const common = await readFile("src/shaderlibrary/includes/common.frag", "utf8");
  assert.match(common, /uniform sampler2D u_audio_all;/);
  const scope = {};
  runInNewContext(parserBundle.outputFiles[0].text, scope);
  const parser = new scope.parser.UniformParser(`${common}\nuniform sampler2D u_audio_one;\nuniform sampler2D u_audio_two;`);
  assert.deepEqual(Array.from(parser.textures, texture => texture.name), ["u_audio_one", "u_audio_two"]);
});

test("commented declarations never become tweak controls or audio sources", () => {
  const scope = {};
  runInNewContext(parserBundle.outputFiles[0].text, scope);
  const source = [
    "// uniform sampler2D u_audio_line;",
    "/*",
    "// folder Ignored",
    "uniform sampler2D u_audio_block;",
    "uniform float u_hidden;",
    "*/",
    "// folder Mix",
    "uniform highp sampler2D u_audio_track; // audio/track.wav",
    "uniform float u_gain; // 0.4 [0, 2]",
    "// endfolder",
  ].join("\n");
  const parser = new scope.parser.UniformParser(source);
  assert.deepEqual(Array.from(parser.textures, ({ name, folder, defaultKey }) => [name, folder, defaultKey]), [
    ["u_audio_track", "Mix", "audio/track.wav"],
  ]);
  assert.deepEqual(Array.from(parser.metas, ({ name, folder, defaultValue, min, max }) => [name, folder, defaultValue[0], min, max]), [
    ["u_gain", "Mix", 0.4, 0, 2],
  ]);
});

const exportBundle = await build({ entryPoints: ["src/exportPlayback.ts"], bundle: true, write: false, format: "iife", globalName: "playback" });

test("standalone player uploads combined audio on its own texture unit", () => {
  const { runtime, source } = fixture();
  source.update(0, false);
  const scope = { document: { fullscreenElement: null }, window: { addEventListener() {} }, performance: { now: () => 1000 } };
  runInNewContext(exportBundle.outputFiles[0].text, scope);
  const uploaded = [];
  const uniforms = new Map();
  let unit;
  const gl = {
    TEXTURE0: 100, createTexture: () => ({}), activeTexture: value => { unit = value; },
    bindTexture() {}, texParameteri() {}, pixelStorei() {}, texImage2D() {},
    texSubImage2D(...args) { uploaded.push({ unit, pixels: Float32Array.from(args.at(-1)) }); },
  };
  const player = scope.playback.createExportPlayback({ textures: { u_audio_one: {}, u_other: {} }, audioCount: 1 }, {
    audioRuntime: runtime,
    usesCombinedAudio: true,
    setupTimeControls: () => () => {},
    setupMasterVolume() {},
    setupKioskIdle() {},
    normalizeSketchPlayback: () => ({ duration: 120 }),
    sketchPlaybackFade: () => 1,
  }, gl, (name, value) => uniforms.set(name, value), { querySelector: () => ({}) });
  player.audio.set("u_audio_one", { source, texture: {}, unit: 0, name: "u_audio_one" });
  player.tick(1000);
  assert.equal(uniforms.get("u_audio_all"), 2);
  assert.equal(player.combined.unit, 2);
  const combined = uploaded.find(entry => entry.unit === 102);
  assert(combined);
  close(combined.pixels[1], source.update(0, false)[1]);
  for (const index of [11, 13, 14, 15]) close(combined.pixels[index], 0);
});

test("standalone player skips all combined work when the shader does not use it", () => {
  const { runtime } = fixture();
  const scope = { document: { fullscreenElement: null }, window: { addEventListener() {} }, performance: { now: () => 1000 } };
  runInNewContext(exportBundle.outputFiles[0].text, scope);
  const gl = new Proxy({}, { get() { assert.fail("unused combined audio must not access WebGL"); } });
  const player = scope.playback.createExportPlayback({ textures: {}, audioCount: 0 }, {
    audioRuntime: { ...runtime, CombinedAudioTexture: class { constructor() { assert.fail("unused combined mixer must not be created"); } } },
    usesCombinedAudio: false,
    setupTimeControls: () => () => {},
    setupMasterVolume() {},
    setupKioskIdle() {},
    normalizeSketchPlayback: () => ({ duration: 120 }),
    sketchPlaybackFade: () => 1,
  }, gl, () => assert.fail("unused combined sampler must not be bound"), { querySelector: () => ({}) });
  assert.equal(player.combined, null);
  player.tick(1000);
  player.tick(2000);
});


test("demo transports follow demo time while ordinary sketch transports keep the audio clock", () => {
  const { source } = fixture();
  const transport = source.transport;
  transport.context = { currentTime: 10, state: "suspended" };
  transport.duration = 20;
  transport.anchorTime = 2;
  transport.anchorClock = 10;
  transport.running = true;
  transport.requested = true;
  const seeks = [];
  transport.seek = time => { seeks.push(time); transport.running = false; transport.anchorTime = time; };
  close(transport.tick(5, true, 20), 2);
  assert.deepEqual(seeks, []);
  close(transport.tick(5, true, 20, true), 5);
  assert.deepEqual(seeks, [5]);
});
