import { Float, type TweakGroup } from "../../thirdparty/tweaks/tweaks/tweaks";
import type { TweakSchema } from "../utils";
import { Tweakable } from "../../Tweakable";
import { isRuntimeKey } from "../experiment";
import { easeFn } from "./easing";
import { compositeOverrideBase } from "./composite";

/** Folder/prefix root for a timeline's `duration` control (a Values-tab param).
 *  Also used to exclude a timeline's own controls from keyframe capture, so
 *  authoring never accidentally keyframes them. */
const PREFIX_ROOT = "Timeline: ";

/** Folder for a timeline's runtime controls (`t`, `applied`, `playing`). It's a
 *  Debug-tab folder (never a schema/Values folder), so those three render only
 *  in the Debug panel — editable, and, being marked runtime, left out of
 *  presets. `duration` is the one control that lives in Values (see
 *  {@link PREFIX_ROOT}). */
const RUNTIME_FOLDER = "Debug";

/** Keyframes snap to a 1/GRID grid (matches the dev scrubber's step). Exported
 *  so the timeline window's arrow-key nudge steps by the same grid unit. */
export const GRID = 32;

type NS = Record<string, any>;
type Timed = { time: number };

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const byTime = (a: Timed, b: Timed): number => a.time - b.time;

/** First entry after `t` in a time-sorted list (or undefined). */
function after<T extends Timed>(list: T[], t: number): T | undefined {
  return list.find((e) => e.time > t);
}
/** Last entry before `t` in a time-sorted list (or undefined). */
function before<T extends Timed>(list: T[], t: number): T | undefined {
  let out: T | undefined;
  for (const e of list) {
    if (e.time < t) out = e;
    else break;
  }
  return out;
}

export type KeyframeValue = number | number[] | string;

/** How a timeline stores its keyframe values:
 *  - `absolute`: the raw value (coupled to the variation it was captured on).
 *  - `relative`: a delta from the live baseline, so one animation re-composites
 *    against whatever look is active (see the design discussion / plan §"the
 *    flag is a data transformation"). Set per-timeline (default) and overridable
 *    per-key (see {@link SnapshotTimeline.keyMode}). */
export type TimelineMode = "absolute" | "relative";

/** `value − base`, component-wise for arrays. Strings (and shape mismatches)
 *  pass through unchanged — a delta on a texture path is meaningless, so such
 *  keys are effectively always absolute regardless of mode. */
export function subDelta(value: KeyframeValue, base: KeyframeValue | undefined): KeyframeValue {
  if (typeof value === "number" && typeof base === "number") return value - base;
  if (Array.isArray(value) && Array.isArray(base)) return value.map((v, i) => v - (base[i] ?? 0));
  return value;
}

/** `base + delta`, the inverse of {@link subDelta}. */
export function addDelta(delta: KeyframeValue, base: KeyframeValue | undefined): KeyframeValue {
  if (typeof delta === "number" && typeof base === "number") return delta + base;
  if (Array.isArray(delta) && Array.isArray(base)) return delta.map((d, i) => d + (base[i] ?? 0));
  return delta;
}

/** The additive identity matching `v`'s shape — a relative key ramps in from
 *  this ("no effect") rather than from the sketch baseline. */
function zeroLike(v: KeyframeValue | undefined): KeyframeValue | undefined {
  return Array.isArray(v) ? v.map(() => 0) : typeof v === "number" ? 0 : v;
}

export interface Keyframe {
  time: number;
  /** Tweak-group key -> overridden value, e.g. `"Palette / u_color1": [1,0,0,1]`. */
  values: Record<string, KeyframeValue>;
  /** Per-key ease overrides, keyed the same as `values` — each uniform's ease
   *  is independent even when it shares a time-keyed Keyframe with others.
   *  `easeIn` is the ease applied when interpolating *toward* this
   *  keyframe; `easeOut` when interpolating *away from* it (used when the
   *  next keyframe has no `easeIn` for that key). */
  ease?: Record<string, { easeIn?: string; easeOut?: string }>;
}

/** What the playhead does on reaching *its own section's end* during free
 *  playback (forward only):
 *  - `continue`: pass straight through into whatever comes next
 *  - `stop`: pause exactly at the section's end
 *  - `loop`: rewind by the section's own length and keep going, replaying it */
export type SectionPlayback = "continue" | "loop" | "stop";

/** A named marker on the timeline. Its `[time, end)` span *is* the section it
 *  names; `playback` governs free playback across it (see above). `end` is
 *  normally unset, meaning "wherever the next section starts" (or the
 *  timeline end, for the last one) — it only holds an explicit value once its
 *  own end handle has been dragged independently of the next section's start,
 *  which can open a gap between them (overlap is disallowed — dragging into
 *  a neighbor pushes its near edge back instead, see {@link SnapshotTimeline.moveSection}). */
export interface SectionKeyframe {
  time: number;
  id: string;
  playback: SectionPlayback;
  end?: number;
}

/** Seed shape for defining sections in code (playback defaults to "continue"). */
export type SectionSeed = { time: number; id: string; playback?: SectionPlayback; end?: number };

export interface SerializedTimeline {
  id: string;
  keyframes: Keyframe[];
  sections?: SectionKeyframe[];
  /** Timeline default value mode; absent ⇒ `absolute` (back-compat). */
  mode?: TimelineMode;
  /** Per-key mode overrides, by group key; absent ⇒ all follow `mode`. */
  keyModes?: Record<string, TimelineMode>;
}

/** Fresh keyframe from saved data — accepts the old `{ time, snapshot: { sketch } }`
 *  shape, and copies values so edits never mutate the source (e.g. the eagerly
 *  imported tweaks.json module object). */
function normalizeKeyframe(d: any): Keyframe {
  const src: Record<string, KeyframeValue> = d.values ?? d.snapshot?.sketch ?? {};
  const values: Record<string, KeyframeValue> = {};
  for (const k in src) {
    const v = src[k];
    values[k] = Array.isArray(v) ? v.slice() : v;
  }
  const kf: Keyframe = { time: d.time, values };
  if (d.ease) {
    // Current per-key format — copy so edits never mutate the source.
    const ease: Record<string, { easeIn?: string; easeOut?: string }> = {};
    for (const k in d.ease) ease[k] = { ...d.ease[k] };
    kf.ease = ease;
  } else if (d.easeIn || d.easeOut) {
    // Legacy format: one ease pair shared by every key on the keyframe.
    // Migrate it onto each key so it keeps its prior effective playback,
    // then future edits become independent per uniform.
    const ease: Record<string, { easeIn?: string; easeOut?: string }> = {};
    for (const k in values) {
      const e: { easeIn?: string; easeOut?: string } = {};
      if (d.easeIn) e.easeIn = d.easeIn;
      if (d.easeOut) e.easeOut = d.easeOut;
      ease[k] = e;
    }
    kf.ease = ease;
  }
  return kf;
}

