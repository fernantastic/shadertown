import { Float, Int, TweakRegister } from "./thirdparty/tweaks/tweaks/tweaks";
import type { TweakSchema } from "./tweaking/Tweaking";
import { AudioTexture, Color, Texture } from "./utils/tweakTypes";
import { DEFAULT_TEXTURE_KEY, WEBCAM_TEXTURE_KEY } from "./utils/textures";

/** Numeric uniform types the parser turns into tweak controls. */
export type UniformType = "float" | "int" | "vec2" | "vec3" | "vec4";

export interface DebugFunctionInfo {
  name: string;
  signature: string;
}

export interface UniformMeta {
  name: string;
  type: UniformType;
  /** Number of scalar components (1 for float/int, 2–4 for vecN). */
  components: number;
  defaultValue: number[];
  min: number;
  max: number;
  /** Folder the uniform renders under (never empty — see DEFAULT_FOLDER). */
  folder: string;
  /** vec3 whose name contains "col" — rendered as a colour picker. */
  isColor: boolean;
  /** Whether the declaration carried a `// default` / `[min,max]` comment. Lets
   *  consumers tell a deliberate control from a bare (engine/shared) uniform. */
  annotated?: boolean;
  /** For `no-edit` uniforms only: marked `plot` for the debug overlay. */
  plot?: boolean;
  /** Runtime uniform: lives in the group (single source of truth) and is pushed
   *  to every target, but hidden from the panel and excluded from presets. */
  runtime?: boolean;
}

/** A uniform added at runtime via {@link Experiment.addUniform} / {@link UniformParser.addUniform}. */
export interface UniformSpec {
  name: string;
  /** Defaults to "float". */
  type?: UniformType;
  /** Defaults to the "Uniforms" folder. */
  folder?: string;
  /** Scalar (filled across all components) or per-component array. */
  default?: number | number[];
  min?: number;
  max?: number;
  /** Render as a colour picker. Defaults to the name-based `col` heuristic. */
  isColor?: boolean;
  /** Runtime uniform (per-frame value, not a panel control or preset). */
  runtime?: boolean;
}

export interface TextureMeta {
  name: string;
  folder: string;
  /** Default texture key, from a `// path/to/tex.png` comment (else allKeys[0]). */
  defaultKey?: string;
}

const AXES = ["x", "y", "z", "w"];

/** Cached tweak-group keys for a uniform meta (see {@link uniformKeys}). */
interface UniformKeys {
  /** Group key for the scalar/colour value: `folder / name`. */
  base: string;
  /** For non-colour vecN, the per-component keys `folder / name.{x,y,z,w}`. */
  axes: string[];
}

const KEY_CACHE = new WeakMap<UniformMeta, UniformKeys>();

/**
 * The tweak-group key(s) for a uniform, computed once and cached per meta. The
 * per-frame apply paths ({@link ShaderCanvas.applyTweaks},
 * {@link Tweakable.applyUniforms}) call this instead of rebuilding
 * `folder / name` (and `.x/.y/.z/.w`) strings every frame. `folder`/`name` are
 * fixed once a meta is parsed, so the keys never go stale.
 */
export function uniformKeys(m: UniformMeta): UniformKeys {
  let keys = KEY_CACHE.get(m);
  if (keys) return keys;
  const base = `${m.folder} / ${m.name}`;
  const axes: string[] = [];
  if (m.components > 1 && !m.isColor) {
    for (let i = 0; i < m.components; i++) axes.push(`${base}.${AXES[i]}`);
  }
  keys = { base, axes };
  KEY_CACHE.set(m, keys);
  return keys;
}

/**
 * Whether a tweak group actually holds this uniform yet.
 *
 * The parser and the group are both rebuilt from the shader source, but not at
 * the same moment: the parser re-reads it as soon as it compiles, while the
 * group is re-registered from {@link UniformParser.schema} a beat later. In
 * between — every recompile, and continuously while the code editor's scrubber
 * is compiling preview sources — `metas` can name a uniform the group has never
 * been given. Reading one goes through the group's `get()`, which dereferences
 * a `nameSpace` entry that isn't there and throws.
 *
 * A vecN registers one entry per component and none for the vector itself, so
 * its base key is never present; probe its first axis instead.
 */
export function groupHasUniform(
  group: { nameSpace: Record<string, unknown> },
  m: UniformMeta,
): boolean {
  const { base, axes } = uniformKeys(m);
  const probe = m.isColor || m.components === 1 ? base : axes[0];
  return group.nameSpace[probe] !== undefined;
}

/**
 * Built-in uniforms driven by the engine, never exposed as controls.
 *
 * Ordered rather than sorted: this is also the order the Debug tab lists them
 * in, and the related ones (mouse with its button, each finger next to its
 * drag) read better together than alphabetically.
 */
