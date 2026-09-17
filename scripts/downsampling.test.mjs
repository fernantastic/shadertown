import assert from "node:assert/strict";
import test from "node:test";
import { applyDownsampleToPassSettings, effectiveDownsample, readUserSettings, writeUserSettings } from "../src/shaderlibrary/downsampling.ts";

const storage = new Map();
globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.window = { matchMedia: (query) => ({ matches: query.includes("700px") && globalThis.mobile }) , dispatchEvent: () => {} };

test("defaults are desktop 0.7 and mobile 0.5", () => {
  globalThis.mobile = false;
  assert.equal(effectiveDownsample(null), 0.7);
  globalThis.mobile = true;
  assert.equal(effectiveDownsample(null), 0.5);
});

test("sketch metadata overrides the device default", () => {
  storage.clear();
  globalThis.mobile = false;
  assert.equal(effectiveDownsample(0.6), 0.6);
});

test("the lower enabled global or sketch value wins", () => {
  storage.clear();
  globalThis.mobile = false;
  writeUserSettings({ downsampleOverride: 0.4 });
  assert.equal(readUserSettings().downsampleOverride, 0.4);
  assert.equal(effectiveDownsample(0.8), 0.4);
  writeUserSettings({ downsampleOverride: 0.9 });
  assert.equal(effectiveDownsample(0.8), 0.8);
  writeUserSettings({ downsampleOverride: null });
  assert.equal(effectiveDownsample(0.8), 0.8);
});

test("final resolution applies the resolved value to every pass", () => {
  const passes = { main: { downsample: 1 }, second: { downsample: 1 }, geo: { downsample: 1 } };
  assert.equal(applyDownsampleToPassSettings(passes, 0.55), 0.55);
  assert.deepEqual(Object.values(passes).map((pass) => pass.downsample), [0.55, 0.55, 0.55]);
});
