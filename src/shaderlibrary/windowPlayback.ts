export function openPlaybackWindow(): Window | null {
  const url = new URL(window.location.href);
  url.searchParams.delete("showcaseExport");
  url.searchParams.delete("showcaseRun");
  url.searchParams.delete("showcaseReadyRun");
  url.searchParams.set("kiosk", "");
  return window.open(url.toString(), "shaderlibrary-kiosk", "width=960,height=540");
}
