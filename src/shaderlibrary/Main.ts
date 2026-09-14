import "./style.css";
import { Audio } from "./Audio";
import { Input } from "./Input";
import { Experiment } from "./Experiment";
import type { SketchParams } from "./Experiment";
import {
  ShaderCanvas,
  includeFiles,
  sketchIncludeFiles,
  registerProjectIncludes,
  registerSketchIncludes,
} from "./ShaderCanvas";
import {
  categoryOrder,
  experiments,
  projects,
  type ExperimentClass,
  type ExperimentDefinition,
} from "./Registry";
import { hostProjects } from "./HostProjects";
import {
  autoLengthFrom,
  captureStill,
  captureToGif,
  captureToMp4,
  effectiveSize,
  type CaptureSettings,
} from "./capture/capture";

import * as Debug from "./Debug";
import type { SnapshotTimeline } from "./tweaking/timeline/SnapshotTimeline";
import { Tweaking } from "./tweaking/Tweaking";
import { setRuntimeTweaksFile, type TweaksFile } from "./tweaking/utils";
import type { CodePanelHandle } from "./editor/CodePanel";
import DefaultSketch from "./assets/default/index";
import defaultIndexSource from "./assets/default/index.ts?raw";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import defaultTweaks from "./assets/default/tweaks.json";

/** Per-sketch thumbnails, bundled as URLs. Written by the Tweaks panel's
 *  Screenshot button to `<experiment-dir>/thumbnail.jpg`.
 *  Lazy-loaded only when thumbnails are rendered. Built-in projects are
 *  globbed here; the host app's are injected (see HostProjects.ts). */
const thumbnailLoaders: Record<string, () => Promise<string>> = {
  ...import.meta.glob<string>("../projects/*/**/thumbnail.jpg", {
    eager: false,
    query: "?url",
    import: "default",
  }),
  ...hostProjects().thumbnails,
};
const cachedThumbnailUrls = new Map<string, string>();

async function thumbnailUrlFor(id: string): Promise<string | null> {
  if (cachedThumbnailUrls.has(id)) {
    return cachedThumbnailUrls.get(id)!;
  }
  for (const [path, loader] of Object.entries(thumbnailLoaders)) {
    if (path.endsWith(`/${id}/thumbnail.jpg`)) {
      const url = await loader();
      cachedThumbnailUrls.set(id, url);
      return url;
    }
  }
  return null;
}

// Global setting for thumbnail aspect ratio (width / height)
export const THUMBNAIL_ASPECT_RATIO = {
  width: 1,
  height: 1.3,
};

/** Multiplier for shader render resolution vs. page element size.
 *  1 = full resolution (slower), 0.5 = half resolution (faster). */
export const SHADER_PIXEL_SCALE = 0.5;

let timelinesEnabled = true;

