import { AudioTextureSource, AudioTransport } from "./utils/audioTextures";
import { demoAudioRange, type DemoAudioSettings } from "./demoAudioClip";
import { demoFade } from "./demoFades";
import { getTextureUrlRefresh } from "./utils/textures";
import { buildDemoWaveformFromReader, loadDemoWaveform, type DemoWaveform } from "./demoWaveform";

export class DemoAudio {
  private source: AudioTextureSource | null = null;
  private refresh = 0;
  private time = 0;
  private started = false;
  private waveformSource: AudioTextureSource | null = null;
  private preparedSource: AudioTextureSource | null = null;
  private preparedOffset = -1;
  private settings: DemoAudioSettings | null = null;
  private transport = new AudioTransport();
  waveform: DemoWaveform | null = null;

  constructor(readonly uniformName: string, private readonly waveformChanged: () => void = () => {}) {}

  sync(settings: DemoAudioSettings | null, time: number, playing: boolean, fade: number, total: number): void {
    if (settings?.source === "microphone") settings = null;
    this.settings = settings;
    const range = demoAudioRange(settings, total);
    const localTime = Math.max(0, time - range.start);
    const sourceTime = localTime + range.sourceOffset;
    this.time = sourceTime;
    const refresh = getTextureUrlRefresh(this.uniformName);
    if ((this.source?.key ?? null) !== (settings?.source || null) || refresh !== this.refresh) {
      this.source?.dispose();
      this.source = settings?.source ? new AudioTextureSource(this.uniformName, settings.source, refresh, settings, this.transport) : null;
      this.refresh = refresh;
      this.started = false;
      this.waveform = null;
      this.waveformSource = null;
      this.waveformChanged();
    }
    if (!this.source || !settings) { this.transport.pause(); return; }
    this.source.settings = settings;
    this.source.setPlaybackGain(fade * (settings.fadeInOut ? demoFade(localTime, range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1));
    this.source.update(sourceTime, playing && time >= range.start && time < range.end);
    this.transport.tick(sourceTime, playing && time >= range.start && time < range.end, Math.max(0.25, range.sourceOffset + range.duration), true);
    if (!this.started && (settings.source !== "microphone" || playing)) {
      this.started = true;
      void this.source.start();
    }
    if (settings.source !== "microphone" && this.waveformSource !== this.source) {
      const source = this.source;
      this.waveformSource = source;
      void loadDemoWaveform(`${refresh}:${settings.source}`, async () => {
        const reader = await source.fileWaveformReader();
        return reader ? buildDemoWaveformFromReader(reader) : null;
      }).then(waveform => {
        if (this.source !== source) return;
        this.waveform = waveform;
        this.waveformChanged();
      });
    }
  }

  get needsInteraction(): boolean {
    return !!this.source?.loaded && !this.source.playbackReady;
  }

  get ready(): boolean {
    return !this.source || this.source.loaded && this.preparedSource === this.source && this.preparedOffset === (this.settings?.sourceOffset ?? 0);
  }

  async prepare(signal: AbortSignal, progress: (fraction: number) => void): Promise<void> {
    signal.throwIfAborted();
    const source = this.source;
    if (!source) { progress(1); return; }
    if (this.ready) { progress(1); return; }
    let onAbort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      progress(0);
      await Promise.race([source.start(), cancelled]);
      signal.throwIfAborted();
      if (!source.loaded) throw new Error(source.status || "Could not prepare demo audio");
      progress(0.5);
      const offset = this.settings?.sourceOffset ?? 0;
      const chunks = await Promise.race([source.preparePlayback(Math.max(offset, this.time), 0.5, signal), cancelled]);
      signal.throwIfAborted();
      if (chunks === null || this.source !== source) throw new Error("Could not prepare demo audio");
      this.preparedSource = source;
      this.preparedOffset = offset;
      progress(1);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  pause(): void { this.transport.pause(); this.source?.update(this.time, false); }
  async capture(duration: number, signal: { cancelled: boolean }) {
    this.pause();
    if (!this.source || !this.settings) return [];
    const settings = this.settings;
    const range = demoAudioRange(settings, duration);
    if (range.duration <= 0) return [];
    const source = await this.source.captureAudio(range.duration, signal);
    return [{ ...source, read: (time: number, frames: number) => source.read(time + range.sourceOffset, frames), start: range.start, duration: range.duration, fade: (time: number) => settings.fadeInOut ? demoFade(time, range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1 }];
  }
  dispose(): void { this.source?.dispose(); this.transport.dispose(); this.source = null; this.waveform = null; this.waveformSource = null; }
}
