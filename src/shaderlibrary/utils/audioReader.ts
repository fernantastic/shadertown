import { openAudioDecoder } from "./audioDecoder";

const cacheLimit = 16 * 1024 * 1024;
const cached = new Map<AudioBuffer, { reader: AudioReader; index: number; bytes: number }>();
let cachedBytes = 0;

export class AudioReader {
  readonly ready: Promise<void>;
  duration = 0;
  private decoder: ReturnType<typeof openAudioDecoder>;
  private channels = 1;
  private sourceRate = 48000;
  private blockFrames = 1;
  private blocks = new Map<number, AudioBuffer>();
  private pending = new Map<number, Promise<AudioBuffer>>();
  private queue: Promise<void> = Promise.resolve();
  private disposed = false;
  constructor(url: string | Blob, readonly sampleRate: number) {
    this.decoder = openAudioDecoder(url);
    this.ready = this.decoder.ready.then(metadata => {
      this.assertActive();
      this.duration = metadata.duration;
      this.channels = metadata.channels;
      this.sourceRate = metadata.rate;
      this.blockFrames = metadata.blockFrames;
    });
  }

  private assertActive(): void {
    if (this.disposed) throw new DOMException("Audio reading cancelled", "AbortError");
  }

  private forget(index: number): void {
    const buffer = this.blocks.get(index);
    if (!buffer) return;
    const entry = cached.get(buffer);
    if (entry) cachedBytes -= entry.bytes;
    cached.delete(buffer);
    this.blocks.delete(index);
  }

  private async block(index: number): Promise<AudioBuffer> {
    this.assertActive();
    const existing = this.blocks.get(index);
    if (existing) {
      const entry = cached.get(existing)!;
      cached.delete(existing);
      cached.set(existing, entry);
      return existing;
    }
    const pending = this.pending.get(index);
    if (pending) return pending;
    const previous = this.queue;
    const task = (async () => {
      await previous;
      this.assertActive();
      const data = await this.decoder.block(index);
      this.assertActive();
      const length = data[0].byteLength / 4;
      const buffer = new AudioBuffer({ sampleRate: this.sourceRate, numberOfChannels: this.channels, length });
      for (let channel = 0; channel < this.channels; channel++) buffer.getChannelData(channel).set(new Float32Array(data[channel]));
      this.assertActive();
      const bytes = length * this.channels * 4;
      this.blocks.set(index, buffer);
      cached.set(buffer, { reader: this, index, bytes });
      cachedBytes += bytes;
      while (cachedBytes > cacheLimit && cached.size > 1) {
        const entry = cached.values().next().value!;
        entry.reader.forget(entry.index);
      }
      return buffer;
    })();
    this.pending.set(index, task);
    this.queue = task.then(() => {}, () => {});
    void task.finally(() => { if (this.pending.get(index) === task) this.pending.delete(index); }).catch(() => {});
    return task;
  }

  get nativeSampleRate(): number {
    return this.sourceRate;
  }

  get cachedBytes(): number {
    return [...this.blocks.values()].reduce((sum, buffer) => sum + buffer.length * buffer.numberOfChannels * 4, 0);
  }

  async chunks(time: number, duration: number, loop: boolean, signal?: AbortSignal): Promise<AudioChunk[]> {
    await this.ready;
    this.assertActive();
    signal?.throwIfAborted();
    const frames = Math.max(0, Math.round(duration * this.sourceRate));
    const length = Math.max(1, Math.round(this.duration * this.sourceRate));
    const first = Math.round(time * this.sourceRate);
    const chunks: AudioChunk[] = [];
    let written = 0;
    while (written < frames) {
      this.assertActive();
      signal?.throwIfAborted();
      const absolute = first + written;
      const frame = loop ? ((absolute % length) + length) % length : absolute;
      if (frame < 0 || frame >= length) {
        written += frame < 0 ? Math.min(frames - written, -frame) : frames - written;
        continue;
      }
      const index = Math.floor(frame / this.blockFrames);
      const buffer = await this.block(index);
      signal?.throwIfAborted();
      const offset = frame - index * this.blockFrames;
      const count = Math.min(frames - written, buffer.length - offset);
      if (count <= 0) throw new Error("Decoded audio window is incomplete.");
      chunks.push({ buffer, offset: offset / this.sourceRate, duration: count / this.sourceRate, start: written / this.sourceRate, fadeIn: loop && frame === 0, fadeOut: loop && frame + count === length });
      written += count;
    }
    return chunks;
  }

