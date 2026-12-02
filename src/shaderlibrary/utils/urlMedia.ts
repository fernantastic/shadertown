import { isNativeShareToken } from "../../publicLinks";
import type { ParsedFrame } from "gifuct-js";

export interface UrlMedia {
  frame: HTMLImageElement | HTMLVideoElement | HTMLCanvasElement;
  update(time: number, playing?: boolean): boolean;
  seek?(time: number): Promise<void>;
  resume?(): void;
  pause?(): void;
  dispose(): void;
}

const previewFrames = new WeakMap<HTMLCanvasElement, HTMLImageElement | HTMLVideoElement | HTMLCanvasElement>();

export function syncUrlMediaPreview(uniformName: string, frame: UrlMedia["frame"], changed: boolean): void {
  const preview = document.querySelector<HTMLCanvasElement>(`canvas[data-url-texture-preview-uniform="${CSS.escape(uniformName)}"]`);
  if (!preview) return;
  const width = Math.max(1, Math.min(256, Math.round(preview.clientWidth * devicePixelRatio)));
  const height = Math.max(1, Math.min(256, Math.round(preview.clientHeight * devicePixelRatio)));
  const resized = preview.width !== width || preview.height !== height;
  if (!changed && !resized && previewFrames.get(preview) === frame) return;
  if (resized) {
    preview.width = width;
    preview.height = height;
  }
  const sourceWidth = frame instanceof HTMLImageElement ? frame.naturalWidth : frame instanceof HTMLVideoElement ? frame.videoWidth : frame.width;
  const sourceHeight = frame instanceof HTMLImageElement ? frame.naturalHeight : frame instanceof HTMLVideoElement ? frame.videoHeight : frame.height;
  if (!sourceWidth || !sourceHeight) return;
  const context = preview.getContext("2d");
  if (!context) return;
  const scale = Math.max(width / sourceWidth, height / sourceHeight);
  const cropWidth = width / scale;
  const cropHeight = height / scale;
  context.clearRect(0, 0, width, height);
  try {
    context.drawImage(frame, (sourceWidth - cropWidth) / 2, (sourceHeight - cropHeight) / 2, cropWidth, cropHeight, 0, 0, width, height);
    previewFrames.set(preview, frame);
  } catch { }
}

const byteCache = new Map<string, Promise<{ type: string; buffer: ArrayBuffer }>>();
const byteSizes = new Map<string, number>();

function dropBytes(url: string): void {
  byteCache.delete(url);
  byteSizes.delete(url);
}

async function mediaBytes(url: string, refresh: boolean): Promise<{ type: string; buffer: ArrayBuffer }> {
  if (refresh) dropBytes(url);
  const cached = byteCache.get(url);
  if (cached) return cached;
  const pending = (async () => {
    const remote = /^https?:$/i.test(new URL(url, location.href).protocol) && new URL(url, location.href).origin !== location.origin;
    let response: Response | undefined;
    if (remote) {
      const token = new URLSearchParams(location.search).get("public");
      const kind = location.pathname.startsWith("/demo/") ? "demo" : "sketch";
      const scope = token && (token.startsWith("render.") || isNativeShareToken(token)) ? `&${kind}=${encodeURIComponent(token)}` : "";
      const proxyUrl = `/api/texture-source?url=${encodeURIComponent(url)}${scope}${refresh ? "&refresh=1" : ""}`;
      try {
        response = await fetch(proxyUrl, { cache: refresh ? "no-cache" : "default" });
      } catch { }
    }
    if (!response?.ok) {
      try {
        response = await fetch(url, { mode: "cors", cache: refresh ? "no-cache" : "default" });
      } catch (error) {
        if (!response) throw error;
      }
    }
    if (!response?.ok) throw new Error(`Media request failed: ${response?.status ?? "network error"}`);
    return {
      type: response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "",
      buffer: await response.arrayBuffer(),
    };
  })();
  byteCache.set(url, pending);
  while (byteCache.size > 8) dropBytes(byteCache.keys().next().value!);
  try {
    const result = await pending;
    if (byteCache.get(url) === pending) {
      if (result.buffer.byteLength > 16 * 1024 * 1024) dropBytes(url);
      else byteSizes.set(url, result.buffer.byteLength);
      while ([...byteSizes.values()].reduce((sum, size) => sum + size, 0) > 48 * 1024 * 1024) {
        dropBytes(byteSizes.keys().next().value!);
      }
    }
    return result;
  } catch (error) {
    if (byteCache.get(url) === pending) dropBytes(url);
    throw error;
  }
}

