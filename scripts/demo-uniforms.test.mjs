import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/shaderlibrary/demoUniforms.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
const { sampleDemoUniform, DemoUniforms } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const frame = (time, value, interpolation = "linear") => ({ id: String(time), time, value, interpolation });

test("uniform interpolation clamps, sorts, and honors exact keyframe values", () => {
  const frames = [frame(2, 1), frame(0, 0)];
  assert.equal(sampleDemoUniform(frames, -1), 0);
  assert.equal(sampleDemoUniform(frames, 1), 0.5);
  assert.equal(sampleDemoUniform(frames, 2), 1);
  assert.equal(sampleDemoUniform(frames, 10), 1);
  assert.equal(frames[0].time, 2);
  assert.equal(sampleDemoUniform([], 1), undefined);
});

test("each interpolation mode evaluates the outgoing segment", () => {
  for (const [mode, expected] of [["linear", 0.25], ["hold", 0], ["ease-in", 0.0625], ["ease-out", 0.4375], ["ease-in-out", 0.125]]) {
    assert.equal(sampleDemoUniform([frame(0, 0, mode), frame(2, 1)], 0.5), expected, mode);
  }
  assert.equal(sampleDemoUniform([frame(0, 0, "hold"), frame(2, 1)], 2), 1);
});

test("colors interpolate independently and discrete values hold", () => {
  const frames = [frame(0, [1, 0, 0, 1]), frame(2, [0, 0, 1, 1])];
  const sampled = sampleDemoUniform(frames, 1);
  assert.deepEqual(sampled, [0.5, 0, 0.5, 1]);
  sampled[0] = 100;
  assert.deepEqual(frames[0].value, [1, 0, 0, 1]);
  assert.equal(sampleDemoUniform([frame(0, false), frame(2, true)], 1), false);
});

test("repeated clips reset unanimated uniforms and do not record playback as edits", () => {
  const key = "Uniforms / u_amount";
  const group = { nameSpace: { [key]: { value: 0.2 } } };
  const parser = { metas: [{ folder: "Uniforms", name: "u_amount", components: 1, type: "float" }] };
  const uniforms = new DemoUniforms(group, parser);
  uniforms.apply({ keyframes: { [key]: [frame(0, 0), frame(2, 1)] } }, 1);
  assert.equal(group.nameSpace[key].value, 0.5);
  assert.deepEqual(uniforms.edits(), []);
  group.nameSpace[key].value = 0.8;
  assert.deepEqual(uniforms.edits(), [{ key, value: 0.8, baseline: 0.2 }]);
  assert.deepEqual(uniforms.edits(), []);
  uniforms.apply({}, 1);
  assert.equal(group.nameSpace[key].value, 0.2);
});

test("integer uniforms round interpolated values and runtime controls are excluded", () => {
  const group = { nameSpace: { "Uniforms / u_count": { value: 0 }, "Runtime / u_time": { value: 1 } } };
  const parser = { metas: [{ folder: "Uniforms", name: "u_count", type: "int", components: 1 }, { folder: "Runtime", name: "u_time", runtime: true, components: 1, type: "float" }] };
  const uniforms = new DemoUniforms(group, parser);
  uniforms.apply({ keyframes: { "Uniforms / u_count": [frame(0, 0), frame(2, 3)] } }, 1);
  assert.equal(group.nameSpace["Uniforms / u_count"].value, 2);
  group.nameSpace["Runtime / u_time"].value = 2;
  assert.deepEqual(uniforms.edits(), []);
});

test("pending keyframes require a user edit and reset when values are applied", () => {
  const key = "Uniforms / u_amount";
  const group = { nameSpace: { [key]: { value: 0 } } };
  const uniforms = new DemoUniforms(group, { metas: [{ folder: "Uniforms", name: "u_amount", type: "float", components: 1 }] });
  const item = { keyframes: { [key]: [frame(0, 0), frame(2, 1)] } };
  uniforms.apply(item, 0.01);
  assert.equal(uniforms.pending(item, 0, key), false);
  group.nameSpace[key].value = 0.8;
  assert.equal(uniforms.pending(item, 0, key), false);
  uniforms.edited(key);
  assert.equal(uniforms.pending(item, 0, key), true);
  group.nameSpace[key].value = 0;
  assert.equal(uniforms.pending(item, 0, key), false);
  group.nameSpace[key].value = 0.8;
  uniforms.apply(item, 2);
  assert.equal(uniforms.pending(item, 2, key), false);
});
