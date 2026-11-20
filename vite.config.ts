import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { defineConfig } from "vite";
import { build as bundleExportRuntime, transform } from "esbuild";
import ts from "typescript";

// The plugin owns everything the shader library needs: discovering the
// sketches under src/projects, the dev-server endpoints the tweaks panel
// saves through, GLSL hot-swapping, and the resolve/optimizeDeps settings the
// package requires. Only this app's own dev-server preferences live here.
//
// Where the library comes from is decided by whether a sibling checkout
// exists, rather than by editing package.json and remembering to change it
// back:
//
//   here      ../shaderlibrary is present, so build straight from the working
//             copy. Library edits show up with no push and no lib:update, and
//             that includes the dev-server plugin itself — an endpoint added
//             to it works on the next restart.
//   deployed  no sibling, so the package resolves normally: the commit the
//             lockfile pins, fetched from GitHub. `pnpm run lib:update` is
//             what moves that pin when a deploy should pick library work up.
//
// The consequence worth knowing: locally the app builds whatever is in the
// working copy, committed or not. That is the point, but it does mean a broken
// intermediate state in the library breaks the app immediately.
const here = path.dirname(fileURLToPath(import.meta.url));
const localLib = path.resolve(here, "src/shaderlibrary");
const apiTarget = process.env.DEV_API_TARGET ?? "http://127.0.0.1:8788";
const exportPlayerHelpers = {
  "exportGif.ts": ["createExportGif"],
  "exportPanel.ts": ["createExportPanel"],
  "exportPlayback.ts": ["createExportPlayback"],
  "shaderlibrary/Interaction.ts": ["KEY_CODES", "createInteraction"],
  "shaderlibrary/masterVolume.ts": ["configureMasterVolume"],
  "shaderlibrary/sketchSettings.ts": ["normalizeSketchPlayback", "sketchPlaybackFade"],
  "shaderlibrary/timeControls.ts": ["setupKioskIdle", "configureTimeControls"],
  "shaderlibrary/utils/audioTextures.ts": ["createAudioRuntime"],
  "shaderlibrary/utils/audioWindow.ts": ["createAudioWindow"],
  "shaderlibrary/utils/sketchFraming.ts": ["sketchFrameSize"],
};

async function exportPlayerSource(watch: (file: string) => void): Promise<string> {
  const helpers = await Promise.all(Object.entries(exportPlayerHelpers).map(async ([filename, names]) => {
    const file = path.join(here, "src", filename);
    watch(file);
    const source = ts.createSourceFile(file, await readFile(file, "utf8"), ts.ScriptTarget.Latest);
    const wanted = new Set(names);
    const declarations: string[] = [];
    for (const statement of source.statements) {
      const name = ts.isFunctionDeclaration(statement) ? statement.name?.getText(source)
        : ts.isVariableStatement(statement) ? statement.declarationList.declarations[0]?.name.getText(source)
        : undefined;
      if (name && wanted.delete(name)) declarations.push(statement.getText(source).replace(/^export\s+/, ""));
    }
    if (wanted.size) throw new Error(`Missing standalone player helpers in ${filename}: ${[...wanted].join(", ")}`);
    return declarations.join("\n\n");
  }));
  const player = path.join(here, "src/exportPlayer.js");
  watch(player);
  const source = [await readFile(player, "utf8"), ...helpers].join("\n\n");
  return (await transform(source, { loader: "ts", target: "es2023" })).code.replace(/\/\* @__PURE__ \*\/ /g, "");
}

// A static import would resolve through node_modules before any of the above
// could run, so the plugin is pulled in dynamically to honour the same choice.
// The local path has to go through pathToFileURL: Node's ESM loader reads a
// bare `E:\...` as the URL scheme `e:` and refuses it (ERR_UNSUPPORTED_ESM_URL_SCHEME).
const { default: shaderLibrary } = await import(
  pathToFileURL(path.join(localLib, "vite/index.js")).href
);

// Only the three shapes the app actually imports. `/vite` is listed for
// completeness; the plugin above is the only thing that asks for it, and it
// has already been resolved by then.
const localAliases = [
  {
    find: /^@fernantastic\/shaderlibrary$/,
    replacement: path.join(localLib, "ShaderLibrary.ts"),
  },
  {
    find: /^@fernantastic\/shaderlibrary\/vite$/,
    replacement: path.join(localLib, "vite/index.js"),
  },
  {
    find: /^@fernantastic\/shaderlibrary\/(.*)$/,
    replacement: path.join(localLib, "$1.ts"),
  },
];

