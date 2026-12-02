import type { DemoSketchAudioSettings } from "./demoAudioClip";
import { usesBlackWebcamTexture } from "../publicLinks";
import { removeUniformDeclarations, scanUniformDeclarations } from "./shaderDeclarations";
import { normalizeSketchPlayback, sketchPlaybackFade } from "./sketchSettings";
import type { Interaction } from "./Interaction";
import { RenderTexture } from "./ShaderPass";
import { PointSampler, type PointSample } from "./editor/PointProbe";
import { pointCoordinateSource, pointMarkers, type PointReference } from "./editor/PointMarkers";
import {
  getTexturePreviewOverride,
  getTextureUrlRefresh,
  textureColorSpace,
  previewUrl,
  rememberRecentTextureUrl,
  NO_WEBCAM_URL,
  setTextureUrlFailure,
  splatSpriteUrl,
  WEBCAM_TEXTURE_KEY,
} from "./utils/textures";
import { Bool, Float } from "./thirdparty/tweaks/tweaks/tweaks";
import type { TweakGroup, TweakRegister } from "./thirdparty/tweaks/tweaks/tweaks";
import type { UniformParser } from "./UniformParser";
import { groupHasUniform, uniformKeys } from "./UniformParser";
import type { TweakSchema } from "./tweaking/Tweaking";
import { AudioTransport, AudioTextureSource, CombinedAudioTexture, MIXED_AUDIO_UNIFORMS, audioSettings, type AudioMixSource, type AudioSettings } from "./utils/audioTextures";
import { Webcam } from "./Webcam";
import { loadUrlMedia, syncUrlMediaPreview, type UrlMedia } from "./utils/urlMedia";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

const coreIncludes = import.meta.glob("./includes/*.frag", {
  query: "?raw",
  eager: true,
  import: "default",
}) as Record<string, string>;

const localIncludes = import.meta.env.DEV ? import.meta.glob<string>("../../.local/includes/*.frag", {
  query: "?raw",
  eager: true,
  import: "default",
}) : {};

export const includeFiles: Record<string, string> = {};

/**
 * How the engine's own includes are addressed outside the shader compiler: by
 * the code panel's tabs and by the dev server's load/save endpoints. They live
 * in the library package rather than in any project, so a repo-relative path
 * would resolve against the host app and miss — the prefix is what tells the
 * dev plugin to resolve against its own root instead.
 */
export const CORE_INCLUDE_PREFIX = "@shaderlibrary/src/includes/";

/** Engine include sources, keyed by {@link CORE_INCLUDE_PREFIX} path. The
 *  bundled copy, and so the fallback when no dev server is there to read the
 *  file that is actually on disk. */
export const coreIncludeSources: Record<string, string> = {};

function loadIncludesFromGlob(globMap: Record<string, string>): void {
  for (const [path, content] of Object.entries(globMap)) {
    const filename = path.split("/").pop()!;
    includeFiles[`./includes/${filename}`] = content;
  }
}

/**
 * Include files that belong to one sketch, as sketch id → basename → source.
 * Looked up before {@link includeFiles}, so a sketch's own file wins over a
 * shared include of the same name — and, more to the point, two sketches can
 * hold files of the same name without one clobbering the other. That is what
 * makes duplicating a multi-file sketch a matter of copying its folder.
 */
export const sketchIncludeFiles: Record<
  string,
  Record<string, string>
> = {};

// Core engine includes (shared across every project) with ./includes/ prefix.
const bundledIncludes = { ...coreIncludes, ...localIncludes };
loadIncludesFromGlob(bundledIncludes);
for (const [path, content] of Object.entries(coreIncludes)) {
  coreIncludeSources[`${CORE_INCLUDE_PREFIX}${path.slice("./includes/".length)}`] = content;
}
for (const [path, content] of Object.entries(localIncludes)) {
  coreIncludeSources[path.slice("../../".length)] = content;
}

/**
 * Register additional include files from a project's includes folder.
 * Called by main.ts for each discovered project.
 */
export async function registerProjectIncludes(
  globLoaders: Record<string, () => Promise<string>>,
): Promise<void> {
  const loadedIncludes: Record<string, string> = {};
  for (const [path, loader] of Object.entries(globLoaders)) {
    loadedIncludes[path] = await loader();
  }
  loadIncludesFromGlob(loadedIncludes);
}

/** Register a project's sketch-local includes, keyed by sketch id. */
export async function registerSketchIncludes(
  bySketch: Record<string, Record<string, () => Promise<string>>>,
): Promise<void> {
  for (const [sketchId, files] of Object.entries(bySketch)) {
    const target = (sketchIncludeFiles[sketchId] ??= {});
    for (const [basename, loader] of Object.entries(files)) {
      target[basename] = await loader();
    }
  }
}

/**
 * Rendering mode for a registered pass.
 *   Single   — main() renders straight to the screen.
 *   TwoPass  — main() renders into the pass FBO (u_pass_1 / u_pass_1_data),
 *              then main_pass_two() composes the final output to the screen.
 */
export enum PassMode {
  Single = "single",
  TwoPass = "two-pass",
}

/** One pass of a {@link ShaderCanvas.loadShaderChain} chain. */
export interface ChainPassSpec {
  /** Identifies the pass. Later passes sample it as `u_pass_<name>`, so this
   *  has to be a valid GLSL identifier fragment and unique within the chain. */
  name: string;
  /** The pass's fragment source (`#include`s are expanded as usual). */
  source: string;
  /**
   * Allocate this pass's target as RGBA16F instead of RGBA8. Turn it on when
   * the pass carries linear HDR colour a later pass tonemaps, or packs
   * something that isn't colour (depth, a blur radius) into a channel — 8 bits
   * quantise both away. See {@link RenderTexture.hdr}.
   */
  hdr?: boolean;
  /** Keep a mip chain, so later passes can `textureLod()` this one. Ignored on
   *  the final pass, whose output goes straight to the canvas. */
  mipmaps?: boolean;
}

/** Internal per-pass state for an active chain. */
interface ChainPass extends Required<Omit<ChainPassSpec, "source">> {
  source: string;
  program: WebGLProgram | null;
  target: RenderTexture | null;
  /** Texture unit this pass's output is bound to for later passes. */
  unit: number;
}

/** Keys identifying each independently-configurable render pass. */
export type PassKey =
  | "main"
  | "mainData"
  | "second"
  | "geoColor"
  | "geoDepth"
  | "geoNormals"
  | "cubeColor"
  | "cubeDepth";

/** Per-pass render configuration. */
export interface PassSetting {
  /** When false the pass is skipped entirely (not processed). */
  enabled: boolean;
  /** Absolute resolution multiplier applied to the base canvas size. */
  downsample: number;
  /**
   * Depth passes only: when false (the default) the pass reuses its colour
   * counterpart's downsample (geoDepth→geoColor, cubeDepth→cubeColor). When
   * true the pass uses its own `downsample`.
   */
  overrideResolution?: boolean;
  /**
   * Keep a mip chain for this pass's texture (off by default). Enables
   * textureLod() blurs of the pass, at the cost of regenerating mips each frame.
   */
  mipmaps?: boolean;
  capResolution?: boolean;
}

/** A configurable pass available for the current experiment (dev panel UI). */
export interface PassInfo {
  key: PassKey;
  /** Display label, sourced from the pass where it owns one. */
  label: string;
  /** Whether this pass inherits another pass's resolution unless overridden. */
  follows: boolean;
}

/** A texture that can be shown in the debug-view selector. */
export interface DebugView {
  label: string;
  /** Mode id consumed by debugView / the debug shader. */
  mode: number;
}

/** Render-pass contract implemented by optional extensions. */
export interface CanvasPass {
  readonly colorLabel: string;
  readonly dataLabel: string;
  readonly screenLabel: string;
  readonly colorAttachment: WebGLTexture | null;
  readonly dataAttachment: WebGLTexture | null;
  readonly screenAttachment: WebGLTexture | null;
  readonly combined: boolean;
  readonly geoPasses?: Array<{ key: PassKey; label: string }>;
  readonly debugTextureNames?: Readonly<Record<number, string>>;
  readonly debugCubeTextureNames?: Readonly<Record<number, string>>;
  setLabels(color: string, data: string, screen: string): void;
  setTextureUnits(color: number, data: number, feedback: number): void;
  setMipmaps(color: boolean, data: boolean): void;
  setScreenMipmaps(value: boolean): void;
  setFeedbackEnabled(value: boolean): void;
  resetFeedback(): void;
  resize(colorWidth: number, colorHeight: number, dataWidth: number, dataHeight: number): void;
  ensureSize(colorWidth: number, colorHeight: number, dataWidth?: number, dataHeight?: number): void;
  ensureScreenSize(width: number, height: number): void;
  bindColorFBO(): void;
  bindDataFBO(): void;
  bindScreenFBO(): void;
  swapFeedback(): void;
  bindUniforms(previousFrame?: boolean): void;
  generateMipmaps(): void;
  reattachTextures(): void;
  dispose(): void;
}

/**
 * ShaderCanvas — WebGL2 fullscreen quad renderer.
 *
 * Standard uniforms automatically provided every frame:
 *   uniform float u_time;          // seconds since experiment start
 *   uniform vec2  u_resolution;    // canvas size in pixels
 *   uniform vec2  u_mouse;         // mouse/touch position, 0..1 normalized, origin bottom-left
 *   uniform float u_aspect;        // width / height
 *
 * Add extra uniforms via setUniform(). Supported types: float, vec2, vec3, vec4, int.
 */
export class ShaderCanvas {
  private _gl: WebGL2RenderingContext;
  private program: WebGLProgram | null = null;

  /** True once the shader program has been compiled and linked. */
  get isShaderReady(): boolean {
    return this.program !== null;
  }
  private vao: WebGLVertexArrayObject | null = null;
  /**
   * Uniform locations cached per program. `gl.getUniformLocation()` is a slow
   * synchronous driver round-trip, so we query each name once per program and
   * reuse it across frames. Keyed by program (locations are program-specific)
   * and stores `null` too, so missing uniforms aren't re-queried every draw.
   */
  private uniformCache: Map<
    WebGLProgram,
    Map<string, WebGLUniformLocation | null>
  > = new Map();
  private pendingUniforms: Map<string, number[]> = new Map();
  /** Expose the pending-uniforms map for read-only iteration (used by Tweaks
   *  to auto-discover runtime uniforms). */
  /** The value a uniform was last given, built-ins included. */
  getUniformValue(name: string): readonly number[] | undefined {
    return this.lastUniformValues.get(name);
  }

  getPendingUniforms(): ReadonlyMap<string, readonly number[]> {
    return this.pendingUniforms as ReadonlyMap<string, readonly number[]>;
  }
  /** The raw fragment shader source currently loaded, if any. */
  fragSource = "";
  /** Last value applied for each uniform — see applyUniform. */
  private readonly lastUniformValues = new Map<string, number[]>();
  /** The fragment source with all #include directives resolved. */
  resolvedSource = "";

  audioPlaying = true;
  followVideoClock = false;

  private audioTransport = new AudioTransport();
  private audioTextures = new Map<string, AudioTextureSource>();
  private combinedAudio = new Map<string, InstanceType<typeof CombinedAudioTexture>>();
  private demoMutedAudio = new Set<string>();
  demoAudioOverrides?: Readonly<Record<string, DemoSketchAudioSettings>>;
  demoAudioMix?: (channel: number) => { sources: Iterable<AudioMixSource>; time: number; playing: boolean; sampleRate: number } | undefined;

  private additionalTextures: Map<
    string,
    { texture: WebGLTexture; unit: number; url: string; colorSpace?: "srgb" | "data" }
  > = new Map();
  /** In-flight setTexture() loads: sampler name → the url currently loading.
   *  Backs setTexture()'s dedup + last-request-wins supersession. */
  private _pendingTextureLoads: Map<string, string> = new Map();
  /** URLs whose image load failed. Never retried — see guard 4 in setTexture(). */
  private _failedTextureUrls: Set<string> = new Set();
  private _textureSources = new Map<string, string>();
  private _urlMedia = new Map<string, UrlMedia>();
  private _urlMediaAbort = new Map<string, AbortController>();
  private _urlMediaLoads = new Map<string, Promise<void>>();
  private _urlMediaGeneration = new Map<string, number>();
  private _urlMediaSerial = 0;
  private mediaPlaybackGeneration = 0;
  private _urlMediaRefresh = new Map<string, number>();
  private webcam: Webcam;
  /** Cube map textures loaded from a URL and bound as samplerCube uniforms. */
  private additionalCubeTextures: Map<
    string,
    { texture: WebGLTexture; unit: number; url: string }
  > = new Map();
  private cubeTexturePromise: Promise<void> = Promise.resolve();
  /**
   * Builds a cubemap WebGLTexture from an equirectangular image URL. Injected by
   * a renderer extension. Until one is supplied, cube requests are deferred.
   */
  private equirectConverter:
    ((url: string) => Promise<WebGLTexture | null>) | null = null;
  private pendingCubeTextures: { uniformName: string; url: string }[] = [];
  private nextTextureUnit = 2;

  /**
   * Two 1×1 placeholder textures (one 2D, one cube) parked on two reserved,
   * never-otherwise-used texture units. Before every draw, EVERY sampler in the
   * program is first pointed at the placeholder unit matching its type; the real
   * binding loops then override the samplers we actually have. This makes any
   * sampler that hasn't been given a texture yet — a sketch's `u_texture*` while
   * its image is still loading, or `u_sky1` before the cubemap finishes building
   * — resolve to a valid, correctly-typed unit instead of falling back to the
   * default unit 0. Without it two failure modes appear on the first few frames:
   *   • unit 0 still holds a first-pass FBO attachment → the first-pass draw
   *     samples the target it renders into (WebGL "feedback loop" error), and
   *   • an unbound samplerCube and an unbound sampler2D both default to unit 0
   *     ("GL_INVALID_OPERATION: two textures of different types use the same
   *     sampler location").
   */
  private _dummyTexture: WebGLTexture | null = null;
  private _dummyCubeTexture: WebGLTexture | null = null;
  private _dummyUnits: { tex2D: number; cube: number } | null = null;
  /** Sampler uniforms per program: their location + whether they're a cube. */
  private _samplerUniformCache: Map<
    WebGLProgram,
    { loc: WebGLUniformLocation; isCube: boolean; size: number }[]
  > = new Map();

  private getDummyTexture(): WebGLTexture {
    if (this._dummyTexture) return this._dummyTexture;
    const gl = this._gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this._dummyTexture = tex;
    return tex;
  }

  private getDummyCubeTexture(): WebGLTexture {
    if (this._dummyCubeTexture) return this._dummyCubeTexture;
    const gl = this._gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
    const px = new Uint8Array([0, 0, 0, 255]);
    for (let f = 0; f < 6; f++) {
      gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA, 1, 1, 0,
        gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this._dummyCubeTexture = tex;
    return tex;
  }

  /** The two reserved units for the placeholder textures: the top two fragment
   *  texture units, which the sketch/first-pass texture units (starting at 2,
   *  plus 10/11 for the first pass) never reach in practice. */
  private getDummyUnits(): { tex2D: number; cube: number } {
    if (this._dummyUnits) return this._dummyUnits;
    const max = this._gl.getParameter(
      this._gl.MAX_TEXTURE_IMAGE_UNITS,
    ) as number;
    this._dummyUnits = { tex2D: max - 1, cube: max - 2 };
    return this._dummyUnits;
  }

  /** Active sampler uniforms of a program (cached; cleared on shader reload). */
  private getSamplerUniforms(
    program: WebGLProgram,
  ): { loc: WebGLUniformLocation; isCube: boolean; size: number }[] {
    const cached = this._samplerUniformCache.get(program);
    if (cached) return cached;
    const gl = this._gl;
    const list: { loc: WebGLUniformLocation; isCube: boolean; size: number }[] =
      [];
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const isCube =
        info.type === gl.SAMPLER_CUBE || info.type === gl.SAMPLER_CUBE_SHADOW;
      const is2D =
        info.type === gl.SAMPLER_2D || info.type === gl.SAMPLER_2D_SHADOW;
      if (!isCube && !is2D) continue;
      // Array samplers report a name like "u_foo[0]"; the base name locates the
      // whole array so uniform1iv can set every element.
      const baseName = info.name.replace(/\[0\]$/, "");
      const loc = gl.getUniformLocation(program, baseName);
      if (!loc) continue;
      list.push({ loc, isCube, size: info.size });
    }
    this._samplerUniformCache.set(program, list);
    return list;
  }

  /** Expose the WebGL2 context for advanced renderer extensions. */
  get webglContext(): WebGL2RenderingContext {
    return this._gl;
  }

