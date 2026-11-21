import { audioMuted, audioVolume, masterChanges, recentAudioUrls, type AudioMixSource } from "./utils/audioTextures";
import type { CaptureAudioTrack } from "./capture/capture";
import { AudioReader } from "./utils/audioReader";
import { audioSourceUrl, demoAudioSourceUrl } from "./utils/audioSourceUrl";
import { demoAudioRange, type DemoAudioSettings } from "./demoAudioClip";
import { demoFade } from "./demoFades";
import { getTextureUrlRefresh, setTextureUrlFailure } from "./utils/textures";
import { buildDemoWaveformFromReader, invalidateDemoWaveform, loadDemoWaveform, waveformChunkIndexes, WAVEFORM_CHUNK_SECONDS, type ChunkedDemoWaveform, type DemoWaveform } from "./demoWaveform";

export const DEMO_AUDIO_BUFFER = 3;

export class DemoAudioMix {
  private context: AudioContext | null = null;
  private output: GainNode | null = null;

  private update = () => {
    if (this.context && this.output) {
      this.output.gain.setTargetAtTime(audioMuted() ? 0 : audioVolume(), this.context.currentTime, 0.01);
    }
  };

  get sampleRate(): number {
    return this.context?.sampleRate ?? 48000;
  }

  connect(media: HTMLAudioElement): { source: MediaElementAudioSourceNode; gain: GainNode } {
    if (!this.context) {
      this.context = new AudioContext();
      this.output = this.context.createGain();
      this.output.gain.value = audioMuted() ? 0 : audioVolume();
      const limiter = this.context.createDynamicsCompressor();
      limiter.threshold.value = -1;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0;
      this.output.connect(limiter).connect(this.context.destination);
      masterChanges.addEventListener("change", this.update);
    }
    const gain = this.context.createGain();
    gain.gain.value = 0;
    const source = this.context.createMediaElementSource(media);
    source.connect(gain).connect(this.output!);
    return { source, gain };
  }

  async resume(): Promise<void> {
    if (this.context?.state === "suspended") await this.context.resume();
  }

  get needsInteraction(): boolean {
    return this.context?.state === "suspended" && !navigator.userActivation.hasBeenActive;
  }

  dispose(): void {
    masterChanges.removeEventListener("change", this.update);
    void this.context?.close();
  }
}

export class DemoAudio {
  private media: HTMLAudioElement | null = null;
  private node: MediaElementAudioSourceNode | null = null;
  private gain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private waveformSamples = new Float32Array(1024);
  private analysisActive = false;
  private refresh = 0;
  private url = "";
  private sourceRequest: AbortController | null = null;
  private sourceBlobUrl = "";
  private settings: DemoAudioSettings | null = null;
  private range = demoAudioRange(null, 0);
  private time = 0;
  private running = false;
  private waiting = false;
  private failure: unknown = null;
  private waveformReader: AudioReader | null = null;
  private waveformRequest: object | null = null;
  private waveformAllowed = false;
  private waveformUnavailable = false;
  private fullWaveformChecked = false;
  private waveformRange: { start: number; end: number; loop: boolean } | null = null;
  private waveformChunks = new Map<number, DemoWaveform>();
  private waveformGenerating = false;
  private waveformTimer: number | undefined;
  private skipped = false;
  waveform: DemoWaveform | ChunkedDemoWaveform | null = null;

  constructor(readonly uniformName: string, private readonly mix: DemoAudioMix | null, private readonly waveformChanged: () => void, private readonly showWaveform: boolean, private readonly resolveSource?: (url: string, signal: AbortSignal) => Promise<string | Blob>) {}

  get downloading(): boolean {
    return this.sourceRequest !== null;
  }

