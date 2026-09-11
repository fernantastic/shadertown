import type { ShaderCanvas } from "../../../ShaderCanvas";
import { allKeys, splatSpriteUrl } from "../../../utils/textures";
import { Bool, Float, Int, Select, TweakGroup, TweakRegister } from "../../../thirdparty/tweaks/tweaks/tweaks";
import type { TweakSchema } from "../../../tweaking/Tweaking";
import { Texture } from "../../../utils/tweakTypes";
import { Tweakable } from "../../../Tweakable";

import { THREE, type ShaderPassThree } from "../../threejspass";


import threeCommon from "../../threejspass/shaders/three_common.frag?raw";
import particlesCommon from "../../threejspass/shaders/particles_common.frag?raw";
import defaultPointsVert from "../../threejspass/shaders/points.vert?raw";
import defaultPointsFrag from "../../threejspass/shaders/points.frag?raw";

/** Seconds for smoothedSpeed to close ~63% of the gap to a new playback-speed
 *  target — the time constant of the exponential smoothing in {@link ParticleSystem.update}. */
const SPEED_SMOOTHING_TIME = 0.4;

/** Blend modes selectable for the splats. */
const BLEND_MODES: Record<string, THREE.Blending> = {
  Additive: THREE.AdditiveBlending,
  Normal: THREE.NormalBlending,
  Subtractive: THREE.SubtractiveBlending,
  Multiply: THREE.MultiplyBlending,
};

/**
 * Shared placeholder material for systems with `amount: 0`. There's nothing
 * to draw, so this skips the sketch's real (and often distinct blend/depth-
 * state) shader material entirely — one trivial material shared by every
 * empty system, instead of each paying for its own GL program + pipeline
 * state. Swapped for the real material by `rebuild()` once amount > 0.
 */
const EMPTY_POINTS_MATERIAL = new THREE.ShaderMaterial({
  vertexShader: `void main() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }`,
  fragmentShader: `void main() { discard; }`,
});

/** Live GPU objects for one splat system. */
interface BuiltSystem {
  points: THREE.Points;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  /** Null for an `amount: 0` system, which never loads a sprite. */
  sprite: THREE.Texture | null;
  /** State baked in at build time, used to skip needless rebuilds on load. */
  amount: number;
  texture: string;
}

/**
 * Per-system *structural* settings — those that aren't plain shader uniforms
 * (they rebuild geometry, swap the sprite, or set material flags). Everything
 * that is a uniform (size, brightness, colours, …) is a {@link Tweakable} param.
 */
interface SplatSettings {
  amount: number;
  texture: string;
  transparent: boolean;
  blendMode: string;
  renderOrder: number;
  /** Whether to write depth (used by geo pass for occlusion). */
  writeDepth: boolean;
}

function defaultSettings(): SplatSettings {
  return {
    amount: 0,
    texture: "",
    transparent: true,
    blendMode: "Normal",
    renderOrder: 0,
    writeDepth: true,
  };
}

/**
 * Measure the bounding box of a sprite's visible content and return it as a
 * u_map_rect = (minU, minV, sizeU, sizeV) in [0,1], matching the gl_PointCoord →
 * texture mapping used in the splat fragment shaders. Remapping the quad into
 * this rect makes the mark fill the splat regardless of padding in the source
 * image, so all sprites render at the same on-screen size for a given point size.
 */
