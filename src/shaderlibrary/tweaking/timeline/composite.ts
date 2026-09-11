/**
 * Mixing several snapshot timelines onto one set of values.
 *
 * Each timeline samples what it *wants* a key to be; this decides what the key
 * actually becomes. With one driver at weight 1 that is exactly the value it
 * sampled, so a sketch with a single timeline behaves as it always did. With
 * several, each contributes its distance from a shared baseline, scaled by its
 * weight:
 *
 *     value = base + Σ (wantᵢ − base) × weightᵢ
 *
 * so weight 0 is "not there at all", weight 1 is "fully driving", and two
 * timelines at 0.5 give you half of each. The baseline is captured once, before
 * any timeline touches the key, and shared — which is the whole reason writing
 * had to move out of SnapshotTimeline. When each timeline wrote its own values,
 * the second one to run captured a "base" the first had already overwritten,
 * so the thing you were blending against was itself a blend.
 *
 * Weights are ordinary group keys, so a timeline can keyframe another's weight
 * and fade it in and out. Those mixer timelines are evaluated first, in their
 * own pass, so the weights are current before anyone reads them. A timeline
 * driving its own weight is ignored rather than being allowed to feed back.
 */

import type { TweakGroup } from "../../thirdparty/tweaks/tweaks/tweaks";
import {
  SnapshotTimeline,
  beginTimelineFrame,
  currentTimelineFrame,
  type KeyframeValue,
} from "./SnapshotTimeline";

type NS = Record<string, any>;

interface SketchLike {
  snapshotTimelines: SnapshotTimeline[];
}

interface CompositeState {
  /** Key → the authored value, captured before any timeline drove it. */
  base: Map<string, KeyframeValue>;
  /** Keys a timeline drove last frame, so they can be released when it stops. */
  driven: Set<string>;
  /** What we last wrote, so an edit made by hand can be told from our own. */
  lastWritten: Map<string, KeyframeValue>;
}

const states = new WeakMap<object, CompositeState>();

function stateFor(sketch: SketchLike): CompositeState {
  let s = states.get(sketch);
  if (!s) {
    s = { base: new Map(), driven: new Set(), lastWritten: new Map() };
    states.set(sketch, s);
  }
  return s;
}

/** The authored base for every key currently under a timeline — what SAVE and
 *  the dirty indicator should read while timelines drive the live values. */
export function compositeOverrideBase(
  sketch: SketchLike | undefined,
): Map<string, KeyframeValue> {
  return sketch ? stateFor(sketch).base : new Map();
}

function isNumberArray(v: unknown): v is number[] {
  return Array.isArray(v);
}

/** `base + (want − base) × weight`, per component. */
function blendToward(
  acc: KeyframeValue,
  base: KeyframeValue,
  want: KeyframeValue,
  weight: number,
): KeyframeValue {
  if (typeof acc === "number" && typeof base === "number" && typeof want === "number") {
    return acc + (want - base) * weight;
  }
  if (isNumberArray(acc) && isNumberArray(base) && isNumberArray(want)) {
    return acc.map((a, i) => a + ((want[i] ?? 0) - (base[i] ?? 0)) * weight);
  }
  // Mixed or non-numeric (a texture key, say): weight becomes a switch, since
  // there is no halfway between two strings.
  return weight >= 0.5 ? want : acc;
}

function sameValue(a: KeyframeValue | undefined, b: KeyframeValue | undefined): boolean {
  if (a === b) return true;
  if (isNumberArray(a) && isNumberArray(b)) {
    return a.length === b.length && a.every((x, i) => x === b[i]);
  }
  return false;
}

/**
 * Advance any timeline no sketch code ticked this frame.
 *
 * Sketches drive their own timelines by calling `update(group, delta)`, and
 * always have. A timeline added from the sketch tab has no code to do that for
 * it, so it would sit there never advancing. Timelines that were already
 * ticked are skipped, so nothing advances twice.
 */
function tickUntouched(
  timelines: SnapshotTimeline[],
  group: TweakGroup,
  delta: number,
): void {
  const frame = currentTimelineFrame();
  for (const tl of timelines) {
    if (tl.tickedFrame === frame) continue;
    tl.update(group, delta);
  }
}

