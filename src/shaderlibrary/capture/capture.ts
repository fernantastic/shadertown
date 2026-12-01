/**
 * Recording a sketch to an MP4.
 *
 * Frame-stepped rather than realtime: the clock is set to frame n, the sketch
 * renders, the frame is encoded, repeat. That takes longer than the clip it
 * produces, but every frame lands regardless of how slow the shader is, so a
 * 4K capture of a heavy sketch comes out identical to a cheap one and the file
 * is exactly the length that was asked for. Recording in realtime would drop
 * frames precisely when the sketch is worth recording.
 *
 * Timelines are driven by position, not by playback: each active timeline is
 * seeked to its own normalised progress for the frame, so a capture is
 * reproducible and does not depend on how long encoding took.
 */

import {
  AudioBufferSource,
  canEncodeAudio,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  WebMOutputFormat,
} from "mediabunny";
import { sketchPlaybackFade } from "../sketchSettings";
import { GIFEncoder, applyPalette, quantize } from "gifenc";
import type { ShaderCanvas } from "../ShaderCanvas";
import type { SnapshotTimeline } from "../tweaking/timeline/SnapshotTimeline";

/** Aspect ratios offered for capture, widest first. */
export const ASPECT_RATIOS: Array<{ label: string; ratio: number }> = [
  { label: "16:9", ratio: 16 / 9 },
  { label: "9:16", ratio: 9 / 16 },
  { label: "1:1", ratio: 1 },
  { label: "4:3", ratio: 4 / 3 },
  { label: "21:9", ratio: 21 / 9 },
  { label: "3:2", ratio: 3 / 2 },
  { label: "4:5", ratio: 4 / 5 },
];

export const RESOLUTION_WIDTHS = [360, 400, 600, 1080, 1280, 1920, 2560, 3840];

/**
 * How the shader's framing maps into a capture aspect it was not composed for.
 *
 * Everything except stretch works by framing rather than by touching the
 * shader: the sketch keeps composing for a *reference* aspect, into an
 * offscreen texture of that shape, and the rectangle below decides which part
 * of that composition the output frames. The rectangle may be larger than the
 * drawing buffer, in which case the excess is cropped, or smaller, in which
 * case the remainder is letterboxed — see ShaderCanvas.setCaptureViewport.
 */
export type CropMode =
  | "stretch"
  /** Match heights and let the sides crop or reveal. */
  | "fit-vertical"
  /** Match widths and let the top and bottom crop or reveal. */
  | "fit-horizontal"
  /** Uniform scale until the frame is covered; the overflow is cropped. */
  | "cover"
  /** Uniform scale until it all fits; the remainder is letterboxed. */
  | "contain";

export const CROP_MODES: Array<{ value: CropMode; label: string }> = [
  { value: "stretch", label: "stretch" },
  { value: "fit-vertical", label: "fit vertical (by height)" },
  { value: "fit-horizontal", label: "fit horizontal (by width)" },
  { value: "cover", label: "cover (crop overflow)" },
  { value: "contain", label: "contain (letterbox)" },
];

/** What a capture produces. */
export type CaptureFormat = "mp4" | "webm" | "gif" | "png" | "jpg" | "webp";

export const VIDEO_FORMATS: Array<{ value: "mp4" | "webm"; label: string }> = [
  { value: "mp4", label: "MP4 (H.264)" },
  { value: "webm", label: "WebM (VP9)" },
];

export const STILL_FORMATS: Array<{ value: "png" | "jpg" | "webp"; label: string }> = [
  { value: "png", label: "PNG" },
  { value: "jpg", label: "JPEG 100%" },
  { value: "webp", label: "WebP" },
];

/**
 * Clip lengths. The multiples of π are there because a sketch driven by
 * sin/cos of u_time loops seamlessly over them — a 2π clip of `sin(u_time)`
 * ends exactly where it began, which is what makes a looping export possible
 * without keyframing anything.
 */
