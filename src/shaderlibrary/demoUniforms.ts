import type { DemoInterpolation, DemoItem, DemoKeyframe, DemoUniformValue } from "../online";
import type { TweakGroup } from "./thirdparty/tweaks/tweaks/tweaks";
import type { UniformParser } from "./UniformParser";

export interface DemoUniformControls {
  randomize(mutate: boolean): void;
  autoAdd: boolean;
  editable(): boolean;
  active(key: string): boolean;
  animated(key: string): boolean;
  pending(key: string): boolean;
  edited(key: string): void;
  toggle(key: string): void;
  add(key: string): void;
}

export const demoUniformControls = new WeakMap<TweakGroup, DemoUniformControls>();

const keyframeKeys = new WeakMap<TweakGroup, ReadonlySet<string>>();

export function demoKeyframeKeys(group: TweakGroup): ReadonlySet<string> | undefined {
  return keyframeKeys.get(group) ?? keyframeKeys.get(Object.getPrototypeOf(group));
}

export function demoInterpolation(interpolation: DemoInterpolation, t: number): number {
  if (interpolation === "hold") return t < 1 ? 0 : 1;
  if (interpolation === "ease-in") return t * t;
  if (interpolation === "ease-out") return 1 - (1 - t) ** 2;
  if (interpolation === "ease-in-out") return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
  if (interpolation === "linear-with-easing") {
    if (t < 0.05) return t * t / 0.095;
    if (t > 0.95) return 1 - (1 - t) ** 2 / 0.095;
    return (t - 0.025) / 0.95;
  }
  return t;
}

export function sampleDemoUniform(frames: DemoKeyframe[], time: number): DemoUniformValue | undefined {
  if (!frames.length) return undefined;
  const exact = frames.find(frame => Math.abs(frame.time - time) < 0.0005);
  if (exact) return structuredClone(exact.value);
  const sorted = [...frames].sort((a, b) => a.time - b.time);
  let left = sorted[0];
  if (time <= left.time) return structuredClone(left.value);
  for (const right of sorted.slice(1)) {
    if (time >= right.time) { left = right; continue; }
    let t = (time - left.time) / (right.time - left.time);
    if (left.interpolation === "hold") return structuredClone(left.value);
    t = demoInterpolation(left.interpolation, t);
    if (typeof left.value === "number" && typeof right.value === "number") return left.value + (right.value - left.value) * t;
    if (Array.isArray(left.value) && Array.isArray(right.value) && left.value.length === right.value.length) {
      const end = right.value;
      return left.value.map((value, i) => value + (end[i] - value) * t);
    }
    return structuredClone(left.value);
  }
  return structuredClone(left.value);
}

export interface DemoUniformEdit {
  key: string;
  value: DemoUniformValue;
  baseline: DemoUniformValue;
}

export class DemoUniforms {
  private readonly baseline = new Map<string, DemoUniformValue>();
  private readonly last = new Map<string, DemoUniformValue>();
  private readonly integers = new Set<string>();
  private readonly userEdited = new Set<string>();

  constructor(private readonly group: TweakGroup, parser: UniformParser) {
    for (const meta of parser.metas) {
      if (meta.runtime) continue;
      const base = `${meta.folder} / ${meta.name}`;
      const keys = meta.components > 1 && !meta.isColor ? ["x", "y", "z", "w"].slice(0, meta.components).map(axis => `${base}.${axis}`) : [base];
      for (const key of keys) {
        const prop = group.nameSpace[key];
        if (!prop || !this.supported(prop.value)) continue;
        this.baseline.set(key, structuredClone(prop.value));
        this.last.set(key, structuredClone(prop.value));
        if (/^(int|ivec|uint|uvec)/.test(meta.type)) this.integers.add(key);
      }
    }
    keyframeKeys.set(group, new Set(this.baseline.keys()));
  }

  private supported(value: unknown): value is DemoUniformValue {
    return typeof value === "boolean" || typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.every(v => typeof v === "number" && Number.isFinite(v)));
  }

  edits(): DemoUniformEdit[] {
    const edits: DemoUniformEdit[] = [];
    for (const [key, baseline] of this.baseline) {
      const value = this.group.nameSpace[key]?.value;
      if (this.supported(value) && JSON.stringify(value) !== JSON.stringify(this.last.get(key))) {
        edits.push({ key, value: structuredClone(value), baseline: structuredClone(baseline) });
        this.last.set(key, structuredClone(value));
      }
    }
    return edits;
  }

  private valueAt(item: DemoItem | undefined, time: number, key: string): DemoUniformValue | undefined {
    let value = sampleDemoUniform(item?.keyframes?.[key] ?? [], time) ?? structuredClone(item?.uniforms?.[key] ?? this.baseline.get(key));
    if (this.integers.has(key)) value = Array.isArray(value) ? value.map(Math.round) : typeof value === "number" ? Math.round(value) : value;
    return value;
  }

  pending(item: DemoItem | undefined, time: number, key: string): boolean {
    const frames = item?.keyframes?.[key] ?? [];
    const equal = (a: unknown, b: unknown): boolean => {
      if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
      if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, index) => equal(value, b[index]));
      return a === b;
    };
    return this.userEdited.has(key) && !!frames.length && !equal(this.group.nameSpace[key]?.value, this.valueAt(item, time, key));
  }

  edited(key: string): void {
    if (this.baseline.has(key)) this.userEdited.add(key);
  }

  previewEdits(): DemoUniformEdit[] {
    return [...this.userEdited].map(key => ({
      key,
      value: structuredClone(this.group.nameSpace[key].value) as DemoUniformValue,
      baseline: structuredClone(this.baseline.get(key)!),
    }));
  }

  restorePreview(edits: DemoUniformEdit[]): void {
    for (const edit of edits) {
      if (!this.baseline.has(edit.key)) continue;
      this.group.nameSpace[edit.key].value = structuredClone(edit.value);
      this.last.set(edit.key, structuredClone(edit.value));
      this.userEdited.add(edit.key);
    }
  }

  apply(item: DemoItem | undefined, time: number): void {
    this.userEdited.clear();
    for (const key of this.baseline.keys()) {
      const value = this.valueAt(item, time, key)!;
      this.group.nameSpace[key].value = structuredClone(value);
      this.last.set(key, structuredClone(value));
    }
  }
}
