import type { ShaderCanvas } from "./ShaderCanvas";

export class SketchRenderSession {
  constructor(readonly canvas: ShaderCanvas) {}

  prepare(signal: AbortSignal, progress: (fraction: number) => void): Promise<void> {
    return this.canvas.prepareResources(signal, progress);
  }

  async seek(time: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    await this.canvas.prepareUrlMedia(time);
    signal?.throwIfAborted();
  }

  renderAt(time: number): void {
    this.canvas.time = time;
    this.canvas.render();
  }

  dispose(): void {
    this.canvas.dispose();
  }
}
