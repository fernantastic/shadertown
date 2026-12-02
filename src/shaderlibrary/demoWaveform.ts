import site from "../../site.config.json" with { type: "json" };
export interface DemoWaveform {
  duration: number;
  levels: Float32Array[];
}

export interface ChunkedDemoWaveform {
  duration: number;
  chunks: ReadonlyMap<number, DemoWaveform>;
}

export const WAVEFORM_CHUNK_SECONDS = 8;
const cache = new Map<string, Promise<DemoWaveform | null>>();
const diskLimit = 256;
let database: Promise<IDBDatabase | null> | undefined;

function waveformDatabase(): Promise<IDBDatabase | null> {
  return database ??= new Promise<IDBDatabase | null>(resolve => {
    const request = indexedDB.open(`${site.slug}-demo-waveforms`, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("peaks").createIndex("used", "used");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); database = undefined; };
      resolve(db);
    };
    request.onerror = request.onblocked = () => resolve(null);
  }).catch(() => null);
}

async function storedWaveform(key: string): Promise<DemoWaveform | null> {
  const db = await waveformDatabase();
  if (!db) return null;
  return new Promise<DemoWaveform | null>(resolve => {
    const transaction = db.transaction("peaks", "readwrite");
    const store = transaction.objectStore("peaks");
    const request = store.get(key);
    request.onsuccess = () => {
      const record = request.result as { waveform: DemoWaveform; used: number } | undefined;
      if (record) store.put({ waveform: record.waveform, used: Date.now() }, key);
      resolve(record?.waveform ?? null);
    };
    transaction.onabort = () => resolve(null);
  }).catch(() => null);
}

async function saveWaveform(key: string, waveform: DemoWaveform, current: () => boolean): Promise<void> {
  const db = await waveformDatabase();
  if (!db || !current()) return;
  await new Promise<void>(resolve => {
    const transaction = db.transaction("peaks", "readwrite");
    transaction.oncomplete = transaction.onabort = () => resolve();
    const store = transaction.objectStore("peaks");
    store.put({ waveform, used: Date.now() }, key);
    const keys = store.index("used").getAllKeys();
    keys.onsuccess = () => {
      for (const old of keys.result.slice(0, Math.max(0, keys.result.length - diskLimit))) store.delete(old);
    };
  });
}

export function invalidateDemoWaveform(key: string, persist: boolean): void {
  const prefix = `${key}\u0000`;
  cache.delete(key);
  for (const cached of cache.keys()) if (cached.startsWith(prefix)) cache.delete(cached);
  if (persist) void waveformDatabase().then(db => {
    if (!db) return;
    const store = db.transaction("peaks", "readwrite").objectStore("peaks");
    store.delete(key);
    store.delete(IDBKeyRange.bound(prefix, `${key}\u0001`, false, true));
  }).catch(() => {});
}

export function waveformChunkIndexes(start: number, end: number, duration: number, loop: boolean): number[] {
  if (!Number.isFinite(duration) || duration <= 0 || end <= start) return [];
  const indexes = new Set<number>();
  const add = (from: number, to: number) => {
    for (let index = Math.floor(from / WAVEFORM_CHUNK_SECONDS); index < Math.ceil(to / WAVEFORM_CHUNK_SECONDS); index++) indexes.add(index);
  };
  if (!loop) {
    if (start < duration) add(start, Math.min(duration, end));
  } else if (end - start >= duration) {
    add(0, duration);
  } else {
    const from = start % duration;
    const to = from + end - start;
    add(from, Math.min(duration, to));
    if (to > duration) add(0, to - duration);
  }
  return [...indexes];
}

export function loadDemoWaveform(key: string, load: () => Promise<AudioBuffer | DemoWaveform | null>, persist = false): Promise<DemoWaveform | null> {
  const existing = cache.get(key);
  if (existing) { cache.delete(key); cache.set(key, existing); return existing.then(waveform => waveform ?? loadDemoWaveform(key, load, persist)); }
  const pending: Promise<DemoWaveform | null> = (async () => {
    const stored = persist ? await storedWaveform(key) : null;
    if (stored) return stored;
    const buffer = await load();
    if (!buffer) return null;
    const waveform = "levels" in buffer ? buffer : await buildDemoWaveform(buffer);
    if (persist) await saveWaveform(key, waveform, () => cache.get(key) === pending).catch(() => {});
    return waveform;
  })().catch(() => null).then(waveform => {
    if (!waveform && cache.get(key) === pending) cache.delete(key);
    return waveform;
  });
  cache.set(key, pending);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return pending;
}

export async function buildDemoWaveform(buffer: Pick<AudioBuffer, "duration" | "length" | "numberOfChannels" | "getChannelData">): Promise<DemoWaveform> {
  const samplesPerPeak = Math.max(1, Math.ceil(buffer.length / Math.min(32768, Math.max(1, Math.ceil(buffer.duration * 256)))));
  const peaks = new Float32Array(Math.max(1, Math.ceil(buffer.length / samplesPerPeak)));
  const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  await yieldTask();
  let sliceStart = performance.now();
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let start = 0; start < samples.length; start += 16384) {
      const end = Math.min(samples.length, start + 16384);
      for (let index = start; index < end; index++) {
        const bin = Math.floor(index / samplesPerPeak);
        const value = Math.abs(samples[index]);
        if (Number.isFinite(value) && value > peaks[bin]) peaks[bin] = Math.min(1, value);
      }
      if (performance.now() - sliceStart >= 4) { await yieldTask(); sliceStart = performance.now(); }
    }
  }
  return { duration: buffer.duration, levels: waveformLevels(peaks) };
}

