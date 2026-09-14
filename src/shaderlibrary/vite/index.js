// Vite plugin for host apps. Everything a project needs to run the shader
// library lives here, so an app's vite.config.ts is just `plugins:
// [shaderLibrary()]` plus whatever it wants for its own dev server.
//
// Plain JavaScript on purpose: Vite loads config files through Node, and how
// an imported *package* gets treated (bundled vs. left for Node to import at
// runtime) varies. Shipping JS means neither path can trip over TypeScript
// syntax. Types live alongside in index.d.ts.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PACKAGE_NAME = "@fernantastic/shaderlibrary";

/**
 * This package's own runtime dependencies.
 *
 * They are only reachable *through* the excluded package, so Vite's scanner
 * never sees them at startup and discovers each one mid-session instead —
 * every discovery triggering a re-optimize and a full page reload that eats
 * whatever you were editing. Excluding them means they are never optimized,
 * so they are never discovered late either.
 *
 * Listing them here rather than in optimizeDeps.include is deliberate:
 * include demands that the *app* resolve each name, and under pnpm these are
 * dependencies of this package, not of the app. That produced "Failed to
 * resolve dependency ... present in optimizeDeps.include" on startup, and
 * whether it resolved at all came down to hoisting.
 *
 * The cost is that these are served as their own modules in dev rather than
 * one pre-bundled file each. That is a slower first load, which is a far
 * better trade than a reload mid-edit.
 */
const PACKAGE_DEPS = [
  "monaco-editor",
  "mediabunny",
  "delaunator",
];

const VIRTUAL_ID = "virtual:shaderlibrary/host-projects";
const RESOLVED_VIRTUAL_ID = "\0" + VIRTUAL_ID;

/** Strip a leading "./" and any trailing "/" so a configured dir composes
 *  cleanly into a glob pattern. */