export const BUILTIN_UNIFORMS = [
  "u_time",
  "u_duration",
  "u_resolution",
  "u_aspect",
  "u_pixelScale",
  "u_mouse",
  "u_mouseButton",
  "u_keyboard",
  "u_mouseButtons",
  "u_drag",
  "u_scroll",
  "u_zoom_towards_mouse",
  "u_cameraOffset",
  "u_sky1",
  "u_previous_frame",
  "u_audio_all",
] as const;

const BUILTINS = new Set<string>(BUILTIN_UNIFORMS);

function componentCount(type: UniformType): number {
  return type === "vec2" ? 2 : type === "vec3" ? 3 : type === "vec4" ? 4 : 1;
}

function isColorUniform(name: string, type: UniformType): boolean {
  return (
    (type === "vec3" || type === "vec4") && name.toLowerCase().includes("col")
  );
}

/**
 * Parses a shader's `uniform` declarations into {@link UniformMeta} /
 * {@link TextureMeta} and turns them into a folder-nested {@link TweakSchema}.
 * Parsing only — applying values to the shader is {@link ShaderCanvas.applyTweaks},
 * which reads the tweak group (the single source of truth) using this metadata.
 *
 * Range/default/folder authoring stays in the shader source:
 *   `uniform float u_x;   // 0.7 [0, 2]`
 *   `uniform vec3 u_pos;  // (1, 1, 1) [-10, 10]`  inside `// folder name` … `// endfolder`
 */
export class UniformParser {
  /** Folder for uniforms declared outside any `// folder` marker. */
  static readonly DEFAULT_FOLDER = "Uniforms";
  /** Folder runtime uniforms default to — never rendered (kept out of the panel
   *  schema), so their group keys stay hidden. */
  static readonly RUNTIME_FOLDER = "Runtime";

  readonly metas: UniformMeta[] = [];
  readonly textures: TextureMeta[] = [];
  readonly dynamic: UniformMeta[] = []; // Uniforms marked //noedit (shader-driven, debug-only)
  readonly debugFunctions: DebugFunctionInfo[] = []; // Functions marked // debug

  constructor(source: string) {
    this.parse(source);
  }

  /**
   * Add a uniform programmatically, exactly as if it had been parsed from a
   * shader `uniform` declaration. Called by core from an experiment's queued
   * {@link Experiment.addUniform} specs before {@link schema} is built, so the
   * uniform shows up in the panel, is pushed to the shader by
   * {@link ShaderCanvas.applyTweaks}, forwarded to tweakables by
   * {@link Experiment.syncUniforms}, and readable from the tweak group — with a
   * single declaration in the sketch. No-op if a uniform of that name already
   * exists (a real shader declaration wins).
   */
  addUniform(spec: UniformSpec): void {
    if (this.metas.some((m) => m.name === spec.name)) return;
    const type = spec.type ?? "float";
    const components = componentCount(type);
    const def = Array.isArray(spec.default)
      ? spec.default.slice(0, components)
      : Array(components).fill(spec.default ?? 0);
    while (def.length < components) def.push(0);
    this.metas.push({
      name: spec.name,
      type,
      components,
      defaultValue: def,
      min: spec.min ?? 0,
      max: spec.max ?? 1,
      folder:
        spec.folder ??
        (spec.runtime
          ? UniformParser.RUNTIME_FOLDER
          : UniformParser.DEFAULT_FOLDER),
      isColor: spec.isColor ?? isColorUniform(spec.name, type),
      runtime: spec.runtime,
    });
  }

  /** Runtime uniforms (added via {@link Experiment.addUniform*} with `runtime`):
   *  in the group and pushed everywhere, but not panel/preset state. */
  runtimeMetas(): UniformMeta[] {
    return this.metas.filter((m) => m.runtime);
  }

  private isColorPicker(m: UniformMeta): boolean {
    return m.isColor && (m.components === 3 || m.components === 4);
  }

  /** Build the nested schema an experiment returns from `tweaks()`. */
  schema(): TweakSchema {
    const out: TweakSchema = {};
    const folderOf = (name: string) =>
      (out[name] ??= {}) as Record<string, TweakRegister>;

    for (const m of this.metas) {
      if (m.runtime) continue; // in the group + pushed, but not a panel control
      const folder = folderOf(m.folder);
      if (this.isColorPicker(m)) {
        // vec3 colour → vec4 with alpha 1; vec4 colour keeps its alpha.
        folder[m.name] = Color(m.defaultValue);
      } else if (m.components === 1) {
        folder[m.name] =
          m.type === "int"
            ? Int(m.defaultValue[0], m.min, m.max)
            : Float(m.defaultValue[0], m.min, m.max);
      } else {
        // vecN → N sliders, one per component.
        for (let i = 0; i < m.components; i++) {
          folder[`${m.name}.${AXES[i]}`] = Float(
            m.defaultValue[i] ?? 0,
            m.min,
            m.max,
          );
        }
      }
    }

    for (const t of this.textures) {
      folderOf(t.folder)[t.name] = t.name.startsWith("u_audio_")
        ? AudioTexture(t.defaultKey ?? "")
        : Texture(t.defaultKey ?? DEFAULT_TEXTURE_KEY);
    }
    return out;
  }