function waveformLevels(peaks: Float32Array): Float32Array[] {
  const levels = [peaks];
  while (levels[levels.length - 1].length > 1) {
    const previous = levels[levels.length - 1];
    const next = new Float32Array(Math.ceil(previous.length / 2));
    for (let index = 0; index < next.length; index++) next[index] = Math.max(previous[index * 2], previous[index * 2 + 1] ?? 0);
    levels.push(next);
  }
  return levels;
}

export async function buildDemoWaveformFromReader(reader: { duration: number; nativeSampleRate: number; read(time: number, frames: number, loop: boolean, outputRate: number): Promise<AudioBuffer> }, startTime = 0, endTime = reader.duration): Promise<DemoWaveform> {
  const rate = reader.nativeSampleRate;
  const duration = endTime - startTime;
  const length = Math.max(1, Math.ceil(duration * rate));
  const samplesPerPeak = Math.max(1, Math.ceil(length / Math.min(32768, Math.max(1, Math.ceil(duration * 256)))));
  const peaks = new Float32Array(Math.ceil(length / samplesPerPeak));
  let sliceStart = performance.now();
  for (let offset = 0; offset < length; offset += rate) {
    const buffer = await reader.read(startTime + offset / rate, Math.min(rate, length - offset), false, rate);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let start = 0; start < samples.length; start += 16384) {
        for (let index = start; index < Math.min(samples.length, start + 16384); index++) {
          const bin = Math.floor((offset + index) / samplesPerPeak);
          const value = Math.abs(samples[index]);
          if (Number.isFinite(value) && value > peaks[bin]) peaks[bin] = Math.min(1, value);
        }
        if (performance.now() - sliceStart >= 4) { await new Promise<void>(resolve => setTimeout(resolve, 0)); sliceStart = performance.now(); }
      }
    }
  }
  return { duration, levels: waveformLevels(peaks) };
}

function peakBetween(waveform: DemoWaveform | ChunkedDemoWaveform, start: number, end: number): number {
  if ("chunks" in waveform) {
    let peak = 0;
    for (let index = Math.floor(start / WAVEFORM_CHUNK_SECONDS); index < Math.ceil(end / WAVEFORM_CHUNK_SECONDS); index++) {
      const chunk = waveform.chunks.get(index);
      if (!chunk) continue;
      const from = index * WAVEFORM_CHUNK_SECONDS;
      peak = Math.max(peak, peakBetween(chunk, Math.max(0, start - from), Math.min(chunk.duration, end - from)));
    }
    return peak;
  }
  const count = waveform.levels[0].length;
  const first = Math.max(0, Math.min(count - 1, Math.floor(start / waveform.duration * count)));
  const last = Math.max(first, Math.min(count - 1, Math.ceil(end / waveform.duration * count) - 1));
  const level = Math.min(waveform.levels.length - 1, Math.floor(Math.log2(last - first + 1)));
  const step = 2 ** level;
  let peak = 0;
  for (let index = Math.floor(first / step); index <= Math.floor(last / step); index++) peak = Math.max(peak, waveform.levels[level][index]);
  return peak;
}

export function demoWaveformPath(waveform: DemoWaveform | ChunkedDemoWaveform, left: number, right: number, pixelsPerSecond: number, y: number, height: number, loop: boolean, offset = 0): string {
  if (waveform.duration <= 0 || pixelsPerSecond <= 0) return "";
  const end = loop ? right : Math.min(right, (offset + waveform.duration) * pixelsPerSecond);
  const middle = y + height / 2;
  const paths: string[] = [];
  for (let x = Math.max(offset * pixelsPerSecond, Math.floor(left / 2) * 2); x < end; x += 2) {
    const startTime = x / pixelsPerSecond - offset;
    const endTime = Math.min(x + 2, end) / pixelsPerSecond - offset;
    let peak: number;
    if (!loop) peak = peakBetween(waveform, startTime, endTime);
    else if (endTime - startTime >= waveform.duration) peak = peakBetween(waveform, 0, waveform.duration);
    else {
      const start = startTime % waveform.duration;
      const finish = endTime % waveform.duration;
      peak = finish < start || finish === 0 ? Math.max(peakBetween(waveform, start, waveform.duration), finish > 0 ? peakBetween(waveform, 0, finish) : 0) : peakBetween(waveform, start, finish);
    }
    const amplitude = peak * height * 0.45;
    if (amplitude <= 0) continue;
    paths.push(`M${x.toFixed(1)},${(middle - amplitude).toFixed(2)}h${Math.min(2, end - x).toFixed(1)}v${(amplitude * 2).toFixed(2)}h-${Math.min(2, end - x).toFixed(1)}Z`);
  }
  return paths.join("");
}
