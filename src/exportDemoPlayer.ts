import kioskHtml from "./page/kiosk.html?raw";
import editHtml from "./page/edit.html?raw";
import { initDemoPlayback } from "./shaderlibrary/Main";
import { addDemoKioskPanel, createMainAppContext } from "./shaderlibrary/appShell";
import { registerSketchIncludes } from "./shaderlibrary/ShaderCanvas";
import { createDemoReadiness } from "./shaderlibrary/demoReadiness";
import { showDetailsPopup } from "./shaderlibrary/popup";
import { DEFAULT_TEXTURE_KEY, previewUrl, registerPackagedTexture, type TextureAsset } from "./shaderlibrary/utils/textures";
import type { DemoRecord, SketchPackage } from "./online";

export interface DemoArchive {
  demo: DemoRecord;
  sketches: Record<string, { folder: string; includes: string[] } | null>;
  missingFiles?: Array<{ context: string; source: string }>;
}

const archiveVersion = new URL(import.meta.url).search;

function archiveUrl(path: string, base: URL): URL {
  const url = new URL(path, base);
  if (archiveVersion) url.search = archiveVersion;
  return url;
}

async function read(url: URL): Promise<Response> {
  const response = await fetch(url, { cache: "no-store" });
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
      (value as Record<string, unknown>)[key] = archiveUrl(entry, base).href;
    } else {
      resolveMedia(entry, base);
    }
  }
}

class DemoPlayerElement extends HTMLElement {
  private initialization?: Promise<void>;

  connectedCallback(): void {
    this.initialization ??= this.start().catch(cause => {
      const readiness = createDemoReadiness();
      readiness.update("error", "Error");
      readiness.error.onclick = () => {
        void showDetailsPopup("Error", [cause instanceof Error ? cause.message : String(cause)]);
      };
      this.replaceChildren(readiness.element);
    });
  }

  private async start(): Promise<void> {
    const src = this.getAttribute("src");
    if (!src) throw new Error("The demo-player element requires a src attribute.");
    const demoUrl = archiveUrl(src, new URL(this.baseURI));
    let manifest: Promise<DemoArchive> | undefined;
    const loadManifest = () => manifest ??= read(demoUrl).then(response => response.json());
    const loadDemo = async () => {
      const { demo } = await loadManifest();
      resolveMedia(demo.audio, demoUrl);
      resolveMedia(demo.extraAudio, demoUrl);
      for (const item of demo.items) {
        resolveMedia(item.audioOverrides, demoUrl);
        resolveMedia(item.uniforms, demoUrl);
        resolveMedia(item.keyframes, demoUrl);
      }
      return demo;
    };
    const loadSketch = async (id: string): Promise<SketchPackage | null> => {
      const { sketches } = await loadManifest();
      const entry = sketches[id];
      if (entry === null) return null;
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
      for (const [original, local] of Object.entries(defaults)) {
        shader = shader.replaceAll(original, () => local.startsWith("./") ? archiveUrl(local, base).href : local);
      }
      const textures: Record<string, { url: string; colorSpace?: TextureAsset["colorSpace"] }> = exportPlayer?.libraryTextures ?? {};
      for (const [key, texture] of Object.entries(textures)) {
        const url = texture.url ? archiveUrl(texture.url, base).href : previewUrl(DEFAULT_TEXTURE_KEY);
        registerPackagedTexture(key, { ...texture, url });
      }
      const includes = Object.fromEntries(entry.includes.map(name => [
        name, () => read(new URL(`includes/${name.split("/").map(encodeURIComponent).join("/")}`, base)).then(response => response.text()),
      ]));
      await registerSketchIncludes({ [id]: includes });
      return { ...source, shader, tweaks, thumbnailUrl: source.thumbnailUrl ? archiveUrl(source.thumbnailUrl, base).href : "" };
    };
    this.innerHTML = kioskHtml;
    addDemoKioskPanel(this, editHtml);
    const { missingFiles } = await loadManifest();
    if (missingFiles?.length) {
      await showDetailsPopup("This demo contains missing files", missingFiles.map(({ context, source }) => `${context}: ${source}`));
    }
    await initDemoPlayback({
      ...createMainAppContext(this),
      demoSource: { loadDemo, loadSketch, resolveAudio },
    });
  }
}

customElements.define("demo-player", DemoPlayerElement);
