import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const worker = await build({
  entryPoints: ["src/shaderlibrary/utils/audioDecodeWorker.ts"],
  bundle: true, write: false, format: "iife",
  plugins: [{ name: "audio-track", setup(build) {
    build.onResolve({ filter: /^mediabunny$/ }, () => ({ path: "track", namespace: "test" }));
    build.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: `
      export const ALL_FORMATS = [];
      export class BlobSource {}
      export class UrlSource {}
      export class AudioSampleSink {}
      export class Input { async getPrimaryAudioTrack() { return globalThis.track; } }
    ` }));
  } }],
});

for (const metadata of [267, null, 0, Infinity, NaN]) {
  test(`audio startup uses valid metadata and falls back for ${metadata}`, async () => {
    let scans = 0;
    let response;
    const scope = {
      Blob, console,
      track: {
        getNumberOfChannels: async () => 2,
        getSampleRate: async () => 48000,
        getDurationFromMetadata: async () => metadata,
        computeDuration: async () => { scans++; return 268; },
        canDecode: async () => true,
      },
      postMessage: message => { response = message; },
    };
    runInNewContext(worker.outputFiles[0].text, scope);
    await scope.onmessage({ data: { command: "open", id: 1, readerId: 1, url: "https://example.test/audio.mp3" } });
    assert.equal(response.error, undefined);
    assert.equal(response.value.duration, metadata === 267 ? 267 : 268);
    assert.equal(scans, metadata === 267 ? 0 : 1);
  });
}

const reader = await build({
  entryPoints: ["src/shaderlibrary/utils/audioReader.ts"],
  bundle: true, write: false, format: "iife", globalName: "readerModule",
  plugins: [{ name: "audio-decoder", setup(build) {
    build.onResolve({ filter: /audioDecoder$/ }, () => ({ path: "decoder", namespace: "test" }));
    build.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export const openAudioDecoder = () => globalThis.decoder;" }));
  } }],
});

test("looping analysis at time zero reads the beginning without fetching the tail", async () => {
  const blocks = [];
  class AudioBuffer {
    constructor({ sampleRate, numberOfChannels, length }) {
      Object.assign(this, { sampleRate, numberOfChannels, length });
      this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    }
    getChannelData(channel) { return this.channels[channel]; }
  }
  const scope = {
    AudioBuffer, DOMException,
    decoder: {
      ready: Promise.resolve({ duration: 267, rate: 48000, channels: 1, blockFrames: 24000 }),
      block: async index => { blocks.push(index); return [new Float32Array(24000).fill(0.5).buffer]; },
      close() {},
    },
  };
  runInNewContext(reader.outputFiles[0].text, scope);
  const audio = new scope.readerModule.AudioReader("https://example.test/audio.mp3", 48000);
  const window = await audio.window(0, true);
  assert.deepEqual(blocks, [0]);
  assert.equal(window.length, 1024);
  assert(window.getChannelData(0).subarray(0, 512).every(value => value === 0));
  assert(window.getChannelData(0).subarray(512).every(value => value === 0.5));
  const parts = await audio.chunks(266.999, 0.01, true);
  assert(parts.some(part => part.fadeOut));
  assert(parts.some(part => part.fadeIn));
  audio.dispose();
});
