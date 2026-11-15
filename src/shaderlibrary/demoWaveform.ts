export interface DemoWaveform {
  duration: number;
  levels: Float32Array[];
}

const cache = new Map<string, Promise<DemoWaveform | null>>();

export function loadDemoWaveform(key: string, load: () => Promise<AudioBuffer | DemoWaveform | null>): Promise<DemoWaveform | null> {
  const existing = cache.get(key);
  if (existing) { cache.delete(key); cache.set(key, existing); return existing.then(waveform => waveform ?? loadDemoWaveform(key, load)); }
  const pending: Promise<DemoWaveform | null> = load().then(buffer => buffer ? "levels" in buffer ? buffer : buildDemoWaveform(buffer) : null).catch(() => null).then(waveform => {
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

export async function buildDemoWaveformFromReader(reader: { duration: number; nativeSampleRate: number; read(time: number, frames: number, loop: boolean, outputRate: number): Promise<AudioBuffer> }): Promise<DemoWaveform> {
  const rate = reader.nativeSampleRate;
  const length = Math.max(1, Math.ceil(reader.duration * rate));
  const samplesPerPeak = Math.max(1, Math.ceil(length / Math.min(32768, Math.max(1, Math.ceil(reader.duration * 256)))));
  const peaks = new Float32Array(Math.ceil(length / samplesPerPeak));
  let sliceStart = performance.now();
  for (let offset = 0; offset < length; offset += rate) {
    const buffer = await reader.read(offset / rate, Math.min(rate, length - offset), false, rate);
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
  return { duration: reader.duration, levels: waveformLevels(peaks) };
}

function peakBetween(waveform: DemoWaveform, start: number, end: number): number {
  const count = waveform.levels[0].length;
  const first = Math.max(0, Math.min(count - 1, Math.floor(start / waveform.duration * count)));
  const last = Math.max(first, Math.min(count - 1, Math.ceil(end / waveform.duration * count) - 1));
  const level = Math.min(waveform.levels.length - 1, Math.floor(Math.log2(last - first + 1)));
  const step = 2 ** level;
  let peak = 0;
  for (let index = Math.floor(first / step); index <= Math.floor(last / step); index++) peak = Math.max(peak, waveform.levels[level][index]);
  return peak;
}

export function demoWaveformPath(waveform: DemoWaveform, left: number, right: number, pixelsPerSecond: number, y: number, height: number, loop: boolean, offset = 0): string {
  if (waveform.duration <= 0 || pixelsPerSecond <= 0) return "";
  const end = loop ? right : Math.min(right, (offset + waveform.duration) * pixelsPerSecond);
  const middle = y + height / 2;
  const paths: string[] = [];
  for (let x = Math.max(offset * pixelsPerSecond, Math.floor(left / 2) * 2); x < end; x += 2) {
    const startTime = x / pixelsPerSecond - offset;
    const endTime = Math.min(x + 2, end) / pixelsPerSecond - offset;
    let peak: number;
    if (!loop) peak = peakBetween(waveform, startTime, endTime);
    else if (endTime - startTime >= waveform.duration) peak = waveform.levels[waveform.levels.length - 1][0];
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