export const LENGTH_PRESETS: Array<{ label: string; seconds: number }> = [
  { label: "1s", seconds: 1 },
  { label: "3s", seconds: 3 },
  { label: "5s", seconds: 5 },
  { label: "10s", seconds: 10 },
  { label: "20s", seconds: 20 },
  { label: "30s", seconds: 30 },
  { label: "π (3.142s)", seconds: Math.PI },
  { label: "2π (6.283s)", seconds: 2 * Math.PI },
  { label: "4π (12.566s)", seconds: 4 * Math.PI },
  { label: "6π (18.850s)", seconds: 6 * Math.PI },
];

export interface CaptureSettings {
  width: number;
  height: number;
  /** Seconds. */
  length: number;
  fps: number;
  /** Bits per second. 0 means "let the encoder choose a high quality". */
  bitrate: number;
  audioFormat: "auto" | "aac" | "opus";
  audioBitrate: number;
  crop: CropMode;
  cropCustomized: boolean;
  /**
   * Aspect the sketch is treated as having been composed for.
   *
   * Derived, never chosen: it is the sketch's own aspect, or the canvas's
   * current shape when the sketch has none. Offering it as a separate control
   * only allowed it to contradict the sketch it is meant to describe.
   */
  referenceAspect: number;
  format: CaptureFormat;
  /** Video container/codec, kept apart from the still format so switching
   *  between them does not lose the other's choice. */
  videoFormat: "mp4" | "webm" | "gif";
  stillFormat: "png" | "jpg" | "webp";
  /** Ignore each pass's downsample and render them at full resolution. */
  fullRes: boolean;
  /**
   * Whether the aspect below is this panel's to choose. Off — the default —
   * means the sketch's own framing decides, so a capture matches what you have
   * been looking at rather than silently reframing it.
   */
  overrideAspect: boolean;
}

export const DEFAULT_SETTINGS: CaptureSettings = {
  width: 1920,
  height: 1080,
  length: 2 * Math.PI,
  fps: 60,
  bitrate: 40_000_000,
  audioFormat: "auto",
  audioBitrate: 192_000,
  crop: "stretch",
  cropCustomized: false,
  referenceAspect: 16 / 9,
  format: "mp4",
  videoFormat: "mp4",
  stillFormat: "png",
  fullRes: true,
  overrideAspect: false,
};

const STORE_KEY = "shaderlibrary_capture";
const PRESET_KEY = "shaderlibrary_capture_presets";

/** A named set of capture settings. */
export interface CapturePreset {
  name: string;
  settings: Partial<Pick<CaptureSettings, "width" | "height" | "crop" | "overrideAspect">>;
}

/**
 * The presets that ship with the panel.
 *
 * Each sets overrideAspect, because choosing a preset is choosing a shape —
 * leaving the sketch's aspect in charge would silently ignore half of what
 * the preset says.
 */
export const BUILTIN_PRESETS: CapturePreset[] = [
  {
    name: "square",
    settings: {
      width: 1920,
      height: 1920,
      overrideAspect: true,
    },
  },
  {
    name: "tall",
    settings: {
      width: 1080,
      height: 1920,
      overrideAspect: true,
    },
  },
  {
    name: "wide",
    settings: {
      width: 1920,
      height: 1080,
      overrideAspect: true,
    },
  },
  {
    name: "4K",
    settings: {
      width: 3840,
      height: 2160,
      overrideAspect: true,
    },
  },
];

/** Presets you have saved, on top of the built-in ones. */
export function loadPresets(sketchId: string | null): CapturePreset[] {
  if (!sketchId) return [];
  try {
    const raw = localStorage.getItem(`${PRESET_KEY}:${sketchId}`);
    return raw ? (JSON.parse(raw) as CapturePreset[]) : [];
  } catch {
    return [];
  }
}

