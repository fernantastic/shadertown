import { audioSourceUrl } from "./audioSourceUrl";
import source from "virtual:audio-decoder-worker";

let workerUrl: string | null = null;
let nextReader = 0;
let nextRequest = 0;
const pool: DecoderWorker[] = [];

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
      if (event.data.error) request.reject(new Error(event.data.error));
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

export function openAudioDecoder(url: string | Blob) {
  let worker: DecoderWorker;
  if (pool.length < 2) { worker = new DecoderWorker(); pool.push(worker); }
  else worker = pool.reduce((least, candidate) => candidate.references < least.references ? candidate : least);
  worker.references++;
  const readerId = ++nextReader;
  let closed = false;
  return {
    ready: worker.request<{ duration: number; rate: number; channels: number; blockFrames: number }>(readerId, "open", { url: typeof url === "string" ? audioSourceUrl(url) : url }),
    block: (index: number) => closed ? Promise.reject(new DOMException("Audio reading cancelled", "AbortError")) : worker.request<ArrayBuffer[]>(readerId, "block", { index }),
    close: () => { if (!closed) { closed = true; worker.close(readerId); } },
  };
}