  /**
   * Externally-managed textures bound as sampler2D uniforms during every draw call.
   * Added via setTextureGL(). The caller owns the texture lifecycle.
   */
  private externalTextures: Map<
    string,
    { texture: WebGLTexture; unit: number }
  > = new Map();

  /**
   * Externally-managed CUBE map textures bound as samplerCube uniforms.
   * Same lifecycle as externalTextures, but bound as TEXTURE_CUBE_MAP.
   */
  private externalCubeTextures: Map<
    string,
    { texture: WebGLTexture; unit: number }
  > = new Map();

  private _resizeObserver: ResizeObserver | null = null;

  public time = 0;
  playbackSettings = normalizeSketchPlayback();
  playbackFadeOverride: number | null = null;

  get playbackFade(): number {
    return this.playbackFadeOverride ?? sketchPlaybackFade(this.time, this.playbackSettings);
  }

  public mouseX = 0.5;
  public mouseY = 0.5;
  /** 1 while a pointer/mouse button is held down, 0 otherwise (uniform u_mouseButton). */
  public mouseButton = 0;
  public interaction: Interaction | null = null;
  /** Cumulative drag offset in aspect-correct sketch coordinates, fed into u_drag. */
  public dragX = 0;
  public dragY = 0;
  public scrollX = 0;
  public scrollY = 0;
  public zoomTowardsMouseX = 0;
  public zoomTowardsMouseY = 0;
  public zoomTowardsMouseScale = 1;
  public fps = 0;
  public simulateTilt = false;
  public fixedPassResolution: number | null = null;
  public maxResolution: number | null = 1920;

