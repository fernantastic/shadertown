export interface StreamPlayer extends EventTarget {
  currentTime: number;
  duration: number;
  play(): Promise<void> | void;
  pause(): void;
  destroy?(): void;
}

type StreamFactory = (frame: HTMLIFrameElement) => StreamPlayer;
let streamSdk: Promise<StreamFactory> | undefined;

export function loadStreamSdk(): Promise<StreamFactory> {
  streamSdk ??= new Promise<StreamFactory>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://embed.cloudflarestream.com/embed/sdk.latest.js";
    script.onload = () => {
      const factory = (window as Window & { Stream?: StreamFactory }).Stream;
      if (factory) resolve(factory);
      else reject(new Error("Stream player unavailable"));
    };
    script.onerror = () => reject(new Error("Stream player unavailable"));
    document.head.append(script);
  }).catch(error => {
    streamSdk = undefined;
    throw error;
  });
  return streamSdk;
}

export async function fetchDemoPlayback(id: string, token?: string | null, signal?: AbortSignal): Promise<{ url: string | null; masterUrl: string | null }> {
  const endpoint = token ? "public-demos" : "demos";
  const response = await fetch(`/api/${endpoint}/${encodeURIComponent(token ?? id)}/video`, { signal });
  if (!response.ok) return { url: null, masterUrl: null };
  return await response.json();
}

export async function fetchDemoVideo(id: string, token?: string | null): Promise<string | null> {
  return (await fetchDemoPlayback(id, token)).url;
}

export function watchDemoVideo(frame: HTMLIFrameElement, url: string, onError: () => void): void {
  if (!new URL(url, location.origin).hostname.endsWith(".cloudflarestream.com")) return;
  void loadStreamSdk().then(factory => {
    if (!frame.isConnected || frame.src !== url) return;
    factory(frame).addEventListener("error", () => {
      if (frame.isConnected && frame.src === url) onError();
    }, { once: true });
  }).catch(() => {});
}
