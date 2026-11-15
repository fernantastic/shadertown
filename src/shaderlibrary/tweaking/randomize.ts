/**
 * Randomize and Mutate: moving every control at once.
 *
 * Two different gestures on the same set of values. **Randomize** throws the
 * whole panel somewhere new — each control lands anywhere in its own declared
 * range, textures included — so it is a way to find a look you would not have
 * dialled in by hand. **Mutate** keeps the look you have and pushes it a little
 * way in one direction, so a result you like can be explored around rather than
 * abandoned.
 *
 * "A little way in one direction" is the part worth being precise about. Each
 * key gets a random offset drawn once per press and scaled to its own range, so
 * every control moves by a comparable *proportion* of what it can express — a
 * 0..1 mix and a 0..64 step count both shift by about an eighth of their span,
 * rather than the mix being obliterated while the step count barely twitches.
 *
 * What both leave alone:
 *   runtime uniforms  driven every frame by the engine (u_time and friends);
 *                     writing one is overwritten before it is ever seen.
 *   timeline controls playheads, durations and weights. Randomizing the
 *                     playhead scrubs the animation instead of changing the
 *                     look, which is not what either button is for.
 *   unused keys       registered by a sketch that is no longer running.
 *   locked keys       pinned by hand from the panel's lock mode. The other
 *                     three are structural — this one is the only editorial
 *                     one, and the whole point of both buttons is that you can
 *                     settle part of a look and keep rolling the rest.
 *
 * Every write goes through the tweak group, exactly as a slider drag does, and
 * is marked as a user edit — so a timeline's AUTO-ADD sees these the same way
 * it sees a hand-dragged control, and SAVE picks them up as ordinary changes.
 */

import type { TweakGroup } from "../thirdparty/tweaks/tweaks/tweaks";
import { demoKeyframeKeys, demoUniformControls } from "../demoUniforms";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import { isRuntimeKey } from "./experiment";
import { SnapshotTimeline } from "./timeline/SnapshotTimeline";
import { allKeys } from "../utils/textures";

type NS = Record<string, any>;

/** Timeline controls live under this prefix — see SnapshotTimeline. */
const TIMELINE_PREFIX = "Timeline: ";

/** How far Mutate moves a value, as a fraction of its own range. */
const MUTATE_AMOUNT = 0.12;

/**
 * Chance that Mutate re-rolls one texture. A texture is a jump, not a nudge:
 * there is no "12% of the way to another image", so the proportion is applied
 * to how *often* it changes instead of by how much. Most stay put, or "a bit
 * different" would not be.
 */
const MUTATE_TEXTURE_CHANCE = 0.15;

/** Fall back to 0..1 for a control that never declared a range — the tweak
 *  types' own default, so this matches what its slider shows. */
function rangeOf(prop: any): { lo: number; hi: number } {
  const lo = typeof prop.n1 === "number" ? prop.n1 : 0;
  const hi = typeof prop.n2 === "number" ? prop.n2 : 1;
  return hi > lo ? { lo, hi } : { lo, hi: lo + 1 };
}

const clamp = (v: number, lo: number, hi: number) =>
  v < lo ? lo : v > hi ? hi : v;

/** Keys the caller has pinned; see Tweaks.lockedKeys. */
export type LockedKeys = ReadonlySet<string>;

/**
 * Whether this key is one either button could ever move — the structural
 * exclusions only, ignoring locks.
 *
 * Exported because the panel's lock mode needs the same question answered: it
 * marks the rows that Randomize and Mutate are free to move, and a key neither
 * would touch anyway must not be marked as though a lock were the thing
 * holding it still.
 */
export function isRandomizable(ns: NS, key: string): boolean {
  const prop = ns[key];
  if (!prop || !prop.used) return false;
  if (isRuntimeKey(ns, key)) return false;
  if (key.startsWith(TIMELINE_PREFIX)) return false;
  return true;
}

/** Whether either button should touch this key, locks included. */
function isTargetable(ns: NS, key: string, locked?: LockedKeys): boolean {
  return isRandomizable(ns, key) && !locked?.has(key);
}

/** A random key from the texture library, or the current one if there are none
 *  registered yet (a project whose textures have not loaded). */
function randomTextureKey(current: string): string {
  if (!allKeys.length) return current;
  return allKeys[(Math.random() * allKeys.length) | 0];
}

