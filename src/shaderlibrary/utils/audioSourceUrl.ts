export function googleDriveAudioId(url: URL): string | null {
  if (!/^https?:$/.test(url.protocol) || url.hostname !== "drive.google.com" || url.port || url.username || url.password) return null;
  const id = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]
    ?? (url.pathname === "/uc" ? url.searchParams.get("id") : null);
  return id && /^[A-Za-z0-9_-]{10,200}$/.test(id) ? id : null;
}

function sharedAudioProxy(source: string): URL {
  const proxy = new URL("/api/audio-source", location.origin);
  proxy.searchParams.set("url", source);
  const scope = location.pathname.match(/^\/(demo|sketch)\/[^/]+\/?$/)?.[1];
  const token = new URLSearchParams(location.search).get("public");
  if (scope && token) proxy.searchParams.set(scope, token);
  return proxy;
}

export function audioSourceUrl(source: string): string {
  if (!/^https?:\/\/drive\.google\.com\//i.test(source)) return source;
  const id = googleDriveAudioId(new URL(source));
  if (!id) return source;
  const proxy = sharedAudioProxy(source);
  if (!proxy.searchParams.has("demo") && !proxy.searchParams.has("sketch")) {
    proxy.searchParams.delete("url");
    proxy.searchParams.set("id", id);
  }
  return proxy.href;
}

export function demoAudioSourceUrl(source: string): string {
  const url = new URL(audioSourceUrl(source), location.href);
  if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) return sharedAudioProxy(source).href;
  return url.href;
}