function canvas(width: number, height: number): HTMLCanvasElement {
  const result = document.createElement("canvas");
  result.width = width;
  result.height = height;
  return result;
}

function image(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const result = new Image();
    result.crossOrigin = "anonymous";
    result.onload = () => resolve(result);
    result.onerror = () => reject(new Error("The image could not be loaded."));
    result.src = url;
  });
}

function video(url: string, objectUrl?: string, signal?: AbortSignal): Promise<UrlMedia> {
  return new Promise((resolve, reject) => {
    const element = document.createElement("video");
    element.crossOrigin = "anonymous";
    element.muted = true;
    element.loop = true;
    element.playsInline = true;
    element.preload = "auto";
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(loadTimeout);
      signal?.removeEventListener("abort", abort);
      element.pause();
      element.removeAttribute("src");
      element.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      reject(error);
    };
    const abort = () => {
      fail(new DOMException("Media load cancelled.", "AbortError"));
    };
    const loadTimeout = setTimeout(() => fail(new Error("The video did not become ready.")), 15000);
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    element.onloadeddata = () => {
      if (settled) return;
      settled = true;
      clearTimeout(loadTimeout);
      signal?.removeEventListener("abort", abort);
      void element.play().catch(() => undefined);
      let lastTime = -1;
      resolve({
        frame: element,
        update: (time, playing) => {
          if (element.error) throw new Error("The video could not be decoded.");
          if (playing !== undefined) {
            if (!element.seeking && Number.isFinite(element.duration) && element.duration > 0) {
              const target = time % element.duration;
              if (Math.abs(element.currentTime - target) > (playing ? 0.1 : 0.01)) element.currentTime = target;
            }
            if (playing && element.paused) void element.play().catch(() => undefined);
            else if (!playing && !element.paused) element.pause();
          }
          if (element.readyState < 2 || element.currentTime === lastTime) return false;
          lastTime = element.currentTime;
          return true;
        },
        seek: async (time: number) => {
          element.pause();
          if (!Number.isFinite(element.duration) || element.duration <= 0) return;
          const target = ((time % element.duration) + element.duration) % element.duration;
          if (Math.abs(element.currentTime - target) < 0.002) return;
          await new Promise<void>((resolveSeek, rejectSeek) => {
            const finish = (error?: Error) => {
              clearTimeout(seekTimeout);
              element.removeEventListener("seeked", onSeeked);
              element.removeEventListener("error", onError);
              if (error) rejectSeek(error);
              else resolveSeek();
            };
            const onSeeked = () => finish();
            const onError = () => finish(new Error("Video seek failed."));
            const seekTimeout = setTimeout(() => finish(new Error("Video seek timed out.")), 5000);
            element.addEventListener("seeked", onSeeked, { once: true });
            element.addEventListener("error", onError, { once: true });
            try { element.currentTime = target; } catch (error) { finish(error as Error); }
          });
          lastTime = -1;
        },
        resume: () => { void element.play().catch(() => undefined); },
        pause: () => element.pause(),
        dispose: () => {
          element.pause();
          element.removeAttribute("src");
          element.load();
          if (objectUrl) URL.revokeObjectURL(objectUrl);
        },
      });
    };
    element.onerror = () => {
      fail(new Error("The video could not be loaded."));
    };
    element.src = url;
    element.load();
  });
}

