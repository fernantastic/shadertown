import { Float, Int } from "./thirdparty/tweaks/tweaks/tweaks";
import type { TweakGroup, TweakRegister } from "./thirdparty/tweaks/tweaks/tweaks";
import { Color } from "./utils/tweakTypes";
import { groupHasUniform, UniformParser, uniformKeys } from "./UniformParser";
import type { UniformMeta } from "./UniformParser";

/**
 * Single source of truth for an object's tweakable values. Subclasses — the
 * {@link Experiment} and extensions like ParticleSystem — register each
 * value once; it then flows automatically to:
 *   - the shader, via {@link uniforms} (the wrapper object IS the material uniform)
 *   - the panel, via {@link tweakFields}
 *   - presets, via the same group the panel reads/writes
 *
 * Stored values (`float`/`int`/`vec3`/`color`) are tweaked + persisted. Dynamic
 * values (`dynamic`) are pushed each frame and skipped by the panel/presets.
 * Subclasses add special-case controls (blend mode, texture, …) in their own
 * `tweaks()` and read them in their own apply step — everything else is automatic.
 */

const AXES = ["x", "y", "z"] as const;
type Wrapper = { value: any };
type Vec3Like = { x: number; y: number; z: number; clone?: () => Vec3Like; copy?: (v: Vec3Like) => unknown; set?: (x: number, y: number, z: number) => unknown };
type ColorLike = { r: number; g: number; b: number; clone?: () => ColorLike; copy?: (v: ColorLike) => unknown; setRGB?: (r: number, g: number, b: number) => unknown };
class VectorValue {
  constructor(public x = 0, public y = 0, public z = 0, public w?: number) {}
  set(x: number, y: number, z = 0, w?: number): this { this.x = x; this.y = y; this.z = z; if (w !== undefined) this.w = w; return this; }
  toArray(): number[] { return this.w === undefined ? [this.x, this.y, this.z] : [this.x, this.y, this.z, this.w]; }
}
class ColorValue {
  constructor(public r = 0, public g = 0, public b = 0) {}
  setRGB(r: number, g: number, b: number): this { this.r = r; this.g = g; this.b = b; return this; }
}
export type ParamType = "float" | "int" | "vec3" | "color";

/**
 * UniformParser instances are cached by source text: a sketch with several
 * Tweakables sharing one shader (e.g. a particle system reused across many
 * emitters) would otherwise re-run the same regex parse over the same source
 * once per instance. The parser is never mutated after construction here
 * (only Experiment's own separate parser in tweaks/experiment.ts calls
 * addUniform, on a different instance), so sharing is safe.
 */
const uniformParserCache = new Map<string, UniformParser>();
function getUniformParser(source: string): UniformParser {
  let parser = uniformParserCache.get(source);
  if (!parser) {
    parser = new UniformParser(source);
    uniformParserCache.set(source, parser);
  }
  return parser;
}

export interface ParamOptions {
  min?: number;
  max?: number;
  step?: number;
}

interface Param {
  wrapper: Wrapper;
  type: ParamType;
  min: number;
  max: number;
  step?: number;
}

/** A read-only view of a stored param, for building generic UIs. */
export interface ParamView {
  name: string;
  wrapper: Wrapper;
  type: ParamType;
  min: number;
  max: number;
  step?: number;
}

export class Tweakable {
  private _params = new Map<string, Param>();
  private _dynamic = new Map<string, Wrapper>();
  /** Reused vecN scratch for {@link applyUniforms}, so the per-frame path
   *  allocates no temporary component array. */
  private _scratch: number[] = [0, 0, 0, 0];

  /** A stored scalar uniform (tweaked + persisted + shader-bound). */
  float(name: string, value: number, min = 0, max = 1, step?: number): Wrapper {
    return this._reg(name, { value }, "float", min, max, step);
  }
  int(name: string, value: number, min = 0, max = 1): Wrapper {
    return this._reg(name, { value }, "int", min, max);
  }
  /** A stored vec3 uniform → x/y/z sliders. */
  vec3(name: string, value: Vec3Like, opts: ParamOptions = {}): Wrapper {
    return this._reg(
      name,
      { value: value.clone?.() ?? new VectorValue(value.x, value.y, value.z) },
      "vec3",
      opts.min ?? -1,
      opts.max ?? 1,
      opts.step,
    );
  }
  /** A stored colour uniform → a vec4 panel picker and vec3 in the shader. */
  color(name: string, value: ColorLike): Wrapper {
    return this._reg(name, { value: value.clone?.() ?? new ColorValue(value.r, value.g, value.b) }, "color", 0, 1);
  }
  /** A value pushed each frame (via {@link setValue}); not panel/preset exposed. */
  dynamic(name: string, value: any): Wrapper {
    const w = { value };
    this._dynamic.set(name, w);
    return w;
  }