function normalizeDir(dir) {
  return dir.replace(/^\.\//, "").replace(/\/+$/, "");
}

/**
 * Read a project's experiments dir name from its project.json, defaulting to
 * "experiments" the same way Registry.ts does.
 */
function experimentsDirOf(projectDir) {
  const metaPath = path.join(projectDir, "project.json");
  if (!fs.existsSync(metaPath)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    return normalizeDir(meta.experimentsPath ?? "./experiments");
  } catch {
    return "experiments";
  }
}

/**
 * Resolve an experiment id to its directory on disk, checking the host app's
 * projects first and then the ones this package ships. Used by the dev-server
 * save endpoints, which write tweaks.json and thumbnail.jpg next to a sketch.
 */
function findExperimentDir(id, projectRoots) {
  for (const projectsRoot of projectRoots) {
    if (!fs.existsSync(projectsRoot)) continue;
    for (const projectId of fs.readdirSync(projectsRoot)) {
      const projectDir = path.join(projectsRoot, projectId);
      const experimentsPath = experimentsDirOf(projectDir);
      if (!experimentsPath) continue;
      const dir = path.resolve(projectDir, experimentsPath, id);
      if (fs.existsSync(dir)) return dir;
    }
  }
  return null;
}

/** Collect a request body, then hand it to `done` parsed as JSON. */
function readJsonBody(req, res, done) {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    try {
      done(JSON.parse(body));
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(payload));
}

/**
 * Dev-only client shim: forwards a remote browser's console to the terminal.
 *
 * Safari's Web Inspector needs a Mac, so a phone hitting the dev server over
 * the LAN has no console anyone at the keyboard can read — the only feedback
 * channel is the person holding it describing what they see. Vite already
 * forwards uncaught errors and unhandled rejections; this covers the rest:
 * console.*, plus the viewport metrics any layout question turns on and that
 * are otherwise guesswork from the device spec sheet (a phone's nominal CSS
 * size is not what the page gets once browser chrome and safe-area insets are
 * taken out).
 *
 * Injected by transformIndexHtml in serve mode only, so a production build
 * never contains it.
 */
const CLIENT_LOG_SHIM = `
(() => {
  const ENDPOINT = "/api/client-log";
  const LEVELS = ["log", "info", "warn", "error", "debug"];
  const original = {};
  let queue = [];
  let timer = 0;
  let sending = false;

  const format = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || (v.name + ": " + v.message);
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  };

  const flush = () => {
    timer = 0;
    if (!queue.length || sending) return;
    const entries = queue;
    queue = [];
    sending = true;
    // Failures are swallowed on purpose, and never through console.*: routing
    // a transport error back through the patched console would queue another
    // entry and loop.
    fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: entries }),
      keepalive: true,
    }).catch(() => {}).then(() => {
      sending = false;
      if (queue.length) schedule();
    });
  };

  // Batched rather than one request per call: a sketch logging per frame would
  // otherwise open a request per frame and stall the thing being measured.
  const schedule = () => { if (!timer) timer = setTimeout(flush, 250); };

  const post = (level, text) => {
    // A runaway loop should degrade to dropped lines, not unbounded memory.
    if (queue.length > 200) return;
    queue.push({ level: level, text: text });
    schedule();
  };

  for (const level of LEVELS) {
    original[level] = console[level].bind(console);
    console[level] = function () {
      const args = Array.prototype.slice.call(arguments);
      original[level].apply(null, args);
      post(level, args.map(format).join(" "));
    };
  }

  // env() is not readable from JS, so it is parked on custom properties first.
  const style = document.createElement("style");
  style.textContent = ":root{" +
    "--sa-t:env(safe-area-inset-top,0px);--sa-r:env(safe-area-inset-right,0px);" +
    "--sa-b:env(safe-area-inset-bottom,0px);--sa-l:env(safe-area-inset-left,0px)}";
  document.head.appendChild(style);

  const metrics = () => {
    const cs = getComputedStyle(document.documentElement);
    const sa = ["--sa-t", "--sa-r", "--sa-b", "--sa-l"]
      .map((n) => cs.getPropertyValue(n).trim() || "0px").join(" ");
    const vv = window.visualViewport;
    return [
      "layout " + window.innerWidth + "x" + window.innerHeight,
      "visual " + (vv ? Math.round(vv.width) + "x" + Math.round(vv.height) : "n/a"),
      "screen " + screen.width + "x" + screen.height,
      "dpr " + window.devicePixelRatio,
      "rem " + cs.fontSize,
      "safe-area(t r b l) " + sa,
      "orientation " + (window.innerWidth >= window.innerHeight ? "landscape" : "portrait"),
    ].join(" | ");
  };

  let vpTimer = 0;
  const reportViewport = () => {
    clearTimeout(vpTimer);
    // Debounced: iOS fires a burst of resizes while the URL bar animates, and
    // only the settled value is worth reading.
    vpTimer = setTimeout(() => post("viewport", metrics()), 300);
  };

  addEventListener("resize", reportViewport);
  addEventListener("orientationchange", reportViewport);
  if (window.visualViewport) {
    visualViewport.addEventListener("resize", reportViewport);
  }
  post("viewport", metrics());
})();
`;

/** Experiment ids reach the filesystem, so keep them to a single path segment. */
function isSafeId(id) {
  return typeof id === "string" && /^[\w.-]+$/.test(id) && id !== "." && id !== "..";
}

/** Starting point for a sketch made from the browser. Deliberately the same
 *  shape the docs describe: an annotated uniform, so the tweaks panel has a
 *  control the moment it opens. */
const NEW_SHADER = `#include "common.frag"

uniform float u_scale;   // 3.0 [0.5, 12.0]
uniform vec3 u_colA;     // (0.1, 0.2, 0.4) [0, 1]
uniform vec3 u_colB;     // (0.9, 0.6, 0.3) [0, 1]

void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 st = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);

    float d = length(st) * u_scale;
    vec3 col = mix(u_colA, u_colB, fract(d));
    fragColor = vec4(col, 1.0);
}
`;

function newSketchSource(id, date) {
  return `import { Experiment } from "@fernantastic/shaderlibrary/Experiment";
import type { ExperimentContext } from "@fernantastic/shaderlibrary/Experiment";
import frag from "./shader.frag?raw";

export default class Sketch extends Experiment {
  static readonly sketchParams = {
    ...Experiment.sketchParams,
    draft: false,
    date: "${date}",
    name: "${id}",
    desc: "",
  };

  private ctx!: ExperimentContext;

  init(ctx: ExperimentContext): void {
    this.ctx = ctx;
    ctx.canvas.loadShader(frag);
  }

  update(_time: number, _delta: number): void {
    void this.ctx;
  }
}
`;
}

/** Editable source extensions. Anything else is refused by the save endpoint.
 *  .ts is here for the sketch tab, which rewrites a sketch's sketchParams;
 *  containment inside the project roots is what actually keeps this endpoint
 *  from being a general-purpose file writer. */
const EDITABLE_EXT = /\.(frag|vert|glsl|ts)$/;

/**
 * Resolve a repo-relative source path from the browser to an absolute path,
 * or null if it escapes.
 *
 * The code panel sends back paths the registry gave it, but this is a write
 * endpoint reachable by anything that can talk to the dev server, so the path
 * is re-derived here rather than trusted: it must resolve inside one of the
 * known project roots and end in an editable shader extension. That makes
 * "../../../.zshrc" fail on containment, not on pattern-matching.
 */
function resolveSourcePath(relPath, root, projectRoots) {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\0")) return null;
  if (!EDITABLE_EXT.test(relPath)) return null;
  const abs = path.resolve(root, relPath);
  const inAllowedRoot = projectRoots.some((dir) => {
    const base = path.resolve(dir);
    return abs === base || abs.startsWith(base + path.sep);
  });
  if (!inAllowedRoot) return null;
  // The panel only ever edits files that already exist; refusing to create new
  // ones keeps this endpoint from being a general-purpose file writer.
  if (!fs.existsSync(abs)) return null;
  return abs;
}

/**
 * @param {{ projects?: string, buildTarget?: string }} [options]
 */
export default function shaderLibrary(options = {}) {
  const projectsDir = normalizeDir(options.projects ?? "src/projects");
  const buildTarget = options.buildTarget ?? "es2022";

  /** Absolute path to the host's projects dir, filled in once config resolves. */
  let hostProjectsRoot = "";
  /** Both roots the save endpoints and the registry care about. */
  let projectRoots = [];
  /** The app's Vite root, which repo-relative save paths resolve against. */
  let viteRoot = process.cwd();

  return {
    name: "shader-library",

    // `ctx.server` is only set when Vite is serving, so the console bridge is
    // absent from `vite build` output without needing an apply/mode check.
    transformIndexHtml(html, ctx) {
      if (!ctx.server) return;
      return [
        {
          tag: "script",
          attrs: { type: "module" },
          children: CLIENT_LOG_SHIM,
          injectTo: "head-prepend",
        },
      ];
    },

    config(userConfig) {
      const root = userConfig.root
        ? path.resolve(userConfig.root)
        : process.cwd();
      return {
        resolve: {
          alias: [
            {
              // The vendored tweaks GUI, which library modules import as a
              // bare `tweaks` specifier.
              find: "tweaks",
              replacement: path.join(
                PACKAGE_ROOT,
                "src/thirdparty/tweaks/tweaks",
              ),
            },
          ],
        },
        optimizeDeps: {
          // This package ships raw TypeScript with ?raw shader imports and
          // import.meta.glob. The dependency pre-bundler handles none of that
          // — it fails outright trying to load the .frag files — so keep it in
          // the normal pipeline that already compiles the app's own src/.
          // Monaco is excluded rather than pre-bundled. It is reached only
          // through a dynamic import inside this package, so Vite cannot find
          // it by scanning — and left undeclared it gets discovered
          // mid-session, which triggers a re-optimize and a full page reload
          // the first time the code panel opens, losing whatever you were
          // editing.
          //
          // Naming it in optimizeDeps.include fixed the reload but demanded
          // that the *app* resolve "monaco-editor". Under pnpm it is a
          // dependency of this package, not of the app, so Vite reports
          // "Failed to resolve dependency ... present in optimizeDeps.include"
          // — and whether it resolves at all depends on hoisting, which is not
          // something to build on. Excluding it sidesteps resolution entirely:
          // an excluded dependency is never optimized, so it is never
          // discovered mid-session either, and no reload happens.
          //
          // The cost is that Monaco is served as its own many modules on first
          // open rather than one pre-bundled file. That is a dev-only cost, and
          // a slower first open beats a reload that eats your edits.
          exclude: [PACKAGE_NAME, ...PACKAGE_DEPS],
        },
        build: {
          // The library uses top-level await, which needs es2022 or newer.
          target: buildTarget,
        },
        server: {
          fs: {
            // When the app links this package to a sibling checkout rather
            // than installing it (the tight edit loop — see the README), the
            // package sits outside the app's root and Vite refuses to serve
            // from it, so its textures 403. Installed normally the package
            // path is redundant, since node_modules is already under the root.
            //
            // Setting `allow` replaces Vite's default rather than extending
            // it, so the app's own root has to be listed too or the app stops
            // being able to serve itself.
            allow: [root, PACKAGE_ROOT],
          },
        },
      };
    },

    configResolved(config) {
      viteRoot = config.root;
      hostProjectsRoot = path.resolve(config.root, projectsDir);
      projectRoots = [hostProjectsRoot, path.join(PACKAGE_ROOT, "projects")];
    },

    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED_VIRTUAL_ID;
      return null;
    },

    /**
     * The host app's sketches, handed to the library as glob records.
     *
     * This has to be generated rather than written by hand in the library:
     * Vite resolves import.meta.glob relative to the file it appears in, and
     * the library lives in node_modules, from where it cannot see the app's
     * source tree. Generating the module here puts the globs in a file whose
     * patterns are rooted at the app instead. Patterns start with "/", which
     * Vite reads as relative to the project root.
     */
    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return null;
      const base = `/${projectsDir}`;
      return [
        `export const rootPath = ${JSON.stringify(projectsDir)};`,
        `export const projectMeta = import.meta.glob(${JSON.stringify(base + "/*/project.json")}, { import: "default" });`,
        `export const includes = import.meta.glob(${JSON.stringify(base + "/*/**/*.frag")}, { query: "?raw", eager: false, import: "default" });`,
        `export const experiments = import.meta.glob(${JSON.stringify(base + "/*/**/index.ts")});`,
        `export const textures = import.meta.glob(${JSON.stringify(base + "/*/**/*.{webp,png,jpg,jpeg}")}, { query: "?url", eager: false, import: "default" });`,
        `export const thumbnails = import.meta.glob(${JSON.stringify(base + "/*/**/thumbnail.jpg")}, { query: "?url", eager: false, import: "default" });`,
        `export const tweaks = import.meta.glob(${JSON.stringify(base + "/*/**/tweaks.json")}, { eager: false, import: "default" });`,
        // Every editable shader source under the app's projects, as raw text.
        // Feeds the code panel's tabs; the .frag half overlaps `includes` on
        // purpose, since the panel wants a sketch's own shader.frag too.
        `export const sources = import.meta.glob(${JSON.stringify(base + "/*/**/*.{frag,vert,glsl}")}, { query: "?raw", eager: false, import: "default" });`,
      ].join("\n");
    },

    /**
     * Make a sketch's index.ts hot-swappable.
     *
     * Experiment modules are reached through a lazy import.meta.glob, so Vite
     * sees them as dynamically imported with nothing accepting them — and a
     * change to one falls back to reloading the whole page, losing the tweak
     * values, the timeline position and anything unsaved in the code panel.
     *
     * Appending an accept handler makes the module self-accepting, so Vite
     * swaps it in place and the library re-launches the sketch from the new
     * class. The event carries the folder name, which is the experiment id.
     */
    transform(code, id) {
      const f = id.replace(/\\/g, "/").split("?")[0];
      if (!f.startsWith(hostProjectsRoot.replace(/\\/g, "/"))) return null;
      if (!/\/index\.tsx?$/.test(f)) return null;

      const experimentId = path.basename(path.dirname(f));
      return {
        code:
          code +
          `\nif (import.meta.hot) {\n` +
          `  import.meta.hot.accept((mod) => {\n` +
          `    if (!mod || !mod.default) return;\n` +
          `    window.dispatchEvent(new CustomEvent("shaderlibrary:experiment-updated", {\n` +
          `      detail: { id: ${JSON.stringify(experimentId)}, ctor: mod.default },\n` +
          `    }));\n` +
          `  });\n` +
          `}\n`,
        map: null,
      };
    },

    configureServer(server) {
      // Adding or removing a sketch folder changes what the generated globs
      // match, but the virtual module has no file of its own for Vite to watch,
      // so invalidate it by hand and a new sketch shows up without a restart.
      //
      // Deliberately not server.watcher.add(hostProjectsRoot): the projects dir
      // is already under the Vite root and therefore already watched, and
      // adding a watched path a second time makes chokidar re-scan it and emit
      // "add" for every file that already exists — which fired this
      // invalidation on every startup and full-reloaded the page a beat after
      // it finished loading.
      const invalidateProjects = (file) => {
        if (!file.startsWith(hostProjectsRoot)) return;
        if (/[\\/]autosave-[1-5](?:[\\/]|$)/.test(file)) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_ID);
        if (!mod) return;
        server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.on("add", invalidateProjects);
      server.watcher.on("unlink", invalidateProjects);

      // Where the shim's batches land. Printed through Vite's own logger so
      // they interleave with its output rather than fighting it for the line.
      const LEVEL_COLOR = {
        error: "\x1b[31m",
        warn: "\x1b[33m",
        viewport: "\x1b[36m",
      };
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";

        if (url === "/api/client-log" && req.method === "POST") {
          readJsonBody(req, res, ({ entries }) => {
            for (const { level, text } of entries ?? []) {
              const color = LEVEL_COLOR[level] ?? "\x1b[90m";
              server.config.logger.info(
                `${color}[client:${level}]\x1b[0m ${text}`,
              );
            }
            sendJson(res, 200, { success: true });
          });
          return;
        }

        if (url === "/api/save-thumbnail" && req.method === "POST") {
          readJsonBody(req, res, ({ id, dataUrl }) => {
            if (!isSafeId(id)) return sendJson(res, 400, { error: "bad id" });
            const dir = findExperimentDir(id, projectRoots);
            if (!dir) return sendJson(res, 404, { error: "no such experiment" });
            const base64Data = String(dataUrl).replace(
              /^data:image\/jpeg;base64,/,
              "",
            );
            fs.writeFileSync(
              path.join(dir, "thumbnail.jpg"),
              base64Data,
              "base64",
            );
            sendJson(res, 200, { success: true });
          });
          return;
        }

        if (url.startsWith("/api/load-tweaks") && req.method === "GET") {
          const id = new URL(url, "http://localhost").searchParams.get("id");
          if (!isSafeId(id)) return sendJson(res, 400, { error: "bad id" });
          const dir = findExperimentDir(id, projectRoots);
          const file = dir ? path.join(dir, "tweaks.json") : null;
          if (!file || !fs.existsSync(file)) {
            return sendJson(res, 404, { error: "not found" });
          }
          res.statusCode = 200;
          res.setHeader("Content-Type", "application/json");
          res.end(fs.readFileSync(file, "utf8"));
          return;
        }

        // Read a source file straight off disk. The bundled glob copy would do
        // for the first open, but it goes stale the moment the file is edited
        // outside the browser — so the panel reads through here in dev and
        // only falls back to the bundle where no dev server exists.
        if (url.startsWith("/api/load-source") && req.method === "GET") {
          const rel = new URL(url, "http://localhost").searchParams.get("path");
          const abs = resolveSourcePath(rel, viteRoot, projectRoots);
          if (!abs) return sendJson(res, 400, { error: "bad path" });
          res.statusCode = 200;
          res.setHeader("Content-Type", "text/plain; charset=utf-8");
          // Marks the body as really having come from this middleware. A static
          // host with an SPA fallback answers unknown paths with index.html and
          // a 200, which the panel would otherwise open as the file's contents.
          res.setHeader("X-Source-From-Disk", "1");
          res.end(fs.readFileSync(abs, "utf8"));
          return;
        }

        // Create a new sketch on disk: the folder plus a minimal index.ts and
        // shader.frag. The watcher then invalidates the projects module and it
        // appears in the list without a restart.
        if (url === "/api/create-sketch" && req.method === "POST") {
          readJsonBody(req, res, ({ id, project }) => {
            if (!isSafeId(id)) return sendJson(res, 400, { error: "bad id" });

            const projects = fs.existsSync(hostProjectsRoot)
              ? fs.readdirSync(hostProjectsRoot).filter((d) =>
                  fs.existsSync(path.join(hostProjectsRoot, d, "project.json")),
                )
              : [];
            const projectId =
              project && projects.includes(project) ? project : projects[0];
            if (!projectId) {
              return sendJson(res, 404, { error: "no project to add to" });
            }

            const projectDir = path.join(hostProjectsRoot, projectId);
            const experimentsPath = experimentsDirOf(projectDir) ?? "experiments";
            const dir = path.join(projectDir, experimentsPath, id);
            if (fs.existsSync(dir)) {
              return sendJson(res, 409, { error: "a sketch with that id exists" });
            }

            const today = new Date();
            const date =
              `${today.getFullYear()}` +
              `${String(today.getMonth() + 1).padStart(2, "0")}` +
              `${String(today.getDate()).padStart(2, "0")}`;

            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
              path.join(dir, "shader.frag"),
              NEW_SHADER,
            );
            fs.writeFileSync(
              path.join(dir, "index.ts"),
              newSketchSource(id, date),
            );
            sendJson(res, 200, { success: true, id, project: projectId });
          });
          return;
        }

        // Save-as: the sketch's whole folder under a new id, then the caller's
        // live state written over the top.
        //
        // The copy is what makes this "everything" — thumbnail, any extra
        // shader, files the editor never opened — while `files` carries the
        // buffers that differ from disk and `tweaks` the panel and timeline
        // state that was never saved. Disk first, live state second, so the
        // unsaved version always wins.
        if (url === "/api/copy-sketch" && req.method === "POST") {
          readJsonBody(req, res, ({ from, to, files, tweaks, overwrite }) => {
            if (!isSafeId(from)) return sendJson(res, 400, { error: "bad source id" });
            if (!isSafeId(to)) return sendJson(res, 400, { error: "bad name" });
            if (from === to) return sendJson(res, 400, { error: "same name" });

            const isDefaultTemplate = from === "default";
            const src = isDefaultTemplate
              ? path.join(PACKAGE_ROOT, "assets", "default")
              : findExperimentDir(from, projectRoots);
            if (!src || !fs.existsSync(src)) return sendJson(res, 404, { error: "no such sketch" });
            let destinationRoot = path.dirname(src);
            if (isDefaultTemplate) {
              const projectDir = fs.existsSync(hostProjectsRoot)
                ? fs.readdirSync(hostProjectsRoot)
                  .map((projectId) => path.join(hostProjectsRoot, projectId))
                  .find((projectDir) => fs.existsSync(path.join(projectDir, "project.json")))
                : null;
              if (!projectDir) return sendJson(res, 404, { error: "no project to add to" });
              const experimentsPath = experimentsDirOf(projectDir) ?? "experiments";
              destinationRoot = path.join(projectDir, experimentsPath);
            }
            const dest = path.join(destinationRoot, to);
            const canOverwrite =
              isDefaultTemplate &&
              overwrite === true &&
              /^autosave-[1-5]$/.test(to);
            if (fs.existsSync(dest) && !canOverwrite) {
              return sendJson(res, 409, { error: `"${to}" already exists` });
            }

            // Vet every path before creating anything. A rejected request must
            // not leave a half-made sketch behind — the watcher would pick the
            // folder up and it would appear in the list as a real sketch.
            const entries = Object.entries(files ?? {});
            for (const [rel, content] of entries) {
              // Written relative to the sketch folder, so a path may not climb
              // out of it.
              const abs = path.resolve(dest, rel);
              if (
                typeof content !== "string" ||
                (abs !== dest && !abs.startsWith(dest + path.sep))
              ) {
                return sendJson(res, 400, { error: `bad file path: ${rel}` });
              }
            }

            try {
              fs.cpSync(src, dest, { recursive: true });

              for (const [rel, content] of entries) {
                const abs = path.resolve(dest, rel);
                fs.mkdirSync(path.dirname(abs), { recursive: true });
                fs.writeFileSync(abs, content);
              }

              if (tweaks) {
                fs.writeFileSync(
                  path.join(dest, "tweaks.json"),
                  JSON.stringify(tweaks, null, 2),
                );
              }

              // The sketch list shows `name`, so a copy that kept the
              // original's would be indistinguishable from it.
              const indexPath = path.join(dest, "index.ts");
              if (fs.existsSync(indexPath)) {
                const source = fs.readFileSync(indexPath, "utf8");
                fs.writeFileSync(
                  indexPath,
                  source.replace(/(\bname\s*:\s*)"[^"]*"/, `$1${JSON.stringify(to)}`),
                );
              }
            } catch (err) {
              // Don't leave half a sketch behind for the watcher to pick up.
              fs.rmSync(dest, { recursive: true, force: true });
              return sendJson(res, 500, { error: err.message });
            }

            sendJson(res, 200, { success: true, id: to });
          });
          return;
        }

        if (url === "/api/save-source" && req.method === "POST") {
          readJsonBody(req, res, ({ path: relPath, content }) => {
            const abs = resolveSourcePath(relPath, viteRoot, projectRoots);
            if (!abs) return sendJson(res, 400, { error: "bad path" });
            if (typeof content !== "string") {
              return sendJson(res, 400, { error: "bad content" });
            }
            fs.writeFileSync(abs, content);
            sendJson(res, 200, { success: true });
          });
          return;
        }

        if (url === "/api/save-tweaks" && req.method === "POST") {
          readJsonBody(req, res, ({ experimentId, data }) => {
            if (!isSafeId(experimentId)) {
              return sendJson(res, 400, { error: "bad experimentId" });
            }
            const dir = findExperimentDir(experimentId, projectRoots);
            if (!dir) return sendJson(res, 404, { error: "no such experiment" });
            fs.writeFileSync(
              path.join(dir, "tweaks.json"),
              JSON.stringify(data, null, 2),
            );
            sendJson(res, 200, { success: true });
          });
          return;
        }

        next();
      });
    },

    async handleHotUpdate({ file, server, read }) {
      const f = file.replace(/\\/g, "/");

      // Saving from the Tweaks panel writes <experiment-dir>/tweaks.json, and
      // the screenshot button writes thumbnail.jpg. Both are in the module
      // graph via the generated globs, so Vite would full-reload on every
      // Save — while the page already holds the state it just saved. Returning
      // [] means "nothing to update", so no reload.
      if (/\/(tweaks\.json|thumbnail\.jpg)$/.test(f)) return [];

      // Shaders hot-swap through a custom event rather than a module update:
      // the page recompiles the program in place and keeps the sketch running.
      if (f.endsWith(".frag")) {
        const content = await read();
        const relativePath = path
          .relative(process.cwd(), file)
          .replace(/\\/g, "/");
        (server.hot ?? server.ws).send({
          type: "custom",
          event: "shader-update",
          data: { path: relativePath, content },
        });
        return [];
      }
    },
  };
}
