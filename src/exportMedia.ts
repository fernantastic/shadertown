import { audioSourceUrl, demoAudioSourceUrl } from "./shaderlibrary/utils/audioSourceUrl";

const largeDownload = 50_000_000;

const audioExtensions: Record<string, string> = {
  "application/ogg": "ogg",
  "audio/aac": "aac",
  "audio/aiff": "aiff",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/webm": "webm",
  "audio/x-aiff": "aiff",
  "audio/x-flac": "flac",
  "audio/x-m4a": "m4a",
  "audio/x-wav": "wav",
};

export class ExportCancelled extends Error {}

export type ExportAssetProgress = (downloading: boolean) => void;

export function exportSourceExtension(source: string): string | undefined {
  try {
    const url = new URL(source, location.href);
    if (!/^https?:$/.test(url.protocol)) return undefined;
    return url.pathname.match(/\.([a-z0-9]{1,8})$/i)?.[1].toLowerCase();
  } catch {
    return undefined;
  }
}

export async function trackAssetDownload<T>(progress: ExportAssetProgress | undefined, download: () => Promise<T>): Promise<T> {
  progress?.(true);
  try {
    return await download();
  } finally {
    progress?.(false);
  }
}

export function createMediaPackager(archive: Record<string, string | Uint8Array>, signal: AbortSignal, progress?: ExportAssetProgress) {
  const media = new Map<string, Promise<{ name: string; bytes: Uint8Array }>>();
  return async (source: string, audio: boolean, folder: string): Promise<string> => {
    const kind = audio ? "audio" : "texture";
    const key = `${kind}:${source}`;
    let pending = media.get(key);
    if (!pending) {
      pending = (async () => {
        const { bytes, extension } = await trackAssetDownload(progress, () => downloadExportMedia(source, audio, signal));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        const hash = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
        return { name: `${kind}-${hash}${extension ? `.${extension}` : ""}`, bytes };
      })();
      media.set(key, pending);
      void pending.catch(() => media.delete(key));
    }
    const { name, bytes } = await pending;
    signal.throwIfAborted();
    const path = `${folder}/assets/${name}`;
    archive[path] = bytes;
    return path;
  };
}

function confirmSize(size: number): void {
  if (size > largeDownload && !window.confirm(`The export contains a ${(size / 1_000_000).toFixed(2)} MB download. Continue?`)) {
    throw new ExportCancelled();
  }
}

export async function downloadExportMedia(source: string, audio: boolean, signal?: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; extension?: string }> {
  const original = new URL(source, location.href);
  const url = new URL(audio ? audioSourceUrl(source) : source, location.href);
  const remote = /^https?:$/.test(original.protocol) && original.origin !== location.origin;
  const cache = remote ? await globalThis.caches?.open("sketch-export-media-v1").catch(() => undefined) : undefined;
  const cacheKey = new URL("/api/export-media-cache", location.origin);
  cacheKey.searchParams.set("url", url.href);
  cacheKey.searchParams.set("kind", audio ? "audio" : "texture");
  const cached = await cache?.match(cacheKey).catch(() => undefined);
  signal?.throwIfAborted();
  let response = cached ?? await fetch(url, { credentials: "same-origin", signal }).catch(() => undefined);
  signal?.throwIfAborted();
  if (remote && url.origin !== location.origin && (response?.status !== 200 || response.headers.get("content-type")?.startsWith("text/html"))) {
    await response?.body?.cancel();
    response = await fetch(audio ? demoAudioSourceUrl(source) : `/api/texture-source?export=1&url=${encodeURIComponent(url.href)}`, { signal });
  }
  if (response?.status !== 200 || response.headers.get("content-type")?.startsWith("text/html")) {
    await response?.body?.cancel();
    throw new Error(`Unable to export media: ${source}`);
  }

  const length = Number(response.headers.get("content-length"));
  const encoding = response.headers.get("content-encoding");
  let confirmed = false;
  if (length > largeDownload && (!encoding || encoding === "identity")) {
    try {
      confirmSize(length);
      confirmed = true;
    } catch (cause) {
      await response.body?.cancel();
      throw cause;
    }
  }
  const buffer = await response.arrayBuffer();
  signal?.throwIfAborted();
  if (!confirmed) confirmSize(buffer.byteLength);

  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
  const pathExtension = exportSourceExtension(response.url || url.href);
  const originalExtension = exportSourceExtension(original.href);
  const mediaExtensions: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/svg+xml": "svg",
    "image/vnd.radiance": "hdr",
    "video/quicktime": "mov",
    "video/x-m4v": "mp4",
    "video/ogg": "ogv",
    "application/ogg": "ogv",
  };
  const bytes = new Uint8Array(buffer);
  const signature = new TextDecoder().decode(bytes.subarray(0, 16));
  const detectedExtension = signature.startsWith("GIF8") ? "gif"
    : signature.startsWith("#?RADIANCE") || signature.startsWith("#?RGBE") ? "hdr"
    : bytes[0] === 0x89 && signature.slice(1, 4) === "PNG" ? "png"
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? "jpg"
    : signature.startsWith("RIFF") && signature.slice(8, 12) === "WEBP" ? "webp"
    : /^ftypavi[fs]/.test(signature.slice(4)) ? "avif"
    : signature.slice(4, 8) === "ftyp" ? "mp4"
    : bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 ? "webm"
    : signature.startsWith("OggS") ? "ogv" : undefined;
  const detectedAudioExtension = signature.startsWith("OggS") ? "ogg"
    : signature.startsWith("RIFF") && signature.slice(8, 12) === "WAVE" ? "wav"
    : signature.startsWith("fLaC") ? "flac"
    : signature.startsWith("ID3") ? "mp3"
    : detectedExtension === "mp4" ? "m4a"
    : detectedExtension === "webm" ? "webm" : undefined;
  const cachedExtension = cached?.headers.get("x-media-extension");
  const knownCachedExtension = cachedExtension && cachedExtension !== "bin" ? cachedExtension : undefined;
  const imageOrVideoExtension = mediaExtensions[type] ?? /^(?:image|video)\/([a-z0-9]{1,8})$/.exec(type)?.[1];
  const textureExtension = detectedExtension === "hdr" ? "hdr" : imageOrVideoExtension ?? detectedExtension;
  const originalTextureExtension = originalExtension === "jpeg" && textureExtension === "jpg" ? originalExtension : undefined;
  const extension = audio
    ? originalExtension ?? audioExtensions[type] ?? detectedAudioExtension ?? pathExtension ?? knownCachedExtension
    : originalTextureExtension ?? textureExtension ?? pathExtension ?? originalExtension ?? knownCachedExtension;
  if (!cached && cache && response.headers.get("vary") !== "*") {
    await cache.put(cacheKey, new Response(buffer, {
      headers: { "Content-Type": type, "Content-Length": String(buffer.byteLength), ...(extension ? { "X-Media-Extension": extension } : {}) },
    })).catch(() => undefined);
  }
  return { bytes, extension };
}