function normalizeSection(s: SectionSeed): SectionKeyframe {
  const out: SectionKeyframe = { time: s.time, id: s.id, playback: s.playback ?? "continue" };
  if (s.end !== undefined) out.end = s.end;
  return out;
}

/**
 * Blend two keyframe values, component-wise for arrays.
 *
 * Arrays are how a colour is stored (`[r, g, b, a]` in 0..1), so this is what
 * makes a keyframed colour ramp between keys instead of stepping at each one.
 * Blending straight in RGB rather than through HSV is deliberate: it is what
 * mixing the two uniform values in the shader would do, so what the timeline
 * plays back matches what the same two colours cross-faded would look like.
 *
 * Returns undefined when the two cannot be blended at all — a texture key, or
 * a shape mismatch — leaving it to the caller to decide which end to hold.
 */
function lerpValue(
  a: KeyframeValue,
  b: KeyframeValue,
  f: number,
): KeyframeValue | undefined {
  if (typeof a === "number" && typeof b === "number") return a + (b - a) * f;
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.map((v, i) => v + (b[i] - v) * f);
  }
  return undefined;
}

/**
 * Sample one key at time `t`: finds the surrounding keyframes that define it
 * and interpolates numbers between them, eased by the segment's ease — the
 * destination keyframe's `easeIn`, else the source's `easeOut`, else linear
 * (see easing.ts). If only a keyframe *after* `t` exists,
 * ramps in from `baseline` (the sketch's authored value) the same way.
 * Returns undefined when no keyframe defines the key.
 */
export function sampleKey(
  keyframes: Keyframe[],
  key: string,
  t: number,
  baseline?: KeyframeValue,
): KeyframeValue | undefined {
  let prev: Keyframe | undefined;
  let next: Keyframe | undefined;
  for (const kf of keyframes) {
    if (kf.values[key] === undefined) continue;
    if (kf.time <= t) prev = kf;
    if (kf.time >= t) {
      next = kf;
      break; // sorted: first at/after t; no later prev possible
    }
  }

  const pv = prev?.values[key];
  const nv = next?.values[key];

  if (prev && next) {
    if (prev.time === next.time) return pv;
    const raw = (t - prev.time) / (next.time - prev.time);
    const f = easeFn(next.ease?.[key]?.easeIn ?? prev.ease?.[key]?.easeOut)(raw);
    // Values with no midpoint (a texture key) hold at prev, as they always did.
    return lerpValue(pv as KeyframeValue, nv as KeyframeValue, f) ?? pv;
  }
  if (prev) return pv;
  if (next) {
    if (baseline !== undefined && next.time > 0) {
      const f = easeFn(next.ease?.[key]?.easeIn)(t / next.time);
      const v = lerpValue(baseline, nv as KeyframeValue, f);
      if (v !== undefined) return v;
    }
    return nv;
  }
  return undefined;
}