async function loadFeatures(): Promise<void> {
  document.body.classList.add("codeeditor-show-uniform-values");
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}features.json`);
    if (!response.ok) return;
    const features = (await response.json()) as {
      timelines?: boolean;
      codeeditor?: { showUniformValuesInCode?: boolean };
    };
    timelinesEnabled = features.timelines !== false;
    document.body.classList.toggle(
      "codeeditor-show-uniform-values",
      features.codeeditor?.showUniformValuesInCode !== false,
    );
  } catch {
    timelinesEnabled = true;
  }
  document.body.classList.toggle("timelines-disabled", !timelinesEnabled);
}

/** DOM references the app shell (src/main.ts) looks up by id and hands in â€”
 *  this module is the reusable "library" half and shouldn't know about
 *  index.html's element ids directly. */
export interface MainAppContext {
  canvasEl: HTMLCanvasElement;
  loaderEl: HTMLDivElement;
  expListEl: HTMLDivElement;
  sortTrigger: HTMLButtonElement;
  sortMenu: HTMLDivElement;
  sortOptions: NodeListOf<HTMLButtonElement>;
  menuBtn: HTMLButtonElement;
  menuScrim: HTMLDivElement;
  menuBack: HTMLButtonElement;
  menuFullscreen: HTMLButtonElement;
  menuFullscreenSquare: HTMLButtonElement;
  menuPanels: HTMLButtonElement;
  menuTimeline: HTMLButtonElement;
  menuSketches: HTMLDivElement;
  menuClose: HTMLButtonElement;
  draftsBtn: HTMLButtonElement;
  infoBtn: HTMLButtonElement;
  infoModal: HTMLDivElement;
  modalTitle: HTMLHeadingElement;
  modalBody: HTMLDivElement;
  modalCloseBtn: HTMLButtonElement;
  insEl: HTMLDivElement;
  pauseBtn: HTMLButtonElement;
  touchBtn: HTMLButtonElement;
}

/**
 * Whether the loader lists drafts.
 *
 * Tri-state so the toggle stays useful in both modes: `all` forces them on,
 * `nodrafts` forces them off, and with neither it follows the mode â€” an
 * editing session is where drafts are the work in progress, a kiosk is where
 * they are noise. Without the explicit off-switch the button would be inert in
 * editing mode, since editing alone would already be enough to force it true.
 */
function getIsAll(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.has("all")) return true;
  if (params.has("nodrafts")) return false;
  return Debug.isEditing();
}

function createSketchGuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

const AUTOSAVE_SLOT_KEY = "shaderlibrary_autosave_slot";

function createNewSketch(shouldPushState = true): void {
  discardRuntimeSketch();
  const project = projects.find(
    (candidate) => !candidate.experimentsRootPath.startsWith("node_modules/"),
  );
  if (!project) {
    window.alert("Could not create the sketch: no project to add to");
    return;
  }

  const id = createSketchGuid();
  const today = new Date();
  const date =
    `${today.getFullYear()}` +
    `${String(today.getMonth() + 1).padStart(2, "0")}` +
    `${String(today.getDate()).padStart(2, "0")}`;
  const shaderPath = `${project.experimentsRootPath}/${id}/shader.frag`;
  const indexSource = defaultIndexSource
    .replace(/(\bname\s*:\s*)"[^"]*"/, `$1${JSON.stringify(id)}`)
    .replace(/(\bdate\s*:\s*)"[^"]*"/, `$1${JSON.stringify(date)}`);
  class RuntimeSketch extends DefaultSketch {
    static readonly sketchParams = {
      ...DefaultSketch.sketchParams,
      name: id,
      date,
    };
  }

  project.sourceLoaders[shaderPath] = async () => defaultShaderSource;
  setRuntimeTweaksFile(id, defaultTweaks as TweaksFile);
  cachedThumbnailUrls.set(id, defaultThumbnailUrl);
  const storedAutosaveSlot = Number(localStorage.getItem(AUTOSAVE_SLOT_KEY));
  runtimeSketch = {
    id,
    project,
    shaderPath,
    indexSource,
    autosaveSlot:
      Number.isInteger(storedAutosaveSlot) &&
      storedAutosaveSlot >= 1 &&
      storedAutosaveSlot <= 5
        ? storedAutosaveSlot
        : 0,
  };

  const url = new URL(window.location.href);
  url.searchParams.delete("exp");
  if (shouldPushState) history.pushState({}, "", url.toString());
  else history.replaceState({}, "", url.toString());

  void launch(
    {
      id,
      getExperimentCtor: async () => RuntimeSketch,
      name: id,
      category: RuntimeSketch.sketchParams.category ?? "",
      date,
      draft: true,
    },
    false,
  );
}

function setupNewSketchButton(): void {
  const btn = document.getElementById("new-sketch-btn");
  if (btn) {
    btn.classList.add("visible");
    btn.addEventListener("click", () => void createNewSketch());
  }

  const menuItem = document.getElementById("menu-new-sketch");
  if (menuItem) {
    menuItem.addEventListener("click", () => {
      setMenuOpen(false);
      void createNewSketch();
    });
    document.body.classList.add("can-create-sketch");
  }
}

/**
 * Everything the capture tab needs. Lives here rather than in the panel
 * because capture has to stop the render loop, which is this module's.
 */
function makeCaptureController() {
  let mirror: Window | null = null;
  let mirrorTimer: number | undefined;

  return {
    /** Force the render size, or null to follow the viewport again. */
    setSize(
      size: { width: number; height: number } | null,
      viewport: { x: number; y: number; w: number; h: number } | null = null,
    ): void {
      shaderCanvas?.setCaptureSize(size);
      shaderCanvas?.setCaptureViewport(size ? viewport : null);
      // Letterbox the on-screen canvas to the capture aspect so what you frame
      // is what gets recorded. The drawing buffer is already the capture size;
      // this only changes how it is laid out on screen.
      document
        .getElementById("canvas-parent")
        ?.classList.toggle("letterboxed", !!size);
      shaderCanvas?.resize();
    },

    /**
     * Frame the sketch at its own aspect, outside any capture.
     *
     * Derived from the space the canvas actually has rather than a fixed
     * resolution: this is a framing choice, not an output size, so it should
     * fill the panel at the requested shape and follow the window like the
     * canvas normally does. Null goes back to matching the canvas exactly.
     */
    setSketchAspect: applySketchAspect,

    /**
     * What the sketch is composed for: its own aspect, or the canvas's shape
     * when it has none. The crop modes fit this into the output aspect.
     */
    referenceAspect(): number {
      if (tweaks.sketchAspect) return tweaks.sketchAspect;
      const size = shaderCanvas?.getCaptureSize();
      if (size) return size.width / size.height;
      const box = shaderCanvas?.canvasEl.getBoundingClientRect();
      return box && box.height > 0 ? box.width / box.height : 16 / 9;
    },

    /** Longest duration among the timelines currently driving the sketch. */
    autoLength(): number | null {
      return autoLengthFrom(activeExperiment?.snapshotTimelines ?? []);
    },

    /** Take `u_time` over with the preview clock, or hand it back with null.
     *  See setPreview â€” fields merge, so a scrub need only pass `time`. */
    setPreview,

    /** Called every frame the preview clock is driving, so the panel's slider
     *  can follow playback. Pass null to stop listening. */
    onPreviewTick(fn: ((time: number, playing: boolean) => void) | null): void {
      onPreviewTick = fn;
    },

    /** A bare window showing the same frames â€” for a second monitor. */
    openMirror(): void {
      if (mirror && !mirror.closed) {
        mirror.focus();
        return;
      }
      mirror = window.open("", "shaderlibrary-mirror", "width=960,height=540");
      if (!mirror) return;
      mirror.document.title = "sketch";
      mirror.document.body.style.cssText =
        "margin:0;background:#000;display:flex;align-items:center;justify-content:center;height:100vh";
      const view = mirror.document.createElement("canvas");
      view.style.cssText = "max-width:100%;max-height:100%;object-fit:contain";
      mirror.document.body.appendChild(view);

      // Blit rather than move the sketch: a WebGL context cannot travel
      // between documents, so mirroring keeps the renderer and every panel
      // exactly where they are.
      const paint = () => {
        if (!mirror || mirror.closed) {
          window.clearInterval(mirrorTimer);
          mirror = null;
          return;
        }
        const src = shaderCanvas?.canvasEl;
        if (!src) return;
        if (view.width !== src.width || view.height !== src.height) {
          view.width = src.width;
          view.height = src.height;
        }
        view.getContext("2d")?.drawImage(src, 0, 0);
      };
      window.clearInterval(mirrorTimer);
      mirrorTimer = window.setInterval(paint, 1000 / 30);
    },

    /** Render a single frame at the capture framing. */
    async still(settings: CaptureSettings): Promise<Blob> {
      capturing = true;
      try {
        return await captureStill(
          {
            canvas: shaderCanvas,
            timelines: () => activeExperiment?.snapshotTimelines ?? [],
            effectiveSize: () => effectiveSize(settings, tweaks?.sketchAspect ?? null),
            renderFrame: () => {
              activeExperiment?.applyTweaks(0);
              shaderCanvas.render();
            },
          },
          settings,
        );
      } finally {
        capturing = false;
      }
    },

    /** Render and encode the clip. */
    async record(
      settings: CaptureSettings,
      onProgress: (frame: number, total: number) => void,
      signal: { cancelled: boolean },
    ): Promise<Blob> {
      capturing = true;
      try {
        const capture = settings.videoFormat === "gif" ? captureToGif : captureToMp4;
        return await capture(
          {
            canvas: shaderCanvas,
            timelines: () => activeExperiment?.snapshotTimelines ?? [],
            effectiveSize: () => effectiveSize(settings, tweaks?.sketchAspect ?? null),
            renderFrame: () => {
              activeExperiment?.update(shaderCanvas.time, 1 / settings.fps);
              activeExperiment?.applyTweaks(1 / settings.fps);
              shaderCanvas.render();
            },
            onProgress,
          },
          settings,
          signal,
        );
      } finally {
        capturing = false;
      }
    },
  };
}

/**
 * Frame the sketch at its own aspect.
 *
 * Module-level rather than part of the capture controller: the aspect is
 * saved with the sketch, so it has to hold wherever the sketch runs â€” a
 * deployed build, or a dev session with the code panel closed. Tying it to
 * the panel meant a sketch framed 9:16 in the editor went back to filling the
 * canvas the moment you loaded it with `?kiosk`.
 *
 * Derived from the space available rather than a fixed resolution: this is a
 * framing choice, not an output size, so it fills the viewport at the
 * requested shape and follows the window.
 */
function applySketchAspect(ratio: number | null): void {
  if (!shaderCanvas) return;
  const parent = document.getElementById("canvas-parent");
  if (!ratio) {
    shaderCanvas.setCaptureSize(null);
    shaderCanvas.setCaptureViewport(null);
    parent?.classList.remove("letterboxed");
    return;
  }
  const box = shaderCanvas.canvasEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const availW = Math.max(1, Math.round((box.width || 1280) * dpr));
  const availH = Math.max(1, Math.round((box.height || 720) * dpr));
  // Largest box of this aspect that fits the space available.
  const width = Math.min(availW, Math.round(availH * ratio));
  const height = Math.round(width / ratio);
  shaderCanvas.setCaptureSize({ width, height });
  shaderCanvas.setCaptureViewport(null);
  parent?.classList.add("letterboxed");
}

/** Re-frame after a window resize: the size is derived from the space
 *  available, so it has to be recomputed when that space changes. */
function reapplySketchAspect(): void {
  if (tweaks?.sketchAspect) applySketchAspect(tweaks.sketchAspect);
}

/** Reveal the tweaks sidebar (dev only) and wire the drag-to-resize handle
 *  between the canvas and the panel. The width is stored in `--sidebar-width`
 *  â€” #dev-panel's flex-basis in style.css, so #canvas-container (the other
 *  flex child in #app-row) automatically fills whatever's left â€” and
 *  persisted to localStorage across reloads. */
function setupDevPanel(): void {
  const canvasContainer = document.getElementById("canvas-container");
  const panel = document.getElementById("dev-panel");
  const handle = document.getElementById("dev-panel-resize-handle");
  if (!canvasContainer || !panel || !handle) return;

  const MIN_WIDTH = 240;
  const clampWidth = (w: number) =>
    Math.max(MIN_WIDTH, Math.min(w, window.innerWidth - 120));

  const applyWidth = (w: number) => {
    document.documentElement.style.setProperty("--sidebar-width", `${w}px`);
    shaderCanvas?.resize();
  };

  const stored = parseFloat(localStorage.getItem("dev_panel_width") || "");
  if (isFinite(stored)) applyWidth(clampWidth(stored));

  panel.classList.add("visible");
  handle.classList.add("visible");

  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    // Sidebar sits on the right, so its width grows as the pointer moves left.
    const w = clampWidth(window.innerWidth - e.clientX);
    applyWidth(w);
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    handle.releasePointerCapture?.(e.pointerId);
    const w = getComputedStyle(document.documentElement)
      .getPropertyValue("--sidebar-width")
      .trim();
    localStorage.setItem("dev_panel_width", String(parseFloat(w)));
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
}

/** Wire the timeline panel's drag-to-resize handle so the user can adjust the
 *  panel height. Stored in `--timeline-height` â€” #timeline-panel's flex-basis
 *  in style.css, so #canvas-container (its sibling in #viewport-column)
 *  automatically flexes into whatever's left above it â€” and persisted to
 *  localStorage. */
function setupTimelinePanel(): void {
  const handle = document.getElementById("timeline-panel-resize-handle");
  if (!handle) return;

  const MIN_HEIGHT = 80;
  const clampHeight = (h: number) =>
    Math.max(MIN_HEIGHT, Math.min(h, window.innerHeight * 0.6));

  const applyHeight = (h: number) => {
    document.documentElement.style.setProperty("--timeline-height", `${h}px`);
    shaderCanvas?.resize();
  };

  const stored = parseFloat(localStorage.getItem("timeline_panel_height") || "");
  if (isFinite(stored)) applyHeight(clampHeight(stored));

  // Collapsed unless the user has previously said otherwise. The panel's
  // default 120px is over a third of a phone's landscape viewport, and most
  // opens are to look at a sketch rather than to keyframe it â€” so the space
  // goes to the canvas until the menu's Timeline item asks for it back.
  // Absent key means "never chosen", which is why this tests for "0" rather
  // than truthiness.
  document.body.classList.toggle(
    "timeline-collapsed",
    localStorage.getItem(TIMELINE_COLLAPSED_KEY) !== "0",
  );

  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const h = clampHeight(window.innerHeight - e.clientY);
    applyHeight(h);
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    handle.releasePointerCapture?.(e.pointerId);
    const h = getComputedStyle(document.documentElement)
      .getPropertyValue("--timeline-height")
      .trim();
    localStorage.setItem("timeline_panel_height", String(parseFloat(h)));
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
}

let canvasEl: HTMLCanvasElement;
let loaderEl: HTMLDivElement;
let expListEl: HTMLDivElement;
let menuBtn: HTMLButtonElement;
let menuScrim: HTMLDivElement;
let menuBack: HTMLButtonElement;
let menuFullscreen: HTMLButtonElement;
let menuFullscreenSquare: HTMLButtonElement;
let menuPanels: HTMLButtonElement;
let menuTimeline: HTMLButtonElement;
let menuSketches: HTMLDivElement;
let menuClose: HTMLButtonElement;
let draftsBtn: HTMLButtonElement;
let infoBtn: HTMLButtonElement;
let infoModal: HTMLDivElement;
let modalTitle: HTMLHeadingElement;
let modalBody: HTMLDivElement;
let modalCloseBtn: HTMLButtonElement;
let insEl: HTMLDivElement;
let pauseBtn: HTMLButtonElement;
let touchBtn: HTMLButtonElement;

function updateBottomUiOffset(): void {
  document.documentElement.style.setProperty("--bottom-ui-offset", "0px");
}

let shaderCanvas: ShaderCanvas;
let input: Input;
let audio: Audio;
let tweaks: Tweaking;

let activeExperiment: Experiment | null = null;
let activeExperimentId: string | null = null;
/** The code panel, once its chunk has loaded (dev only). */
let codePanel: CodePanelHandle | null = null;
let runtimeSketch: {
  id: string;
  project: (typeof projects)[number];
  shaderPath: string;
  indexSource: string;
  autosaveSlot: number;
} | null = null;
let runtimeSave: Promise<boolean> | null = null;
let runtimeAutosave: Promise<void> = Promise.resolve();
let rafId = 0;

function discardRuntimeSketch(): void {
  if (!runtimeSketch) return;
  delete runtimeSketch.project.sourceLoaders[runtimeSketch.shaderPath];
  setRuntimeTweaksFile(runtimeSketch.id, null);
  cachedThumbnailUrls.delete(runtimeSketch.id);
  runtimeSketch = null;
}

async function saveRuntimeSketch(
  files: Record<string, string>,
  newId?: string,
): Promise<boolean> {
  if (!runtimeSketch) return false;
  if (runtimeSave) return runtimeSave;

  const current = runtimeSketch;
  const id = newId ?? current.id;
  const previousUrl = window.location.href;
  const previousState = history.state;
  const url = new URL(previousUrl);
  url.searchParams.set("exp", id);
  codePanel?.setNavigatingAway(true);
  history.replaceState({ expId: id }, "", url.toString());

  runtimeSave = (async () => {
    try {
      await tweaks.saveNewSketch(id, {
        "index.ts": current.indexSource,
        "shader.frag": defaultShaderSource,
        ...files,
      });
      window.location.href = url.toString();
      return true;
    } catch (err) {
      history.replaceState(previousState, "", previousUrl);
      codePanel?.setNavigatingAway(false);
      throw err;
    } finally {
      runtimeSave = null;
    }
  })();
  return runtimeSave;
}

async function autosaveRuntimeSketch(
  files: Record<string, string>,
): Promise<boolean> {
  const current = runtimeSketch;
  if (!current) return false;
  let saved = false;
  runtimeAutosave = runtimeAutosave
    .catch(() => {})
    .then(async () => {
      if (runtimeSketch !== current) return;
      const slot = current.autosaveSlot % 5 + 1;
      const snapshot = {
        "shader.frag": defaultShaderSource,
        ...files,
      };
      snapshot["index.ts"] = (files["index.ts"] ?? current.indexSource)
        .replace(/(\bdraft\s*:\s*)false/, "$1true");
      await tweaks.saveAutosaveSketch(`autosave-${slot}`, snapshot);
      if (runtimeSketch === current) {
        current.autosaveSlot = slot;
        localStorage.setItem(AUTOSAVE_SLOT_KEY, String(slot));
      }
      saved = true;
    })
    .catch((err) => {
      console.error("Autosave failed:", err);
    });
  await runtimeAutosave;
  return saved;
}

let startTime = 0;
let lastTime = 0;
/** Set by the Tweaks panel's Screenshot button; captured after the next render. */
let screenshotPending = false;

let sortTrigger: HTMLButtonElement;
let sortMenu: HTMLDivElement;
let sortOptions: NodeListOf<HTMLButtonElement>;
type SortMode = "date" | "name" | "category";
function loadSort(): SortMode {
  const saved = localStorage.getItem("hatchi-sort");
  if (saved === "name" || saved === "date") return saved;
  return "category";
}
let currentSort: SortMode = loadSort();

/** Where a category sits in the declared order. Anything unnamed by every
 *  project.json ranks after all of them, and ties break alphabetically. */
function categoryRank(category: string): number {
  const at = categoryOrder.indexOf(category);
  return at === -1 ? categoryOrder.length : at;
}

function sortExperiments(defs: ExperimentDefinition[], mode: string): void {
  if (mode === "category") {
    // Categories in the order the projects declare them, anything they leave
    // out alphabetically after that, uncategorised sketches last of all, and by
    // name within each â€” the order the category headings are rendered in.
    defs.sort((a, b) => {
      if (!a.category !== !b.category) return a.category ? -1 : 1;
      const ra = categoryRank(a.category);
      const rb = categoryRank(b.category);
      return (
        ra - rb ||
        a.category.localeCompare(b.category) ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id)
      );
    });
    return;
  }
  if (mode === "name") {
    defs.sort((a, b) => a.id.localeCompare(b.id));
    return;
  }
  // "date": newest first. YYYYMMDD strings compare chronologically; fall back to
  // id so experiments sharing a date (or missing one) stay in a stable order.
  defs.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

function reSort(): void {
  sortExperiments(experiments, currentSort);
  updateDraftsUI();
}

function setActiveSortOption(value: string): void {
  sortOptions.forEach((opt) => {
    const isActive = opt.dataset.value === value;
    opt.classList.toggle("active", isActive);
    opt.textContent =
      (isActive ? "âœ“ " : "") + opt.textContent!.replace(/^âœ“\s*/, "");
  });
}

let isPaused = false;

function teardownActiveExperiment(): void {
  const previousId = activeExperimentId;
  insEl.classList.remove("visible");
  pauseBtn.classList.add("hidden");
  touchBtn.classList.add("hidden");
  isPaused = false;
  // Reset flags so single-pass experiments don't inherit previous state.
  shaderCanvas.debugView = 0;
  // Detach the previous experiment's pass (also resets the pass mode to Single)
  // so it isn't resized after disposal.
  shaderCanvas.clearPass();
  if (activeExperiment) {
    activeExperiment.destroy?.();
    // Release experiment-owned input handlers.
    input.clear();
    activeExperiment = null;
    activeExperimentId = null;
    codePanel?.refresh();
  }
  if (runtimeSketch?.id === previousId) discardRuntimeSketch();
}

/** What a sketch is called in a list: its category ahead of its name when it
 *  has one, so related sketches read as a set. */
function displayName(definition: ExperimentDefinition): string {
  return definition.category
    ? `${definition.category} / ${definition.name}`
    : definition.name;
}

/**
 * Point an <img> at a sketch's thumbnail, wherever the sketch came from.
 *
 * Drafts used to be special-cased to a pre-generated `/thumbnails/<id>.jpg`,
 * a path nothing writes any more â€” the Screenshot button puts every sketch's
 * thumbnail in its own folder, draft or not, and that is what the glob picks
 * up. So a draft that had been screenshotted still showed an empty card.
 *
 * Fades in on load so a card without one doesn't flash a broken image, and
 * never blocks paint on decoding.
 */
function loadThumbnailInto(
  img: HTMLImageElement,
  definition: ExperimentDefinition,
): void {
  img.alt = "";
  img.style.opacity = "0";
  img.decoding = "async";
  img.onload = () => {
    img.style.opacity = "1";
  };
  void thumbnailUrlFor(definition.id).then((thumbUrl) => {
    if (thumbUrl) img.src = thumbUrl;
  });
}

/**
 * The loader's two groups, in the loader's order. `experiments` is kept sorted
 * in place by the sort control, so both renderers inherit date-or-name from it
 * and only have to agree on drafts coming last, behind their own separator.
 */
function groupExperiments(definitions: ExperimentDefinition[]): {
  standards: ExperimentDefinition[];
  drafts: ExperimentDefinition[];
} {
  return {
    standards: definitions.filter((def) => !def.draft),
    drafts: definitions.filter((def) => def.draft),
  };
}

/** A rendered list is sketches with separators between the groups. Both the
 *  loader grid and the menu strip walk the same one, so they cannot drift. */
type ListEntry =
  | { kind: "separator"; label: string }
  | { kind: "sketch"; definition: ExperimentDefinition };

/**
 * The rows of a sketch list: drafts always last behind their separator, and
 * under the category sort each group also carries a heading per category, with
 * the uncategorised sketches gathered at its end.
 */
function layoutExperiments(definitions: ExperimentDefinition[]): ListEntry[] {
  const out: ListEntry[] = [];

  const addGroup = (defs: ExperimentDefinition[]) => {
    let heading: string | null = null;
    for (const definition of defs) {
      if (currentSort === "category") {
        // The list is already ordered by category, so a change of category is
        // the group boundary â€” no second pass needed to find them.
        const label = definition.category || "uncategorized";
        if (label !== heading) {
          out.push({ kind: "separator", label });
          heading = label;
        }
      }
      out.push({ kind: "sketch", definition });
    }
  };

  const { standards, drafts } = groupExperiments(definitions);
  addGroup(standards);
  if (drafts.length > 0) {
    out.push({ kind: "separator", label: "Drafts (unfinished)" });
    addGroup(drafts);
  }
  return out;
}

/**
 * The sketch switcher in the menu sidebar: every sketch the loader would show,
 * grouped and ordered exactly as the loader grid shows them, as a thumbnail you
 * can jump straight to. Switching used to mean going Back to the grid, which
 * tears down the running sketch and the panel with it.
 */
function renderMenuSketches(): void {
  menuSketches.replaceChildren();

  const addRow = (
    definition: ExperimentDefinition,
    parent: HTMLElement = menuSketches,
  ) => {
    const btn = document.createElement("button");
    btn.className = "menu-sketch";
    btn.title = displayName(definition);
    if (definition.id === activeExperimentId) {
      btn.classList.add("active");
      btn.setAttribute("aria-current", "true");
    }

    const thumb = document.createElement("div");
    thumb.className = "menu-sketch-thumb";
    const img = document.createElement("img");
    loadThumbnailInto(img, definition);
    thumb.appendChild(img);
    btn.appendChild(thumb);

    const name = document.createElement("span");
    name.className = "menu-sketch-name";
    name.textContent = displayName(definition);
    btn.appendChild(name);

    btn.addEventListener("click", () => {
      setMenuOpen(false);
      void launch(definition);
    });
    parent.appendChild(btn);
  };

  const autosaves = experiments
    .filter((definition) => /^autosave-[1-5]$/.test(definition.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  const regularExperiments = experiments.filter(
    (definition) => !/^autosave-[1-5]$/.test(definition.id),
  );

  if (autosaves.length > 0) {
    const dropdown = document.createElement("details");
    dropdown.className = "menu-autosaves";
    dropdown.open = autosaves.some(
      (definition) => definition.id === activeExperimentId,
    );

    const summary = document.createElement("summary");
    summary.className = "menu-autosaves-summary";
    summary.textContent = `Autosaves (${autosaves.length})`;
    dropdown.appendChild(summary);

    const list = document.createElement("div");
    list.className = "menu-autosaves-list";
    for (const definition of autosaves) {
      addRow(definition, list);
    }
    dropdown.appendChild(list);
    menuSketches.appendChild(dropdown);
  }

  for (const entry of layoutExperiments(
    getVisibleExperiments(regularExperiments),
  )) {
    if (entry.kind === "sketch") {
      addRow(entry.definition);
      continue;
    }
    const separator = document.createElement("div");
    separator.className = "menu-sketch-separator";
    separator.textContent = entry.label;
    menuSketches.appendChild(separator);
  }
}

function renderExperimentList(definitions: ExperimentDefinition[]): void {
  expListEl.replaceChildren();

  for (const entry of layoutExperiments(definitions)) {
    if (entry.kind === "separator") {
      const separator = document.createElement("div");
      separator.className = "drafts-separator";
      separator.textContent = entry.label;
      expListEl.appendChild(separator);
      continue;
    }

    const definition = entry.definition;
    const btn = document.createElement("button");
    btn.className = "exp-btn";

    const thumbContainer = document.createElement("div");
    thumbContainer.className = "thumbnail-container";

    const img = document.createElement("img");
    img.className = "thumbnail";
    loadThumbnailInto(img, definition);

    thumbContainer.appendChild(img);
    btn.appendChild(thumbContainer);

    const title = document.createElement("span");
    title.className = "title";
    title.textContent = displayName(definition);
    btn.appendChild(title);

    btn.addEventListener("click", () => launch(definition));
    expListEl.appendChild(btn);
  }
}

async function launch(
  definition: ExperimentDefinition,
  shouldPushState = true,
  /** Re-launch even if this sketch is already the running one. Used by the
   *  index.ts hot-swap, where the id is unchanged but the class behind it is
   *  new â€” without this the early-out below would re-render the UI from the
   *  old instance and the edit would appear to do nothing. */
  force = false,
): Promise<void> {
  if (!force && definition.id === activeExperimentId && activeExperiment) {
    updateLaunchUI(activeExperiment);
    return;
  }

  teardownActiveExperiment();
  const loadingOverlay = document.getElementById("loading-overlay");

  // Hide loader immediately so it doesn't block the thumbnail view
  loaderEl.classList.add("hidden");

  void audio.resume();

  activeExperimentId = definition.id;

  // Show thumbnail immediately when sketch is selected
  if (loadingOverlay) {
    const thumbnailUrl = await thumbnailUrlFor(definition.id);
    loadingOverlay.style.backgroundImage = thumbnailUrl ? `url('${thumbnailUrl}')` : "";
    loadingOverlay.classList.remove("hidden");
  }
  const ExperimentCtor = await definition.getExperimentCtor();
  activeExperiment = new ExperimentCtor();
  startTime = performance.now() / 1000;
  lastTime = startTime;
  input.reset();

  // Reset pass settings to defaults so the new sketch doesn't inherit the
  // previous one's per-pass tweaks; its own JSON (if any) is applied below.
  resetPassSettings(shaderCanvas);

  // 1. Initialize the new experiment (compiles shader, etc.)
  // Resize first so the canvas reflects the current pixelScale (downsample)
  // setting â€” the constructor's initial resize ran before pixelScale was set,
  // so without this the experiment's passes would be sized at full resolution.
  // Point #include at this sketch's own folder before its shader is built.
  shaderCanvas.setSketchScope(activeExperimentId);
  shaderCanvas.resize();
  Debug.clear();
  try {
    activeExperiment.init({ canvas: shaderCanvas, input, audio });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    Debug.showError(msg);
    // Clean up so the loader UI stays functional.
    // Don't call destroy() â€” init() never completed so properties
    // the experiment's destroy() expects may not exist yet.
    activeExperiment = null;
    activeExperimentId = null;
    loadingOverlay?.classList.add("hidden");
    return;
  }

  // 2. Hand the sketch to Tweaks: it builds the merged group (shader uniforms +
  // sketch tweaks() + sources), loads the committed tweaks.json, and the loop's
  // applyTweaks() drives uniforms/passes/textures/extensions from there.
  await tweaks?.launch(activeExperiment, shaderCanvas, activeExperimentId);

  // Toggled, not added: switching from a sketch with timelines to one without
  // used to leave the class behind, which showed an empty panel â€” and now
  // would also offer a Timeline menu item with nothing to reveal.
  document.body.classList.toggle(
    "has-timeline",
    timelinesEnabled && activeExperiment.snapshotTimelines.length > 0 && Debug.isEditing(),
  );

  // Show UI immediately while shaders compile in the background
  updateLaunchUI(activeExperiment);
  // The sketch's saved framing applies wherever it runs, panel or not. Once
  // now and once after layout settles: the size is derived from the space the
  // canvas has, and at launch the panels have not finished claiming theirs, so
  // measuring immediately gives the pre-layout box.
  applySketchAspect(tweaks?.sketchAspect ?? null);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => applySketchAspect(tweaks?.sketchAspect ?? null));
  });
  codePanel?.refresh();

  if (shouldPushState) {
    const url = new URL(window.location.href);
    url.searchParams.set("exp", definition.id);
    history.pushState({ expId: definition.id }, "", url.toString());
  }

  // Compile shaders in the background (non-blocking with KHR_parallel_shader_compile)
  // Schedule these to happen after the UI is shown. Hold the experiment in a
  // local: a frame is long enough for the back button (or another launch) to
  // tear this one down, and applying tweaks to a destroyed sketch throws.
  const launched = activeExperiment;
  requestAnimationFrame(async () => {
    if (activeExperiment !== launched) return; // superseded while we waited

    // 3. Render the very first frame so the canvas has the new content
    shaderCanvas.time = 0;
    launched.applyTweaks();
    // This first update() also reconciles each particle system's amount against
    // the settings tweaks.launch() just applied, swapping in each system's real
    // material (init() built them all with placeholder defaults) â€” so the scene
    // now reflects the sketch's actual configuration.
    launched.update(0, 0);

    // Render once after applying the launched experiment's settings.
    // real render touches them. With KHR_parallel_shader_compile this hands
    // compilation to the driver instead of the main thread blocking on each
    // material in turn â€” previously visible as a long stretch of back-to-back
    // synchronous GPU compiles on first load.
    shaderCanvas.render();
  });
}

/**
 * Push an edited shader into the running sketch: recompile from `content` and
 * resync the tweak panel's shader-derived uniforms.
 *
 * Shared by Vite's hot-reload (an edit in your editor of choice) and the code
 * panel (an edit in the browser), so the two can never drift. Resolves to a
 * compile-error message, or null when the shader compiled â€” the code panel
 * shows it in its status bar, hot-reload just relies on the Debug overlay.
 */
export function applyShaderEdit(
  path: string,
  content: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const expId = activeExperimentId;
    if (!expId) return resolve(null);

    const isActiveExperimentShader = path.endsWith(`/${expId}/shader.frag`);
    // A sketch that runs a pass chain keeps each pass in its own .frag beside
    // index.ts. Those are registered as includes (every project .frag is, by
    // basename) but live outside any includes/ root, so the prefix test below
    // misses them â€” without this a chain sketch would have no hot-reload at all
    // except on the one file named shader.frag.
    const isActiveExperimentFrag =
      !isActiveExperimentShader &&
      path.includes(`/${expId}/`) &&
      path.endsWith(".frag");
    const isIncludeFile =
      isActiveExperimentFrag ||
      path.startsWith("src/includes/") ||
      projects.some((project) => path.startsWith(`${project.includesRootPath}/`));
    if (!isActiveExperimentShader && !isIncludeFile) return resolve(null);

    try {
      if (isActiveExperimentFrag) {
        // Scoped to this sketch, matching how it was registered â€” writing the
        // shared table instead would leak the edit into every other sketch
        // holding a file of the same name.
        const filename = path.split("/").pop()!;
        (sketchIncludeFiles[expId] ??= {})[filename] = content;
      } else if (isIncludeFile) {
        const filename = path.split("/").pop()!;
        includeFiles[`./includes/${filename}`] = content;
      }

      // A chain owns several programs and its own sources; recompile them all
      // against the include table we just updated.
      if (shaderCanvas.hasChain) {
        Debug.clear();
        shaderCanvas.recompileChain();
        // Same follow-up the single-shader path does in its onReady: pick up
        // uniforms the edit added or removed without reloading tweaks.json.
        const done = activeExperiment
          ? tweaks.refreshShaderUniforms()
          : Promise.resolve();
        void done.then(
          () => resolve(null),
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            Debug.showError(msg);
            resolve(msg);
          },
        );
        return;
      }

      const sourceToLoad = isActiveExperimentShader
        ? content
        : shaderCanvas.fragSource;
      if (!sourceToLoad) return resolve(null);

      Debug.clear();
      shaderCanvas.startShaderRecompile(sourceToLoad, async () => {
        try {
          // Rebuild shader-derived uniform metadata while preserving the
          // live group values, so an edit picks up added/removed uniforms
          // without reloading tweaks.json over unsaved edits.
          if (activeExperiment) {
            await tweaks.refreshShaderUniforms();
          }
          resolve(null);
        } catch (innerErr) {
          const msg =
            innerErr instanceof Error ? innerErr.message : String(innerErr);
          Debug.showError(msg);
          console.error("Shader post-recompile failed:", innerErr);
          resolve(msg);
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Debug.showError(msg);
      console.error("Shader edit failed:", err);
      resolve(msg);
    }
  });
}

function updateLaunchUI(exp: Experiment): void {
  const sketchParams: SketchParams = { ...Experiment.sketchParams, ...(exp.constructor as any).sketchParams };

  if (sketchParams.desc?.trim()) {
    infoBtn.classList.add("visible");
    modalTitle.textContent = sketchParams.name;
    modalBody.textContent = sketchParams.desc;
  } else {
    infoBtn.classList.remove("visible");
  }

  if (sketchParams.instructions) {
    insEl.textContent = sketchParams.instructions;
    insEl.classList.add("visible");
  } else {
    insEl.classList.remove("visible");
  }

  // Pause button
  if (sketchParams.showPauseButton) {
    pauseBtn.classList.remove("hidden");
    pauseBtn.textContent = "â¸";
    isPaused = false;
    pauseBtn.onclick = () => {
      isPaused = !isPaused;
      pauseBtn.textContent = isPaused ? "â–¶" : "â¸";
      exp._onPauseChange(isPaused);
    };
  } else {
    pauseBtn.classList.add("hidden");
    pauseBtn.onclick = null;
  }
  if (sketchParams.showTouchHint) {
    touchBtn.classList.remove("hidden");
  } else {
    touchBtn.classList.add("hidden");
  }
  touchBtn.style.opacity = sketchParams.showTouchHint ? "1" : "0";

  // Client-facing preset navigation
  const presetContainer = document.getElementById("preset-container")!;
  const presetPrev = document.getElementById("preset-prev")!;
  const presetNext = document.getElementById("preset-next")!;
  const presetName = document.getElementById("preset-name")!;

  const updatePresetName = () => {
    presetName.textContent = tweaks.currentPresetName;
  };

  if (sketchParams.showPresetsToClient) {
    presetContainer.classList.add("visible");
    const bindPresetAction = (btn: HTMLElement, action: () => void) => {
      btn.onclick = () => { action(); updatePresetName(); };
    };
    bindPresetAction(presetPrev, () => tweaks.prevPreset());
    bindPresetAction(presetNext, () => tweaks.nextPreset());
    updatePresetName();
  } else {
    presetContainer.classList.remove("visible");
    presetPrev.onclick = null;
    presetNext.onclick = null;
  }

  const loadingOverlay = document.getElementById("loading-overlay");

  // 4. Defer the transition and loop to the next frame when the main thread is free.
  // This ensures the 300ms fade-out transition runs smoothly at full frame rate.
  requestAnimationFrame(() => {
    loaderEl.classList.add("hidden");
    loadingOverlay?.classList.add("hidden");
    menuBtn.classList.add("visible");
    draftsBtn.classList.remove("visible");
    updateBottomUiOffset();

    // 5. Start the continuous animation loop
    cancelAnimationFrame(rafId);
    loop();
  });
}

const TIMELINE_COLLAPSED_KEY = "timeline_collapsed";

function isTimelineCollapsed(): boolean {
  return document.body.classList.contains("timeline-collapsed");
}

function setTimelineCollapsed(collapsed: boolean): void {
  document.body.classList.toggle("timeline-collapsed", collapsed);
  localStorage.setItem(TIMELINE_COLLAPSED_KEY, collapsed ? "1" : "0");
  updateTimelineLabel();
  shaderCanvas.resize();
  updateBottomUiOffset();
}

function updateTimelineLabel(): void {
  menuTimeline.textContent = isTimelineCollapsed()
    ? "Show timeline"
    : "Hide timeline";
}

function isMenuOpen(): boolean {
  return !menuScrim.hidden;
}

function setMenuOpen(open: boolean): void {
  menuScrim.hidden = !open;
  menuBtn.setAttribute("aria-expanded", `${open}`);
  // The label is the only thing that says which way the toggle goes, and
  // fullscreen can have been left by the browser's own affordance since the
  // menu was last open.
  if (open) {
    updateFullscreenLabel();
    updateTimelineLabel();
    updatePanelsLabel();
    // Rebuilt each time rather than kept in sync: the list can have been
    // re-sorted or had drafts toggled since, and which sketch is running is
    // exactly what the strip needs to mark.
    renderMenuSketches();
  }
}

/** Safari shipped the prefixed names and, on iPad, still only has those. */
type WebkitFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type WebkitFullscreenDocument = Document & {
  webkitExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenElement?: Element | null;
};

/**
 * Whether the browser will actually hide its own chrome on request.
 *
 * False on iPhone, and that is not a gap to work around: iOS WebKit exposes
 * no fullscreen entry point for ordinary elements at all â€” only `<video>` has
 * one â€” and Firefox and Chrome on iOS are the same WebKit underneath. Nothing
 * in JavaScript removes the URL bar there; `display: standalone` from the Home
 * Screen is the only route, which is why index.html carries the meta for it.
 * iPad and every desktop browser do support this.
 */
function canGoNativeFullscreen(): boolean {
  const el = document.documentElement as WebkitFullscreenElement;
  return (
    typeof el.requestFullscreen === "function" ||
    typeof el.webkitRequestFullscreen === "function"
  );
}

function isFullscreen(): boolean {
  const doc = document as WebkitFullscreenDocument;
  return (doc.fullscreenElement ?? doc.webkitFullscreenElement) != null;
}

/** Hand the browser's own chrome back to the page, where that is possible. */
async function toggleFullscreen(): Promise<void> {
  const el = document.documentElement as WebkitFullscreenElement;
  const doc = document as WebkitFullscreenDocument;
  try {
    if (isFullscreen()) {
      await (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
    } else {
      await (el.requestFullscreen?.() ?? el.webkitRequestFullscreen?.());
    }
  } catch {
    // Refused (no user gesture, or the browser simply declining). Nothing to
    // undo â€” the label is recomputed from the real state below either way.
  }
  updateFullscreenLabel();
}

function updateFullscreenLabel(): void {
  const label = isFullscreen() ? "Exit fullscreen" : "Fullscreen";
  menuFullscreen.textContent = label;
  menuFullscreenSquare.textContent = label;
}

function onFullscreenChange(): void {
  updateFullscreenLabel();
  shaderCanvas.resize();
  updateBottomUiOffset();
}

/**
 * Collapse the editing panels so the canvas has the viewport to itself.
 *
 * Separate from fullscreen on purpose: this reclaims the app's own space,
 * fullscreen reclaims the browser's, and on iPhone only the first is possible.
 *
 * Two inputs, and they are not symmetric. The Hide panels choice is a sticky
 * preference about *landscape*, where there is a real decision to make: edit
 * the sketch, or look at it. Portrait has no such decision â€” a phone on end is
 * too narrow to edit in at all â€” so it hides the panels unconditionally and
 * the preference has no say. Rotating therefore never edits the preference;
 * coming back to landscape restores exactly what was chosen there.
 */
const PANELS_HIDDEN_KEY = "panels_hidden";

/** The sticky Hide panels choice. Only consulted in landscape. */
let panelsHiddenPref = false;

function isPortraitPhone(): boolean {
  return (
    window.matchMedia("(max-width: 900px)").matches &&
    window.matchMedia("(orientation: portrait)").matches
  );
}

function applyPanelsVisibility(): void {
  const forced = isPortraitPhone();
  document.body.classList.toggle("panels-hidden", forced || panelsHiddenPref);
  // Drives hiding the menu item itself: in portrait it would claim to toggle
  // something it cannot affect.
  document.body.classList.toggle("panels-forced-hidden", forced);
  updatePanelsLabel();
  shaderCanvas.resize();
  updateBottomUiOffset();
}

function setPanelsHiddenPref(hidden: boolean): void {
  panelsHiddenPref = hidden;
  localStorage.setItem(PANELS_HIDDEN_KEY, hidden ? "1" : "0");
  applyPanelsVisibility();
}

/** The label states what a tap will do, so it tracks the preference rather
 *  than the effective state â€” those differ in portrait. */
function updatePanelsLabel(): void {
  menuPanels.textContent = panelsHiddenPref ? "Show panels" : "Hide panels";
}

function setupOrientationPanels(): void {
  panelsHiddenPref = localStorage.getItem(PANELS_HIDDEN_KEY) === "1";
  const phone = window.matchMedia("(max-width: 900px)");
  const portrait = window.matchMedia("(orientation: portrait)");
  portrait.addEventListener("change", applyPanelsVisibility);
  phone.addEventListener("change", applyPanelsVisibility);
  applyPanelsVisibility();
}

function returnToLoader(shouldPushState = true): void {
  cancelAnimationFrame(rafId);
  teardownActiveExperiment();

  // Clear the canvas to remove previous sketch content
  const gl = shaderCanvas.webglContext;
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  // Clear the loading overlay background image
  const loadingOverlay = document.getElementById("loading-overlay");
  if (loadingOverlay) {
    delete loadingOverlay.dataset.hideQueued;
    loadingOverlay.style.backgroundImage = "";
  }

  infoBtn.classList.remove("visible");
  infoModal.classList.remove("visible");
  updateBottomUiOffset();

  loaderEl.classList.remove("hidden");
  menuBtn.classList.remove("visible");
  setMenuOpen(false);
  draftsBtn.classList.add("visible");
  updateDraftsUI();
  updateBottomUiOffset();

  if (shouldPushState) {
    const url = new URL(window.location.href);
    url.searchParams.delete("exp");
    history.pushState({}, "", url.toString());
  }
}

/** True while a capture is driving the clock and rendering frame by frame. */
let capturing = false;

/**
 * The capture tab's preview clock, or null when the wall clock is in charge.
 *
 * A scrubbable stand-in for `u_time` over one clip length, so a clip can be
 * looked at before it is encoded. It drives the timelines by *position* â€” the
 * same normalised seek {@link captureToMp4} does per frame â€” rather than
 * letting them play, because that is the difference between previewing the clip
 * and just watching the sketch run.
 *
 * Only the capture tab sets this, and it clears it on the way out (see
 * setPreview): everywhere else `u_time` is the ordinary elapsed-time path.
 */
let preview: { length: number; time: number; playing: boolean } | null = null;
/** Where the timelines were before the preview parked them, so leaving the tab
 *  puts the sketch back rather than stranding it mid-clip. */
let previewRestore: Array<{ tl: SnapshotTimeline; t: number; playing: boolean }> = [];
/** The capture panel's slider, notified each frame so it can follow along. */
let onPreviewTick: ((time: number, playing: boolean) => void) | null = null;

/**
 * Drive `u_time` from the preview clock, or hand it back to the wall clock.
 *
 * Fields are merged, so the panel can change the length (a preset switch) or
 * the position (a scrub) without restating the rest.
 */
function setPreview(
  next: { length?: number; time?: number; playing?: boolean } | null,
): void {
  if (!next) {
    if (!preview) return;
    // Carry the wall clock forward from where the preview left off. Resuming
    // the real elapsed time would jump the sketch by however long the tab was
    // open, which reads as a glitch rather than as handing the clock back.
    startTime = performance.now() / 1000 - preview.time;
    preview = null;
    for (const { tl, t, playing } of previewRestore) {
      tl.setTime(t);
      if (playing) tl.startPlay({ loop: true });
    }
    previewRestore = [];
    return;
  }
  if (!preview) {
    // Entering: park the timelines, exactly as a capture does, so their own
    // playback does not fight the per-frame seek below.
    const timelines = (activeExperiment?.snapshotTimelines ?? []).filter(
      (tl) => tl.applied,
    );
    previewRestore = timelines.map((tl) => ({ tl, t: tl.t, playing: tl.playing }));
    for (const { tl } of previewRestore) tl.stopPlay();
    preview = { length: 3, time: 0, playing: false };
  }
  if (next.length !== undefined) preview.length = Math.max(0.1, next.length);
  if (next.time !== undefined) preview.time = next.time;
  if (next.playing !== undefined) preview.playing = next.playing;
  preview.time = Math.min(Math.max(0, preview.time), preview.length);
}

/** Advance and apply the preview clock; returns the time `u_time` should take. */
function tickPreview(delta: number): number {
  const p = preview!;
  if (p.playing) {
    p.time += delta;
    // Loop rather than stop at the end: a capture length is usually chosen so
    // the clip loops, and watching it come round is how you check that.
    if (p.time >= p.length) p.time -= p.length * Math.floor(p.time / p.length);
  }
  const progress = p.length > 0 ? p.time / p.length : 0;
  for (const tl of activeExperiment?.snapshotTimelines ?? []) {
    if (tl.applied) tl.setTime(progress);
  }
  onPreviewTick?.(p.time, p.playing);
  return p.time;
}

function loop(): void {
  rafId = requestAnimationFrame(loop);
  // A capture sets the time, seeks the timelines and renders each frame
  // itself; letting the live loop run alongside would overwrite the clock
  // between frames and put motion in the file that was never asked for.
  if (capturing) return;

  const now = performance.now() / 1000;
  const delta = now - lastTime;
  lastTime = now;
  // The capture tab's scrub stands in for elapsed time while it is open.
  const time = preview ? tickPreview(delta) : now - startTime;

  shaderCanvas.time = time;
  shaderCanvas.mouseX = input.pointer(0).pos.x;
  shaderCanvas.mouseY = input.pointer(0).pos.y;
  shaderCanvas.mouseButton = input.pointer(0).isDown ? 1 : 0;
  shaderCanvas.dragX = input.pointer(0).dragOffset.x;
  shaderCanvas.dragY = input.pointer(0).dragOffset.y;
  if (delta > 0) {
    shaderCanvas.fps += (1 / delta - shaderCanvas.fps) * 0.05;
  }

  activeExperiment?.update(time, delta);
  // Push the tweak group (uniforms + passes + plugged-in sources) to the shader
  // every frame. Centralised here so sketches don't each wire it.
  activeExperiment?.applyTweaks(delta);
  shaderCanvas.render();
  shaderCanvas.pollGlError(); // dev-only: report GL errors loudly (no-op in prod)

  // Hide the loading overlay once the shader program is actually linked and
  // the first real frame has been rendered (async KHR_parallel_shader_compile).
  // Defer one frame so the CSS opacity transition has a starting value to
  // animate from; otherwise the browser can skip the transition when the
  // class removal and re-addition straddle a paint boundary.
  const overlay = document.getElementById("loading-overlay");
  if (overlay && !overlay.classList.contains("hidden") && shaderCanvas.isShaderReady && !overlay.dataset.hideQueued) {
    overlay.dataset.hideQueued = "true";
    requestAnimationFrame(() => {
      overlay.classList.add("hidden");
      delete overlay.dataset.hideQueued;
    });
  }

  // Screenshot capture must happen right after render(), in the same task, so
  // the WebGL drawing buffer still holds the frame.
  if (screenshotPending) {
    screenshotPending = false;
    void captureThumbnail();
  }

  // Snapshot isDown -> wasDown once per frame, after everything above has had
  // a chance to read this frame's values.
  input.update();
}

/** Capture the current frame, downscaled to the thumbnail aspect, and save it to
 *  the active sketch's `<experiment-dir>/thumbnail.jpg` (dev-server only). */
async function captureThumbnail(): Promise<void> {
  if (!activeExperimentId) {
    // Nothing is loaded, so there is no directory to write into. Reported
    // rather than returned quietly: to the person pressing the button this is
    // indistinguishable from a save that failed.
    console.error("Screenshot: no sketch is loaded.");
    tweaks?.setScreenshotStatus("failed");
    return;
  }
  const W = 360;
  const H = Math.round(
    (W * THUMBNAIL_ASPECT_RATIO.height) / THUMBNAIL_ASPECT_RATIO.width,
  );
  const tmp = document.createElement("canvas");
  tmp.width = W;
  tmp.height = H;
  const ctx = tmp.getContext("2d");
  if (!ctx) {
    console.error("Screenshot: could not get a 2D context to downscale into.");
    tweaks?.setScreenshotStatus("failed");
    return;
  }
  // Centre-crop the (square-ish) GL canvas to the thumbnail aspect.
  const cw = canvasEl.width;
  const ch = canvasEl.height;
  const targetAR = W / H;
  let sw = cw;
  let sh = Math.round(cw / targetAR);
  if (sh > ch) {
    sh = ch;
    sw = Math.round(ch * targetAR);
  }
  const sx = Math.round((cw - sw) / 2);
  const sy = Math.round((ch - sh) / 2);
  ctx.drawImage(canvasEl, sx, sy, sw, sh, 0, 0, W, H);
  const dataUrl = tmp.toDataURL("image/jpeg", 0.85);
  try {
    const res = await fetch("/api/save-thumbnail", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: activeExperimentId, dataUrl }),
    });
    // The endpoint rejects an unsafe id with 400 and an unknown sketch with
    // 404, and both come back as a perfectly successful fetch â€” so without
    // this the button reports a save that never touched the disk. There is no
    // dev server at all in a built deploy, where the 404 is Vite's own.
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`${res.status} ${res.statusText}${detail ? ` â€” ${detail}` : ""}`);
    }
    tweaks?.setScreenshotStatus("saved");
  } catch (err) {
    console.error("Screenshot save failed", err);
    tweaks?.setScreenshotStatus("failed");
  }
}

/** Restore all pass settings to their defaults (enabled, default downsample). */
function resetPassSettings(c: ShaderCanvas): void {
  for (const key of Object.keys(
    c.passSettings,
  ) as (keyof typeof c.passSettings)[]) {
    const ps = c.passSettings[key];
    ps.enabled = true;
    ps.downsample = SHADER_PIXEL_SCALE;
    if (ps.overrideResolution !== undefined) ps.overrideResolution = false;
    ps.mipmaps = false;
  }
}

function getVisibleExperiments(
  definitions: ExperimentDefinition[],
): ExperimentDefinition[] {
  return definitions.filter(
    (def) => getIsAll() || !def.draft,
  );
}

function updateDraftsUI(): void {
  const isAll = getIsAll();
  if (isAll) {
    draftsBtn.innerHTML = "hide drafts";
  } else {
    draftsBtn.innerHTML = "see drafts";
  }
  renderExperimentList(getVisibleExperiments(experiments));
}

export async function initApp(ctx: MainAppContext): Promise<void> {
  await loadFeatures();
  // Apply the global thumbnail aspect ratio setting to the CSS variable
  document.documentElement.style.setProperty(
    "--thumbnail-aspect-ratio",
    `${THUMBNAIL_ASPECT_RATIO.width} / ${THUMBNAIL_ASPECT_RATIO.height}`,
  );

  // Register project includes and textures from the repository manifests
  for (const project of projects) {
    await registerProjectIncludes(project.includesLoaders);
    await registerSketchIncludes(project.sketchIncludesLoaders);
  }

  sortExperiments(experiments, currentSort);

  ({
    canvasEl,
    loaderEl,
    expListEl,
    sortTrigger,
    sortMenu,
    sortOptions,
    menuBtn,
    menuScrim,
    menuBack,
    menuFullscreen,
    menuFullscreenSquare,
    menuPanels,
    menuTimeline,
    menuSketches,
    menuClose,
    draftsBtn,
    infoBtn,
    infoModal,
    modalTitle,
    modalBody,
    modalCloseBtn,
    insEl,
    pauseBtn,
    touchBtn,
  } = ctx);
  setActiveSortOption(currentSort);

  touchBtn.style.opacity = "0";


  shaderCanvas = new ShaderCanvas(canvasEl, { preserveDrawingBuffer: true });
  // Dev-only: introspection handle for the GL smoke test (scripts/gl-smoke.mjs)
  // and loud reporting of GL errors that otherwise hide in the console.
  if (Debug.isEditing()) {
    (window as unknown as { __hatchi?: unknown }).__hatchi = {
      canvas: shaderCanvas,
      activeExperimentId: () => activeExperimentId,
    };
    shaderCanvas.debugCheckGlError = true;
    shaderCanvas.onGlError = (msg) => Debug.showError(msg);
  }
  shaderCanvas.onRecompileSuccess = () => Debug.clear();
  shaderCanvas.onRecompileError = (msg) => Debug.showError(msg);
  resetPassSettings(shaderCanvas);
  input = new Input(canvasEl);
  audio = new Audio();
  tweaks = new Tweaking();
  tweaks.materialize = async () =>
    saveRuntimeSketch((await codePanel?.snapshotFiles()) ?? {});
  tweaks.unsavedRuntime = () => !!runtimeSketch;
  tweaks.init();
  if (Debug.isKiosk()) {
    const style = document.createElement("style");
    style.textContent = ".gui_panel { display: none !important; }";
    document.head.appendChild(style);
  } else {
    setupDevPanel();
    if (timelinesEnabled) setupTimelinePanel();
    setupOrientationPanels();
    setupNewSketchButton();
    // Dynamic import so Monaco lands in its own chunk: the mode is a runtime
    // ?kiosk check rather than a build flag, so the panel is present in
    // production builds â€” but a kiosk load never downloads a byte of the
    // editor, because this branch is where the import lives.
    void import("./editor/CodePanel")
      .then(({ setupCodePanel }) =>
        setupCodePanel({
          activeExperimentId: () => activeExperimentId,
          projects,
          runtimeSketchIndexSource: () => runtimeSketch?.indexSource ?? null,
          saveRuntimeSketch,
          autosaveRuntimeSketch,
          applyEdit: applyShaderEdit,
          toggleMenu: () => setMenuOpen(!isMenuOpen()),
          capture: makeCaptureController(),
          // Routed through the Experiment rather than the canvas: setUniform
          // writes the tweak group, which is what drives the shader, so a
          // scrubbed value is keyframable and saved like any other.
          setUniform: (name, values) =>
            activeExperiment?.setUniform(name, values),
          resolvedSource: () => shaderCanvas?.resolvedSource ?? "",
          canvasUniform: (name) => shaderCanvas?.getUniformValue(name),
          timelines: () =>
            (activeExperiment?.snapshotTimelines ?? []).map((tl) => ({
              id: tl.id,
              // Anything not in tweaks.dataTimelines came from an
              // addSnapshotTimeline() call, so the panel must not offer to
              // delete it â€” the code would just recreate it next launch.
              fromCode: !tweaks.dataTimelines.some((d) => d.id === tl.id),
              keyframes: tl.keyframes.length,
              active: tl.applied,
              weight: tl.weight,
              t: tl.t,
              playing: tl.playing,
            })),
          addTimeline: (id) => {
            if (!activeExperiment || !id) return;
            if (activeExperiment.snapshotTimelines.some((tl) => tl.id === id)) return;
            tweaks.dataTimelines.push({ id });
            activeExperiment.addSnapshotTimeline(id);
            // Rebuild the group so the new timeline's controls appear, then
            // persist the baseline entry that will recreate it next launch.
            void tweaks.refreshShaderUniforms();
          },
          removeTimeline: (id) => {
            if (!activeExperiment) return;
            const i = tweaks.dataTimelines.findIndex((d) => d.id === id);
            if (i === -1) return; // code-declared: not ours to remove
            tweaks.dataTimelines.splice(i, 1);
            const j = activeExperiment.snapshotTimelines.findIndex((tl) => tl.id === id);
            if (j !== -1) {
              const [tl] = activeExperiment.snapshotTimelines.splice(j, 1);
              const k = activeExperiment.tweakSources.indexOf(tl);
              if (k !== -1) activeExperiment.tweakSources.splice(k, 1);
            }
            void tweaks.refreshShaderUniforms();
          },
          editTimeline: (id) => activeExperiment?.editSnapshotTimeline(id),
          setTimelineActive: (id, active) => {
            const tl = activeExperiment?.snapshotTimelines.find((t) => t.id === id);
            if (!tl) return;
            tl.apply(active);
            // Remember it for data timelines, so the choice survives a reload.
            const def = tweaks.dataTimelines.find((d) => d.id === id);
            if (def) def.active = active;
          },
          setTimelineWeight: (id, w) => {
            const tl = activeExperiment?.snapshotTimelines.find((t) => t.id === id);
            if (!tl) return;
            tl.weight = w;
            const def = tweaks.dataTimelines.find((d) => d.id === id);
            if (def) def.weight = w;
          },
          sketchAspect: () => tweaks.sketchAspect,
          setSketchAspect: (ratio) => {
            tweaks.sketchAspect = ratio;
          },
          /**
           * The sketch's settings as data, for the tab's save/revert. Only
           * what the tab owns: the timelines it declared and the framing.
           * Everything else in tweaks.json belongs to the tweaks panel.
           */
          sketchSnapshot: () =>
            JSON.stringify({
              aspect: tweaks.sketchAspect,
              timelines: tweaks.dataTimelines,
            }),
          restoreSketchSnapshot: (json) => {
            const snap = JSON.parse(json) as {
              aspect: number | null;
              timelines: typeof tweaks.dataTimelines;
            };
            tweaks.sketchAspect = snap.aspect;
            tweaks.dataTimelines = snap.timelines.slice();
            // Timelines the snapshot no longer has were added since the last
            // save, so reverting has to take them off the sketch too.
            const keep = new Set(snap.timelines.map((d) => d.id));
            const sketch = activeExperiment;
            if (sketch) {
              for (const tl of [...sketch.snapshotTimelines]) {
                const wasData = !keep.has(tl.id);
                const declaredInCode = !snap.timelines.some((d) => d.id === tl.id);
                if (wasData && declaredInCode && !keep.has(tl.id)) {
                  const i = sketch.snapshotTimelines.indexOf(tl);
                  const j = sketch.tweakSources.indexOf(tl);
                  if (i !== -1) sketch.snapshotTimelines.splice(i, 1);
                  if (j !== -1) sketch.tweakSources.splice(j, 1);
                }
              }
              for (const def of snap.timelines) {
                const tl = sketch.snapshotTimelines.find((t) => t.id === def.id);
                if (!tl) continue;
                tl.apply(def.active !== false);
                if (typeof def.weight === "number") tl.weight = def.weight;
              }
            }
            void tweaks.refreshShaderUniforms();
          },
          saveSketchSettings: () => tweaks.commitTweaks(),
          saveSketchAs: (newId, files) => tweaks.saveSketchAs(newId, files),
          sketchParams: () => {
            if (!activeExperiment) return null;
            const ctor = activeExperiment.constructor as unknown as {
              sketchParams?: Record<string, unknown>;
            };
            return { ...Experiment.sketchParams, ...(ctor.sketchParams ?? {}) };
          },
          uniformInfo: (name) => {
            const meta = activeExperiment?.uniformParser?.metas.find(
              (m) => m.name === name,
            );
            if (!meta) return null;
            const v = activeExperiment?.getUniform(name);
            const values =
              typeof v === "number" ? [v] : Array.isArray(v) ? v : meta.defaultValue;
            return {
              components: meta.components,
              min: meta.min,
              max: meta.max,
              values: values.slice(0, meta.components),
            };
          },
        }),
      )
      .then((handle) => {
        codePanel = handle;
      })
      .catch((err) => {
        console.error("Code panel failed to load:", err);
      });
  }
  window.addEventListener("resize", reapplySketchAspect);

  // The panel's Screenshot button captures the next frame (see loop()).
  tweaks.screenshot = () => {
    screenshotPending = true;
    tweaks.setScreenshotStatus("saving");
  };

  sortTrigger.addEventListener("click", () => {
    sortMenu.classList.toggle("open");
    sortTrigger.classList.toggle("open");
  });

  document.addEventListener("click", (e) => {
    if (
      !sortTrigger.contains(e.target as Node) &&
      !sortMenu.contains(e.target as Node)
    ) {
      sortMenu.classList.remove("open");
      sortTrigger.classList.remove("open");
    }
  });

  sortOptions.forEach((opt) => {
    opt.addEventListener("click", () => {
      const value = opt.dataset.value as SortMode;
      if (value === currentSort) {
        sortMenu.classList.remove("open");
        sortTrigger.classList.remove("open");
        return;
      }
      currentSort = value;
      localStorage.setItem("hatchi-sort", currentSort);
      setActiveSortOption(currentSort);
      sortMenu.classList.remove("open");
      sortTrigger.classList.remove("open");
      reSort();
    });
  });

  menuBtn.addEventListener("click", () => setMenuOpen(!isMenuOpen()));
  // Anywhere outside the sidebar dismisses it. The scrim covers the viewport,
  // so this is the tap-outside case; the sidebar stops its own clicks below.
  menuScrim.addEventListener("click", () => setMenuOpen(false));
  menuScrim
    .querySelector("#menu-sidebar")
    ?.addEventListener("click", (e) => e.stopPropagation());
  // Dismissing by tapping the scrim is not discoverable, and on a phone the
  // sidebar can cover most of the screen â€” so the way out is an item too.
  menuClose.addEventListener("click", () => setMenuOpen(false));
  menuBack.addEventListener("click", () => {
    setMenuOpen(false);
    returnToLoader(true);
  });
  menuFullscreen.addEventListener("click", () => {
    setMenuOpen(false);
    void toggleFullscreen();
  });
  menuFullscreenSquare.addEventListener("click", () => void toggleFullscreen());
  menuTimeline.addEventListener("click", () => {
    setMenuOpen(false);
    setTimelineCollapsed(!isTimelineCollapsed());
  });
  menuPanels.addEventListener("click", () => {
    setMenuOpen(false);
    setPanelsHiddenPref(!panelsHiddenPref);
  });
  // No fullscreen entry point means no item, rather than one that silently
  // does nothing on the device most likely to be running this.
  document.body.classList.toggle(
    "no-native-fullscreen",
    !canGoNativeFullscreen(),
  );
  document.addEventListener("fullscreenchange", onFullscreenChange);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isMenuOpen()) setMenuOpen(false);
  });
  infoBtn.addEventListener("click", () => {
    infoModal.classList.add("visible");
  });
  modalCloseBtn.addEventListener("click", () => {
    infoModal.classList.remove("visible");
  });
  infoModal.addEventListener("click", (e) => {
    if (e.target === infoModal) {
      infoModal.classList.remove("visible");
    }
  });
  draftsBtn.addEventListener("click", () => {
    const url = new URL(window.location.href);
    if (getIsAll()) {
      url.searchParams.delete("all");
      url.searchParams.set("nodrafts", "");
    } else {
      url.searchParams.delete("nodrafts");
      url.searchParams.set("all", "");
    }
    history.pushState({}, "", url.toString());
    updateDraftsUI();
  });
  window.addEventListener("resize", () => {
    shaderCanvas.resize();
    updateBottomUiOffset();
  });
  // DevPanel removed â€” all tweaking now goes through the Tweaks panel (top-right).
  window.addEventListener("popstate", () => {
    const expId = new URLSearchParams(window.location.search).get("exp");
    if (expId) {
      const definition = experiments.find((def) => def.id === expId);
      if (definition) {
        launch(definition, false);
      } else {
        returnToLoader(false);
      }
    } else {
      returnToLoader(false);
    }
    updateDraftsUI();
  });
  // Deliberately no teardown on "beforeunload": the tweaks panel's own
  // beforeunload listener (gui.js's onBeforeUnload) calls preventDefault when
  // there are unsaved edits, which is what actually shows the browser's "leave
  // site?" confirm dialog. beforeunload listeners can't know in advance
  // whether the user will confirm or cancel that dialog â€” they all run the
  // moment the event fires, before it's shown. Destroying the experiment/
  // particles/input/audio here ran unconditionally, so canceling the dialog
  // left the page still running but with everything already torn down (and
  // no reload ever happened to rebuild it). None of these destroy() calls
  // persist anything (Tweaks' is a no-op; Input/Audio just release
  // resources), and a genuine unload already frees all of that automatically
  // via normal browser process teardown â€” so there's nothing this handler
  // needs to do.

  const initialExpId = new URLSearchParams(window.location.search).get("exp");
  const initialDefinition = initialExpId
    ? experiments.find((def) => def.id === initialExpId)
    : undefined;
  if (initialDefinition) {
    launch(initialDefinition, false);
  } else {
    createNewSketch(false);
  }
  updateBottomUiOffset();

  // A sketch's index.ts was hot-swapped (see the Vite plugin's transform).
  // Re-launch from the new class rather than reloading the page, so tweak
  // values, timeline position and unsaved editor buffers all survive.
  window.addEventListener("shaderlibrary:experiment-updated", (event) => {
    const { id, ctor } = (event as CustomEvent).detail as {
      id: string;
      ctor: ExperimentClass & { sketchParams: SketchParams };
    };
    if (id !== activeExperimentId) return;
    const params = { ...Experiment.sketchParams, ...ctor.sketchParams };
    launch(
      {
        id,
        getExperimentCtor: async () => ctor,
        name: params.name,
        category: params.category ?? "",
        date: params.date,
        draft: params.draft ?? false,
      },
      false,
      true,
    );
  });

  if (import.meta.hot) {
    import.meta.hot.accept("./Registry", (newRegistry) => {
      if (!newRegistry) {
        return;
      }

      const nextExperiments = newRegistry.experiments as ExperimentDefinition[];
      sortExperiments(nextExperiments, currentSort);
      const visibleExperiments = getVisibleExperiments(nextExperiments);
      renderExperimentList(visibleExperiments);

      if (!activeExperimentId) {
        return;
      }

      const nextDefinition = nextExperiments.find(
        (experiment) => experiment.id === activeExperimentId,
      );

      if (nextDefinition) {
        launch(nextDefinition, false);
      }
    });

    import.meta.hot.on(
      "shader-update",
      ({ path, content }: { path: string; content: string }) => {
        void applyShaderEdit(path, content);
      },
    );

    import.meta.hot.dispose((data) => {
      data.activeExperimentId = activeExperimentId;
    });

    const previousActiveExperimentId = import.meta.hot.data
      .activeExperimentId as string | undefined;
    if (previousActiveExperimentId) {
      const nextDefinition = experiments.find(
        (experiment) => experiment.id === previousActiveExperimentId,
      );
      if (nextDefinition) {
        launch(nextDefinition, false);
      }
    }
  }
}
