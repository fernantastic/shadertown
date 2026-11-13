export function demoFade(time: number, duration: number, fadeIn = 0, fadeOut = 0): number {
  const start = fadeIn > 0 ? time / fadeIn : 1;
  const end = fadeOut > 0 ? (duration - time) / fadeOut : 1;
  return Math.max(0, Math.min(1, start, end));
}