export function savePresets(sketchId: string | null, presets: CapturePreset[]): void {
  if (!sketchId) return;
  try {
    localStorage.setItem(`${PRESET_KEY}:${sketchId}`, JSON.stringify(presets));
  } catch {
    // Quota or private mode; not worth failing over.
  }
}

/** Capture settings survive a reload — they are a setup, not a one-off. */
export function loadSettings(sketchId: string | null, defaults: CaptureSettings = DEFAULT_SETTINGS): CaptureSettings {
  if (!sketchId) return { ...defaults };
  try {
    const raw = localStorage.getItem(`${STORE_KEY}:${sketchId}`);
    if (!raw) return { ...defaults };
    // Merged over the defaults so a stored file from an older version, or one
    // missing a key added since, still yields a complete set.
    const saved = JSON.parse(raw) as Omit<Partial<CaptureSettings>, "crop"> & { crop?: CropMode | "none" };
    const cropCustomized = saved.cropCustomized ?? (saved.crop !== undefined && saved.crop !== "contain");
    const savedCrop = saved.crop === "none" ? "stretch" : saved.crop ?? defaults.crop;
    return {
      ...defaults,
      ...saved,
      crop: cropCustomized ? savedCrop : defaults.crop,
      cropCustomized,
    };
  } catch {
    return { ...defaults };
  }
}

export function saveSettings(sketchId: string | null, settings: CaptureSettings): void {
  if (!sketchId) return;
  try {
    localStorage.setItem(`${STORE_KEY}:${sketchId}`, JSON.stringify(settings));
  } catch {
    // Private mode or a full quota: not worth failing a capture over.
  }
}

/**
 * The viewport a crop mode implies, in drawing-buffer pixels.
 *
 * Stretch returns null — the sketch composes for the real output size and
 * nothing is framed for it. Every other mode sizes a viewport for the
 * reference aspect and centres it, letting it spill outside the buffer where
 * the mode calls for cropping.
 */
/**
 * The size a capture actually comes out at.
 *
 * With "override aspect" on, that is exactly what the panel says — the
 * capture aspect is the final aspect of the output. With it off the sketch's
 * shape wins, and the height follows the chosen width.
 *
 * Derived rather than written back: the stored width and height are your
 * choice, and toggling the override off used to overwrite them, so ticking it
 * again gave you the sketch's shape instead of the one you had picked.
 */
export function effectiveSize(
  settings: CaptureSettings,
  sketchAspect: number | null,
): { width: number; height: number } {
  if (settings.overrideAspect || !sketchAspect) {
    return { width: settings.width, height: settings.height };
  }
  return { width: settings.width, height: Math.round(settings.width / sketchAspect / 2) * 2 };
}

export function capturePlan(
  settings: CaptureSettings,
  canvasAspect: number,
  fixedAspect: number | null,
): { settings: CaptureSettings; size: { width: number; height: number } } {
  const referenceAspect = fixedAspect ?? canvasAspect;
  const crop = settings.cropCustomized
    ? settings.crop
    : fixedAspect === null ? "stretch" : "contain";
  const resolved = { ...settings, referenceAspect, crop };
  return { settings: resolved, size: effectiveSize(resolved, referenceAspect) };
}

export function cropViewport(
  settings: CaptureSettings,
  size?: { width: number; height: number },
): { x: number; y: number; w: number; h: number } | null {
  const { crop, referenceAspect: ref } = settings;
  const { width: W, height: H } = size ?? { width: settings.width, height: settings.height };
  if (!settings.overrideAspect || crop === "stretch") return null;

  let w = W;
  let h = H;
  if (crop === "fit-vertical") {
    // Heights match; the width follows the reference aspect, so the sides
    // reveal more of the composition or fall outside the frame.
    h = H;
    w = H * ref;
  } else if (crop === "fit-horizontal") {
    w = W;
    h = W / ref;
  } else {
    const outAspect = W / H;
    // cover: scale until neither axis leaves a gap. contain: until both fit.
    const matchWidth = crop === "cover" ? outAspect < ref : outAspect > ref;
    if (matchWidth) {
      h = H;
      w = H * ref;
    } else {
      w = W;
      h = W / ref;
    }
  }

  return {
    x: Math.round((W - w) / 2),
    y: Math.round((H - h) / 2),
    w: Math.round(w),
    h: Math.round(h),
  };
}