function computeContentRect(img: CanvasImageSource): THREE.Vector4 {
  const full = new THREE.Vector4(0, 0, 1, 1);
  // Sample at a modest resolution — enough for an accurate bbox, cheap to scan.
  const srcW = (img as HTMLImageElement).width || 128;
  const srcH = (img as HTMLImageElement).height || 128;
  const W = Math.min(srcW, 128);
  const H = Math.min(srcH, 128);
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return full;
  ctx.drawImage(img, 0, 0, W, H);

  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, W, H).data;
  } catch {
    return full; // tainted canvas, etc. — fall back to full quad
  }

  let minX = W,
    minY = H,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const lum =
        0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      // Coverage matches the shaders' luma/alpha test; weight luma by alpha so
      // both opaque (brush) and transparent (glow) sprites are measured well.
      const cov = lum * (data[i + 3] / 255);
      if (cov > 10) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return full; // nothing significant — keep the whole texture

  // Pad one sample so we don't clip the soft edge of the mark.
  minX = Math.max(0, minX - 1);
  minY = Math.max(0, minY - 1);
  maxX = Math.min(W - 1, maxX + 1);
  maxY = Math.min(H - 1, maxY + 1);
  return new THREE.Vector4(
    minX / W,
    minY / H,
    (maxX - minX + 1) / W,
    (maxY - minY + 1) / H,
  );
}

/**
 * ParticlesLoader — one per app, shared by every ParticleSystem. Loads (and
 * caches) sprite textures and measures each sprite's content rect once. Systems
 * read the current rect lazily via spriteRect(), so the loader stays decoupled
 * from any particular system.
 */
export class ParticlesLoader {
  private spriteCache = new Map<string, THREE.Texture>();
  private spriteRects = new Map<string, THREE.Vector4>();
  private loader = new THREE.TextureLoader();

  loadSprite(name: string): THREE.Texture {
    let tex = this.spriteCache.get(name);
    if (!tex) {
      // Return a live placeholder synchronously (callers expect a Texture
      // immediately) and populate it once this sprite's URL — resolved
      // lazily, see textures.ts — and image are both ready.
      tex = new THREE.Texture();
      tex.colorSpace = THREE.SRGBColorSpace;
      this.spriteCache.set(name, tex);
      const placeholder = tex;
      void splatSpriteUrl(name).then((url) => {
        this.loader.load(url, (loaded) => {
          // copy() overwrites every property, including colorSpace — reapply
          // it after so the placeholder's setting sticks.
          placeholder.copy(loaded);
          placeholder.colorSpace = THREE.SRGBColorSpace;
          placeholder.needsUpdate = true;
          // Once the image is available, measure its content so the mark fills
          // the quad — different sprites frame their marks differently, which
          // would otherwise make them appear different sizes at the same point size.
          const img = loaded.image as CanvasImageSource | undefined;
          if (img) this.spriteRects.set(name, computeContentRect(img));
          loaded.dispose();
        });
      });
    }
    return tex;
  }

  /** Current content rect for a sprite (full quad until measured). */
  spriteRect(name: string): THREE.Vector4 {
    return this.spriteRects.get(name) ?? new THREE.Vector4(0, 0, 1, 1);
  }

  /** Dispose every cached sprite texture. */
  dispose(): void {
    for (const tex of this.spriteCache.values()) tex.dispose();
    this.spriteCache.clear();
    this.spriteRects.clear();
  }
}

/**
 * ParticleSystem — a single reusable splat system that samples the first pass
 * (colour + depth) of a ShaderCanvas two-pass pipeline. Build it with
 * `buildSystem()` (the experiment adds the returned `.points` to its scene),
 * drive it with `update()`, and give it a dev-panel folder with
 * `addSystemFolder()` (the experiment can append extra controls to it).
 *
 * The experiment owns the scene: it adds `system.points` after `buildSystem()`
 * and removes it before disposing. The class never touches the scene — geometry
 * rebuilds (on amount changes) swap fresh buffers onto the same `points` object,
 * so it stays attached to whatever scene the experiment put it in.
 *
 * Pass a shared ParticlesLoader so sprite textures are loaded once per app, and
 * optionally custom vert/frag shaders (the canvas's default points shaders are
 * used otherwise).
 */
export default class ParticleSystem extends Tweakable {
  private cfg: SplatSystem = {
    settings: defaultSettings(),
    u_map_rect: { value: new THREE.Vector4(0, 0, 1, 1) },
    sys: null,
  };

