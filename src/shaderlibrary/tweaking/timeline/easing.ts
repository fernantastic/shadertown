import {
  eases,
  type EasingFactory,
  type EasingFunction,
} from "../../thirdparty/animejs/easings";

/**
 * Keyframes store an ease by name; this resolves it to a function at sample
 * time. Unknown names fall back to linear, so old or hand-edited data cannot
 * break playback.
 */

export type EaseFunction = EasingFunction;

const linear: EaseFunction = (t) => t;

/** Curated names offered in the editor, in dropdown order. */
export const EASE_NAMES = [
  "linear",
  "inQuad", "outQuad", "inOutQuad",
  "inCubic", "outCubic", "inOutCubic",
  "inQuart", "outQuart", "inOutQuart",
  "inSine", "outSine", "inOutSine",
  "inCirc", "outCirc", "inOutCirc",
  "inExpo", "outExpo", "inOutExpo",
  "inBack", "outBack", "inOutBack",
  "inElastic", "outElastic", "inOutElastic",
  "inBounce", "outBounce", "inOutBounce",
] as const;

const cache = new Map<string, EaseFunction>();

/** Resolve an ease name to a function. `undefined`/`"linear"`/unknown → linear. */
export function easeFn(name?: string | null): EaseFunction {
  if (!name || name === "linear") return linear;
  let fn = cache.get(name);
  if (!fn) {
    const entry = eases[name];
    // Direct eases take (t); parameterized ones (in/out/inOut bare, Back,
    // Elastic) are factories — call with defaults to get the function.
    const isFactory = name.includes("Back") || name.includes("Elastic");
    let resolved: EasingFunction | null = null;
    if (typeof entry === "function") {
      resolved = isFactory
        ? (entry as EasingFactory)()
        : (entry as EasingFunction);
    }
    if (typeof resolved !== "function" || !isFinite(resolved(0.5))) resolved = linear;
    fn = resolved as EaseFunction;
    cache.set(name, fn);
  }
  return fn;
}
