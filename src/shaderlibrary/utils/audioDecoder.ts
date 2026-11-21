import { audioSourceUrl, demoAudioSourceUrl } from "./audioSourceUrl";
import source from "virtual:audio-decoder-worker";

let workerUrl: string | null = null;
let nextReader = 0;
let nextRequest = 0;
const pool: DecoderWorker[] = [];
const fallbackFileLimit = 16 * 1024 * 1024;
const fallbackBufferLimit = 64 * 1024 * 1024;
const fallbackTotalLimit = 128 * 1024 * 1024;
let fallbackBytes = 0;

interface AudioDecoderMetadata {
  duration: number;
  rate: number;
  channels: number;
  blockFrames: number;
}

class DecoderWorker {
  readonly worker: Worker;
  references = 0;
  private requests = new Map<number, { readerId: number; resolve(value: unknown): void; reject(error: Error): void }>();

  constructor() {
    workerUrl ??= URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    this.worker = new Worker(workerUrl);
    this.worker.onmessage = event => {
      const request = this.requests.get(event.data.id);
      if (!request) return;
      this.requests.delete(event.data.id);
      if (event.data.error) request.reject(Object.assign(new Error(event.data.error), { fallback: event.data.fallback }));
      else request.resolve(event.data.value);
    };
    this.worker.onerror = event => {
      for (const request of this.requests.values()) request.reject(new Error(event.message || "Audio decoder worker failed."));
      this.requests.clear();
    };
  }

  request<T>(readerId: number, command: string, data: Record<string, unknown> = {}): Promise<T> {
    const id = ++nextRequest;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { readerId, resolve: value => resolve(value as T), reject });
      this.worker.postMessage({ id, readerId, command, ...data });
    });
  }

  close(readerId: number): void {
    this.worker.postMessage({ readerId, command: "close" });
    for (const [id, request] of this.requests) if (request.readerId === readerId) {
      request.reject(new DOMException("Audio reading cancelled", "AbortError"));
      this.requests.delete(id);
    }
    if (--this.references === 0) {
      this.worker.terminate();
      pool.splice(pool.indexOf(this), 1);
      if (!pool.length && workerUrl) { URL.revokeObjectURL(workerUrl); workerUrl = null; }
    }
  }
}

function openIncrementalAudioDecoder(url: string | Blob) {
  let worker: DecoderWorker;
  if (pool.length < 2) { worker = new DecoderWorker(); pool.push(worker); }
  else worker = pool.reduce((least, candidate) => candidate.references < least.references ? candidate : least);
  worker.references++;
  const readerId = ++nextReader;
  let closed = false;
  return {
    ready: worker.request<AudioDecoderMetadata>(readerId, "open", { url: typeof url === "string" ? audioSourceUrl(url) : url }),
    block: (index: number) => closed ? Promise.reject(new DOMException("Audio reading cancelled", "AbortError")) : worker.request<ArrayBuffer[]>(readerId, "block", { index }),
    close: () => { if (!closed) { closed = true; worker.close(readerId); } },
  };
}

export function openAudioDecoder(url: string | Blob) {
  let source = url;
  let incremental = openIncrementalAudioDecoder(source);
  const controller = new AbortController();
  let closed = false;
  let loading = false;
  let reserved = 0;
  let buffer: AudioBuffer | null = null;
  let blockFrames = 1;
  const release = () => { fallbackBytes -= reserved; reserved = 0; buffer = null; };
  const ready = incremental.ready.catch(error => {
    if (closed || error.fallback || typeof source !== "string") throw error;
    const proxy = demoAudioSourceUrl(source);
    if (proxy === new URL(audioSourceUrl(source), location.href).href) throw error;
    incremental.close();
    source = proxy;
    incremental = openIncrementalAudioDecoder(source);
    return incremental.ready;
  }).catch(async (error: Error & { fallback?: Omit<AudioDecoderMetadata, "blockFrames"> }) => {
    const metadata = error.fallback;
    if (closed || !metadata) throw error;
    incremental.close();
    const bytes = Math.ceil(metadata.duration * 48000 + 48000) * metadata.channels * 4;
    if (!Number.isFinite(bytes) || bytes <= 0 || bytes > fallbackBufferLimit || fallbackBytes + bytes > fallbackTotalLimit) throw new Error("This browser needs Web Audio fallback for this format, but the decoded audio exceeds the fallback memory limit. Use a shorter file or another browser.");
    reserved = bytes;
    fallbackBytes += reserved;
    loading = true;
    try {
      let encoded: ArrayBuffer;
      if (typeof source !== "string") {
        if (source.size > fallbackFileLimit) throw new Error("Web Audio fallback is limited to 16 MB audio files.");
        encoded = await source.arrayBuffer();
      } else {
        const response = await fetch(audioSourceUrl(source), { signal: controller.signal });
        if (!response.ok) throw new Error(`Audio source returned ${response.status}.`);
        if (Number(response.headers.get("content-length")) > fallbackFileLimit) {
          await response.body?.cancel();
          throw new Error("Web Audio fallback is limited to 16 MB audio files.");
        }
        if (!response.body) throw new Error("Audio source returned no data.");
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let length = 0;
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            length += chunk.value.byteLength;
            if (length > fallbackFileLimit) {
              await reader.cancel();
              throw new Error("Web Audio fallback is limited to 16 MB audio files.");
            }
            chunks.push(chunk.value);
          }
        } finally { reader.releaseLock(); }
        const data = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
        encoded = data.buffer;
      }
      controller.signal.throwIfAborted();
      const context = new OfflineAudioContext({ sampleRate: 48000, numberOfChannels: metadata.channels, length: 1 });
      const decoded = await context.decodeAudioData(encoded);
      controller.signal.throwIfAborted();
      if (decoded.length * decoded.numberOfChannels * 4 > reserved) throw new Error("Decoded audio exceeds the Web Audio fallback memory limit.");
      buffer = decoded;
      blockFrames = Math.max(1, Math.min(Math.round(decoded.sampleRate / 2), Math.floor(1024 * 1024 / (decoded.numberOfChannels * 4))));
      return { duration: decoded.duration, rate: decoded.sampleRate, channels: decoded.numberOfChannels, blockFrames };
    } catch (cause) {
      release();
      throw cause;
    } finally {
      loading = false;
      if (closed) release();
    }
  });
  return {
    ready,
    async block(index: number): Promise<ArrayBuffer[]> {
      await ready;
      controller.signal.throwIfAborted();
      if (!buffer) return incremental.block(index);
      const start = index * blockFrames;
      return Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer!.getChannelData(channel).slice(start, start + blockFrames).buffer);
    },
    close() {
      if (closed) return;
      closed = true;
      controller.abort();
      incremental.close();
      if (!loading) release();
    },
  };
}
