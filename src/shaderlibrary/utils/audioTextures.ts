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
  let muted = false;

  function audioMuted(): boolean {
    return muted;
  }

  function setAudioMuted(value: boolean): void {
    muted = value;
    for (const source of sources.values()) source.setMuted(value);
  }

  function activateAudioSource(uniformName: string): void {
    void sources.get(uniformName)?.start();
  }

  function audioSourceStatus(uniformName: string): string {
    return sources.get(uniformName)?.status ?? "";
  }

  const resumeAudioSources = () => {
    for (const source of sources.values()) source.resumeFromInteraction();
  };

  for (const event of ["pointerdown", "keydown", "touchend"]) {
    document.addEventListener(event, resumeAudioSources, { capture: true });
  }

  function audioSampleRate(uniformName: string): number | null {
    return sources.get(uniformName)?.sampleRate ?? null;
  }

  class AudioTransport {
    private context: AudioContext | null = null;
    private tracks = new Set<AudioTextureSource>();
    private anchorTime = 0;
    private anchorClock = 0;
    private duration = 120;
    private requested = false;
    private running = false;
    private started = false;
    private scheduledUntil = 0;
    private timer: ReturnType<typeof setInterval> | null = null;
    private buffers = new Map<string, { promise: Promise<AudioBuffer>; controller: AbortController; references: number }>();
    private decoding: Promise<void> = Promise.resolve();
    private visibilityChange = () => {
      if (!this.context) return;
      if (document.hidden) void this.context.suspend().catch(() => {});
      else this.resume();
    };

    constructor() {
      document.addEventListener("visibilitychange", this.visibilityChange);
    }

    get ctx(): AudioContext {
      if (!this.context) {
        this.context = new AudioContext();
        this.context.onstatechange = () => {
          if (this.context?.state === "running") this.begin();
        };
      }
      return this.context;
    }

    acquire(key: string, refresh: number): { promise: Promise<AudioBuffer>; release(): void } {
      const cacheKey = JSON.stringify([key, refresh]);
      let entry = this.buffers.get(cacheKey);
      if (!entry) {
        const controller = new AbortController();
        entry = { promise: this.load(key, controller.signal), controller, references: 0 };
        this.buffers.set(cacheKey, entry);
      }
      entry.references++;
      const current = entry;
      let released = false;
      return {
        promise: current.promise,
        release: () => {
          if (released) return;
          released = true;
          if (--current.references === 0) {
            current.controller.abort();
            if (this.buffers.get(cacheKey) === current) this.buffers.delete(cacheKey);
          }
        },
      };
    }

    private async load(key: string, signal: AbortSignal): Promise<AudioBuffer> {
      let response: Response | undefined;
      for (let attempt = 0; attempt < 4; attempt++) {
        signal.throwIfAborted();
        try {
          response = await fetch(key, { signal });
          if (response.ok) break;
          if (response.status < 500 && response.status !== 408 && response.status !== 429) {
            throw new Error(`Audio request failed: ${response.status}`);
          }
          await response.body?.cancel();
          response = undefined;
        } catch (error) {
          if (signal.aborted || response || attempt === 3) throw error;
        }
        if (attempt === 3) throw new Error("Audio request failed after retrying.");
        await new Promise<void>((resolve, reject) => {
          const abort = () => { clearTimeout(timer); reject(signal.reason); };
          const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, [250, 1000, 3000][attempt]);
          signal.addEventListener("abort", abort, { once: true });
        });
      }
      if (!response) throw new Error("Unable to load audio.");
      const bytes = await response.arrayBuffer();
      const previous = this.decoding;
      let release!: () => void;
      this.decoding = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
        signal.throwIfAborted();
        const buffer = await this.ctx.decodeAudioData(bytes);
        signal.throwIfAborted();
        return buffer;
      } finally {
        release();
      }
    }

    dispose(): void {
      document.removeEventListener("visibilitychange", this.visibilityChange);
      this.pause();
      for (const entry of this.buffers.values()) entry.controller.abort();
      this.buffers.clear();
      void this.context?.close();
      this.context = null;
    }

    add(source: AudioTextureSource): void {
      this.tracks.add(source);
    }

    remove(source: AudioTextureSource): void {
      this.tracks.delete(source);
      if (!this.tracks.size) {
        this.pause();
        this.started = false;
        void this.context?.close();
        this.context = null;
      }
    }

    resume(): void {
      if (!this.context || document.hidden) return;
      if (this.context.state === "running") this.begin();
      else void this.context.resume().then(() => this.begin()).catch(() => {});
    }

    private files(): AudioTextureSource[] {
      return [...this.tracks].filter(source => source.key && source.key !== "microphone" && !source.failed);
    }

    get status(): string {
      const pending = this.files().filter(source => !source.ready).length;
      if (pending) return `Loading audio (${pending})...`;
      if ([...this.tracks].some(source => source.failed)) return "Audio unavailable";
      if (this.requested && this.context?.state !== "running") return "Tap to enable audio";
      return "";
    }

    private position(clock = this.context?.currentTime ?? this.anchorClock): number {
      const elapsed = this.running ? Math.max(0, clock - this.anchorClock) : 0;
      return (this.anchorTime + elapsed) % this.duration;
    }

    tick(time: number, playing: boolean, duration: number): number | null {
      const nextDuration = Math.max(0.1, duration);
      if (nextDuration !== this.duration) {
        const position = this.running ? this.position() : time;
        this.duration = nextDuration;
        this.seek(position);
      }
      if (!this.files().length) {
        this.pause();
        this.anchorTime = time;
        return null;
      }
      if (playing !== this.requested) {
        if (playing) {
          this.anchorTime = Math.max(0, time);
          this.requested = true;
          this.begin();
        } else this.pause();
      }
      if (!playing) this.anchorTime = Math.max(0, time);
      if (this.requested && !this.running) this.begin();
      return this.running ? this.position() : this.anchorTime;
    }

    seek(time: number): void {
      this.stopSources();
      this.anchorTime = Math.max(0, Number.isFinite(time) ? time : 0);
      this.running = false;
      this.begin();
    }

    pause(): void {
      if (this.running) this.anchorTime = this.position();
      this.requested = false;
      this.running = false;
      this.stopSources();
    }

    ready(source: AudioTextureSource): void {
      if (this.running && source.ready) {
        if (source.scheduled) return;
        const when = this.ctx.currentTime + 0.05;
        let next = when;
        while (next < Math.max(when + 0.001, this.scheduledUntil)) {
          const wrapped = (this.anchorTime + Math.max(0, next - this.anchorClock)) % this.duration;
          const position = wrapped < 0.0000001 || this.duration - wrapped < 0.0000001 ? 0 : wrapped;
          const remaining = this.duration - position;
          source.schedule(next, position, remaining);
          next += remaining;
        }
      } else this.begin();
    }

    private begin(): void {
      if (!this.requested || this.running || document.hidden || this.context?.state !== "running") return;
      const files = this.files();
      if (!files.length || (!this.started && files.some(source => !source.ready))) return;
      this.anchorClock = this.ctx.currentTime + 0.05;
      this.anchorTime %= this.duration;
      this.running = true;
      this.started = true;
      this.scheduledUntil = this.anchorClock;
      this.schedule();
      this.timer = setInterval(() => this.schedule(), 250);
    }

    private schedule(): void {
      if (!this.running || !this.context || this.context.state !== "running") return;
      const now = this.context.currentTime;
      if (this.scheduledUntil < now) this.scheduledUntil = now + 0.05;
      const horizon = now + 5;
      while (this.scheduledUntil < horizon) {
        const wrapped = (this.anchorTime + Math.max(0, this.scheduledUntil - this.anchorClock)) % this.duration;
        const position = wrapped < 0.0000001 || this.duration - wrapped < 0.0000001 ? 0 : wrapped;
        const remaining = this.duration - position;
        for (const source of this.files()) {
          if (source.ready) source.schedule(this.scheduledUntil, position, remaining);
        }
        this.scheduledUntil += remaining;
      }
    }

    private stopSources(): void {
      if (this.timer !== null) clearInterval(this.timer);
      this.timer = null;
      for (const source of this.tracks) source.stopPlayback();
    }
  }

  class AudioTextureSource {
    private context: AudioContext | null = null;
    private analyser: AnalyserNode | null = null;
    private outputGain: GainNode | null = null;
    private playbackGain = 1;
    private stream: MediaStream | null = null;
    private playback = new Set<{ source: AudioBufferSourceNode; gain: GainNode; when: number; stopping: boolean }>();
    failed = false;
    private disposed = false;
    private loading = false;
    private loadingTask: Promise<void> | null = null;
    private enabled = false;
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
    private releaseAnalysis: (() => void) | null = null;
    private analysisError = false;
    private sampledTime: number | null = null;
    private sampledLoop = false;
    private _settings: AudioSettings;

    constructor(private uniformName: string, readonly key: string, readonly refresh: number, settings: AudioSettings, private transport: AudioTransport) {
      this.transport.add(this);
      this._settings = settings;
      this.magnitudes.fill(-Infinity);
      for (let i = 0; i < 512; i++) this.pixels[(512 + i) * 4] = 0.5;
      sources.set(uniformName, this);
    }

    get settings(): AudioSettings {
      return this._settings;
    }

    set settings(value: AudioSettings) {
      const previousVolume = this._settings.volume;
      const previousLoop = this._settings.loop;
      this._settings = value;
      if (previousVolume !== value.volume) this.setMuted(muted);
      if (previousLoop !== value.loop && this.scheduled) {
        this.stopPlayback();
        this.transport.ready(this);
      }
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

    get status(): string {
      if (this.disposed) return "";
      if (this.failed) return "Audio unavailable. Refresh the source to retry.";
      if (this.loading || this.analysisLoad) return "Loading and decoding audio...";
      if (this.context && this.context.state !== "running") return "Audio will start on your next interaction.";
      return "";
    }

    get scheduled(): boolean {
      return [...this.playback].some(entry => !entry.stopping);
    }

    private get audible(): boolean {
      const now = this.context?.currentTime ?? 0;
      return [...this.playback].some(entry => !entry.stopping && entry.when <= now);
    }

    get ready(): boolean {
      return this.enabled && !this.disposed && this.decodedAudio !== null;
    }

    resumeFromInteraction(): void {
      if (!this.enabled || this.disposed) return;
      this.transport.resume();
    }

    start(): Promise<void> {
      if (this.loadingTask) return this.loadingTask;
      this.loadingTask = this.initialize().finally(() => { this.loadingTask = null; });
      return this.loadingTask;
    }

    private async initialize(): Promise<void> {
      if (this.disposed || !this.key || this.failed) return;
      if (this.enabled) {
        this.transport.resume();
        return;
      }
      this.loading = true;
      try {
        this.context = this.transport.ctx;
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
          this.outputGain = this.context.createGain();
          this.outputGain.gain.value = muted ? 0 : this.playbackGain * this.settings.volume;
          this.analyser.connect(this.outputGain);
          this.outputGain.connect(this.context.destination);
        }
        this.enabled = true;
        setTextureUrlFailure(this.uniformName);
        this.transport.resume();
        if (this.key !== "microphone") {
          this.loadAnalysis();
          await this.analysisLoad;
        }
      } catch {
        if (!this.disposed) {
          this.failed = true;
          this.release();
          setTextureUrlFailure(this.uniformName, this.key);
        }
      } finally {
        this.loading = false;
        this.transport.ready(this);
      }
    }

    schedule(when: number, position: number, duration: number): void {
      if (!this.ready || !this.context || !this.analyser || !this.decodedAudio) return;
      const buffer = this.decodedAudio;
      if (!this.settings.loop && position >= buffer.duration) return;
      const offset = this.settings.loop ? position % buffer.duration : position;
      const length = this.settings.loop ? duration : Math.min(duration, buffer.duration - offset);
      if (length <= 0) return;
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.loop = this.settings.loop;
      const gain = this.context.createGain();
      const fade = Math.min(0.005, length / 2);
      gain.gain.setValueAtTime(0, when);
      gain.gain.linearRampToValueAtTime(1, when + fade);
      gain.gain.setValueAtTime(1, when + length - fade);
      gain.gain.linearRampToValueAtTime(0, when + length);
      source.connect(gain);
      gain.connect(this.analyser);
      const entry = { source, gain, when, stopping: false };
      this.playback.add(entry);
      source.onended = () => {
        this.playback.delete(entry);
        source.disconnect();
        gain.disconnect();
      };
      source.start(when, offset);
      source.stop(when + length);
    }

    stopPlayback(): void {
      const now = this.context?.currentTime ?? 0;
      for (const entry of this.playback) {
        if (entry.stopping) continue;
        entry.stopping = true;
        if (entry.when > now || this.disposed || this.context?.state !== "running") {
          entry.source.onended = null;
          entry.source.stop();
          entry.source.disconnect();
          entry.gain.disconnect();
          this.playback.delete(entry);
        } else {
          const parameter = entry.gain.gain;
          if (typeof parameter.cancelAndHoldAtTime === "function") parameter.cancelAndHoldAtTime(now);
          else {
            const value = parameter.value;
            parameter.cancelScheduledValues(now);
            parameter.setValueAtTime(value, now);
          }
          entry.gain.gain.linearRampToValueAtTime(0, now + 0.005);
          entry.source.stop(now + 0.005);
        }
      }
    }

    private loadAnalysis(): void {
      if (!this.context || this.key === "microphone" || this.analysisLoad || this.decodedAudio) return;
      const loaded = this.transport.acquire(this.key, this.refresh);
      this.releaseAnalysis = loaded.release;
      this.analysisError = false;
      this.analysisLoad = (async () => {
        try {
          const buffer = await loaded.promise;
          if (this.disposed) return;
          this.decodedAudio = buffer;
          this.audioWindow = new Window(buffer);
          this.sampledTime = null;
        } catch {
          if (!this.disposed) {
            this.analysisError = true;
            this.failed = true;
            setTextureUrlFailure(this.uniformName, this.key);
          }
        } finally {
          this.analysisLoad = null;
        }
      })();
    }

    private async waitFor<T>(task: Promise<T>, signal?: { cancelled: boolean }): Promise<T> {
      let timer: ReturnType<typeof setInterval> | undefined;
      try {
        return await Promise.race([
          task,
          new Promise<never>((_, reject) => {
            const check = () => {
              if (signal?.cancelled || this.disposed) reject(new DOMException("Capture cancelled", "AbortError"));
            };
            check();
            timer = setInterval(check, 50);
          }),
        ]);
      } finally {
        clearInterval(timer);
      }
    }

    async captureAudio(duration: number, signal?: { cancelled: boolean }): Promise<{ buffer: AudioBuffer; loop: boolean; volume: number; restore(): void }> {
      await this.waitFor(this.start(), signal);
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
      await this.analysisLoad;
      if (!this.disposed) this.update(time, false);
    }

    private position(): number {
      const duration = this.decodedAudio?.duration;
      if (this.key !== "microphone" && duration && Number.isFinite(duration)) {
        return this.settings.loop ? this.time % duration : Math.min(this.time, duration);
      }
      return this.time;
    }

    update(time = this.time, playing = this.playing): Float32Array {
      const now = performance.now() / 1000;
      const delta = this.lastUpdate ? Math.max(0, now - this.lastUpdate) : 0;
      const jumped = this.lastTime !== null && (time < this.lastTime || Math.abs(time - this.lastTime) > Math.max(0.15, delta * 2));
      this.time = Number.isFinite(time) ? Math.max(0, time) : 0;
      this.playing = playing;
      const duration = this.decodedAudio?.duration;
      const ended = this.key !== "microphone" && !this.settings.loop && duration !== undefined && Number.isFinite(duration) && this.time >= duration;
      const offline = (!playing || !this.audible) && this.audioWindow !== null;
      const active = this.enabled && !ended && (offline || this.context?.state === "running" && (this.key === "microphone" ? this.stream?.active : this.decodedAudio !== null));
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
      if (active && this.analyser && ((!offline && playing) || sampled)) {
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
      this.releaseAnalysis?.();
      this.releaseAnalysis = null;
      this.decodedAudio = null;
      this.audioWindow = null;
      this.sampledTime = null;
      this.stopPlayback();
      this.stream?.getTracks().forEach(track => track.stop());
      this.stream = null;
      this.context = null;
      this.analyser?.disconnect();
      this.outputGain?.disconnect();
      this.analyser = null;
      this.outputGain = null;
    }

    dispose(): void {
      this.disposed = true;
      if (sources.get(this.uniformName) === this) sources.delete(this.uniformName);
      this.release();
      this.transport.remove(this);
    }
  }
  return { AudioTransport, AudioTextureSource, audioSettings, audioMuted, setAudioMuted, activateAudioSource, audioSourceStatus, audioSampleRate };
}

const runtime = createAudioRuntime(AudioWindow, setTextureUrlFailure);
export const { AudioTransport, AudioTextureSource, audioSettings, audioMuted, setAudioMuted, activateAudioSource, audioSourceStatus, audioSampleRate } = runtime;
export type AudioTextureSource = InstanceType<typeof runtime.AudioTextureSource>;
