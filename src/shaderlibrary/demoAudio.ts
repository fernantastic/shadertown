import { AudioTextureSource } from "./utils/audioTextures";
import { demoAudioRange, type DemoAudioSettings } from "./demoAudioClip";
import { demoFade } from "./demoFades";
import { getTextureUrlRefresh } from "./utils/textures";
import { loadDemoWaveform, type DemoWaveform } from "./demoWaveform";

export class DemoAudio {
  private source: AudioTextureSource | null = null;
  private refresh = 0;
  private time = 0;
  private started = false;
  private waveformSource: AudioTextureSource | null = null;
  private settings: DemoAudioSettings | null = null;
  waveform: DemoWaveform | null = null;

  constructor(readonly uniformName: string, private readonly waveformChanged: () => void = () => {}) {}

  sync(settings: DemoAudioSettings | null, time: number, playing: boolean, fade: number, total: number): void {
    if (settings?.source === "microphone") settings = null;
    this.settings = settings;
    const range = demoAudioRange(settings, total);
    const localTime = Math.max(0, time - range.start);
    this.time = localTime;
    const refresh = getTextureUrlRefresh(this.uniformName);
    if ((this.source?.key ?? null) !== (settings?.source || null) || refresh !== this.refresh) {
      this.source?.dispose();
      this.source = settings?.source ? new AudioTextureSource(this.uniformName, settings.source, refresh, settings) : null;
      this.refresh = refresh;
      this.started = false;
      this.waveform = null;
      this.waveformSource = null;
      this.waveformChanged();
    }
    if (!this.source || !settings) return;
    this.source.settings = settings;
    this.source.setPlaybackGain(fade * (settings.fadeInOut ? demoFade(localTime, range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1));
    this.source.update(localTime, playing && time >= range.start && time < range.end);
    if (!this.started && (settings.source !== "microphone" || playing)) {
      this.started = true;
      void this.source.start();
    }
    if (settings.source !== "microphone" && this.waveformSource !== this.source) {
      const source = this.source;
      this.waveformSource = source;
      void loadDemoWaveform(`${refresh}:${settings.source}`, () => source.fileAudioBuffer()).then(waveform => {
        if (this.source !== source) return;
        this.waveform = waveform;
        this.waveformChanged();
      });
    }
  }

  pause(): void { this.source?.update(this.time, false); }
  async capture(duration: number, signal: { cancelled: boolean }) {
    this.pause();
    if (!this.source || !this.settings) return [];
    const settings = this.settings;
    const range = demoAudioRange(settings, duration);
    if (range.duration <= 0) return [];
    const source = await this.source.captureAudio(range.duration, signal);
    return [{ ...source, start: range.start, duration: range.duration, fade: (time: number) => settings.fadeInOut ? demoFade(time, range.duration, settings.fadeInDuration, settings.fadeOutDuration) : 1 }];
  }
  dispose(): void { this.source?.dispose(); this.source = null; this.waveform = null; this.waveformSource = null; }
}
