import assert from "node:assert/strict";
import { test } from "node:test";
import { setupRangeTouch } from "../src/shaderlibrary/utils/rangeTouch.ts";

function setup({ min = "0", max = "100", initial = "50", direction = "ltr" } = {}) {
  const root = Object.assign(new EventTarget(), {
    defaultView: { getComputedStyle: () => ({ direction }) },
  });
  let captured;
  const input = Object.assign(new EventTarget(), {
    tagName: "INPUT", type: "range", min, max, value: initial,
    disabled: false, readOnly: false,
    getBoundingClientRect: () => ({ left: 10, width: 200 }),
    setPointerCapture: id => { captured = id; },
    hasPointerCapture: id => captured === id,
    releasePointerCapture: () => { captured = undefined; },
  });
  const values = [];
  let changes = 0;
  input.addEventListener("input", event => {
    assert.equal(event.bubbles, true);
    values.push(Number(input.value));
  });
  input.addEventListener("change", () => changes++);
  setupRangeTouch(root);
  const emit = (type, properties = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      pointerId: 1, pointerType: "touch", isPrimary: true, clientX: 110, ...properties,
    });
    Object.defineProperty(event, "target", { value: input });
    root.dispatchEvent(event);
    return event;
  };
  return { input, values, emit, changes: () => changes, captured: () => captured };
}

test("resolution touch drag updates continuously and clamps beyond the track", () => {
  const { input, values, emit, changes, captured } = setup({ min: "0.1", max: "1", initial: "0.55" });
  assert.equal(emit("pointerdown", { clientX: 10 }).defaultPrevented, true);
  assert.equal(captured(), 1);
  emit("pointermove", { clientX: 110 });
  emit("pointermove", { clientX: 310 });
  emit("pointerup");
  assert.deepEqual(values, [0.1, 0.55, 1]);
  assert.equal(changes(), 1);
  assert.equal(captured(), undefined);
  emit("pointermove", { clientX: 10 });
  assert.equal(input.value, "1");
});

test("time seek emits input before committing a change on release", () => {
  const { values, emit, changes } = setup({ max: "120", initial: "0" });
  emit("pointerdown", { clientX: 60 });
  emit("pointermove", { clientX: 160 });
  assert.deepEqual(values, [30, 90]);
  assert.equal(changes(), 0);
  emit("pointerup");
  assert.equal(changes(), 1);
});

for (const end of ["pointercancel", "lostpointercapture"]) {
  test(`${end} ends dragging and allows a new touch`, () => {
    const { input, emit, changes } = setup();
    emit("pointerdown", { clientX: 10 });
    emit(end);
    emit("pointermove", { clientX: 210 });
    assert.equal(input.value, "0");
    assert.equal(changes(), 1);
    emit("pointerdown", { pointerId: 2, clientX: 210 });
    emit("pointerup", { pointerId: 2 });
    assert.equal(input.value, "100");
    assert.equal(changes(), 2);
  });
}

test("mouse, pen, secondary touches, disabled and readonly controls remain native", () => {
  for (const properties of [{ pointerType: "mouse" }, { pointerType: "pen" }, { isPrimary: false }]) {
    const { emit, values } = setup();
    assert.equal(emit("pointerdown", { clientX: 10, ...properties }).defaultPrevented, false);
    assert.deepEqual(values, []);
  }
  for (const attribute of ["disabled", "readOnly"]) {
    const { input, emit, values } = setup();
    input[attribute] = true;
    assert.equal(emit("pointerdown", { clientX: 10 }).defaultPrevented, false);
    assert.deepEqual(values, []);
  }
});

test("other fingers cannot move or end an active drag", () => {
  const { input, emit, changes } = setup();
  emit("pointerdown", { clientX: 10 });
  emit("pointermove", { pointerId: 2, clientX: 210 });
  emit("pointerup", { pointerId: 2 });
  assert.equal(input.value, "0");
  assert.equal(changes(), 0);
  emit("pointermove", { clientX: 210 });
  emit("pointerup");
  assert.equal(input.value, "100");
  assert.equal(changes(), 1);
});

test("default bounds and right-to-left direction are supported", () => {
  const { input, emit } = setup({ min: "", max: "", direction: "rtl" });
  emit("pointerdown", { clientX: 10 });
  assert.equal(input.value, "100");
  emit("pointermove", { clientX: 210 });
  assert.equal(input.value, "0");
});
