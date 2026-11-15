import { setTextureUrlFailure } from "./textures";
import { AudioWindow } from "./audioWindow";

export interface AudioSettings {
  source: string;
  volume: number;
  bpm: number;
  bpm_samples_delay: number;
  loop: boolean;
}

export function createAudioRuntime(Window: typeof AudioWindow, setTextureUrlFailure: (uniformName: string, url?: string) => void) {
  function audioSettings(value: unknown): AudioSettings {
    const data = value && typeof value === "object" ? value as Partial<AudioSettings> : {};
    return {
      source: typeof value === "string" ? value : typeof data.source === "string" ? data.source : "",
      volume: typeof data.volume === "number" && Number.isFinite(data.volume) ? Math.min(1, Math.max(0, data.volume)) : 1,
      bpm: typeof data.bpm === "number" && Number.isFinite(data.bpm) ? Math.min(1000, Math.max(1, data.bpm)) : 120,
      bpm_samples_delay: typeof data.bpm_samples_delay === "number" && Number.isFinite(data.bpm_samples_delay) ? Math.max(0, Math.round(data.bpm_samples_delay)) : 0,
      loop: data.loop !== false,
    };
  }

  const sources = new Map<string, AudioTextureSource>();
  const allSources = new Set<AudioTextureSource>();
  let muted = false;

  function audioMuted(): boolean {
    return muted;
  }

  function setAudioMuted(value: boolean): void {
    muted = value;
    for (const source of allSources) source.setMuted(value);
  }

  function activateAudioSource(uniformName: string): void {
    void sources.get(uniformName)?.start();
  }

  function audioSourceStatus(uniformName: string): string {
    return sources.get(uniformName)?.status ?? "";
  }

  function audioSourceLoaded(uniformName: string): boolean {
    return sources.get(uniformName)?.loaded ?? false;
  }

  const resumeAudioSources = () => {
    for (const source of allSources) source.resumeFromInteraction();
  };

  for (const event of ["pointerdown", "keydown", "touchend"]) {
    document.addEventListener(event, resumeAudioSources, { capture: true });
  }

  function audioSampleRate(uniformName: string): number | null {
    return sources.get(uniformName)?.sampleRate ?? null;
  }

  class AudioTextureSource {
    private context: AudioContext | null = null;
    private analyser: AnalyserNode | null = null;
    private outputGain: GainNode | null = null;
    private playbackGain = 1;
    private stream: MediaStream | null = null;
    private media: HTMLAudioElement | null = null;
    private disposed = false;
    private loading = false;
    private enabled = false;
    private playPending = false;
    private autoplayBlocked = false;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private retryAttempt = 0;
    private time = 0;
    private playing = true;
    private lastTime: number | null = null;
    private lastUpdate = 0;
    private smoothVolume = 0;
    private pixels = new Float32Array(512 * 2 * 4);
    private frequency = new Uint8Array(512);
    private magnitudes = new Float32Array(512);
    private waveform = new Float32Array(1024);
    private decodedAudio: AudioBuffer | null = null;
    private audioWindow: AudioWindow | null = null;
    private analysisLoad: Promise<void> | null = null;
    private analysisAbort: AbortController | null = null;
    private analysisError = false;
    private sampledTime: number | null = null;
    private sampledLoop = false;
    private _settings: AudioSettings;

    constructor(private uniformName: string, readonly key: string, readonly refresh: number, settings: AudioSettings) {
      this._settings = settings;
      this.magnitudes.fill(-Infinity);
      for (let i = 0; i < 512; i++) this.pixels[(512 + i) * 4] = 0.5;
      sources.set(uniformName, this);
      allSources.add(this);
    }

    get settings(): AudioSettings {
      return this._settings;
    }

    set settings(value: AudioSettings) {
      const previousVolume = this._settings.volume;
      this._settings = value;
      if (previousVolume !== value.volume) this.setMuted(muted);
    }

    setMuted(value: boolean): void {
      if (this.context && this.outputGain) this.outputGain.gain.setTargetAtTime(value ? 0 : this.playbackGain * this.settings.volume, this.context.currentTime, 0.01);
    }

    setPlaybackGain(value: number): void {
      if (this.playbackGain === value) return;
      this.playbackGain = value;
      this.setMuted(muted);
    }

    get sampleRate(): number | null {
      return this.context?.sampleRate ?? null;
    }

    get loaded(): boolean {
      return !this.disposed && (this.key === "microphone" ? !!this.stream?.active : (this.media?.readyState ?? 0) >= 2);
    }

    get status(): string {
      if (!this.enabled || this.disposed) return "";
      if (this.media && this.media.readyState < 2) return "Loading audio...";
      if (!this.playing && this.analysisLoad) return "Loading audio analysis...";
      if (!this.playing && this.analysisError) return "Paused audio data unavailable. Refresh the source to retry.";
      if (this.context?.state === "suspended" || this.autoplayBlocked) return "Audio will start on your next interaction.";
      return "";
    }

    resumeFromInteraction(): void {
      if (!this.enabled || this.disposed || (this.context?.state !== "suspended" && !this.autoplayBlocked)) return;
      this.autoplayBlocked = false;
      this.resumeContext();
      this.sync(true);
    }

    private resumeContext(): void {
      if (!this.context || this.context.state !== "suspended") return;
      void this.context.resume().then(() => this.sync(true)).catch(() => {
        if (!this.disposed) this.autoplayBlocked = true;
      });
    }

    async start(): Promise<void> {
      if (this.disposed || this.loading || !this.key) return;
      this.loading = true;
      try {
        if (!this.context) {
          this.context = new AudioContext();
          this.context.onstatechange = () => {
            if (this.context?.state === "running") this.sync(true);
          };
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
            this.media.preload = "auto";
            this.media.crossOrigin = "anonymous";
            this.media.addEventListener("error", () => {
              if (this.disposed) return;
              if (this.media?.error?.code === 2 && this.retryAttempt < 3) {
                const delay = [250, 1000, 3000][this.retryAttempt++];
                if (this.retryTimer !== null) clearTimeout(this.retryTimer);
                this.retryTimer = setTimeout(() => {
                  this.retryTimer = null;
                  if (!this.disposed) this.media?.load();
                }, delay);
              } else {
                this.enabled = false;
                setTextureUrlFailure(this.uniformName, this.key);
              }
            });
            this.media.addEventListener("loadedmetadata", () => this.sync(true));
            this.media.addEventListener("canplay", () => this.sync());
            this.media.addEventListener("seeked", () => this.sync());
            this.context.createMediaElementSource(this.media).connect(this.analyser);
            this.outputGain = this.context.createGain();
            this.outputGain.gain.value = muted ? 0 : this.playbackGain * this.settings.volume;
            this.analyser.connect(this.outputGain);
            this.outputGain.connect(this.context.destination);
            this.media.src = this.key;
            this.media.load();
            this.loadAnalysis();
          }
        }
        if (this.disposed) return;
        this.enabled = true;
        this.autoplayBlocked = false;
        setTextureUrlFailure(this.uniformName);
        this.resumeContext();
        this.sync(true);
      } catch {
        if (!this.disposed) {
          this.release();
          setTextureUrlFailure(this.uniformName, this.key);
        }
      } finally {
        this.loading = false;
      }
    }

    private loadAnalysis(): void {
      if (!this.context || this.key === "microphone" || this.analysisLoad || this.decodedAudio) return;
      const context = this.context;
      const controller = new AbortController();
      this.analysisAbort = controller;
      this.analysisError = false;
      this.analysisLoad = (async () => {
        try {
          const response = await fetch(this.key, { signal: controller.signal });
          if (!response.ok) throw new Error(`Audio request failed: ${response.status}`);
          const bytes = await response.arrayBuffer();
          if (this.disposed || controller.signal.aborted) return;
          const buffer = await context.decodeAudioData(bytes);
          if (this.disposed || controller.signal.aborted) return;
          this.decodedAudio = buffer;
          this.audioWindow = new Window(buffer);
          this.sampledTime = null;
        } catch {
          if (!this.disposed && !controller.signal.aborted) this.analysisError = true;
        } finally {
          this.analysisLoad = null;
        }
      })();
    }

    async fileAudioBuffer(): Promise<AudioBuffer | null> {
      if (this.key === "microphone" || this.disposed) return null;
      await this.start();
      await this.analysisLoad;
      return this.disposed ? null : this.decodedAudio;
    }

    async captureAudio(duration: number, signal?: { cancelled: boolean }): Promise<{ buffer: AudioBuffer; loop: boolean; volume: number; restore(): void }> {
      await this.start();
      if (signal?.cancelled) throw new DOMException("Capture cancelled", "AbortError");
      if (this.key !== "microphone") {
        await this.analysisLoad;
        if (!this.decodedAudio || this.analysisError) throw new Error(`Unable to decode audio for ${this.uniformName}. Check the source URL and its CORS permissions.`);
        return { buffer: this.decodedAudio, loop: this.settings.loop, volume: this.settings.volume, restore() {} };
      }
      if (!this.stream?.active || !this.context) throw new Error(`Microphone input is unavailable for ${this.uniformName}.`);
      const mimeType = ["audio/webm;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
      const chunks: Blob[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cancellation: ReturnType<typeof setInterval> | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onerror = () => reject(new Error(`Microphone recording failed for ${this.uniformName}.`));
          recorder.onstop = () => resolve();
          recorder.onstart = () => {
            timer = setTimeout(() => { if (recorder.state !== "inactive") recorder.stop(); }, duration * 1000);
          };
          cancellation = setInterval(() => { if ((signal?.cancelled || this.disposed) && recorder.state !== "inactive") recorder.stop(); }, 50);
          recorder.start();
        });
      } finally {
        clearTimeout(timer);
        clearInterval(cancellation);
        if (recorder.state !== "inactive") recorder.stop();
      }
      if (signal?.cancelled || this.disposed) throw new DOMException("Capture cancelled", "AbortError");
      const buffer = await this.context.decodeAudioData(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
      const previous = this.audioWindow;
      this.audioWindow = new Window(buffer);
      this.sampledTime = null;
      return {
        buffer,
        loop: false,
        volume: this.settings.volume,
        restore: () => { this.audioWindow = previous; this.sampledTime = null; },
      };
    }

    async preparePaused(time: number): Promise<void> {
      if (this.disposed) return;
      this.update(time, false);
      await this.analysisLoad;
      if (!this.disposed && !this.playing && this.time === time) this.update(time, false);
    }

    private position(): number {
      const duration = this.decodedAudio?.duration ?? this.media?.duration;
      if (this.key !== "microphone" && duration && Number.isFinite(duration)) {
        return this.settings.loop ? this.time % duration : Math.min(this.time, duration);
      }
      return this.time;
    }

    private sync(force = false): void {
      const media = this.media;
      if (!media || !this.enabled || this.disposed) return;
      media.loop = this.settings.loop;
      const duration = media.duration;
      const ended = !this.settings.loop && Number.isFinite(duration) && this.time >= duration;
      const target = this.position();
      if (media.readyState >= 1 && !media.seeking && (force || Math.abs(media.currentTime - target) > (this.playing ? 0.1 : 0.01))) {
        try {
          media.currentTime = target;
        } catch {
          return;
        }
      }
      if (!this.playing || ended) {
        media.pause();
      } else if (media.readyState >= 2 && !media.seeking && this.context?.state === "running" && !this.autoplayBlocked && media.paused && !this.playPending) {
        this.playPending = true;
        void media.play().catch(error => {
          if (this.disposed || error.name === "AbortError") return;
          if (error.name === "NotAllowedError") {
            this.autoplayBlocked = true;
          } else {
            this.enabled = false;
            setTextureUrlFailure(this.uniformName, this.key);
          }
        }).finally(() => { this.playPending = false; });
      }
    }

    update(time = this.time, playing = this.playing): Float32Array {
      if (!this.disposed) sources.set(this.uniformName, this);
      const now = performance.now() / 1000;
      const delta = this.lastUpdate ? Math.max(0, now - this.lastUpdate) : 0;
      const jumped = this.lastTime !== null && (time < this.lastTime || Math.abs(time - this.lastTime) > Math.max(0.15, delta * 2));
      this.time = Number.isFinite(time) ? Math.max(0, time) : 0;
      this.playing = playing;
      this.sync(jumped);
      const duration = this.decodedAudio?.duration ?? this.media?.duration;
      const ended = this.key !== "microphone" && !this.settings.loop && duration !== undefined && Number.isFinite(duration) && this.time >= duration;
      const offline = !playing && this.audioWindow !== null;
      const active = this.enabled && !ended && (offline || this.context?.state === "running" && (this.key === "microphone" ? this.stream?.active : this.media && this.media.readyState >= 2));
      const position = this.position();
      if (!active) this.sampledTime = null;
      const loop = this.key !== "microphone" && this.settings.loop;
      const sampled = offline && (this.sampledTime !== position || this.sampledLoop !== loop);
      let volume = active ? this.pixels[1] : 0;
      let peak = active ? this.pixels[3] : 0;
      let bass = active ? this.pixels[5] : 0;
      let mids = active ? this.pixels[6] : 0;
      let treble = active ? this.pixels[7] : 0;
      let brightness = active ? this.pixels[9] : 0;
      if (active && this.analyser && (playing || sampled)) {
        if (sampled) {
          this.audioWindow!.sample(position, loop, this.waveform, this.frequency, this.magnitudes, this.analyser.minDecibels, this.analyser.maxDecibels);
          this.sampledTime = position;
          this.sampledLoop = loop;
        } else {
          this.analyser.getByteFrequencyData(this.frequency);
          this.analyser.getFloatFrequencyData(this.magnitudes);
          this.analyser.getFloatTimeDomainData(this.waveform);
          this.sampledTime = null;
        }
        let squares = 0;
        peak = 0;
        for (const sample of this.waveform) {
          squares += sample * sample;
          peak = Math.max(peak, Math.abs(sample));
        }
        volume = Math.min(1, Math.sqrt(squares / this.waveform.length));
        peak = Math.min(1, peak);
        const counts = [0, 0, 0];
        const bands = [0, 0, 0];
        let weight = 0;
        let weightedFrequency = 0;
        const rate = this.sampleRate!;
        for (let i = 0; i < 512; i++) {
          const hz = i * rate / 1024;
          const amplitude = Math.pow(10, this.magnitudes[i] / 20);
          weight += amplitude;
          weightedFrequency += amplitude * hz;
          const band = hz >= 20 && hz < 250 ? 0 : hz >= 250 && hz < 4000 ? 1 : hz >= 4000 && hz <= 20000 ? 2 : -1;
          if (band >= 0) {
            counts[band]++;
            bands[band] += this.frequency[i] / 255;
          }
        }
        [bass, mids, treble] = bands.map((value, i) => counts[i] ? value / counts[i] : 0);
        brightness = weight > 0 ? Math.min(1, weightedFrequency / weight / (rate / 2)) : 0;
      }
      if (!active || sampled || (jumped && playing)) this.smoothVolume = volume;
      else if (playing) this.smoothVolume += (volume - this.smoothVolume) * (1 - Math.exp(-delta / 0.15));
      for (let i = 0; i < 512; i++) {
        this.pixels[i * 4] = active ? this.frequency[i] / 255 : 0;
        this.pixels[(512 + i) * 4] = active ? Math.max(0, Math.min(1, this.waveform[i * 2] * 0.5 + 0.5)) : 0.5;
      }
      const beatPosition = (position - this.settings.bpm_samples_delay / (this.sampleRate ?? 48000)) * this.settings.bpm / 60;
      const hasBeat = active && beatPosition >= 0;
      const beat = hasBeat ? beatPosition : 0;
      const phase = hasBeat ? beat - Math.floor(beat) : 0;
      const pulse = hasBeat ? Math.exp(-phase * 12) : 0;
      this.pixels.set([volume, this.smoothVolume, peak], 1);
      this.pixels.set([bass, mids, treble], 5);
      this.pixels.set([brightness, active ? 1 : 0, this.settings.bpm], 9);
      this.pixels.set([beat, phase, pulse], 13);
      const fileDuration = this.key !== "microphone" && duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : 0;
      this.pixels.set([fileDuration, fileDuration > 0 ? position : 0], 17);
      this.lastTime = this.time;
      this.lastUpdate = now;
      return this.pixels;
    }

    private release(): void {
      this.enabled = false;
      this.analysisAbort?.abort();
      this.analysisAbort = null;
      this.decodedAudio = null;
      this.audioWindow = null;
      this.sampledTime = null;
      if (this.retryTimer !== null) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      this.media?.pause();
      this.media?.removeAttribute("src");
      this.media?.load();
      this.media = null;
      this.stream?.getTracks().forEach(track => track.stop());
      this.stream = null;
      void this.context?.close();
      this.context = null;
      this.analyser = null;
      this.outputGain = null;
    }

    dispose(): void {
      this.disposed = true;
      allSources.delete(this);
      if (sources.get(this.uniformName) === this) sources.delete(this.uniformName);
      this.release();
    }
  }
  return { AudioTextureSource, audioSettings, audioMuted, setAudioMuted, activateAudioSource, audioSourceStatus, audioSourceLoaded, audioSampleRate };
}

const runtime = createAudioRuntime(AudioWindow, setTextureUrlFailure);
export const { AudioTextureSource, audioSettings, audioMuted, setAudioMuted, activateAudioSource, audioSourceStatus, audioSourceLoaded, audioSampleRate } = runtime;
export type AudioTextureSource = InstanceType<typeof runtime.AudioTextureSource>;
