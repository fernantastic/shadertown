import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ZipSizeEstimate, type ExportArchive } from "./zip";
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

export async function fetchExportHead(url: string | URL, signal: AbortSignal): Promise<Response> {
  const response = await fetch(url, { method: "HEAD", signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) }).catch(() => undefined);
  signal.throwIfAborted();
  return response ?? Response.error();
}

function responseSize(response: Response): number {
  const encoding = response.headers.get("content-encoding");
  const length = Number(response.headers.get("content-length"));
  return response.ok && (!encoding || encoding === "identity") && Number.isSafeInteger(length) && length >= 0 ? length : 0;
}

function inlineSize(source: string): number {
  const comma = source.indexOf(",");
  if (!source.startsWith("data:") || comma < 0) return 0;
  const payload = source.slice(comma + 1);
  try {
    const decoded = decodeURIComponent(payload);
    if (source.slice(0, comma).endsWith(";base64")) {
      const base64 = decoded.replace(/\s/g, "");
      return Math.floor(base64.replace(/=+$/, "").length * 3 / 4);
    }
    return new TextEncoder().encode(decoded).length;
  } catch {
    return payload.replace(/%[a-f0-9]{2}/gi, "_").length;
  }
}

export function createMediaPackager(archive: ExportArchive, signal: AbortSignal, progress?: ExportAssetProgress) {
  const media = new Map<string, string>();
  return async (source: string, audio: boolean, folder: string): Promise<string> => {
    const key = JSON.stringify([folder, audio, source]);
    const saved = media.get(key);
    if (saved && saved in archive.files) return saved;
    return trackAssetDownload(progress, async () => {
      if (archive instanceof ZipSizeEstimate) {
        const original = new URL(source, location.href);
        const url = audio ? audioSourceUrl(source) : source;
        let response = original.protocol === "data:" ? new Response(null) : await fetchExportHead(url, signal);
        if (audio && !response.ok) {
          const proxy = demoAudioSourceUrl(source);
          if (proxy !== new URL(url, location.href).href) response = await fetchExportHead(proxy, signal);
        }
        const size = inlineSize(source) || responseSize(response);
        const extension = mediaExtension(response, new Uint8Array(), new URL(url, location.href), original, audio);
        const hash = bytesToHex(sha256(new TextEncoder().encode(source)));
        const path = `${folder}/assets/${audio ? "audio" : "texture"}-${hash}${extension ? `.${extension}` : ""}`;
        archive.add(path, size);
        media.set(key, path);
        return path;
      }
      const { response, url, original, cache, cacheKey, cached } = await fetchExportMedia(source, audio, signal);
      const body = response.body;
      if (!body) throw new Error(`Unable to export media: ${source}`);
      const reader = body.getReader();
      try {
        const head: Uint8Array<ArrayBuffer>[] = [];
        const signature = new Uint8Array(16);
        let size = 0;
        while (size < signature.length) {
          const { done, value } = await reader.read();
          if (done) break;
          head.push(value);
          signature.set(value.subarray(0, signature.length - size), size);
          size += value.length;
        }
        const extension = mediaExtension(response, signature.subarray(0, size), url, original, audio);
        const digest = sha256.create();
        const name = (hash: string) => `${folder}/assets/${audio ? "audio" : "texture"}-${hash}${extension ? `.${extension}` : ""}`;
        let cacheChunks: Uint8Array<ArrayBuffer>[] | undefined = !cached && cache && response.headers.get("vary") !== "*" ? [] : undefined;
        let cacheSize = 0;
        async function* chunks() {
          for await (const chunk of readMedia(response, reader, head, signal)) {
            digest.update(chunk);
            cacheSize += chunk.length;
            if (cacheSize > 4 * 1024 * 1024) cacheChunks = undefined;
            cacheChunks?.push(chunk);
            yield chunk;
          }
        }
        const path = await archive.addMedia(name("0".repeat(64)), chunks(), () => name(bytesToHex(digest.digest())));
        if (cacheChunks && cache) {
          const headers = new Headers({ "Content-Length": String(cacheSize) });
          const type = response.headers.get("content-type");
          if (type) headers.set("Content-Type", type);
          if (extension) headers.set("X-Media-Extension", extension);
          await cache.put(cacheKey, new Response(new Blob(cacheChunks), { headers })).catch(() => undefined);
        }
        media.set(key, path);
        return path;
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    });
  };
}

export async function packageResponse(archive: ExportArchive, path: string, response: Response, signal: AbortSignal): Promise<void> {
  if (archive instanceof ZipSizeEstimate) {
    archive.add(path, responseSize(response));
    return;
  }
  if (!response.body) throw new Error(`Unable to export ${path}`);
  const reader = response.body.getReader();
  try {
    await archive.addMedia(path, readMedia(response, reader, [], signal));
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function* readMedia(response: Response, reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>, head: Uint8Array<ArrayBuffer>[], signal: AbortSignal) {
  const length = Number(response.headers.get("content-length"));
  const encoding = response.headers.get("content-encoding");
  let confirmed = length > largeDownload && (!encoding || encoding === "identity");
  if (confirmed) confirmSize(length);
  let size = 0;
  let index = 0;
  for (;;) {
    signal.throwIfAborted();
    const { done, value } = index < head.length ? { done: false, value: head[index++] } : await reader.read();
    if (done || !value) break;
    size += value.length;
    if (!confirmed && size > largeDownload) {
      confirmSize(size);
      confirmed = true;
    }
    yield value;
  }
}

function confirmSize(size: number): void {
  if (size > largeDownload && !window.confirm(`The export contains a ${(size / 1_000_000).toFixed(2)} MB download. Continue?`)) {
    throw new ExportCancelled();
  }
}

async function fetchExportMedia(source: string, audio: boolean, signal: AbortSignal) {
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

  return { response, original, url, cache, cacheKey, cached };
}

function mediaExtension(response: Response, bytes: Uint8Array, url: URL, original: URL, audio: boolean) {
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
  const cachedExtension = response.headers.get("x-media-extension");
  const knownCachedExtension = cachedExtension && cachedExtension !== "bin" ? cachedExtension : undefined;
  const imageOrVideoExtension = mediaExtensions[type] ?? /^(?:image|video)\/([a-z0-9]{1,8})$/.exec(type)?.[1];
  const textureExtension = detectedExtension === "hdr" ? "hdr" : imageOrVideoExtension ?? detectedExtension;
  const originalTextureExtension = originalExtension === "jpeg" && textureExtension === "jpg" ? originalExtension : undefined;
  return audio
    ? originalExtension ?? audioExtensions[type] ?? detectedAudioExtension ?? pathExtension ?? knownCachedExtension
    : originalTextureExtension ?? textureExtension ?? pathExtension ?? originalExtension ?? knownCachedExtension;
}