export default defineConfig({
  // Texture URLs come from the repository manifests and their external R2 base URL.
  plugins: [shaderLibrary(), {
    name: "standalone-player",
    resolveId(id) { if (id === "virtual:export-player" || id === "virtual:export-gif-decoder" || id === "virtual:export-audio-reader" || id === "virtual:audio-decoder-worker") return `\0${id}`; },
    async load(id) {
      if (id === "\0virtual:export-player") {
        return `export default ${JSON.stringify(await exportPlayerSource(file => this.addWatchFile(file)))};`;
      }
      if (id !== "\0virtual:export-gif-decoder" && id !== "\0virtual:export-audio-reader" && id !== "\0virtual:audio-decoder-worker") return;
      const workerPath = path.join(here, "src/shaderlibrary/utils/audioDecodeWorker.ts");
      this.addWatchFile(workerPath);
      const worker = id === "\0virtual:export-audio-reader" || id === "\0virtual:audio-decoder-worker"
        ? await bundleExportRuntime({ entryPoints: [workerPath], bundle: true, write: false, format: "iife", platform: "browser", minify: id === "\0virtual:audio-decoder-worker" }) : null;
      if (id === "\0virtual:audio-decoder-worker") return `export default ${JSON.stringify(worker!.outputFiles[0].text)};`;
      const audio = id === "\0virtual:export-audio-reader";
      if (audio) {
        this.addWatchFile(path.join(here, "src/shaderlibrary/utils/audioReader.ts"));
        this.addWatchFile(path.join(here, "src/shaderlibrary/utils/audioDecoder.ts"));
      }
      const result = await bundleExportRuntime({
        stdin: { contents: audio ? 'export { AudioReader } from "./src/shaderlibrary/utils/audioReader.ts";' : 'export { parseGIF, decompressFrames } from "gifuct-js";', resolveDir: here },
        bundle: true,
        write: false,
        format: "iife",
        globalName: audio ? "restofusAudioReader" : "restofusGifCodec",
        plugins: audio ? [{ name: "audio-decoder-worker", setup(build) {
          build.onResolve({ filter: /^virtual:audio-decoder-worker$/ }, () => ({ path: "audio-decoder-worker", namespace: "audio-decoder-worker" }));
          build.onLoad({ filter: /.*/, namespace: "audio-decoder-worker" }, () => ({ contents: "export default restofusAudioWorkerSource;", loader: "js" }));
        } }] : [],
      });
      const workerSource = worker?.outputFiles[0].text.replace(/[\\`]|\$\{/g, "\\$&");
      const source = workerSource
        ? `const restofusAudioWorkerSource = \`\n${workerSource}\`;\n\n${result.outputFiles[0].text}`
        : result.outputFiles[0].text;
      return `export default ${JSON.stringify(source)};`;
    },
  }],
  // Merged with the plugin's own aliases rather than replacing them — it adds
  // the vendored `tweaks` specifier, which the library cannot load without.
  //
  // `dedupe` matters only in local mode: the sibling checkout resolves bare
  // imports through its own node_modules, so without this the bundle would
  // carry two copies of three — and a Mesh built by the library would fail
  // every instanceof check in the app.
  resolve: {
    alias: localAliases,
    dedupe: ["three", "delaunator"],
  },
  optimizeDeps: {
    include: [
      "monaco-editor/esm/vs/editor/editor.api.js",
      "monaco-editor/esm/vs/editor/contrib/wordOperations/browser/wordOperations.js",
      "monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js",
      "monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js",
      "monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js",
      "monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController.js",
      "monaco-editor/esm/vs/editor/contrib/parameterHints/browser/parameterHints.js",
      "mediabunny",
      "gifuct-js",
      "apng-js",
      "wasm-webp/dist/esm/webp-wasm.js",
      "y-monaco",
      "yjs",
      "y-websocket",
    ],
    exclude: [],
    force: true,
  },
  cacheDir: "node_modules/.vite/restofus-tool-online",
  build: {
    outDir: "dist",
    assetsDir: "assets",
  },
  server: {
    host: true,
    allowedHosts: true,
    port: 3001,
    proxy: {
      "/api": {
        target: apiTarget,
        changeOrigin: true,
        ws: true,
      },
    },
    // No auto-open: `pnpm dev` prints the URL and leaves the browser alone.
    open: false,
  },
});