export function estimateGifFrameSize(
  pixels: Uint8Array,
  width: number,
  height: number,
): number {
  const maxSamplePixels = 262_144;
  const scale = Math.min(1, Math.sqrt(maxSamplePixels / (width * height)));
  const sampleWidth = Math.max(1, Math.round(width * scale));
  const sampleHeight = Math.max(1, Math.round(height * scale));
  let sample = pixels;
  if (sampleWidth !== width || sampleHeight !== height) {
    sample = new Uint8Array(sampleWidth * sampleHeight * 4);
    for (let y = 0; y < sampleHeight; y++) {
      const sourceY = Math.floor(y * height / sampleHeight);
      for (let x = 0; x < sampleWidth; x++) {
        const source = (sourceY * width + Math.floor(x * width / sampleWidth)) * 4;
        const target = (y * sampleWidth + x) * 4;
        sample[target] = pixels[source];
        sample[target + 1] = pixels[source + 1];
        sample[target + 2] = pixels[source + 2];
        sample[target + 3] = pixels[source + 3];
      }
    }
  }
  const palette = quantize(sample, 256);
  const indexed = applyPalette(sample, palette);
  const gif = GIFEncoder();
  gif.writeFrame(indexed, sampleWidth, sampleHeight, { palette, delay: 10, repeat: 0 });
  gif.finish();
  const sampleSize = gif.bytes().length;
  return Math.round(sampleSize * (width * height / (sampleWidth * sampleHeight)));
}

export type CaptureAudioTrack = Omit<Awaited<ReturnType<ShaderCanvas["prepareCaptureAudio"]>>[number], "uniformName"> & {
  start?: number;
  duration?: number;
  channel?: number;
  fade?(time: number): number;
};

export interface CaptureHooks {
  canvas: ShaderCanvas;
  /** Timelines to drive; only the applied ones are seeked. */
  timelines(): SnapshotTimeline[];
  /** Render one frame at the current state. */
  renderFrame(time?: number): void | Promise<void>;
  prepareAudio?(duration: number, signal?: { cancelled: boolean }): Promise<CaptureAudioTrack[]>;
  audioFade?(time: number): number;
  /** Called after each frame so a UI can show progress. */
  onProgress?(frame: number, total: number): void;
  /** The size to render at, once the aspect override has been resolved. */
  effectiveSize?(): { width: number; height: number };
}

/** The longest duration among the timelines currently driving the sketch. */
export function autoLengthFrom(timelines: SnapshotTimeline[]): number | null {
  const active = timelines.filter((tl) => tl.applied && tl.weight > 0);
  if (!active.length) return null;
  const longest = Math.max(...active.map((tl) => tl.duration || 0));
  return longest > 0 ? longest : null;
}

