import { registerTypeGUI, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";

/**
 * Colour tweak type. Value is a vec4 `[r,g,b,a]` in 0..1. The per-control GUI is
 * pure tweaks primitives — a swatch (`ColorInput`) plus four `NumberInput`s.
 * Clicking the swatch opens a single shared floating HSV picker (the only custom
 * DOM, created once below — not per widget).
 */

type RGBA = [number, number, number, number];
type Holder = { r: number; g: number; b: number; a: number };
type Prop = { value: unknown; default?: unknown };
const CHANNELS = ["r", "g", "b", "a"] as const;

/** A colour control descriptor. `rgba` is padded to a vec4 (alpha defaults 1). */
export function Color(rgba: number[]): TweakRegister {
  const v: RGBA = [rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0, rgba[3] ?? 1];
  return { type: "Color", defaultValue: v };
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Notified whenever a colour control changes a prop, with the prop itself.
 *
 * tweaks' own `onUserEdit` hook never sees a usable target for a colour: the
 * channel inputs are bound to this module's private `holder` object, and the
 * floating picker writes straight to `prop.value` without going through a
 * widget at all. Both are invisible to a host that identifies uniforms by
 * their namespace prop — which is how "this uniform was just edited by hand"
 * is decided, and therefore why colours could not be keyframed.
 */
let onColorEdit: ((prop: Prop) => void) | null = null;

/** Install the hook above. Called by the panel, which owns the prop→key map. */
export function setOnColorEdit(fn: (prop: Prop) => void): void {
  onColorEdit = fn;
}

function toRGBA(v: unknown): RGBA {
  return Array.isArray(v)
    ? [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1]
    : [0, 0, 0, 1];
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const mx = Math.max(r, g, b),
    d = mx - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (mx === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h * 360, mx ? d / mx : 0, mx];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = (((h % 360) + 360) % 360) / 60;
  const c = v * s,
    x = c * (1 - Math.abs((h % 2) - 1)),
    m = v - c;
  const t: [number, number, number] =
    h < 1 ? [c, x, 0]
    : h < 2 ? [x, c, 0]
    : h < 3 ? [0, c, x]
    : h < 4 ? [0, x, c]
    : h < 5 ? [x, 0, c]
    : [c, 0, x];
  return [t[0] + m, t[1] + m, t[2] + m];
}

const css = (r: number, g: number, b: number) =>
  `rgb(${(r * 255) | 0},${(g * 255) | 0},${(b * 255) | 0})`;

function onDrag(
  el: HTMLElement,
  fn: (x: number, y: number, w: number, h: number) => void,
): void {
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const move = (ev: PointerEvent) =>
      fn(ev.clientX - r.left, ev.clientY - r.top, r.width, r.height);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    move(e);
  });
}


const W = 180;
let pickerEl: HTMLElement | null = null;
let sv: HTMLCanvasElement, hueC: HTMLCanvasElement, alphaC: HTMLCanvasElement;
let svMk: HTMLElement, hueMk: HTMLElement, alphaMk: HTMLElement;
let current: Prop | null = null;
let hue = 0;
let sig = "";

function canvas(h: number): [HTMLCanvasElement, HTMLElement, HTMLElement] {
  const wrap = document.createElement("div");
  wrap.style.cssText = "position:relative;margin-top:4px";
  const c = document.createElement("canvas");
  c.width = W;
  c.height = h;
  c.style.cssText = "display:block;border-radius:3px";
  const mk = document.createElement("div");
  mk.style.cssText =
    "position:absolute;width:10px;height:10px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 2px #000;transform:translate(-50%,-50%);pointer-events:none";
  wrap.append(c, mk);
  return [c, wrap, mk];
}