  /**
   * Per-pass render settings. Each pass has an `enabled` toggle (skip
   * processing entirely) and an absolute `downsample` factor (1 = full
   * resolution, 0.5 = half) applied to the base canvas size.
   *
   * Pass keys:
   *   main      — the main/first pass (renders main()).
   *   second    — the second pass (main_pass_two()), only in TwoPass mode.
   *   geoColor  — extension-provided geometry colour (+ normals).
   *   geoDepth  — extension-provided packed geometry depth.
   *   cubeColor — scene cubemap colour.
   *   cubeDepth — scene cubemap packed depth.
   */
  public passSettings: Record<PassKey, PassSetting> = {
    main: { enabled: true, downsample: 1, mipmaps: false, capResolution: true },
    mainData: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
      capResolution: true,
    },
    second: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
      capResolution: true,
    },
    geoColor: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
    },
    geoDepth: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
    },
    geoNormals: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
    },
    cubeColor: { enabled: true, downsample: 1, mipmaps: false },
    cubeDepth: {
      enabled: true,
      downsample: 1,
      overrideResolution: false,
      mipmaps: false,
    },
  };

  /**
   * Effective downsample for a pass. Passes that don't override their
   * resolution inherit (recursively) the pass they follow: second→main,
   * geoColor→main, geoDepth→geoColor, cubeDepth→cubeColor.
   */
  effectiveDownsample(key: PassKey): number {
    const s = this.passSettings[key];
    if (!s.overrideResolution) {
      // The data buffer follows the colour buffer unless overridden.
      if (key === "mainData") return this.effectiveDownsample("main");
      if (key === "second") return this.effectiveDownsample("main");
      if (key === "geoDepth") return this.effectiveDownsample("geoColor");
      if (key === "geoNormals") return this.effectiveDownsample("geoColor");
      if (key === "cubeDepth") return this.effectiveDownsample("cubeColor");
    }
    return s.downsample;
  }

  /**
   * The configurable passes available for the current experiment, in display
   * order, each carrying its label. The dev panel builds its per-pass config
   * folders from this list, so it always matches what the experiment uses.
   */
  getPasses(): PassInfo[] {
    const passes: PassInfo[] = [
      { key: "main", label: this._pass?.colorLabel || "Main", follows: false },
    ];
    if (this.hasSecondPass) {
      passes.push(
        {
          key: "mainData",
          label: this._pass?.dataLabel || "Main (Depth+Data)",
          follows: true,
        },
        {
          key: "second",
          label: this._pass?.screenLabel || "Second",
          follows: true,
        },
      );
    }
    if (this.hasGeoPass) {
      // Labels come from the geo passes themselves (uniformName/label live on
      // the pass). geoDepth/geoNormals follow geoColor's resolution.
      const geo = this._pass?.geoPasses ?? [
        { key: "geoColor" as PassKey, label: "Geo (Color)" },
        { key: "geoDepth" as PassKey, label: "Geo (Depth)" },
        { key: "geoNormals" as PassKey, label: "Geo (Normals)" },
      ];
      for (const g of geo) {
        passes.push({
          key: g.key,
          label: g.label,
          follows: g.key !== "geoColor",
        });
      }
    }
    if (this.hasGeoPassCubemap) {
      passes.push(
        { key: "cubeColor", label: "Cubemap Color", follows: false },
        { key: "cubeDepth", label: "Cubemap Depth", follows: true },
      );
    }
    return passes;
  }

  /**
   * The textures viewable in the debug-view selector for the current
   * experiment, using the same labels as the pass config folders so the two
   * lists stay 1:1. "None" (0) is always first.
   */
  getDebugViews(): DebugView[] {
    const views: DebugView[] = [{ label: "None", mode: 0 }];
    // Debug mode id per pass key (consumed by the debug shader for unpacking).
    const modeByKey: Partial<Record<PassKey, number>> = {
      main: 1,
      mainData: 2,
      second: 3,
      geoColor: 4,
      geoDepth: 5,
      geoNormals: 6,
      cubeColor: 7,
      cubeDepth: 8,
    };
    for (const p of this.getPasses()) {
      const mode = modeByKey[p.key];
      if (mode !== undefined) views.push({ label: p.label, mode });
    }
    return views;
  }

  /** The pass whose output reaches the screen (drives the canvas resolution). */
  private get screenPassKey(): PassKey {
    return this.hasSecondPass ? "second" : "main";
  }

  /**
   * Multiplier applied to the on-screen canvas resolution. Derived from the
   * downsample of whichever pass terminates at the screen. Kept as an accessor
   * for backward compatibility with existing call sites.
   */
  get pixelScale(): number {
    return this.effectiveDownsample(this.screenPassKey);
  }
  set pixelScale(value: number) {
    this.passSettings[this.screenPassKey].downsample = value;
  }

  /** Base canvas pixel size (device pixels, before any downsample). */
  basePixelSize(): { width: number; height: number } {
    // A forced capture size is authoritative here too. The passes must be
    // sized to what is being captured, not to however large the preview
    // happens to be on screen — otherwise resizing the window changes the
    // pass resolution, and with it the look, while you are setting a capture
    // up. When a crop viewport is set, that is the real framed size, so the
    // passes take its dimensions rather than the full output's.
    if (this.captureSize) {
      const v = this.captureViewport;
      return this.limitResolution(
        Math.max(1, Math.round(v ? v.w : this.captureSize.width)),
        Math.max(1, Math.round(v ? v.h : this.captureSize.height)),
      );
    }

    const dpr = window.devicePixelRatio || 1;
    // Attached canvas: device pixels = CSS size × dpr. Detached/offscreen canvas
    // (clientWidth 0, e.g. the thumbnail-capture canvas) has no layout size, so
    // its drawing-buffer (canvas.width/height) is already the device-pixel size —
    // use it directly. Matches resize()'s clientWidth===0 fallback; otherwise the
    // pass FBOs would collapse to 1px and render blank thumbnails.
    return this.limitResolution(
      Math.max(
        1,
        this.canvas.clientWidth
          ? Math.floor(this.canvas.clientWidth * dpr)
          : this.canvas.width,
      ),
      Math.max(
        1,
        this.canvas.clientHeight
          ? Math.floor(this.canvas.clientHeight * dpr)
          : this.canvas.height,
      ),
    );
  }

  private limitResolution(width: number, height: number): { width: number; height: number } {
    const scale = this.captureFullRes || this.maxResolution === null ? 1 : Math.min(1, this.maxResolution / Math.max(width, height));
    return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
  }

  /** Absolute device-pixel size for a given pass (base × its downsample). */
  passPixelSize(key: PassKey): { width: number; height: number } {
    const base = this.basePixelSize();
    // A capture at full resolution ignores every pass's downsample: those
    // settings exist to keep a sketch interactive while you work on it, and
    // that trade is the wrong one when the frame is going into a file. The
    // resolution cap below is skipped for the same reason.
    const s = this.captureFullRes ? 1 : this.effectiveDownsample(key);
    let width = Math.max(1, Math.floor(base.width * s));
    let height = Math.max(1, Math.floor(base.height * s));
    if (!this.captureFullRes && this.fixedPassResolution !== null) {
      const aspectRatio = width / height;
      width = this.fixedPassResolution;
      height = Math.max(1, Math.floor(width / aspectRatio));
    }

    if (!this.captureFullRes) return this.limitResolution(width, height);

    return { width, height };
  }

  /** Rendering mode of the registered pass, set via attachPass(pass, mode). */
  private _passMode: PassMode = PassMode.Single;
  private secondPassProgram: WebGLProgram | null = null;

  /** True when the registered pass uses the two-pass (composite) pipeline. */
  get hasSecondPass(): boolean {
    return this._passMode === PassMode.TwoPass;
  }

  /** When true, externally-managed geo pass textures (u_pass_geo_*) are
   *  bound during every draw call. Independent of the pass mode.
   *  The pass is rendered only when the active extension requests it. */
  useGeoPass = true;

  /** True when a geo pass is actually in use — i.e. an attached pass has
   *  registered geo textures. Used to decide whether
   *  to surface geo pass controls/debug views. */
  get hasGeoPass(): boolean {
    return Boolean(this._pass?.geoPasses?.length);
  }

  /** True when the current pass was configured with a scene cubemap. Tracks the
   *  config (set in setPass) rather than the lazily-bound cube texture, so the
   *  dev panel's pass list is stable from the moment the experiment loads — the
   *  cube texture itself only registers on the first render. */
  private _cubemapConfigured = false;
  get hasGeoPassCubemap(): boolean {
    return this._cubemapConfigured;
  }

  /**
   * Debug view mode — overrides the screen output with a raw texture.
   *   0 = off (normal rendering)
   *   1 = First Pass (Color)
   *   2 = First Pass (Data)
   *   3 = Second Pass (Color) — same as 0
   *   4 = Geo Pass (Color)
   *   5 = Geo Pass (Depth)
   *   6 = Geo Pass (Normals)
   *   7 = Geo Pass (Cubemap Color)
   *   8 = Geo Pass (Cubemap Depth)
   */
  debugView = 0;
  private _debugCubeProgram: WebGLProgram | null = null;
  private _debugProgram: WebGLProgram | null = null;

  /**
   * ShaderPass managed by the experiment.  When set, the two‑pass pipeline
   * renders into this pass's FBO and samples its textures.
   */
  private _pass: CanvasPass | null = null;
  frameFeedback = false;
  private _prevColorMipmaps = false;
  private _prevDataMipmaps = false;
  /** In single-pass mode, the downsampled color texture (if downsample < 1). */
  private _singlePassColor: RenderTexture | undefined;

  /** The render pass owned by the canvas (geo + FBO), or null if none. */
  get geoPass(): CanvasPass | null {
    return this._pass;
  }

  /**
   * Create and register the render pass for this experiment, selecting its
   * rendering mode. The canvas owns the pass and disposes it on teardown.
   *   PassMode.Single  — main() renders straight to the screen.
   *   PassMode.TwoPass — main() renders into the pass FBO, then
   *                      main_pass_two() composes the final output.
   *
   * Returns the created pass (also reachable via `canvas.geoPass`). Call this
   * BEFORE loadShader() so the second-pass program is built for the mode and
   * the geo textures survive the shader's texture reset.
   */
  attachPass(pass: CanvasPass, mode: PassMode, cubemapConfigured = false): CanvasPass {
    this._pass?.dispose();
    this._pass = pass;
    this._passMode = mode;
    pass.setTextureUnits(this.nextTextureUnit++, this.nextTextureUnit++, this.nextTextureUnit++);
    pass.setFeedbackEnabled(this.frameFeedback);
    this._cubemapConfigured = cubemapConfigured;
    // Label the pass textures here, where we know the mode. The dev panel reads
    // these back via getPasses() / getDebugViews().
    pass.setLabels(
      mode === PassMode.TwoPass ? "Main (Color)" : "Main",
      "Main (Depth+Data)",
      "Second",
    );
    // The pass FBO is sized on the first render() via ensureSize(), respecting
    // the `main` pass downsample. No eager resize needed here.
    return pass;
  }

  /** Dispose & detach the current pass (call when tearing down an experiment). */
  clearPass(): void {
    this._pass?.dispose();
    this._pass = null;
    this._passMode = PassMode.Single;
    this.frameFeedback = false;
    this._cubemapConfigured = false;
  }

  setFrameFeedback(value: boolean): void {
    this.frameFeedback = value;
    this._pass?.setFeedbackEnabled(value);
  }

  resetFrameFeedback(): void {
    this._pass?.resetFeedback();
  }

  private extParallel: { COMPLETION_STATUS_KHR: number } | null = null;
  private pendingRecompile: {
    program: WebGLProgram;
    vs: WebGLShader;
    fs: WebGLShader;
    fragSource: string;
    resolvedSource: string;
    pointMode: string;
    onReady: () => void;
    onError?: (message: string) => void;
    onCancel?: () => void;
  } | null = null;

  /**
   * Optional callback fired when an async recompile succeeds.
   * The dev-panel Debug module uses this to clear previous errors.
   */
  onRecompileSuccess: (() => void) | null = null;

  /**
   * Optional callback fired when an async recompile fails (link error).
   * The dev-panel Debug module hooks into this to surface errors in-viewport.
   */
  onRecompileError: ((message: string) => void) | null = null;
  onTextureLoadError: ((uniformName: string, url: string) => void) | null = null;

  /**
   * When true (dev only — set by main.ts), {@link pollGlError} checks
   * `gl.getError()` after each frame and reports the first GL error loudly.
   * These errors (framebuffer feedback loops, bad binds) otherwise only appear
   * as easily-missed Chromium console spam. gl.getError() stalls the pipeline,
   * so this stays off in production.
   */
  debugCheckGlError = false;
  /** Fired (once per sketch) when {@link pollGlError} sees a GL error. */
  onGlError: ((message: string) => void) | null = null;
  /** Report each sketch's first GL error only; reset on shader load. */
  private _glErrorReported = false;

  /** Expose the underlying canvas element for drag-physics normalisation. */
  get canvasEl(): HTMLCanvasElement {
    return this.canvas;
  }

  readPixels(): Uint8Array {
    const pixels = new Uint8Array(this.canvas.width * this.canvas.height * 4);
    this._gl.readPixels(
      0,
      0,
      this.canvas.width,
      this.canvas.height,
      this._gl.RGBA,
      this._gl.UNSIGNED_BYTE,
      pixels,
    );
    const row = this.canvas.width * 4;
    for (let y = 0; y < this.canvas.height / 2; y++) {
      const other = this.canvas.height - 1 - y;
      const top = pixels.slice(y * row, (y + 1) * row);
      pixels.copyWithin(y * row, other * row, (other + 1) * row);
      pixels.set(top, other * row);
    }
    return pixels;
  }

  constructor(
    private canvas: HTMLCanvasElement,
    options: { preserveDrawingBuffer?: boolean; observeResize?: boolean } = {},
  ) {
    // `preserveDrawingBuffer` keeps the rendered image readable by toDataURL()
    // after the draw call (used for offline thumbnail capture). It carries a
    // small perf cost, so the live canvas leaves it off.
    const gl = canvas.getContext("webgl2", {
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    if (!gl) {
      throw new Error("WebGL2 not supported");
    }

    this._gl = gl;
    this.webcam = new Webcam(gl, () => this.nextTextureUnit++);
    this.extParallel =
      (gl.getExtension("KHR_parallel_shader_compile") as {
        COMPLETION_STATUS_KHR: number;
      } | null) ?? null;
    this.setupQuad();
    this.resize();
    if (options.observeResize !== false) {
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(canvas);
    }
  }

  /**
   * Inject an equirect→cubemap converter. Any cube texture requested before
   * this was available is built now.
   */
  setEquirectConverter(
    fn: ((url: string) => Promise<WebGLTexture | null>) | null,
  ): void {
    this.equirectConverter = fn;
    if (!fn) {
      this.additionalCubeTextures.clear();
      this.cubeTexturePromise = Promise.resolve();
      return;
    }
    const pending = this.pendingCubeTextures;
    this.pendingCubeTextures = [];
    for (const { uniformName, url } of pending) {
      void this.setTextureCube(uniformName, url);
    }
  }

  /** Load an equirectangular image, convert it to a cube map, and bind it as a
   *  samplerCube uniform (e.g. "u_sky1"). */
  async setTextureCube(uniformName: string, url: string): Promise<void> {
    const existing = this.additionalCubeTextures.get(uniformName);
    if (existing && existing.url === url) return;

    // A renderer extension may not have supplied the converter yet.
    if (!this.equirectConverter) {
      this.pendingCubeTextures = this.pendingCubeTextures.filter(
        (p) => p.uniformName !== uniformName,
      );
      this.pendingCubeTextures.push({ uniformName, url });
      return;
    }

    const converter = this.equirectConverter;
    this.cubeTexturePromise = (async () => {
      try {
        const tex = await converter(url);
        if (!tex || this.equirectConverter !== converter) return;
        const prev = this.additionalCubeTextures.get(uniformName);
        // The cubemap texture is owned by the converter — never delete it here.
        const unit = prev ? prev.unit : this.nextTextureUnit++;
        this.additionalCubeTextures.set(uniformName, { texture: tex, unit, url });
      } catch (err) {
        // A skybox that won't load (missing file, blocked request) should cost
        // you the reflection, not the sketch: leave the sampler unbound and
        // carry on. Swallowing it here also stops the rejection escaping as an
        // "Uncaught (in promise)" — sketches call this as
        // `void canvas.setTextureCube(...)`, so nothing was ever attached to
        // catch it, and the same rejection was handed out again by
        // getCubeTexturesPromise().
        console.warn(
          `Cube texture failed to load for ${uniformName} (${url}) — sampler left unbound.`,
          err,
        );
      }
    })();

    await this.cubeTexturePromise;
  }

  async prepareResources(signal?: AbortSignal, progress?: (fraction: number) => void): Promise<void> {
    const started = performance.now();
    let totalResources = 0;
    let completedResources = 0;
    let previousPending: number | null = null;
    let reported = 0;
    const report = (fraction: number) => {
      reported = Math.max(reported, fraction);
      progress?.(reported);
    };
    for (;;) {
      signal?.throwIfAborted();
      this.finalizePendingRecompile();
      this.webcam.update();
      const pending = this._pendingTextureLoads.size + this._urlMediaLoads.size + Number(!this.webcam.ready) + Number(!this.isShaderReady || !!this.pendingRecompile);
      if (previousPending === null) totalResources = Math.max(1, pending);
      else if (pending < previousPending) completedResources += previousPending - pending;
      else totalResources += pending - previousPending;
      previousPending = pending;
      report(0.85 * completedResources / totalResources);
      if (!this.pendingRecompile && !this.isShaderReady) throw new Error("Shader compilation failed");
      if (this.isShaderReady && !this.pendingRecompile && this._pendingTextureLoads.size === 0 && this._urlMediaLoads.size === 0 && this.webcam.ready) break;
      if (performance.now() - started > 60000) throw new Error("Timed out loading shader assets");
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    report(0.85);
    await this.cubeTexturePromise;
    report(0.9);
    await this.prepareUrlMedia(0);
    report(0.95);
    signal?.throwIfAborted();
    const missing = this.getUnloadedRequestedTextures().filter(name => this._textureSources.get(name) !== WEBCAM_TEXTURE_KEY);
    if (missing.length) throw new Error(`Could not load textures: ${missing.join(", ")}`);
    this.render();
    this._gl.finish();
    report(1);
  }

  dispose(): void {
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this.resetForLoad("");
    this.audioTransport.dispose();
    this.webcam.dispose();
    if (this._presentProgram) this._gl.deleteProgram(this._presentProgram);
    this._presentProgram = null;
    this.clearPass();
    this._singlePassColor?.dispose();
    this._singlePassColor = undefined;
    for (const program of [this._debugProgram, this._debugCubeProgram, this._cropBlitProgram, ...this._debugFuncPrograms.values(), ...this._graphPrograms.values(), ...this._previewPrograms]) {
      if (program) this._gl.deleteProgram(program);
    }
    if (this._graphTarget) {
      this._gl.deleteTexture(this._graphTarget.texture);
      this._gl.deleteFramebuffer(this._graphTarget.framebuffer);
    }
    for (const texture of [this._dummyTexture, this._dummyCubeTexture]) if (texture) this._gl.deleteTexture(texture);
    if (this.vao) this._gl.deleteVertexArray(this.vao);
    this.vao = null;
    this._debugFuncPrograms.clear();
    this._graphPrograms.clear();
    this._previewPrograms.clear();
  }

  getCubeTexturesPromise(): Promise<void> {
    return this.cubeTexturePromise;
  }

  /**
   * Register an externally-managed WebGL texture as a sampler2D uniform.
   * The texture must be in this ShaderCanvas's GL context.
   * Pass `null` to unregister. The caller owns creation and deletion.
   */
  setTextureGL(uniformName: string, texture: WebGLTexture | null): void {
    if (texture === null) {
      this.externalTextures.delete(uniformName);
      return;
    }
    const existing = this.externalTextures.get(uniformName);
    if (existing) {
      existing.texture = texture;
      return;
    }
    const unit = this.nextTextureUnit++;
    this.externalTextures.set(uniformName, { texture, unit });
  }

  /**
   * Register an externally-managed CUBE MAP texture as a samplerCube uniform.
   * The texture must be in this ShaderCanvas's GL context.
   * Pass `null` to unregister. The caller owns creation and deletion.
   */
  setTextureGLCube(uniformName: string, texture: WebGLTexture | null): void {
    if (texture === null) {
      this.externalCubeTextures.delete(uniformName);
      return;
    }
    const existing = this.externalCubeTextures.get(uniformName);
    if (existing) {
      existing.texture = texture;
      return;
    }
    const unit = this.nextTextureUnit++;
    this.externalCubeTextures.set(uniformName, { texture, unit });
  }

  setAudioTextureSource(uniformName: string, key: string, settings: AudioSettings): void {
    const refresh = getTextureUrlRefresh(uniformName);
    const existing = this.audioTextures.get(uniformName);
    if (existing?.key === key && existing.refresh === refresh) {
      existing.settings = settings;
      return;
    }
    this.audioTextures.get(uniformName)?.dispose();
    const source = new AudioTextureSource(uniformName, key, refresh, settings, this.audioTransport);
    this.audioTextures.set(uniformName, source);
    source.setClipMuted(this.demoMutedAudio.has(uniformName));
    setTextureUrlFailure(uniformName);
    const gl = this._gl;
    let entry = this.additionalTextures.get(uniformName);
    if (!entry) {
      const texture = gl.createTexture();
      if (!texture) return;
      entry = { texture, unit: this.nextTextureUnit++, url: key };
      this.additionalTextures.set(uniformName, entry);
    }
    entry.url = key;
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 2, 0, gl.RGBA, gl.FLOAT, source.update(this.time, this.audioPlaying));
    if (key && key !== "microphone") void source.start();
  }

  setTextureSource(uniformName: string, key: string, colorSpace?: "srgb" | "data"): void {
    if (MIXED_AUDIO_UNIFORMS.some(name => name === uniformName)) return;
    if (uniformName.startsWith("u_audio_")) {
      this.setAudioTextureSource(uniformName, key, audioSettings(key));
      return;
    }
    const refresh = getTextureUrlRefresh(uniformName);
    const forceRefresh = this._urlMediaRefresh.has(uniformName) && this._urlMediaRefresh.get(uniformName) !== refresh;
    const isUrl = /^(https?:|data:|blob:)/i.test(key);
    if (this._textureSources.get(uniformName) === key && (!isUrl || this._urlMediaRefresh.get(uniformName) === refresh)) {
      if (key === WEBCAM_TEXTURE_KEY) this.webcam.activate(uniformName);
      return;
    }

    this._urlMediaAbort.get(uniformName)?.abort();
    this._urlMediaAbort.delete(uniformName);
    this._urlMedia.get(uniformName)?.dispose();
    this._urlMedia.delete(uniformName);
    this._urlMediaLoads.delete(uniformName);
    const generation = ++this._urlMediaSerial;
    this._urlMediaGeneration.set(uniformName, generation);
    this._pendingTextureLoads.delete(uniformName);
    this._textureSources.set(uniformName, key);
    this._urlMediaRefresh.set(uniformName, refresh);
    setTextureUrlFailure(uniformName);
    if (isUrl && /\.hdr(?:$|[?#])/i.test(key)) {
      this.webcam.deactivate(uniformName);
      void this.setTexture(uniformName, key, colorSpace);
      return;
    }
    if (isUrl) {
      this.webcam.deactivate(uniformName);
      const controller = new AbortController();
      this._urlMediaAbort.set(uniformName, controller);
      const pending = loadUrlMedia(key, forceRefresh, controller.signal).then((media) => {
        if (this._urlMediaGeneration.get(uniformName) !== generation || this._textureSources.get(uniformName) !== key) {
          media.dispose();
          return;
        }
        const gl = this._gl;
        if (gl.isContextLost()) {
          media.dispose();
          return;
        }
        const texture = gl.createTexture();
        if (!texture) {
          media.dispose();
          setTextureUrlFailure(uniformName, key);
          return;
        }
        const existing = this.additionalTextures.get(uniformName);
        media.update(this.time);
        const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media.frame);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
          gl.generateMipmap(gl.TEXTURE_2D);
        } catch {
          gl.deleteTexture(texture);
          media.dispose();
          setTextureUrlFailure(uniformName, key);
          return;
        } finally {
          gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
        }
        if (existing) gl.deleteTexture(existing.texture);
        this.additionalTextures.set(uniformName, { texture, unit: existing ? existing.unit : this.nextTextureUnit++, url: key, colorSpace });
        this._urlMedia.set(uniformName, media);
        rememberRecentTextureUrl(key);
        syncUrlMediaPreview(uniformName, media.frame, true);
      }).catch(() => {
        if (this._urlMediaGeneration.get(uniformName) === generation && this._textureSources.get(uniformName) === key) {
          setTextureUrlFailure(uniformName, key);
          this.onTextureLoadError?.(uniformName, key);
        }
      }).finally(() => {
        if (this._urlMediaLoads.get(uniformName) === pending) this._urlMediaLoads.delete(uniformName);
        if (this._urlMediaAbort.get(uniformName) === controller) this._urlMediaAbort.delete(uniformName);
      });
      this._urlMediaLoads.set(uniformName, pending);
      return;
    }
    if (key === WEBCAM_TEXTURE_KEY) {
      this.webcam.activate(uniformName);
      const placeholder = usesBlackWebcamTexture(new URLSearchParams(location.search).get("public"))
        ? 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="1" height="1"%3E%3Cpath fill="black" d="M0 0h1v1H0z"/%3E%3C/svg%3E'
        : NO_WEBCAM_URL;
      void this.setTexture(uniformName, placeholder);
      return;
    }

    this.webcam.deactivate(uniformName);
    void splatSpriteUrl(key).then(async (url) => {
      if (this._textureSources.get(uniformName) !== key) return;
      const libraryColorSpace = textureColorSpace(key);
      const thumbnail = previewUrl(key);
      if (thumbnail !== url) {
        await this.setTexture(uniformName, thumbnail, libraryColorSpace);
        if (this._textureSources.get(uniformName) !== key) return;
      }
      await this.setTexture(uniformName, url, libraryColorSpace);
    });
  }

  private updateUrlMedia(uniformName: string, media: UrlMedia): void {
    const entry = this.additionalTextures.get(uniformName);
    if (!entry || this._gl.isContextLost()) return;
    let changed: boolean;
    try {
      changed = media.update(this.time, this.followVideoClock ? this.audioPlaying : undefined);
      syncUrlMediaPreview(uniformName, media.frame, changed);
    } catch {
      media.dispose();
      this._urlMedia.delete(uniformName);
      setTextureUrlFailure(uniformName, entry.url);
      return;
    }
    if (!changed) return;
    const gl = this._gl;
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, entry.colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, media.frame);
      gl.generateMipmap(gl.TEXTURE_2D);
    } catch {
      media.dispose();
      this._urlMedia.delete(uniformName);
      setTextureUrlFailure(uniformName, entry.url);
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    }
  }

  setDemoAudioMuted(names: Iterable<string>): void {
    this.demoMutedAudio = new Set(names);
    for (const [name, source] of this.audioTextures) source.setClipMuted(this.demoMutedAudio.has(name));
  }

  async prepareCaptureAudio(duration: number, signal?: { cancelled: boolean }) {
    const prepared: (Awaited<ReturnType<AudioTextureSource["captureAudio"]>> & { uniformName: string })[] = [];
    let failed = false;
    let failure: unknown;
    const preparation = { get cancelled() { return failed || !!signal?.cancelled; } };
    const results = await Promise.allSettled([...this.audioTextures].filter(([, source]) => source.key).map(async ([uniformName, source]) => {
      try {
        prepared.push({ ...await source.captureAudio(duration, preparation), uniformName });
      } catch (error) {
        if (!failed) failure = error;
        failed = true;
        throw error;
      }
    }));
    const rejected = results.find(result => result.status === "rejected");
    if (rejected?.status === "rejected") {
      for (const audio of prepared) audio.restore();
      throw failure;
    }
    return prepared;
  }

  audioPlaybackTime(time: number, playing: boolean, duration = this.playbackSettings.duration, followTime = false): number | null {
    return this.audioTransport.tick(time, playing, duration, followTime);
  }

  get audioPlaybackStatus(): string {
    return this.audioTransport.status;
  }

  get demoAudioStalled(): boolean {
    return this.audioTransport.demoStalled;
  }

  get demoAudioNeedsInteraction(): boolean {
    return this.audioTransport.demoNeedsInteraction;
  }

  demoAudioReady(time: number, duration: number): boolean {
    return this.audioTransport.demoReady(time, duration);
  }

  prepareDemoAudio(time: number, duration: number, signal: AbortSignal): Promise<void> {
    return this.audioTransport.prepareDemoStart(time, duration, signal);
  }

  seekAudioPlayback(time: number): void {
    this.audioTransport.seek(time);
  }

  async prepareUrlMedia(time: number): Promise<void> {
    const generation = ++this.mediaPlaybackGeneration;
    this.audioPlaying = false;
    this.audioTransport.pause();
    for (const source of this.audioTextures.values()) source.update(time, false);
    for (const media of this._urlMedia.values()) media.pause?.();
    await Promise.all(this._urlMediaLoads.values());
    if (generation !== this.mediaPlaybackGeneration) return;
    await Promise.all([...this._urlMedia.values()].map((media) => media.seek?.(time)));
    if (generation !== this.mediaPlaybackGeneration) return;
    await Promise.all([...this.audioTextures.values()].map(source => source.preparePaused(time)));
  }

  pauseUrlMedia(): void {
    this.mediaPlaybackGeneration++;
    this.audioPlaying = false;
    this.audioTransport.pause();
    for (const source of this.audioTextures.values()) source.update(this.time, false);
    for (const media of this._urlMedia.values()) media.pause?.();
  }

  resumeUrlMedia(duration = this.playbackSettings.duration): void {
    this.mediaPlaybackGeneration++;
    this.audioPlaying = true;
    this.audioTransport.seek(this.time);
    this.audioTransport.tick(this.time, true, duration);
    for (const source of this.audioTextures.values()) {
      source.setPlaybackGain(this.playbackFade);
      source.update(this.time, true);
      void source.start();
    }
    for (const media of this._urlMedia.values()) media.resume?.();
  }

  /** Load a 2D image and bind it as a sampler2D uniform */
  async setTexture(
    uniformName: string,
    url: string,
    colorSpace: "srgb" | "data" = "data",
  ): Promise<void> {
    if (/\.hdr(?:$|[?#])/i.test(url)) {
      await this.setHdrTexture(uniformName, url);
      return;
    }
    // Single source of truth for "is this texture loaded / loading?". Callers
    // (e.g. applyTweaks) fire this every frame; the dedup below makes that safe
    // and cheap, so no external "did I already request this?" cache is needed —
    // that split-brain is exactly what silently dropped textures on a sketch
    // switch. Three guards:
    //   1. already bound with this url        → nothing to do
    //   2. already loading this url           → let the in-flight load finish
    //   3. a newer url was requested meanwhile → drop this stale result
    if (this.additionalTextures.get(uniformName)?.url === url) return;
    if (this._pendingTextureLoads.get(uniformName) === url) return;
    //   4. already failed once → don't ask again. applyTweaks() re-declares
    //      every texture every frame, so without this a URL that 404s is
    //      retried at 60fps forever, one rejected promise per frame.
    if (this._failedTextureUrls.has(url)) {
      if (/^(https?:|data:|blob:)/i.test(url)) setTextureUrlFailure(uniformName, url);
      return;
    }
    this._pendingTextureLoads.set(uniformName, url);

    const img = new Image();
    // Required for textures hosted on an external origin. A
    // cross-origin image loaded without this taints the canvas, and a tainted
    // canvas makes toDataURL/toBlob/readPixels throw — which would break
    // screenshots and video export at export time, long after the load that
    // caused it. Must be set before .src. Harmless for same-origin and data:
    // URLs; the host must send Access-Control-Allow-Origin to match.
    img.crossOrigin = "anonymous";
    img.src = url;
    try {
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error(`Failed to load image: ${url}`));
      });
    } catch {
      if (this._pendingTextureLoads.get(uniformName) === url) {
        this._pendingTextureLoads.delete(uniformName);
        this.onTextureLoadError?.(uniformName, url);
      }
      // Warn once and give up on this URL rather than rethrowing. Callers use
      // `void this.setTexture(...)` from a per-frame loop, so a rejection here
      // was never caught by anything — it just printed an uncaught error every
      // frame. A texture that will not load should cost you that texture, not
      // the console. Same reasoning as setTextureCube() below.
      this._failedTextureUrls.add(url);
      if (this._textureSources.get(uniformName) === url) {
        setTextureUrlFailure(uniformName, url);
      }
      console.warn(
        `Texture failed to load for ${uniformName} (${url}) — sampler left unbound.`,
      );
      return;
    }

    // Superseded by a newer setTexture() for this sampler while we awaited, or
    // the context went away — drop this result without touching GL state.
    if (this._pendingTextureLoads.get(uniformName) !== url) return;
    const gl = this._gl;
    if (gl.isContextLost()) {
      this._pendingTextureLoads.delete(uniformName);
      return;
    }

    const tex = gl.createTexture();
    if (!tex) {
      this._pendingTextureLoads.delete(uniformName);
      return;
    }
    const flipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) as boolean;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    try {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        img,
      );
    } finally {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    }
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    // Ignore texture tiling metadata for now; loaded textures always repeat.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.generateMipmap(gl.TEXTURE_2D);

    // Re-read existing after the await: reuse its unit and free the old texture.
    const existing = this.additionalTextures.get(uniformName);
    if (existing) gl.deleteTexture(existing.texture);
    const unit = existing ? existing.unit : this.nextTextureUnit++;
    this.additionalTextures.set(uniformName, { texture: tex, unit, url });
    this._pendingTextureLoads.delete(uniformName);
  }

  private async setHdrTexture(uniformName: string, url: string): Promise<void> {
    if (this.additionalTextures.get(uniformName)?.url === url) return;
    if (this._pendingTextureLoads.get(uniformName) === url) return;
    if (this._failedTextureUrls.has(url)) return;
    this._pendingTextureLoads.set(uniformName, url);

    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(String(response.status));
      const image = new HDRLoader().parse(await response.arrayBuffer());
      if (this._pendingTextureLoads.get(uniformName) !== url) return;

      const gl = this._gl;
      if (gl.isContextLost()) {
        this._pendingTextureLoads.delete(uniformName);
        return;
      }
      const texture = gl.createTexture();
      if (!texture) throw new Error("texture");
      gl.bindTexture(gl.TEXTURE_2D, texture);
      const mipmaps = gl.getExtension("EXT_color_buffer_float") !== null;
      const rowLength = image.width * 4;
      const data = new Uint16Array(image.data.length);
      for (let y = 0; y < image.height; y++) {
        const sourceOffset = y * rowLength;
        const targetOffset = (image.height - 1 - y) * rowLength;
        data.set(image.data.subarray(sourceOffset, sourceOffset + rowLength), targetOffset);
      }
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA16F,
        image.width,
        image.height,
        0,
        gl.RGBA,
        gl.HALF_FLOAT,
        data,
      );
      gl.texParameteri(
        gl.TEXTURE_2D,
        gl.TEXTURE_MIN_FILTER,
        mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);

      const existing = this.additionalTextures.get(uniformName);
      if (existing) gl.deleteTexture(existing.texture);
      this.additionalTextures.set(uniformName, {
        texture,
        unit: existing ? existing.unit : this.nextTextureUnit++,
        url,
      });
      this._pendingTextureLoads.delete(uniformName);
    } catch {
      if (this._pendingTextureLoads.get(uniformName) === url) {
        this._pendingTextureLoads.delete(uniformName);
        this.onTextureLoadError?.(uniformName, url);
      }
      this._failedTextureUrls.add(url);
      console.warn(
        `Texture failed to load for ${uniformName} (${url}) — sampler left unbound.`,
      );
    }
  }

  /** Tear down the previous sketch's shader state. Shared by {@link loadShader}
   *  and {@link loadShaderChain}: both replace the running program(s) wholesale,
   *  and everything keyed to a program (uniform locations, sampler units,
   *  textures) has to go with it. */
  private resetForLoad(fragSource: string): void {
    this.cancelPendingRecompile();
    this._pass?.resetFeedback();
    // Clean up previous shader and second-pass resources
    if (this._chain) {
      this.disposeChain();
    } else if (this.program) {
      this._gl.deleteProgram(this.program);
      this.program = null;
    }
    if (this.secondPassProgram) {
      this._gl.deleteProgram(this.secondPassProgram);
      this.secondPassProgram = null;
    }
    // FBO / textures are managed by the experiment's ShaderPass now.

    this.uniformCache.clear();
    this._samplerUniformCache.clear();
    this.pendingUniforms.clear();
    this._knownAutoUniforms.clear();
    this.fragSource = fragSource;
    for (const [, entry] of this.additionalTextures) {
      this._gl.deleteTexture(entry.texture);
    }
    this.additionalTextures.clear();
    for (const source of this.audioTextures.values()) source.dispose();
    this.audioTextures.clear();
    this.combinedAudio.clear();
    for (const controller of this._urlMediaAbort.values()) controller.abort();
    this._urlMediaAbort.clear();
    for (const media of this._urlMedia.values()) media.dispose();
    this._urlMedia.clear();
    this._urlMediaLoads.clear();
    this._urlMediaGeneration.clear();
    this._urlMediaRefresh.clear();
    // In-flight loads target the now-cleared textures — drop them so setTexture()
    // sees a clean slate and reloads for the new sketch (a stale entry here would
    // otherwise make it think a texture is still on its way and skip the reload).
    this._pendingTextureLoads.clear();
    this._requestedTextures.clear();
    this._textureSources.clear();
    this._glErrorReported = false; // re-arm the dev GL-error check for this sketch
    // External textures are caller-managed — just clear the map, don't delete
    this.externalTextures.clear();
    this.nextTextureUnit = 2;
    this.webcam.reset();
    // Cube textures (e.g. the skybox) persist across reloads — re-reserve their
    // units against the reset counter so they don't collide with sampler2D units.
    for (const [, entry] of this.additionalCubeTextures) {
      entry.unit = this.nextTextureUnit++;
    }
    this._pass?.setTextureUnits(this.nextTextureUnit++, this.nextTextureUnit++, this.nextTextureUnit++);
    // Re-register the pass's geo textures, which were just cleared above.
    this._pass?.reattachTextures();
  }

  /** Compile and activate a new fragment shader. Call this in experiment init(). */
  loadShader(fragSource: string): void {
    this.resetForLoad(fragSource);

    this.resolvedSource = this.preprocessShader(fragSource);

    // First-pass program: when multi-pass, inject the define so common.frag
    // exposes the second output (fragData) for depth / extra data.
    // Compile via the same non-blocking path as startShaderRecompile(), so
    // the sketch's *initial* load doesn't stall the main thread waiting for
    // the driver to finish linking (previously the dominant cost of a first
    // page load). finalizePendingRecompile() — called every render() — picks
    // this up once ready: it assigns this.program, rebuilds the second pass
    // if any, and reports success/failure via the same callbacks used for
    // hot-reload.
    this.queueShaderRecompile(fragSource, this.resolvedSource, () => {});
  }


  /**
   * Compile and activate a chain of fragment shaders. Each entry is its own
   * file and its own program, run in order once per frame; every pass but the
   * last renders into a texture the later ones can sample, and the last one
   * produces the picture.
   *
   * This is the shape a multi-pass Shadertoy already has (Buffer A → B → C →
   * Image), and porting one is meant to be mechanical: each tab stays a
   * separate file with its own `mainImage`, and names its inputs with its own
   * `#define iChannel0 u_pass_<name>` at the top.
   *
   * A pass is sampled by the ones after it as `u_pass_<name>` — the `u_pass_`
   * prefix is load-bearing, since UniformParser uses it to tell a pass texture
   * from a texture the panel should offer a picker for. Sampling a *later*
   * pass is not possible: only already-rendered targets are bound, which is
   * also what keeps a pass from reading the target it is drawing into.
   *
   * The whole chain renders at the `main` pass resolution, so the existing
   * downsample control scales all of it, and the final target is blitted to
   * the canvas exactly as the single-pass path does.
   *
   * Call this in `init()` instead of {@link loadShader} — the two are
   * alternatives, and whichever ran last is the one that renders.
   */
  loadShaderChain(specs: ChainPassSpec[]): void {
    if (specs.length === 0) {
      throw new Error("[ShaderCanvas] loadShaderChain() needs at least one pass");
    }
    const seen = new Set<string>();
    for (const s of specs) {
      if (seen.has(s.name)) {
        throw new Error(
          `[ShaderCanvas] Duplicate chain pass name "${s.name}" — each pass is bound to u_pass_${s.name}, so names must be unique.`,
        );
      }
      seen.add(s.name);
    }

    this.resetForLoad(specs.map((s) => s.source).join("\n"));
    this.resolvedSource = this.chainParseSource(specs);

    const chain: ChainPass[] = [];
    try {
      for (const spec of specs) {
        chain.push({
          name: spec.name,
          source: spec.source,
          program: this.compileProgram(
            VERT_SOURCE,
            this.preprocessShader(spec.source),
          ),
          target: new RenderTexture(this._gl, "color"),
          unit: this.nextTextureUnit++,
          hdr: spec.hdr ?? false,
          mipmaps: spec.mipmaps ?? false,
        });
      }
    } catch (err) {
      // A later pass failing to compile would otherwise leave the earlier
      // programs and their texture units orphaned.
      for (const p of chain) {
        if (p.program) this._gl.deleteProgram(p.program);
        p.target?.dispose();
      }
      this.onRecompileError?.(err instanceof Error ? err.message : String(err));
      throw err;
    }

    this._chain = chain;
    this.program = chain[chain.length - 1].program;
    this.onRecompileSuccess?.();
  }

  /** True while a pass chain (rather than a single shader) is driving the canvas. */
  get hasChain(): boolean {
    return this._chain !== null;
  }

  /**
   * The source UniformParser and the code panel see for a chain: every pass
   * expanded, concatenated, with repeat `uniform` declarations dropped.
   *
   * The dedupe is the point. Each pass includes common.frag, so a naive
   * concatenation declares `u_time` (and everything beside it) once per pass,
   * and UniformParser pushes a meta per occurrence — the panel would show four
   * copies of every control. Keeping the first declaration of each name gives
   * the union of the chain's uniforms, which is exactly what the panel should
   * drive: `applyUniform` is a no-op against a program that doesn't declare a
   * given name, so one control can feed whichever passes use it.
   */
  private chainParseSource(specs: ChainPassSpec[]): string {
    const declared = new Set<string>();
    return specs.map(spec => {
      const source = this.preprocessShader(spec.source);
      const duplicates = scanUniformDeclarations(source).filter(({ name }) => {
        if (declared.has(name)) return true;
        declared.add(name);
        return false;
      });
      return removeUniformDeclarations(source, duplicates);
    }).join("\n");
  }

  /**
   * Recompile every pass of the running chain from its stored source. Used by
   * hot-reload: the sources are unchanged, but the include files they expand
   * may not be, so re-running preprocessShader picks up the edit.
   *
   * Programs are swapped only once all of them have compiled, so a syntax error
   * mid-edit leaves the previously running chain on screen rather than a
   * half-updated one.
   */
  recompileChain(): void {
    if (!this._chain) return;
    const built: WebGLProgram[] = [];
    try {
      for (const pass of this._chain) {
        built.push(
          this.compileProgram(VERT_SOURCE, this.preprocessShader(pass.source)),
        );
      }
    } catch (err) {
      for (const p of built) this._gl.deleteProgram(p);
      this.onRecompileError?.(err instanceof Error ? err.message : String(err));
      throw err;
    }
    this._chain.forEach((pass, i) => {
      if (pass.program) this._gl.deleteProgram(pass.program);
      pass.program = built[i];
    });
    this.uniformCache.clear();
    this._samplerUniformCache.clear();
    this.resolvedSource = this.chainParseSource(this._chain);
    this.program = this._chain[this._chain.length - 1].program;
    this.onRecompileSuccess?.();
  }

  private _chain: ChainPass[] | null = null;

  private disposeChain(): void {
    if (!this._chain) return;
    for (const p of this._chain) {
      if (p.program) this._gl.deleteProgram(p.program);
      p.target?.dispose();
    }
    this._chain = null;
    this.program = null;
  }

  /** Run the chain: every pass into its own target, then blit the last to the
   *  canvas. Mirrors the single-pass path's present logic so downsample and
   *  crop behave identically. */
  private renderChain(
    crop: { x: number; y: number; w: number; h: number } | null,
    screenW: number,
    screenH: number,
  ): void {
    const gl = this._gl;
    const chain = this._chain!;
    const size = this.passPixelSize("main");

    for (let i = 0; i < chain.length; i++) {
      const pass = chain[i];
      const target = pass.target!;
      target.hdr = pass.hdr;
      // The final pass is what reaches the screen; a mip chain on it would be
      // built and never sampled.
      target.mipmaps = i < chain.length - 1 && pass.mipmaps;
      target.ensureSize(size.width, size.height);

      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
      gl.viewport(0, 0, size.width, size.height);
      gl.clear(gl.COLOR_BUFFER_BIT);

      this.drawWithProgram(
        pass.program!,
        () => {
          // Only passes already rendered this frame — which is also what stops
          // a pass sampling the target it is currently drawing into.
          for (let j = 0; j < i; j++) {
            const src = chain[j];
            gl.activeTexture(gl.TEXTURE0 + src.unit);
            gl.bindTexture(gl.TEXTURE_2D, src.target!.texture);
            const loc = this.getUniformLocation(`u_pass_${src.name}`);
            if (loc) gl.uniform1i(loc, src.unit);
          }
        },
        size,
      );

      target.generateMipmaps();
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, screenW, screenH);
    const out = chain[chain.length - 1].target!.texture;
    if (crop) this._blitTextureCropped(out, crop);
    else this._blitTextureToScreen(out);
  }

  /** Start a non-blocking shader recompile using KHR_parallel_shader_compile.
   *  The onReady callback fires (inside render()) once the new program is linked.
   *  Falls back to synchronous compile when the extension is unavailable. */
  startShaderRecompile(
    fragSource: string,
    onReady: () => void,
    onError: (message: string) => void,
    onCancel?: () => void,
  ): void {
    const resolvedSource = this.preprocessShader(fragSource);
    if (this.setPointCoordinates(fragSource, resolvedSource)) {
      onReady();
      return;
    }
    this.queueShaderRecompile(fragSource, resolvedSource, onReady, onError, onCancel);
  }

  updatePointCoordinates(fragSource: string): boolean {
    const previousMap = this.shaderLineMap;
    const resolvedSource = this.preprocessShader(fragSource);
    if (this.setPointCoordinates(fragSource, resolvedSource)) return true;
    this.shaderLineMap = previousMap;
    return false;
  }

  private setPointCoordinates(fragSource: string, resolvedSource: string): boolean {
    if (!this.program || this.pendingRecompile || this._pointProgramMode !== `${this.hasSecondPass}:${this.frameFeedback}` || resolvedSource === this.resolvedSource || pointCoordinateSource(resolvedSource) !== pointCoordinateSource(this.resolvedSource)) return false;
    this.fragSource = fragSource;
    this.resolvedSource = resolvedSource;
    return true;
  }

  private cancelPendingRecompile(): void {
    const pending = this.pendingRecompile;
    if (!pending) return;
    this.pendingRecompile = null;
    this._gl.deleteShader(pending.vs);
    this._gl.deleteShader(pending.fs);
    this._gl.deleteProgram(pending.program);
    pending.onCancel?.();
  }

  private queueShaderRecompile(
    fragSource: string,
    resolvedSource: string,
    onReady: () => void,
    onError?: (message: string) => void,
    onCancel?: () => void,
  ): void {
    this.cancelPendingRecompile();

    // When multi-pass, inject the define for the first-pass program
    const defines = [
      this.hasSecondPass ? "#define USE_SECOND_PASS 1" : "",
      this.frameFeedback ? "#define USE_FRAME_FEEDBACK 1" : "",
    ].filter(Boolean).join("\n");
    const firstPassSource = defines
      ? resolvedSource.replace(/(#version[^\n]+\n)/, `$1${defines}\n`)
      : resolvedSource;

    const { program, vs, fs } = this.createProgramAsync(
      VERT_SOURCE,
      firstPassSource,
    );
    this.pendingRecompile = {
      program,
      vs,
      fs,
      fragSource,
      resolvedSource,
      pointMode: `${this.hasSecondPass}:${this.frameFeedback}`,
      onReady,
      onError,
      onCancel,
    };

    if (!this.extParallel) {
      this.finalizePendingRecompile();
    }
  }

  /** Compile the second-pass program from the same resolved source.
   *  Renames the original main() to main_first_pass() and appends a
   *  wrapper main() that calls main_pass_two(). */
  private setupSecondPass(): string | null {
    // Replace the first occurrence of 'void main(...)' with 'void main_first_pass(...)'
    // then append a new main() that calls main_pass_two().
    // Using a simple string search to avoid regex escape-character issues.
    const defines = [
      "#define USE_SECOND_PASS 1",
      this.frameFeedback ? "#define USE_FRAME_FEEDBACK 1" : "",
    ].filter(Boolean).join("\n");
    const source = this.resolvedSource.replace(
      /(#version[^\n]+\n)/,
      `$1${defines}\n`,
    );
    const searchStr = "void main(";
    const replaceStr = "void main_first_pass(";
    const idx = source.indexOf(searchStr);
    if (idx === -1) {
      return "Could not find main() for second pass.";
    }
    const secondSource =
      source.slice(0, idx) +
      replaceStr +
      source.slice(idx + searchStr.length) +
      "\n\nvoid main() { main_pass_two(); }\n";

    if (this.secondPassProgram) {
      this._gl.deleteProgram(this.secondPassProgram);
      this.secondPassProgram = null;
    }
    try {
      this.secondPassProgram = this.compileProgram(VERT_SOURCE, secondSource);
      console.log(
        "[ShaderCanvas] Second-pass program compiled OK (",
        secondSource.length,
        "chars )",
      );
      return null;
    } catch (e) {
      console.error("[ShaderCanvas] Second-pass compile FAILED:", e);
      // Log first 200 chars of the generated source for diagnosis
      console.error(
        "[ShaderCanvas] Second-pass source head:",
        secondSource.slice(0, 200),
      );
      return e instanceof Error ? e.message : String(e);
    }
  }

  // FBO + textures are managed externally via ShaderPass now.

  /** Full-screen draw with the given program.
   *  Applies all standard + pending uniforms, then calls extraBindings
   *  (used to bind the pass-1 texture for the second pass). */
  private drawWithProgram(
    program: WebGLProgram,
    extraBindings?: () => void,
    renderSize?: { width: number; height: number },
  ): void {
    const gl = this._gl;
    this.program = program;
    gl.useProgram(program);
    // No uniformCache.clear() here: the cache is keyed per program, so locations
    // persist across draws/frames instead of being re-queried from the driver.

    // Resolution of the actual render target (the FBO may differ from screen).
    const resW = renderSize?.width ?? this.canvas.width;
    const resH = renderSize?.height ?? this.canvas.height;
    // u_pixelScale is this pass's downsample relative to the base canvas size,
    // derived from the real target size so it always matches u_resolution (each
    // pass may render at a different resolution).
    const base = this.basePixelSize();
    const passScale = base.width > 0 ? resW / base.width : 1;

    this.applyInteractionUniforms();
    this.applyUniform("u_time", [this.time]);
    this.applyUniform("u_duration", [this.playbackSettings.duration]);
    this.applyUniform("u_resolution", [resW, resH]);
    this.applyUniform("u_pixelScale", [passScale]);
    this.applyUniform("u_mouse", [this.mouseX, this.mouseY]);
    this.applyUniform("u_mouseButton", [this.mouseButton]);
    this.applyUniform("u_drag", [this.dragX, this.dragY]);
    this.applyUniform("u_scroll", [this.scrollX, this.scrollY]);
    this.applyUniform("u_zoom_towards_mouse", [this.zoomTowardsMouseX, this.zoomTowardsMouseY, this.zoomTowardsMouseScale]);
    this.applyUniform("u_aspect", [resW / resH]);

    for (const [name, values] of this.pendingUniforms) {
      this.applyUniform(name, values);
    }

    // Point every sampler at a type-matched placeholder unit first; the binding
    // loops below (and the second pass's bindUniforms via extraBindings) then
    // override the ones that actually have a texture. This keeps samplers whose
    // texture is still loading — u_texture* before its image arrives, u_sky1
    // before the cubemap builds — off the default unit 0 (a leftover first-pass
    // attachment → feedback loop) and off each other (a cube + 2D sampler on the
    // same unit → "two textures of different types use the same sampler
    // location"). See getSamplerUniforms / the dummy-texture fields above.
    this.bindSamplerPlaceholders(program);

    for (const [name, entry] of this.additionalCubeTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, entry.texture);
      const loc = this.getUniformLocation(name);
      if (loc) gl.uniform1i(loc, entry.unit);
    }

    for (const [name, entry] of this.additionalTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      const loc = this.getUniformLocation(name);
      if (loc) gl.uniform1i(loc, entry.unit);
    }

    this.webcam.bind((name) => this.getUniformLocation(name));

    if (this.useGeoPass) {
      for (const [name, entry] of this.externalTextures) {
        gl.activeTexture(gl.TEXTURE0 + entry.unit);
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        const loc = this.getUniformLocation(name);
        if (loc) gl.uniform1i(loc, entry.unit);
      }

      for (const [name, entry] of this.externalCubeTextures) {
        gl.activeTexture(gl.TEXTURE0 + entry.unit);
        gl.bindTexture(gl.TEXTURE_CUBE_MAP, entry.texture);
        const loc = this.getUniformLocation(name);
        if (loc) gl.uniform1i(loc, entry.unit);
      }
    }

    extraBindings?.();

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private bindSamplerPlaceholders(program: WebGLProgram): void {
    const gl = this._gl;
    const du = this.getDummyUnits();
    gl.activeTexture(gl.TEXTURE0 + du.tex2D);
    gl.bindTexture(gl.TEXTURE_2D, this.getDummyTexture());
    gl.activeTexture(gl.TEXTURE0 + du.cube);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.getDummyCubeTexture());
    for (const s of this.getSamplerUniforms(program)) {
      const unit = s.isCube ? du.cube : du.tex2D;
      if (s.size > 1) {
        gl.uniform1iv(s.loc, new Array(s.size).fill(unit));
      } else {
        gl.uniform1i(s.loc, unit);
      }
    }
  }

  /**
   * Expand #include directives and track which line came from which file.
   * This lets us map WebGL error line numbers back to source files.
   */
  private preprocessShader(source: string): string {
    this.shaderLineMap = []; // line → { file, originalLine }

    const addedCommonInclude = !/^\s*#include\s+["<]common\.frag[">]/m.test(source);
    if (addedCommonInclude) {
      source = `#include "common.frag"\n${source}`;
    }

    // Expand #include directives recursively so an included file can itself
    // pull in another (e.g. common.frag includes color.frag). Walks line by
    // line to keep the file/line map accurate for error reporting.
    const expand = (content: string, fileName: string, depth: number, lineOffset = 0): string => {
      const lines = content.split("\n");
      let result = "";
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\s*#include\s+["<]([^">]+)[">]/);
        if (m) {
          const name = m[1];
          // The running sketch's own folder first, then the shared includes.
          const included =
            (this._sketchScope
              ? sketchIncludeFiles[this._sketchScope]?.[name]
              : undefined) ?? includeFiles[`./includes/${name}`];
          if (included === undefined) {
            console.warn(`[ShaderCanvas] Include not found: ${name}`);
            this.shaderLineMap.push({ file: fileName, originalLine: i + 1 });
            result += `// #include "${name}" NOT FOUND`;
          } else if (depth >= 16) {
            console.warn(`[ShaderCanvas] Include nesting too deep at: ${name}`);
            this.shaderLineMap.push({ file: fileName, originalLine: i + 1 });
            result += `// #include "${name}" TOO DEEP`;
          } else {
            result += expand(included, name, depth + 1);
          }
        } else {
          this.shaderLineMap.push({ file: fileName, originalLine: i + 1 + lineOffset });
          result += lines[i];
        }
        if (i < lines.length - 1) result += "\n";
      }
      return result;
    };

    return expand(source, "shader", 0, addedCommonInclude ? -1 : 0);
  }

  private shaderLineMap: Array<{ file: string; originalLine: number }> = [];

  private _sketchScope: string | null = null;

  /** Which sketch's local includes `#include` should consult first. Set by the
   *  app before an experiment's init(); null falls back to shared includes only. */
  setSketchScope(experimentId: string | null): void {
    this._sketchScope = experimentId;
  }

  /**
   * Parse a WebGL shader error log and map compiled line numbers back to
   * original source files using the preprocessed line map.
   */
  private mapShaderError(infoLog: string): string {
    const lines = infoLog.split("\n");
    const result: string[] = [];

    for (const line of lines) {
      // Try to extract line number from the error (e.g., "ERROR: 0:123:")
      const match = line.match(/0:(\d+):/);
      if (match) {
        const compiledLine = parseInt(match[1], 10) - 1; // 0-indexed
        const mapping = this.shaderLineMap[compiledLine];
        if (mapping) {
          result.push(
            line.replace(/0:\d+:/, `${mapping.file}:${mapping.originalLine}:`),
          );
        } else {
          result.push(line);
        }
      } else {
        result.push(line);
      }
    }

    return result.join("\n");
  }

  /** Tracks which auto-discovered uniform names have been reported. */
  private _knownAutoUniforms = new Set<string>();
  private _onNewUniform: ((name: string, values: number[]) => void) | null = null;

  /**
   * Set a custom uniform. Call this in update() or in input callbacks.
   * Supported value lengths: 1 (float/int), 2 (vec2), 3 (vec3), 4 (vec4)
   * The first time a previously unknown name is set, the `onNewUniform`
   * callback fires so Tweaks can auto-register it as a runtime uniform.
   */
  setUniform(name: string, ...values: number[]): void {
    this.pendingUniforms.set(name, values);
    if (this._onNewUniform && !this._knownAutoUniforms.has(name)) {
      this._knownAutoUniforms.add(name);
      this._onNewUniform(name, values);
    }
  }

  /**
   * Register a callback that fires the first time an unknown uniform name
   * is set via {@link setUniform}. If uniforms were already set before the
   * callback was installed they are replayed immediately.
   */
  onNewUniform(cb: (name: string, values: number[]) => void): void {
    this._onNewUniform = cb;
    // Replay any uniforms set before the callback was registered (e.g. during init()).
    for (const [name, values] of this.pendingUniforms) {
      if (!this._knownAutoUniforms.has(name)) {
        this._knownAutoUniforms.add(name);
        cb(name, values);
      }
    }
  }

  /** Clear the auto-uniform dedup set so recompiles/experiment switches
   *  can re-discover uniforms. */
  clearAutoUniforms(): void {
    this._knownAutoUniforms.clear();
  }

  /** Sampler names this sketch has requested a texture for (dev audit). */
  private _requestedTextures = new Set<string>();

  /**
   * Apply tweak values from a {@link TweakGroup} to this canvas's uniforms and
   * textures, using metadata produced by {@link UniformParser}. The group is the
   * source of truth; this reads it (vec components, colour vec4) and pushes the
   * values to the shader. Textures only reload when their key changes.
   */
  applyTweaks(group: TweakGroup | undefined, parser: UniformParser): void {
    for (const [name, source] of this.audioTextures) {
      if (parser.textures.some(texture => texture.name === name)) continue;
      source.dispose();
      this.audioTextures.delete(name);
      const entry = this.additionalTextures.get(name);
      if (entry) this._gl.deleteTexture(entry.texture);
      this.additionalTextures.delete(name);
      this._requestedTextures.delete(name);
    }
    if (!group) return;
    for (const m of parser.metas) {
      // Skip anything the group has not been given yet — see groupHasUniform.
      // Without this, the frames between a recompile and the group catching up
      // throw straight out of the render loop.
      if (!groupHasUniform(group, m)) continue;
      const { base, axes } = uniformKeys(m);
      const count = m.components;
      // Reuse the stored pending array (mutate in place) so this per-frame loop
      // allocates nothing — no key strings, no slice/spread, no rest-param array.
      let arr = this.pendingUniforms.get(m.name);
      if (!arr || arr.length !== count) {
        arr = new Array(count);
        this.pendingUniforms.set(m.name, arr);
      }
      if (m.isColor) {
        // Colour value is a vec4 [r,g,b,a]; push the uniform's component count.
        const rgba = group[base] as number[];
        for (let i = 0; i < count; i++) arr[i] = rgba[i];
      } else if (count === 1) {
        arr[0] = group[base] as number;
      } else {
        for (let i = 0; i < count; i++) arr[i] = group[axes[i]] as number;
      }
    }

    for (const t of parser.textures) {
      const texKey = `${t.folder} / ${t.name}`;
      if (group.nameSpace[texKey] === undefined) continue; // group not caught up
      if (t.name.startsWith("u_audio_")) {
        const override = this.demoAudioOverrides?.[texKey];
        const settings = audioSettings(override ?? group[texKey]);
        this._requestedTextures.add(t.name);
        this.setAudioTextureSource(t.name, settings.source, settings);
        continue;
      }
      const key = getTexturePreviewOverride(t.name) ?? group[texKey] as string;
      if (!key) continue;
      // Record that this sketch wants a texture on this sampler — used by the
      // dev texture audit (getUnloadedRequestedTextures) to detect a requested
      // texture that never made it onto its sampler (the switch-desync bug).
      this._requestedTextures.add(t.name);
      // Declare intent every frame; setTexture() owns dedup (already loaded /
      // already loading / superseded), so there is no separate guard here to
      // fall out of sync with the actual bound textures.
      this.setTextureSource(t.name, key);
    }
  }

  /**
   * Dev/test introspection: sampler2D uniforms that applyTweaks() requested a
   * texture for but which aren't yet bound. Should settle to empty shortly after
   * a sketch loads; anything left is a load failure or a stale-guard desync.
   */
  getUnloadedRequestedTextures(): string[] {
    const missing: string[] = [];
    for (const name of this._requestedTextures) {
      if (!this.additionalTextures.has(name)) missing.push(name);
    }
    return missing;
  }

  /**
   * Schema for the render passes (the "Passes" tab): a folder per pass with
   * enable/downsample/mipmaps (+ override for passes that follow another).
   * {@link applyPasses} reads the group back. Folder names are pass labels
   * (mapped via getPasses()). The debug view + thumbnail overlay are NOT here —
   * they're transient (rendered as raw GUI.Ref controls), not preset state.
   */
  passesSchema(): TweakSchema {
    const out: TweakSchema = {};
    for (const def of this.getPasses()) {
      const ps = this.passSettings[def.key];
      const f: Record<string, TweakRegister> = {
        enabled: Bool(ps.enabled),
        downsample: Float(ps.downsample, 0.1, 1, 0.05),
      };
      if (!document.body.classList.contains("detailed-pass-settings-disabled")) {
        f.mipmaps = Bool(ps.mipmaps ?? false);
      }
      if (def.follows) {
        f.overrideResolution = Bool(ps.overrideResolution ?? false);
      }
      if (
        def.key === "main" ||
        def.key === "mainData" ||
        def.key === "second"
      ) {
        if (!document.body.classList.contains("detailed-pass-settings-disabled")) {
          f.capResolution = Bool(ps.capResolution ?? true);
        }
      }
      out[def.label] = f;
    }
    return out;
  }

  /** Apply the passes group to passSettings. Resizes only when a
   *  resolution-affecting setting actually changed. */
  applyPasses(group: TweakGroup | undefined): void {
    if (!group) return;

    let changed = false;
    const set = <K extends keyof PassSetting>(
      ps: PassSetting,
      key: K,
      value: PassSetting[K] | undefined,
    ) => {
      if (value !== undefined && ps[key] !== value) {
        ps[key] = value;
        changed = true;
      }
    };
    for (const def of this.getPasses()) {
      const ps = this.passSettings[def.key];
      const base = def.label;
      set(ps, "enabled", group[`${base} / enabled`] as boolean);
      set(ps, "downsample", group[`${base} / downsample`] as number);
      set(ps, "mipmaps", group[`${base} / mipmaps`] as boolean);
      if (def.follows) {
        set(
          ps,
          "overrideResolution",
          group[`${base} / overrideResolution`] as boolean,
        );
      }
      if (
        def.key === "main" ||
        def.key === "mainData" ||
        def.key === "second"
      ) {
        set(ps, "capResolution", group[`${base} / capResolution`] as boolean);
      }
    }
    if (changed) this.resize();
  }

  /** Returns a copy of all currently pending custom uniforms. */
  getEntryUniforms(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const [name, vals] of this.pendingUniforms) {
      out[name] = [...vals];
    }
    return out;
  }


  private _ensureDebugProgram(): WebGLProgram | null {
    if (this._debugProgram) return this._debugProgram;

    const fragSrc = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D u_debugTex;
uniform int u_debugMode;
out vec4 fragColor;

float unpackRGBAToDepth(vec4 v) {
  const vec4 s = vec4(1.0/256.0/256.0/256.0, 1.0/256.0/256.0, 1.0/256.0, 1.0);
  return dot(v, s);
}

void main() {
  vec4 t = texture(u_debugTex, vUV);
  if (u_debugMode == 2) {
    // First Pass Data — single-channel depth in R
    fragColor = vec4(vec3(t.r), 1.0);
  } else if (u_debugMode == 5) {
    // Geo Pass Depth — packed RGBA
    float d = unpackRGBAToDepth(t);
    fragColor = vec4(vec3(d), 1.0);
  } else {
    fragColor = vec4(t.rgb, 1.0);
  }
}`;

    this._debugProgram = this.compileProgram(VERT_SOURCE, fragSrc);
    return this._debugProgram;
  }

  /** Whether to render pass texture thumbnails on the canvas after the main render. */
  showDebugThumbnails = false;

  /**
   * Return the WebGL texture for a given debug-view mode id.
   *   1 = Main (Color)      2 = Main (Depth+Data)
   *   4 = Geo (Color)       5 = Geo (Depth)
   *   6 = Geo (Normals)
   *   7/8 = Cubemap (handled separately — returns null here).
   * Modes 0 (None) and 3 (Second Pass) also return null.
   */
  getDebugTexture(mode: number): WebGLTexture | null {
    if (mode === 1) return this._pass?.colorAttachment ?? null;
    if (mode === 2) return this._pass?.dataAttachment ?? null;
    const name = this._pass?.debugTextureNames?.[mode];
    if (!name) return null;
    const entry = this.externalTextures.get(name);
    return entry ? entry.texture : null;
  }

  /** Lazily create a program that renders a cubemap as an equirectangular panorama. */
  private _ensureDebugCubeProgram(): WebGLProgram | null {
    if (this._debugCubeProgram) return this._debugCubeProgram;

    const fragSrc = `#version 300 es
precision highp float;
in vec2 vUV;
uniform samplerCube u_debugCube;
uniform int u_cubeMode;
out vec4 fragColor;

float unpackRGBAToDepth(vec4 v) {
  const vec4 s = vec4(1.0/256.0/256.0/256.0, 1.0/256.0/256.0, 1.0/256.0, 1.0);
  return dot(v, s);
}

void main() {
  float lon = (vUV.x - 0.5) * 6.283185307;
  float lat = (vUV.y - 0.5) * 3.141592654;
  vec3 dir = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  vec4 c = texture(u_debugCube, dir);
  if (u_cubeMode == 8) {
    float d = unpackRGBAToDepth(c);
    fragColor = vec4(vec3(d), 1.0);
  } else {
    fragColor = vec4(c.rgb, 1.0);
  }
}`;

    this._debugCubeProgram = this.compileProgram(VERT_SOURCE, fragSrc);
    return this._debugCubeProgram;
  }

  /** Draw the selected cubemap debug view as an equirectangular panorama. */
  private _drawDebugCubeView(): void {
    const gl = this._gl;
    const prog = this._ensureDebugCubeProgram();
    if (!prog) return;

    const uniformName = this._pass?.debugCubeTextureNames?.[this.debugView];
    if (!uniformName) return;
    const entry = this.externalCubeTextures.get(uniformName);
    if (!entry) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, entry.texture);
    const loc = gl.getUniformLocation(prog, "u_debugCube");
    if (loc) gl.uniform1i(loc, 0);
    const locMode = gl.getUniformLocation(prog, "u_cubeMode");
    if (locMode) gl.uniform1i(locMode, this.debugView);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  private _presentProgram: WebGLProgram | null = null;

  private _ensurePresentProgram(): WebGLProgram | null {
    if (this._presentProgram) return this._presentProgram;
    this._presentProgram = this.compileProgram(VERT_SOURCE, `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D u_srcTex;
uniform float u_presentFade;
out vec4 fragColor;
void main() {
    fragColor = vec4(texture(u_srcTex, vUV).rgb * u_presentFade, 1.0);
}`);
    return this._presentProgram;
  }

  /** Draw a 2D texture across the whole current framebuffer (linear upscale).
   *  Used to present the downsampled second-pass output without blitFramebuffer,
   *  which can't target a multisampled default framebuffer. */
  private _blitTextureToScreen(tex: WebGLTexture | null): void {
    if (!tex) return;
    const gl = this._gl;
    const prog = this._ensurePresentProgram();
    if (!prog) return;

    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const locTex = gl.getUniformLocation(prog, "u_srcTex");
    if (locTex) gl.uniform1i(locTex, 0);
    const locFade = gl.getUniformLocation(prog, "u_presentFade");
    if (locFade) gl.uniform1f(locFade, this.playbackFade);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Lazily create the program that presents a finished frame into a crop
   *  rectangle — see _blitTextureCropped. */
  private _cropBlitProgram: WebGLProgram | null = null;
  private _ensureCropBlitProgram(): WebGLProgram | null {
    if (this._cropBlitProgram) return this._cropBlitProgram;

    const fragSrc = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D u_srcTex;
uniform float u_presentFade;
// Maps a point in the destination buffer (0..1) onto the source texture.
uniform vec2 u_cropScale;
uniform vec2 u_cropOffset;
out vec4 fragColor;

void main() {
  vec2 uv = vUV * u_cropScale + u_cropOffset;
  // Outside the source is the letterbox "contain" leaves behind. Black rather
  // than clamped edge pixels, which would smear the border across the bars.
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) {
    fragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  fragColor = vec4(texture(u_srcTex, uv).rgb * u_presentFade, 1.0);
}`;

    this._cropBlitProgram = this.compileProgram(VERT_SOURCE, fragSrc);
    return this._cropBlitProgram;
  }

  /**
   * Present a finished frame into a rectangle of the drawing buffer.
   *
   * This is the second stage of the crop modes. Cropping cannot be done while
   * the sketch draws: a shader normalises against `u_resolution` — the drawing
   * buffer's size — and reads `gl_FragCoord` from the buffer's origin, so
   * rendering it through a viewport of a different size squashes the whole
   * composition by the ratio between the two, and correcting `u_resolution`
   * alone would fix the scale but not the origin. So the sketch renders
   * undistorted into a texture sized to the *reference* aspect (basePixelSize()
   * already sizes the passes to the crop rectangle) and this scales and offsets
   * that texture into place, cropping what falls outside the buffer and
   * letterboxing what does not reach it.
   *
   * The rectangle is in drawing-buffer pixels with the origin at bottom-left,
   * matching both gl.viewport and vUV, and may extend past the buffer.
   */
  private _blitTextureCropped(
    tex: WebGLTexture | null,
    rect: { x: number; y: number; w: number; h: number },
  ): void {
    if (!tex) return;
    const gl = this._gl;
    const prog = this._ensureCropBlitProgram();
    // Without the program there is no crop to apply; a plain blit is a better
    // failure than a black frame.
    if (!prog) {
      this._blitTextureToScreen(tex);
      return;
    }

    const W = Math.max(1, this.canvas.width);
    const H = Math.max(1, this.canvas.height);
    const w = Math.max(1, rect.w);
    const h = Math.max(1, rect.h);

    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const locTex = gl.getUniformLocation(prog, "u_srcTex");
    if (locTex) gl.uniform1i(locTex, 0);
    const locFade = gl.getUniformLocation(prog, "u_presentFade");
    if (locFade) gl.uniform1f(locFade, this.playbackFade);
    const locScale = gl.getUniformLocation(prog, "u_cropScale");
    if (locScale) gl.uniform2f(locScale, W / w, H / h);
    const locOffset = gl.getUniformLocation(prog, "u_cropOffset");
    if (locOffset) gl.uniform2f(locOffset, -rect.x / w, -rect.y / h);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }

  /** Draw the selected debug texture fullscreen, bypassing the normal second pass. */
  private _drawDebugView(): void {
    // Modes 7/8 use the cubemap-specific code path
    if (this.debugView === 7 || this.debugView === 8) {
      this._drawDebugCubeView();
      return;
    }

    const gl = this._gl;
    const prog = this._ensureDebugProgram();
    if (!prog) return;

    const tex = this.getDebugTexture(this.debugView);
    if (!tex) return;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(prog);

    // Bind the debug texture at unit 0
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const locTex = gl.getUniformLocation(prog, "u_debugTex");
    if (locTex) gl.uniform1i(locTex, 0);

    const locMode = gl.getUniformLocation(prog, "u_debugMode");
    if (locMode) gl.uniform1i(locMode, this.debugView);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  }


  private _debugFuncPrograms = new Map<string, WebGLProgram>();
  private _graphPrograms = new Map<string, WebGLProgram>();
  private _previewPrograms = new Set<WebGLProgram>();
  private _graphTarget: { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number; pixels: Uint8Array } | null = null;
  private _graphLastState = "";
  private _graphLastProgram: WebGLProgram | null = null;
  private _graphLastTextures: WebGLTexture[] = [];
  private _graphUniformNames = new Map<WebGLProgram, string[]>();
  private _debugFuncVersion = 0;
  private _pointSamplers: PointSampler[] = [];
  private _pointProgramMode = "";
  private _pointReferences = new Map<string, PointReference[]>();

  private pointReferences(source: string): PointReference[] {
    const cached = this._pointReferences.get(source);
    if (cached) return cached;
    const lines = new Map<string, Array<[number, string]>>();
    source.split("\n").forEach((text, index) => {
      const location = this.shaderLineMap[index];
      if (!location || location.originalLine < 1) return;
      const fileLines = lines.get(location.file) ?? [];
      fileLines.push([location.originalLine, text.replace(/\r$/, "")]);
      lines.set(location.file, fileLines);
    });
    const references = pointMarkers(source).map((marker) => {
      const location = this.shaderLineMap[marker.line - 1];
      return { ...marker, file: location?.file ?? "shader", line: location?.originalLine ?? marker.line, lines: lines.get(location?.file ?? "shader") ?? [] };
    });
    if (this._pointReferences.size >= 8) this._pointReferences.clear();
    this._pointReferences.set(source, references);
    return references;
  }

  releasePointSample(key: string): void {
    for (const sampler of this._pointSamplers) sampler.releaseSample(key);
  }

  samplePoints(x: number, y: number, request: boolean, key = "cursor") {
    const gl = this._gl;
    const previousProgram = this.program;
    const lineMap = this.shaderLineMap;
    const stages: Array<{ source: string; points: PointReference[]; size: { width: number; height: number }; bind?: () => void; name: string }> = [];
    try {
      if (this._chain) {
        for (const [index, pass] of this._chain.entries()) {
          const source = this.preprocessShader(pass.source);
          stages.push({
            source, points: this.pointReferences(source), size: this.passPixelSize("main"), name: pass.name,
            bind: () => {
              for (let j = 0; j < index; j++) {
                const input = this._chain![j];
                gl.activeTexture(gl.TEXTURE0 + input.unit);
                gl.bindTexture(gl.TEXTURE_2D, input.target!.texture);
                const location = this.getUniformLocation(`u_pass_${input.name}`);
                if (location) gl.uniform1i(location, input.unit);
              }
            },
          });
        }
      } else {
        const defines = [this.hasSecondPass ? "#define USE_SECOND_PASS 1" : "", this.frameFeedback ? "#define USE_FRAME_FEEDBACK 1" : ""].join("\n");
        const source = this.resolvedSource.replace(/(#version[^\n]+\n)/, `$1${defines}\n`);
        const points = this.pointReferences(this.resolvedSource);
        stages.push({ source, points, size: this.passPixelSize("main"), name: "main" });
        if (this.hasSecondPass) {
          stages.push({
            source: source.replace(/\bvoid\s+main\s*\(/, "void rouPointFirstMain(") + "\nvoid main() { main_pass_two(); }\n",
            points, size: this.passPixelSize("second"), name: "second", bind: () => this._pass?.bindUniforms(true),
          });
        }
      }
      while (this._pointSamplers.length > stages.length) this._pointSamplers.pop()!.reset();
      const results = stages.map((stage, index) => {
        let sampler = this._pointSamplers[index];
        if (!sampler) {
          sampler = new PointSampler(gl,
            (source) => {
              const pending = this.createProgramAsync(VERT_SOURCE, source);
              let active = true;
              const cancel = () => {
                if (!active) return;
                active = false;
                gl.deleteShader(pending.vs);
                gl.deleteShader(pending.fs);
                gl.deleteProgram(pending.program);
              };
              return {
                cancel,
                poll: () => {
                  if (!active) return null;
                  if (this.extParallel && !gl.getProgramParameter(pending.program, this.extParallel.COMPLETION_STATUS_KHR)) return null;
                  if (!gl.getProgramParameter(pending.program, gl.LINK_STATUS)) {
                    const message = [gl.getShaderInfoLog(pending.vs), gl.getShaderInfoLog(pending.fs), gl.getProgramInfoLog(pending.program)].filter(Boolean).join("\n");
                    cancel();
                    throw new Error(message || "Point shader compilation failed.");
                  }
                  active = false;
                  gl.deleteShader(pending.vs);
                  gl.deleteShader(pending.fs);
                  this._previewPrograms.add(pending.program);
                  return pending.program;
                },
              };
            },
            (program) => {
              gl.deleteProgram(program);
              this.uniformCache.delete(program);
              this._samplerUniformCache.delete(program);
              this._previewPrograms.delete(program);
            },
            (program, base, size) => this.drawWithProgram(program, () => {
              this.applyUniform("rouPointBase", base);
              this.applyUniform("rouPointResolution", [size.width, size.height]);
              stages[index].bind?.();
            }, size),
          );
          this._pointSamplers[index] = sampler;
        }
        sampler.setDraw((program, base, size) => this.drawWithProgram(program, () => {
          this.applyUniform("rouPointBase", base);
          this.applyUniform("rouPointResolution", [size.width, size.height]);
          stage.bind?.();
        }, size));
        return sampler.sample(stage.source, x, y, stage.size, request, key);
      });
      const combinePasses = !this._chain && results.length === 2 && results[0].labels.length === results[1].labels.length;
      const labels = combinePasses ? results[0].labels : results.flatMap((result, index) => result.labels.map((label) => stages.length > 1 ? `${stages[index].name}: ${label}` : label));
      const points = combinePasses ? stages[0].points : stages.flatMap((stage) => stage.points);
      const error = results.find((result) => result.error)?.error;
      const errors = combinePasses
        ? labels.map((_, index) => results.map((result) => result.errors?.[index]).find(Boolean))
        : results.flatMap((result) => result.labels.map((_, index) => result.errors?.[index] ?? result.error));
      const combine = (layers: Array<PointSample | undefined>) => {
        const pixels = layers.some((result) => result?.pixels) ? new Uint32Array(labels.length * 160) : undefined;
        if (pixels) {
          let offset = 0;
          for (const [stage, layer] of layers.entries()) {
            const data = layer?.pixels;
            const count = results[stage].labels.length;
            if (data) for (let index = 0; index < count; index++) {
              const metadata = count * 16 + index * 8;
              const target = (combinePasses ? index : offset + index) * 8;
              if (combinePasses && !data[metadata + 2] && pixels[labels.length * 16 + target + 2]) continue;
              pixels.set(data.subarray(index * 8, index * 8 + 4), target);
              pixels.set(data.subarray(metadata, metadata + 4), labels.length * 16 + target);
              const positions = count * 32 + index * 64;
              pixels.set(data.subarray(positions, positions + 64), labels.length * 32 + target * 8);
            }
            offset += count;
          }
        }
        return pixels;
      };
      const pixels = combine(results);
      const count = Math.max(0, ...results.map((result) => result.instances?.length ?? 0));
      const instances = count ? Array.from({ length: count }, (_, occurrence) => ({
        labels, points, errors, error,
        pixels: combine(results.map((result) => result.instances ? result.instances[occurrence] : occurrence === 0 ? result : undefined)),
      })) : undefined;
      return { labels, pixels, error, errors, points, instances, pending: results.some((result) => result.pending), warming: results.some((result) => result.warming) };
    } finally {
      this.program = previousProgram;
      this.shaderLineMap = lineMap;
    }
  }

  /** Increment when resolvedSource changes so cached programs rebuild. */
  clearDebugFunctionCache(): void {
    this._pointReferences.clear();
    for (const prog of this._debugFuncPrograms.values()) {
      this._gl.deleteProgram(prog);
      this.uniformCache.delete(prog);
      this._samplerUniformCache.delete(prog);
      this._previewPrograms.delete(prog);
    }
    this._debugFuncPrograms.clear();
    for (const program of this._graphPrograms.values()) {
      this._gl.deleteProgram(program);
      this.uniformCache.delete(program);
      this._samplerUniformCache.delete(program);
      this._previewPrograms.delete(program);
    }
    this._graphPrograms.clear();
    this._graphUniformNames.clear();
    if (this._graphTarget) {
      this._gl.deleteTexture(this._graphTarget.texture);
      this._gl.deleteFramebuffer(this._graphTarget.framebuffer);
      this._graphTarget = null;
    }
    this._graphLastProgram = null;
    this._debugFuncVersion++;
  }

  /** Generate a wrapper fragment shader that calls `funcName(uv)` at every pixel.
   *  Reuses everything before `void main()` from the resolved source so all
   *  uniform declarations, function definitions, and `#include` expansions
   *  are available. */
  private _generateDebugFuncFS(funcName: string): string | null {
    const idx = this.resolvedSource.indexOf("void main(");
    if (idx === -1) return null;
    const header = this.resolvedSource.slice(0, idx);
    return `${header}
void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    fragColor = ${funcName}(uv);
}`;
  }

  /** Render a `// debug` shader function (vec2→vec4) to an offscreen FBO and
   *  return RGBA pixel data. Returns null on compile or render failure.
   *  The returned Uint8Array is valid only until the next call (same buffer).
   *  Preview size should be modest (128×128 default). */
  renderDebugFunction(name: string, width: number, height: number): Uint8Array | null {
    const gl = this._gl;
    const prevFBO = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    let program = this._debugFuncPrograms.get(name);
    if (!program) {
      const fs = this._generateDebugFuncFS(name);
      if (!fs) return null;
      try {
        program = this.compileProgram(VERT_SOURCE, fs);
        this._debugFuncPrograms.set(name, program);
        this._previewPrograms.add(program);
      } catch {
        return null;
      }
    }

    // Offscreen FBO
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return null;

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    // Save state
    const prevProgram = this.program;
    const prevViewport = gl.getParameter(gl.VIEWPORT);

    gl.useProgram(program);
    this.program = program;
    this.bindSamplerPlaceholders(program);
    // Cache is per-program; no clear needed (the debug-func program is cached).

    this.applyInteractionUniforms();
    this.applyUniform("u_time", [this.time]);
    this.applyUniform("u_duration", [this.playbackSettings.duration]);
    this.applyUniform("u_resolution", [width, height]);
    this.applyUniform("u_aspect", [width / height]);
    this.applyUniform("u_pixelScale", [1]);
    this.applyUniform("u_mouse", [this.mouseX, this.mouseY]);
    this.applyUniform("u_mouseButton", [this.mouseButton]);
    this.applyUniform("u_drag", [this.dragX, this.dragY]);
    this.applyUniform("u_scroll", [this.scrollX, this.scrollY]);
    this.applyUniform("u_zoom_towards_mouse", [this.zoomTowardsMouseX, this.zoomTowardsMouseY, this.zoomTowardsMouseScale]);

    for (const [n, vals] of this.pendingUniforms) this.applyUniform(n, vals);

    for (const [name, entry] of this.additionalCubeTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, entry.texture);
      const loc = this.getUniformLocation(name);
      if (loc) gl.uniform1i(loc, entry.unit);
    }
    for (const [name, entry] of this.additionalTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      const loc = this.getUniformLocation(name);
      if (loc) gl.uniform1i(loc, entry.unit);
    }

    this.webcam.bind((name) => this.getUniformLocation(name));

    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);

    const pixels = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

    // Restore state
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFBO);
    gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    this.program = prevProgram;
    if (prevProgram) gl.useProgram(prevProgram);

    return pixels;
  }

  renderGraphSource(
    source: string,
    width: number,
    height: number,
    limits: { minX: number; minY: number; maxX: number; maxY: number },
    spacing: [number, number],
    sourceLineMap: Array<number | null>,
  ): { pixels: Uint8Array | null; error: string | null; unchanged?: boolean } {
    const gl = this._gl;
    let program = this._graphPrograms.get(source);
    if (!program) {
      const previousLineMap = this.shaderLineMap;
      try {
        program = this.compileProgram(VERT_SOURCE, this.preprocessShader(source));
        this._graphPrograms.set(source, program);
        this._previewPrograms.add(program);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const mappedMessage = message.replace(/shader:(\d+):/g, (match, line) => {
          const sourceLine = sourceLineMap[Number(line) - 1];
          return sourceLine ? `shader:${sourceLine}:` : match;
        });
        return { pixels: null, error: mappedMessage };
      } finally {
        this.shaderLineMap = previousLineMap;
      }
    }
    if (!program) return { pixels: null, error: "Could not compile the graph shader" };
    const builtins: Record<string, number[]> = {
      u_time: [this.time], u_duration: [this.playbackSettings.duration], u_resolution: [width, height], u_aspect: [width / height], u_pixelScale: [1],
      u_mouse: [this.mouseX, this.mouseY], u_mouseButton: [this.mouseButton], u_drag: [this.dragX, this.dragY],
      u_scroll: [this.scrollX, this.scrollY], u_zoom_towards_mouse: [this.zoomTowardsMouseX, this.zoomTowardsMouseY, this.zoomTowardsMouseScale],
      graphPanelLimits: [limits.minX, limits.minY, limits.maxX, limits.maxY], graphPanelResolution: [width, height], graphPanelGridSpacing: spacing,
    };
    const uniforms: unknown[] = [];
    let names = this._graphUniformNames.get(program);
    if (!names) {
      names = [];
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) names.push(gl.getActiveUniform(program, i)!.name.replace(/\[0\]$/, ""));
      this._graphUniformNames.set(program, names);
    }
    for (const name of names) {
      uniforms.push([name, this.pendingUniforms.get(name) ?? builtins[name]]);
    }
    const state = JSON.stringify([width, height, uniforms, this.interaction?.revision]);
    const textures = [...this.additionalTextures.values(), ...this.additionalCubeTextures.values()].map(entry => entry.texture);
    const dynamicTextures = names.some(name => this._urlMedia.has(name) || this._textureSources.get(name) === WEBCAM_TEXTURE_KEY || (this.useGeoPass && (this.externalTextures.has(name) || this.externalCubeTextures.has(name))));
    if (!dynamicTextures && this._graphLastProgram === program && this._graphLastState === state && textures.length === this._graphLastTextures.length && textures.every((texture, index) => texture === this._graphLastTextures[index])) {
      return { pixels: null, error: null, unchanged: true };
    }
    if (!this._graphTarget) {
      const texture = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      if (!texture || !framebuffer) {
        if (texture) gl.deleteTexture(texture);
        if (framebuffer) gl.deleteFramebuffer(framebuffer);
        return { pixels: null, error: "Could not create the graph render target" };
      }
      this._graphTarget = { texture, framebuffer, width: 0, height: 0, pixels: new Uint8Array(0) };
    }
    const target = this._graphTarget;
    const { texture, framebuffer } = target;
    const previousProgram = this.program;
    const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const previousViewport = gl.getParameter(gl.VIEWPORT);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    if (target.width !== width || target.height !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      target.width = width;
      target.height = height;
      target.pixels = new Uint8Array(width * height * 4);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.useProgram(program);
    this.program = program;
    this.bindSamplerPlaceholders(program);
    this.applyInteractionUniforms();
    this.applyUniform("u_time", [this.time]);
    this.applyUniform("u_duration", [this.playbackSettings.duration]);
    this.applyUniform("u_resolution", [width, height]);
    this.applyUniform("u_aspect", [width / height]);
    this.applyUniform("u_pixelScale", [1]);
    this.applyUniform("u_mouse", [this.mouseX, this.mouseY]);
    this.applyUniform("u_mouseButton", [this.mouseButton]);
    this.applyUniform("u_drag", [this.dragX, this.dragY]);
    this.applyUniform("u_scroll", [this.scrollX, this.scrollY]);
    this.applyUniform("u_zoom_towards_mouse", [this.zoomTowardsMouseX, this.zoomTowardsMouseY, this.zoomTowardsMouseScale]);
    this.applyUniform("graphPanelLimits", [limits.minX, limits.minY, limits.maxX, limits.maxY]);
    this.applyUniform("graphPanelResolution", [width, height]);
    this.applyUniform("graphPanelGridSpacing", spacing);
    for (const [name, values] of this.pendingUniforms) this.applyUniform(name, values);
    for (const [name, entry] of this.additionalCubeTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, entry.texture);
      const location = this.getUniformLocation(name);
      if (location) gl.uniform1i(location, entry.unit);
    }
    for (const [name, entry] of this.additionalTextures) {
      gl.activeTexture(gl.TEXTURE0 + entry.unit);
      gl.bindTexture(gl.TEXTURE_2D, entry.texture);
      const location = this.getUniformLocation(name);
      if (location) gl.uniform1i(location, entry.unit);
    }
    this.webcam.bind((name) => this.getUniformLocation(name));
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    const pixels = target.pixels;
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.viewport(previousViewport[0], previousViewport[1], previousViewport[2], previousViewport[3]);
    this.program = previousProgram;
    if (previousProgram) gl.useProgram(previousProgram);
    this._graphLastProgram = program;
    this._graphLastState = state;
    this._graphLastTextures = textures;
    return { pixels, error: null };
  }

  hasMixedAudio(): boolean {
    return MIXED_AUDIO_UNIFORMS.some(name => this.usesCombinedAudio(name));
  }

  private usesCombinedAudio(name: string): boolean {
    if (this._chain) return this._chain.some(pass => this.getUniformLocation(name, pass.program) !== null);
    return this.getUniformLocation(name) !== null ||
      this.hasSecondPass && this.secondPassProgram !== null && this.getUniformLocation(name, this.secondPassProgram) !== null;
  }

  private updateCombinedAudio(): void {
    for (const [channel, name] of MIXED_AUDIO_UNIFORMS.entries()) {
      if (!this.usesCombinedAudio(name)) continue;
      this.updateMixedAudio(name, channel);
    }
  }

  private updateMixedAudio(name: string, channel: number): void {
    let combined = this.additionalTextures.get(name);
    if (!combined) {
      const gl = this._gl;
      const texture = gl.createTexture();
      if (texture) {
        combined = { texture, unit: this.nextTextureUnit++, url: "" };
        this.additionalTextures.set(name, combined);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 2, 0, gl.RGBA, gl.FLOAT, null);
      }
    }
    if (combined) {
      const gl = this._gl;
      gl.bindTexture(gl.TEXTURE_2D, combined.texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      let analysis = this.combinedAudio.get(name);
      if (!analysis) {
        analysis = new CombinedAudioTexture(channel === 0);
        this.combinedAudio.set(name, analysis);
      }
      const demo = this.demoAudioMix?.(channel);
      const sources = demo?.sources ?? (channel
        ? [...this.audioTextures.values()].filter(source => source.settings.channel === channel)
        : this.audioTextures.values());
      const pixels = analysis.update(sources, demo?.time ?? this.time, demo?.playing ?? this.audioPlaying, demo?.sampleRate);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 2, gl.RGBA, gl.FLOAT, pixels);
    }
  }

  /** Called by the main loop every frame. Do not call manually.
   *  In TwoPass mode, this renders main() to an FBO texture
   *  first, then renders main_pass_two() (which may sample u_pass_1) to
   *  the screen. */
  render(): void {
    this.finalizePendingRecompile();
    this.webcam.update();
    for (const [name, source] of this.audioTextures) {
      const entry = this.additionalTextures.get(name);
      if (!entry) continue;
      source.setPlaybackGain(this.playbackFade);
      this._gl.bindTexture(this._gl.TEXTURE_2D, entry.texture);
      this._gl.texSubImage2D(this._gl.TEXTURE_2D, 0, 0, 0, 512, 2, this._gl.RGBA, this._gl.FLOAT, source.update(this.time, this.audioPlaying));
    }
    this.updateCombinedAudio();
    for (const [uniformName, media] of this._urlMedia) this.updateUrlMedia(uniformName, media);

    const gl = this._gl;
    if (!this.program || !this.vao) {
      return;
    }

    this.interaction?.beginFrame();
    const screenW = this.canvas.width;
    const screenH = this.canvas.height;
    // Non-null when a crop mode is framing the output. Everything up to the
    // final present is rendered at the crop rectangle's shape — the aspect the
    // sketch was composed for — and _blitTextureCropped puts it in place.
    const crop = this.presentRect;

    if (this._chain) {
      this.renderChain(crop, screenW, screenH);
    } else if (this.hasSecondPass && this.secondPassProgram && this._pass) {
      // The first pass renders the colour (u_pass_1) and data (u_pass_1_data)
      // buffers, each at its own downsample. When the two sizes match they share
      // one FBO and a single MRT draw fills both; when they differ the data
      // buffer is drawn a second time into its own FBO.
      const colorSize = this.passPixelSize("main");
      const dataSize = this.passPixelSize("mainData");
      const colorMip = this.passSettings.main.mipmaps ?? false;
      const dataMip = this.passSettings.mainData.mipmaps ?? false;
      this._pass.setMipmaps(colorMip, dataMip);
      if (
        colorMip !== this._prevColorMipmaps ||
        dataMip !== this._prevDataMipmaps
      ) {
        this._prevColorMipmaps = colorMip;
        this._prevDataMipmaps = dataMip;
        this._pass.resize(
          colorSize.width,
          colorSize.height,
          dataSize.width,
          dataSize.height,
        );
      } else {
        this._pass.ensureSize(
          colorSize.width,
          colorSize.height,
          dataSize.width,
          dataSize.height,
        );
      }

      // ── Pass 1: render main() into the first-pass FBO(s) ──
      if (this.passSettings.main.enabled) {
        // Colour (+ data when sizes match).
        this._pass.bindColorFBO();
        gl.viewport(0, 0, colorSize.width, colorSize.height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.drawWithProgram(this.program, undefined, colorSize);

        // Separate data draw, only when the data buffer is a different size.
        if (!this._pass.combined) {
          this._pass.bindDataFBO();
          gl.viewport(0, 0, dataSize.width, dataSize.height);
          gl.clear(gl.COLOR_BUFFER_BIT);
          this.drawWithProgram(this.program, undefined, dataSize);
        }

        // Generate MIP chains (the gaussian blur in pass 2 uses textureLod
        // at LOD=2 for a 16× speed-up).
        this._pass.generateMipmaps();
      }

      // Restore the on-screen viewport for pass 2 / debug output.
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, screenW, screenH);

      // ── Debug view — skip pass 2, draw selected texture directly ──
      if (this.debugView > 0 && this.debugView !== 3) {
        this._drawDebugView();
        return;
      }

      // ── Pass 2: render main_pass_two() to a (possibly downsampled) FBO,
      //    then blit to the full canvas. ──
      if (this.passSettings.second.enabled) {
        const screenSize = this.passPixelSize("second");
        // A crop forces the intermediate: the second pass has to compose at the
        // reference aspect (screenSize already has it, being derived from the
        // crop rectangle) before anything is scaled into the output frame.
        const useScreenFbo =
          this.playbackSettings.fadeInOut || this.playbackFade !== 1 || this.frameFeedback || crop !== null || screenSize.width < screenW || screenSize.height < screenH;

        // The render target, viewport, and u_resolution must all be the SAME
        // size. When downsampling we render into the screen RenderTexture at
        // screenSize; otherwise we render straight to the default framebuffer at
        // its real size. Derive a single `targetSize` so they can't drift apart.
        const targetSize = useScreenFbo
          ? screenSize
          : { width: screenW, height: screenH };

        if (useScreenFbo) {
          this._pass.setScreenMipmaps(
            this.passSettings.second.mipmaps ?? false,
          );
          this._pass.ensureScreenSize(screenSize.width, screenSize.height);
          this._pass.bindScreenFBO();
        } else {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        gl.viewport(0, 0, targetSize.width, targetSize.height);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const mainProgram = this.program;
        this.drawWithProgram(
          this.secondPassProgram,
          () => {
            this._pass!.bindUniforms();
          },
          targetSize,
        );
        this.program = mainProgram;

        if (useScreenFbo) {
          this._pass.swapFeedback();
          // Upscale the downsampled second-pass output to the full canvas with a
          // textured fullscreen draw. (blitFramebuffer can't target the default
          // framebuffer when it is multisampled — antialias:true — which raises
          // "DRAW_FRAMEBUFFER may not have multiple samples".)
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, screenW, screenH);
          if (crop) this._blitTextureCropped(this._pass!.screenAttachment, crop);
          else this._blitTextureToScreen(this._pass!.screenAttachment);
        }
      } else {
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    } else {
      // ── Normal single-pass rendering ──
      // Routing the main pass through an FBO (rather than drawing straight to
      // the screen) is what makes the downsample factor take effect and gives
      // the "Main" debug view a texture to sample.
      const colorSize = this.passPixelSize("main");
      const mainMip = this.passSettings.main.mipmaps ?? false;
      if (!this._singlePassColor) {
        this._singlePassColor = new RenderTexture(gl, "color");
      }
      this._singlePassColor.mipmaps = mainMip;
      this._singlePassColor.ensureSize(colorSize.width, colorSize.height);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, screenW, screenH);

      if (this.debugView > 0 && this.debugView !== 3) {
        this._drawDebugView();
      } else if (this.passSettings.main.enabled) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this._singlePassColor.fbo);
        gl.viewport(0, 0, colorSize.width, colorSize.height);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.drawWithProgram(this.program, undefined, colorSize);
        this._singlePassColor.generateMipmaps();

        // Upscale to the full canvas if downsampled, and into the crop
        // rectangle when a crop mode is framing the output.
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, screenW, screenH);
        if (crop) this._blitTextureCropped(this._singlePassColor.texture, crop);
        else this._blitTextureToScreen(this._singlePassColor.texture);
      } else {
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }

    // ── Debug thumbnails overlay (bottom-right strip) ──
    if (this.showDebugThumbnails) {
      const gap = 2;
      const thumbModes = [1, 2, 3, 4, 5, 6];
      const thumbW = 160;
      const thumbH = (screenH - gap) / thumbModes.length;
      const count = thumbModes.length;
      const totalH = count * (thumbH + gap);
      const startX = screenW - thumbW - 0;
      const startY = gap;

      const prog = this._ensureDebugProgram();
      if (prog) {
        gl.useProgram(prog);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        for (let i = 0; i < count; i++) {
          const mode = thumbModes[i];
          const tex = this.getDebugTexture(mode);
          if (!tex) continue;

          const vy = screenH - thumbH - startY - i * (thumbH + gap);
          gl.viewport(startX, vy, thumbW, thumbH);

          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          const locTex = gl.getUniformLocation(prog, "u_debugTex");
          if (locTex) gl.uniform1i(locTex, 0);
          const locMode = gl.getUniformLocation(prog, "u_debugMode");
          if (locMode) gl.uniform1i(locMode, mode);

          gl.bindVertexArray(this.vao);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.bindVertexArray(null);
        }

        gl.viewport(0, 0, screenW, screenH);
      }
    }
  }

  /**
   * Dev-only: surface the frame's first GL error loudly instead of leaving it as
   * easily-missed Chromium console spam. Call once per frame after render().
   * Reports at most once per sketch (GL errors repeat every frame); re-armed on
   * the next shader load. No-op unless {@link debugCheckGlError} is set.
   */
  pollGlError(): void {
    if (!this.debugCheckGlError || this._glErrorReported) return;
    const gl = this._gl;
    const err = gl.getError();
    if (err === gl.NO_ERROR) return;
    this._glErrorReported = true;
    const names: Record<number, string> = {
      [gl.INVALID_ENUM]: "INVALID_ENUM",
      [gl.INVALID_VALUE]: "INVALID_VALUE",
      [gl.INVALID_OPERATION]: "INVALID_OPERATION",
      [gl.INVALID_FRAMEBUFFER_OPERATION]: "INVALID_FRAMEBUFFER_OPERATION",
      [gl.OUT_OF_MEMORY]: "OUT_OF_MEMORY",
      [gl.CONTEXT_LOST_WEBGL]: "CONTEXT_LOST_WEBGL",
    };
    const name = names[err] ?? `0x${err.toString(16)}`;
    const msg =
      `GL error ${name} during render — likely a framebuffer feedback loop ` +
      `or a stale texture/FBO bind. Reload the page.`;
    console.error("[ShaderCanvas] " + msg);
    this.onGlError?.(msg);
  }

  pointPresentation(): { image: DOMRect; visible: DOMRect } {
    const bounds = this.canvas.getBoundingClientRect();
    let output = bounds;
    if (getComputedStyle(this.canvas).objectFit === "contain" && this.canvas.width && this.canvas.height) {
      const scale = Math.min(bounds.width / this.canvas.width, bounds.height / this.canvas.height);
      const width = this.canvas.width * scale;
      const height = this.canvas.height * scale;
      output = new DOMRect(bounds.left + (bounds.width - width) / 2, bounds.top + (bounds.height - height) / 2, width, height);
    }
    const crop = this.presentRect;
    if (!crop || !this.canvas.width || !this.canvas.height) return { image: output, visible: output };
    const scaleX = output.width / this.canvas.width;
    const scaleY = output.height / this.canvas.height;
    const image = new DOMRect(
      output.left + crop.x * scaleX,
      output.top + (this.canvas.height - crop.y - crop.h) * scaleY,
      crop.w * scaleX,
      crop.h * scaleY,
    );
    const left = Math.max(output.left, image.left);
    const top = Math.max(output.top, image.top);
    const right = Math.min(output.right, image.right);
    const bottom = Math.min(output.bottom, image.bottom);
    return { image, visible: new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top)) };
  }

  /** Resize the canvas to match its CSS display size × devicePixelRatio. */
  /**
   * Render at a fixed size instead of following the element.
   *
   * Capture needs the shader running at the output resolution — 1920x1080, 4K
   * — regardless of how big the panel happens to leave the viewport, and
   * everything downstream (u_resolution, the pass FBOs sized from it, the
   * aspect the sketch composes against) then follows for free, because they
   * are all derived from the drawing buffer rather than from the element.
   *
   * Pass null to go back to following the element.
   */
  setCaptureSize(size: { width: number; height: number } | null): void {
    this.captureSize = size;
    this.resize();
  }

  /** The size capture is forcing, if any. */
  getCaptureSize(): { width: number; height: number } | null {
    return this.captureSize;
  }

  private captureSize: { width: number; height: number } | null = null;
  /** Viewport override driving the crop modes — see setCaptureViewport. */
  private captureViewport: { x: number; y: number; w: number; h: number } | null = null;
  /** Render every pass at full resolution, ignoring their downsample. */
  captureFullRes = false;

  /**
   * Frame the composition inside the drawing buffer.
   *
   * The rectangle may be bigger than the buffer, in which case the overflow is
   * cropped, or smaller, in which case the remainder is letterboxed. It is not
   * a `gl.viewport`: the sketch renders undistorted into a texture of the
   * rectangle's shape (basePixelSize() takes its size from here) and render()
   * scales that texture into this rectangle at the end of the frame — see
   * _blitTextureCropped for why the viewport cannot do the job. Pass null to
   * fill the buffer.
   */
  setCaptureViewport(rect: { x: number; y: number; w: number; h: number } | null): void {
    this.captureViewport = rect;
    this.resize();
  }

  /**
   * The rectangle the finished frame is presented into, or null to fill the
   * drawing buffer.
   *
   * Null for a rectangle that already covers the buffer exactly — "stretch",
   * and any crop whose reference aspect matches the output — so those keep
   * presenting with the plain blit they always did. Crop framing only means
   * anything while a capture size is forced.
   */
  private get presentRect(): { x: number; y: number; w: number; h: number } | null {
    const v = this.captureViewport;
    if (!this.captureSize || !v) return null;
    const covers =
      v.x === 0 && v.y === 0 && v.w === this.canvas.width && v.h === this.canvas.height;
    return covers ? null : v;
  }

  resize(): void {
    // A forced capture size wins over the element's own box, and skips the
    // devicePixelRatio scaling below — an output resolution is an exact pixel
    // count, not a CSS size to be multiplied by the display's density.
    if (this.captureSize) {
      const { width, height } = this.captureSize;
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      // The full buffer, always: a crop rectangle is applied when the frame is
      // presented, not while the sketch draws.
      this._gl.viewport(0, 0, width, height);
      return;
    }

    const clientWidth = this.canvas.clientWidth;
    const clientHeight = this.canvas.clientHeight;

    // If the canvas is not in the DOM or hidden, clientWidth/Height will be 0.
    // In that case, we keep the existing width and height.
    if (clientWidth === 0 || clientHeight === 0) {
      this._gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const { width, height } = this.limitResolution(Math.floor(clientWidth * dpr), Math.floor(clientHeight * dpr));

    if (this.canvas.width === width && this.canvas.height === height) {
      return;
    }

    this.canvas.width = width;
    this.canvas.height = height;
    this._gl.viewport(0, 0, width, height);

    // The first-pass FBO is sized independently (by its own `main` downsample)
    // in render() via ensureSize(), so it is not resized to the screen here.
    if (!this._pass && this.hasSecondPass) {
      console.warn(
        "[ShaderCanvas] TwoPass mode selected but no ShaderPass registered. " +
          "Attach a pass with canvas.attachPass(pass, PassMode.TwoPass) before loading the shader.",
      );
    }
  }

  private setupQuad(): void {
    const gl = this._gl;
    const verts = new Float32Array([-1, -1, 3, -1, -1, 3]);
    const buf = gl.createBuffer();

    if (!buf) {
      throw new Error("Failed to create WebGL buffer");
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);

    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Error("Failed to create WebGL vertex array");
    }

    this.vao = vao;
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
  }

  private compileShaderAsync(type: number, source: string): WebGLShader {
    const gl = this._gl;
    const shader = gl.createShader(type);
    if (!shader) {
      throw new Error("Failed to create WebGL shader");
    }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  }

  private createProgramAsync(
    vert: string,
    frag: string,
  ): { program: WebGLProgram; vs: WebGLShader; fs: WebGLShader } {
    const gl = this._gl;
    const program = gl.createProgram()!;
    const vs = this.compileShaderAsync(gl.VERTEX_SHADER, vert);
    const fs = this.compileShaderAsync(gl.FRAGMENT_SHADER, frag);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.linkProgram(program);
    return { program, vs, fs };
  }

  private compileProgram(vert: string, frag: string): WebGLProgram {
    const gl = this._gl;
    const program = gl.createProgram();

    if (!program) {
      throw new Error("Failed to create WebGL program");
    }

    const vs = this.compileShader(gl.VERTEX_SHADER, vert);
    const fs = this.compileShader(gl.FRAGMENT_SHADER, frag);

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "aPosition");
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message =
        gl.getProgramInfoLog(program) ?? "Unknown shader link error";
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(program);
      throw new Error(`Shader link error: ${message}`);
    }

    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return program;
  }

  private compileShader(type: number, source: string): WebGLShader {
    const gl = this._gl;
    const shader = gl.createShader(type);

    if (!shader) {
      throw new Error("Failed to create WebGL shader");
    }

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const infoLog =
        gl.getShaderInfoLog(shader) ?? "Unknown shader compile error";
      const mappedErr = this.mapShaderError(infoLog);
      gl.deleteShader(shader);
      const kind = type === gl.VERTEX_SHADER ? "vert" : "frag";
      throw new Error(`Shader compile error (${kind}):\n${mappedErr}`);
    }

    return shader;
  }

  private getUniformLocation(name: string, program = this.program): WebGLUniformLocation | null {
    if (!program) {
      return null;
    }

    let progCache = this.uniformCache.get(program);
    if (!progCache) {
      progCache = new Map();
      this.uniformCache.set(program, progCache);
    }

    // `has()` (not truthiness) so a cached `null` counts as "already queried"
    // and a missing uniform is never re-fetched from the driver.
    if (progCache.has(name)) {
      return progCache.get(name)!;
    }

    const loc = this._gl.getUniformLocation(program, name);
    progCache.set(name, loc);
    return loc;
  }

  private applyInteractionUniforms(): void {
    if (!this.interaction) return;
    for (const [name, values] of this.interaction.frame) {
      if (this.getUniformLocation(name)) this.applyUniform(name, values);
    }
  }

  private scalarUniformTypes = new WeakMap<WebGLProgram, Map<string, number>>();

  private scalarUniformType(name: string): number | undefined {
    const program = this.program;
    if (!program) return;
    let types = this.scalarUniformTypes.get(program);
    if (!types) {
      const gl = this._gl;
      types = new Map();
      const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) {
        const uniform = gl.getActiveUniform(program, i);
        if (uniform) types.set(uniform.name, uniform.type);
      }
      this.scalarUniformTypes.set(program, types);
    }
    return types.get(name);
  }

  private applyUniform(name: string, values: number[]): void {
    // Remember what every uniform was last set to. Built-ins like
    // u_resolution and u_time are driven from here each frame and exist
    // nowhere else the UI can read them, so without this the code panel has
    // no way to show or scrub their actual values.
    if (!this.program || !this._previewPrograms.has(this.program)) {
      this.lastUniformValues.set(name, values.slice());
    }

    const loc = this.getUniformLocation(name);
    if (!loc) {
      return;
    }

    const gl = this._gl;
    switch (values.length) {
      case 1: {
        const type = this.scalarUniformType(name);
        if (type === gl.INT || type === gl.BOOL) gl.uniform1i(loc, values[0]);
        else if (type === gl.UNSIGNED_INT) gl.uniform1ui(loc, values[0]);
        else gl.uniform1f(loc, values[0]);
        break;
      }
      case 2:
        gl.uniform2f(loc, values[0], values[1]);
        break;
      case 3:
        gl.uniform3f(loc, values[0], values[1], values[2]);
        break;
      case 4:
        gl.uniform4f(loc, values[0], values[1], values[2], values[3]);
        break;
      default:
        throw new Error(
          `Unsupported uniform "${name}" with ${values.length} values`,
        );
    }
  }

  private finalizePendingRecompile(): void {
    if (!this.pendingRecompile) return;

    const gl = this._gl;
    const p = this.pendingRecompile;

    if (this.extParallel) {
      const done = gl.getProgramParameter(
        p.program,
        this.extParallel.COMPLETION_STATUS_KHR,
      );
      if (!done) return;
    }

    this.pendingRecompile = null;

    const prevPending = new Map(this.pendingUniforms);

    const linked = gl.getProgramParameter(p.program, gl.LINK_STATUS);
    if (linked) {
      if (this.program) gl.deleteProgram(this.program);
      this.program = p.program;
      this.uniformCache.clear();
      this._samplerUniformCache.clear();
      this.pendingUniforms.clear();
      this.fragSource = p.fragSource;
      this.resolvedSource = p.resolvedSource;
      this._pointProgramMode = p.pointMode;
      gl.deleteShader(p.vs);
      gl.deleteShader(p.fs);
      console.log("[ShaderCanvas] Async recompile OK");
      this.clearDebugFunctionCache();
      this.onRecompileSuccess?.();
    } else {
      // Grab the actual shader compile error (not just the generic link message)
      const fragLog = gl.getShaderInfoLog(p.fs)?.trim();
      const vertLog = gl.getShaderInfoLog(p.vs)?.trim();
      const linkLog = gl.getProgramInfoLog(p.program)?.trim() ?? "Link error";
      // Prefer the fragment shader compile error over the generic link message
      const rawMsg =
        fragLog && fragLog.length > 0
          ? this.mapShaderError(fragLog)
          : vertLog && vertLog.length > 0
            ? vertLog
            : linkLog;
      console.error("[ShaderCanvas] Async recompile FAILED:", rawMsg);
      this.onRecompileError?.(rawMsg);
      p.onError?.(rawMsg);
      gl.deleteShader(p.vs);
      gl.deleteShader(p.fs);
      gl.deleteProgram(p.program);
    }

    let secondPassError: string | null = null;
    if (linked && this.hasSecondPass) {
      // Rebuild second-pass program from the new resolved source
      // FBO/textures are managed by the experiment's ShaderPass — no need
      // to recreate them here.
      secondPassError = this.setupSecondPass();
      if (secondPassError) {
        this.onRecompileError?.(secondPassError);
        p.onError?.(secondPassError);
      }
    }

    if (linked && !secondPassError) {
      this._pass?.resetFeedback();
      p.onReady();
    }

    for (const [name, vals] of prevPending) {
      if (!this.pendingUniforms.has(name)) {
        this.pendingUniforms.set(name, vals);
      }
    }
  }
}

const VERT_SOURCE = /* glsl */ `#version 300 es
precision highp float;

layout(location = 0) in vec2 aPosition;
out vec2 vUV;

void main() {
  vUV = aPosition * 0.5 + 0.5;
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`;