  private _reg(
    name: string,
    wrapper: Wrapper,
    type: Param["type"],
    min: number,
    max: number,
    step?: number,
  ): Wrapper {
    this._params.set(name, { wrapper, type, min, max, step });
    return wrapper;
  }

  /** The wrapper for a registered value (stored or dynamic), or null. */
  valueOf(name: string): Wrapper | null {
    return this._params.get(name)?.wrapper ?? this._dynamic.get(name) ?? null;
  }

  /** Set a registered value by name, preserving mutable vector/colour values. */
  setValue(name: string, v: any): void {
    const w = this.valueOf(name);
    if (!w) return;
    if (w.value?.copy && v && typeof v === "object") w.value.copy(v);
    else w.value = v;
  }

  /**
   * Pull values from a source tweak group into any of this object's registered
   * uniforms (stored or dynamic) that share a name with one of that source
   * shader's parsed uniforms. A single shader declaration — which already
   * auto-populates the panel — thus drives a same-named uniform on this material
   * with no per-uniform wiring. Used by {@link Experiment.syncUniforms} to feed
   * a sketch's uniforms into a plugged-in ParticleSystem. Reading matches
   * {@link ShaderCanvas.applyTweaks}: `folder / name` for scalars/colours,
   * `folder / name.{x,y,z,w}` for vecN.
   */
  applyUniforms(group: TweakGroup, parser: UniformParser): void {
    for (const m of parser.metas) {
      const w = this.valueOf(m.name);
      if (!w) continue; // this material doesn't use that uniform
      if (!groupHasUniform(group, m)) continue; // group not caught up yet
      const { base, axes } = uniformKeys(m);
      if (m.isColor) {
        const rgba = group[base];
        if (Array.isArray(rgba)) this._writeVec(w, rgba, m.components);
      } else if (m.components === 1) {
        const n = group[base];
        if (typeof n === "number") w.value = n;
      } else {
        const comps = this._scratch;
        for (let i = 0; i < m.components; i++) {
          const n = group[axes[i]];
          comps[i] = typeof n === "number" ? n : 0;
        }
        this._writeVec(w, comps, m.components);
      }
    }
  }

  /**
   * Parse shader source(s) and register every declared uniform this object
   * doesn't already have: annotated ones (`// default [min,max]`) become stored
   * panel params carrying that range, bare and `no-edit` ones become host-driven
   * dynamic wrappers seeded from the shader default. Lets any Tweakable expose
   * its whole material from the shader alone — no per-uniform registration.
   * Engine built-ins (declared in prepended commons, not these sources, or in the
   * parser's BUILTINS set) are skipped. Call once, before the material is built.
   */
  protected autoRegisterUniforms(...sources: string[]): void {
    for (const src of sources) {
      const parser = getUniformParser(src);
      for (const m of parser.metas) {
        if (this.valueOf(m.name)) continue; // already a param or dynamic
        if (m.annotated) this.registerParamFromMeta(m);
        else this.dynamic(m.name, this.defaultForMeta(m));
      }
      for (const m of parser.dynamic) {
        if (this.valueOf(m.name)) continue;
        this.dynamic(m.name, this.defaultForMeta(m));
      }
    }
  }

  /** Register an annotated shader uniform as the matching stored (panel) param,
   *  so its control + range + preset behaviour comes straight from the shader. */
  private registerParamFromMeta(m: UniformMeta): void {
    const [x = 0, y = 0, z = 0] = m.defaultValue;
    if (m.isColor && (m.components === 3 || m.components === 4)) {
      this.color(m.name, new ColorValue(x, y, z));
    } else if (m.components === 3) {
      this.vec3(m.name, new VectorValue(x, y, z), { min: m.min, max: m.max });
    } else if (m.components === 1) {
      if (m.type === "int") this.int(m.name, x, m.min, m.max);
      else this.float(m.name, x, m.min, m.max);
    } else {
      // vec2 / non-colour vec4 have no stored-param control — drive as a wrapper.
      this.dynamic(m.name, this.defaultForMeta(m));
    }
  }

  /** Initial wrapper value for a host-driven uniform: a vector-like value for
   *  vecN, or a plain number otherwise, seeded from the shader default. */
  private defaultForMeta(m: UniformMeta): unknown {
    const [x = 0, y = 0, z = 0, w = 1] = m.defaultValue;
    if (m.components === 4) return new VectorValue(x, y, z, w);
    if (m.components === 3) return new VectorValue(x, y, z);
    if (m.components === 2) return new VectorValue(x, y);
    return x;
  }

