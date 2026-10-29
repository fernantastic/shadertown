export const KEY_CODES = [
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
  ...Array.from({ length: 10 }, (_, i) => `Digit${i}`),
  "Space", "Enter", "Escape", "Tab", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
  "ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight",
  "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash", "Semicolon", "Quote", "Comma", "Period", "Slash",
  "CapsLock", "NumLock", "ScrollLock", "PrintScreen", "Pause", "ContextMenu", "IntlBackslash", "IntlRo", "IntlYen",
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => `Numpad${i}`),
  "NumpadAdd", "NumpadSubtract", "NumpadMultiply", "NumpadDivide", "NumpadDecimal", "NumpadEnter", "NumpadEqual", "NumpadComma",
];

export function keyConstant(code: string): string {
  if (code.startsWith("Key")) return "KEY_" + code.slice(3);
  if (code.startsWith("Digit")) return "KEY_" + code.slice(5);
  return "KEY_" + code.replace(/([a-z])([A-Z0-9])/g, "$1_$2").toUpperCase();
}

export function createInteraction(canvas: HTMLCanvasElement, codes: string[]) {
  const empty = () => ({ held: 0, duration: 0, pressedThisFrame: 0, releasedThisFrame: 0, cancelled: 0, pressPosition: [0, 0], releasePosition: [0, 0], since: 0 });
  const keyboard = [...codes.map(empty), empty()];
  const mouse = Array.from({ length: 6 }, empty);
  const indexes = new Map(codes.map((code, i) => [code, i]));
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  canvas.addEventListener("contextmenu", event => event.preventDefault(), options);
  let pointerId: number | null = null;
  let position = [0.5, 0.5];
  const frame: Array<[string, number[]]> = [];
  for (const [name, states] of [["u_keyboard", keyboard], ["u_mouseButtons", mouse]] as const) {
    states.forEach((_, i) => {
      for (const field of ["held", "duration", "pressedThisFrame", "releasedThisFrame"]) frame.push([`${name}[${i}].${field}`, [0]]);
      if (name === "u_mouseButtons") {
        frame.push([`${name}[${i}].pressPosition`, [0, 0]], [`${name}[${i}].releasePosition`, [0, 0]], [`${name}[${i}].cancelled`, [0]]);
      }
    });
  }
  let revision = 0;
  const changeState = (state: ReturnType<typeof empty>, held: boolean, cancelled = false) => {
    if (Boolean(state.held) === held) return;
    const now = performance.now();
    state.held = Number(held);
    if (held) {
      state.since = now;
      state.duration = 0;
      state.pressedThisFrame = 1;
      state.pressPosition = position.slice();
    } else {
      state.duration = Math.max(0, (now - state.since) / 1000);
      if (cancelled) state.cancelled = 1;
      else {
        state.releasedThisFrame = 1;
        state.releasePosition = position.slice();
      }
    }
  };
  const change = (state: ReturnType<typeof empty>, held: boolean, cancelled = false) => {
    const group = keyboard.includes(state) ? keyboard : mouse;
    const any = group[group.length - 1];
    if (state === any || Boolean(state.held) === held) return;
    changeState(state, held, cancelled);
    changeState(any, group.some(entry => entry !== any && Boolean(entry.held)), cancelled);
    if (held) {
      any.pressedThisFrame = 1;
      any.pressPosition = position.slice();
    } else if (cancelled) {
      any.cancelled = 1;
    } else {
      any.releasedThisFrame = 1;
      any.releasePosition = position.slice();
    }
  };
  const cancel = () => {
    for (const state of [...keyboard, ...mouse]) {
      state.pressedThisFrame = 0;
      state.releasedThisFrame = 0;
      change(state, false, true);
    }
    pointerId = null;
  };
  const key = (event: KeyboardEvent, held: boolean) => {
    const index = indexes.get(event.code);
    if (index === undefined) return;
    if (held && event.repeat) return;
    change(keyboard[index], held);
    if (!held && (event.code === "MetaLeft" || event.code === "MetaRight")) {
      for (const state of keyboard) change(state, false, true);
    }
  };
  window.addEventListener("keydown", event => key(event, true), options);
  window.addEventListener("keyup", event => key(event, false), options);
  window.addEventListener("blur", cancel, options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) cancel(); }, options);
  const updatePosition = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    const aspect = canvas.width / Math.max(1, canvas.height);
    const wide = rect.width / Math.max(1, rect.height) > aspect;
    const width = Math.max(1, wide ? rect.height * aspect : rect.width);
    const height = Math.max(1, wide ? rect.height : rect.width / aspect);
    const left = rect.left + (rect.width - width) * 0.5;
    const top = rect.top + (rect.height - height) * 0.5;
    position = [(event.clientX - left) / width, 1 - (event.clientY - top) / height];
  };
  const buttons = (event: PointerEvent) => {
    const mask = event.buttons;
    [1, 4, 2, 8, 16].forEach((bit, i) => change(mouse[i], Boolean(mask & bit)));
  };
  canvas.addEventListener("pointerdown", event => {
    if (pointerId !== null && pointerId !== event.pointerId) return;
    if (event.pointerType !== "mouse" && !event.isPrimary) return;
    pointerId = event.pointerId;
    updatePosition(event);
    buttons(event);
    canvas.setPointerCapture(event.pointerId);
  }, options);
  window.addEventListener("pointermove", event => {
    if (pointerId === null && event.target === canvas && event.pointerType === "mouse" && !event.buttons) {
      updatePosition(event);
      return;
    }
    if (pointerId !== event.pointerId) return;
    updatePosition(event);
    buttons(event);
  }, options);
  window.addEventListener("pointerup", event => {
    if (pointerId !== event.pointerId) return;
    updatePosition(event);
    buttons(event);
    if (!event.buttons) pointerId = null;
  }, options);
  const cancelPointer = (event: PointerEvent) => {
    if (pointerId !== event.pointerId) return;
    for (const state of mouse) change(state, false, true);
    pointerId = null;
  };
  canvas.addEventListener("pointercancel", cancelPointer, options);
  canvas.addEventListener("lostpointercapture", cancelPointer, options);
  return {
    keyboard,
    mouse,
    get position() { return position; },
    get frame() { return frame; },
    get revision() { return revision; },
    beginFrame() {
      const now = performance.now();
      let cursor = 0;
      let changed = false;
      const write = (values: number | number[]) => {
        const target = frame[cursor++][1];
        if (typeof values === "number") {
          if (target[0] !== values) changed = true;
          target[0] = values;
        } else {
          values.forEach((value, i) => {
            if (target[i] !== value) changed = true;
            target[i] = value;
          });
        }
      };
      for (const [name, states] of [["u_keyboard", keyboard], ["u_mouseButtons", mouse]] as const) {
        for (const state of states) {
          if (state.held) state.duration = Math.max(0, (now - state.since) / 1000);
          for (const field of ["held", "duration", "pressedThisFrame", "releasedThisFrame"] as const) write(state[field]);
          if (name === "u_mouseButtons") {
            write(state.pressPosition);
            write(state.releasePosition);
            write(state.cancelled);
          }
          state.pressedThisFrame = state.releasedThisFrame = state.cancelled = 0;
        }
      }
      if (changed) revision++;
    },
    reset() {
      cancel();
      for (const state of [...keyboard, ...mouse]) Object.assign(state, empty());
      for (const [, values] of frame) values.fill(0);
      revision++;
    },
    destroy() { cancel(); controller.abort(); },
  };
}

export type Interaction = ReturnType<typeof createInteraction>;
