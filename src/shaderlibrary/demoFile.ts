import { studioSketchPrefix } from "../studioIds";
import site from "../../site.config.json" with { type: "json" };
import { validMutedAudioUniforms, validSketchAudioOverrides } from "./demoAudioClip";
import { demoDraft, type DemoDraft } from "./demoEditing";

export function writeDemoFile(demo: DemoDraft): string {
  return JSON.stringify({ format: `${site.slug}-demo`, version: 1, demo: demoDraft(demo) }, null, 2);
}

export function readDemoFile(text: string): DemoDraft {
  const file = JSON.parse(text);
  const object = (value: unknown): value is Record<string, any> => !!value && typeof value === "object" && !Array.isArray(value);
  const number = (value: unknown, min: number, max = Infinity) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
  const string = (value: unknown, max: number, empty = true) => typeof value === "string" && value.length <= max && (empty || value.length > 0);
  const require = (valid: unknown, message: string) => { if (!valid) throw new Error(message); };
  require(object(file) && file.format === `${site.slug}-demo` && file.version === 1 && object(file.demo), "Unsupported demo JSON file");
  const draft = file.demo;
  require(string(draft.title, 120) && string(draft.note, 4000) && string(draft.category, 120), "Invalid demo metadata");
  require(["private", "class", "professor"].includes(draft.visibility) && ["only_me", "everyone"].includes(draft.editableBy) && (draft.sectionId === null || string(draft.sectionId, 128)) && string(draft.className, 80), "Invalid demo permissions");
  require(number(draft.defaultDuration, 0.25) && number(draft.fadeInDuration ?? 0, 0) && number(draft.fadeOutDuration ?? 0, 0), "Invalid demo duration or fades");
  if (draft.render !== null && draft.render !== undefined) {
    require(object(draft.render), "Invalid demo render settings");
    require((draft.render.aspect === null || number(draft.render.aspect, 0.1, 10)) && (draft.render.downsample === null || number(draft.render.downsample, 0.1, 1)) && [null, 256, 512, 1024].includes(draft.render.fixedResolution), "Invalid demo render settings");
  }
  require(Array.isArray(draft.extraAudio ?? []), "Invalid demo audio tracks");
  const audio = [draft.audio ?? null, ...(draft.extraAudio ?? [null, null])];
  require(audio.length === 3, "Invalid demo audio tracks");
  for (const track of audio) {
    if (track === null) continue;
    require(object(track) && (track.muted === undefined || typeof track.muted === "boolean") && string(track.source, 4096) && number(track.volume, 0, 1) && number(track.bpm, 1, 1000) && Number.isSafeInteger(track.bpm_samples_delay) && track.bpm_samples_delay >= 0 && typeof track.loop === "boolean", "Invalid demo audio settings");
    require(number(track.startTime ?? 0, 0) && number(track.sourceOffset ?? 0, 0) && (track.duration === undefined || track.duration === null || number(track.duration, 0.25)) && number(track.fadeInDuration ?? 0, 0) && number(track.fadeOutDuration ?? 0, 0) && (track.fadeInOut === undefined || typeof track.fadeInOut === "boolean"), "Invalid demo audio clip settings");
  }
  require(Array.isArray(draft.items) && draft.items.length <= 10000, "Invalid demo clips");
  const ids = new Set<string>();
  for (const item of draft.items) {
    require(object(item) && string(item.id, 128, false) && !ids.has(item.id) && (item.sketchId === null || string(item.sketchId, typeof item.sketchId === "string" && item.sketchId.startsWith(studioSketchPrefix) ? 4200 : 128, false)) && (item.duration === null || number(item.duration, 0.25)), "Invalid demo clip");
    ids.add(item.id);
    require(number(item.fadeInDuration ?? 0, 0) && number(item.fadeOutDuration ?? 0, 0), "Invalid sketch fades");
    require(item.downsample == null || number(item.downsample, 0.1, 1), "Invalid clip quality");
    require(item.maxResolution === undefined || [null, 600, 1024, 1280, 1920, 2160].includes(item.maxResolution), "Invalid clip maximum resolution");
    require(item.mutedAudioUniforms === undefined || validMutedAudioUniforms(item.mutedAudioUniforms), "Invalid muted sketch audio uniforms");
    require(item.audioOverrides === undefined || validSketchAudioOverrides(item.audioOverrides), "Invalid sketch audio settings");
    if (item.uniforms !== undefined) {
      require(object(item.uniforms) && Object.keys(item.uniforms).length <= 512, "Invalid demo uniforms");
      for (const [key, value] of Object.entries(item.uniforms)) {
        require(string(key, 512, false) && !["__proto__", "constructor", "prototype"].includes(key), "Invalid demo uniform key");
        require(typeof value === "boolean" || string(value, 4096) || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(v => typeof v === "number" && Number.isFinite(v))), "Invalid demo uniform value");
      }
    }
    if (item.keyframes === undefined) continue;
    require(object(item.keyframes) && Object.keys(item.keyframes).length <= 512, "Invalid demo keyframes");
    for (const [key, frames] of Object.entries(item.keyframes)) {
      require(string(key, 512, false) && !["__proto__", "constructor", "prototype"].includes(key) && Array.isArray(frames) && frames.length <= 10000, "Invalid demo keyframe channel");
      const frameIds = new Set<string>(), times = new Set<number>();
      for (const frame of frames as any[]) {
        require(object(frame) && string(frame.id, 128, false) && !frameIds.has(frame.id) && number(frame.time, 0) && !times.has(frame.time) && ["linear", "linear-with-easing", "hold", "ease-in", "ease-out", "ease-in-out"].includes(frame.interpolation), "Invalid demo keyframe");
        const value = frame.value;
        require(typeof value === "boolean" || string(value, 4096) || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(value => typeof value === "number" && Number.isFinite(value))), "Invalid demo uniform value");
        frameIds.add(frame.id); times.add(frame.time);
      }
    }
  }
  return demoDraft(draft);
}
