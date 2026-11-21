import { ExportMemoryLimit, ZipSizeEstimate, type ExportArchive, type ZipFiles } from "./zip";
import { createMediaPackager, fetchExportHead, packageResponse, ExportCancelled, exportSourceExtension, trackAssetDownload, type ExportAssetProgress } from "./exportMedia";
import kioskHtml from "./page/kiosk.html?raw";
import viewerIcons from "./page/css/icons.css?raw";
import viewerElements from "./page/css/elements.css?raw";
import { audioSettings } from "./shaderlibrary/utils/audioTextures";
import { normalizeSketchPlayback } from "./shaderlibrary/sketchSettings";
import { includeFiles, sketchIncludeFiles } from "./shaderlibrary/ShaderCanvas";
import gifDecoderSource from "virtual:export-gif-decoder";
import audioReaderSource from "virtual:export-audio-reader";
import playerSource from "virtual:export-player";
import viewerVariables from "./page/css/variables.css?raw";
import viewerLayout from "./page/css/layout.css?raw";
import viewerComponents from "./page/css/components.css?raw";
import { UniformParser } from "./shaderlibrary/UniformParser";
import { DEFAULT_TEXTURE_KEY, getAsset, getPack, loadDepotTextures, resolvePrecise } from "./shaderlibrary/utils/textures";
import type { TweaksFile } from "./shaderlibrary/tweaking/utils";
const viewerFonts = import.meta.glob<string>("./shaderlibrary/fonts/NeueHaasDisplay{Roman,RomanItalic,Mediu,Bold}.woff2", {
  query: "?inline",
  import: "default",
  eager: true,
});
const includeSources = import.meta.glob("./shaderlibrary/includes/*.frag", {
  query: "?raw",
  eager: true,
  import: "default",
}) as Record<string, string>;

const includes: Record<string, string> = {};
for (const [path, content] of Object.entries(includeSources)) {
  includes[path.split("/").pop()!] = content;
}

const externalMediaUrl = /^(https?:|\/\/)/i;
const inlineMediaUrl = /^(data:|blob:)/i;

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

/**
 * Resolve `#include` the way ShaderCanvas.preprocessShader does, so an export
 * compiles as the app compiles it: common.frag is prepended unless the source
 * asks for it itself, and every directive expands recursively.
 */
