import type { TweakGroup, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import type { SerializedTimeline } from "./timeline/SnapshotTimeline";
import { hostProjects } from "../HostProjects";

// Inline from the deleted presetState.ts (only used in legacy preset conversion)
export interface PresetState {
  children?: PresetState[];
  label?: string;
  value?: unknown;
  binding?: { key: string; value: unknown };
  [key: string]: unknown;
}

export interface Preset {
  name: string;
  state: PresetState;
  camera?: Record<string, number | string>;
}

/**
 * Schema an experiment returns from `tweaks()`. A flat entry is one control;
 * a nested plain object becomes a collapsible folder of controls.
 */
export type TweakSchema = Record<
  string,
  TweakRegister | Record<string, TweakRegister>
>;

/**
 * A saved variation: variation-scoped state only — the look, not the rig (see
 * {@link TweakSource.scope}). `duration`/`t` for each timeline ride the
 * `sketch` uniforms above (single source of truth) — only the keyframe data
 * itself needs its own slot, since it's structured CPU data, not a uniform
 * (see plan §9b). Deliberately has no `passes`: passes are sketch-scoped and
 * live only in {@link TweaksFile.baseline}, untouched by variation switches.
 */
export type VariationSnapshot = {
  sketch?: Record<string, any>;
  timelines?: SerializedTimeline[];
};

/** The sketch-scoped baseline: values that apply once, for the whole sketch,
 *  regardless of which variation is selected. */
export type SketchBaseline = {
  duration?: number;
  fadeInOut?: boolean;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  downsample?: number;
  twoPass?: boolean;
  frameFeedback?: boolean;
  fixedResolution?: number | null;
  maxResolution?: number | null;
  sketch?: Record<string, any>;
  passes?: Record<string, any>;
  /**
   * Snapshot timelines that exist for this sketch without a matching
   * addSnapshotTimeline() call in its code — added from the sketch tab.
   *
   * Their *identity* lives here, in the baseline, rather than inside a
   * variation: switching variation should re-keyframe a timeline, never make
   * one appear or vanish. The keyframes themselves stay per-variation, where
   * they already were.
   */
  timelines?: TimelineDef[];
  /**
   * Aspect this sketch is framed at outside the capture tab, as width/height.
   * Absent or null means "whatever the canvas is" — the default, and what
   * every sketch did before this existed.
   */
  aspect?: number | null;
  /**
   * Value keys Randomize and Mutate skip, as flat `"Folder / leaf"` names.
   *
   * A flat list rather than a nested object like `sketch`/`passes`: these are
   * names, not values, so there is nothing to nest them *around*, and a list
   * diffs readably when two sketches are compared.
   */
  locked?: string[];
};

/** A timeline declared as data rather than in code. */
export type TimelineDef = {
  id: string;
  duration?: number;
  mode?: string;
  /** Whether this timeline drives the sketch. Absent means active. */
  active?: boolean;
  /** 0..1 contribution when blended with other timelines. Absent means 1. */
  weight?: number;
};

export type { SerializedTimeline };

/** Shape of the per-sketch `tweaks.json`, written automatically by Save. */
export type TweaksFile = {
  main: string;
  baseline: SketchBaseline;
  variations: Record<string, VariationSnapshot>;
};

export function mainVariationName(main: string | undefined, variations: Record<string, VariationSnapshot>): string | undefined {
  return main && Object.hasOwn(variations, main) ? main : Object.keys(variations)[0];
}

// Lazy-load tweaks.json files — only fetch when experiment is launched.
// Every experiment lives under some project's experiments folder: built-in
// ones are globbed here, the host app's are injected (see HostProjects.ts).
const tweaksFileLoaders: Record<string, () => Promise<TweaksFile>> = {
  ...import.meta.glob<TweaksFile>("../../projects/*/**/tweaks.json", {
    eager: false,
    import: "default",
  }),
  ...hostProjects().tweaks,
};

const tweaksFileCache = new Map<string, TweaksFile | null>();

export function setRuntimeTweaksFile(id: string, data: TweaksFile | null): void {
  if (data) tweaksFileCache.set(id, data);
  else tweaksFileCache.delete(id);
}

export async function tweaksFileFor(id: string): Promise<TweaksFile | null> {
  if (tweaksFileCache.has(id)) {
    return tweaksFileCache.get(id) ?? null;
  }

  for (const [path, loader] of Object.entries(tweaksFileLoaders)) {
    if (path.endsWith(`/${id}/tweaks.json`)) {
      const data = await loader();
      tweaksFileCache.set(id, data);
      return data;
    }
  }

  tweaksFileCache.set(id, null);
  return null;
}

export function isFolder(
  entry: TweakRegister | Record<string, TweakRegister>,
): entry is Record<string, TweakRegister> {
  return !!entry && typeof entry === "object" && !("type" in entry);
}

/** Convert a `#rrggbb` hex string to an RGBA float array `[r, g, b, 1]`. */
export function hexToRgba(hex: string): number[] {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
    1,
  ];
}