/**
 * Apply `fn` to every targetable key and mark the result as a hand edit.
 *
 * Marking matters: it is what tells a recording timeline that these values were
 * authored rather than played back, so AUTO-ADD keyframes them. Without it a
 * randomize during recording would change the sketch and capture nothing.
 */
function forEachTargetable(
  group: TweakGroup,
  locked: LockedKeys | undefined,
  fn: (prop: any, key: string) => boolean,
): number {
  const ns = group.nameSpace as NS;
  const supported = demoKeyframeKeys(group);
  let changed = 0;
  for (const key in ns) {
    if (supported && !supported.has(key)) continue;
    if (!isTargetable(ns, key, locked)) continue;
    if (!fn(ns[key], key)) continue;
    demoUniformControls.get(group)?.edited(key);
    SnapshotTimeline.markUserEdit(key);
    changed++;
  }
  if (changed) {
    group.dirty = true;
    GUI.requestRender();
  }
  return changed;
}

/**
 * Throw every control somewhere new inside its own range.
 *
 * Returns how many were changed, so the caller can say so.
 */
export function randomizeGroup(group: TweakGroup, locked?: LockedKeys): number {
  return forEachTargetable(group, locked, (prop) => {
    const { lo, hi } = rangeOf(prop);
    switch (prop.type) {
      case "Float":
      case "Num":
        prop.value = lo + Math.random() * (hi - lo);
        return true;
      case "Int":
        prop.value = Math.round(lo + Math.random() * (hi - lo));
        return true;
      case "Bool":
        prop.value = Math.random() < 0.5;
        return true;
      case "Color":
        // A fresh array, not a mutation in place: the tweak group's dirty and
        // save detection is by reference (see colorPicker.ts). Alpha is left
        // where it was — a random alpha mostly just makes things vanish.
        prop.value = [
          Math.random(),
          Math.random(),
          Math.random(),
          Array.isArray(prop.value) ? (prop.value[3] ?? 1) : 1,
        ];
        return true;
      case "Texture":
        prop.value = randomTextureKey(prop.value);
        return true;
      case "Select": {
        const options = Array.isArray(prop.list)
          ? prop.list
          : Object.keys(prop.list ?? {});
        if (!options.length) return false;
        prop.value = options[(Math.random() * options.length) | 0];
        return true;
      }
      default:
        return false; // strings and custom types have no meaningful range
    }
  });
}

/**
 * Nudge every control a short, random distance from where it is now.
 *
 * The offset is drawn per key and scaled to that key's range, so the whole
 * panel shifts by a comparable proportion rather than by a comparable number.
 * Values clamp at their bounds instead of wrapping — a mutate should never
 * send a maxed-out control back to its minimum.
 */
export function mutateGroup(
  group: TweakGroup,
  locked?: LockedKeys,
  amount = MUTATE_AMOUNT,
): number {
  /** A signed offset in ±amount, biased away from zero so a mutate actually
   *  moves rather than mostly hovering where it already was. */
  const offset = () => (Math.random() * 2 - 1) * amount;

  return forEachTargetable(group, locked, (prop) => {
    const { lo, hi } = rangeOf(prop);
    const span = hi - lo;
    switch (prop.type) {
      case "Float":
      case "Num": {
        const v = typeof prop.value === "number" ? prop.value : lo;
        prop.value = clamp(v + offset() * span, lo, hi);
        return true;
      }
      case "Int": {
        const v = typeof prop.value === "number" ? prop.value : lo;
        // At least one step, or a small range would never move at all: an
        // int over 0..3 nudged by 12% of its span rounds straight back.
        const step = offset() * span;
        const delta = step >= 0 ? Math.ceil(step) : Math.floor(step);
        prop.value = clamp(v + delta, lo, hi);
        return true;
      }
      case "Bool":
        // A flag has no "slightly": flip it about as often as `amount` says.
        if (Math.random() >= amount) return false;
        prop.value = !prop.value;
        return true;
      case "Color": {
        const c = Array.isArray(prop.value) ? prop.value : [0, 0, 0, 1];
        prop.value = [
          clamp(c[0] + offset(), 0, 1),
          clamp(c[1] + offset(), 0, 1),
          clamp(c[2] + offset(), 0, 1),
          c[3] ?? 1,
        ];
        return true;
      }
      case "Texture":
        if (Math.random() >= MUTATE_TEXTURE_CHANCE) return false;
        prop.value = randomTextureKey(prop.value);
        return true;
      default:
        return false;
    }
  });
}
