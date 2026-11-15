export function audioSourceUrl(source: string): string {
  if (!/^https?:\/\/drive\.google\.com\//i.test(source)) return source;
  const url = new URL(source);
  const id = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/)?.[1]
    ?? (url.pathname === "/uc" ? url.searchParams.get("id") : null);
  return id ? new URL(`/api/audio-source?id=${encodeURIComponent(id)}`, location.origin).href : source;
}