function gif(buffer: ArrayBuffer): Promise<UrlMedia> {
  return import("gifuct-js").then(({ parseGIF, decompressFrames }) => {
    const parsed = parseGIF(buffer);
    const frames = decompressFrames(parsed, true);
    if (!frames.length) throw new Error("The GIF has no frames.");
    const surface = canvas(parsed.lsd.width, parsed.lsd.height);
    const context = surface.getContext("2d")!;
    const patch = canvas(1, 1);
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
  });
}

async function apng(buffer: ArrayBuffer): Promise<UrlMedia> {
  const imported = await import("apng-js");
  const parseAPNG = typeof imported.default === "function"
    ? imported.default
    : (imported.default as unknown as { default: typeof imported.default }).default;
  const animation = parseAPNG(buffer);
  if (animation instanceof Error) throw animation;
  const surface = canvas(animation.width, animation.height);
  const player = await animation.getPlayer(surface.getContext("2d")!, false);
  const delays = animation.frames.map((frame) => Math.max(20, frame.delay));
  const duration = delays.reduce((sum, delay) => sum + delay, 0);
  let current = -1;
  return {
    frame: surface,
    update: (time: number) => {
      let elapsed = ((time * 1000) % duration + duration) % duration;
      let index = 0;
      while (index < delays.length - 1 && elapsed >= delays[index]) elapsed -= delays[index++];
      if (current === index) return false;
      if (index < current) {
        player.stop();
        current = -1;
      }
      for (let i = current + 1; i <= index; i++) player.renderNextFrame();
      current = index;
      return true;
    },
    dispose: () => {
      player.stop();
      surface.width = 0;
    },
  };
}

async function decodedImage(buffer: ArrayBuffer, type: string): Promise<UrlMedia | null> {
  const Constructor = (globalThis as typeof globalThis & { ImageDecoder?: new (options: { data: ArrayBuffer; type: string }) => any }).ImageDecoder;
  if (!Constructor) return null;
  const decoder = new Constructor({ data: buffer, type });
  try {
    await decoder.tracks.ready;
    const track = decoder.tracks.selectedTrack;
    if (!track || track.frameCount < 2) {
      decoder.close();
      return null;
    }
    const first = await decoder.decode({ frameIndex: 0 });
    const surface = canvas(first.image.displayWidth, first.image.displayHeight);
    const context = surface.getContext("2d")!;
    context.drawImage(first.image, 0, 0);
    const durations = [Math.max(20, (first.image.duration ?? 100000) / 1000)];
    first.image.close();
    for (let i = 1; i < track.frameCount; i++) {
      const frame = await decoder.decode({ frameIndex: i });
      durations.push(Math.max(20, (frame.image.duration ?? 100000) / 1000));
      frame.image.close();
    }
    const total = durations.reduce((sum, duration) => sum + duration, 0);
    const frameAt = (time: number) => {
      let elapsed = ((time * 1000) % total + total) % total;
      let index = 0;
      while (index < durations.length - 1 && elapsed >= durations[index]) elapsed -= durations[index++];
      return index;
    };
    let current = 0;
    let changed = false;
    let disposed = false;
    let pending: Promise<void> | null = null;
    const draw = async (index: number) => {
      const result = await decoder.decode({ frameIndex: index });
      if (!disposed) {
        context.clearRect(0, 0, surface.width, surface.height);
        context.drawImage(result.image, 0, 0);
        current = index;
        changed = true;
      }
      result.image.close();
    };
    return {
      frame: surface,
      update: (time: number) => {
        const index = frameAt(time);
        if (index !== current && !pending) {
          pending = draw(index).catch(() => undefined).finally(() => { pending = null; });
        }
        const result = changed;
        changed = false;
        return result;
      },
      seek: async (time: number) => {
        if (pending) await pending;
        const index = frameAt(time);
        if (index !== current) await draw(index);
      },
      dispose: () => {
        disposed = true;
        decoder.close();
        surface.width = 0;
      },
    };
  } catch (error) {
    decoder.close();
    throw error;
  }
}