/** Sample every key any keyframe defines at time `t` (see {@link sampleKey}). */
export function sampleKeyframes(
  keyframes: Keyframe[],
  t: number,
  baselineOf?: (key: string) => KeyframeValue | undefined,
): Record<string, KeyframeValue> {
  const out: Record<string, KeyframeValue> = {};
  if (keyframes.length === 0) return out;

  const allKeys = new Set<string>();
  for (const kf of keyframes) for (const k in kf.values) allKeys.add(k);

  for (const k of allKeys) {
    const v = sampleKey(keyframes, k, t, baselineOf?.(k));
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * A snapshot timeline: a scrubbable, keyframeable set of uniform overrides.
 *
 * The control values live in the tweak group (the single source of truth),
 * but land there two different ways:
 * - `duration` is a stored schema param ({@link Tweakable.float}) → a **Values**
 *   tab control, serialized with the variation.
 * - `t`/`playing` are **runtime** group uniforms, added straight to the
 *   group and flagged `isRuntime` in {@link applyTweaks}. That puts them in the
 *   **Debug** tab (editable rows), keeps them out of presets, and keeps them off
 *   the Values tab (a runtime folder is never a schema folder). `t` is the live
 *   playhead; `playing` is set on events, not every frame, so a Debug
 *   edit sticks until the next event.
 *
 * Whether this timeline's sampled values actually reach the group is a plain
 * per-frame decision, not group state: the sketch calls {@link apply}(on) each
 * frame to declare intent, and the dev editor can override that with solo /
 * mute-all via {@link editorApplyOverride}. The effective decision is
 * {@link applied}; see {@link update}.
 *
 * Either way, {@link applyTweaks} caches a direct reference to each group entry
 * (`groupWrappers`); every read/write below goes through the *same object* the
 * panel edits, so it can never drift out of sync.
 *
 * Driving happens in two tiers:
 * - **Raw drivers** (`setTime`/`startPlay`/`stopPlay`) always take effect. The
 *   dev timeline window uses these — it is the sole authority while previewing.
 * - **Sketch-facing API** (`seek`/`play`/`pause`/`resume` + section variants)
 *   no-ops while `authoring` is set by the window, so previewing an edit fully
 *   overrides the sketch's own play/seek/reset logic. In production the window
 *   never runs, `authoring` stays false, and the sketch drives normally.
 */
/** Any timeline's weight key, for spotting a mixer timeline. */
const WEIGHT_KEY_RE = new RegExp(`^${PREFIX_ROOT}.+ / weight$`);

/** Bumped once per composited frame; timelines record the frame they were
 *  advanced on so the library can tick the ones no sketch drives. */
let frameCounter = 0;
export function beginTimelineFrame(): number {
  return ++frameCounter;
}
export function currentTimelineFrame(): number {
  return frameCounter;
}

export class SnapshotTimeline extends Tweakable {
  readonly id: string;
  readonly prefix: string;

  /** Value keyframes, kept sorted by time. */
  keyframes: Keyframe[] = [];
  /** Section markers, kept sorted by time. Serialized with the timeline. */
  sectionKeyframes: SectionKeyframe[] = [];

  /** Default value mode for newly captured keys (see {@link TimelineMode}).
   *  Flip it through {@link setMode} — assigning directly won't rebase the
   *  existing keyframes and will corrupt them. */
  mode: TimelineMode = "absolute";
  /** Per-key overrides of {@link mode}, by group key. Absent ⇒ follow `mode`.
   *  Change through {@link setKeyMode} for the same rebasing reason. */
  keyMode: Record<string, TimelineMode> = {};

  /** Set only by the dev timeline window while it previews this timeline. */
  authoring = false;

  /** Group keys this timeline currently overrides (restored to their
   *  {@link overrideBase} on apply-off). */
  readonly dirtyKeys = new Set<string>();

  /** For each key in {@link dirtyKeys}, the authored value captured the frame
   *  the override began. This — not `saved` — is the key's baseline while the
   *  timeline drives its live value: it's what SAVE/dirty read (so a live panel
   *  edit that predates the override is what gets persisted, per the layered
   *  model baseline → panel edit → timeline override → shader), and what the
   *  live value is restored to when the override lifts (so the edit survives an
   *  enable/disable cycle instead of snapping back to the preset). */
  readonly overrideBase = new Map<string, KeyframeValue>();

  // `duration` is a stored schema param — this registration creates its group
  // entry (Values tab). Its default is seeded in the constructor body (opts
  // isn't in scope for field initializers), before `tweaks()` is ever called.
  private durationReg = this.float("duration", 1, 0, 50, 0.1);
  /** How strongly this timeline contributes, 0..1. A registered param rather
   *  than a runtime key so it lands on the Values tab beside duration: that is
   *  what makes it savable per variation and keyframeable by another timeline,
   *  which is the whole point of a mixer. */
  private weightReg = this.float("weight", 1, 0, 1, 0.001);

  // `t`/`playing` are runtime group uniforms (added in applyTweaks), so they
  // have no Tweakable registration. These plain wrappers only stand in before
  // the group exists — e.g. a seek() during the sketch's init, ahead of the
  // first applyTweaks — and are never read once the group entries are cached.
  private tFallback = { value: 0 };
  private playingFallback = { value: 0 };

  /** Direct references to this timeline's own group namespace entries —
   *  populated once the group exists, in {@link applyTweaks}. */
  private groupWrappers: Partial<
    Record<"t" | "duration" | "playing" | "weight", { value: any }>
  > = {};

  /** The sketch's per-frame "this timeline should be live" intent, set via
   *  {@link apply}. Plain state, not a group uniform — nothing writes it but
   *  the sketch, once per frame. */
  private appliedFlag = false;

  /** Dev-editor override of {@link appliedFlag}: `true`/`false` forces this
   *  timeline live / muted (solo, mute-all), `null` defers to the sketch. Set
   *  each frame by the timeline window; stays `null` in production (the window
   *  never runs), so the sketch's own {@link apply} decides. */
  editorApplyOverride: boolean | null = null;

  // Playback range state, set by startPlay().
  private rangeFrom = 0;
  private rangeTo = 1;
  /** Seconds to cross the current `[rangeFrom, rangeTo]` range (not the whole
   *  0..1 timeline) — so a section can play at its own authored speed. */
  private rangeDuration = 1;
  private loop = false;
  private onCompleteCb?: () => void;

  /** Set by `advance()` when free playback stops because it crossed a
   *  section with a `"stop"` mode — so the editor's selection can stay
   *  pinned to that section (rather than falling through to whatever
   *  `activeSection()` would otherwise resolve at the exact boundary).
   *  Cleared by any raw driver that moves the playhead on purpose. */
  stoppedAtSection: SectionKeyframe | null = null;

  private prevApplied = false;
  private lastApplied: Record<string, KeyframeValue> = {};

  private savedStateJSON = "";

  constructor(id: string, opts: { duration?: number; sections?: SectionSeed[]; mode?: TimelineMode } = {}) {
    super();
    this.id = id;
    this.prefix = `${PREFIX_ROOT}${id}`;
    this.sectionKeyframes = (opts.sections ?? []).map(normalizeSection).sort(byTime);
    this.durationReg.value = opts.duration ?? 1;
    this.mode = opts.mode ?? "absolute";
  }

  /** The value mode in force for `key`: its per-key override, else the timeline
   *  default. (Strings behave absolute regardless — see {@link subDelta}.) */
  effectiveMode(key: string): TimelineMode {
    return this.keyMode[key] ?? this.mode;
  }

  tweaks(): TweakSchema {
    return { [this.prefix]: this.tweakFields() };
  }
  applyTweaks(group: TweakGroup): void {
    // Cache direct references to this timeline's own group entries — the single
    // source of truth every getter/driver below reads and writes.
    //
    // No `readTweaks` here (unlike ParticleSystem's applyTweaks): that call
    // copies the group into the base class's registration wrappers, which only
    // matters when those wrappers *are* the shader's material uniforms. Ours
    // aren't — our values reach the shader through the sketch's own
    // `setUniform("t_<id>_t", tl.t)` reads, and `tl.t` reads the group entry
    // straight back — so the copy would be dead work into objects nobody reads.
    const ns = group.nameSpace as NS;
    this.groupWrappers.duration = ns[`${this.prefix} / duration`];
    this.groupWrappers.weight = ns[`${this.prefix} / weight`];

    // `t`/`playing` aren't in the schema (that would put them on the Values
    // tab). Add them straight to the group as runtime uniforms so they show as
    // editable rows in the Debug tab and stay out of presets. This is
    // idempotent — a relaunch rebuilds the group and the next frame re-adds
    // them — and never writes a value (only the default, on first create), so a
    // Debug edit to playing is not clobbered.
    this.groupWrappers.t = this.ensureRuntime(group, "t", 0, 0, 1, 0.001);
    this.groupWrappers.playing = this.ensureRuntime(group, "playing", 0, 0, 1, 1);

  }

  /** Ensure `<RUNTIME_FOLDER> / <id> <leaf>` exists in the group as a runtime
   *  uniform (an editable Debug-tab row, excluded from presets) and return it. */
  private ensureRuntime(group: TweakGroup, leaf: string, def: number, min: number, max: number, step: number): { value: any } {
    const ns = group.nameSpace as NS;
    const key = `${RUNTIME_FOLDER} / ${this.id} ${leaf}`;
    if (!ns[key]) group.add(key, Float(def, min, max, step));
    ns[key].isRuntime = true;
    ns[key].isTimeline = true;
    return ns[key];
  }

  //
  // Once applyTweaks has cached the group entries, these resolve to them — the
  // SAME objects the panel edits. Before that (e.g. a seek() during the sketch's
  // init, ahead of the first applyTweaks) they fall back to a stand-in wrapper
  // (`durationReg` for duration — which also seeds the schema default — and the
  // plain `*Fallback` wrappers for the runtime pair). Every read and write of
  // t/duration/playing goes through one of these, so there is never a
  // second copy to keep in sync.
  private get tw() { return this.groupWrappers.t ?? this.tFallback; }
  private get durw() { return this.groupWrappers.duration ?? this.durationReg; }
  private get playingw() { return this.groupWrappers.playing ?? this.playingFallback; }

  get tWrapper() { return this.tw; }
  get durationWrapper() { return this.durw; }
  get t(): number { return this.tw.value; }
  get duration(): number { return this.durw.value; }
  /** Effective "write my values to the group this frame?" — the dev editor's
   *  solo/mute-all override ({@link editorApplyOverride}) if set, else the
   *  sketch's own {@link apply} intent. */
  get applied(): boolean { return this.editorApplyOverride ?? this.appliedFlag; }
  get playing(): boolean { return !!this.playingw.value; }

  /** Group key holding this timeline's weight — what a mixer timeline keys. */
  get weightKey(): string { return `${this.prefix} / weight`; }
  get weight(): number {
    const w = this.groupWrappers.weight?.value;
    return typeof w === "number" ? w : 1;
  }
  set weight(v: number) {
    if (this.groupWrappers.weight) this.groupWrappers.weight.value = v;
  }

  /** Whether this timeline keyframes some *other* timeline's weight, which
   *  makes it a mixer and forces it to be evaluated first. Self-reference is
   *  ignored: a timeline cannot drive its own weight. */
  drivesWeights(): boolean {
    for (const kf of this.keyframes) {
      for (const k in kf.values) {
        if (WEIGHT_KEY_RE.test(k) && k !== this.weightKey) return true;
      }
    }
    return false;
  }


  /** Set the playhead. Whether the result reaches the group is a separate
   *  decision (see {@link apply}) — moving `t` no longer implies applied. */
  setTime(t01: number): void {
    this.tw.value = clamp01(t01);
    this.stoppedAtSection = null;
  }

  /** Start playback. `duration` is seconds to cross the whole `[from, to]`
   *  range (defaults to the panel's `duration` control). Section playback
   *  modes (`stop`/`loop`/`continue`) are always obeyed on the way forward,
   *  whether this is a bare 0..1 play or an explicit-range one (e.g.
   *  `playSection`) — a section's own `stop` is what pauses playback exactly
   *  at its end, regardless of who started the play. */
  startPlay(opts: { from?: number; to?: number; loop?: boolean; duration?: number; onComplete?: () => void } = {}): void {
    const explicitRange = opts.from !== undefined || opts.to !== undefined;
    this.rangeFrom = opts.from ?? 0;
    this.rangeTo = opts.to ?? 1;
    this.rangeDuration = opts.duration ?? this.duration;
    this.loop = opts.loop ?? !explicitRange;
    this.onCompleteCb = opts.onComplete;
    if (opts.from !== undefined) this.tw.value = clamp01(opts.from);
    this.playingw.value = 1;
    this.stoppedAtSection = null;
  }

  stopPlay(): void {
    this.playingw.value = 0;
  }

  /** The sketch's per-frame declaration that this timeline should be live (its
   *  sampled values written to the group). Plain intent — the dev editor can
   *  still override it via {@link editorApplyOverride} (solo / mute-all). Not a
   *  playhead driver, so never authoring-gated; call it every frame. */
  apply(on = true): void {
    this.appliedFlag = on;
  }


  seek(t01: number): void {
    if (!this.authoring) this.setTime(t01);
  }

  play(opts: Parameters<SnapshotTimeline["startPlay"]>[0] = {}): void {
    if (!this.authoring) this.startPlay(opts);
  }

  pause(): void {
    if (!this.authoring) this.stopPlay();
  }

  /** Resume the range/onComplete set by the last `play()` (unlike `play()`,
   *  doesn't reset the range) — for a pause/resume UI. */
  resume(): void {
    if (this.authoring) return;
    this.playingw.value = 1;
  }

  seekInSection(id: string, f01: number): void {
    const [from, to] = this.sectionRange(id);
    this.seek(from + (to - from) * clamp01(f01));
  }

  playSection(id: string, opts: { loop?: boolean; duration?: number; onComplete?: () => void } = {}): void {
    const [from, to] = this.sectionRange(id);
    this.play({ from, to, ...opts });
  }

  /** Like `playSection` but preserves the current playhead position — resumes
   *  playback of the section from wherever `t` currently is instead of jumping
   *  to the section's start. The play range is still clamped to the section. */
  resumeSection(id: string, opts: { loop?: boolean; duration?: number; onComplete?: () => void } = {}): void {
    if (this.authoring) return;
    const [from, to] = this.sectionRange(id);
    this.rangeFrom = from;
    this.rangeTo = to;
    this.rangeDuration = opts.duration ?? this.duration;
    this.loop = opts.loop ?? false;
    this.onCompleteCb = opts.onComplete;
    this.playingw.value = 1;
    this.stoppedAtSection = null;
  }


  /** `[from, to)` span a named section covers: its own time up to its own
   *  `end` if it has one dragged independently, else the next section
   *  keyframe (or the end of the timeline). */
  sectionRange(id: string): [number, number] {
    const i = this.sectionKeyframes.findIndex((s) => s.id === id);
    if (i < 0) return [0, 1];
    return [this.sectionKeyframes[i].time, this.sectionEndAt(i)];
  }

  /** Resolved end of `sectionKeyframes[i]` — its own `end` if set, else where
   *  the next section starts, else the timeline end. */
  private sectionEndAt(i: number): number {
    const s = this.sectionKeyframes[i];
    return s.end ?? this.sectionKeyframes[i + 1]?.time ?? 1;
  }

  /** The section keyframe whose span contains the current `t` (or null — `t`
   *  can fall in a gap if a section's end was dragged short of the next
   *  section's start). */
  activeSection(): SectionKeyframe | null {
    const t = this.t + 1e-6;
    for (let i = this.sectionKeyframes.length - 1; i >= 0; i--) {
      const s = this.sectionKeyframes[i];
      if (s.time > t) continue;
      return t < this.sectionEndAt(i) ? s : null;
    }
    return null;
  }

  /** 0..1 progress of the current `t` within a named section (for shaders that
   *  want a per-phase factor instead of the raw timeline position). */
  sectionProgress(id: string): number {
    const [from, to] = this.sectionRange(id);
    return to > from ? clamp01((this.t - from) / (to - from)) : 0;
  }

  /** Add a section keyframe at the current (snapped) time, or update the one
   *  already there. Returns the section. */
  addSection(opts: { time?: number; id?: string; playback?: SectionPlayback } = {}): SectionKeyframe {
    const time = opts.time ?? this.snappedTime();
    const existing = this.sectionKeyframes.find((s) => s.time === time);
    if (existing) {
      if (opts.id) existing.id = opts.id;
      return existing;
    }
    const s: SectionKeyframe = { time, id: opts.id ?? this.uniqueSectionId(), playback: opts.playback ?? "continue" };
    this.sectionKeyframes.push(s);
    this.sectionKeyframes.sort(byTime);
    return s;
  }

  removeSection(section: SectionKeyframe): void {
    const i = this.sectionKeyframes.indexOf(section);
    if (i >= 0) this.sectionKeyframes.splice(i, 1);
    if (this.stoppedAtSection === section) this.stoppedAtSection = null;
  }

  /** "Add a section" as splitting whatever the playhead currently sits in —
   *  an existing section's span, or an ungoverned gap (before the first
   *  section, or one opened by dragging a section's end short of the next
   *  one's start). A new keyframe at `t` becomes the boundary; the right side
   *  is always "furthest right until a section or the timeline end" for
   *  free (that's just how `sectionRange` resolves an unset `end`). When `t`
   *  is in a gap, the left side also needs a real keyframe — at "furthest
   *  left until a section [end] or the start" — so it becomes an actual
   *  section instead of staying ungoverned; when `t` is inside an existing
   *  section, that section already covers the left side, so it's just
   *  shortened by the new boundary landing inside it. */
  divideSection(): SectionKeyframe {
    const t = this.snappedTime();
    if (!this.activeSection()) {
      const from = this.gapStartBefore(t);
      if (from < t) this.addSection({ time: from });
    }
    return this.addSection({ time: t });
  }

  /** Where the gap containing `t` begins: the resolved end of the last
   *  section that ends at or before `t`, or 0 if none. */
  private gapStartBefore(t: number): number {
    let start = 0;
    for (let i = 0; i < this.sectionKeyframes.length; i++) {
      const end = this.sectionEndAt(i);
      if (end > t) break;
      start = end;
    }
    return start;
  }

  /** Seek the playhead to the next/previous section keyframe; returns it.
   *  Editor-facing (raw driver, so it works while authoring). */
  gotoNextSection(): SectionKeyframe | null {
    return this.gotoIn(this.sectionKeyframes, +1);
  }
  gotoPrevSection(): SectionKeyframe | null {
    return this.gotoIn(this.sectionKeyframes, -1);
  }

  private uniqueSectionId(): string {
    let n = this.sectionKeyframes.length + 1;
    while (this.sectionKeyframes.some((s) => s.id === `section ${n}`)) n++;
    return `section ${n}`;
  }

  /**
   * Advance the playhead. Sampling and writing no longer happen here — the
   * compositor does both, once per frame, after every timeline has advanced.
   *
   * That split is what makes weighted mixing possible: several timelines can
   * contribute to the same key and be summed against one shared baseline,
   * where writing from inside each timeline meant the last one simply won and
   * captured a "base" the previous one had already overwritten.
   *
   * The signature is unchanged, so sketches that already call this each frame
   * keep working untouched.
   */
  update(_group: TweakGroup, delta: number): void {
    this.tickedFrame = frameCounter;
    if (!this.applied) return;
    if (this.playing) this.advance(delta);
  }

  /** Frame this timeline was last advanced on, so the library can tick the
   *  ones no sketch code knows about without double-advancing the rest. */
  tickedFrame = -1;

  private advance(delta: number): void {
    const span = this.rangeTo - this.rangeFrom;
    if (span === 0) return;
    const dir = span > 0 ? 1 : -1;
    // rangeDuration is seconds to cross the whole range, so the rate scales by
    // its width — a 0.3-wide section and a 0..1 loop with the same duration
    // both take that many seconds, regardless of how much timeline they span.
    const from = this.t;
    let t = from + dir * (Math.abs(span) / (this.rangeDuration || 1)) * delta;

    // Section playback (forward only): if this step crosses the end of the
    // section we're currently in, obey its own mode before the range-end
    // handling — always, regardless of whether this play covers the whole
    // timeline or an explicit range (e.g. playSection).
    if (dir > 0) {
      const i = this.sectionKeyframes.findIndex((_, idx) => {
        const end = this.sectionEndAt(idx);
        return end > from && end <= t;
      });
      if (i >= 0) {
        const s = this.sectionKeyframes[i];
        if (s.playback !== "continue") {
          const end = this.sectionEndAt(i);
          if (s.playback === "stop") {
            this.tw.value = end;
            this.playingw.value = 0;
            this.stoppedAtSection = s;
          } else {
            // loop: rewind by the section's own length and keep going.
            this.tw.value = t - (end - s.time);
          }
          return;
        }
      }
    }

    const reachedEnd = dir > 0 ? t >= this.rangeTo : t <= this.rangeTo;
    if (reachedEnd) {
      if (this.loop) {
        const over = dir > 0 ? t - this.rangeTo : this.rangeTo - t;
        t = this.rangeFrom + dir * (over % Math.abs(span));
      } else {
        t = this.rangeTo;
        this.playingw.value = 0;
        const cb = this.onCompleteCb;
        this.onCompleteCb = undefined;
        cb?.();
      }
    }
    this.tw.value = t;
  }

  /** Sample the keyframes at `t` and write the result into the group; keys the
   *  previous sample touched but this one doesn't are restored to the authored
   *  {@link overrideBase} captured before the override. */
  /**
   * What this timeline wants each key to be at time `t`, with relative keys
   * already resolved against their authored value.
   *
   * Pure: it reads the group but writes nothing. The compositor decides what
   * actually lands, because with several timelines driving one key the answer
   * is a weighted sum, not whichever of them ran last.
   */
  sampleContributions(group: TweakGroup): Record<string, KeyframeValue> {
    const ns = group.nameSpace as NS;
    // Relative keys sample against a zero baseline (they ramp in from "no
    // effect", not from the sketch value) and have the live baseline added back
    // below; absolute keys sample and write straight through.
    const sampled = sampleKeyframes(this.keyframes, this.t, (k) =>
      this.effectiveMode(k) === "relative" ? zeroLike(ns[k]?.saved) : ns[k]?.saved,
    );
    const out: Record<string, KeyframeValue> = {};
    for (const k in sampled) {
      if (!ns[k]) continue;
      out[k] =
        this.effectiveMode(k) === "relative"
          ? addDelta(sampled[k], ns[k].saved)
          : sampled[k];
    }
    return out;
  }

  /**
   * Map of namespace key → timestamp of the last user edit on that key.
   * Populated from the panel render (gui.ts) so the timeline knows not to
   * fight an active slider/number drag. Cleared on timeline disable.
   */
  private static userEditTimestamps = new Map<string, number>();
  private static readonly USER_EDIT_TIMEOUT = 500;
  /** Timestamp of the most recent edit to *any* key, regardless of which —
   *  drives "turn authoring on the moment the user touches a slider" in the
   *  timeline window, which doesn't care which specific key moved. */
  private static lastAnyEditTime = 0;

  /** Mark a namespace key as having been edited by the user right now. */
  static markUserEdit(key: string): void {
    const now = performance.now();
    SnapshotTimeline.userEditTimestamps.set(key, now);
    SnapshotTimeline.lastAnyEditTime = now;
  }

  /** Whether any key was edited within the last `withinMs` — same-frame (or
   *  next-frame) detection of "the user just moved something in the panel". */
  static recentlyEditedAnyKey(withinMs = 100): boolean {
    return performance.now() - SnapshotTimeline.lastAnyEditTime < withinMs;
  }

  /** Whether the given namespace key was recently edited by the user and
   *  should NOT be overwritten by a timeline apply. Cleans up stale entries
   *  on access so the map doesn't grow unboundedly. */
  static isUserEditing(key: string): boolean {
    const t = SnapshotTimeline.userEditTimestamps.get(key);
    if (t === undefined) return false;
    const expired = performance.now() - t >= SnapshotTimeline.USER_EDIT_TIMEOUT;
    if (expired) SnapshotTimeline.userEditTimestamps.delete(key);
    return !expired;
  }

  /** Raw markUserEdit timestamp for `key`, with no expiry — unlike
   *  isUserEditing (a "still actively dragging" check with a ~500ms cutoff),
   *  this is for identifying *which* key was edited most recently regardless
   *  of how long ago (see captureDirty). */
  static lastEditTime(key: string): number | undefined {
    return SnapshotTimeline.userEditTimestamps.get(key);
  }

  /** Restore `k`'s live group value to its captured base (else `saved`) and
   *  drop the captured base. */
  restoreBase(ns: NS, k: string): void {
    const base = this.overrideBase.get(k);
    if (ns[k]) ns[k].value = base !== undefined ? base : ns[k].saved;
    this.overrideBase.delete(k);
  }

  /** Restore every overridden key to its authored base (preview off / revert). */
  clearOverrides(group: TweakGroup): void {
    const ns = group.nameSpace as NS;
    for (const k of this.dirtyKeys) this.restoreBase(ns, k);
    this.dirtyKeys.clear();
    this.lastApplied = {};
  }


  /** Snap a 0..1 time to the keyframe grid (all keyframes live on it). */
  snapTime(t: number): number {
    return Math.round(clamp01(t) * GRID) / GRID;
  }

  private snappedTime(): number {
    return this.snapTime(this.t);
  }

  /** Move a keyframe to a new (grid-snapped) time. No-op if the target cell is
   *  already taken by another keyframe, so identities stay stable during a drag. */
  moveKeyframe(kf: Keyframe, newTime01: number): void {
    const t = this.snapTime(newTime01);
    if (t === kf.time || this.keyframes.some((k) => k !== kf && k.time === t)) return;
    kf.time = t;
    this.keyframes.sort(byTime);
  }

  /** Move a single uniform's value to a new (grid-snapped) time, independent
   *  of any other uniform sharing its current keyframe — splitting it out of
   *  that keyframe (deleting it if that empties it) and merging it into
   *  whatever keyframe already exists at the new time, creating one there if
   *  none does. Takes/returns the value's own time rather than a `Keyframe`
   *  reference, since the source keyframe can be deleted or the value
   *  reparented into a different one; the caller (a drag) should track the
   *  returned time as the value's new "from" for the next move. */
  moveKeyframeValue(key: string, fromTime: number, newTime01: number): number {
    const kf = this.keyframeAt(fromTime);
    if (!kf || kf.values[key] === undefined) return fromTime;
    const t = this.snapTime(newTime01);
    if (t === fromTime) return fromTime;
    const value = kf.values[key];
    const ease = kf.ease?.[key];
    delete kf.values[key];
    if (kf.ease) delete kf.ease[key];
    if (Object.keys(kf.values).length === 0) {
      const idx = this.keyframes.indexOf(kf);
      if (idx >= 0) this.keyframes.splice(idx, 1);
    }
    let dest = this.keyframes.find((k) => k.time === t);
    if (!dest) {
      dest = { time: t, values: {} };
      this.keyframes.push(dest);
      this.keyframes.sort(byTime);
    }
    dest.values[key] = value;
    if (ease) (dest.ease ??= {})[key] = ease;
    return t;
  }

  /** Move a section's start to a new (grid-snapped) time — independent of
   *  wherever the previous section's end is, so this can open a gap between
   *  them. It can't invert past the previous section's own start, though:
   *  dragging into the previous section instead pushes its end back to make
   *  room, down to and including zero-length (its start and this new time
   *  coinciding is allowed here so it can reach exactly zero — see
   *  {@link pruneZeroLengthSections}, called once the drag ends, not here).
   *  No-op if the target cell is already taken by any other section keyframe. */
  moveSection(section: SectionKeyframe, newTime01: number): void {
    const i = this.sectionKeyframes.indexOf(section);
    if (i < 0) return;
    const prev = this.sectionKeyframes[i - 1];
    let t = this.snapTime(newTime01);
    if (prev) t = Math.max(t, prev.time);
    if (t === section.time || this.sectionKeyframes.some((s) => s !== section && s !== prev && s.time === t)) return;
    if (prev && t < this.sectionEndAt(i - 1)) prev.end = t;
    section.time = t;
    this.sectionKeyframes.sort(byTime);
  }

  /** Move a section's end to a new (grid-snapped) time — independent of
   *  wherever the next section starts (materializing an explicit `end` the
   *  first time it's dragged), so this can open a gap between them. It can't
   *  invert past the next section's own end, though: dragging into the next
   *  section instead pushes its start forward to make room (down to
   *  zero-length — see {@link pruneZeroLengthSections}, called once the drag
   *  ends, not here). */
  resizeSectionEnd(section: SectionKeyframe, newEnd01: number): void {
    const i = this.sectionKeyframes.indexOf(section);
    if (i < 0) return;
    const next = this.sectionKeyframes[i + 1];
    let t = this.snapTime(newEnd01);
    if (next) t = Math.min(t, this.sectionEndAt(i + 1));
    if (t === this.sectionEndAt(i)) return;
    if (next && t > next.time) next.time = t;
    section.end = t;
    if (next) this.sectionKeyframes.sort(byTime);
  }

  /** Drop any section whose resolved span has collapsed to zero (or less) —
   *  the finalization step after a start/end drag pushed a neighbor down to
   *  nothing. Only called on drag *end*, so a section can visibly shrink to
   *  zero mid-drag without disappearing until the pointer is released. */
  pruneZeroLengthSections(): void {
    this.sectionKeyframes = this.sectionKeyframes.filter((s, i) => this.sectionEndAt(i) > s.time + 1e-9);
    if (this.stoppedAtSection && !this.sectionKeyframes.includes(this.stoppedAtSection)) this.stoppedAtSection = null;
  }

  /** True for group keys that keyframes may override — skips runtime uniforms
   *  and timeline controls, so those are never captured. Public so the panel
   *  can skip offering a keyframe button on those same rows.
   *
   *  With one exception: *another* timeline's weight. That is the mixer — a
   *  timeline keyframing how much its neighbours contribute, fading them in
   *  and out. Its own weight stays excluded, so it cannot feed back into
   *  itself, and duration and the rest stay excluded as before. */
  isCapturable(ns: NS, key: string): boolean {
    if (!ns[key].used || isRuntimeKey(ns, key)) return false;
    if (!key.startsWith(PREFIX_ROOT)) return true;
    return WEIGHT_KEY_RE.test(key) && key !== this.weightKey;
  }

  /** Capture *every* capturable uniform (including clean ones) into a
   *  keyframe at the current (snapped) time, replacing the whole entry —
   *  "apply everything at this keyframe" is the point, so a full replace is
   *  correct here (unlike captureDirty/captureUserEdited, which merge). Used
   *  by the SET button. */
  capture(group: TweakGroup): void {
    const t = this.snappedTime();
    const ns = group.nameSpace as NS;
    const values: Record<string, KeyframeValue> = {};
    for (const k in ns) {
      if (!this.isCapturable(ns, k)) continue;
      // Relative keys store the delta from the live baseline, not the raw value.
      values[k] = this.effectiveMode(k) === "relative" ? subDelta(ns[k].value, ns[k].saved) : ns[k].value;
      this.dirtyKeys.add(k);
    }
    const entry: Keyframe = { time: t, values };
    const idx = this.keyframes.findIndex((kf) => kf.time === t);
    if (idx >= 0) this.keyframes[idx] = entry;
    else {
      this.keyframes.push(entry);
      this.keyframes.sort(byTime);
    }
  }

  /** Capture whichever currently-dirty capturable key(s) — diverged from what
   *  this timeline itself last applied, or from saved if never touched (the
   *  same reference hasDirty() uses) — were edited most recently, into a
   *  keyframe at the current time, merged in (not capture()'s destructive
   *  whole-entry replace). Used by the ADD button, as the manually-triggered
   *  equivalent of AUTO-ADD/captureUserEdited: it should target the exact
   *  same uniform(s) auto-add would, just on demand instead of continuously.
   *
   *  Two things auto-add gets "for free" from being polled every frame during
   *  the drag that ADD (a one-shot click, well after the drag ends) has to
   *  reconstruct explicitly:
   *   1. isUserEditing's ~500ms "still actively dragging" window has almost
   *      always already expired by click time — gating on it here (as an
   *      earlier version of this method did) meant ADD silently captured
   *      nothing. So this uses lastEditTime's raw, non-expiring timestamp
   *      instead — "how long ago", not "still within a window".
   *   2. Auto-add only ever sees *one* key dirty at a time, because it fires
   *      the instant that key goes dirty. A one-shot click can catch several
   *      unrelated keys sitting dirty at once (edited earlier, never saved) —
   *      capturing all of them would sweep those in too. So this narrows to
   *      the dirty key(s) sharing the single most recent edit timestamp,
   *      rather than every dirty key. */
  captureDirty(group: TweakGroup): boolean {
    const ns = group.nameSpace as NS;
    const dirty: string[] = [];
    let maxTime = -Infinity;
    for (const k in ns) {
      if (!this.isCapturable(ns, k)) continue;
      const reference = k in this.lastApplied ? this.lastApplied[k] : ns[k].saved;
      if (ns[k].value === reference) continue;
      dirty.push(k);
      const t = SnapshotTimeline.lastEditTime(k) ?? -Infinity;
      if (t > maxTime) maxTime = t;
    }
    let capturedAny = false;
    for (const k of dirty) {
      if ((SnapshotTimeline.lastEditTime(k) ?? -Infinity) !== maxTime) continue;
      this.captureKey(group, k);
      capturedAny = true;
    }
    return capturedAny;
  }

  /** Like captureDirty(), but only keyframes keys currently flagged as
   *  actively user-edited within the last moment (see
   *  markUserEdit/isUserEditing), instead of every key that's dirty — so
   *  touching one slider doesn't also snapshot every other
   *  currently-dirty-but-untouched key onto the same keyframe. Suited to
   *  AUTO-ADD's continuous per-frame polling (still mid-drag = still within
   *  the window); NOT suited to a one-shot button click (see captureDirty).
   *  Delegates to captureKey() per qualifying key, so each gets its own
   *  proper merge (and first-keyframe time-0 pin). Returns whether anything
   *  was actually captured. */
  captureUserEdited(group: TweakGroup): boolean {
    const ns = group.nameSpace as NS;
    let capturedAny = false;
    for (const k in ns) {
      if (!this.isCapturable(ns, k) || ns[k].value === ns[k].saved) continue;
      if (!SnapshotTimeline.isUserEditing(k)) continue;
      this.captureKey(group, k);
      capturedAny = true;
    }
    return capturedAny;
  }

  /** Capture a single key's live value at the current (snapped) time.
   *  If this is the first keyframe ever for this key, also pin the value at
   *  time 0 so the uniform is defined across the full range. */
  captureKey(group: TweakGroup, key: string): void {
    const ns = group.nameSpace as NS;
    if (!this.isCapturable(ns, key)) return;
    const value = this.effectiveMode(key) === "relative" ? subDelta(ns[key].value, ns[key].saved) : ns[key].value;
    const t = this.snappedTime();
    const hadKey = this.keyframes.some((kf) => key in kf.values);
    this.captureKeyAt(key, t, value);
    if (!hadKey) this.captureKeyAt(key, 0, value);
  }

  /** Insert (or update) a value for `key` at absolute `time` in the keyframe
   *  list, marking the key dirty. */
  private captureKeyAt(key: string, time: number, value: KeyframeValue): void {
    let kf = this.keyframes.find((kf) => kf.time === time);
    if (kf) {
      kf.values[key] = value;
    } else {
      kf = { time, values: { [key]: value } };
      this.keyframes.push(kf);
      this.keyframes.sort(byTime);
    }
    this.dirtyKeys.add(key);
  }

  /** Flip the timeline's default mode, rebasing every keyframe whose effective
   *  mode actually changes (keys with an explicit {@link keyMode} override keep
   *  theirs). Absolute→relative subtracts the current baseline; relative→absolute
   *  adds it back — so the composited *look* is preserved across the switch,
   *  only the stored representation changes. */
  setMode(group: TweakGroup, mode: TimelineMode): void {
    if (mode === this.mode) return;
    const before = new Map(this.trackKeys().map((k) => [k, this.effectiveMode(k)] as const));
    this.mode = mode;
    for (const [k, was] of before) {
      const now = this.effectiveMode(k);
      if (now !== was) this.convertKeyValues(group, k, now);
    }
  }

  /** Set (or override) one key's mode, rebasing its keyframes if it changed. */
  setKeyMode(group: TweakGroup, key: string, mode: TimelineMode): void {
    const was = this.effectiveMode(key);
    this.keyMode[key] = mode;
    if (mode !== was) this.convertKeyValues(group, key, mode);
  }

  /** Rewrite `key`'s stored keyframe values into the representation `to`
   *  demands, using the live baseline (`ns[key].saved`) as the pivot. */
  private convertKeyValues(group: TweakGroup, key: string, to: TimelineMode): void {
    const base = (group.nameSpace as NS)[key]?.saved;
    if (base === undefined) return;
    for (const kf of this.keyframes) {
      if (kf.values[key] === undefined) continue;
      kf.values[key] = to === "relative" ? subDelta(kf.values[key], base) : addDelta(kf.values[key], base);
    }
  }

  /** Whether any group value is tweaked away from what this timeline last
   *  applied (or, for untouched keys, away from its saved baseline). */
  hasDirty(group: TweakGroup): boolean {
    const ns = group.nameSpace as NS;
    for (const k in ns) {
      if (!this.isCapturable(ns, k)) continue;
      const reference = k in this.lastApplied ? this.lastApplied[k] : ns[k].saved;
      if (ns[k].value !== reference) return true;
    }
    return false;
  }

  // Keyframe navigation is editor-facing (raw driver, works while authoring).
  gotoNext(): void {
    this.gotoIn(this.keyframes, +1);
  }
  gotoPrev(): void {
    this.gotoIn(this.keyframes, -1);
  }

  /** Seek to the neighbouring entry of a time-sorted list; returns it. */
  private gotoIn<T extends Timed>(list: T[], dir: 1 | -1): T | null {
    const t = this.snappedTime();
    const entry = dir > 0 ? after(list, t) : before(list, t);
    if (entry) this.setTime(entry.time);
    return entry ?? null;
  }

  deleteNearest(): void {
    const t = this.snappedTime();
    const idx = this.keyframes.findIndex((k) => k.time === t);
    if (idx >= 0) this.keyframes.splice(idx, 1);
  }

  /** Every group key any keyframe overrides, sorted — one editor track each. */
  trackKeys(): string[] {
    const keys = new Set<string>();
    for (const kf of this.keyframes) for (const k in kf.values) keys.add(k);
    return [...keys].sort();
  }

  /** The keyframe exactly at `time` (or undefined). */
  keyframeAt(time: number): Keyframe | undefined {
    return this.keyframes.find((k) => k.time === time);
  }

  /** The keyframe closest to the playhead (or null). */
  nearest(): Keyframe | null {
    const t = this.t;
    return this.keyframes.reduce<Keyframe | null>(
      (a, b) => (!a || Math.abs(b.time - t) < Math.abs(a.time - t) ? b : a),
      null,
    );
  }

  /** Drop one override from a keyframe (deleting it if emptied) and restore
   *  that key's live value to its saved baseline. */
  removeKeyframeValue(group: TweakGroup, key: string, targetKf?: Keyframe): void {
    const kf = targetKf ?? this.nearest();
    if (!kf) return;
    delete kf.values[key];
    if (kf.ease) delete kf.ease[key];
    if (Object.keys(kf.values).length === 0) {
      const idx = this.keyframes.indexOf(kf);
      if (idx >= 0) this.keyframes.splice(idx, 1);
    }
    const ns = group.nameSpace as NS;
    if (ns[key]?.saved !== undefined) ns[key].value = ns[key].saved;
  }

  /** Remove every keyframe entry for `key` across all keyframes, cleaning up
   *  any emptied keyframes, and restore the live value to its captured base
   *  (else saved baseline) — same restore rule as {@link restoreBase}, since
   *  this key is no longer under any override. */
  removeAllKeyframesForKey(group: TweakGroup, key: string): void {
    const ns = group.nameSpace as NS;
    for (let i = this.keyframes.length - 1; i >= 0; i--) {
      const kf = this.keyframes[i];
      if (kf.values[key] === undefined) continue;
      delete kf.values[key];
      if (kf.ease) delete kf.ease[key];
      if (Object.keys(kf.values).length === 0) this.keyframes.splice(i, 1);
    }
    this.dirtyKeys.delete(key);
    if (ns[key]) this.restoreBase(ns, key);
  }

  //
  // Keyframes + sections are structured CPU data — not uniforms — so they get
  // their own serialize path (plan §9b). `duration`/`t` ride the group like any
  // other uniform; only `duration`'s saved-flag is managed here so the window's
  // SAVE/REVERT can treat the timeline as one unit.

  private durProp(group: TweakGroup): any {
    return (group.nameSpace as NS)[`${this.prefix} / duration`];
  }

  /** JSON of the authored data (keyframes + sections + modes) for dirty
   *  comparison — flipping a mode counts as an unsaved edit like any other. */
  private stateJSON(): string {
    return JSON.stringify({ keyframes: this.keyframes, sections: this.sectionKeyframes, mode: this.mode, keyMode: this.keyMode });
  }

  isDirty(group: TweakGroup): boolean {
    const dur = this.durProp(group);
    if (dur && dur.value !== dur.saved) return true;
    return this.savedStateJSON !== this.stateJSON();
  }

  markSaved(group: TweakGroup): void {
    this.savedStateJSON = this.stateJSON();
    const dur = this.durProp(group);
    if (dur) dur.saved = dur.value;
  }

  revert(group: TweakGroup): void {
    if (this.savedStateJSON) {
      const saved = JSON.parse(this.savedStateJSON);
      this.keyframes = saved.keyframes;
      this.sectionKeyframes = saved.sections;
      this.mode = saved.mode ?? "absolute";
      this.keyMode = saved.keyMode ?? {};
    }
    const dur = this.durProp(group);
    if (dur) dur.value = dur.saved;
    this.clearOverrides(group);
  }

  serialize(): SerializedTimeline {
    const out: SerializedTimeline = { id: this.id, keyframes: this.keyframes, sections: this.sectionKeyframes };
    // Omit defaults so existing files don't churn until a mode is actually used.
    if (this.mode !== "absolute") out.mode = this.mode;
    if (Object.keys(this.keyMode).length) out.keyModes = { ...this.keyMode };
    return out;
  }

  restore(d: SerializedTimeline): void {
    this.keyframes = (d.keyframes ?? []).map(normalizeKeyframe).sort(byTime);
    // Only replace code-seeded sections when the saved data actually carries
    // some, so a first load (or a variation with none) keeps the sketch's
    // default section structure.
    if (d.sections) this.sectionKeyframes = d.sections.map(normalizeSection).sort(byTime);
    this.mode = d.mode ?? "absolute";
    this.keyMode = { ...(d.keyModes ?? {}) };
    this.savedStateJSON = this.stateJSON();
  }
}

/** Match saved keyframe data onto the sketch's already-registered timelines by
 *  id (timelines themselves are defined in code, not data-driven). A timeline
 *  with no matching saved data simply starts empty. */
export function restoreTimelines(
  sketch: { snapshotTimelines: SnapshotTimeline[] },
  data: SerializedTimeline[],
): void {
  const byId = new Map(data.map((d) => [d.id, d]));
  for (const tl of sketch.snapshotTimelines) {
    tl.restore(byId.get(tl.id) ?? { id: tl.id, keyframes: [] });
  }
}

/** For every key any timeline is currently overriding, its authored *base*
 *  value (what the key was before the override began) — the value SAVE, the
 *  dirty indicator, and the variation serializer should treat as the baseline
 *  while the timeline drives the live (shader) value. If two timelines override
 *  the same key, the later one in iteration order wins (edge case; single-driver
 *  is the norm). */
export function allTimelineOverrideBase(
  sketch: { snapshotTimelines: SnapshotTimeline[] } | undefined,
): Map<string, KeyframeValue> {
  // The base is owned by the compositor now: with several timelines driving one
  // key there is a single authored value behind them, not one per timeline.
  return compositeOverrideBase(sketch);
}
