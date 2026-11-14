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
  const scope = { document: { addEventListener() {}, removeEventListener() {} }, performance: { now: () => 1000 }, AbortController, setInterval, clearInterval };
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