function expandIncludes(source: string, localIncludes?: Record<string, string>, depth = 0): string {
  if (depth === 0 && !/^\s*#include\s+["<]common\.frag[">]/m.test(source)) {
    source = `#include "common.frag"\n${source}`;
  }
  return source
    .split("\n")
    .map((line) => {
      const match = line.match(/^\s*#include\s+["<]([^">]+)[">]/);
      if (!match) return line;
      const included = localIncludes?.[match[1]] ?? includeFiles[`./includes/${match[1]}`] ?? includes[match[1]];
      if (included === undefined) return `// #include "${match[1]}" NOT FOUND`;
      if (depth >= 16) return `// #include "${match[1]}" TOO DEEP`;
      return expandIncludes(included, localIncludes, depth + 1);
    })
    .join("\n");
}



function writeViewerStyles(archive: ZipFiles): Set<string> {
  const iconNames = ["symbol play", "symbol resize dimension adjust size", "symbol audio sound volume music", "symbol audio sound volume music down"];
  const playbackStyles: string[] = [];
  for (const css of [viewerLayout, viewerComponents, viewerIcons, viewerElements]) {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g);
    for (const [, selector, declarations] of rules) {
      const name = selector.trim();
      if (name.startsWith('input[type="range"]') || css === viewerElements && name.startsWith("button")) {
        const scoped = name.split(",").map(part => `:where(#viewport-column) ${part.trim()}`).join(", ");
        playbackStyles.push(`${scoped} {${declarations}}`);
      } else if (name === "body") {
        playbackStyles.push(`body.export-viewer {${declarations}}`);
      } else if (name === "#viewport-column" || name === "#canvas:fullscreen" ||
        name.startsWith("body.kiosk-idle") || name.startsWith("body.export-viewer.kiosk-idle") ||
        name.startsWith("#timecontrols-") || name.startsWith(".export-viewer #timecontrols-") ||
        name.startsWith(".playback-start") || name.startsWith(".timecontrols-") ||
        name.startsWith(".master-volume") || name.startsWith("span.icon") ||
        iconNames.some(icon => name === `span[data-icon="${icon}"]`)) {
        playbackStyles.push(`${name} {${declarations}}`);
      }
    }
  }
  const styles = playbackStyles.join("\n");
  const variables = viewerVariables.replace(/\.\.\/\.\.\/shaderlibrary\/fonts\/([\w.]+\.woff2)/g, (path, file: string) =>
    viewerFonts[`./shaderlibrary/fonts/${file}`] ?? path);
  const exportLayers = [viewerLayout, viewerComponents].map(css => css.match(/^@layer export-viewer \{[\s\S]*?^\}/m)?.[0] ?? "");
  archive["css/viewer.css"] = [variables, ...exportLayers, styles.replace(/url\("\/icons\//g, 'url("./icons/')].join("\n");
  return new Set([...styles.matchAll(/url\("(\/icons\/[^"]+)"\)/g)].map(match => match[1]));
}

function savedUniforms(parser: UniformParser, tweaks: TweaksFile): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  function flatten(value: Record<string, unknown>, prefix = ""): void {
    for (const [key, entry] of Object.entries(value)) {
      const path = prefix ? `${prefix} / ${key}` : key;
      if (entry && typeof entry === "object" && !Array.isArray(entry) && !key.split(" / ").at(-1)!.startsWith("u_audio_")) flatten(entry as Record<string, unknown>, path);
      else flat[path] = entry;
    }
  }
  flatten(tweaks.baseline?.sketch ?? {});
  if (tweaks.main) flatten(tweaks.variations?.[tweaks.main]?.sketch ?? {});
  const saved: Record<string, unknown> = {};
  for (const meta of parser.metas) {
    const key = `${meta.folder} / ${meta.name}`;
    if (meta.isColor && typeof flat[key] === "string" && /^#[0-9a-f]{6}$/i.test(flat[key] as string)) {
      const hex = flat[key] as string;
      flat[key] = [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255).concat(1);
    }
    saved[meta.name] = meta.components === 1 ? flat[key] ?? meta.defaultValue[0] : meta.isColor ? (flat[key] as number[] | undefined)?.slice(0, meta.components) ?? meta.defaultValue : meta.defaultValue.map((value, i) => flat[`${key}.${"xyzw"[i]}`] ?? value);
  }
  for (const texture of parser.textures) {
    const value = flat[`${texture.folder} / ${texture.name}`] ?? texture.defaultKey;
    saved[texture.name] = texture.name.startsWith("u_audio_") ? audioSettings(value) : value ?? DEFAULT_TEXTURE_KEY;
  }
  return saved;
}

export function sketchExportHtml(title: string, shaderPath: string, sharedPrefix: string, version: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="color-scheme" content="dark">
    <title>${escapeHtml(title)}</title>
    <link rel="stylesheet" href="${sharedPrefix}css/viewer.css${version}">
    <script src="${sharedPrefix}js/decoders.js${version}" defer></script>
    <script src="${sharedPrefix}js/player.js${version}" defer></script>
  </head>
  <body class="export-viewer kiosk">
    <shader-player src="${shaderPath}"></shader-player>
  </body>
</html>
`;
}

export function createSketchExporter(zip: ExportArchive, onWarning: (warning: string) => void, signal: AbortSignal, version: string, progress?: ExportAssetProgress) {
  const archive = zip.files;
  const warnings: string[] = [];
  const assets = new Map<string, Promise<{ url: string; colorSpace?: string; hdr?: boolean }>>();
  const packageMedia = createMediaPackager(zip, signal, progress);
  async function libraryAsset(key: string) {
    let asset = assets.get(key);
    if (asset && !((await asset).url in archive)) {
      assets.delete(key);
      asset = undefined;
    }
    if (!asset) {
      asset = trackAssetDownload(progress, async () => {
        const parts = key.replace(/\\/g, "/").split("/");
        if (parts.some(part => !part || part === "." || part === "..") || /^[a-z]+:/i.test(key)) throw new Error(`Invalid library texture path: ${key}`);
        const url = await resolvePrecise(key);
        if (!url) throw new Error(`Unable to resolve texture ${key}`);
        const response = zip instanceof ZipSizeEstimate ? await fetchExportHead(url, signal) : await fetch(url, { signal });
        if (!response.ok && !(zip instanceof ZipSizeEstimate)) throw new Error(`Unable to export texture ${key}: ${response.status}`);
        const extension = exportSourceExtension(response.url || url) ?? exportSourceExtension(url);
        const libraryPath = parts.join("/");
        const path = `assets/${extension ? libraryPath.replace(/(?:\.[^./]+)?$/, `.${extension}`) : libraryPath}`;
        if (path in archive) await response.body?.cancel();
        else await packageResponse(zip, path, response, signal);
        return { url: path, colorSpace: getAsset(key)?.colorSpace ?? "data", hdr: extension === "hdr" };
      });
      assets.set(key, asset);
      void asset.catch(() => assets.delete(key));
    }
    return asset;
  }
  const timeControls = new DOMParser().parseFromString(kioskHtml, "text/html").getElementById("timecontrols-panel")!.outerHTML;
  const playerMarkup = `<div id="viewport-column">
  <main id="viewer-stage">
    <canvas id="canvas"></canvas>
  </main>
  ${timeControls}
</div>`;
  const markupLiteral = playerMarkup.replace(/[\\`]|\$\{/g, "\\$&");
  archive["js/player.js"] = `// Auto-generated by the sketch exporter.\n\n(() => {\nconst playerMarkup = \`\n${markupLiteral}\n\`;\n\n${playerSource}\nstartShaderPlayer();\n})();\n`;
  archive["js/decoders.js"] = `// Auto-generated by the sketch exporter.\n\n${gifDecoderSource}\n${audioReaderSource}\n`;
  const iconPaths = writeViewerStyles(archive);
  let viewerIconsReady: Promise<void[]> | undefined;
  let renderRuntimeReady: Promise<void> | undefined;
  archive["README.txt"] = "Serve this folder with a local web server, for example: python -m http.server 8000\nThen open http://localhost:8000 in your browser.\n";
  return async (title: string, shader: string, tweaks: unknown, folder: string, aspect: number | null = null, creator = "Unknown", note = "", demoOptions?: { id: string; onError(cause: unknown, source: string, include?: boolean): void }): Promise<Set<string>> => {
    signal?.throwIfAborted();
    if (!(zip instanceof ZipSizeEstimate)) await (viewerIconsReady ??= trackAssetDownload(progress, () => Promise.all([...iconPaths].map(async path => {
      const response = await fetch(path, { signal });
      if (!response.ok) throw new Error(`Unable to export playback icon: ${path}`);
      archive[`css/${decodeURIComponent(path.slice(1))}`] = new Uint8Array(await response.arrayBuffer());
    }))).catch(cause => {
      viewerIconsReady = undefined;
      throw cause;
    }));
    await (renderRuntimeReady ??= trackAssetDownload(progress, async () => {
      const { default: runtime } = await import("virtual:export-demo-runtime");
      signal.throwIfAborted();
      for (const path of runtime.sketchFiles) {
        const file = runtime.files[path];
        archive[path] ??= "text" in file ? file.text : Uint8Array.from(atob(file.base64), character => character.charCodeAt(0));
      }
    }).catch(cause => {
      renderRuntimeReady = undefined;
      throw cause;
    }));
    await loadDepotTextures();
    signal?.throwIfAborted();
    const payload = tweaks as TweaksFile;
    const localIncludes = demoOptions ? sketchIncludeFiles[demoOptions.id] : undefined;
    const parser = new UniformParser(expandIncludes(shader, localIncludes));
    const saved = savedUniforms(parser, payload);
    const uniforms = parser.textures;
    const uniformKinds = new Map<string, boolean>(uniforms.map(({ folder, name }) => [`${folder} / ${name}`, name.startsWith("u_audio_")] as const));
    const textures: Record<string, { url: string; colorSpace?: string; hdr?: boolean; audio?: ReturnType<typeof audioSettings> }> = {};
    const usedAssets = new Set<string>();
    const shaderFolder = `${folder}/`;
    const assetPrefix = "../".repeat(folder.split("/").length);
    const originalURLs: Record<string, string[]> = {};
    const failedMedia = new Set<string>();
    function missingMedia(key: string, source: string, cause: unknown): string {
      if (!demoOptions || signal.aborted || (cause instanceof ExportCancelled || cause instanceof ExportMemoryLimit)) throw cause;
      if (!failedMedia.has(key)) {
        demoOptions.onError(cause, source);
        failedMedia.add(key);
      }
      return "";
    }
    async function packageSketchMedia(source: string, audio: boolean): Promise<string> {
      const key = `${audio ? "audio" : "texture"}:${source}`;
      if (failedMedia.has(key)) return "";
      const path = await packageMedia(source, audio, folder).catch(cause => missingMedia(key, source, cause));
      if (!path) return "";
      if (externalMediaUrl.test(source)) {
        const urls = originalURLs[path] ??= [];
        if (!urls.includes(source)) urls.push(source);
      }
      return "./" + encodeExportPath(path.slice(shaderFolder.length));
    }
    const libraryTextures: Record<string, { url: string; colorSpace?: string }> = Object.create(null);
    const sourceDefaults: Record<string, string> = Object.create(null);
    async function packageLibrary(key: string) {
      const existing = libraryTextures[key];
      if (existing) return existing;
      const bundled = await libraryAsset(key)
        .then(entry => ({ ...entry, url: assetPrefix + encodeExportPath(entry.url) }))
        .catch(cause => ({ url: missingMedia(`library:${key}`, key, cause) }));
      libraryTextures[key] = bundled;
      if (bundled.url) usedAssets.add(key);
      return bundled;
    }
    for (const texture of uniforms) {
      if (demoOptions && texture.defaultKey && (externalMediaUrl.test(texture.defaultKey) || inlineMediaUrl.test(texture.defaultKey))) {
        const audio = texture.name.startsWith("u_audio_");
        sourceDefaults[texture.defaultKey] = await packageSketchMedia(texture.defaultKey, audio) || (audio ? "" : DEFAULT_TEXTURE_KEY);
      } else if (demoOptions && !texture.name.startsWith("u_audio_")) {
        await packageLibrary(texture.defaultKey ?? DEFAULT_TEXTURE_KEY);
      }
      if (texture.name.startsWith("u_audio_")) {
        const audio = audioSettings(saved[texture.name]);
        const external = externalMediaUrl.test(audio.source);
        if (external || inlineMediaUrl.test(audio.source)) {
          audio.source = await packageSketchMedia(audio.source, true);
        }
        if (audio.source.startsWith("./assets/")) usedAssets.add(audio.source);
        textures[texture.name] = { url: audio.source, audio };
        continue;
      }
      const key = saved[texture.name] as string;
      if (externalMediaUrl.test(key) || inlineMediaUrl.test(key)) {
        textures[texture.name] = { url: await packageSketchMedia(key, false) };
        if (textures[texture.name].url) usedAssets.add(textures[texture.name].url);
      } else {
        textures[texture.name] = await packageLibrary(key);
      }
    }
    const copied = new Set<string>();
    const copyIncludes = (source: string, depth = 0) => {
      for (const match of source.matchAll(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/gm)) {
        const name = match[1];
        if (copied.has(name)) continue;
        if (depth > 16) throw new Error("Shader includes exceed maximum depth");
        if (name.split(/[\\/]/).some(part => !part || part === "." || part === "..") || name.includes(":")) throw new Error(`Invalid shader include path: ${name}`);
        const content = localIncludes?.[name] ?? includeFiles[`./includes/${name}`] ?? includes[name];
        if (content === undefined) {
          const cause = new Error(`Unable to export shader include: ${name}`);
          if (!demoOptions) throw cause;
          demoOptions.onError(cause, name, true);
          continue;
        }
        copied.add(name);
        archive[`${shaderFolder}includes/${name}`] = content;
        copyIncludes(content, depth + 1);
      }
    };
    copyIncludes(`#include "common.frag"\n${shader}`);
    for (const [name, entry] of Object.entries(textures)) saved[name] = entry.audio ?? entry.url;
    const playback = normalizeSketchPlayback(payload.baseline);
    const config = {
      controls: parser.metas.filter(meta => !meta.runtime),
      title,
      includes: [...copied],
      audioCount: Object.values(textures).filter(entry => entry.audio?.source).length,
      playback,
      duration: playback.duration,
      saved,
      aspect: aspect ?? payload.baseline?.aspect ?? null,
      textures,
      ...(demoOptions ? { libraryTextures, sourceDefaults } : {}),
    };
    const exportedTweaks = structuredClone(tweaks as TweaksFile);
    const tweaksPath = `${shaderFolder}tweaks.json`;
    const conversions: Record<string, string> = {};
    const pointerPart = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");
    async function rewriteSources(values: Record<string, unknown>, pointer: string, parent = ""): Promise<void> {
      for (const [key, value] of Object.entries(values)) {
        const uniformPath = parent ? `${parent} / ${key}` : key;
        const valuePointer = `${pointer}/${pointerPart(key)}`;
        const isAudio = uniformKinds.get(uniformPath);
        if (isAudio === undefined) {
          if (value && typeof value === "object" && !Array.isArray(value)) {
            await rewriteSources(value as Record<string, unknown>, valuePointer, uniformPath);
          }
          continue;
        }
        const settings = isAudio && value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
        const source = settings ? settings.source : value;
        if (typeof source !== "string") continue;
        if (!(externalMediaUrl.test(source) || inlineMediaUrl.test(source))) {
          if (demoOptions && !isAudio) await packageLibrary(source);
          continue;
        }
        const local = await packageSketchMedia(source, isAudio);
        if (externalMediaUrl.test(source)) conversions[settings ? `${valuePointer}/source` : valuePointer] = source;
        if (settings) settings.source = local;
        else values[key] = local || (isAudio ? "" : DEFAULT_TEXTURE_KEY);
      }
    }
    await rewriteSources(exportedTweaks.baseline?.sketch ?? {}, "/baseline/sketch");
    if (demoOptions) await rewriteSources(exportedTweaks.baseline?.passes ?? {}, "/baseline/passes");
    for (const [name, variation] of Object.entries(exportedTweaks.variations ?? {})) {
      const pointer = `/variations/${pointerPart(name)}`;
      await rewriteSources(variation.sketch ?? {}, `${pointer}/sketch`);
      if (!demoOptions) continue;
      for (const [timelineIndex, timeline] of (variation.timelines ?? []).entries()) {
        for (const [frameIndex, frame] of timeline.keyframes.entries()) {
          await rewriteSources(frame.values, `${pointer}/timelines/${timelineIndex}/keyframes/${frameIndex}/values`);
        }
      }
    }
    signal?.throwIfAborted();
    if (Object.keys(originalURLs).length) {
      const tweakSources = Object.keys(conversions).length ? { [tweaksPath]: conversions } : {};
      archive[`${shaderFolder}export-metadata.json`] = JSON.stringify({ originalURLs, tweakSources }, null, 2);
    }
    const shaderPath = `${shaderFolder}shader.frag`;
    archive[shaderPath] = shader;
    archive[tweaksPath] = JSON.stringify({ ...exportedTweaks, exportPlayer: config }, null, 2);
    archive[`${shaderFolder}index.html`] = sketchExportHtml(title, "shader.frag", assetPrefix, version);
    const credits = [`Sketch: ${title}`, `Created by: ${creator}`];
    if (note.trim()) credits.push("", "Notes", note.trim());
    credits.push(...formatAssetCredits(usedAssets));
    archive[`${shaderFolder}credits.txt`] = `${credits.join("\n")}\n`;
    if (payload.baseline?.twoPass || payload.baseline?.frameFeedback) {
      const warning = `${title}: standalone export does not support second-pass or previous-frame feedback yet. The sketch is included, but may look different.`;
      warnings.push(warning);
      archive["export-warnings.txt"] = warnings.join("\n");
      if (!demoOptions) onWarning(warning);
    }
    return usedAssets;
  };
}

export function formatAssetCredits(usedAssets: Iterable<string>): string[] {
  const credits: string[] = [];
  credits.push("", "Third party content:");
  const packs = new Map<ReturnType<typeof getPack>, string[]>();
  for (const key of usedAssets) {
    const normalizedKey = key.replace(/\.(webp|avif|jpe?g)$/i, ".png");
    const pack = getPack(normalizedKey) ?? getPack(`${normalizedKey}.png`);
    const files = packs.get(pack) ?? [];
    files.push(key);
    packs.set(pack, files);
  }
  if (!packs.size) credits.push("None");
  for (const [pack, files] of packs) {
    if (pack) {
      const attribution = [pack.title, pack.author, `License ${pack.license || "unspecified"}`].filter(Boolean).join(", ");
      credits.push("", `- ${attribution}.${pack.url ? ` (${pack.url})` : ""}`);
      if (pack.requiresNotice) credits.push(pack.requiresNotice);
    }
    credits.push("  Files:", ...files.map(file => `  - ${file}`));
  }
  return credits;
}

export async function packageSketchThumbnail(zip: ExportArchive, url: string | null | undefined, folder: string, signal: AbortSignal, progress?: ExportAssetProgress): Promise<boolean> {
  if (!url) return false;
  return trackAssetDownload(progress, async () => {
    const response = zip instanceof ZipSizeEstimate ? await fetchExportHead(url, signal) : await fetch(url, { signal });
    if (!response.ok) {
      if (zip instanceof ZipSizeEstimate) return false;
      throw new Error(`Unable to export thumbnail: ${response.status}`);
    }
    await packageResponse(zip, `${folder}/thumbnail.jpg`, response, signal);
    return true;
  });
}

export function encodeExportPath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export function galleryExportHtml(entries: Array<{ title: string; folder: string; thumbnail: boolean; type?: "demo" }>): string {
  const section = (title: string, group: typeof entries) => {
    if (!group.length) return "";
    const cards = group.map(({ title, folder, thumbnail }) => {
      const path = encodeExportPath(folder);
      return `        <a href="${path}/index.html">
          ${thumbnail ? `<img src="${path}/thumbnail.jpg" alt="">` : "<div></div>"}
          <strong>${escapeHtml(title)}</strong>
        </a>`;
    }).join("\n");
    return `      <h2>${title}</h2>
      <section>
${cards}
      </section>`;
  };
  const groups = [
    section("Demos", entries.filter(entry => entry.type === "demo")),
    section("Sketches", entries.filter(entry => entry.type !== "demo")),
  ].filter(Boolean).join("\n");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>My Shaders</title>
    <link rel="stylesheet" href="css/viewer.css">
  </head>
  <body class="export-gallery">
    <main>
      <h1>My Shaders</h1>
${groups}
    </main>
  </body>
</html>
`;
}