function ensurePicker(): void {
  if (pickerEl) return;
  pickerEl = document.createElement("div");
  // z-index above the tweaks panel (it goes up to ~1e8), or the picker opens
  // behind the sidebar and looks like nothing happened.
  pickerEl.style.cssText =
    "position:fixed;z-index:2147483647;display:none;padding:6px;border-radius:4px;background:#222;box-shadow:0 4px 16px rgba(0,0,0,.5)";
  let wrap: HTMLElement;
  [sv, wrap, svMk] = canvas(110);
  pickerEl.appendChild(wrap);
  [hueC, wrap, hueMk] = canvas(12);
  pickerEl.appendChild(wrap);
  [alphaC, wrap, alphaMk] = canvas(12);
  pickerEl.appendChild(wrap);
  document.body.appendChild(pickerEl);

  const cur = () => toRGBA(current?.value ?? current?.default);
  const set = (rgba: RGBA) => {
    if (current) {
      current.value = rgba; // fresh array → tweaks dirty/save
      onColorEdit?.(current);
    }
    sig = "";
    render();
  };
  onDrag(sv, (x, y, w, h) => {
    const [r, g, b] = hsvToRgb(hue, clamp01(x / w), clamp01(1 - y / h));
    set([r, g, b, cur()[3]]);
  });
  onDrag(hueC, (x, _y, w) => {
    hue = clamp01(x / w) * 360;
    const [, s, v] = rgbToHsv(...(cur().slice(0, 3) as [number, number, number]));
    const [r, g, b] = hsvToRgb(hue, s, v);
    set([r, g, b, cur()[3]]);
  });
  onDrag(alphaC, (x, _y, w) => {
    const c = cur();
    set([c[0], c[1], c[2], clamp01(x / w)]);
  });

  // Click outside (and not on a swatch) closes the picker.
  document.addEventListener("pointerdown", (e) => {
    const t = e.target as HTMLElement;
    if (pickerEl!.style.display === "none") return;
    if (pickerEl!.contains(t) || t.closest("[data-cp]")) return;
    pickerEl!.style.display = "none";
    current = null;
  });
}

function drawSV(c: HTMLCanvasElement, h: number): void {
  const ctx = c.getContext("2d")!;
  const [r, g, b] = hsvToRgb(h, 1, 1);
  ctx.fillStyle = css(r, g, b);
  ctx.fillRect(0, 0, c.width, c.height);
  const gx = ctx.createLinearGradient(0, 0, c.width, 0);
  gx.addColorStop(0, "#fff");
  gx.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = gx;
  ctx.fillRect(0, 0, c.width, c.height);
  const gy = ctx.createLinearGradient(0, 0, 0, c.height);
  gy.addColorStop(0, "rgba(0,0,0,0)");
  gy.addColorStop(1, "#000");
  ctx.fillStyle = gy;
  ctx.fillRect(0, 0, c.width, c.height);
}

function drawHue(c: HTMLCanvasElement): void {
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, c.width, 0);
  for (let i = 0; i <= 6; i++) {
    const [r, gg, b] = hsvToRgb(i * 60, 1, 1);
    g.addColorStop(i / 6, css(r, gg, b));
  }
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
}

