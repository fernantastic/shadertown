export async function proxyAudioSource(request: Request): Promise<Response> {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) return new Response(null, { status: 400 });
  const headers = new Headers({ Accept: "audio/*, application/octet-stream" });
  for (const name of ["Range", "If-Range"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let url = new URL(`https://drive.google.com/uc?export=download&id=${id}`);
  let upstream: Response | undefined;
  for (let redirects = 0; redirects <= 4; redirects++) {
    upstream = await fetch(url, { method: request.method, headers, redirect: "manual", signal: request.signal });
    if (upstream.status < 300 || upstream.status >= 400) break;
    const location = upstream.headers.get("location");
    await upstream.body?.cancel();
    if (!location) return new Response(null, { status: 502 });
    url = new URL(location, url);
    if (url.protocol !== "https:" || url.username || url.password || url.port || !["drive.google.com", "drive.usercontent.google.com"].includes(url.hostname)) {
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
  if (!upstream.ok || !type.startsWith("audio/") && type !== "application/octet-stream" && type !== "application/ogg") {
    await upstream.body?.cancel();
    return new Response(null, { status: upstream.ok ? 415 : 502 });
  }
  return new Response(request.method === "HEAD" ? null : upstream.body, { status: upstream.status, headers: responseHeaders });
}
