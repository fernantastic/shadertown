import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, UrlSource, type AudioSample } from "mediabunny";

if (typeof AudioDecoder !== "undefined") {
  const NativeAudioDecoder = AudioDecoder;
  globalThis.AudioDecoder = class extends NativeAudioDecoder {
    constructor(init: AudioDecoderInit) {
      super({ ...init, output: data => { if (data.numberOfFrames) init.output(data); else data.close(); } });
    }
  };
}

type Chunk = { timestamp: number; duration: number; data: Float32Array[] };

class Decoder {
  readonly input: Input;
  readonly ready: Promise<void>;
  duration = 0;
  rate = 48000;
  channels = 1;
  blockFrames = 1;
  private sink: AudioSampleSink | null = null;
  private iterator: AsyncGenerator<AudioSample, void, unknown> | null = null;
  private history: Chunk[] = [];
  private end = 0;
  private disposed = false;

  constructor(url: string | Blob) {
    this.input = new Input({ source: typeof url === "string" ? new UrlSource(url, {
      maxCacheSize: 1024 * 1024,
      parallelism: 1,
      fetchFn: async (input, init) => {
        for (let attempt = 0; ; attempt++) {
          init?.signal?.throwIfAborted();
          const response = await fetch(input, init);
          if (attempt >= 3 || response.status !== 408 && response.status !== 429 && response.status < 500) return response;
          const header = response.headers.get("retry-after");
          const delay = header ? Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now() : 0;
          await response.body?.cancel();
          await new Promise<void>((resolve, reject) => {
            const abort = () => { clearTimeout(timer); reject(init?.signal?.reason); };
            const timer = setTimeout(() => { init?.signal?.removeEventListener("abort", abort); resolve(); }, Math.min(30000, Math.max([250, 1000, 3000][attempt], delay || 0)));
            init?.signal?.addEventListener("abort", abort, { once: true });
            if (init?.signal?.aborted) abort();
          });
        }
      },
      getRetryDelay: attempt => attempt >= 3 ? null : [0.25, 1, 3][Math.max(0, attempt - 1)],
    }) : new BlobSource(url, { maxCacheSize: 1024 * 1024 }), formats: ALL_FORMATS });
    this.ready = this.open();
  }

  private async open(): Promise<void> {
    const track = await this.input.getPrimaryAudioTrack();
    if (!track) throw new Error("The file has no audio track.");
    this.channels = await track.getNumberOfChannels();
    this.rate = await track.getSampleRate();
    const duration = await track.getDurationFromMetadata();
    this.duration = duration !== null && Number.isFinite(duration) && duration > 0 ? duration : await track.computeDuration();
    if (this.channels < 1 || this.channels > 32 || !Number.isFinite(this.duration) || this.duration <= 0) throw new Error("Unsupported audio metadata.");
    if (!await track.canDecode()) throw Object.assign(new Error("This browser cannot incrementally decode this audio format."), { fallback: { duration: this.duration, rate: this.rate, channels: this.channels } });
    this.blockFrames = Math.max(1, Math.min(Math.round(this.rate / 2), Math.floor(1024 * 1024 / (this.channels * 4))));
    this.sink = new AudioSampleSink(track);
  }

  async block(index: number): Promise<Float32Array[]> {
    await this.ready;
    if (this.disposed) throw new DOMException("Audio reading cancelled", "AbortError");
    const first = index * this.blockFrames;
    const length = Math.max(1, Math.min(this.blockFrames, Math.round(this.duration * this.rate) - first));
    const start = first / this.rate, end = (first + length) / this.rate;
    if (!this.iterator || start < (this.history[0]?.timestamp ?? this.end) - 1 / this.rate || start > this.end + 0.1) {
      await this.iterator?.return(undefined);
      this.iterator = this.sink!.samples(start);
      this.history = [];
      this.end = start;
    }
    while (this.end < end - 1 / this.rate) {
      if (this.disposed) throw new DOMException("Audio reading cancelled", "AbortError");
      const next = await this.iterator.next();
      if (next.done) break;
      const sample = next.value;
      try {
        if (sample.sampleRate !== this.rate) throw new Error("Audio sample rate changed while decoding.");
        const data = Array.from({ length: this.channels }, (_, channel) => {
          const plane = new Float32Array(sample.numberOfFrames);
          sample.copyTo(plane, { planeIndex: Math.min(channel, sample.numberOfChannels - 1), format: "f32-planar" });
          return plane;
        });
        this.history.push({ timestamp: sample.timestamp, duration: sample.duration, data });
        this.end = Math.max(this.end, sample.timestamp + sample.duration);
      } finally { sample.close(); }
    }
    const output = Array.from({ length: this.channels }, () => new Float32Array(length));
    for (const chunk of this.history) {
      const offset = Math.round(chunk.timestamp * this.rate) - first;
      const from = Math.max(0, -offset), to = Math.max(0, offset);
      const count = Math.min(chunk.data[0].length - from, length - to);
      if (count > 0) for (let channel = 0; channel < this.channels; channel++) output[channel].set(chunk.data[channel].subarray(from, from + count), to);
    }
    this.history = this.history.filter(chunk => chunk.timestamp + chunk.duration >= end - 0.03);
    return output;
  }

  dispose(): void {
    this.disposed = true;
    this.input.dispose();
    void this.iterator?.return(undefined).catch(() => {});
    this.iterator = null;
    this.history = [];
  }
}

const scope = globalThis as unknown as { onmessage: ((event: MessageEvent) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void };
const readers = new Map<number, Decoder>();
scope.onmessage = async event => {
  const { id, readerId, command, url, index } = event.data;
  try {
    if (command === "close") { readers.get(readerId)?.dispose(); readers.delete(readerId); return; }
    if (command === "open") {
      const reader = new Decoder(url);
      readers.set(readerId, reader);
      await reader.ready;
      scope.postMessage({ id, value: { duration: reader.duration, rate: reader.rate, channels: reader.channels, blockFrames: reader.blockFrames } });
    } else {
      const reader = readers.get(readerId);
      if (!reader) throw new Error("Audio reader has been closed.");
      const planes = await reader.block(index);
      const buffers = planes.map(plane => plane.buffer);
      scope.postMessage({ id, value: buffers }, buffers);
    }
  } catch (error) { scope.postMessage({ id, error: error instanceof Error ? error.message : String(error), fallback: (error as { fallback?: unknown })?.fallback }); }
};
