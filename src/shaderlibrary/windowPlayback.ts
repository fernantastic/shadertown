export function openPlaybackWindow(): Window | null {
  const url = new URL(window.location.href);
  url.searchParams.set("kiosk", "");
  return window.open(url.toString(), "shaderlibrary-kiosk", "width=960,height=540");
}
