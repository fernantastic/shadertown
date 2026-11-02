import type { ParsedFrame, parseGIF, decompressFrames } from "gifuct-js";

export function createExportGif(buffer: ArrayBuffer, codec: { parseGIF: typeof parseGIF; decompressFrames: typeof decompressFrames }) {
  const { parseGIF, decompressFrames } = codec;
  const parsed = parseGIF(buffer);
  const frames = decompressFrames(parsed, true);
  if (!frames.length) throw new Error("The GIF has no frames.");
  const surface = document.createElement("canvas");
  surface.width = parsed.lsd.width;
  surface.height = parsed.lsd.height;
  const context = surface.getContext("2d")!;
  const patch = document.createElement("canvas");
  const patchContext = patch.getContext("2d")!;
  const delays = frames.map((frame) => Math.max(20, frame.delay || 100));
  const duration = delays.reduce((sum, delay) => sum + delay, 0);
  let current = -1;
  let previous: ParsedFrame | undefined;
  let saved: ImageData | undefined;
  const draw = (index: number) => {
    if (previous?.disposalType === 2) {
      context.clearRect(previous.dims.left, previous.dims.top, previous.dims.width, previous.dims.height);
    } else if (previous?.disposalType === 3 && saved) {
      context.putImageData(saved, 0, 0);
    }
    const frame = frames[index];
    saved = frame.disposalType === 3 ? context.getImageData(0, 0, surface.width, surface.height) : undefined;
    patch.width = frame.dims.width;
    patch.height = frame.dims.height;
    const pixels = patchContext.createImageData(patch.width, patch.height);
    pixels.data.set(frame.patch);
    patchContext.putImageData(pixels, 0, 0);
    context.drawImage(patch, frame.dims.left, frame.dims.top);
    previous = frame;
  };
  return {
    frame: surface,
    update: (time: number) => {
      let elapsed = ((time * 1000) % duration + duration) % duration;
      let index = 0;
      while (index < frames.length - 1 && elapsed >= delays[index]) elapsed -= delays[index++];
      if (index === current) return false;
      if (index < current) {
        context.clearRect(0, 0, surface.width, surface.height);
        previous = undefined;
        current = -1;
      }
      for (let i = current + 1; i <= index; i++) draw(i);
      current = index;
      return true;
    },
    dispose: () => {
      surface.width = 0;
      patch.width = 0;
    },
  };
}