  private load(source: string): void {
    const media = new Audio();
    media.preload = this.mix ? "auto" : "metadata";
    this.media = media;
    if (this.mix) {
      const { source: node, gain } = this.mix.connect(media);
      this.node = node;
      this.gain = gain;
      this.analyser = gain.context.createAnalyser();
      this.analyser.fftSize = this.waveformSamples.length;
      gain.connect(this.analyser);
    }
    media.addEventListener("waiting", () => { if (this.media === media) this.waiting = true; });
    media.addEventListener("playing", () => { if (this.media === media) this.waiting = false; });
    let fallback = "";
    media.addEventListener("error", () => {
      if (this.media !== media || !media.error) return;
      if (fallback && media.readyState === HTMLMediaElement.HAVE_NOTHING) {
        this.url = fallback;
        fallback = "";
        media.src = this.url;
        return;
      }
      this.failure = media.error;
      if (this.mix) setTextureUrlFailure(this.uniformName, source);
    });
    media.addEventListener("loadedmetadata", () => {
      if (this.media !== media) return;
      if (!this.mix) { this.queueWaveform(); return; }
      setTextureUrlFailure(this.uniformName);
      if (!this.settings?.libraryItem) recentAudioUrls.remember(source);
      if (!this.running) this.prime(this.time);
    });
    if (this.resolveSource) {
      const request = new AbortController();
      this.sourceRequest = request;
      void this.resolveSource(source, request.signal).then(resolved => {
        if (request.signal.aborted) return;
        if (typeof resolved !== "string") this.sourceBlobUrl = URL.createObjectURL(resolved);
        this.url = typeof resolved === "string" ? resolved : this.sourceBlobUrl;
        setTextureUrlFailure(this.uniformName);
        media.src = this.url;
      }).catch(cause => {
        if (request.signal.aborted) return;
        this.failure = cause;
        setTextureUrlFailure(this.uniformName, source);
      }).finally(() => {
        if (this.sourceRequest === request) this.sourceRequest = null;
      });
      return;
    }
    try {
      const direct = new URL(audioSourceUrl(source), location.href);
      const proxied = demoAudioSourceUrl(source);
      this.url = direct.href;
      if (proxied !== this.url) {
        media.crossOrigin = "anonymous";
        fallback = proxied;
      }
      if (this.mix) setTextureUrlFailure(this.uniformName);
      media.src = this.url;
    } catch (cause) {
      this.failure = cause;
      if (this.mix) setTextureUrlFailure(this.uniformName, source);
    }
  }

  get errorMessage(): string | null {
    if (!this.failure || this.skipped) return null;
    return (this.failure instanceof Error || this.failure instanceof MediaError ? this.failure.message : String(this.failure)) || "Audio unavailable";
  }

  get loaded(): boolean {
    return !this.failure && !!this.media && this.media.readyState >= HTMLMediaElement.HAVE_METADATA;
  }

  get clipStatus(): "error" | "loading" | "waveform" | "" {
    if (this.failure) return "error";
    if (this.waveformGenerating) return "waveform";
    if (this.waveformRequest || this.media && (this.waiting || this.media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA)) return "loading";
    return "";
  }

  sync(settings: DemoAudioSettings | null, time: number, playing: boolean, fade: number, total: number, headroom: number, buffering: boolean): void {
    if (settings?.source === "microphone") settings = null;
    const source = settings?.source || "";
    const refresh = getTextureUrlRefresh(this.uniformName);
    if ((this.settings?.source || "") !== source || refresh !== this.refresh) {
      if (source && refresh !== this.refresh) invalidateDemoWaveform(source, /^https?:/i.test(source));
      this.dispose();
      this.refresh = refresh;
      if (source) this.load(source);
      this.waveformChanged();
    }
    this.settings = settings;
    this.range = demoAudioRange(settings, total);
    this.time = time;
    const media = this.media;
    if (!media || !settings) return;
    if (this.mix) {
      this.syncPlayback(media, settings, time, playing, fade, headroom);
    }
    this.waveformAllowed = this.showWaveform && !playing && !buffering;
    if (this.waveformAllowed) this.queueWaveform();
    else this.cancelWaveform();
  }