  // Internal shared wrappers (textures / sprite rect) — not tweakable params,
  // but reused across rebuilds and the colour + cached depth materials.
  private u_pass_color = { value: null as THREE.Texture | null };
  private u_pass_depth = { value: null as THREE.Texture | null };

  private _randomizePosition = true;

  /** Local, delta-integrated clock driving this system's `u_time` — not the
   *  sketch's global time scaled by speed. Scaling absolute time by a *changing*
   *  speed would jump `u_time` discontinuously on every speed change; integrating
   *  `delta * smoothedSpeed` instead only ever changes its rate. */
  private localTime = 0;
  /** Playback speed, ramped toward the tweaked `u_playback_speed` target rather
   *  than snapping to it, so dragging the slider doesn't visibly jolt the
   *  animation rate (see {@link update}). */
  private smoothedSpeed = 1;

  constructor(
    private prefix: string,
    private canvas: ShaderCanvas,
    private loader: ParticlesLoader,
    private pointsVert?: string,
    private pointsFrag?: string,
  ) {
    super();
    // Built-in uniforms — the single source of truth (shader + panel + presets).
    this.float("u_size", 0.06, 0.005, 0.4, 0.001);
    this.float("u_size_var", 0, 0, 1);
    this.float("u_alpha_clip", 0.08, 0, 1, 0.001);
    this.float("u_brightness", 1, 0, 4);
    this.float("u_brightness_var", 0, 0, 1);
    this.float("u_fade", 0.2, 0, 0.5);
    this.float("u_lifetime", 8, 0.001, 30);
    this.float("u_lifetime_var", 0, 0, 1);
    this.float("u_opacity", 1, 0, 1);
    this.float("u_opacity_var", 0, 0, 1);
    this.float("u_alpha_only", 0, 0, 1);
    this.float("u_distance_shrink", 0, 0, 2);
    this.float("u_playback_speed", 1, 0, 5);
    this.color("u_color_from", new THREE.Color(0xffffff));
    this.color("u_color_to", new THREE.Color(0xffffff));
    this.dynamic("u_time", 0);
  }

  /** This system's mutable settings (e.g. for preset persistence). */
  get settings(): SplatSettings {
    return this.cfg.settings;
  }

  /** The current live GPU objects, or null before the first build. */
  get system(): BuiltSystem | null {
    return this.cfg.sys;
  }

