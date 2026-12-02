import site from "../../../site.config.json" with { type: "json" };
import { setTextureUrlFailure } from "./textures";
import { AudioWindow } from "./audioWindow";
import { AudioReader, type AudioChunk } from "./audioReader";
import { createRecentUrls } from "./recentUrls";

export const recentAudioUrls = createRecentUrls(`${site.slug}:recent-audio-urls`);

export const MIXED_AUDIO_UNIFORMS = ["u_audio_all", "u_audio_ch1", "u_audio_ch2", "u_audio_ch3"] as const;

export interface AudioMixSource {
  mixInto(waveform: Float32Array, raw: Float32Array): boolean;
}

export interface AudioSettings {
  channel?: 1 | 2 | 3;
  source: string;
  libraryItem?: string;
  volume: number;
  bpm: number;
  bpm_samples_delay: number;
  loop: boolean;
}

export function createAudioRuntime(Window: typeof AudioWindow, setTextureUrlFailure: (uniformName: string, url?: string) => void, Reader: typeof AudioReader, rememberMaster = false, rememberSource?: (url: string) => void) {
  function audioSettings(value: unknown): AudioSettings {
    const data = value && typeof value === "object" ? value as Partial<AudioSettings> : {};
    return {
      source: typeof value === "string" ? value : typeof data.source === "string" ? data.source : "",
      ...(typeof data.libraryItem === "string" && data.libraryItem && data.source && data.source !== "microphone" ? { libraryItem: data.libraryItem } : {}),
      volume: typeof data.volume === "number" && Number.isFinite(data.volume) ? Math.min(1, Math.max(0, data.volume)) : 0.85,
      bpm: typeof data.bpm === "number" && Number.isFinite(data.bpm) ? Math.min(1000, Math.max(1, data.bpm)) : 120,
      bpm_samples_delay: typeof data.bpm_samples_delay === "number" && Number.isFinite(data.bpm_samples_delay) ? Math.max(0, Math.round(data.bpm_samples_delay)) : 0,
      loop: data.loop !== false,
      ...(data.channel === 1 || data.channel === 2 || data.channel === 3 ? { channel: data.channel } : {}),
    };
  }

  const sources = new Map<string, AudioTextureSource>();
  const allSources = new Set<AudioTextureSource>();
  const masterKey = `${site.slug}:master-audio`;
  let muted = false;
  let volume = 1;
  const masterChanges = new EventTarget();

  function readMaster(value: string | null): void {
    let settings;
    try { settings = JSON.parse(value ?? "null"); } catch {}
    muted = settings?.muted === true;
    volume = typeof settings?.volume === "number" && Number.isFinite(settings.volume)
      ? Math.max(0, Math.min(1, settings.volume)) : 1;
  }

  function updateMaster(): void {
    for (const source of allSources) source.setMuted(muted);
    masterChanges.dispatchEvent(new Event("change"));
  }

  if (rememberMaster) {
    try { readMaster(localStorage.getItem(masterKey)); } catch {}
    window.addEventListener("storage", event => {
      if (event.key !== masterKey && event.key !== null) return;
      try { readMaster(localStorage.getItem(masterKey)); } catch { return; }
      updateMaster();
    });
  }

  function saveMaster(): void {
    if (rememberMaster) {
      try { localStorage.setItem(masterKey, JSON.stringify({ muted, volume })); } catch {}
    }
    updateMaster();
  }

  function audioMuted(): boolean {
    return muted;
  }

  function setAudioMuted(value: boolean): void {
    muted = value;
    saveMaster();
  }

  function audioVolume(): number {
    return volume;
  }

  function setAudioVolume(value: number): void {
    if (!Number.isFinite(value)) return;
    volume = Math.max(0, Math.min(1, value));
    muted = false;
    saveMaster();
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

  const resumeAudioSources = async (): Promise<void> => {
    await Promise.all([...allSources].map(source => source.resumeFromInteraction()));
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
    private readers = new Map<string, { reader: AudioReader; references: number }>();
    private anchorTime = 0;
    private anchorClock = 0;
    private duration = 120;
    private requested = false;
    private running = false;
    private scheduledUntil = 0;
    private loading = false;
    private epoch = 0;
    private controller = new AbortController();
    private joining = new Set<AudioTextureSource>();
    private timer: ReturnType<typeof setInterval> | null = null;
    private preparedStart: { time: number; duration: number; lead: number; tracks: Array<{ source: AudioTextureSource; loop: boolean; chunks: AudioChunk[] }> } | null = null;
    private preparation = 0;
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
        this.context = new AudioContext({ sampleRate: 48000 });
        this.context.onstatechange = () => this.service();
      }
      return this.context;
    }

    acquire(key: string, refresh: number): { reader: AudioReader; release(): void } {
      const cacheKey = JSON.stringify([key, refresh]);
      let entry = this.readers.get(cacheKey);
      if (!entry) {
        entry = { reader: new Reader(key, this.ctx.sampleRate), references: 0 };
        this.readers.set(cacheKey, entry);
      }
      entry.references++;
      const current = entry;
      let released = false;
      return {
        reader: current.reader,
        release: () => {
          if (released) return;
          released = true;
          if (--current.references === 0) {
            current.reader.dispose();
            if (this.readers.get(cacheKey) === current) this.readers.delete(cacheKey);
          }
        },
      };
    }

    add(source: AudioTextureSource): void {
      this.tracks.add(source);
    }

    remove(source: AudioTextureSource): void {
      this.tracks.delete(source);
      if (this.preparedStart?.tracks.some(track => track.source === source)) this.preparedStart = null;
      this.joining.delete(source);
      if (![...this.tracks].some(track => track.key)) {
        this.pause();
        void this.context?.close();
        this.context = null;
      }
    }

    dispose(): void {
      document.removeEventListener("visibilitychange", this.visibilityChange);
      this.pause();
      for (const entry of this.readers.values()) entry.reader.dispose();
      this.readers.clear();
      void this.context?.close();
      this.context = null;
    }

    resume(): Promise<void> {
      if (!this.context || document.hidden) return Promise.resolve();
      if (this.context.state === "running") {
        this.service();
        return Promise.resolve();
      }
      return this.context.resume().then(() => this.service()).catch(() => {});
    }

    private files(): AudioTextureSource[] {
      return [...this.tracks].filter(source => source.key && source.key !== "microphone" && !source.failed);
    }

    get status(): string {
      const files = this.files();
      if (files.some(source => !source.ready)) return "Loading audio...";
      if (this.requested && files.length && !this.running) return this.context?.state === "running" ? "Buffering audio..." : "Tap to enable audio";
      if (!this.requested && files.some(source => source.analysisPending)) return "Loading audio analysis...";
      if (!this.requested && files.some(source => source.analysisUnavailable)) return "Audio analysis unavailable";
      if ([...this.tracks].some(source => source.failed)) return "Audio unavailable";
      return "";
    }

    private wrap(time: number, duration = this.duration): number {
      const wrapped = ((time % duration) + duration) % duration;
      return wrapped < 0.0000001 || duration - wrapped < 0.0000001 ? 0 : wrapped;
    }

    private position(clock = this.context?.currentTime ?? this.anchorClock): number {
      return this.wrap(this.anchorTime + (this.running ? Math.max(0, clock - this.anchorClock) : 0));
    }

    tick(time: number, playing: boolean, duration: number, followTime = false): number | null {
      const nextDuration = Math.max(0.01, duration);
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
      if (!playing) {
        if (this.requested || this.running) this.pause();
        this.anchorTime = Math.max(0, time);
      } else if (!this.requested) {
        this.anchorTime = Math.max(0, time);
        this.requested = true;
        if (this.timer === null) this.timer = setInterval(() => this.service(), 100);
      }
      if (followTime && playing && this.running && Math.abs(this.position() - this.wrap(time)) > 0.15) this.seek(time);
      this.service();
      return this.running ? this.position() : this.anchorTime;
    }

    private reset(time: number): void {
      this.epoch++;
      this.controller.abort();
      this.controller = new AbortController();
      this.anchorTime = Math.max(0, Number.isFinite(time) ? time : 0);
      this.running = false;
      this.loading = false;
      this.joining.clear();
      for (const source of this.tracks) source.stopPlayback();
    }

    seek(time: number): void {
      this.reset(time);
      this.service();
    }

    pause(): void {
      const time = this.running ? this.position() : this.anchorTime;
      this.requested = false;
      this.reset(time);
      if (this.timer !== null) clearInterval(this.timer);
      this.timer = null;
    }

    ready(source: AudioTextureSource): void {
      if (this.running && source.ready && !source.scheduled && !this.joining.has(source)) {
        void this.join(source);
      } else this.service();
    }

    private async prepare(source: AudioTextureSource, position: number, duration: number, signal: AbortSignal, clipDuration = this.duration): Promise<AudioChunk[] | null> {
      const result: AudioChunk[] = [];
      let offset = 0;
      while (offset < duration - 0.0000001) {
        signal.throwIfAborted();
        const time = this.wrap(position + offset, clipDuration);
        const length = Math.min(duration - offset, clipDuration - time);
        const chunks = await source.preparePlayback(time, length, signal);
        if (!chunks) return null;
        for (const chunk of chunks) result.push({ ...chunk, start: chunk.start + offset, fadeIn: chunk.fadeIn || time === 0 && chunk.start === 0, fadeOut: chunk.fadeOut || Math.abs(time + chunk.start + chunk.duration - clipDuration) < 0.0001 });
        offset += length;
      }
      return result;
    }

    demoReady(time: number, duration: number): boolean {
      const files = this.files();
      const prepared = this.preparedStart;
      return !files.length || !!prepared && prepared.duration === Math.max(0.01, duration)
        && time >= prepared.time - 0.000001 && time - prepared.time <= 0.1
        && time - prepared.time < prepared.lead
        && files.length === prepared.tracks.length
        && prepared.tracks.every(({ source, loop }) => files.includes(source) && source.settings.loop === loop);
    }

    get demoStalled(): boolean {
      return this.requested && this.files().length > 0 && (!this.running || this.context?.state !== "running");
    }

    get demoNeedsInteraction(): boolean {
      return this.files().length > 0 && this.context?.state === "suspended" && !navigator.userActivation.hasBeenActive;
    }

    async prepareDemoStart(time: number, duration: number, signal: AbortSignal): Promise<void> {
      const files = this.files();
      if (this.demoReady(time, duration)) return;
      const preparation = ++this.preparation;
      const clipDuration = Math.max(0.01, duration);
      const lead = Math.min(3, clipDuration - this.wrap(time, clipDuration));
      const tracks = await Promise.all(files.map(async source => {
        await source.start();
        signal.throwIfAborted();
        const loop = source.settings.loop;
        const chunks = await this.prepare(source, time, lead, signal, clipDuration);
        if (!chunks) throw new Error(source.status || "Audio unavailable");
        return { source, loop, chunks };
      }));
      signal.throwIfAborted();
      if (preparation === this.preparation) this.preparedStart = { time, duration: clipDuration, lead, tracks };
    }

    private async join(source: AudioTextureSource): Promise<void> {
      const epoch = this.epoch;
      const signal = this.controller.signal;
      this.joining.add(source);
      let from = this.ctx.currentTime + 0.05;
      try {
        while (this.running && epoch === this.epoch && from < this.scheduledUntil - 0.0000001) {
          const until = this.scheduledUntil;
          const chunks = await this.prepare(source, this.position(from), until - from, signal);
          if (!chunks || epoch !== this.epoch || !this.running) return;
          source.schedule(chunks, from, Math.max(0, this.ctx.currentTime + 0.05 - from));
          from = until;
        }
      } catch {
      } finally {
        if (epoch === this.epoch) this.joining.delete(source);
      }
    }

    private service(): void {
      if (!this.requested || document.hidden || this.context?.state !== "running") return;
      const now = this.context.currentTime;
      if (this.running && this.scheduledUntil - now < 0.1) {
        this.reset(this.position(Math.min(now, this.scheduledUntil)));
      }
      if (this.loading || this.running && this.scheduledUntil - now >= 4) return;
      const files = this.files().filter(source => !this.joining.has(source));
      if (!files.length || !this.running && files.some(source => !source.ready)) return;
      const epoch = this.epoch;
      const signal = this.controller.signal;
      const starting = !this.running;
      const position = starting ? this.wrap(this.anchorTime) : this.position(this.scheduledUntil);
      const prepared = this.preparedStart;
      if (starting && prepared && this.demoReady(position, this.duration)) {
        const skip = Math.max(0, position - prepared.time);
        const start = now + 0.015;
        this.preparedStart = null;
        this.anchorTime = position;
        this.anchorClock = start;
        this.running = true;
        this.scheduledUntil = start + prepared.lead - skip;
        for (const { source, chunks } of prepared.tracks) source.schedule(chunks, start - skip, skip);
        return;
      }
      const duration = starting ? 5 : 1;
      const when = this.scheduledUntil;
      this.loading = true;
      void Promise.all(files.filter(source => source.ready).map(async source => ({ source, chunks: await this.prepare(source, position, duration, signal) }))).then(prepared => {
        if (epoch !== this.epoch || !this.requested || document.hidden || this.context?.state !== "running") return;
        if (!prepared.some(entry => entry.chunks !== null)) return;
        if (!starting && this.ctx.currentTime >= when - 0.01) {
          this.reset(this.position(Math.min(this.ctx.currentTime, this.scheduledUntil)));
          return;
        }
        const start = starting ? this.ctx.currentTime + 0.05 : when;
        if (starting) {
          this.anchorTime = position;
          this.anchorClock = start;
          this.running = true;
        }
        for (const entry of prepared) if (entry.chunks) entry.source.schedule(entry.chunks, start);
        this.scheduledUntil = start + duration;
      }).catch(() => {}).finally(() => {
        if (epoch === this.epoch) this.loading = false;
      });
    }
  }

  class AudioAnalysis {
    pixels = new Float32Array(512 * 2 * 4);
    frequency = new Uint8Array(512);
    magnitudes = new Float32Array(512);
    waveform = new Float32Array(1024);
    private smoothVolume = 0;

    constructor() {
      this.magnitudes.fill(-Infinity);
      for (let i = 0; i < 512; i++) this.pixels[(512 + i) * 4] = 0.5;
    }

    update(position: number, settings: AudioSettings, rate: number, active: boolean, gain: number, playing: boolean, reset: boolean, delta: number, fileDuration = 0, minDecibels = -100, maxDecibels = -30, volumeLimit = 1): Float32Array {
      const decibelGain = gain > 0 ? 20 * Math.log10(gain) : -Infinity;
      const spectrum = (index: number) => {
        const decibels = this.magnitudes[index] + decibelGain;
        const min = minDecibels;
        const max = maxDecibels;
        return Math.floor(Math.max(0, Math.min(255, 255 * (decibels - min) / (max - min)))) / 255;
      };
      let volumeRaw = 0;
      let peak = 0;
      let bass = 0;
      let mids = 0;
      let treble = 0;
      let brightness = 0;
      if (active) {
        let squares = 0;
        for (const sample of this.waveform) {
          squares += sample * sample;
          peak = Math.max(peak, Math.abs(sample));
        }
        volumeRaw = Math.min(volumeLimit, Math.sqrt(squares / this.waveform.length));
        peak = Math.min(1, peak * gain);
        const counts = [0, 0, 0];
        const bands = [0, 0, 0];
        let weight = 0;
        let weightedFrequency = 0;
        for (let i = 0; i < 512; i++) {
          const hz = i * rate / 1024;
          const amplitude = Math.pow(10, this.magnitudes[i] / 20) * gain;
          weight += amplitude;
          weightedFrequency += amplitude * hz;
          const band = hz >= 20 && hz < 250 ? 0 : hz >= 250 && hz < 4000 ? 1 : hz >= 4000 && hz <= 20000 ? 2 : -1;
          if (band >= 0) {
            counts[band]++;
            bands[band] += spectrum(i);
          }
        }
        [bass, mids, treble] = bands.map((value, i) => counts[i] ? value / counts[i] : 0);
        brightness = weight > 0 ? Math.min(1, weightedFrequency / weight / (rate / 2)) : 0;
      }
      if (!active || reset) this.smoothVolume = volumeRaw;
      else if (playing) this.smoothVolume += (volumeRaw - this.smoothVolume) * (1 - Math.exp(-delta / 0.15));
      for (let i = 0; i < 512; i++) {
        this.pixels[i * 4] = active ? spectrum(i) : 0;
        this.pixels[(512 + i) * 4] = active ? Math.max(0, Math.min(1, this.waveform[i * 2] * gain * 0.5 + 0.5)) : 0.5;
      }
      const beatPosition = (position - settings.bpm_samples_delay / rate) * settings.bpm / 60;
      const hasBeat = active && beatPosition >= 0;
      const beat = hasBeat ? beatPosition : 0;
      const phase = hasBeat ? beat - Math.floor(beat) : 0;
      const pulse = hasBeat ? Math.exp(-phase * 12) : 0;
      this.pixels.set([volumeRaw * gain, this.smoothVolume * gain, peak], 1);
      this.pixels.set([bass, mids, treble], 5);
      this.pixels.set([brightness, active ? 1 : 0, settings.bpm], 9);
      this.pixels.set([beat, phase, pulse], 13);
      this.pixels.set([fileDuration, fileDuration > 0 ? position : 0, volumeRaw], 17);
      return this.pixels;
    }
  }

  class AudioTextureSource {
    private context: AudioContext | null = null;
    private analyser: AnalyserNode | null = null;
    private outputGain: GainNode | null = null;
    private playbackGain = 1;
    private stream: MediaStream | null = null;
    private playback = new Set<{ source: AudioBufferSourceNode; gain: GainNode; when: number; end: number; stopping: boolean }>();
    failed = false;
    private failure = "";
    private disposed = false;
    private loading = false;
    private loadingTask: Promise<void> | null = null;
    private enabled = false;
    private time = 0;
    private playing = true;
    private lastTime: number | null = null;
    private lastUpdate = 0;
    private analysis = new AudioAnalysis();
    private pixels = this.analysis.pixels;
    private frequency = this.analysis.frequency;
    private magnitudes = this.analysis.magnitudes;
    private waveform = this.analysis.waveform;
    private metadataReady = false;
    private reader: AudioReader | null = null;
    private captureReader: AudioReader | null = null;
    private releaseReader: (() => void) | null = null;
    private analysisOpen: Promise<void> | null = null;
    private windowTime: number | null = null;
    private windowLoop = false;
    private requestedWindow: { time: number; loop: boolean } | null = null;
    private analysisErrorTime: number | null = null;
    private audioWindow: AudioWindow | null = null;
    private analysisLoad: Promise<void> | null = null;
    private analysisError = false;
    private sampledTime: number | null = null;
    private sampledLoop = false;
    private _settings: AudioSettings;
    private clipMuted = false;

    constructor(private uniformName: string, readonly key: string, readonly refresh: number, settings: AudioSettings, private transport: AudioTransport) {
      this.transport.add(this);
      this._settings = settings;
      sources.set(uniformName, this);
      allSources.add(this);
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
      if (this.context && this.outputGain) this.outputGain.gain.setTargetAtTime(value || this.clipMuted ? 0 : volume * this.playbackGain * this.settings.volume, this.context.currentTime, 0.01);
    }

    setClipMuted(value: boolean): void {
      if (this.clipMuted === value) return;
      this.clipMuted = value;
      this.setMuted(muted);
    }

    setPlaybackGain(value: number): void {
      if (this.playbackGain === value) return;
      this.playbackGain = value;
      this.setMuted(muted);
    }

    get sampleRate(): number | null {
      return this.context?.sampleRate ?? null;
    }

    get playbackReady(): boolean {
      return this.loaded && this.context?.state === "running";
    }

    get loaded(): boolean {
      return this.ready && !this.failed && (this.key !== "microphone" || !!this.stream?.active);
    }

    get status(): string {
      if (this.disposed) return "";
      if (this.failed) return this.failure ? `Audio unavailable: ${this.failure}` : "Audio unavailable. Refresh the source to retry.";
      if (this.loading) return "Loading and decoding audio...";
      if (this.analysisLoad) return "Loading audio analysis...";
      if (!this.playing && this.analysisUnavailable) return "Audio analysis unavailable for this position or format in this browser.";
      if (this.context && this.context.state !== "running") return "Audio will start on your next interaction.";
      return "";
    }

    get scheduled(): boolean {
      return [...this.playback].some(entry => !entry.stopping);
    }

    private get audible(): boolean {
      const now = this.context?.currentTime ?? 0;
      return [...this.playback].some(entry => !entry.stopping && entry.when <= now && entry.end > now);
    }

    get ready(): boolean {
      return this.enabled && !this.disposed && this.metadataReady;
    }

    get analysisPending(): boolean {
      return this.analysisOpen !== null || this.analysisLoad !== null;
    }

    get analysisUnavailable(): boolean {
      return this.analysisError && (this.windowTime !== this.position() || this.windowLoop !== (this.key !== "microphone" && this.settings.loop));
    }

    resumeFromInteraction(): Promise<void> {
      if (!this.enabled || this.disposed) return Promise.resolve();
      return this.transport.resume();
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
          this.outputGain.gain.value = muted || this.clipMuted ? 0 : volume * this.playbackGain * this.settings.volume;
          this.analyser.connect(this.outputGain);
          this.outputGain.connect(this.context.destination);
        }
        this.enabled = true;
        setTextureUrlFailure(this.uniformName);
        this.transport.resume();
        if (this.key !== "microphone") {
          const acquired = this.transport.acquire(this.key, this.refresh);
          this.reader = acquired.reader;
          this.releaseReader = acquired.release;
          this.analysisOpen = acquired.reader.ready;
          await this.analysisOpen;
          this.analysisOpen = null;
          if (!this.disposed) {
            this.metadataReady = true;
            if (!this.settings.libraryItem) rememberSource?.(this.key);
          }
        }
      } catch (error) {
        if (!this.disposed) {
          this.failed = true;
          this.failure = error instanceof Error ? error.message : String(error);
          this.release();
          setTextureUrlFailure(this.uniformName, this.key);
        }
      } finally {
        this.loading = false;
        this.transport.ready(this);
      }
    }

    async preparePlayback(position: number, duration: number, signal: AbortSignal): Promise<AudioChunk[] | null> {
      if (!this.reader || this.disposed || this.failed) return null;
      try {
        return await this.reader.chunks(position, duration, this.settings.loop, signal);
      } catch (error) {
        if (!signal.aborted && !this.disposed) {
          this.failed = true;
          this.failure = error instanceof Error ? error.message : String(error);
          this.stopPlayback();
          setTextureUrlFailure(this.uniformName, this.key);
        }
        return null;
      }
    }

    schedule(chunks: AudioChunk[], when: number, skip = 0): void {
      if (!this.ready || !this.context || !this.analyser) return;
      const starting = !this.scheduled;
      let first = true;
      for (const chunk of chunks) {
        const skipped = Math.max(0, skip - chunk.start);
        const length = chunk.duration - skipped;
        if (length <= 0.0000001) continue;
        const start = when + chunk.start + skipped;
        const source = this.context.createBufferSource();
        source.buffer = chunk.buffer;
        const gain = this.context.createGain();
        const fade = Math.min(0.005, length / 2);
        gain.gain.setValueAtTime(1, start);
        if (chunk.fadeIn || starting && first) {
          gain.gain.setValueAtTime(0, start);
          gain.gain.linearRampToValueAtTime(1, start + fade);
        }
        if (chunk.fadeOut) {
          gain.gain.setValueAtTime(1, start + length - fade);
          gain.gain.linearRampToValueAtTime(0, start + length);
        }
        source.connect(gain);
        gain.connect(this.analyser);
        const entry = { source, gain, when: start, end: start + length, stopping: false };
        this.playback.add(entry);
        source.onended = () => {
          this.playback.delete(entry);
          source.disconnect();
          gain.disconnect();
          source.buffer = null;
        };
        source.start(start, chunk.offset + skipped, length);
        first = false;
      }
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

    private requestAnalysis(time: number, loop: boolean): void {
      if (this.disposed || this.windowTime === time && this.windowLoop === loop) return;
      const reader = this.captureReader ?? this.reader;
      if (!reader || this.analysisOpen || this.analysisUnavailable && this.analysisErrorTime === time) return;
      this.requestedWindow = { time, loop };
      if (this.analysisLoad) return;
      this.analysisLoad = (async () => {
        while (this.requestedWindow && !this.disposed) {
          const request: { time: number; loop: boolean } = this.requestedWindow;
          this.requestedWindow = null;
          try {
            const buffer = await reader.window(request.time, request.loop);
            if (this.disposed) return;
            const latest = this.requestedWindow as { time: number; loop: boolean } | null;
            if (latest && (latest.time !== request.time || latest.loop !== request.loop)) continue;
            if (this.position() !== request.time || (this.key !== "microphone" && this.settings.loop) !== request.loop) continue;
            this.audioWindow = new Window(buffer);
            this.windowTime = request.time;
            this.windowLoop = request.loop;
            this.sampledTime = null;
            this.analysisError = false;
            this.analysisErrorTime = null;
            if (latest?.time === request.time && latest.loop === request.loop) this.requestedWindow = null;
          } catch {
            if (!this.disposed) {
              this.analysisError = true;
              this.analysisErrorTime = request.time;
            }
          }
        }
      })().finally(() => { this.analysisLoad = null; });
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

    async fileWaveformReader(): Promise<AudioReader | null> {
      if (this.key === "microphone" || this.disposed) return null;
      await this.start();
      const reader = this.reader;
      if (!reader || this.failed) return null;
      await reader.ready;
      return this.disposed ? null : reader;
    }

    async captureAudio(duration: number, signal?: { cancelled: boolean }): Promise<{ read(time: number, frames: number): Promise<AudioBuffer>; loop: boolean; volume: number; restore(): void }> {
      await this.waitFor(this.start(), signal);
      if (signal?.cancelled) throw new DOMException("Capture cancelled", "AbortError");
      if (this.key !== "microphone") {
        const reader = this.reader;
        if (!reader || this.failed) throw new Error(`Unable to read audio for ${this.uniformName}. Check the source URL, codec support, and CORS permissions.`);
        await this.waitFor(reader.ready, signal);
        const loop = this.settings.loop;
        return { read: (time, frames) => this.waitFor(reader.read(time, frames, loop, 48000), signal), loop, volume: this.settings.volume, restore() {} };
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
      const reader = new Reader(new Blob(chunks, { type: recorder.mimeType }), this.context.sampleRate);
      try {
        await this.waitFor(reader.ready, signal);
      } catch (error) {
        reader.dispose();
        throw error;
      }
      const previous = this.captureReader;
      this.captureReader = reader;
      this.audioWindow = null;
      this.windowTime = null;
      this.sampledTime = null;
      return {
        read: (time, frames) => this.waitFor(reader.read(time, frames, false, 48000), signal),
        loop: false,
        volume: this.settings.volume,
        restore: () => {
          reader.dispose();
          this.captureReader = previous;
          this.audioWindow = null;
          this.windowTime = null;
          this.sampledTime = null;
        },
      };
    }

    async preparePaused(time: number): Promise<void> {
      await this.start();
      if (this.disposed) return;
      this.update(time, false);
      while (this.analysisLoad && !this.disposed) await this.analysisLoad;
      if (!this.disposed && !this.playing && this.time === time) this.update(time, false);
      if (this.key && this.key !== "microphone" && (this.failed || this.analysisUnavailable)) throw new Error(`Audio data is unavailable for ${this.uniformName}.`);
    }

    private position(): number {
      const duration = this.reader?.duration;
      if (this.key !== "microphone" && duration && Number.isFinite(duration)) {
        return this.settings.loop ? this.time % duration : Math.min(this.time, duration);
      }
      return this.time;
    }

    update(time = this.time, playing = this.playing): Float32Array {
      if (!this.disposed) sources.set(this.uniformName, this);
      const now = performance.now() / 1000;
      const delta = this.lastUpdate ? Math.max(0, now - this.lastUpdate) : 0;
      const jumped = this.lastTime !== null && (time < this.lastTime || Math.abs(time - this.lastTime) > Math.max(0.15, delta * 2));
      this.time = Number.isFinite(time) ? Math.max(0, time) : 0;
      this.playing = playing;
      const duration = this.reader?.duration;
      const ended = this.key !== "microphone" && !this.settings.loop && duration !== undefined && Number.isFinite(duration) && this.time >= duration;
      const position = this.position();
      const loop = this.key !== "microphone" && this.settings.loop;
      const needsAnalysis = !playing || this.key !== "microphone" && !this.audible;
      if (needsAnalysis && (this.reader || this.captureReader) && !ended) this.requestAnalysis(position, loop);
      const offline = needsAnalysis && this.audioWindow !== null && (this.windowTime === position && this.windowLoop === loop);
      const active = this.enabled && !ended && (offline || !needsAnalysis && this.context?.state === "running" && (this.key === "microphone" ? this.stream?.active : this.audible));
      if (!active) this.sampledTime = null;
      const sampled = offline && (this.sampledTime !== position || this.sampledLoop !== loop);
      if (active && this.analyser && ((!offline && playing) || sampled)) {
        if (sampled) {
          this.audioWindow!.sample(512.5 / (this.sampleRate ?? 48000), false, this.waveform, this.frequency, this.magnitudes, this.analyser.minDecibels, this.analyser.maxDecibels);
          this.sampledTime = position;
          this.sampledLoop = loop;
        } else {
          this.analyser.getByteFrequencyData(this.frequency);
          this.analyser.getFloatFrequencyData(this.magnitudes);
          this.analyser.getFloatTimeDomainData(this.waveform);
          this.sampledTime = null;
        }
      }
      const fileDuration = this.key !== "microphone" && duration !== undefined && Number.isFinite(duration) && duration > 0 ? duration : 0;
      this.analysis.update(position, this.settings, this.sampleRate ?? 48000, !!active && !this.clipMuted, this.settings.volume * this.playbackGain, playing, !!sampled || jumped && playing, delta, fileDuration, this.analyser?.minDecibels, this.analyser?.maxDecibels);
      this.lastTime = this.time;
      this.lastUpdate = now;
      return this.pixels;
    }

    mixInto(waveform: Float32Array, raw: Float32Array): boolean {
      if (this.clipMuted || !this.pixels[10]) return false;
      const gain = this.settings.volume * this.playbackGain;
      for (let i = 0; i < this.waveform.length; i++) {
        waveform[i] += this.waveform[i] * gain;
        raw[i] += this.waveform[i];
      }
      return true;
    }

    private release(): void {
      this.enabled = false;
      this.releaseReader?.();
      this.releaseReader = null;
      this.reader = null;
      this.captureReader?.dispose();
      this.captureReader = null;
      this.requestedWindow = null;
      this.audioWindow = null;
      this.windowTime = null;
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
      allSources.delete(this);
      if (sources.get(this.uniformName) === this) sources.delete(this.uniformName);
      this.release();
      this.transport.remove(this);
    }
  }
  class CombinedAudioTexture {
    private analysis = new AudioAnalysis();
    private raw = new Float32Array(1024);
    private window = new Window({
      numberOfChannels: 1,
      length: 1024,
      sampleRate: 48000,
      getChannelData: () => this.analysis.waveform,
    } as unknown as AudioBuffer);
    private settings = { ...audioSettings({ volume: 1, loop: false }), bpm: 0 };
    private lastTime: number | null = null;
    private lastUpdate = 0;

    constructor(private readonly compressLevels = false) {}

    private compressLevel(level: number): number {
      const knee = 0.5;
      const headroom = 1 - knee;
      return level <= knee ? level : knee - headroom * Math.expm1(-(level - knee) / headroom);
    }

    update(sources: Iterable<AudioMixSource>, time: number, playing: boolean, sampleRate = 48000): Float32Array {
      const now = performance.now() / 1000;
      const delta = this.lastUpdate ? Math.max(0, now - this.lastUpdate) : 0;
      const jumped = this.lastTime !== null && (time < this.lastTime || Math.abs(time - this.lastTime) > Math.max(0.15, delta * 2));
      this.analysis.waveform.fill(0);
      this.raw.fill(0);
      let active = false;
      for (const source of sources) active = source.mixInto(this.analysis.waveform, this.raw) || active;
      const silent = this.analysis.waveform.every(sample => sample === 0);
      if (active && !silent) this.window.sample(512.5 / 48000, false, this.analysis.waveform, this.analysis.frequency, this.analysis.magnitudes, -100, -30);
      else this.analysis.magnitudes.fill(-Infinity);
      const volumeLimit = this.compressLevels ? Infinity : 1;
      const pixels = this.analysis.update(0, this.settings, sampleRate, active, 1, playing, !playing || jumped || silent, delta, 0, -100, -30, volumeLimit);
      if (this.compressLevels) {
        pixels[1] = this.compressLevel(pixels[1]);
        pixels[2] = this.compressLevel(pixels[2]);
      }
      let squares = 0;
      for (const sample of this.raw) squares += sample * sample;
      pixels[19] = Math.min(1, Math.sqrt(squares / this.raw.length));
      pixels[13] = 0;
      pixels[14] = 0;
      pixels[15] = 0;
      this.lastTime = time;
      this.lastUpdate = now;
      return pixels;
    }
  }

  return { AudioTransport, AudioTextureSource, CombinedAudioTexture, audioSettings, audioMuted, setAudioMuted, audioVolume, setAudioVolume, masterChanges, activateAudioSource, audioSourceStatus, audioSourceLoaded, audioSampleRate, resumeAudioSources };
}

const runtime = createAudioRuntime(AudioWindow, setTextureUrlFailure, AudioReader, true, url => recentAudioUrls.remember(url));
export const { AudioTransport, AudioTextureSource, CombinedAudioTexture, audioSettings, audioMuted, setAudioMuted, audioVolume, setAudioVolume, masterChanges, activateAudioSource, audioSourceStatus, audioSourceLoaded, audioSampleRate, resumeAudioSources } = runtime;
export type AudioTextureSource = InstanceType<typeof runtime.AudioTextureSource>;
