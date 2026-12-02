import site from "../../site.config.json" with { type: "json" };
export const USER_SETTINGS_KEY = site.slug;
export const DOWNSAMPLE_CHANGED = `${site.slug}:downsample-changed`;
export type UserSettings = { downsampleOverride?: number | null };
export type DownsamplePassSettings = Record<string, { downsample: number }>;
export function readUserSettings(): UserSettings {
  try { return JSON.parse(localStorage.getItem(USER_SETTINGS_KEY) ?? "{}"); } catch { return {}; }
}
export function writeUserSettings(settings: UserSettings): void {
  localStorage.setItem(USER_SETTINGS_KEY, JSON.stringify(settings));
  window.dispatchEvent(new CustomEvent(DOWNSAMPLE_CHANGED));
}
export function effectiveDownsample(sketch: number | null | undefined): number {
  const override = readUserSettings().downsampleOverride;
  const deviceDefault = window.matchMedia("(max-width: 700px)").matches ? 0.5 : 0.7;
  const requested = sketch ?? deviceDefault;
  return Math.max(0.1, Math.min(1, override == null ? requested : Math.min(override, requested)));
}
export function applyDownsampleToPassSettings(settings: DownsamplePassSettings, value: number): number {
  const resolved = Math.max(0.1, Math.min(1, value));
  for (const pass of Object.values(settings)) pass.downsample = resolved;
  return resolved;
}