  async read(time: number, frames: number, loop: boolean, outputRate = this.sampleRate, signal?: AbortSignal): Promise<AudioBuffer> {
    await this.ready;
    this.assertActive();
    signal?.throwIfAborted();
    let divisor = this.sourceRate, rate = outputRate;
    while (rate) { const remainder = divisor % rate; divisor = rate; rate = remainder; }
    const alignment = this.sourceRate / divisor;
    const first = Math.floor((time * this.sourceRate - 64) / alignment) * alignment;
    const count = Math.ceil((time + frames / outputRate) * this.sourceRate) + 64 - first;
    const parts = await this.chunks(first / this.sourceRate, count / this.sourceRate, loop, signal);
    const source = new AudioBuffer({ sampleRate: this.sourceRate, numberOfChannels: this.channels, length: count });
    const channels = Array.from({ length: this.channels }, (_, channel) => source.getChannelData(channel));
    for (const part of parts) {
      const from = Math.round(part.offset * this.sourceRate), to = Math.round(part.start * this.sourceRate), length = Math.round(part.duration * this.sourceRate);
      for (let channel = 0; channel < this.channels; channel++) channels[channel].set(part.buffer.getChannelData(channel).subarray(from, from + length), to);
    }
    let rendered = source;
    if (this.sourceRate !== outputRate) {
      const bytes = new ArrayBuffer(44 + count * this.channels * 4);
      const view = new DataView(bytes);
      const text = (offset: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
      text(0, "RIFF"); view.setUint32(4, bytes.byteLength - 8, true); text(8, "WAVEfmt ");
      view.setUint32(16, 16, true); view.setUint16(20, 3, true); view.setUint16(22, this.channels, true);
      view.setUint32(24, this.sourceRate, true); view.setUint32(28, this.sourceRate * this.channels * 4, true);
      view.setUint16(32, this.channels * 4, true); view.setUint16(34, 32, true); text(36, "data"); view.setUint32(40, bytes.byteLength - 44, true);
      for (let frame = 0; frame < count; frame++) for (let channel = 0; channel < this.channels; channel++) view.setFloat32(44 + (frame * this.channels + channel) * 4, channels[channel][frame], true);
      const context = new OfflineAudioContext({ sampleRate: outputRate, numberOfChannels: this.channels, length: 1 });
      rendered = await context.decodeAudioData(bytes);
    }
    this.assertActive();
    signal?.throwIfAborted();
    const result = new AudioBuffer({ sampleRate: outputRate, numberOfChannels: this.channels, length: frames });
    const offset = Math.round(time * outputRate - first * outputRate / this.sourceRate);
    for (let channel = 0; channel < this.channels; channel++) result.getChannelData(channel).set(rendered.getChannelData(channel).subarray(offset, offset + frames));
    return result;
  }

  window(time: number, loop: boolean, signal?: AbortSignal): Promise<AudioBuffer> {
    const start = (Math.floor(time * this.sampleRate) - 512) / this.sampleRate;
    return this.read(start, 1024, loop && start >= 0, this.sampleRate, signal);
  }

  dispose(): void {
    this.disposed = true;
    this.decoder.close();
    for (const index of this.blocks.keys()) this.forget(index);
    this.pending.clear();
  }
}

export interface AudioChunk {
  buffer: AudioBuffer;
  offset: number;
  duration: number;
  start: number;
  fadeIn?: boolean;
  fadeOut?: boolean;
}
