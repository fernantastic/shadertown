import site from "../site.config.json" with { type: "json" };
import { googleDriveAudioId } from "../src/shaderlibrary/utils/audioSourceUrl";

const byteLimit = 128 * 1024 * 1024;

export async function proxyAudioSource(
  request: Request,
  allowedRemoteMediaUrl: (url: URL) => boolean,
  signal: AbortSignal,
  release: () => Promise<void>,
  waitUntil: (promise: Promise<void>) => void,
): Promise<Response> {
  const requestUrl = new URL(request.url);
  const remote = requestUrl.searchParams.get("url");
  let url: URL;
  let driveId: string | null;
  try {
    if (remote === null) {
      driveId = requestUrl.searchParams.get("id");
      if (!driveId || !/^[A-Za-z0-9_-]{10,200}$/.test(driveId)) return new Response(null, { status: 400 });
      url = new URL("https://drive.google.com");
    } else {
      if (remote.length > 4096 || !/^(?:https?:)?\/\//i.test(remote.trim())) return new Response(null, { status: 400 });
      url = new URL(remote, requestUrl);
      driveId = googleDriveAudioId(url);
    }
    if (driveId) url = new URL(`https://drive.google.com/uc?export=download&id=${driveId}`);
  } catch {
    return new Response(null, { status: 400 });
  }
  const allowed = (candidate: URL) => driveId !== null
    ? candidate.protocol === "https:" && !candidate.username && !candidate.password && !candidate.port
      && ["drive.google.com", "drive.usercontent.google.com"].includes(candidate.hostname)
    : candidate.origin !== requestUrl.origin && !candidate.port && allowedRemoteMediaUrl(candidate);
  if (!allowed(url)) return new Response(null, { status: 400 });
  const headers = new Headers({
    Accept: "audio/*, application/octet-stream",
    "Accept-Encoding": "identity",
    "User-Agent": `${site.title}/1.0 (https://${site.slug}.pages.dev)`,
  });
  for (const name of ["Range", "If-Range"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let upstream: Response | undefined;
  for (let redirects = 0; redirects <= 4; redirects++) {
    upstream = await fetch(url, { method: request.method, headers, redirect: "manual", signal });
    if (upstream.status < 300 || upstream.status >= 400) break;
    const location = upstream.headers.get("location");
    await upstream.body?.cancel();
    if (!location) return new Response(null, { status: 502 });
    try { url = new URL(location, url); } catch { return new Response(null, { status: 502 }); }
    if (!allowed(url)) {
      return new Response(null, { status: 502 });
    }
  }
  if (!upstream || upstream.status >= 300 && upstream.status < 400) return new Response(null, { status: 502 });
  const responseHeaders = new Headers({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  for (const name of ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"]) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders.set(name, value);
  }
  if (upstream.status === 416) {
    await upstream.body?.cancel();
    responseHeaders.delete("Content-Length");
    return new Response(null, { status: 416, headers: responseHeaders });
  }
  const type = upstream.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
  if (!upstream.ok || !type.startsWith("audio/") && !["application/octet-stream", "application/ogg", "video/mp4"].includes(type)) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.ok ? 415 : 502 });
  }
  if (request.method === "HEAD" || !upstream.body) {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.status, headers: responseHeaders });
  }
  const lengthHeader = upstream.headers.get("Content-Length");
  const declaredLength = lengthHeader && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
  if (declaredLength !== null && declaredLength > byteLimit) {
    await upstream.body.cancel();
    return new Response(null, { status: 413, headers: { "Cache-Control": "no-store" } });
  }
  const encoding = upstream.headers.get("Content-Encoding");
  const length = !encoding || encoding === "identity" ? declaredLength : null;
  if (length === null) responseHeaders.delete("Content-Length");
  let received = 0;
  const transfer = length !== null ? new FixedLengthStream(length) : new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      if (received > byteLimit) throw new Error("Audio source exceeds the size limit");
      controller.enqueue(chunk);
    },
  });
  const completed = upstream.body.pipeTo(transfer.writable, { signal }).catch(() => undefined).finally(release);
  waitUntil(completed);
  return new Response(transfer.readable, { status: upstream.status, headers: responseHeaders });
}