/** Sample a set of timelines into `out`, keyed by group key. */
function gather(
  timelines: SnapshotTimeline[],
  group: TweakGroup,
): Map<string, Array<{ want: KeyframeValue; weight: number }>> {
  const out = new Map<string, Array<{ want: KeyframeValue; weight: number }>>();
  for (const tl of timelines) {
    if (!tl.applied) continue;
    const weight = tl.weight;
    if (weight === 0) continue; // contributes nothing; skip the sampling too
    const wants = tl.sampleContributions(group);
    for (const k in wants) {
      const list = out.get(k) ?? [];
      list.push({ want: wants[k], weight });
      out.set(k, list);
    }
  }
  return out;
}

/** Write the blended result for the gathered keys. */
function writeBlend(
  contributions: Map<string, Array<{ want: KeyframeValue; weight: number }>>,
  timelines: SnapshotTimeline[],
  group: TweakGroup,
  state: CompositeState,
  only?: (key: string) => boolean,
): Set<string> {
  const ns = group.nameSpace as NS;
  const written = new Set<string>();
  const authoring = timelines.some((tl) => tl.applied && tl.authoring);

  for (const [k, list] of contributions) {
    if (only && !only(k)) continue;
    if (!ns[k]) continue;

    // Don't fight a slider being dragged right now.
    if (SnapshotTimeline.isUserEditing(k)) continue;

    // While the window is authoring, a value the user changed by hand stays
    // theirs until the timeline's own sampled value moves — otherwise the next
    // frame snaps their edit away while they are auditioning it.
    if (authoring) {
      const reference = state.lastWritten.has(k)
        ? state.lastWritten.get(k)
        : ns[k].saved;
      if (!sameValue(ns[k].value, reference)) continue;
    }

    if (!state.base.has(k)) state.base.set(k, ns[k].value);
    const base = state.base.get(k)!;

    let acc: KeyframeValue = base;
    for (const { want, weight } of list) acc = blendToward(acc, base, want, weight);

    ns[k].value = acc;
    state.lastWritten.set(k, acc);
    state.driven.add(k);
    written.add(k);
  }
  return written;
}

/** Put keys nobody is driving any more back to the value they had before. */
function releaseUndriven(
  keep: Set<string>,
  group: TweakGroup,
  state: CompositeState,
): void {
  const ns = group.nameSpace as NS;
  for (const k of [...state.driven]) {
    if (keep.has(k)) continue;
    const base = state.base.get(k);
    if (ns[k]) ns[k].value = base !== undefined ? base : ns[k].saved;
    state.base.delete(k);
    state.lastWritten.delete(k);
    state.driven.delete(k);
  }
}

/**
 * Advance, sample and blend every timeline on a sketch. Call once per frame,
 * before the group is pushed to the shader.
 */
export function compositeTimelines(
  sketch: SketchLike | undefined,
  group: TweakGroup | undefined,
  delta: number,
): void {
  if (!sketch || !group) return;
  const timelines = sketch.snapshotTimelines;
  if (!timelines.length) return;

  beginTimelineFrame();
  tickUntouched(timelines, group, delta);

  const state = stateFor(sketch);

  // Mixers first, and only their weight keys, so every weight is current
  // before the timelines those weights scale are evaluated.
  const mixers = timelines.filter((tl) => tl.drivesWeights());
  if (mixers.length) {
    writeBlend(gather(mixers, group), mixers, group, state, (k) => k.endsWith(" / weight"));
  }

  // Then everyone, weight keys excluded — those were just settled, and
  // rewriting them here would blend a weight against itself.
  const all = gather(timelines, group);
  const written = writeBlend(all, timelines, group, state, (k) => !k.endsWith(" / weight"));
  for (const k of all.keys()) if (k.endsWith(" / weight")) written.add(k);

  releaseUndriven(written, group, state);

  // Keep each timeline's own dirtyKeys in step — the panel reads them to show
  // which rows a timeline is currently driving.
  for (const tl of timelines) {
    tl.dirtyKeys.clear();
    if (!tl.applied || tl.weight === 0) continue;
    for (const k in tl.sampleContributions(group)) tl.dirtyKeys.add(k);
  }
}
