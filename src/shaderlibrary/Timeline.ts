/**
 * A simple playback timeline with a duration, current position, and pause state.
 *
 * Each experiment gets one via `this.timeline`. The main loop automatically
 * advances it each frame. Experiments can query `this.timeline.currentTime`
 * to drive time-based visuals, scrub to a position, or toggle playback.
 */
export class Timeline {
  /** Total duration in seconds (default 10). */
  duration: number = 10;

  /** Current playback position in seconds. */
  currentTime: number = 0;

  /** Whether the timeline is paused. */
  paused: boolean = false;

  private _onSeek: Array<(time: number) => void> = [];
  private _onTimeChange: Array<(time: number) => void> = [];

  /** Register a callback fired whenever currentTime changes (via update or seek). */
  onTimeChange(cb: (time: number) => void): void {
    this._onTimeChange.push(cb);
  }

  onSeek(cb: (time: number) => void): void {
    this._onSeek.push(cb);
  }

  /**
   * Advance the timeline by `delta` seconds (typically called from the main loop).
   * No-op when paused. Loops back to 0 when reaching duration.
   */
  update(delta: number): void {
    if (this.paused || delta <= 0) return;
    this.currentTime += delta;
    if (this.currentTime >= this.duration) {
      this.currentTime = 0; // loop
    }
    this._notify();
  }

  /** Seek to an absolute time (clamped to [0, duration]). */
  seek(time: number): void {
    this.currentTime = time * this.duration;
    this._notify();
    for (const cb of this._onSeek) {
      cb(this.currentTime);
    }
  }

  syncWithAJS(time: number, duration: number, paused: boolean): void {
    this.currentTime = time;
    this.duration = duration;
    this.paused = paused;
    this._notify();
  }

  /** Toggle between paused and playing. */
  togglePause(): void {
    this.paused = !this.paused;
  }

  private _notify(): void {
    for (const cb of this._onTimeChange) {
      cb(this.currentTime);
    }
  }
}