  /** Write `comps` into a wrapper, mutating an existing vector/colour in place
   *  (to preserve its type) or creating the right vecN otherwise. */
  private _writeVec(w: Wrapper, comps: number[], n: number): void {
    const [x = 0, y = 0, z = 0, ww = 1] = comps;
    const v = w.value;
    if (typeof v?.setRGB === "function") v.setRGB(x, y, z);
    else if (typeof v?.set === "function") v.set(x, y, z, n === 4 ? ww : undefined);
    else if (n === 4) w.value = new VectorValue(x, y, z, ww);
    else w.value = new VectorValue(x, y, n === 3 ? z : 0);
  }

  /** All uniform wrappers (stored + dynamic) for a shader material's uniforms. */
  uniforms(): Record<string, Wrapper> {
    const out: Record<string, Wrapper> = {};
    for (const [k, p] of this._params) out[k] = p.wrapper;
    for (const [k, w] of this._dynamic) out[k] = w;
    return out;
  }

  /** Tweak controls for the stored params, keyed by name. Spread into a folder. */
  tweakFields(): Record<string, TweakRegister> {
    const f: Record<string, TweakRegister> = {};
    for (const [name, p] of this._params) {
      if (p.type === "color") {
        const c = p.wrapper.value as ColorLike;
        f[name] = Color([c.r, c.g, c.b, 1]);
      } else if (p.type === "vec3") {
        const v = p.wrapper.value as Vec3Like;
        const comp = { x: v.x, y: v.y, z: v.z };
        for (const a of AXES)
          f[`${name}.${a}`] = Float(comp[a], p.min, p.max, p.step);
      } else if (p.type === "int") {
        f[name] = Int(p.wrapper.value as number, p.min, p.max);
      } else {
        f[name] = Float(p.wrapper.value as number, p.min, p.max, p.step);
      }
    }
    return f;
  }

  /** Stored params as a read-only list, for building generic UIs (legacy panel). */
  params(): ParamView[] {
    return [...this._params].map(([name, p]) => ({
      name,
      wrapper: p.wrapper,
      type: p.type,
      min: p.min,
      max: p.max,
      step: p.step,
    }));
  }

  /** Serialise stored params into a flat `${prefix}_${name}` record (presets). */
  dumpParams(out: Record<string, number | string>, prefix: string): void {
    for (const [name, p] of this._params) {
      const val = p.wrapper.value;
      if (p.type === "vec3") {
        out[`${prefix}_${name}_x`] = val.x;
        out[`${prefix}_${name}_y`] = val.y;
        out[`${prefix}_${name}_z`] = val.z;
      } else if (p.type === "color") {
        out[`${prefix}_${name}_x`] = val.r;
        out[`${prefix}_${name}_y`] = val.g;
        out[`${prefix}_${name}_z`] = val.b;
      } else {
        out[`${prefix}_${name}`] = val;
      }
    }
  }

  /** Read stored params back from a flat record (presets). */
  loadParams(data: Record<string, number | string>, prefix: string): void {
    const num = (k: string, fb: number) =>
      typeof data[k] === "number" ? (data[k] as number) : fb;
    for (const [name, p] of this._params) {
      const val = p.wrapper.value;
      if (p.type === "vec3") {
        val.x = num(`${prefix}_${name}_x`, val.x);
        val.y = num(`${prefix}_${name}_y`, val.y);
        val.z = num(`${prefix}_${name}_z`, val.z);
      } else if (p.type === "color") {
        (val as ColorLike).setRGB?.(
          num(`${prefix}_${name}_x`, val.r),
          num(`${prefix}_${name}_y`, val.g),
          num(`${prefix}_${name}_z`, val.b),
        );
      } else {
        p.wrapper.value = num(`${prefix}_${name}`, val);
      }
    }
  }

  /** Read a tweak group's values (under `prefix`) back into the stored params. */
  readTweaks(group: TweakGroup, prefix: string): void {
    for (const [name, p] of this._params) {
      const base = `${prefix} / ${name}`;
      if (p.type === "color") {
        const rgba = group[base];
        if (Array.isArray(rgba))
          (p.wrapper.value as ColorLike).setRGB?.(
            rgba[0] ?? 0,
            rgba[1] ?? 0,
            rgba[2] ?? 0,
          );
      } else if (p.type === "vec3") {
        const v = p.wrapper.value as Vec3Like;
        for (const a of AXES) {
          const n = group[`${base}.${a}`];
          if (typeof n === "number") v[a] = n;
        }
      } else {
        const n = group[base];
        if (typeof n === "number") p.wrapper.value = n;
      }
    }
  }
}