async function webp(buffer: ArrayBuffer): Promise<UrlMedia> {
  const [{ default: Module }, { default: wasmUrl }] = await Promise.all([
    import("wasm-webp/dist/esm/webp-wasm.js"),
    import("wasm-webp/dist/esm/webp-wasm.wasm?url"),
  ]);
  const decoder = await Module({ locateFile: () => wasmUrl });
  const frames = decoder.decodeAnimation(new Uint8Array(buffer), true) as Array<{ width: number; height: number; duration: number; data: Uint8Array }> | null;
  if (!frames?.length) throw new Error("The WebP animation could not be decoded.");
  const surface = canvas(frames[0].width, frames[0].height);
  const context = surface.getContext("2d")!;
  const delays = frames.map((frame) => Math.max(20, frame.duration));
  const duration = delays.reduce((sum, delay) => sum + delay, 0);
  let current = -1;
  return {
    frame: surface,
    update: (time: number) => {
      let elapsed = ((time * 1000) % duration + duration) % duration;
      let index = 0;
      while (index < frames.length - 1 && elapsed >= delays[index]) elapsed -= delays[index++];
      if (index === current) return false;
      const frame = frames[index];
      const pixels = context.createImageData(frame.width, frame.height);
      pixels.data.set(frame.data);
      context.putImageData(pixels, 0, 0);
      current = index;
      return true;
    },
    dispose: () => {
      surface.width = 0;
      frames.length = 0;
    },
  };
}

export async function loadUrlMedia(url: string, refresh = false, signal?: AbortSignal): Promise<UrlMedia> {
  const path = new URL(url, location.href).pathname.toLowerCase();
  const videoPath = /\.(mp4|m4v|webm|mov|ogv|ogg)$/i.test(path);
  if (videoPath && !refresh && new URL(url, location.href).origin === location.origin) {
    try {
      return await video(url, undefined, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  const { type, buffer } = await mediaBytes(url, refresh);
  if (signal?.aborted) throw new DOMException("Media load cancelled.", "AbortError");
  const bytes = new Uint8Array(buffer);
  const signature = new TextDecoder().decode(bytes.subarray(0, 16));
  const isWebM = bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  const isMp4 = signature.slice(4, 8) === "ftyp";
  const isOgg = signature.startsWith("OggS");
  const isVideo = type.startsWith("video/") || videoPath || isOgg || isMp4 || isWebM;
  if (isVideo) {
    const videoType = type.startsWith("video/") ? type : isWebM ? "video/webm" : isOgg ? "video/ogg" : "video/mp4";
    const objectUrl = URL.createObjectURL(new Blob([buffer], { type: videoType }));
    dropBytes(url);
    return video(objectUrl, objectUrl, signal);
  }
  if (type === "image/gif" || path.endsWith(".gif") || signature.startsWith("GIF8")) return gif(buffer);
  if ((type === "image/png" || bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) && new TextDecoder().decode(bytes.subarray(0, 65536)).includes("acTL")) return apng(buffer);
  if (type === "image/webp" || path.endsWith(".webp") || signature.slice(0, 4) === "RIFF" && signature.slice(8, 12) === "WEBP") {
    const animated = new TextDecoder().decode(buffer.slice(0, 256)).includes("ANIM");
    if (animated) {
      return webp(buffer);
    }
  }
  if (type === "image/avif") {
    const decoded = await decodedImage(buffer, type).catch(() => null);
    if (decoded) return decoded;
  }
  const objectUrl = URL.createObjectURL(new Blob([buffer], { type: type || "application/octet-stream" }));
  try {
    const element = await image(objectUrl);
    return { frame: element, update: () => false, dispose: () => { element.src = ""; URL.revokeObjectURL(objectUrl); } };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}