  private syncPlayback(media: HTMLAudioElement, settings: DemoAudioSettings, time: number, playing: boolean, fade: number, headroom: number): void {
    media.loop = settings.loop;
    const target = this.position(time);
    if (!playing || time < this.range.start || target === null) {
      this.pause();
      this.prime(time);
    } else {
      if (!this.running) {
        void this.start(time).catch(() => {});
      }
      const drift = target - media.currentTime;
      if (Math.abs(drift) < 1) media.playbackRate = Math.abs(drift) < 0.08 ? 1 : drift > 0 ? 1.03 : 0.97;
    }
    const gain = !settings.muted && playing && time >= this.range.start && target !== null
      ? settings.volume * headroom * fade * (settings.fadeInOut ? demoFade(time - this.range.start, this.range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1)
      : 0;
    this.analysisActive = gain > 0;
    if (this.gain && Math.abs(this.gain.gain.value - gain) > 0.001) this.gain.gain.setTargetAtTime(gain, this.gain.context.currentTime, 0.01);
  }

  private position(time: number): number | null {
    const media = this.media;
    if (!media || this.skipped || time >= this.range.end) return null;
    const position = this.range.sourceOffset + Math.max(0, time - this.range.start);
    if (!Number.isFinite(media.duration) || media.duration <= 0) return position;
    return this.settings?.loop ? position % media.duration : position < media.duration ? position : null;
  }

  prime(time: number): void {
    const media = this.media;
    const target = this.position(time);
    if (media && target !== null && media.readyState >= HTMLMediaElement.HAVE_METADATA && Math.abs(media.currentTime - target) > 0.06) {
      media.currentTime = target;
    }
  }

  bufferFraction(time: number, lead: number): number {
    const media = this.media;
    const target = this.position(time);
    if (!media || this.skipped || time + lead <= this.range.start || target === null) return 1;
    const failure = this.errorMessage;
    if (failure) throw new Error(`Audio unavailable: ${failure}`);
    const needed = Math.min(lead - Math.max(0, this.range.start - time), this.range.end - Math.max(time, this.range.start), media.duration - target);
    const readyState = media.duration - target > 0.15 && needed > 0.06 ? HTMLMediaElement.HAVE_FUTURE_DATA : HTMLMediaElement.HAVE_CURRENT_DATA;
    if (media.readyState < readyState || media.seeking) return 0;
    if (needed <= 0) return 1;
    for (let index = 0; index < media.buffered.length; index++) {
      if (media.buffered.start(index) <= target + 0.03 && media.buffered.end(index) >= target) {
        return Math.min(1, (media.buffered.end(index) - target + 0.025) / needed);
      }
    }
    return 0;
  }

  stalled(time: number): boolean {
    if (time < this.range.start || this.position(time) === null || !this.media) return false;
    if (this.media.ended && this.range.sourceOffset + time - this.range.start >= this.media.duration - 0.15) return false;
    return !!this.failure || this.running && this.waiting || this.bufferFraction(time, this.running ? 0.08 : DEMO_AUDIO_BUFFER) < 1;
  }

  async start(time: number): Promise<void> {
    const media = this.media;
    if (!media || this.running || time < this.range.start || this.position(time) === null) return;
    this.running = true;
    media.playbackRate = 1;
    try {
      await media.play();
    } catch (cause) {
      if (this.media !== media || !this.running) return;
      this.failure = cause;
      throw new Error(`Audio unavailable: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  retry(skipFailed: boolean): void {
    this.cancelWaveform();
    this.skipped = skipFailed && !!this.failure;
    if (!this.failure) return;
    if (!skipFailed) {
      if (this.resolveSource && !this.url && this.settings?.source) {
        const { source } = this.settings;
        this.dispose();
        this.load(source);
        return;
      }
      this.failure = null;
      this.media?.load();
    }
  }

  markUnavailable(time: number, lead: number): void {
    if (this.bufferFraction(time, lead) < 1) {
      this.failure = new Error("Audio unavailable");
      if (this.settings) setTextureUrlFailure(this.uniformName, this.settings.source);
    }
  }

  requestWaveform(start: number, end: number, loop: boolean): void {
    if (!this.showWaveform) return;
    this.waveformRange = end > start ? { start, end, loop } : null;
    this.queueWaveform();
  }

  private missingWaveformChunks(duration: number): number[] {
    const range = this.waveformRange;
    if (!range) return [];
    return waveformChunkIndexes(range.start, range.end, duration, range.loop).filter(index => !this.waveformChunks.has(index));
  }

  private queueWaveform(): void {
    if (!this.waveformAllowed || !this.waveformRange || this.waveformUnavailable || this.failure || !this.media
      || this.waveformRequest || this.waveformTimer !== undefined || this.waveform && "levels" in this.waveform) return;
    if (!this.mix && this.media.readyState < HTMLMediaElement.HAVE_METADATA) return;
    if (Number.isFinite(this.media.duration) && !this.missingWaveformChunks(this.media.duration).length) return;
    this.waveformTimer = window.setTimeout(() => {
      this.waveformTimer = undefined;
      if (this.failure || !this.media) return;
      if (!this.mix || this.media.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA && this.bufferFraction(this.time, DEMO_AUDIO_BUFFER) >= 1) void this.startWaveform(this.media.duration);
      else this.queueWaveform();
    }, 150);
  }

  private cancelWaveform(): void {
    window.clearTimeout(this.waveformTimer);
    this.waveformTimer = undefined;
    if (this.waveformRequest) {
      this.waveformRequest = null;
      this.waveformReader?.dispose();
      this.waveformReader = null;
      this.waveformGenerating = false;
      this.waveformChanged();
    }
  }

  private async startWaveform(duration: number): Promise<void> {
    if (!this.missingWaveformChunks(duration).length) return;
    const url = this.url;
    const source = this.settings?.source ?? url;
    const persist = /^https?:/i.test(source);
    const request = {};
    this.waveformRequest = request;
    this.waveformChanged();
    try {
      if (!this.fullWaveformChecked) {
        const full = await loadDemoWaveform(source, async () => null, persist);
        if (this.waveformRequest !== request) return;
        this.fullWaveformChecked = true;
        if (full) {
          this.waveform = full;
          return;
        }
      }
      while (this.waveformRequest === request) {
        const [index] = this.missingWaveformChunks(duration);
        if (index === undefined) break;
        const start = index * WAVEFORM_CHUNK_SECONDS;
        const chunk = await loadDemoWaveform(`${source}\u0000${index}`, async () => {
          if (this.waveformRequest !== request) return null;
          const reader = this.waveformReader ??= new AudioReader(url, 48000);
          this.waveformGenerating = true;
          this.waveformChanged();
          await reader.ready;
          return buildDemoWaveformFromReader(reader, start, Math.min(duration, start + WAVEFORM_CHUNK_SECONDS));
        }, persist);
        if (this.waveformRequest !== request) return;
        this.waveformGenerating = false;
        if (!chunk) {
          this.waveformUnavailable = true;
          break;
        }
        this.waveformChunks.set(index, chunk);
        this.waveform = { duration, chunks: this.waveformChunks };
        this.waveformChanged();
      }
    } finally {
      if (this.waveformRequest === request) {
        this.waveformRequest = null;
        this.waveformGenerating = false;
        this.waveformReader?.dispose();
        this.waveformReader = null;
        this.waveformChanged();
      }
    }
  }

  mixInto(waveform: Float32Array, raw: Float32Array): boolean {
    if (!this.analysisActive || !this.analyser || !this.running || this.waiting || this.failure
      || this.media?.paused !== false || this.media.ended || this.media.seeking) return false;
    this.analyser.getFloatTimeDomainData(this.waveformSamples);
    for (let i = 0; i < waveform.length; i++) {
      waveform[i] += this.waveformSamples[i];
      raw[i] += this.waveformSamples[i];
    }
    return true;
  }

  pause(): void {
    this.running = false;
    this.waiting = false;
    if (this.media && !this.media.paused) this.media.pause();
  }

  async capture(duration: number, signal: { cancelled: boolean }) {
    this.pause();
    if (!this.url || !this.settings) return [];
    const settings = this.settings;
    const range = demoAudioRange(settings, duration);
    if (range.duration <= 0) return [];
    const reader = new AudioReader(this.url, 48000);
    const check = () => { if (signal.cancelled) throw new DOMException("Capture cancelled", "AbortError"); };
    const timer = window.setInterval(() => { if (signal.cancelled) reader.dispose(); }, 50);
    const restore = () => { window.clearInterval(timer); reader.dispose(); };
    try {
      check();
      await reader.ready;
      check();
      return [{
        loop: settings.loop,
        volume: settings.muted ? 0 : settings.volume,
        read: (time: number, frames: number) => reader.read(time + range.sourceOffset, frames, settings.loop, 48000),
        start: range.start,
        duration: range.duration,
        fade: (time: number) => settings.fadeInOut ? demoFade(time, range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1,
        restore,
      }];
    } catch (cause) {
      restore();
      throw cause;
    }
  }

  dispose(): void {
    this.cancelWaveform();
    this.sourceRequest?.abort();
    this.sourceRequest = null;
    this.pause();
    this.media?.removeAttribute("src");
    this.media?.load();
    this.media = null;
    if (this.sourceBlobUrl) URL.revokeObjectURL(this.sourceBlobUrl);
    this.sourceBlobUrl = "";
    this.node?.disconnect();
    this.node = null;
    this.gain?.disconnect();
    this.gain = null;
    this.analyser?.disconnect();
    this.analyser = null;
    this.analysisActive = false;
    this.url = "";
    this.failure = null;
    this.skipped = false;
    this.waveform = null;
    this.waveformAllowed = false;
    this.waveformUnavailable = false;
    this.fullWaveformChecked = false;
    this.waveformChunks.clear();
  }
}

export async function sampleDemoAudioTrack(track: CaptureAudioTrack, time: number, fade: number): Promise<AudioMixSource | null> {
  const sampleRate = 48000;
  const size = 1024;
  const localTime = time - (track.start ?? 0);
  const duration = track.duration ?? Infinity;
  if (localTime < 0 || localTime >= duration) return null;
  const start = localTime - size / 2 / sampleRate;
  const buffer = await track.read(start, size);
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  return {
    mixInto(waveform, raw) {
      for (let i = 0; i < size; i++) {
        const position = start + i / sampleRate;
        if (position < 0 || position >= duration) continue;
        const sample = channels.reduce((sum, channel) => sum + channel[i], 0) / channels.length;
        const value = sample * track.volume * (track.fade?.(position) ?? 1) * fade;
        waveform[i] += value;
        raw[i] += value;
      }
      return true;
    },
  };
}
