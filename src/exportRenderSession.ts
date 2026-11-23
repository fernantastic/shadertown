import { createInteraction, KEY_CODES } from "./shaderlibrary/Interaction";
import { registerSketchIncludes, ShaderCanvas } from "./shaderlibrary/ShaderCanvas";
import { SketchRenderSession } from "./shaderlibrary/sketchRenderSession";
import { normalizeSketchPlayback } from "./shaderlibrary/sketchSettings";
import { audioSettings } from "./shaderlibrary/utils/audioTextures";

export { createExportPlayback } from "./exportPlayback";

interface ExportRenderConfig {
  duration?: number;
  playback?: Parameters<typeof normalizeSketchPlayback>[0];
  audioCount: number;
  includes: string[];
  textures: Record<string, { url: string; colorSpace?: "srgb" | "data"; hdr?: boolean; audio?: ReturnType<typeof audioSettings> }>;
}

export async function createRenderSession(canvas: HTMLCanvasElement, config: ExportRenderConfig, shaderUrl: URL) {
  const read = async (url: URL) => {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("Unable to load shader: " + url.href);
    return response.text();
  };
  const includes = Object.fromEntries(config.includes.map(name => [
    name, () => read(new URL("includes/" + name.split("/").map(encodeURIComponent).join("/"), shaderUrl)),
  ]));
  const [source] = await Promise.all([
    read(shaderUrl),
    registerSketchIncludes({ [shaderUrl.href]: includes }),
  ]);

  const renderer = new ShaderCanvas(canvas, { preserveDrawingBuffer: true, observeResize: false });
  renderer.setSketchScope(shaderUrl.href);
  renderer.interaction = createInteraction(canvas, KEY_CODES);
  renderer.playbackSettings = normalizeSketchPlayback(config.playback ?? { duration: config.duration });
  renderer.audioPlaying = !config.audioCount;
  renderer.followVideoClock = true;
  renderer.onRecompileError = error => console.error(error);
  renderer.loadShader(source);
  for (const [name, entry] of Object.entries(config.textures)) {
    if (!entry.url) continue;
    if (entry.audio) renderer.setAudioTextureSource(name, entry.url, audioSettings(entry.audio));
    else if (!entry.hdr && /\.(gif|mp4|m4v|webm|ogv|ogg|mov|webp|apng)(?:[?#]|$)/i.test(entry.url)) {
      renderer.setTextureSource(name, entry.url, entry.colorSpace);
    } else void renderer.setTexture(name, entry.url, entry.colorSpace);
  }
  return new SketchRenderSession(renderer);
}