function drawAlpha(c: HTMLCanvasElement, rgb: number[]): void {
  const ctx = c.getContext("2d")!;
  for (let x = 0; x < c.width; x += 6) {
    ctx.fillStyle = (x / 6) % 2 ? "#bbb" : "#888";
    ctx.fillRect(x, 0, 6, c.height);
  }
  const g = ctx.createLinearGradient(0, 0, c.width, 0);
  const s = css(rgb[0], rgb[1], rgb[2]).slice(3);
  g.addColorStop(0, `rgba${s.slice(0, -1)},0)`);
  g.addColorStop(1, `rgba${s.slice(0, -1)},1)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
}

function render(): void {
  if (!current || !pickerEl || pickerEl.style.display === "none") return;
  const [r, g, b, a] = toRGBA(current.value ?? current.default);
  const key = `${r},${g},${b},${a}`;
  if (key === sig) return;
  sig = key;
  const [h, s, v] = rgbToHsv(r, g, b);
  if (s > 0.001 && v > 0.001) hue = h;
  drawSV(sv, hue);
  drawHue(hueC);
  drawAlpha(alphaC, [r, g, b]);
  svMk.style.left = `${s * W}px`;
  svMk.style.top = `${(1 - v) * 110}px`;
  hueMk.style.left = `${(hue / 360) * W}px`;
  hueMk.style.top = "6px";
  alphaMk.style.left = `${a * W}px`;
  alphaMk.style.top = "6px";
}

function openPicker(prop: Prop, anchor: HTMLElement): void {
  ensurePicker();
  if (current === prop && pickerEl!.style.display !== "none") {
    pickerEl!.style.display = "none";
    current = null;
    return;
  }
  current = prop;
  const r = anchor.getBoundingClientRect();
  pickerEl!.style.left = `${Math.min(r.left, innerWidth - W - 16)}px`;
  pickerEl!.style.top = `${r.bottom + 4}px`;
  pickerEl!.style.display = "block";
  sig = "";
  render();
}


const HOLDERS = new WeakMap<object, Holder>();
const LAST = new WeakMap<object, string>(); // last applied value signature
const IDS = new WeakMap<object, number>();
const PROPS = new Map<number, Prop>(); // id → prop, for the click delegate
let counter = 0;
let delegated = false;

/** One delegated listener: clicking a colour swatch opens the shared picker
 *  (and suppresses the native dialog). Fires after the DOM is live, unlike a
 *  querySelector inside the render callback. */
function delegate(): void {
  if (delegated) return;
  delegated = true;
  // The native colour dialog opens on the click; preventDefault on both
  // mousedown and click (capture) reliably suppresses it. Open ours on click.
  const handler = (e: Event) => {
    const t = e.target as HTMLElement;
    const sw = t.closest?.('input[type="color"]') as HTMLElement | null;
    const row = sw?.closest("[data-cp]") as HTMLElement | null;
    if (!sw || !row) return;
    e.preventDefault();
    if (e.type === "click") {
      const prop = PROPS.get(Number(row.dataset.cp));
      if (prop) openPicker(prop, sw);
    }
  };
  document.addEventListener("mousedown", handler, true);
  document.addEventListener("click", handler, true);
}

export function registerColorPicker(): void {
  delegate();
  registerTypeGUI("Color", (prop, labelKey) => {
    let id = IDS.get(prop);
    if (id === undefined) {
      IDS.set(prop, (id = ++counter));
      PROPS.set(id, prop);
    }
    let holder = HOLDERS.get(prop);
    if (!holder) HOLDERS.set(prop, (holder = { r: 0, g: 0, b: 0, a: 1 }));

    // Adopt the value into the holder only on an *external* change (picker,
    // preset) — otherwise a freshly typed number would be clobbered before the
    // NumberInput reads it.
    const ext = toRGBA(prop.value ?? prop.default);
    const extSig = ext.join(",");
    if (LAST.get(prop) !== extSig) {
      CHANNELS.forEach((k, i) => (holder![k] = ext[i]));
      LAST.set(prop, extSig);
    }

    GUI.BeginGroup(labelKey, `div.row[data-cp=${id}]`, prop);
    GUI.Label(labelKey);
    GUI.ColorInput(prop, labelKey); // the swatch (reads the vec4 array)
    let changed = false;
    for (const k of CHANNELS) {
      if (GUI.NumberInput(holder, k, 0, 1, 0.001)) changed = true;
    }
    GUI.EndGroup();

    if (changed) {
      const v = CHANNELS.map((k) => holder![k]); // fresh array → dirty/save
      prop.value = v;
      LAST.set(prop, v.join(","));
      onColorEdit?.(prop);
    }

    // Keep the open picker in sync when this prop's value changes elsewhere.
    if (current === prop) render();
    return changed;
  });
}
