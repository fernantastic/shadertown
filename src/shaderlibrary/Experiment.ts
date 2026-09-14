import type { Audio } from "./Audio";
import type { Input } from "./Input";
import type { ShaderCanvas } from "./ShaderCanvas";
import type { TweakGroup } from "./thirdparty/tweaks/tweaks/tweaks";
import type { TweakSchema } from "./tweaking/Tweaking";
import type { UniformParser, UniformSpec } from "./UniformParser";
import { Tweakable } from "./Tweakable";
import { Timeline } from "./Timeline";
import { SnapshotTimeline, type SectionSeed, type TimelineMode } from "./tweaking/timeline/SnapshotTimeline";
import { compositeTimelines } from "./tweaking/timeline/composite";
import { openTimelineWindow } from "./tweaking/timeline/timelineWindow";

type UniformValue =
  | number
  | number[]
  | { toArray(): number[] }
  | { r: number; g: number; b: number };

/** A value's natural scalar components (no padding). */
function toArgs(v: UniformValue): number[] {
  if (Array.isArray(v)) return v.slice();
  if (typeof v === "number") return [v];
  if ("toArray" in v) return v.toArray();
  return [v.r, v.g, v.b];
}

/** Normalise a colour/vector value to a plain component array of length `n`. */
function toComponents(v: UniformValue, n: number): number[] {
  const c = toArgs(v);
  while (c.length < n) c.push(n === 4 ? 1 : 0);
  return c.slice(0, n);
}

/**
 * An extension plugged into a sketch with {@link Experiment.use}. Its `tweaks()`
 * schema is merged into the panel and `applyTweaks()` runs each frame, so its
 * values live in (and persist through) the same tweak group as everything else.
 */
export interface DebugButtonDef {
  label: string;
  callback: () => void;
}

export type DebugButtonEntry = DebugButtonDef | DebugButtonDef[];

export interface TweakSource {
  tweaks(): TweakSchema;
  applyTweaks(group: TweakGroup): void;
  /** "variation" (default): serialized per-variation, swapped on variation
   *  switch — e.g. sketch uniforms, snapshot timelines (their overrides are
   *  absolute captures, only meaningful against the variation they were
   *  authored on). "sketch": one value for the whole sketch, untouched by
   *  variation switches — e.g. render passes. */
  scope?: "variation" | "sketch";
}

export interface ExperimentContext {
  canvas: ShaderCanvas;
  input: Input;
  audio: Audio;
}

export type SketchParams = {
  date: string;
  name: string;
  /** Optional grouping, shown ahead of the name as "category / name". Empty
   *  means the sketch stands on its own name. */
  category?: string;
  draft?: boolean;
  desc?: string;
  instructions?: string;
  showPresetsToClient?: boolean;
  showPauseButton?: boolean;
  showTouchHint?: boolean;
  lerpPreset?: boolean;
};

/**
 * Base class for all experiments.
 * Extend this and implement at minimum: init(), update().
 */
export abstract class Experiment {
  static readonly sketchParams: SketchParams = {
    date: "",
    name: "",
    category: "",
    instructions: "",
    showPresetsToClient: false,
    showPauseButton: false,
    showTouchHint: false,
    lerpPreset: true,
  };

  /** Current transition value (1 = wide intro pose, 0 = zoomed-in sketch). */
  transition = 1;
  /** Value `transition` eases toward each frame over 6 seconds. */
  transitionTarget = 0;
  private _transitionFrom = 1;
  private _transitionTime = 0;

  /** Set the target for the intro transition. The transition will animate from its current value to this over 6s with ease-in-out. */
  setTransitionTarget(target: number): void {
    if (this.transitionTarget === target) return;
    this._transitionFrom = this.transition;
    this._transitionTime = 0;
    this.transitionTarget = target;
  }

  /**
   * Called by subclasses in their `update()` to advance the 6-second ease-in-out
   * transition. Reads `this.transition` afterward for the uniform value.
   */
  protected updateTransition(delta: number): void {
    if (this.transition === this.transitionTarget) return;
    this._transitionTime += delta;
    const t = Math.min(this._transitionTime / 2, 1);
    const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    this.transition =
      this._transitionFrom +
      (this.transitionTarget - this._transitionFrom) * eased;
  }

