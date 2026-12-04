import { ExportMemoryLimit, type ZipArchive } from "./zip";
import { exportItemName } from "./exportFilename";
import { createSketchExporter, encodeExportPath, escapeHtml, formatAssetCredits, packageSketchThumbnail } from "./exportHtml";
import { createMediaPackager, ExportCancelled, trackAssetDownload, type ExportAssetProgress } from "./exportMedia";
import { DEFAULT_TEXTURE_KEY } from "./shaderlibrary/utils/textures";
import { loadSketch, type DemoRecord } from "./online";
import type { DemoArchive } from "./exportDemoPlayer";

type SketchExporter = ReturnType<typeof createSketchExporter>;

export function demoExportHtml(title: string, source: string, prefix: string, styles: string[], version: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <title>${escapeHtml(title)}</title>
${styles.map(style => `    <link rel="stylesheet" href="${prefix + encodeExportPath(style)}${version}">`).join("\n")}
    <script src="${prefix}js/decoders.js${version}"></script>
    <script src="${prefix}js/demoplayer.js${version}" type="module"></script>
  </head>
  <body>
    <demo-player src="${source}"></demo-player>
  </body>
</html>
`;
}

export async function packageDemo(
  zip: ZipArchive, record: DemoRecord, folder: string, addSketch: SketchExporter,
  signal: AbortSignal, onError: (context: string, cause: unknown) => void,
  onWarning: (context: string, cause: unknown) => void, version: string, progress?: ExportAssetProgress,
): Promise<string[]> {
  const archive = zip.files;
  const { default: runtime } = await trackAssetDownload(progress, () => import("virtual:export-demo-runtime"));
  signal.throwIfAborted();
  for (const [path, file] of Object.entries(runtime.files)) {
    archive[path] ??= "text" in file ? file.text : Uint8Array.from(atob(file.base64), character => character.charCodeAt(0));
  }
  const demo = structuredClone(record);
  demo.editable = false;
  demo.manageable = false;
  demo.owned = false;
  demo.publicLink = null;
  demo.hasPublicLink = false;
  demo.thumbnailUrl = "";
  const sketches: DemoArchive["sketches"] = Object.create(null);
  const usedAssets = new Set<string>();
  const sketchCredits: string[] = [];
  const packageMedia = createMediaPackager(zip, signal, progress);
  const packagedSources = new Map<string, string>();
  const missingFiles: NonNullable<DemoArchive["missingFiles"]> = [];

  function dependencyError(context: string, cause: unknown, source: string): void {
    if (signal.aborted || cause instanceof ExportCancelled || cause instanceof ExportMemoryLimit) throw cause;
    onError(context, cause);
    missingFiles.push({ context, source });
  }

  async function localMedia(source: string, audio: boolean, context: string): Promise<string> {
    const key = `${audio}:${source}`;
    const saved = packagedSources.get(key);
    if (saved !== undefined) return saved;
    let local: string;
    try {
      const path = await packageMedia(source, audio, folder);
      local = "./" + encodeExportPath(path.slice(folder.length + 1));
      usedAssets.add(local);
    } catch (cause) {
      dependencyError(context, cause, source);
      local = audio ? "" : DEFAULT_TEXTURE_KEY;
    }
    packagedSources.set(key, local);
    return local;
  }

  const tracks = [demo.audio, ...(demo.extraAudio ?? [])];
  for (const [index, track] of tracks.entries()) {
    if (!track?.source || track.source === "microphone") continue;
    track.source = await localMedia(track.source, true, `Audio track ${index + 1}`);
  }
  for (const item of demo.items) {
    for (const [name, audio] of Object.entries(item.audioOverrides ?? {})) {
      if (!audio.source || audio.source === "microphone") continue;
      audio.source = await localMedia(audio.source, true, name);
    }
    for (const [name, value] of Object.entries(item.uniforms ?? {})) {
      if (typeof value === "string" && /^(https?:|\/\/|data:|blob:)/i.test(value)) {
        item.uniforms![name] = await localMedia(value, name.split(" / ").at(-1)!.startsWith("u_audio_"), name);
      }
    }
    for (const [name, frames] of Object.entries(item.keyframes ?? {})) {
      for (const frame of frames) {
        if (typeof frame.value === "string" && /^(https?:|\/\/|data:|blob:)/i.test(frame.value)) {
          frame.value = await localMedia(frame.value, name.split(" / ").at(-1)!.startsWith("u_audio_"), name);
        }
      }
    }
  }
  const ids = new Set(demo.items.flatMap(item => item.sketchId ? [item.sketchId] : []));
  for (const id of ids) {
    signal.throwIfAborted();
    sketches[id] = null;
    let context = `Sketch ${id}`;
    try {
      const pack = await loadSketch(id, undefined, { signal });
      context = pack.title;
      sketchCredits.push(`${pack.title} by ${pack.ownerName}`);
      const relative = `shaders/${exportItemName(pack.title, id)}`;
      const sketchFolder = `${folder}/${relative}`;
      let missingInclude = false;
      const assets = await addSketch(pack.title, pack.shader, pack.tweaks, sketchFolder, null, pack.ownerName, pack.note, {
        id, onError: (cause, source, include) => {
          dependencyError(context, cause, source);
          missingInclude ||= include === true;
        },
      }, pack.includes);
      for (const asset of assets) usedAssets.add(asset.startsWith("./") ? relative + asset.slice(1) : asset);
      let thumbnail = false;
      try {
        thumbnail = await packageSketchThumbnail(zip, pack.thumbnailUrl, sketchFolder, signal, progress);
      } catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof ExportMemoryLimit || cause instanceof ExportCancelled) throw cause;
        onWarning(context, cause);
      }
      const { shader, tweaks, includes, ...summary } = pack;
      archive[`${sketchFolder}/sketch.json`] = JSON.stringify({
        ...summary, publicLink: null, room: null, thumbnailUrl: thumbnail ? "thumbnail.jpg" : "",
      }, null, 2);
      const includesPrefix = `${sketchFolder}/includes/`;
      if (!missingInclude) {
        sketches[id] = {
          folder: encodeExportPath(relative) + "/",
          includes: Object.keys(archive).filter(path => path.startsWith(includesPrefix)).map(path => path.slice(includesPrefix.length)),
        };
      }
    } catch (cause) {
      dependencyError(context, cause, id);
    }
  }
  const credits = [`Demo: ${demo.title}`, `Created by: ${demo.ownerName}`];
  if (demo.note.trim()) credits.push("", "Notes", demo.note.trim());
  credits.push("", "Sketches", ...sketchCredits, ...formatAssetCredits(usedAssets));
  const manifest: DemoArchive = { demo, sketches, ...(missingFiles.length ? { missingFiles } : {}) };
  archive[`${folder}/credits.txt`] = credits.join("\n") + "\n";
  archive[`${folder}/demo.json`] = JSON.stringify(manifest, null, 2);
  archive[`${folder}/index.html`] = demoExportHtml(demo.title, "demo.json", "../../", runtime.styles, version);
  return runtime.styles;
}
