export function audioSourceUrl(source: string): string {
  if (!/^https?:\/\/drive\.google\.com\//i.test(source)) return source;
  const url = new URL(source);
  const id = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/)?.[1]
    ?? (url.pathname === "/uc" ? url.searchParams.get("id") : null);
  return id ? new URL(`/api/audio-source?id=${encodeURIComponent(id)}`, location.origin).href : source;
}

export function demoAudioSourceUrl(source: string): string {
  const url = new URL(audioSourceUrl(source), location.href);
  if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) {
    const proxy = new URL("/api/audio-source", location.origin);
    proxy.searchParams.set("url", source);
    const scope = location.pathname.match(/^\/(demo|sketch)\/[^/]+\/?$/)?.[1];
    const token = new URLSearchParams(location.search).get("public");
    if (scope && token) proxy.searchParams.set(scope, token);
    return proxy.href;
  }
  return url.href;
}