  private _timelineBar: HTMLElement | null = null;
  private _timelineBarCleanup: (() => void) | null = null;

  protected onTimelineSeek(time: number): void {}
  protected onPause(paused: boolean): void {}
  protected onReplay(): void {}

  /** Public entry for the global pause button; forwards to the `onPause` hook. */
  _onPauseChange(paused: boolean): void {
    this.onPause(paused);
  }

  /**
   * Show a scrubbable timeline bar at the bottom of the page for the given timeline.
   * Call from your experiment's `init()` after creating a `Timeline` instance.
   */
  protected showTimeline(timeline: Timeline): void {
    this._hideTimelineBar();

    const container = document.createElement("div");
    Object.assign(container.style, {
      position: "fixed",
      bottom: "10px",
      left: "50%",
      transform: "translateX(-50%)",
      width: "50%",
      zIndex: "30",
      background: "rgba(0,0,0,0.55)",
      backdropFilter: "blur(8px)",
      height: "36px",
      display: "flex",
      alignItems: "center",
      padding: "0 8px",
      gap: "6px",
      fontFamily: "monospace",
      fontSize: "11px",
      color: "#ccc",
      boxSizing: "border-box",
      borderRadius: "6px",
    });

    // Shared button style helper
    const btnStyle: Record<string, string> = {
      background: "none",
      border: "1px solid #555",
      color: "#ccc",
      cursor: "pointer",
      fontSize: "12px",
      width: "26px",
      height: "26px",
      borderRadius: "3px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flexShrink: "0",
      lineHeight: "1",
      padding: "0",
    };

    // Play/Pause button
    const playBtn = document.createElement("button");
    Object.assign(playBtn.style, btnStyle);
    playBtn.textContent = "▶";
    playBtn.onclick = () => {
      timeline.togglePause();
      playBtn.textContent = timeline.paused ? "▶" : "⏸";
      this.onPause(timeline.paused);
    };
    container.appendChild(playBtn);

    // Replay button
    const replayBtn = document.createElement("button");
    Object.assign(replayBtn.style, btnStyle);
    replayBtn.textContent = "↺";
    replayBtn.title = "Replay from start";
    replayBtn.onclick = () => {
      timeline.seek(0);
      if (timeline.paused) {
        timeline.togglePause();
      }
      this.onTimelineSeek(0);
      this.onReplay();
    };
    container.appendChild(replayBtn);

    // Clickable track
    const track = document.createElement("div");
    Object.assign(track.style, {
      flex: "1",
      height: "28px",
      display: "flex",
      alignItems: "center",
      cursor: "pointer",
      position: "relative",
    });

    const trackBg = document.createElement("div");
    Object.assign(trackBg.style, {
      width: "100%",
      height: "6px",
      background: "rgba(255,255,255,0.15)",
      borderRadius: "3px",
      position: "relative",
      overflow: "hidden",
    });

    const trackFill = document.createElement("div");
    Object.assign(trackFill.style, {
      height: "100%",
      background: "#aaa",
      borderRadius: "3px",
      width: "0%",
    });

    const thumb = document.createElement("div");
    Object.assign(thumb.style, {
      position: "absolute",
      top: "50%",
      width: "12px",
      height: "12px",
      background: "#ddd",
      borderRadius: "50%",
      transform: "translate(-50%, -50%)",
      pointerEvents: "none",
      left: "0%",
    });

    trackBg.appendChild(trackFill);
    trackBg.appendChild(thumb);
    track.appendChild(trackBg);
    container.appendChild(track);

    document.body.appendChild(container);
    this._timelineBar = container;

    let isDragging = false;

    const getTimeFromEvent = (e: MouseEvent) => {
      const rect = trackBg.getBoundingClientRect();
      const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
      return x / rect.width;
    };

    const pauseForScrub = () => {
      if (!timeline.paused) {
        timeline.togglePause();
      }
    };

    const onPointerDown = (e: MouseEvent) => {
      isDragging = true;
      pauseForScrub();
      timeline.seek(getTimeFromEvent(e));
      this.onTimelineSeek(getTimeFromEvent(e));
      updateUI();
    };

    const onPointerMove = (e: MouseEvent) => {
      if (!isDragging) return;
      timeline.seek(getTimeFromEvent(e));
      this.onTimelineSeek(getTimeFromEvent(e));
      updateUI();
    };

    const onPointerUp = () => {
      isDragging = false;
    };

    track.addEventListener("mousedown", onPointerDown);
    window.addEventListener("mousemove", onPointerMove);
    window.addEventListener("mouseup", onPointerUp);

    const updateUI = () => {
      const pct =
        timeline.duration > 0
          ? (timeline.currentTime / timeline.duration) * 100
          : 0;
      trackFill.style.width = `${pct}%`;
      thumb.style.left = `${pct}%`;
      playBtn.textContent = timeline.paused ? "▶" : "⏸";
    };

    timeline.onTimeChange(() => updateUI());
    updateUI();

    this._timelineBarCleanup = () => {
      window.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("mouseup", onPointerUp);
    };
  }