/** Whether this browser can encode H.264 at the requested size. */
export async function canEncode(
  settings: CaptureSettings,
): Promise<{ ok: boolean; reason?: string }> {
  if (settings.videoFormat === "gif") return { ok: true };
  if (typeof VideoEncoder === "undefined") {
    return { ok: false, reason: "This browser has no WebCodecs VideoEncoder." };
  }
  try {
    const support = await VideoEncoder.isConfigSupported({
      codec: settings.videoFormat === "webm" ? "vp09.00.51.08" : "avc1.640033",
      width: settings.width,
      height: settings.height,
      framerate: settings.fps,
      bitrate: settings.bitrate || undefined,
    });
    return support.supported
      ? { ok: true }
      : { ok: false, reason: `${settings.videoFormat === "webm" ? "VP9" : "H.264"} is not supported at this size.` };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

function repairAvcDescription(meta: EncodedVideoChunkMetadata | undefined): void {
  const description = meta?.decoderConfig?.description;
  if (!description) return;

  const bytes = ArrayBuffer.isView(description)
    ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description);
  if (bytes.length < 10 || bytes[0] !== 1) return;

  const count = bytes[5] & 31;
  if (!count) return;
  let offset = 6;
  const sps: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    if (offset + 2 > bytes.length) return;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (length < 3 || offset + length > bytes.length) return;
    sps.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  if (offset >= bytes.length) return;

  const ppsCount = bytes[offset++];
  if (!ppsCount) return;
  const pps: Uint8Array[] = [];
  for (let i = 0; i < ppsCount; i++) {
    if (offset + 2 > bytes.length) return;
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    offset += 2;
    if (length < 2 || offset + length > bytes.length) return;
    pps.push(bytes.subarray(offset, offset + length));
    offset += length;
  }

  if (
    !sps.every((nal) => nal[0] === 0x67 && nal[1] === 0x67 && nal[2] === bytes[1])
    || !pps.every((nal) => nal[0] === 0x68 && nal[1] === 0x68)
  ) return;

  const repaired: number[] = [
    bytes[0], bytes[1], bytes[2], bytes[3],
    bytes[4] | 0xfc, bytes[5] | 0xe0,
  ];
  for (const nal of sps) {
    const length = nal.length - 1;
    repaired.push(length >> 8, length & 255, nal[0], ...nal.subarray(2));
  }
  repaired.push(pps.length);
  for (const nal of pps) {
    const length = nal.length - 1;
    repaired.push(length >> 8, length & 255, nal[0], ...nal.subarray(2));
  }
  if (offset < bytes.length) {
    repaired.push(...bytes.subarray(offset));
  } else if ([100, 110, 122, 144].includes(bytes[1])) {
    repaired.push(0xfd, 0xf8, 0xf8, 0);
  }
  meta!.decoderConfig!.description = Uint8Array.from(repaired);
}

/**
 * Render and encode the whole clip. Resolves to the finished MP4.
 *
 * The canvas is left at whatever capture size it was given — restoring it is
 * the caller's job, since the capture panel also uses that size for its
 * letterboxed preview and should not have it yanked away the moment a
 * recording ends.
 */
export async function captureToMp4(
  hooks: CaptureHooks,
  settings: CaptureSettings,
  signal?: { cancelled: boolean },
): Promise<Blob> {
  const { canvas } = hooks;
  const total = Math.max(1, Math.round(settings.length * settings.fps));
  const size = hooks.effectiveSize?.() ?? {
    width: settings.width,
    height: settings.height,
  };

  canvas.setCaptureSize(size);
  canvas.setCaptureViewport(cropViewport(settings, size));
  canvas.captureFullRes = settings.fullRes;
  canvas.resetFrameFeedback();

  const audio: CaptureAudioTrack[] = [];
  let output: Output | null = null;
  const timelines = hooks.timelines().filter((tl) => tl.applied);
  // Remember where each timeline was, so a capture does not leave the sketch
  // parked at the end of the clip.
  const restore = timelines.map((tl) => ({ tl, t: tl.t, playing: tl.playing }));
  for (const { tl } of restore) tl.stopPlay();

  try {
    canvas.pauseUrlMedia();
    hooks.onProgress?.(0, total);
    audio.push(...await (hooks.prepareAudio ? hooks.prepareAudio(total / settings.fps, signal) : canvas.prepareCaptureAudio(total / settings.fps, signal)));
    if (signal?.cancelled) throw new DOMException("Export cancelled", "AbortError");
    const webm = settings.videoFormat === "webm";
    const audioBitrate = settings.audioBitrate || 192_000;
    let audioCodec: "aac" | "opus" | undefined;
    if (audio.length) {
      const codecs: Array<"aac" | "opus"> = settings.audioFormat && settings.audioFormat !== "auto" ? [settings.audioFormat] : webm ? ["opus"] : ["aac", "opus"];
      const audioConfig = { numberOfChannels: 2, sampleRate: 48000, bitrate: audioBitrate };
      for (const codec of codecs) {
        if (webm && codec !== "opus") continue;
        let supported = await canEncodeAudio(codec, audioConfig);
        if (!supported && codec === "aac") {
          const { registerAacEncoder } = await import("@mediabunny/aac-encoder");
          registerAacEncoder();
          supported = await canEncodeAudio(codec, audioConfig);
        }
        if (supported) {
          audioCodec = codec;
          break;
        }
      }
      if (!audioCodec) {
        throw new Error("This browser cannot encode the selected audio format in this video container. Try Auto audio format or another browser.");
      }
    }
    output = new Output({
      format: webm ? new WebMOutputFormat() : new Mp4OutputFormat(),
      target: new BufferTarget(),
    });

    void size;
    const source = new CanvasSource(canvas.canvasEl, {
      // VP9 for WebM, H.264 for MP4 — each container's usual codec, so the file
      // plays everywhere the container does.
      codec: webm ? "vp9" : "avc",
      bitrate: settings.bitrate || QUALITY_HIGH,
      onEncodedPacket: webm ? undefined : (_, meta) => repairAvcDescription(meta),
    });
    output.addVideoTrack(source, { frameRate: settings.fps });
    const soundtrack = audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: audioBitrate }) : null;
    if (soundtrack) output.addAudioTrack(soundtrack);
    await output.start();
    for (let frame = 0; frame < total; frame++) {
      if (signal?.cancelled) break;

      const seconds = frame / settings.fps;
      canvas.time = seconds;
      // Progress through the clip, not through wall-clock time: this is what
      // makes a capture reproducible and independent of encoding speed.
      const progress = total > 1 ? frame / (total - 1) : 0;
      for (const tl of timelines) tl.setTime(progress);

      await hooks.renderFrame(seconds);
      await source.add(seconds, 1 / settings.fps);
      if (soundtrack) {
        const start = Math.round(frame * 48000 / settings.fps);
        const end = Math.round((frame + 1) * 48000 / settings.fps);
        const buffers = await Promise.all(audio.map(track => {
          const clipStart = track.start ?? 0;
          if (end / 48000 <= clipStart || start / 48000 >= clipStart + (track.duration ?? Infinity)) return new AudioBuffer({ numberOfChannels: 2, sampleRate: 48000, length: end - start });
          return track.read(start / 48000 - clipStart, end - start);
        }));
        const channels = buffers.map(buffer => Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel)));
        const mixed = new AudioBuffer({ numberOfChannels: 2, sampleRate: 48000, length: end - start });
        for (let channel = 0; channel < 2; channel++) {
          const samples = mixed.getChannelData(channel);
          for (let sample = 0; sample < samples.length; sample++) {
            const time = (start + sample) / 48000;
            let value = 0;
            for (let track = 0; track < audio.length; track++) {
              const localTime = time - (audio[track].start ?? 0);
              if (localTime < 0 || localTime >= (audio[track].duration ?? Infinity)) continue;
              const data = channels[track][Math.min(channel, channels[track].length - 1)];
              value += data[sample] * audio[track].volume * (audio[track].fade?.(localTime) ?? 1);
            }
            samples[sample] = Math.max(-1, Math.min(1, value * (hooks.audioFade?.(time) ?? sketchPlaybackFade(time, canvas.playbackSettings))));
          }
        }
        await soundtrack.add(mixed);
      }
      hooks.onProgress?.(frame + 1, total);
    }

    soundtrack?.close();
    source.close();
    await output.finalize();
    const buffer = (output.target as BufferTarget).buffer;
    if (!buffer) throw new Error("Encoding produced no data.");
    return new Blob([buffer], {
      type: webm ? "video/webm" : "video/mp4",
    });
  } finally {
    for (const source of audio) source.restore();
    if (output?.state === "started") await output.cancel();
    canvas.captureFullRes = false;
    for (const { tl, t, playing } of restore) {
      tl.setTime(t);
      if (playing) tl.startPlay({ loop: true });
    }
  }
}

