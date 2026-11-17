import type { AudioSettings } from "./utils/audioTextures";

export interface DemoAudioSettings extends AudioSettings {
  startTime?: number;
  sourceOffset?: number;
  duration?: number | null;
  fadeInOut?: boolean;
  fadeInDuration?: number;
  fadeOutDuration?: number;
}

export function demoAudioRange(settings: DemoAudioSettings | null, total: number) {
  const start = Math.max(0, Math.min(Math.max(0, total - 0.25), settings?.startTime ?? 0));
  const end = Math.min(total, start + (settings?.duration ?? total - start));
  return { start, end, duration: Math.max(0, end - start), sourceOffset: settings?.sourceOffset ?? 0 };
}

export function demoAudioFades(settings: DemoAudioSettings | null) {
  return {
    fadeInDuration: settings?.fadeInOut ? settings.fadeInDuration ?? 0 : 0,
    fadeOutDuration: settings?.fadeInOut ? settings.fadeOutDuration ?? 0 : 0,
  };
}
