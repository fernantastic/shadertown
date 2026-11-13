import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import ts from "typescript";

const source = await readFile(new URL("../src/shaderlibrary/demoEditing.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } });
const { DemoEditing, demoDraft } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);
const fixture = () => ({ title: "Demo", note: "", category: "", visibility: "private", editableBy: "only_me", sectionId: null, className: "", defaultDuration: 4, items: [{ id: "clip", sketchId: "sketch", duration: null }] });

test("every persisted edit is dirty and reverting its value is clean", () => {
  const demo = fixture();
  const state = new DemoEditing(demo);
  for (const [key, value] of Object.entries({ title: "Changed", note: "Changed", category: "Category", visibility: "class", editableBy: "everyone", sectionId: "section", className: "class", defaultDuration: 5, fadeInDuration: 1, fadeOutDuration: 1, items: [] })) {
    const original = demo[key];
    demo[key] = value;
    assert.equal(state.dirty(demo), true, key);
    demo[key] = original;
    assert.equal(state.dirty(demo), false, key);
  }
});

test("keyframe values and interpolation participate in dirty state", () => {
  const demo = fixture();
  const frame = { id: "key", time: 1, value: [0, 1, 0], interpolation: "linear" };
  demo.items[0].keyframes = { color: [frame] };
  const state = new DemoEditing(demo);
  frame.value[0] = 1;
  assert.equal(state.dirty(demo), true);
  frame.value[0] = 0;
  assert.equal(state.dirty(demo), false);
  frame.interpolation = "hold";
  assert.equal(state.dirty(demo), true);
  frame.interpolation = "linear";
  assert.equal(state.dirty(demo), false);
});

test("empty animation channels do not dirty an otherwise unchanged demo", () => {
  const demo = fixture();
  const state = new DemoEditing(demo);
  demo.items[0].keyframes = { amount: [] };
  assert.equal(state.dirty(demo), false);
  demo.updatedAt = "later";
  assert.equal(state.dirty(demo), false);
});

test("an in-flight save advances only the saved baseline and preserves newer edits", () => {
  const demo = fixture();
  const state = new DemoEditing(demo);
  demo.title = "Submitted";
  const submitted = demoDraft(demo);
  demo.title = "Newer";
  state.accept(submitted, submitted);
  assert.equal(state.dirty(demo), true);
  assert.equal(state.matches(demo, submitted), false);
  demo.title = "Submitted";
  assert.equal(state.dirty(demo), false);
});

test("reverting to the old baseline during a save remains dirty after the server advances", () => {
  const demo = fixture();
  const state = new DemoEditing(demo);
  const submitted = { ...demoDraft(demo), title: "Submitted" };
  state.accept(submitted, submitted);
  assert.equal(state.dirty(demo), true);
});

test("a lossy response cannot acknowledge keyframes or clear the draft", () => {
  const demo = fixture();
  const state = new DemoEditing(demo);
  demo.items[0].keyframes = { amount: [{ id: "key", time: 1, value: 0.8, interpolation: "linear" }] };
  const submitted = demoDraft(demo);
  const response = demoDraft(demo);
  delete response.items[0].keyframes;
  assert.throws(() => state.accept(submitted, response), /did not preserve/);
  assert.equal(state.dirty(demo), true);
  assert.deepEqual(demoDraft(demo), submitted);
});

test("a save snapshot is detached from subsequent edits", () => {
  const demo = fixture();
  demo.items[0].keyframes = { amount: [{ id: "key", time: 1, value: [0.8, 0.5], interpolation: "linear" }] };
  const submitted = demoDraft(demo);
  demo.items[0].keyframes.amount[0].value[0] = 1;
  assert.equal(submitted.items[0].keyframes.amount[0].value[0], 0.8);
});