export async function captureToGif(
  hooks: CaptureHooks,
  settings: CaptureSettings,
  signal?: { cancelled: boolean },
): Promise<Blob> {
  const { canvas } = hooks;
  const fps = Math.min(settings.fps, 100);
  const total = Math.max(1, Math.round(settings.length * fps));
  const size = hooks.effectiveSize?.() ?? { width: settings.width, height: settings.height };
  canvas.setCaptureSize(size);
  canvas.setCaptureViewport(cropViewport(settings, size));
  canvas.captureFullRes = settings.fullRes;
  canvas.resetFrameFeedback();
  const gif = GIFEncoder();
  const totalDelay = Math.round(settings.length * 100);
  const timelines = hooks.timelines().filter((tl) => tl.applied);
  const restore = timelines.map((tl) => ({ tl, t: tl.t, playing: tl.playing }));
  for (const { tl } of restore) tl.stopPlay();

  try {
    for (let frame = 0; frame < total; frame++) {
      if (signal?.cancelled) break;
      const seconds = frame / fps;
      canvas.time = seconds;
      const progress = total > 1 ? frame / (total - 1) : 0;
      for (const tl of timelines) tl.setTime(progress);
      await hooks.renderFrame();
      const pixels = canvas.readPixels();
      const palette = quantize(pixels, 256);
      const index = applyPalette(pixels, palette);
      const delay = (Math.round((frame + 1) * totalDelay / total)
        - Math.round(frame * totalDelay / total)) * 10;
      gif.writeFrame(index, canvas.canvasEl.width, canvas.canvasEl.height, {
        palette,
        delay,
        repeat: 0,
      });
      hooks.onProgress?.(frame + 1, total);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    gif.finish();
    return new Blob([gif.bytes()], { type: "image/gif" });
  } finally {
    canvas.captureFullRes = false;
    for (const { tl, t, playing } of restore) {
      tl.setTime(t);
      if (playing) tl.startPlay({ loop: true });
    }
  }
}

/**
 * Render one frame and return it as a still.
 *
 * Goes through the same size and crop path as a video capture, so a PNG is
 * framed identically to the MP4 you would have got — the point of a still is
 * usually a thumbnail of the clip.
 */
export async function captureStill(
  hooks: CaptureHooks,
  settings: CaptureSettings,
): Promise<Blob> {
  const { canvas } = hooks;
  const size = hooks.effectiveSize?.() ?? {
    width: settings.width,
    height: settings.height,
  };
  canvas.setCaptureSize(size);
  canvas.setCaptureViewport(cropViewport(settings, size));
  canvas.captureFullRes = settings.fullRes;
  canvas.resetFrameFeedback();
  try {
    await hooks.renderFrame();
  } finally {
    canvas.captureFullRes = false;
  }

  const type =
    settings.stillFormat === "png"
      ? "image/png"
      : settings.stillFormat === "webp"
        ? "image/webp"
        : "image/jpeg";
  // Quality 1 for JPEG and WebP: a still from a capture panel is a master, not
  // something to be shrunk on the way out.
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.canvasEl.toBlob(resolve, type, 1),
  );
  if (!blob) throw new Error("Could not read the canvas.");
  return blob;
}

/** Hand a finished capture to the browser as a download. */
export function downloadBlob(blob: Blob, filename: string, parent: HTMLElement = document.body): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.hidden = true;
  parent.append(a);
  a.click();
  a.remove();
  // Revoking immediately can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
