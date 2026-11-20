import type { AudioSettings } from "./utils/audioTextures";

export interface DemoSketchAudioSettings extends AudioSettings {
  muted?: boolean;
}

export interface DemoAudioSettings extends DemoSketchAudioSettings {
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

export function validSketchAudioOverrides(value: unknown): value is Record<string, DemoSketchAudioSettings> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entries = Object.entries(value);
  return entries.length <= 512 && entries.every(([key, audio]) =>
    key.length <= 512 && /^.+ \/ u_audio_\w+$/.test(key) &&
    audio && typeof audio === "object" && !Array.isArray(audio) &&
    typeof audio.source === "string" && audio.source.length <= 4096 &&
    (audio.libraryItem === undefined || typeof audio.libraryItem === "string" && audio.libraryItem.length <= 512) &&
    typeof audio.volume === "number" && audio.volume >= 0 && audio.volume <= 1 &&
    typeof audio.bpm === "number" && audio.bpm >= 1 && audio.bpm <= 1000 &&
    Number.isSafeInteger(audio.bpm_samples_delay) && audio.bpm_samples_delay >= 0 &&
    (audio.muted === undefined || typeof audio.muted === "boolean") &&
    typeof audio.loop === "boolean" && (audio.channel === undefined || [1, 2, 3].includes(audio.channel)));
}


export function validMutedAudioUniforms(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 512 && value.every(name =>
    typeof name === "string" && name.length <= 512 && /^u_audio_\w*$/.test(name));
}
