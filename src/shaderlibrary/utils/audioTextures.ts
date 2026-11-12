import { setTextureUrlFailure } from "./textures";

const activations = new Map<string, () => void>();

export function activateAudioSource(uniformName: string): void {
  activations.get(uniformName)?.();
}

export class AudioTextureSource {
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private media: HTMLAudioElement | null = null;
  private disposed = false;
  private loading = false;
  private pixels = new Uint8Array(512 * 2);
  private frequency = new Uint8Array(512);
  private waveform = new Uint8Array(512);
  private activate = () => { void this.start(); };

  constructor(private uniformName: string, readonly key: string, readonly refresh: number) {
    this.pixels.fill(128, 512);
    activations.set(uniformName, this.activate);
  }

  private async start(): Promise<void> {
    if (this.disposed || this.loading || !this.key) return;
    this.loading = true;
    try {
      if (!this.context) {
        this.context = new AudioContext();
        this.analyser = this.context.createAnalyser();
        this.analyser.fftSize = 1024;
        if (this.key === "microphone") {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          if (this.disposed) {
            stream.getTracks().forEach(track => track.stop());
            return;
          }
          this.stream = stream;
          this.context.createMediaStreamSource(stream).connect(this.analyser);
        } else {
          this.media = new window.Audio();
          this.media.crossOrigin = "anonymous";
          this.media.loop = true;
          this.media.src = this.key;
          this.media.addEventListener("error", () => {
            if (!this.disposed) setTextureUrlFailure(this.uniformName, this.key);
          });
          const source = this.context.createMediaElementSource(this.media);
          source.connect(this.analyser);
          this.analyser.connect(this.context.destination);
        }
      }
      await this.context.resume();
      await this.media?.play();
      if (!this.disposed) setTextureUrlFailure(this.uniformName);
    } catch {
      if (!this.disposed) {
        this.release();
        setTextureUrlFailure(this.uniformName, this.key);
      }
    } finally {
      this.loading = false;
    }
  }

  update(): Uint8Array {
    if (this.analyser) {
      this.analyser.getByteFrequencyData(this.frequency);
      this.analyser.getByteTimeDomainData(this.waveform);
      this.pixels.set(this.frequency);
      this.pixels.set(this.waveform, 512);
    }
    return this.pixels;
  }

  private release(): void {
    this.media?.pause();
    this.media?.removeAttribute("src");
    this.media?.load();
    this.media = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    void this.context?.close();
    this.context = null;
    this.analyser = null;
  }

  dispose(): void {
    this.disposed = true;
    if (activations.get(this.uniformName) === this.activate) activations.delete(this.uniformName);
    this.release();
  }
}