  private _hideTimelineBar(): void {
    this._timelineBar?.remove();
    this._timelineBar = null;
    this._timelineBarCleanup?.();
    this._timelineBarCleanup = null;
  }

  /**
   * Called once when the experiment is mounted.
   * Load your shader, bind input events, set up audio here.
   */
  abstract init(ctx: ExperimentContext): void;

  /**
   * Called every frame via requestAnimationFrame.
   * @param time elapsed seconds since experiment start
   * @param delta seconds since last frame
   */
  abstract update(time: number, delta: number): void;

  /**
   * Teardown. Called when switching experiments.
   * Unbind any external listeners you added. Override and call `super.destroy()`.
   */
  destroy(): void {
    this._hideTimelineBar();
  }

  /**
   * Optional per-sketch controls added on top of the auto-exposed shader
   * uniforms and any plugged-in {@link TweakSource}s. Returns a {@link TweakSchema}
   * the core merges into the panel; read the values back in `update()` via
   * {@link tweakGroup}.
   */
  tweaks?(): TweakSchema;

  /**
   * The live tweak group for this experiment, assigned by core after `tweaks()`
   * is read. This is the single source of truth: the panel edits it and the
   * sketch reads from it in `update()` (it hydrates from storage even when the
   * panel is never shown). Keys are `"Folder / uniformName"`.
   */
  tweakGroup?: TweakGroup;
  passesGroup?: TweakGroup;

  /**
   * Forward this sketch's shader uniforms to a plugged-in {@link Tweakable}
   * (e.g. a ParticleSystem). Every uniform the target has registered under the
   * same name as one of the sketch's auto-exposed shader uniforms is updated
   * from the live tweak group — one call per frame, no per-uniform wiring. The
   * uniform is declared once (in the shader, which also auto-populates the
   * panel); declaring the same-named uniform in the target's shader is enough
   * for it to receive the value here.
   */
  syncUniforms(target: Tweakable): void {
    if (this.tweakGroup && this.uniformParser)
      target.applyUniforms(this.tweakGroup, this.uniformParser);
  }

  /** Uniforms declared from `init()` via the `addUniform*` helpers; core feeds
   *  these to the parser before building the panel. */
  readonly extraUniforms: UniformSpec[] = [];

  /**
   * Declare a scalar uniform from the sketch's `init()`, as if it had been
   * written as a shader `uniform`. It lives in the tweak group — the single
   * source of truth — shows up in the panel, and is pushed to the shader and
   * every tweakable each frame by {@link applyTweaks}. Write it with
   * {@link setUniform}, read it with {@link getUniform}. Pass `runtime: true`
   * for a per-frame value (e.g. a timeline time) that is driven every frame and
   * should be hidden from the panel and left out of presets.
   */
  addUniformFloat(
    name: string,
    opts: {
      default?: number;
      min?: number;
      max?: number;
      folder?: string;
      runtime?: boolean;
    } = {},
  ): void {
    this.extraUniforms.push({ name, type: "float", ...opts });
  }

  /** Declare a colour uniform (vec4 `[r,g,b,a]`); see {@link addUniformFloat}. */
  addUniformColor(
    name: string,
    opts: { default?: number[]; folder?: string; runtime?: boolean } = {},
  ): void {
    this.extraUniforms.push({ name, type: "vec4", isColor: true, ...opts });
  }

