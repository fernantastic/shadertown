export function openPlaybackWindow(aspect?: number | null): Window | null {
  const url = new URL(window.location.href);
  url.searchParams.delete("showcaseExport");
  url.searchParams.delete("showcaseRun");
  url.searchParams.delete("showcaseReadyRun");
  url.searchParams.set("kiosk", "");
  const ratio = aspect && Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const width = Math.max(1, Math.min(960, Math.round(540 * ratio)));
  const height = Math.max(1, Math.min(540, Math.round(width / ratio)));
  return window.open(url.toString(), "shaderlibrary-kiosk", `width=${width},height=${height}`);
}
