export class Audio {
  private _ctx: AudioContext | null = null;
  private _masterGain: GainNode | null = null;
  private _ready = false;

  get ctx(): AudioContext {
    if (!this._ctx) {
      this._ctx = new AudioContext();
      this._masterGain = this._ctx.createGain();
      this._masterGain.connect(this._ctx.destination);
      this._masterGain.gain.value = 1;
    }
    return this._ctx;
  }

  private get masterGain(): GainNode {
    void this.ctx; // Ensures initialization
    return this._masterGain!;
  }

  constructor() {
    // AudioContext is lazily initialized on first access to avoid autoplay warning
  }

  /**
   * Must be called from a user gesture handler (click/drag) before any sound plays.
   * Safe to call multiple times.
   */
  async resume(): Promise<void> {
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this._ready = true;
  }

  get ready(): boolean {
    return this._ready;
  }

  /** Master volume 0..1 */
  setVolume(value: number): void {
    this.masterGain.gain.setTargetAtTime(value, this.ctx.currentTime, 0.01);
  }

  /**
   * Play a quick sine tone burst. Good for UI feedback.
   * @param freq Hz
   * @param dur seconds
   * @param gain 0..1
   */
  beep(freq = 440, dur = 0.1, gain = 0.3): void {
    if (!this._ready) {
      return;
    }

    const osc = this.ctx.createOscillator();
    const gainNode = this.ctx.createGain();
    osc.connect(gainNode);
    gainNode.connect(this.masterGain);
    osc.frequency.value = freq;
    gainNode.gain.setValueAtTime(gain, this.ctx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(
      0.001,
      this.ctx.currentTime + dur,
    );
    osc.start(this.ctx.currentTime);
    osc.stop(this.ctx.currentTime + dur + 0.05);
  }

  /**
   * Load and decode an audio file from a URL or import.
   * Returns an AudioBuffer you can play repeatedly with playBuffer().
   */
  async load(url: string): Promise<AudioBuffer> {
    const res = await fetch(url);
    const arr = await res.arrayBuffer();
    return this.ctx.decodeAudioData(arr);
  }

  /**
   * Play a decoded AudioBuffer once.
   * @param buffer from load()
   * @param gain 0..1
   */
  playBuffer(buffer: AudioBuffer, gain = 1): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource();
    const gainNode = this.ctx.createGain();
    src.buffer = buffer;
    src.connect(gainNode);
    gainNode.connect(this.masterGain);
    gainNode.gain.value = gain;
    src.start(this.ctx.currentTime);
    return src;
  }

  destroy(): void {
    if (this._ctx) {
      void this._ctx.close();
    }
  }
}