  /** Declare a vec2 uniform; see {@link addUniformFloat}. */
  addUniformVec2(
    name: string,
    opts: {
      default?: number[];
      min?: number;
      max?: number;
      folder?: string;
      runtime?: boolean;
    } = {},
  ): void {
    this.extraUniforms.push({ name, type: "vec2", ...opts });
  }

  /** Declare a vec3 uniform; see {@link addUniformFloat}. */
  addUniformVec3(
    name: string,
    opts: {
      default?: number[];
      min?: number;
      max?: number;
      folder?: string;
      runtime?: boolean;
    } = {},
  ): void {
    this.extraUniforms.push({ name, type: "vec3", ...opts });
  }

  /** Declare a non-colour vec4 uniform; see {@link addUniformFloat}. */
  addUniformVec4(
    name: string,
    opts: {
      default?: number[];
      min?: number;
      max?: number;
      folder?: string;
      runtime?: boolean;
    } = {},
  ): void {
    this.extraUniforms.push({ name, type: "vec4", isColor: false, ...opts });
  }

  /** Debug buttons registered from `init()`. Wired into the Debug tab by core. */
  readonly debugButtons: DebugButtonEntry[] = [];

  /**
   * Add a clickable button to the Debug tab's "Actions" section. Buttons can
   * be "watched" (W toggle) to pin them to the footer for quick access.
   */
  addDebugButton(label: string, callback: () => void): void {
    this.debugButtons.push({ label, callback });
  }

  /** Add a group of buttons rendered together in a row. */
  addDebugButtonGroup(buttons: DebugButtonDef[]): void {
    this.debugButtons.push(buttons);
  }

  /** Names registered via {@link addDebugToggle}. */
  readonly debugToggleNames = new Set<string>();

  readonly snapshotTimelines: SnapshotTimeline[] = [];
  activeSnapshotTimeline = "";

  /** Focus a timeline in the dev editor by id. Purely selects which timeline
   *  the window edits — application is decided per-frame by the sketch's
   *  {@link SnapshotTimeline.apply} and the editor's solo/mute-all, not here. */
  setActiveSnapshotTimeline(id: string): void {
    this.activeSnapshotTimeline = id;
  }

  /**
   * Edit a timeline in the dev window: focus it *and* show the window.
   *
   * Selecting alone is what {@link setActiveSnapshotTimeline} is for. "Edit"
   * is asked from the code panel's button and the sketch's own debug button,
   * and if the window happens to be closed or minimized, selecting quietly in
   * the background is indistinguishable from the button being broken.
   */
  editSnapshotTimeline(id: string): void {
    if (document.body.classList.contains("timelines-disabled")) return;
    this.setActiveSnapshotTimeline(id);
    openTimelineWindow();
  }

  /**
   * Register a snapshot timeline: a scrubbable, keyframeable set of uniform
   * overrides. It's a {@link Tweakable}/{@link TweakSource} like any other
   * plugged-in extension (particles, camera, …) — `duration`/`t` become real
   * tweak-group uniforms (panel + shader + serialized with the variation),
   * so no bespoke uniform wiring is needed here.
   */
  addSnapshotTimeline(
    id: string,
    opts: { duration?: number; sections?: SectionSeed[]; mode?: TimelineMode } = {},
  ): SnapshotTimeline {
    const timeline = this.addTweaks(new SnapshotTimeline(id, opts));
    this.snapshotTimelines.push(timeline);
    if (!document.body.classList.contains("timelines-disabled")) {
      this.addDebugButton("Edit Snapshot Timeline: " + id, () => this.editSnapshotTimeline(id));
    }
    return timeline;
  }

  /**
   * Add a toggle under a "Debug" header in the Debug panel. Stored as a runtime
   * uniform — modifiable (on/off → 1/0) but excluded from preset snapshots.
   * Read it with {@link getUniform}.
   */
  addDebugToggle(
    name: string,
    opts: { default?: number; folder?: string } = {},
  ): void {
    this.debugToggleNames.add(name);
    this.addUniformFloat(name, { default: opts.default ?? 0, min: 0, max: 1, runtime: true, folder: opts.folder ?? "Debug" });
  }

  /**
   * Add a float value under a "Debug" header in the Debug panel. It's stored as
   * a runtime uniform — modifiable but excluded from preset snapshots. Read it
   * with {@link getUniform}.
   */
  addDebugFloat(
    name: string,
    opts: { default?: number; min?: number; max?: number; folder?: string } = {},
  ): void {
    this.addUniformFloat(name, { ...opts, runtime: true, folder: opts.folder ?? "Debug" });
  }