  /** Create fresh geometry + material for the current settings (no Points). */
  private buildGeometryAndMaterial(randomizePosition: boolean = true): {
    geometry: THREE.BufferGeometry;
    material: THREE.ShaderMaterial;
    sprite: THREE.Texture | null;
    count: number;
  } {
    const cfg = this.cfg;
    const s = cfg.settings;

    const geometry = new THREE.BufferGeometry();
    const count = Math.max(0, Math.floor(s.amount));
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const rand = new Float32Array(count);
    const phase = new Float32Array(count);
    // Free-floating particles use position; splats use aUv (position is ignored).
    for (let i = 0; i < count; i++) {
      if (randomizePosition) {
        positions[i * 3] = (Math.random() - 0.5) * 2.0;
        positions[i * 3 + 1] = (Math.random() - 0.5) * 2.0;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 2.0;
      } else {
        positions[i * 3] = 0;
        positions[i * 3 + 1] = 0;
        positions[i * 3 + 2] = 0;
      }
      uvs[i * 2] = Math.random();
      uvs[i * 2 + 1] = Math.random();
      rand[i] = Math.random();
      phase[i] = Math.random();
    }
    geometry.setAttribute(
      "position",
      new THREE.Float32BufferAttribute(positions, 3),
    );
    geometry.setAttribute("aUv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("aRand", new THREE.Float32BufferAttribute(rand, 1));
    geometry.setAttribute("aPhase", new THREE.Float32BufferAttribute(phase, 1));

    if (count === 0) {
      // Nothing will be drawn — skip loading this system's sprite and
      // building its real material (and the depth-pass material that comes
      // with it) so an empty system costs no GPU/network work at all.
      return { geometry, material: EMPTY_POINTS_MATERIAL, sprite: null, count };
    }

    const sprite = this.loader.loadSprite(s.texture);
    cfg.u_map_rect.value.copy(this.loader.spriteRect(s.texture));

    // Point the shared first-pass texture wrappers at this canvas's FBO so the
    // splat shaders sample the raymarch colour/depth.
    const threePass = this.canvas.geoPass as ShaderPassThree | null;
    if (!threePass) throw new Error("Particle systems require the ThreeJSPass extension");
    const firstPass = threePass.getFirstPassTextures();
    this.u_pass_color.value = firstPass.color;
    this.u_pass_depth.value = firstPass.data;

    const material = threePass.createPointsMaterial({
      map: sprite,
      transparent: s.transparent,
      blending: BLEND_MODES[s.blendMode] ?? THREE.AdditiveBlending,
      depthWrite: s.writeDepth,
      color: new THREE.Color(0xffffff),
      // particles_common (shared uniforms + stage-agnostic helpers) is prepended to the
      // vertex stage. createPointsMaterial prepends three_common, particlesCommon, and
      // particlesFragOnly (getPointAlpha / getPointCoverage) to the fragment.
      vertexShader:
        threeCommon + particlesCommon + (this.pointsVert ?? defaultPointsVert),
      fragmentShader: this.pointsFrag ?? defaultPointsFrag,
      // Every tweakable param + dynamic value is bound here (its wrapper IS the
      // material uniform), plus the internal sprite-rect / first-pass textures.
      // The same wrapper objects reach the cached depth material too.
      extraUniforms: {
        u_pass_color: this.u_pass_color,
        u_pass_depth: this.u_pass_depth,
        u_map_rect: cfg.u_map_rect,
        ...this.uniforms(),
      },
    });

    return { geometry, material, sprite, count };
  }

  /**
   * Build the particle system from its current settings and return it. Does not
   * add it to the scene — the caller does `three.add(system.points)`.
   */
  buildSystem(randomizePosition: boolean = true): BuiltSystem {
    // Register every uniform declared in this system's own shader (annotated →
    // panel param, `no-edit`/bare → host-driven wrapper). Generic — see Tweakable.
    this.autoRegisterUniforms(
      this.pointsVert ?? defaultPointsVert,
      this.pointsFrag ?? defaultPointsFrag,
    );
    this._randomizePosition = randomizePosition;
    const { geometry, material, sprite, count } =
      this.buildGeometryAndMaterial(randomizePosition);

    const points = new THREE.Points(geometry, material);
    points.layers.set(1);
    points.renderOrder = this.cfg.settings.renderOrder;
    // A count:0 system draws nothing anyway, but leaving it visible still
    // pulls it into the geo pass's depth-pass loop — which, since
    // EMPTY_POINTS_MATERIAL never gets a userData.customVertexShader (that's
    // only set by createPointsMaterial(), skipped for count:0), falls back to
    // ShaderPass's default pointsDepthMaterial. That fallback is otherwise
    // dead code (every real system always has customVertexShader set) and is
    // missing its shader prelude, so exercising it throws a GLSL compile
    // error. Hiding the object sidesteps that dead path entirely — and skips
    // the empty draw call/uniform sync too.
    points.visible = count > 0;

    this.cfg.sys = {
      points,
      geometry,
      material,
      sprite,
      amount: count,
      texture: this.cfg.settings.texture,
    };
    return this.cfg.sys;
  }

  /** Dispose a system's GPU objects. Does not touch the scene — the caller
   *  removes `sys.points` first. (Sprites are owned by the shared loader.) */
  disposeSystem(sys: BuiltSystem | null): void {
    if (!sys) return;
    sys.geometry.dispose();
    // EMPTY_POINTS_MATERIAL is shared by every amount:0 system — never dispose it.
    if (sys.material !== EMPTY_POINTS_MATERIAL) sys.material.dispose();
  }

  /** Distance-shrink (0..2) as a uniform param; kept as a property for compat. */
  get distanceShrink(): number {
    return (this.valueOf("u_distance_shrink")?.value as number) ?? 0;
  }
  set distanceShrink(v: number) {
    this.setValue("u_distance_shrink", v);
  }

  /** Set a registered/dynamic uniform. Its wrapper IS the material uniform, so
   *  this reaches the shader live. Safe to call every frame. */
  setUniform(name: string, value: any): void {
    this.setValue(name, value);
  }

  /** Get a registered uniform's wrapper (the object the shader reads). */
  getUniform(name: string): { value: number | THREE.Vector3 } | null {
    return this.valueOf(name) as { value: number | THREE.Vector3 } | null;
  }

  /**
   * Regenerate the geometry/material (used when the amount changes) and swap it
   * onto the existing Points object, so it stays in whatever scene the
   * experiment added it to. The experiment never has to re-add it.
   */
  private rebuild(): void {
    const cfg = this.cfg;
    const sys = cfg.sys;
    if (!sys) return;

    const { geometry, material, sprite, count } = this.buildGeometryAndMaterial(
      this._randomizePosition,
    );

    sys.geometry.dispose();
    // EMPTY_POINTS_MATERIAL is shared by every amount:0 system — never dispose it.
    if (sys.material !== EMPTY_POINTS_MATERIAL) sys.material.dispose();
    sys.points.geometry = geometry;
    sys.points.material = material;
    sys.points.renderOrder = cfg.settings.renderOrder;
    sys.points.visible = count > 0;
    sys.geometry = geometry;
    sys.material = material;
    sys.sprite = sprite;
    sys.amount = count;
    sys.texture = cfg.settings.texture;
    // No re-apply needed: extraUniforms binds the same param/dynamic wrappers,
    // so the new material already shares this system's live values.
    this.applyMaterialFlags();
  }

  /** Pick a random sprite and apply it (no geometry rebuild). */
  randomizeTexture(): void {
    const s = this.cfg.settings;
    let next = s.texture;
    if (allKeys.length > 1) {
      while (next === s.texture) {
        next = allKeys[Math.floor(Math.random() * allKeys.length)];
      }
    }
    s.texture = next;
    this.applyTexture();
  }

  /** Swap the sprite texture without rebuilding the geometry. */
  applyTexture(): void {
    const cfg = this.cfg;
    if (!cfg.sys) return;
    if (cfg.sys.material === EMPTY_POINTS_MATERIAL) {
      // Amount:0 system — nothing to draw, so no sprite/uniforms to touch.
      // Just record the setting; rebuild() reads settings.texture directly
      // (via loadSprite) once amount goes nonzero and swaps in a real material.
      cfg.sys.texture = cfg.settings.texture;
      return;
    }
    const sprite = this.loader.loadSprite(cfg.settings.texture);
    cfg.sys.sprite = sprite;
    cfg.sys.texture = cfg.settings.texture;
    cfg.sys.material.uniforms.u_map.value = sprite;
    cfg.sys.material.uniforms.u_use_map.value = 1.0;
    cfg.u_map_rect.value.copy(this.loader.spriteRect(cfg.settings.texture));
  }

  /**
   * Apply blend mode + transparency flags. Transparent → alpha-blended with the
   * chosen blend mode and no depth write; opaque → NoBlending alpha-tested
   * cutout that writes depth. No-op when nothing changed, so it's safe to call
   * every frame during a preset lerp.
   */
  applyMaterialFlags(): void {
    const cfg = this.cfg;
    if (!cfg.sys) return;
    const mat = cfg.sys.material;
    // EMPTY_POINTS_MATERIAL is shared by every amount:0 system — don't mutate
    // its blend/depth state on behalf of just this one.
    if (mat === EMPTY_POINTS_MATERIAL) return;
    const s = cfg.settings;

    const blending = s.transparent
      ? (BLEND_MODES[s.blendMode] ?? THREE.AdditiveBlending)
      : THREE.NoBlending;
    const depthWrite = !s.transparent;

    if (
      mat.transparent === s.transparent &&
      mat.blending === blending &&
      mat.depthWrite === depthWrite
    ) {
      return;
    }

    mat.transparent = s.transparent;
    mat.blending = blending;
    mat.depthWrite = depthWrite;
    mat.depthTest = true;
    mat.needsUpdate = true;
  }

  /** Swap the sprite when the texture setting changed (no geometry rebuild). */
  syncSystem(): void {
    const cfg = this.cfg;
    if (!cfg.sys) return;
    if (cfg.settings.texture !== cfg.sys.texture) this.applyTexture();
  }

  /** Last settled amount, used to debounce geometry rebuilds so a lerping
   *  amount doesn't rebuild the geometry every frame. */
  private _amountSeen = -1;

  /**
   * Rebuild the geometry only once the target amount has settled (unchanged
   * since the previous frame). Called every frame from update(), so a lerping
   * amount keeps the old geometry until the lerp lands, then rebuilds once.
   *
   * The very first call is exempt from that 2-frame settle: `buildSystem()`
   * always builds from `defaultSettings()` (amount 750) before the committed
   * tweaks.json values reach `cfg.settings`, so on load every system's first
   * reconcile is against a target that's already fixed (not a live drag) —
   * waiting a frame there only delays swapping away from the throwaway
   * default build (and, for `amount: 0` systems, delays skipping their real
   * material/GPU work entirely).
   */
  private reconcileAmount(): void {
    const cfg = this.cfg;
    if (!cfg.sys) return;
    const target = Math.floor(Math.max(0, cfg.settings.amount));
    if (
      target !== cfg.sys.amount &&
      (target === this._amountSeen || this._amountSeen === -1)
    ) {
      this.rebuild();
    }
    this._amountSeen = target;
  }

  /** Pick up a content rect that may have arrived after an async sprite load. */
  private syncUniforms(): void {
    const cfg = this.cfg;
    if (!cfg.sys) return;
    cfg.u_map_rect.value.copy(this.loader.spriteRect(cfg.settings.texture));
  }

  update(_time: number, delta: number): void {
    const targetSpeed = (this.valueOf("u_playback_speed")?.value as number) ?? 1;
    // Framerate-independent exponential smoothing toward the target speed.
    this.smoothedSpeed +=
      (targetSpeed - this.smoothedSpeed) * (1 - Math.exp(-delta / SPEED_SMOOTHING_TIME));
    this.localTime += delta * this.smoothedSpeed;
    this.setValue("u_time", this.localTime);
    this.syncUniforms();
    this.reconcileAmount();
  }

  /**
   * Schema for this system's controls, under a folder named by its prefix.
   * The sketch spreads this into its tweak group; {@link applyTweaks} reads the
   * group back. Mirrors {@link addSystemFolder} but on the shared group.
   */
  tweaks(): TweakSchema {
    const s = this.cfg.settings;
    const uniformFields = this.tweakFields();

    // Categorize uniform fields into folders based on naming conventions.
    const categorize = (name: string): string => {
      if (name.includes("emitter") || name.includes("center")) return "Emitter";
      if (
        name.includes("radius") ||
        name.includes("speed") ||
        name.includes("fade")
      )
        return "Physics";
      if (
        name.includes("color") ||
        name.includes("alpha") ||
        name.includes("brightness")
      )
        return "Color";
      if (name.includes("noise")) return "Noise";
      return "Other";
    };

    const folders: Record<string, Record<string, any>> = {};
    for (const [name, reg] of Object.entries(uniformFields)) {
      const folder = categorize(name);
      (folders[folder] ??= {})[name] = reg;
    }

    return {
      [this.prefix]: {
        // Structural special-cases.
        amount: Float(s.amount, 0, 6000, 1),
        texture: Texture(s.texture),
        blendMode: Select(Object.keys(BLEND_MODES), s.blendMode),
        transparent: Bool(s.transparent),
        renderOrder: Int(s.renderOrder, -10, 10),
        writeDepth: Bool(s.writeDepth),
        // Uniform params organized by category.
        // ...folders,
        ...this.tweakFields(),
      },
    };
  }

  /** Read this system's controls from the group. Uniform params flow into their
   *  wrappers (which are the material uniforms); structural settings are read
   *  here and fire the change-detected rebuild/flag/texture side effects. */
  applyTweaks(group: TweakGroup | undefined): void {
    if (!group) return;
    const p = this.prefix;
    const s = this.cfg.settings;

    this.readTweaks(group, p);

    const num = (key: string, fallback: number): number => {
      const v = group[`${p} / ${key}`];
      return typeof v === "number" ? v : fallback;
    };
    s.amount = num("amount", s.amount);
    s.renderOrder = num("renderOrder", s.renderOrder);
    const bm = group[`${p} / blendMode`];
    if (typeof bm === "string") s.blendMode = bm;
    const tr = group[`${p} / transparent`];
    if (typeof tr === "boolean") s.transparent = tr;
    const wd = group[`${p} / writeDepth`];
    if (typeof wd === "boolean") s.writeDepth = wd;
    const tex = group[`${p} / texture`];
    if (typeof tex === "string") s.texture = tex;

    this.applyMaterialFlags();
    this.syncSystem();
    const sys = this.cfg.sys;
    if (sys && sys.points.renderOrder !== s.renderOrder) {
      sys.points.renderOrder = s.renderOrder;
    }
  }

  loadSettings(data: Record<string, number | string>): void {
    const num = (key: string, fallback: number) =>
      typeof data[key] === "number" ? (data[key] as number) : fallback;
    const str = (key: string, fallback: string) =>
      typeof data[key] === "string" ? (data[key] as string) : fallback;

    const s = this.settings;
    const prefix = this.prefix;
    s.amount = num(`${prefix}_amount`, s.amount);
    s.texture = str(`${prefix}_texture`, s.texture);
    s.transparent = num(`${prefix}_transparent`, s.transparent ? 1 : 0) > 0.5;
    s.blendMode = str(`${prefix}_blendMode`, s.blendMode);
    s.renderOrder = num(`${prefix}_renderOrder`, s.renderOrder);
    s.writeDepth = num(`${prefix}_writeDepth`, s.writeDepth ? 1 : 0) > 0.5;

    this.loadParams(data, prefix);

    this.syncSystem();
    this.applyMaterialFlags();
  }

  dumpSettings(out: Record<string, number | string>): void {
    this.writeSettings(out, this.settings);
  }

  /** Default settings, used to backfill any keys a preset's JSON omits. */
  dumpDefaults(out: Record<string, number | string>): void {
    this.writeSettings(out, defaultSettings());
  }

  private writeSettings(
    out: Record<string, number | string>,
    s: SplatSettings,
  ): void {
    const prefix = this.prefix;
    out[`${prefix}_amount`] = s.amount;
    out[`${prefix}_texture`] = s.texture;
    out[`${prefix}_transparent`] = s.transparent ? 1 : 0;
    out[`${prefix}_blendMode`] = s.blendMode;
    out[`${prefix}_renderOrder`] = s.renderOrder;
    out[`${prefix}_writeDepth`] = s.writeDepth ? 1 : 0;
    this.dumpParams(out, prefix);
  }
}

/** A splat system: its settings, its per-system uniform wrappers, and the GPU
 *  objects (rebuilt when the amount/texture change). */
interface SplatSystem {
  settings: SplatSettings;
  /** Content bounding box (minU, minV, sizeU, sizeV) of the current sprite. */
  u_map_rect: { value: THREE.Vector4 };
  sys: BuiltSystem | null;
}
