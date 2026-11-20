import kioskHtml from "./page/kiosk.html?raw";
import editHtml from "./page/edit.html?raw";
import { initApp } from "./shaderlibrary/Main";
import { registerSketchIncludes } from "./shaderlibrary/ShaderCanvas";
import { registerPackagedTexture, type TextureAsset } from "./shaderlibrary/utils/textures";
import type { DemoRecord, SketchPackage } from "./online";

export interface DemoArchive {
  demo: DemoRecord;
  sketches: Record<string, { folder: string; includes: string[] }>;
}

async function read(url: URL): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Unable to load ${url.pathname} (${response.status})`);
  return response;
}

async function resolveAudio(url: string, signal: AbortSignal): Promise<string | Blob> {
  const response = await fetch(url, {
    headers: { Range: "bytes=0-0" },
    signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
  });
  if (!response.ok) throw new Error(`Unable to load audio (${response.status})`);
  if (response.status === 206 && response.headers.has("Content-Range")) {
    await response.body?.cancel();
    return url;
  }
  return response.blob();
}

function resolveMedia(value: unknown, base: URL): void {
  if (!value || typeof value !== "object") return;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string" && entry.startsWith("./assets/")) {
      (value as Record<string, unknown>)[key] = new URL(entry, base).href;
    } else {
      resolveMedia(entry, base);
    }
  }
}

class DemoPlayerElement extends HTMLElement {
  private initialization?: Promise<void>;

  connectedCallback(): void {
    this.initialization ??= this.start().catch(cause => {
      const status = document.createElement("p");
      status.setAttribute("role", "alert");
      status.textContent = cause instanceof Error ? cause.message : String(cause);
      this.append(status);
    });
  }

  private async start(): Promise<void> {
    const src = this.getAttribute("src");
    if (!src) throw new Error("The demo-player element requires a src attribute.");
    const demoUrl = new URL(src, this.baseURI);
    let manifest: Promise<DemoArchive> | undefined;
    const loadManifest = () => manifest ??= read(demoUrl).then(response => response.json());
    const loadDemo = async () => {
      const { demo } = await loadManifest();
      resolveMedia(demo.audio, demoUrl);
      resolveMedia(demo.extraAudio, demoUrl);
      for (const item of demo.items) {
        resolveMedia(item.uniforms, demoUrl);
        resolveMedia(item.keyframes, demoUrl);
      }
      return demo;
    };
    const loadSketch = async (id: string): Promise<SketchPackage> => {
      const { sketches } = await loadManifest();
      const entry = sketches[id];
      if (!entry) throw new Error(`Sketch ${id} is missing from the demo export.`);
      const base = new URL(entry.folder, demoUrl);
      const [source, shaderText, settings] = await Promise.all([
        read(new URL("sketch.json", base)).then(response => response.json()),
        read(new URL("shader.frag", base)).then(response => response.text()),
        read(new URL("tweaks.json", base)).then(response => response.json()),
      ]);
      const { exportPlayer, ...tweaks } = settings;
      resolveMedia(tweaks, base);
      let shader = shaderText;
      const defaults: Record<string, string> = exportPlayer?.sourceDefaults ?? {};
      for (const [original, local] of Object.entries(defaults)) shader = shader.replaceAll(original, () => new URL(local, base).href);
      const textures: Record<string, { url: string; colorSpace?: TextureAsset["colorSpace"] }> = exportPlayer?.libraryTextures ?? {};
      for (const [key, texture] of Object.entries(textures)) {
        registerPackagedTexture(key, { ...texture, url: new URL(texture.url, base).href });
      }
      const includes = Object.fromEntries(entry.includes.map(name => [
        name, () => read(new URL(`includes/${name.split("/").map(encodeURIComponent).join("/")}`, base)).then(response => response.text()),
      ]));
      await registerSketchIncludes({ [id]: includes });
      return { ...source, shader, tweaks, thumbnailUrl: source.thumbnailUrl ? new URL(source.thumbnailUrl, base).href : "" };
    };
    this.innerHTML = kioskHtml;
    const editor = document.createElement("template");
    editor.innerHTML = editHtml;
    const code = editor.content.querySelector<HTMLElement>("#code-panel")!;
    code.hidden = true;
    this.querySelector("#app-row")!.prepend(code);
    const element = <T extends HTMLElement>(id: string): T => this.querySelector<T>(`#${id}`)!;
    await initApp({
      demoSource: { loadDemo, loadSketch, resolveAudio },
      canvasEl: element("canvas"),
      headerMenu: element("menu-btn"),
      menuBtn: element("menu-btn"),
      menuScrim: element("menu-scrim"),
      menuFullscreen: element("menu-fullscreen"),
      menuFullscreenSquare: element("menu-fullscreen-square"),
      menuPanels: element("menu-panels"),
      menuTimeline: element("menu-timeline"),
      menuSketches: element("menu-sketches"),
      menuClose: element("menu-close"),
      pauseBtn: element("pause-btn"),
    });
  }
}

customElements.define("demo-player", DemoPlayerElement);
