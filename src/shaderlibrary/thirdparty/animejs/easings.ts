// Anime.js 4.5.0 easing functions, reduced to the easing API used by the
// shaderlibrary timeline. See THIRD_PARTY.md for attribution and license.

export type EasingFunction = (t: number) => number;
export type EasingFactory = (...args: number[]) => EasingFunction;

const power = (p = 1.68): EasingFunction => (t) => Math.pow(t, +p);
const inType = (easeIn: EasingFunction): EasingFunction => (t) => easeIn(t);
const outType = (easeIn: EasingFunction): EasingFunction => (t) =>
  1 - easeIn(1 - t);
const inOutType = (easeIn: EasingFunction): EasingFunction => (t) =>
  t < 0.5 ? easeIn(t * 2) / 2 : 1 - easeIn(t * -2 + 2) / 2;

const bounce = (t: number): number => {
  let pow2: number;
  let b = 4;
  while (t < ((pow2 = Math.pow(2, --b)) - 1) / 11) {}
  return (
    1 / Math.pow(4, 3 - b) -
    7.5625 * Math.pow((pow2 * 3 - 2) / 22 - t, 2)
  );
};

const back = (overshoot = 1.7): EasingFunction => (t) =>
  (+overshoot + 1) * t * t * t - +overshoot * t * t;

const elastic = (amplitude = 1, period = 0.3): EasingFunction => {
  const a = Math.max(1, Math.min(10, +amplitude));
  const p = Math.max(Number.EPSILON, Math.min(2, +period));
  const s = (p / (Math.PI * 2)) * Math.asin(1 / a);
  const e = (Math.PI * 2) / p;
  return (t) =>
    t === 0 || t === 1
      ? t
      : -a * Math.pow(2, -10 * (1 - t)) * Math.sin(((1 - t) - s) * e);
};

export const eases: Record<string, EasingFunction | EasingFactory> = {
  linear: (t) => t,
  none: (t) => t,
  inQuad: inType(power(2)),
  outQuad: outType(power(2)),
  inOutQuad: inOutType(power(2)),
  inCubic: inType(power(3)),
  outCubic: outType(power(3)),
  inOutCubic: inOutType(power(3)),
  inQuart: inType(power(4)),
  outQuart: outType(power(4)),
  inOutQuart: inOutType(power(4)),
  inSine: inType((t) => 1 - Math.cos((t * Math.PI) / 2)),
  outSine: outType((t) => 1 - Math.cos((t * Math.PI) / 2)),
  inOutSine: inOutType((t) => 1 - Math.cos((t * Math.PI) / 2)),
  inCirc: inType((t) => 1 - Math.sqrt(1 - t * t)),
  outCirc: outType((t) => 1 - Math.sqrt(1 - t * t)),
  inOutCirc: inOutType((t) => 1 - Math.sqrt(1 - t * t)),
  inExpo: inType((t) => (t ? Math.pow(2, 10 * t - 10) : 0)),
  outExpo: outType((t) => (t ? Math.pow(2, 10 * t - 10) : 0)),
  inOutExpo: inOutType((t) => (t ? Math.pow(2, 10 * t - 10) : 0)),
  inBounce: inType(bounce),
  outBounce: outType(bounce),
  inOutBounce: inOutType(bounce),
  inBack: ((overshoot = 1.7) => back(overshoot)) as EasingFactory,
  outBack: ((overshoot = 1.7) => outType(back(overshoot))) as EasingFactory,
  inOutBack: ((overshoot = 1.7) => inOutType(back(overshoot))) as EasingFactory,
  inElastic: ((amplitude = 1, period = 0.3) =>
    elastic(amplitude, period)) as EasingFactory,
  outElastic: ((amplitude = 1, period = 0.3) =>
    outType(elastic(amplitude, period))) as EasingFactory,
  inOutElastic: ((amplitude = 1, period = 0.3) =>
    inOutType(elastic(amplitude, period))) as EasingFactory,
};