  /**
   * Write a uniform value into the tweak group by uniform name — the one place
   * to set a uniform. From there {@link applyTweaks} carries it to the shader
   * and every tweakable (particles and other extensions) that declares the same name. The
   * uniform must have been declared (in a shader or via `addUniform*`). `value`
   * is a number for scalars, a colour-like value for colours, or an array or
   * vector-like value for vecN.
   */
  setUniform(name: string, value: UniformValue, ...more: number[]): void {
    // Accept scalar, multi-scalar, array, or vector/colour-like values.
    const comps =
      more.length > 0 || typeof value === "number"
        ? [value as number, ...more]
        : toArgs(value);
    const group = this.tweakGroup;
    const m = this.uniformParser?.metas.find((mm) => mm.name === name);
    if (!group || !m) {
      // Not a group uniform (e.g. a bare `no-edit` shader uniform): stage it
      // straight onto the shader. This is the single entry point, so sketches
      // never call ctx.canvas.setUniform directly.
      this._tweaksCanvas?.setUniform(name, ...comps);
      return;
    }
    const base = `${m.folder} / ${m.name}`;
    if (m.components === 1) {
      group[base] = comps[0];
    } else if (m.isColor) {
      group[base] = toComponents(comps, m.components === 4 ? 4 : 3);
    } else {
      const c = toComponents(comps, m.components);
      const axes = ["x", "y", "z", "w"];
      for (let i = 0; i < m.components; i++) group[`${base}.${axes[i]}`] = c[i];
    }
  }

  /** Read a uniform value from the tweak group by uniform name (scalar → number,
   *  colour/vecN → number[]). The single read path, mirroring {@link setUniform}. */
  getUniform(name: string): number | number[] | undefined {
    const group = this.tweakGroup;
    const m = this.uniformParser?.metas.find((mm) => mm.name === name);
    if (!group || !m) return undefined;
    const base = `${m.folder} / ${m.name}`;
    if (m.components === 1) return group[base] as number;
    if (m.isColor) return group[base] as number[];
    const axes = ["x", "y", "z", "w"];
    return axes.slice(0, m.components).map((a) => group[`${base}.${a}`] as number);
  }

  /** Shader-uniform schema/applier, built and assigned by core from the shader. */
  uniformParser?: UniformParser;
  private _tweaksCanvas?: ShaderCanvas;

  /** Extensions plugged in with {@link use}. */
  readonly tweakSources: TweakSource[] = [];

  /**
   * Plug in an extension (particles, camera, …) so its `tweaks()` merge into the
   * panel and its `applyTweaks()` runs each frame. Returns the source for chaining.
   * Replaces the old `registerPresetSource` + manual schema/apply wiring.
   */
  protected addTweaks<T extends TweakSource>(source: T): T {
    this.tweakSources.push(source);
    return source;
  }

  /** Called by core to wire the shader applier (canvas + parser). */
  bindTweaks(canvas: ShaderCanvas, parser: UniformParser): void {
    this._tweaksCanvas = canvas;
    this.uniformParser = parser;
  }

  /**
   * Push the tweak group to the shader: uniforms, render passes, and every
   * plugged-in source. Call once per frame from `update()`. The group is the
   * shared source of truth, so this works whether or not the panel is shown.
   */
  applyTweaks(delta = 0): void {
    const group = this.tweakGroup;
    if (!group) return;
    // Blend every timeline onto the group before any of it reaches the shader.
    compositeTimelines(this, group, delta);
    if (this._tweaksCanvas && this.uniformParser) {
      this._tweaksCanvas.applyTweaks(group, this.uniformParser);
      this._tweaksCanvas.applyPasses(this.passesGroup);
    }
    // One fan-out: every source reads its own controls, and every Tweakable also
    // pulls the whole uniform set from the group by name (so shared/runtime
    // uniforms like the palette or the timeline reach extensions with no
    // per-uniform wiring in the sketch).
    for (const source of this.tweakSources) {
      source.applyTweaks(group);
      if (this.uniformParser && source instanceof Tweakable)
        source.applyUniforms(group, this.uniformParser);
    }
  }
}
