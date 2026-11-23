export async function proxyAudioSource(request: Request, allowedRemoteMediaUrl: (url: URL) => boolean): Promise<Response> {
  const requestUrl = new URL(request.url);
  const { searchParams: params } = requestUrl;
  const remote = params.get("url");
  const id = params.get("id") ?? "";
  let url: URL;
  const allowed = (candidate: URL) => remote === null
    ? candidate.protocol === "https:" && !candidate.username && !candidate.password && !candidate.port
      && ["drive.google.com", "drive.usercontent.google.com"].includes(candidate.hostname)
    : candidate.origin !== requestUrl.origin && !candidate.port && allowedRemoteMediaUrl(candidate);
  try {
    if (remote !== null && remote.length <= 4096 && /^(?:https?:)?\/\//i.test(remote.trim())) url = new URL(remote, requestUrl);
    else if (remote === null && /^[A-Za-z0-9_-]{10,200}$/.test(id)) url = new URL(`https://drive.google.com/uc?export=download&id=${id}`);
    else return new Response(null, { status: 400 });
  } catch { return new Response(null, { status: 400 }); }
  if (!allowed(url)) return new Response(null, { status: 400 });
  const headers = new Headers({
    Accept: "audio/*, application/octet-stream",
    "User-Agent": "RestOfUsTool/1.0 (https://github.com/fernantastic/restofus-tool)",
  });
  for (const name of ["Range", "If-Range"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let upstream: Response | undefined;
  for (let redirects = 0; redirects <= 4; redirects++) {
    upstream = await fetch(url, { method: request.method, headers, redirect: "manual", signal: request.signal });
    if (upstream.status < 300 || upstream.status >= 400) break;
    const location = upstream.headers.get("location");
    await upstream.body?.cancel();
    if (!location) return new Response(null, { status: 502 });
    url = new URL(location, url);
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
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
}
