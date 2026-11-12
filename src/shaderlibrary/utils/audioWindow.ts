export function createAudioWindow() {
  const SIZE = 1024;
  const reversed = new Uint16Array(SIZE);
  const windowCoefficients = new Float64Array(SIZE);
  const cosine = new Float64Array(SIZE / 2);
  const sine = new Float64Array(SIZE / 2);

  for (let i = 0; i < SIZE; i++) {
    let value = i;
    let reverse = 0;
    for (let bit = 0; bit < 10; bit++) {
      reverse = (reverse << 1) | (value & 1);
      value >>= 1;
    }
    reversed[i] = reverse;
    windowCoefficients[i] = 0.42 - 0.5 * Math.cos(2 * Math.PI * i / SIZE) + 0.08 * Math.cos(4 * Math.PI * i / SIZE);
  }
  for (let i = 0; i < SIZE / 2; i++) {
    cosine[i] = Math.cos(-2 * Math.PI * i / SIZE);
    sine[i] = Math.sin(-2 * Math.PI * i / SIZE);
  }

  class AudioWindow {
    private channels: Float32Array[];
    private real = new Float64Array(SIZE);
    private imaginary = new Float64Array(SIZE);

    constructor(private buffer: AudioBuffer) {
      this.channels = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
    }

    sample(time: number, loop: boolean, waveform: Float32Array, frequency: Uint8Array, magnitudes: Float32Array, minDecibels: number, maxDecibels: number): void {
      const start = Math.floor(time * this.buffer.sampleRate) - SIZE / 2;
      const length = this.buffer.length;
      this.imaginary.fill(0);
      for (let i = 0; i < SIZE; i++) {
        let index = start + i;
        if (loop && length > 0) index = ((index % length) + length) % length;
        let sample = 0;
        if (index >= 0 && index < length) {
          for (const channel of this.channels) sample += channel[index];
          sample /= this.channels.length;
        }
        waveform[i] = sample;
        this.real[reversed[i]] = sample * windowCoefficients[i];
      }
      for (let size = 2; size <= SIZE; size *= 2) {
        const half = size / 2;
        const stride = SIZE / size;
        for (let block = 0; block < SIZE; block += size) {
          for (let i = 0; i < half; i++) {
            const a = block + i;
            const b = a + half;
            const twiddle = i * stride;
            const real = this.real[b] * cosine[twiddle] - this.imaginary[b] * sine[twiddle];
            const imaginary = this.real[b] * sine[twiddle] + this.imaginary[b] * cosine[twiddle];
            this.real[b] = this.real[a] - real;
            this.imaginary[b] = this.imaginary[a] - imaginary;
            this.real[a] += real;
            this.imaginary[a] += imaginary;
          }
        }
      }
      for (let i = 0; i < SIZE / 2; i++) {
        const amplitude = Math.hypot(this.real[i], this.imaginary[i]) / SIZE;
        const decibels = amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
        magnitudes[i] = decibels;
        frequency[i] = Math.floor(Math.max(0, Math.min(255, 255 * (decibels - minDecibels) / (maxDecibels - minDecibels))));
      }
    }
  }
  return AudioWindow;
}

export const AudioWindow = createAudioWindow();
export type AudioWindow = InstanceType<typeof AudioWindow>;
