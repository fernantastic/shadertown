import { AudioTextureSource, type AudioSettings } from "./utils/audioTextures";
import { getTextureUrlRefresh } from "./utils/textures";

export class DemoAudio {
  private source: AudioTextureSource | null = null;
  private refresh = 0;
  private time = 0;
  private started = false;

  constructor(readonly uniformName: string) {}

  sync(settings: AudioSettings | null, time: number, playing: boolean, fade: number): void {
    this.time = time;
    const refresh = getTextureUrlRefresh(this.uniformName);
    if ((this.source?.key ?? null) !== (settings?.source || null) || refresh !== this.refresh) {
      this.source?.dispose();
      this.source = settings?.source ? new AudioTextureSource(this.uniformName, settings.source, refresh, settings) : null;
      this.refresh = refresh;
      this.started = false;
    }
    if (!this.source || !settings) return;
    this.source.settings = settings;
    this.source.setPlaybackGain(fade);
    this.source.update(time, playing);
    if (!this.started && (settings.source !== "microphone" || playing)) {
      this.started = true;
      void this.source.start();
    }
  }

  pause(): void { this.source?.update(this.time, false); }
  async capture(duration: number, signal: { cancelled: boolean }) {
    this.pause();
    return this.source ? [await this.source.captureAudio(duration, signal)] : [];
  }
  dispose(): void { this.source?.dispose(); this.source = null; }
}
