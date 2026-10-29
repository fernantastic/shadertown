import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createInteraction, KEY_CODES, keyConstant } from "../src/shaderlibrary/Interaction.ts";

test("common shader constants match the keyboard and mouse input mapping", () => {
  const source = readFileSync(new URL("../src/shaderlibrary/includes/common.frag", import.meta.url), "utf8");
  const constants = new Map([...source.matchAll(/const int (\w+) = (\d+);/g)].map(match => [match[1], Number(match[2])]));
  assert.equal(constants.get("KEY_COUNT"), KEY_CODES.length);
  KEY_CODES.forEach((code, index) => assert.equal(constants.get(keyConstant(code)), index));
  assert.equal(constants.get("MOUSE_COUNT"), 5);
  ["LEFT", "MIDDLE", "RIGHT", "BACK", "FORWARD"].forEach((name, index) => assert.equal(constants.get(`MOUSE_${name}`), index));
  assert(source.includes(`uniform KeyboardAction u_keyboard[${KEY_CODES.length + 1}];`));
  assert(source.includes("uniform MouseAction u_mouseButtons[6];"));
  assert(source.includes("const int KEY_ANY = KEY_COUNT;"));
  assert(source.includes("const int MOUSE_ANY = MOUSE_COUNT;"));
});

function setup(t) {
  let now = 1000;
  const descriptors = Object.fromEntries(["window", "document", "performance"].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const canvas = Object.assign(new EventTarget(), {
    width: 400,
    height: 200,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    setPointerCapture() {},
  });
  for (const [name, value] of Object.entries({ window, document, performance: { now: () => now } })) Object.defineProperty(globalThis, name, { value, configurable: true });
  const input = createInteraction(canvas, KEY_CODES);
  const emit = (target, type, properties = {}) => target.dispatchEvent(Object.assign(new Event(type), properties));
  const key = (type, code, repeat = false) => emit(window, type, { code, repeat });
  const pointer = (target, type, buttons, properties = {}) => emit(target, type, { pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: 100, clientY: 150, buttons, ...properties });
  const frame = () => { input.beginFrame(); return new Map(input.frame.map(([name, values]) => [name, values.slice()])); };
  t.after(() => {
    input.destroy();
    for (const [name, descriptor] of Object.entries(descriptors)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  return { input, window, document, canvas, emit, key, pointer, frame, advance: ms => { now += ms; } };
}

test("timers use elapsed seconds, ignore repeat, and advance across transitions", t => {
  const { key, advance, frame } = setup(t);
  assert.deepEqual(frame().get("u_keyboard[0].timeSincePressed"), [-1]);
  assert.deepEqual(frame().get("u_keyboard[0].timeSinceReleased"), [-1]);
  key("keydown", "KeyA");
  advance(200);
  key("keydown", "KeyA", true);
  let values = frame();
  assert.deepEqual(values.get("u_keyboard[0].pressed"), [1]);
  assert.deepEqual(values.get("u_keyboard[0].timeSincePressed"), [0.2]);
  assert.deepEqual(values.get("u_keyboard[0].pressedThisFrame"), [1]);
  assert.deepEqual(frame().get("u_keyboard[0].pressedThisFrame"), [0]);
  advance(100);
  key("keyup", "KeyA");
  values = frame();
  assert.deepEqual(values.get("u_keyboard[0].releasedThisFrame"), [1]);
  assert.deepEqual(values.get("u_keyboard[0].timeSincePressed"), [0.3]);
  assert.deepEqual(values.get("u_keyboard[0].timeSinceReleased"), [0]);
  advance(500);
  assert.deepEqual(frame().get("u_keyboard[0].timeSincePressed"), [0.8]);
  assert.deepEqual(frame().get("u_keyboard[0].timeSinceReleased"), [0.5]);
  key("keydown", "KeyA");
  assert.deepEqual(frame().get("u_keyboard[0].timeSincePressed"), [0]);
  advance(100);
  assert.deepEqual(frame().get("u_keyboard[0].timeSinceReleased"), [0.6]);
});

test("between-frame taps retain both pulses for exactly one snapshot", t => {
  const { key, advance, frame } = setup(t);
  key("keydown", "KeyA");
  advance(5);
  key("keyup", "KeyA");
  let values = frame();
  assert.deepEqual(values.get("u_keyboard[0].pressed"), [0]);
  assert.deepEqual(values.get("u_keyboard[0].pressedThisFrame"), [1]);
  assert.deepEqual(values.get("u_keyboard[0].releasedThisFrame"), [1]);
  values = frame();
  assert.deepEqual(values.get("u_keyboard[0].pressedThisFrame"), [0]);
  assert.deepEqual(values.get("u_keyboard[0].releasedThisFrame"), [0]);
});

test("focus loss and hidden pages clear keys without release actions", t => {
  const { key, window, document, emit, frame } = setup(t);
  key("keydown", "KeyA");
  key("keydown", "KeyB");
  emit(window, "blur");
  let values = frame();
  assert.deepEqual(values.get("u_keyboard[0].pressed"), [0]);
  assert.deepEqual(values.get("u_keyboard[1].pressed"), [0]);
  assert.deepEqual(values.get("u_keyboard[0].pressedThisFrame"), [0]);
  assert.deepEqual(values.get("u_keyboard[0].releasedThisFrame"), [0]);
  key("keydown", "KeyA");
  document.hidden = true;
  emit(document, "visibilitychange");
  values = frame();
  assert.deepEqual(values.get("u_keyboard[0].pressed"), [0]);
  assert.deepEqual(values.get("u_keyboard[0].releasedThisFrame"), [0]);
});

test("all five mouse buttons have independent transitions and letterboxed coordinates", t => {
  const { pointer, canvas, window, frame } = setup(t);
  pointer(canvas, "pointerdown", 1);
  pointer(window, "pointermove", 31);
  let values = frame();
  for (let i = 0; i < 5; i++) {
    assert.deepEqual(values.get(`u_mouseButtons[${i}].pressed`), [1]);
    assert.deepEqual(values.get(`u_mouseButtons[${i}].pressPosition`), [0.25, 0.75]);
  }
  pointer(window, "pointermove", 30);
  values = frame();
  assert.deepEqual(values.get("u_mouseButtons[0].releasedThisFrame"), [1]);
  for (let i = 1; i < 5; i++) assert.deepEqual(values.get(`u_mouseButtons[${i}].pressed`), [1]);
  pointer(window, "pointerup", 0, { clientX: 500, clientY: 350 });
  values = frame();
  assert.deepEqual(values.get("u_mouseButtons[1].releasePosition"), [1.25, -0.25]);
  for (let i = 0; i < 5; i++) assert.deepEqual(values.get(`u_mouseButtons[${i}].pressed`), [0]);
});

test("primary touch owns left mouse and cancellation is distinct from release", t => {
  const { pointer, canvas, window, frame } = setup(t);
  pointer(canvas, "pointerdown", 1, { pointerType: "touch" });
  pointer(canvas, "pointerdown", 1, { pointerId: 2, pointerType: "touch", isPrimary: false });
  pointer(window, "pointerup", 0, { pointerId: 2, pointerType: "touch", isPrimary: false });
  assert.deepEqual(frame().get("u_mouseButtons[0].pressed"), [1]);
  pointer(canvas, "lostpointercapture", 0, { pointerType: "touch" });
  const values = frame();
  assert.deepEqual(values.get("u_mouseButtons[0].pressed"), [0]);
  assert.deepEqual(values.get("u_mouseButtons[0].cancelled"), [1]);
  assert.deepEqual(values.get("u_mouseButtons[0].releasedThisFrame"), [0]);
  assert.deepEqual(frame().get("u_mouseButtons[0].cancelled"), [0]);
});

test("reset clears retained state and destroy removes listeners", t => {
  const { input, key, frame } = setup(t);
  key("keydown", "KeyA");
  frame();
  input.reset();
  assert.deepEqual(frame().get("u_keyboard[0].pressed"), [0]);
  input.destroy();
  key("keydown", "KeyA");
  assert.deepEqual(frame().get("u_keyboard[0].pressed"), [0]);
  assert.equal(new Set(KEY_CODES.map(keyConstant)).size, KEY_CODES.length);
});


test("ANY key tracks latest event timers and pulses for overlapping keys", t => {
  const { key, advance, frame } = setup(t);
  const prefix = `u_keyboard[${KEY_CODES.length}]`;
  key("keydown", "KeyA");
  advance(200);
  let values = frame();
  assert.deepEqual(values.get(`${prefix}.pressed`), [1]);
  assert.deepEqual(values.get(`${prefix}.timeSincePressed`), [0.2]);
  key("keydown", "KeyB");
  values = frame();
  assert.deepEqual(values.get(`${prefix}.pressedThisFrame`), [1]);
  assert.deepEqual(values.get(`${prefix}.timeSincePressed`), [0]);
  advance(100);
  key("keyup", "KeyA");
  values = frame();
  assert.deepEqual(values.get(`${prefix}.releasedThisFrame`), [1]);
  assert.deepEqual(values.get(`${prefix}.pressed`), [1]);
  assert.deepEqual(values.get(`${prefix}.timeSincePressed`), [0.1]);
  assert.deepEqual(values.get(`${prefix}.timeSinceReleased`), [0]);
  advance(100);
  key("keyup", "KeyB");
  values = frame();
  assert.deepEqual(values.get(`${prefix}.pressed`), [0]);
  assert.deepEqual(values.get(`${prefix}.timeSincePressed`), [0.2]);
  advance(200);
  assert.deepEqual(frame().get(`${prefix}.timeSincePressed`), [0.4]);
  assert.deepEqual(frame().get(`${prefix}.timeSinceReleased`), [0.2]);
  key("keydown", "KeyA");
  key("keyup", "KeyA");
  values = frame();
  assert.deepEqual(values.get(`${prefix}.pressedThisFrame`), [1]);
  assert.deepEqual(values.get(`${prefix}.releasedThisFrame`), [1]);
  assert.deepEqual(frame().get(`${prefix}.releasedThisFrame`), [0]);
});

test("ANY mouse tracks button chords, latest positions, and cancellation", t => {
  const { pointer, canvas, window, frame, advance, emit } = setup(t);
  pointer(canvas, "pointerdown", 1);
  advance(100);
  pointer(window, "pointermove", 3, { clientX: 200 });
  let values = frame();
  assert.deepEqual(values.get("u_mouseButtons[5].pressed"), [1]);
  assert.deepEqual(values.get("u_mouseButtons[5].pressedThisFrame"), [1]);
  assert.deepEqual(values.get("u_mouseButtons[5].timeSincePressed"), [0]);
  assert.deepEqual(values.get("u_mouseButtons[5].timeSinceReleased"), [-1]);
  assert.deepEqual(values.get("u_mouseButtons[5].pressPosition"), [0.5, 0.75]);
  pointer(window, "pointermove", 2, { clientX: 300 });
  values = frame();
  assert.deepEqual(values.get("u_mouseButtons[5].pressed"), [1]);
  assert.deepEqual(values.get("u_mouseButtons[5].releasedThisFrame"), [1]);
  assert.deepEqual(values.get("u_mouseButtons[5].releasePosition"), [0.75, 0.75]);
  assert.deepEqual(values.get("u_mouseButtons[5].timeSinceReleased"), [0]);
  emit(window, "blur");
  values = frame();
  assert.deepEqual(values.get("u_mouseButtons[5].pressed"), [0]);
  assert.deepEqual(values.get("u_mouseButtons[5].releasedThisFrame"), [0]);
  assert.deepEqual(values.get("u_mouseButtons[5].cancelled"), [1]);
});