export function extractValues(
  state: PresetState | undefined,
): Record<string, number[] | string> {
  if (!state) return {};
  const out: Record<string, number[] | string> = {};
  const visit = (node: PresetState) => {
    let v: unknown;
    if ("value" in node) v = node.value;
    else if (
      node.binding &&
      typeof node.binding === "object" &&
      "value" in node.binding
    ) {
      v = node.binding.value;
    }
    if (
      typeof node.label === "string" &&
      node.label.startsWith("u_") &&
      v !== undefined
    ) {
      if (typeof v === "string") out[node.label] = v;
      else if (typeof v === "number") out[node.label] = [v];
      else if (v && typeof v === "object" && !Array.isArray(v)) {
        const o = v as Record<string, unknown>;
        const n = ["x", "y", "z", "w"]
          .filter((a) => typeof o[a] === "number")
          .map((a) => o[a] as number);
        if (n.length) out[node.label] = n;
      } else if (Array.isArray(v) && v.every((x) => typeof x === "number")) {
        out[node.label] = v as number[];
      }
    }
    if (Array.isArray(node.children)) for (const c of node.children) visit(c);
  };
  visit(state);
  return out;
}

/** Nest a flat snapshot for the JSON file: `{ "Folder / leaf": v }` becomes
 *  `{ Folder: { leaf: v } }`. Keys without a folder stay at the top level. */
export function nestFlat(flat: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k in flat) {
    const i = k.lastIndexOf(" / ");
    if (i === -1) {
      out[k] = flat[k];
    } else {
      (out[k.slice(0, i)] ??= {})[k.slice(i + 3)] = flat[k];
    }
  }
  return out;
}

/** Inverse of {@link nestFlat}. Passing an already-flat object is a no-op. */
export function flattenNested(nested: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const k in nested) {
    const v = nested[k];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const leaf in v) out[`${k} / ${leaf}`] = v[leaf];
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Merge schemas left-to-right, deep-merging shared folders. */
export function mergeSchemas(...sources: TweakSchema[]): TweakSchema {
  const out: TweakSchema = {};
  for (const schema of sources) {
    for (const name in schema) {
      const entry = schema[name];
      if (isFolder(entry) && isFolder(out[name])) {
        Object.assign(out[name] as object, entry);
      } else {
        out[name] = entry;
      }
    }
  }
  return out;
}

/**
 * Give ranged Float controls a fractional step. tweaks treats a missing/0 step
 * as 1 for sliders, so a bare `Float(d, min, max)` would snap to integers.
 */
export function withFloatStep(entry: TweakRegister): TweakRegister {
  const { type, n1: min, n2: max, n3: step } = entry;
  if (
    type === "Float" &&
    (step == null || step <= 0) &&
    typeof min === "number" &&
    typeof max === "number" &&
    isFinite(min) &&
    isFinite(max) &&
    max > min
  ) {
    entry.n3 = Math.pow(10, Math.floor(Math.log10(max - min || 1))) / 100;
  }
  return entry;
}

/** Flatten a schema's nested folders into a group. */
export function buildGroup(group: TweakGroup, schema: TweakSchema): string[] {
  const folders: string[] = [];
  for (const name in schema) {
    const entry = schema[name];
    if (isFolder(entry)) {
      folders.push(name);
      for (const key in entry) {
        group.add(`${name} / ${key}`, withFloatStep(entry[key]));
      }
    } else {
      group.add(name, withFloatStep(entry));
    }
  }
  return folders;
}

export function clearGroup(group: TweakGroup): void {
  const ns = group.nameSpace as Record<string, any>;
  for (const key of group.keys) delete ns[key];
  group.keys.length = 0;
  group.dirty = true;
}