  private folderMarkers: Array<{ index: number; label: string | null }> = [];

  private parse(source: string): void {
    this.parseFolderMarkers(source);

    const regex =
      /uniform\s+(float|int|vec[234])\s+(\w+)\s*;\s*(?:\/\/\s*\(?([\d.,\s-]+)?\)?\s*(?:\[([\d.-]+)\s*,\s*([\d.-]+)\s*\])?)?/gm;

    let match: RegExpExecArray | null;
    while ((match = regex.exec(source)) !== null) {
      const type = match[1] as UniformType;
      const name = match[2];
      if (BUILTINS.has(name)) continue;

      const lineEnd = source.indexOf("\n", match.index);
      const lineRest = source.slice(
        match.index + match[0].length,
        lineEnd >= 0 ? lineEnd : undefined,
      );
      const isDynamic =
        match[0].includes("no-edit") ||
        match[0].includes("noedit") ||
        lineRest.includes("no-edit");

      const numComps = componentCount(type);
      const min = match[4] !== undefined ? parseFloat(match[4]) : 0;
      const max = match[5] !== undefined ? parseFloat(match[5]) : 1;
      const annotated = match[3] !== undefined || match[4] !== undefined;

      let defaultValue: number[];
      if (match[3]) {
        const parts = match[3].split(",").map((s) => parseFloat(s.trim()));
        defaultValue =
          parts.length >= numComps
            ? parts.slice(0, numComps)
            : Array(numComps).fill(parts[0] ?? 0);
      } else {
        defaultValue = Array(numComps).fill(0);
      }

      const meta: UniformMeta = {
        name,
        type,
        components: numComps,
        defaultValue,
        min,
        max,
        folder: this.charToFolder(match.index) ?? UniformParser.DEFAULT_FOLDER,
        isColor: isColorUniform(name, type),
        annotated,
      };

      // `no-edit` uniforms are shader/host-driven: kept out of the panel but
      // still surfaced (with their parsed default) so consumers like
      // ParticleSystem can bind a wrapper. `plot` also flags them for debug.
      if (isDynamic) {
        this.dynamic.push({ ...meta, plot: lineRest.includes("plot") });
        continue;
      }
      this.metas.push(meta);
    }

    this.parseDebugFunctions(source);
    this.parseTextures(source);
  }

  private parseDebugFunctions(source: string): void {
    const regex = /(\w+\s+\w+\s*\([^)]*\))\s*\/\/\s*debug\s*(?:[\r\n{])/gm;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(source)) !== null) {
      const name = m[1].match(/\w+(?=\s*\()/)?.[0] ?? "";
      if (name && !this.debugFunctions.some((f) => f.name === name)) {
        this.debugFunctions.push({ name, signature: m[1] });
      }
    }
  }

  private parseTextures(source: string): void {
    const regex = /uniform\s+sampler2D\s+(\w+)\s*;/gm;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(source)) !== null) {
      const name = match[1];
      if (BUILTINS.has(name) || name.startsWith("u_pass_")) continue;
      const lineEnd = source.indexOf("\n", match.index);
      const lineRest = source.slice(match.index + match[0].length, lineEnd);
      if (lineRest.includes("no-edit") || lineRest.includes("noedit")) continue;
      // Optional default texture key from a trailing comment, e.g.
      //   uniform sampler2D u_sparks_tex1; // sprites/sparks.png
      const defaultMatch = lineRest.match(
        new RegExp(`//\\s*(${WEBCAM_TEXTURE_KEY}|[\\w][\\w./-]*\\.\\w+)`),
      );
      this.textures.push({
        name,
        folder: this.charToFolder(match.index) ?? UniformParser.DEFAULT_FOLDER,
        defaultKey: defaultMatch ? defaultMatch[1] : undefined,
      });
    }
  }

  private parseFolderMarkers(source: string): void {
    const folderRegex = /\/\/\s*folder\s+(\S+).*?$|\/\/\s*endfolder/gm;
    this.folderMarkers = [];
    let m: RegExpExecArray | null;
    while ((m = folderRegex.exec(source)) !== null) {
      this.folderMarkers.push({ index: m.index, label: m[1] ?? null });
    }
  }

  private charToFolder(charIndex: number): string | null {
    let current: string | null = null;
    for (const marker of this.folderMarkers) {
      if (marker.index > charIndex) break;
      current = marker.label;
    }
    return current;
  }
}
