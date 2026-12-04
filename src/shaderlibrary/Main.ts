import { registerSpaceIncludes } from "../spaceIncludes";
import { applyStudioHeader, rememberStudioSketch, studioFromSketch, studioQuery, type Studio } from "./studioNavigation";
import { studioSketchPrefix } from "../studioIds";
import { showcaseDemoCompletionMessage, showcaseDemoProgressMessage, showcaseFrameOverrides } from "../showcaseConfig";
import { isShowcasePlaybackSlug } from "../publicLinks";
import { DemoUniforms, demoUniformControls } from "./demoUniforms";
import { mutateGroup, randomizeGroup } from "./tweaking/randomize";
import { openPlaybackWindow } from "./windowPlayback";
import { createRevisionRow, revisionActionLabel } from "./revisionView";
import { normalizeSketchPlayback, type SketchPlaybackSettings } from "./sketchSettings";
import { sketchFrameSize } from "./utils/sketchFraming";
import { openExportPopup } from "./exportPopup";
import type { DemoPlaybackSource } from "./Demo";
import "../page/css/style.css";
import { setupRangeTouch } from "./utils/rangeTouch";
import { Audio } from "./Audio";
import { setupMasterVolume } from "./masterVolume";
import { setupKioskIdle, setupTimeControls } from "./timeControls";
import { audioMuted, audioSettings, audioVolume, type AudioMixSource } from "./utils/audioTextures";
import { Input, SCROLL_UNITS_PER_PIXEL } from "./Input";
import { Experiment } from "./Experiment";
import type { ExperimentContext, SketchParams } from "./Experiment";
import {
  ShaderCanvas,
  CORE_INCLUDE_PREFIX,
  PassMode,
  includeFiles,
  sketchIncludeFiles,
  registerProjectIncludes,
  registerSketchIncludes,
} from "./ShaderCanvas";
import { SketchRenderSession } from "./sketchRenderSession";
import { ShaderPass } from "./ShaderPass";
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
  estimateGifFrameSize,
  effectiveSize,
  cropViewport,
  type CaptureAudioTrack,
  type CaptureSettings,
} from "./capture/capture";
import { demoFade } from "./demoFades";

import * as Debug from "./Debug";
import type { SnapshotTimeline } from "./tweaking/timeline/SnapshotTimeline";
import { Tweaking } from "./tweaking/Tweaking";
import { setRuntimeTweaksFile, type TweaksFile } from "./tweaking/utils";
import type { CodePanelHandle } from "./editor/CodePanel";
import type { GraphPanel } from "./editor/GraphPanel";
import type { PointProbe } from "./editor/PointProbe";
import { GUI } from "./thirdparty/tweaks/tweaks/gui";
import type { SketchMetadataChanges } from "./sketchSettings";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import defaultTweaks from "./assets/default/tweaks.json";
import * as Online from "../online";
import { randomUUID } from "../uuid";
import type { SketchCollaboration, CollaborativeRoomMetadata, CollaborativeValue } from "../collaboration/SketchCollaboration";
import { applyDownsampleToPassSettings, DOWNSAMPLE_CHANGED, effectiveDownsample, readUserSettings } from "./downsampling";

setupRangeTouch(document);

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

/** Multiplier for shader render resolution vs. page element size. */
export const SHADER_PIXEL_SCALE = 0.7;

let timelinesEnabled = true;
let intellisenseEnabled = true;
let intellisenseSettings = { dockCodePopup: true, floatingPopup: true, floatingPopupUnderCaret: false, floatingPopupStaysOnCaret: true, transparentPopup: false, popupOnHover: false, showOriginOnPopup: true, trimSuggestionsExtensionMacros: true, trimSuggestionsBuiltinLimits: true };
let pointsOnlyOnDebugTab = false;
let autosaveDisabled = false;
let defaultSketchVisibility: Online.SketchSummary["visibility"] = "private";
let defaultSketchEditableBy: Online.SketchSummary["editableBy"] = "only_me";
let allowUsersToSetEditableBy = false;
let demoRenderSettings: Online.DemoRecord["render"] | undefined;
const showcaseOverrides = window.parent !== window ? showcaseFrameOverrides(new URLSearchParams(location.search)) : {};
let demoDraftsEnabled = false;

async function loadFeatures(): Promise<void> {
  document.body.classList.add("codeeditor-show-uniform-values");
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}features.json`);
    if (!response.ok) return;
    const features = (await response.json()) as {
      demoDrafts?: boolean;
      autosave?: boolean;
      enableClearerErrorsAndHighlighting?: boolean;
      timelines?: boolean;
      intellisense?: boolean;
      intellisenseSettings?: { dockCodePopup?: boolean; floatingPopup?: boolean; floatingPopupUnderCaret?: boolean; floatingPopupStaysOnCaret?: boolean; transparentPopup?: boolean; popupOnHover?: boolean; showOriginOnPopup?: boolean; trimSuggestionsExtensionMacros?: boolean; trimSuggestionsBuiltinLimits?: boolean };
      showDebugViewOptions?: boolean;
      pointsOnlyOnDebugTab?: boolean;
      showDetailedPassSettings?: boolean;
      hideVariations?: boolean;
      hidePasses?: boolean;
      sketchPermissions?: {
        defaultVisibility?: Online.SketchSummary["visibility"];
        defaultEditableBy?: Online.SketchSummary["editableBy"];
        allowUsersToSetEditableBy?: boolean;
      };
      codeeditor?: { showUniformValuesInCode?: boolean };
    };
    autosaveDisabled = features.autosave !== true;
    demoDraftsEnabled = features.demoDrafts === true;
    document.body.classList.toggle("clearer-errors-disabled", features.enableClearerErrorsAndHighlighting === false);
    if (features.sketchPermissions?.defaultVisibility === "private" || features.sketchPermissions?.defaultVisibility === "class" || features.sketchPermissions?.defaultVisibility === "professor") {
      defaultSketchVisibility = features.sketchPermissions.defaultVisibility;
    }
    if (features.sketchPermissions?.defaultEditableBy === "only_me" || features.sketchPermissions?.defaultEditableBy === "everyone") {
      defaultSketchEditableBy = features.sketchPermissions.defaultEditableBy;
    }
    allowUsersToSetEditableBy = features.sketchPermissions?.allowUsersToSetEditableBy === true;
    timelinesEnabled = features.timelines !== false;
    intellisenseEnabled = features.intellisense !== false;
    intellisenseSettings = {
      dockCodePopup: features.intellisenseSettings?.dockCodePopup !== false,
      floatingPopup: features.intellisenseSettings?.floatingPopup !== false,
      floatingPopupUnderCaret: features.intellisenseSettings?.floatingPopupUnderCaret === true,
      floatingPopupStaysOnCaret: features.intellisenseSettings?.floatingPopupStaysOnCaret !== false,
      transparentPopup: features.intellisenseSettings?.transparentPopup === true,
      popupOnHover: features.intellisenseSettings?.popupOnHover === true,
      showOriginOnPopup: features.intellisenseSettings?.showOriginOnPopup !== false,
      trimSuggestionsExtensionMacros: features.intellisenseSettings?.trimSuggestionsExtensionMacros !== false,
      trimSuggestionsBuiltinLimits: features.intellisenseSettings?.trimSuggestionsBuiltinLimits !== false,
    };
    pointsOnlyOnDebugTab = features.pointsOnlyOnDebugTab === true;
    document.body.classList.toggle(
      "debug-view-options-disabled",
      features.showDebugViewOptions !== true,
    );
    document.body.classList.toggle(
      "detailed-pass-settings-disabled",
      features.showDetailedPassSettings !== true,
    );
    document.body.classList.toggle(
      "codeeditor-show-uniform-values",
      features.codeeditor?.showUniformValuesInCode !== false,
    );
    document.body.classList.toggle("hide-variations", features.hideVariations !== false);
    document.body.classList.toggle("hide-passes", features.hidePasses !== false);
  } catch {
    timelinesEnabled = true;
    autosaveDisabled = false;
    document.body.classList.add("debug-view-options-disabled");
    document.body.classList.add("detailed-pass-settings-disabled");
    document.body.classList.add("hide-variations");
    document.body.classList.add("hide-passes");
  }
  document.body.classList.toggle("timelines-disabled", !timelinesEnabled);
  document.body.classList.add("hide-tweak-actions");
}

/** DOM references the app shell (src/main.ts) looks up by id and hands in â€”
 *  this module is the reusable "library" half and shouldn't know about
 *  index.html's element ids directly. */
export interface MainAppContext {
  demoSource?: DemoPlaybackSource;
  canvasEl: HTMLCanvasElement;
  headerMenu: HTMLButtonElement;
  menuBtn: HTMLButtonElement;
  menuScrim: HTMLDivElement;
  menuFullscreen: HTMLButtonElement;
  menuFullscreenSquare: HTMLButtonElement;
  menuPanels: HTMLButtonElement;
  menuTimeline: HTMLButtonElement;
  menuSketches: HTMLDivElement;
  menuClose: HTMLButtonElement;
  pauseBtn: HTMLButtonElement;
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

async function createNewSketch(shouldPushState = true): Promise<void> {
  if (document.body.classList.contains("demo-editor")) {
    window.location.href = "/new-shader";
    return;
  }
  if (shouldPushState && !await confirmUserNavigation()) return;
  try {
    await openTransientSketch({
      title: "New Shader",
      shader: defaultShaderSource,
      tweaks: structuredClone(defaultTweaks) as TweaksFile,
      thumbnailUrl: defaultThumbnailUrl,
      action: "create",
    }, shouldPushState);
  } catch (err) {
    window.alert(`Could not create the sketch: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function setupNewSketchButton(): void {
  for (const btn of [document.getElementById("new-sketch-btn"), document.getElementById("header-new")]) {
    if (!btn) continue;
    btn.classList.add("visible");
    btn.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void createNewSketch();
    });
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

    canvasWidth(): number {
      const width = shaderCanvas?.basePixelSize().width ?? 1920;
      return Math.max(2, Math.round(width / 2) * 2);
    },

    canvasAspect(): number {
      const box = document.getElementById("canvas-parent")?.getBoundingClientRect();
      return box && box.width > 0 && box.height > 0 ? box.width / box.height : 16 / 9;
    },

    /** Longest duration among the timelines currently driving the sketch. */
    autoLength(): number | null {
      return autoLengthFrom(activeExperiment?.snapshotTimelines ?? []);
    },

    estimateGifFrameSize(): number | null {
      if (!shaderCanvas?.isShaderReady) return null;
      const width = shaderCanvas.canvasEl.width;
      const height = shaderCanvas.canvasEl.height;
      if (!width || !height) return null;
      return estimateGifFrameSize(shaderCanvas.readPixels(), width, height);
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
    openKiosk(): void {
      openPlaybackWindow();
    },

    /** Render a single frame at the capture framing. */
    async still(settings: CaptureSettings): Promise<Blob> {
      capturing = true;
      try {
        return await captureStill(
          {
            canvas: shaderCanvas,
            timelines: () => activeExperiment?.snapshotTimelines ?? [],
            effectiveSize: () => effectiveSize(settings, settings.referenceAspect),
            renderFrame: async () => {
              activeExperiment?.applyTweaks(0);
              await shaderCanvas.prepareUrlMedia(shaderCanvas.time);
              shaderCanvas.render();
            },
          },
          settings,
        );
      } finally {
        capturing = false;
        if (playbackPlaying()) shaderCanvas.resumeUrlMedia(preview?.length ?? shaderCanvas.playbackSettings.duration);
        else shaderCanvas.pauseUrlMedia();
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
            effectiveSize: () => effectiveSize(settings, settings.referenceAspect),
            renderFrame: async () => {
              activeExperiment?.update(shaderCanvas.time, 1 / settings.fps);
              activeExperiment?.applyTweaks(1 / settings.fps);
              await shaderCanvas.prepareUrlMedia(shaderCanvas.time);
              shaderCanvas.render();
            },
            onProgress,
          },
          settings,
          signal,
        );
      } finally {
        capturing = false;
        if (playbackPlaying()) shaderCanvas.resumeUrlMedia(preview?.length ?? shaderCanvas.playbackSettings.duration);
        else shaderCanvas.pauseUrlMedia();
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
  if (!capturing) {
    if (demoRenderSettings !== undefined) ratio = demoRenderSettings?.aspect ?? null;
    if (showcaseOverrides.aspect !== undefined) ratio = showcaseOverrides.aspect === "adapt" ? null : showcaseOverrides.aspect;
  }
  const parent = document.getElementById("canvas-parent");
  if (!ratio) {
    shaderCanvas.setCaptureSize(null);
    shaderCanvas.setCaptureViewport(null);
    parent?.classList.remove("letterboxed");
    return;
  }
  const box = shaderCanvas.canvasEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  shaderCanvas.setCaptureSize(sketchFrameSize(box.width || 1280, box.height || 720, ratio, dpr));
  shaderCanvas.setCaptureViewport(null);
  parent?.classList.add("letterboxed");
}

/** Re-frame after a window resize: the size is derived from the space
 *  available, so it has to be recomputed when that space changes. */
function reapplySketchAspect(): void {
  if (tweaks?.sketchAspect || showcaseOverrides.aspect !== undefined) applySketchAspect(tweaks?.sketchAspect ?? null);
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

  const floating = localStorage.getItem("dev_panel_floating") === "true";
  const applyDockMode = (isFloating: boolean) => {
    panel.classList.toggle("floating", isFloating);
    handle.classList.toggle("floating", isFloating);
    shaderCanvas?.resize();
  };
  applyDockMode(floating);
  panel.addEventListener("dev-panel-dock-toggle", () => {
    const isFloating = !panel.classList.contains("floating");
    localStorage.setItem("dev_panel_floating", String(isFloating));
    applyDockMode(isFloating);
  });
  const applyCollapsed = (collapsed: boolean) => {
    panel.classList.toggle("collapsed", collapsed);
    handle.classList.toggle("collapsed", collapsed);
    shaderCanvas?.resize();
  };
  applyCollapsed(localStorage.getItem("dev_panel_collapsed") === "true");
  panel.addEventListener("dev-panel-collapse-toggle", () => {
    const collapsed = !panel.classList.contains("collapsed");
    localStorage.setItem("dev_panel_collapsed", String(collapsed));
    applyCollapsed(collapsed);
  });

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
let headerMenu: HTMLButtonElement;
let menuBtn: HTMLButtonElement;
let menuScrim: HTMLDivElement;
let menuFullscreen: HTMLButtonElement;
let menuFullscreenSquare: HTMLButtonElement;
let menuPanels: HTMLButtonElement;
let menuTimeline: HTMLButtonElement;
let menuSketches: HTMLDivElement;
let menuClose: HTMLButtonElement;
let pauseBtn: HTMLButtonElement;

let shaderCanvas: ShaderCanvas;
let input: Input;
let audio: Audio;
let tweaks: Tweaking;

let activeExperiment: Experiment | null = null;
let activeExperimentId: string | null = null;
let navigationGeneration = 0;
let launchQueue: Promise<void> = Promise.resolve();
/** The code panel, once its chunk has loaded (dev only). */
let codePanel: CodePanelHandle | null = null;
let graphPanel: GraphPanel | null = null;
let pointProbe: PointProbe | null = null;
interface RuntimeSketch {
  ownerName: string;
  id: string;
  project: (typeof projects)[number];
  shaderPath: string;
  indexSource: string;
  shaderSource: string;
  loadedShaderSource: string;
  loadedTweaks: TweaksFile;
  savedTweaksSignature: string;
  draftRecovered: boolean;
  savedRevisionId: string;
  loadedRevisionId: string;
  title: string;
  editable: boolean;
  historical: boolean;
  thumbnailUrl: string;
  visibility: Online.SketchSummary["visibility"];
  note: string;
  category: string;
  className: string;
  editableBy: "only_me" | "everyone";
  purpose: "party" | null;
  owned: boolean;
  sectionId: string | null;
  manageable: boolean;
  publicLink: string | null;
  room: Online.MultiuserRoomSummary | null;
  provenance: Online.SketchProvenance[];
  transient?: TransientSketch;
}
interface TransientSketch {
  action: "create" | "fork" | "save_as";
  sourceSketchId?: string;
  sourceType?: "online" | "bundled";
  sourceRevisionId?: string;
  sourceTitle?: string;
  sourceOwnerName?: string;
  sourceCreatedAt?: string;
  thumbnailUrl: string | null;
}
let runtimeSketch: RuntimeSketch | null = null;
let collaboration: SketchCollaboration | null = null;
let stopUniformObserver: (() => void) | null = null;
let stopControlObserver: (() => void) | null = null;
let stopShaderObserver: (() => void) | null = null;
let stopTweaksObserver: (() => void) | null = null;
let stopMetadataObserver: (() => void) | null = null;
let collaborationUniformTimer: number | undefined;
let collaborationTweaksTimer: number | undefined;
let collaborationShaderTimer: number | undefined;
let lastCollaborativeDragAt = 0;
const runtimeSaves = new WeakMap<RuntimeSketch, Promise<boolean>>();
let runtimeRevisionQueue: Promise<void> = Promise.resolve();
let runtimeTweaksAutosaveTimer: number | undefined;
let runtimeTweaksAutosaveKey: string | undefined;
let runtimeRecoveryTimer: number | undefined;
let pendingRuntimeRecovery: {
  sketch: RuntimeSketch;
  shader: string;
  tweaks: TweaksFile;
  trigger: "compile" | "tweak_change" | "periodic";
} | null = null;
let lastRuntimeRecoveryContent = "";
let rafId = 0;
let onlineUser: Online.OnlineUser;
let editorStudio: Studio | undefined;

async function loadEditorClassroom(space: string, generation = navigationGeneration) {
  const context = await Online.classroomContext(space);
  if (generation !== navigationGeneration) return;
  applyEditorClassroom(context);
}

function applyEditorClassroom(context: Online.ClassroomContext) {
  editorStudio = context.studio;
  onlineUser = context.user;
  availableSections = context.sections;
  availableCategories = context.categories;
  availableClasses = context.classes;
  categoryOrder.splice(0, categoryOrder.length, ...availableCategories.map(category => category.id));
  updateAccountUi();
}
let anonymousPublicViewer = false;
let availableSections: Online.SectionRecord[] = [];
let availableClasses: string[] = [];
let availableCategories: Online.CategoryRecord[] = [];
const historyPositionKey = "__shaderlibraryHistoryPosition";
let historyPosition = 0;

function replaceHistoryState(state: Record<string, unknown>, url: string): void {
  history.replaceState({ ...state, [historyPositionKey]: historyPosition }, "", url);
}

function pushHistoryState(state: Record<string, unknown>, url: string): void {
  historyPosition++;
  history.pushState({ ...state, [historyPositionKey]: historyPosition }, "", url);
}

async function confirmUserNavigation(): Promise<boolean> {
  return codePanel ? codePanel.confirmNavigation() : true;
}

async function navigateAway(url: string): Promise<void> {
  if (!await (demoPlayback?.confirmDeparture() ?? confirmUserNavigation())) return;
  demoPlayback?.setNavigatingAway();
  codePanel?.setNavigatingAway(true);
  window.location.href = url;
}

function onlineProject(): (typeof projects)[number] {
  const project = projects.find((candidate) => !candidate.experimentsRootPath.startsWith("node_modules/"));
  if (!project) throw new Error("No project is available for online sketches");
  return project;
}

function compactDate(value: string): string {
  return value.slice(0, 10).replaceAll("-", "");
}

function sketchIdFromLocation(): string | null {
  const path = window.location.pathname.match(/^\/sketch\/([^/]+)\/?$/);
  return path ? decodeURIComponent(path[1]) : new URLSearchParams(window.location.search).get("exp");
}

function publicSlugFromLocation(): string | null {
  return new URLSearchParams(window.location.search).get("public");
}

function handleSketchOpenError(cause: unknown): void {
  if (!isShowcasePlaybackSlug(publicSlugFromLocation())) {
    void openLibrary("my");
    return;
  }
  document.getElementById("app-row")!.hidden = true;
  const status = document.createElement("p");
  status.setAttribute("role", "alert");
  status.textContent = cause instanceof Error ? cause.message : String(cause);
  document.getElementById("app-content")!.append(status);
}

const sketchShortIds = new Map<string, string>();

function urlForSketch(id: string, revisionId?: string): URL {
  const url = new URL(window.location.href);
  url.pathname = `/sketch/${encodeURIComponent(sketchShortIds.get(id) ?? id)}`;
  url.searchParams.delete("exp");
  url.searchParams.delete("fork");
  url.searchParams.delete("source");
  if (revisionId) url.searchParams.set("revision", revisionId);
  else url.searchParams.delete("revision");
  return url;
}

function onlineDefinition(
  sketch: Online.SketchPackage,
  revisionId?: string,
  roomClient?: SketchCollaboration | null,
  transient?: TransientSketch,
): ExperimentDefinition {
  if (sketch.shortId) sketchShortIds.set(sketch.id, sketch.shortId);
  const project = onlineProject();
  const path = `${project.experimentsRootPath}/${sketch.id}/shader.frag`;
  const loadedShaderSource = sketch.shader;
  sketch.tweaks = { ...sketch.tweaks, baseline: sketch.tweaks.baseline ?? {} };
  const loadedTweaks = structuredClone(sketch.tweaks) as TweaksFile;
  return {
    id: sketch.id,
    name: sketch.title,
    category: "",
    date: compactDate(sketch.createdAt),
    draft: false,
    getExperimentCtor: async () => {
      if (sketch.includes) registerSpaceIncludes(sketch.id, sketch.includes);
      let draftRecovered = false;
      const emergency = !revisionId && sketch.editable && !sketch.room
        ? localStorage.getItem(Online.emergencyDraftKey(sketch.id)) ?? localStorage.getItem(Online.legacyEmergencyDraftKey(sketch.id))
        : null;
      if (emergency) {
        try {
           const saved = JSON.parse(emergency) as { version?: number; sketchId?: string; basedOnRevisionId?: string; shader?: string; tweaks?: TweaksFile };
          const validDraft = (!saved.version || saved.version === 1) && (!saved.sketchId || saved.sketchId === sketch.id);
          const sameBaseline = !saved.basedOnRevisionId || saved.basedOnRevisionId === sketch.savedRevisionId;
          const recover = validDraft && sameBaseline || validDraft && window.confirm("A local draft is based on an older saved version. Recover it?");
          if (recover) {
            draftRecovered = true;
            if (saved.shader) sketch.shader = saved.shader;
            if (saved.tweaks) sketch.tweaks = saved.tweaks;
            localStorage.setItem(Online.emergencyDraftKey(sketch.id), JSON.stringify({
              version: 1,
              sketchId: sketch.id,
              basedOnRevisionId: sketch.savedRevisionId,
              shader: sketch.shader,
              tweaks: sketch.tweaks,
              updatedAt: new Date().toISOString(),
            }));
            localStorage.removeItem(Online.legacyEmergencyDraftKey(sketch.id));
          } else if (validDraft) {
            localStorage.removeItem(Online.emergencyDraftKey(sketch.id));
            localStorage.removeItem(Online.legacyEmergencyDraftKey(sketch.id));
          }
        } catch {}
      }
      discardRuntimeSketch();
      collaboration = roomClient ?? null;
      project.sourceLoaders[path] = async () => loadedShaderSource;
      setRuntimeTweaksFile(sketch.id, sketch.tweaks as TweaksFile);
      cachedThumbnailUrls.set(sketch.id, sketch.thumbnailUrl);
      runtimeSketch = {
        ownerName: sketch.ownerName,
        id: sketch.id,
        project,
        shaderPath: path,
        indexSource: `static readonly sketchParams = { name: ${JSON.stringify(sketch.title)}, category: "", draft: false };`,
        shaderSource: sketch.shader,
        loadedShaderSource,
        loadedTweaks,
        savedTweaksSignature: JSON.stringify(loadedTweaks),
        draftRecovered,
        savedRevisionId: sketch.savedRevisionId,
        loadedRevisionId: sketch.revisionId,
        title: sketch.title,
        editable: sketch.editable,
        historical: sketch.historical,
        thumbnailUrl: sketch.thumbnailUrl,
        visibility: sketch.visibility,
        note: sketch.note,
        category: sketch.category,
        className: sketch.className,
        editableBy: sketch.editableBy,
        purpose: sketch.purpose,
        owned: sketch.owned,
        sectionId: sketch.sectionId,
        manageable: sketch.manageable,
        publicLink: sketch.publicLink,
        room: sketch.room,
        provenance: sketch.provenance,
        transient,
      };
      document.body.classList.add("online-sketch");
      document.body.classList.toggle("online-readonly", !sketch.editable || sketch.historical);
      class OnlineSketch extends Experiment {
        static readonly sketchParams = {
          ...Experiment.sketchParams,
          name: sketch.title,
          date: compactDate(sketch.createdAt),
          category: "",
          draft: false,
        };

        private ctx!: ExperimentContext;

        init(ctx: ExperimentContext): void {
          this.ctx = ctx;
          const baseline = (sketch.tweaks as TweaksFile).baseline;
          if (baseline.twoPass) {
            ctx.canvas.attachPass(new ShaderPass(ctx.canvas.webglContext), PassMode.TwoPass);
            ctx.canvas.setFrameFeedback(baseline.frameFeedback ?? false);
          }
          ctx.canvas.loadShader(sketch.shader);
        }

        update(): void {
          void this.ctx;
        }
      }
      return OnlineSketch;
    },
  };
}

async function openTransientSketch(
  input: {
    title: string;
    shader: string;
    tweaks: TweaksFile;
    thumbnailUrl: string | null;
    action: "create" | "fork" | "save_as";
    metadata?: Partial<Pick<Online.SketchPackage, "note" | "category" | "className" | "sectionId" | "visibility" | "editableBy">>;
    sourceSketchId?: string;
    sourceType?: "online" | "bundled";
    sourceRevisionId?: string;
    sourceTitle?: string;
    sourceOwnerName?: string;
    sourceCreatedAt?: string;
  },
  shouldPushState = true,
): Promise<void> {
  const id = randomUUID();
  const now = new Date().toISOString();
  const sectionId = input.metadata?.sectionId === undefined ? onlineUser.sectionId : input.metadata.sectionId;
  const sketch: Online.SketchPackage = {
    id,
    title: input.title,
    visibility: onlineUser.role === "visitor" ? "private" : input.metadata?.visibility ?? (defaultSketchVisibility === "professor" && onlineUser.role === "student" ? "private" : defaultSketchVisibility),
    className: input.metadata?.className ?? onlineUser.className,
    editableBy: onlineUser.role === "visitor" ? "only_me" : input.metadata?.editableBy ?? defaultSketchEditableBy,
    purpose: null,
    owned: true,
    isDraft: true,
    ownerName: onlineUser.displayName,
    sectionId,
    sectionName: sectionId ? availableSections.find((section) => section.id === sectionId)?.name ?? onlineUser.sectionName : null,
    sourceSketchId: input.sourceSketchId ?? null,
    sourceSketchTitle: input.sourceTitle ?? null,
    sourceSketchType: input.sourceType ?? null,
    savedRevisionId: "",
    savedAt: now,
    createdAt: now,
    updatedAt: now,
    note: input.metadata?.note ?? "",
    category: input.metadata?.category ?? "",
    editable: true,
    manageable: true,
    hasPublicLink: false,
    publicLink: null,
    room: null,
    thumbnailUrl: input.thumbnailUrl ?? "",
    shader: input.shader,
    tweaks: input.tweaks as Record<string, unknown>,
    revisionId: "",
    revisionKind: "create",
    revisionCreatedAt: now,
    historical: false,
    provenance: [],
  };
  if (editorStudio) sketch.includes = await Online.loadSpaceIncludes(editorStudio.uri);
  if (input.thumbnailUrl) cachedThumbnailUrls.set(id, input.thumbnailUrl);
  showEditorPage();
  await launch(onlineDefinition(sketch, undefined, null, input), false, true);
  const url = new URL(window.location.href);
  url.pathname = "/new-shader";
  url.search = editorStudio ? studioQuery(editorStudio.uri) : "";
  if (input.action === "fork" && input.sourceSketchId) {
    url.searchParams.set("fork", input.sourceSketchId);
    url.searchParams.set("source", input.sourceType ?? "online");
    if (input.sourceRevisionId) url.searchParams.set("revision", input.sourceRevisionId);
  }
  const state = { transient: true };
  if (shouldPushState) pushHistoryState(state, url.toString());
  else replaceHistoryState(state, url.toString());
}

async function openTransientFromLocation(shouldPushState = false): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const sourceId = params.get("fork");
  if (sourceId && params.get("source") !== "bundled") {
    const source = await Online.loadSketch(sourceId, params.get("revision") ?? undefined);
    await openSketchCopy("fork", {
      id: source.id,
      type: "online",
      revisionId: source.revisionId,
      title: source.title,
      shader: source.shader,
      tweaks: source.tweaks as TweaksFile,
      thumbnailUrl: source.thumbnailUrl,
      note: source.note,
      category: source.category,
      className: source.className,
      sectionId: source.sectionId,
      ownerName: source.ownerName,
      createdAt: source.createdAt,
    }, {}, shouldPushState);
    return;
  }
  if (sourceId) {
    const definition = experiments.find((candidate) => candidate.id === sourceId);
    if (definition) {
      await launch(definition, false);
      const files = await codePanel?.snapshotFiles() ?? {};
      const source = await activeSketchCopySource(files);
      await openSketchCopy("fork", source, {}, shouldPushState);
      return;
    }
  }
  await createNewSketch(shouldPushState);
}

async function openOnlineSketch(
  summary: Pick<Online.SketchSummary, "id">,
  revisionId?: string,
  shouldPushState = true,
  publicSlug?: string,
): Promise<void> {
  if (shouldPushState && !await confirmUserNavigation()) return;
  const generation = ++navigationGeneration;
  let sketch: Online.SketchPackage;
  try {
    sketch = publicSlug ? await Online.loadPublicSketch(publicSlug) : await Online.loadSketch(summary.id, revisionId);
  } catch (cause) {
    if (generation !== navigationGeneration) return;
    throw cause;
  }
  if (generation !== navigationGeneration) return;
  const space = !publicSlug ? studioFromSketch(sketch.id) : "";
  if (space && onlineUser.did && editorStudio?.uri !== space) await loadEditorClassroom(space, generation);
  if (generation !== navigationGeneration) return;
  let roomClient: SketchCollaboration | null = null;
  if (import.meta.env.MODE !== "demo-archive" && sketch.room && !sketch.historical) {
    const { SketchCollaboration } = await import("../collaboration/SketchCollaboration");
    if (generation !== navigationGeneration) return;
    roomClient = new SketchCollaboration(sketch.room, onlineUser);
    try {
      await roomClient.connect();
    } catch (cause) {
      roomClient.destroy();
      if (generation !== navigationGeneration) return;
      throw cause;
    }
    if (generation !== navigationGeneration) {
      roomClient.destroy();
      return;
    }
    const sharedMetadata = space ? null : roomClient.getMetadata();
    if (sharedMetadata) {
      sketch.title = sharedMetadata.title;
      sketch.note = sharedMetadata.note;
      sketch.category = sharedMetadata.category;
      sketch.className = sharedMetadata.className;
      sketch.sectionId = sharedMetadata.sectionId;
      sketch.visibility = sharedMetadata.visibility;
    } else if (!space && sketch.editable) {
      roomClient.setMetadata({
        title: sketch.title,
        note: sketch.note,
        category: sketch.category,
        className: sketch.className,
        sectionId: sketch.sectionId,
        visibility: sketch.visibility,
      });
    }
    sketch.shader = roomClient.shader.toString();
    const sharedTweaks = roomClient.getTweaks();
    if (sharedTweaks) sketch.tweaks = sharedTweaks;
  }
  if (generation !== navigationGeneration) {
    roomClient?.destroy();
    return;
  }
  showEditorPage();
  await launch(onlineDefinition(sketch, revisionId, roomClient), shouldPushState, true, generation);
  if (generation !== navigationGeneration) return;
  if (space && onlineUser.did) rememberStudioSketch(onlineUser.did, space, sketch.id);
  const url = urlForSketch(sketch.id, revisionId);
  if (publicSlug) url.searchParams.set("public", publicSlug);
  else url.searchParams.delete("public");
  replaceHistoryState({ expId: sketch.id }, url.toString());
}

async function requireOnlineUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me(false).catch(() => null);
  if (existing) {
    return existing;
  }
  if (publicSlugFromLocation() && (sketchIdFromLocation() || /^\/demo\/[^/]+\/?$/.test(window.location.pathname))) {
    anonymousPublicViewer = true;
    return {
      username: "",
      displayName: "Guest viewer",
      role: "student",
      sectionId: null,
      sectionName: null,
      className: "",
    };
  }
  const studio = window.location.pathname.startsWith(`/sketch/${studioSketchPrefix}`);
  window.location.replace(`/login?${studio ? "mode=spaces&" : ""}return=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  return new Promise(() => {});
}

window.addEventListener("classroom-profile-change", event => {
  const user = (event as CustomEvent<Online.OnlineUser>).detail;
  if (!onlineUser || user.did !== onlineUser.did) return;
  onlineUser = user;
  if (runtimeSketch?.owned) runtimeSketch.ownerName = user.displayName;
  updateAccountUi();
});

function updateAccountUi(): void {
  const account = document.getElementById("header-signin");
  const accountName = document.getElementById("header-signin-name");
  if (!account || !accountName) return;
  accountName.textContent = onlineUser.displayName;
  if (onlineUser.studio && onlineUser.did) {
    document.body.classList.add("studio-editor");
    applyStudioHeader(onlineUser, editorStudio);
  }
  const all = document.getElementById("library-all");
  if (all) all.hidden = onlineUser.studio === true || onlineUser.role !== "admin";
  const admin = document.getElementById("header-admin");
  if (admin) admin.hidden = onlineUser.studio ? !onlineUser.spaceOwner : onlineUser.role !== "admin";
  const textureLibrary = document.getElementById("header-library");
  if (textureLibrary) textureLibrary.hidden = onlineUser.role !== "admin";
}

function libraryCard(
  title: string,
  detail: string,
  thumbnail: string | null,
  open: () => void,
): HTMLElement {
  const card = document.createElement("div");
  card.className = "library-card";
  if (thumbnail) {
    const imageLink = document.createElement("a");
    imageLink.href = "#";
    imageLink.addEventListener("click", (event) => { event.preventDefault(); open(); });
    const image = document.createElement("img");
    image.src = thumbnail;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => image.replaceWith(Object.assign(document.createElement("div"), { className: "library-card-placeholder" })));
    imageLink.appendChild(image);
    card.appendChild(imageLink);
  } else {
    const placeholder = document.createElement("div");
    placeholder.className = "library-card-placeholder";
    card.appendChild(placeholder);
  }
  const copy = document.createElement("span");
  copy.className = "library-card-copy";
  const name = document.createElement("strong");
  name.textContent = title;
  const nameLink = document.createElement("a");
  nameLink.href = "#";
  nameLink.appendChild(name);
  nameLink.addEventListener("click", (event) => { event.preventDefault(); open(); });
  const meta = document.createElement("small");
  meta.textContent = detail;
  copy.append(nameLink, meta);
  card.appendChild(copy);
  return card;
}

function showEditorPage(): void {
  document.getElementById("app-row")!.hidden = false;
}

async function openLibrary(list: Online.SketchList, shouldPushState = true): Promise<void> {
  if (shouldPushState) {
    const confirmed = await (demoPlayback?.confirmDeparture() ?? confirmUserNavigation());
    if (!confirmed) return;
    demoPlayback?.setNavigatingAway();
    codePanel?.setNavigatingAway(true);
  }
  window.location.href = `/browse?${editorStudio ? studioQuery(editorStudio.uri, { list }) : new URLSearchParams({ list })}`;
}

async function showRevisions(): Promise<void> {
  if (!runtimeSketch) {
    window.alert("Bundled professor sketches do not have online revisions.");
    return;
  }
  const sketchId = runtimeSketch.id;
  const scrim = document.getElementById("revision-scrim")!;
  const list = document.getElementById("revision-list")!;
  scrim.hidden = false;
  list.textContent = "Loading…";
  try {
    const revisions = await Online.listRevisions(sketchId);
    list.replaceChildren();
    const draftRaw = localStorage.getItem(Online.emergencyDraftKey(sketchId));
    if (draftRaw && !runtimeSketch.historical) {
      const draft = document.createElement("section");
      draft.className = "revision-draft";
      const title = document.createElement("strong");
      title.textContent = "Working draft";
      const detail = document.createElement("small");
      try {
        const value = JSON.parse(draftRaw) as { updatedAt?: string };
        detail.textContent = value.updatedAt ? `Draft autosaved locally ${new Date(value.updatedAt).toLocaleString()}` : "Draft autosaved locally";
      } catch {
        detail.textContent = "Draft autosaved locally";
      }
      const actions = document.createElement("div");
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "Save now";
      save.addEventListener("click", () => {
        if (!codePanel) return;
        void codePanel.snapshotFiles().then((files) => saveRuntimeSketch(files)).then(() => showRevisions());
      });
      const discard = document.createElement("button");
      discard.type = "button";
      discard.textContent = "Discard draft";
      discard.addEventListener("click", () => {
        if (!window.confirm("Discard changes since your last save? Recovery autosaves will remain available.")) return;
        localStorage.removeItem(Online.emergencyDraftKey(sketchId));
        scrim.hidden = true;
        void openOnlineSketch({ id: sketchId });
      });
      actions.append(save, discard);
      draft.append(title, detail, actions);
      list.appendChild(draft);
    }
    if (runtimeSketch.provenance.length) {
      const heading = document.createElement("h3");
      heading.textContent = "Provenance";
      list.appendChild(heading);
      for (const ancestor of runtimeSketch.provenance) {
        const row = document.createElement("div");
        row.className = "revision-row";
        const title = document.createElement("strong");
        title.textContent = ancestor.title;
        const detail = document.createElement("small");
        detail.textContent = `${ancestor.ownerName} · ${ancestor.sourceType}`;
        row.append(title, detail);
        list.appendChild(row);
      }
    }
    const savedRevisions = revisions.filter((revision) => revision.kind !== "autosave");
    const recoveryRevisions = revisions.filter((revision) => revision.kind === "autosave");
    const actionLabel = (revision: Online.SketchRevision) => revisionActionLabel(revision.action, revision.kind === "manual");
    const appendHeading = (text: string) => {
      const heading = document.createElement("h3");
      heading.textContent = text;
      list.appendChild(heading);
    };
    appendHeading("Saved versions");
    for (const revision of savedRevisions) {
      const button = createRevisionRow(revision, () => {
        scrim.hidden = true;
        void openOnlineSketch({ id: sketchId }, revision.id);
      });
      const thumb = document.createElement("img");
      thumb.src = revision.thumbnailUrl;
      thumb.alt = "";
      thumb.className = "revision-thumbnail";
      const status = document.createElement("small");
       status.textContent = revision.compiled ? "Compiled" : "Compile failed";
      button.prepend(thumb);
      button.insertBefore(status, button.children[1]);
      list.appendChild(button);
    }
    if (recoveryRevisions.length) {
      const groups = new Map<string, Online.SketchRevision[]>();
      for (const revision of recoveryRevisions) {
        const day = new Date(revision.createdAt).toLocaleDateString();
        const group = groups.get(day) ?? [];
        group.push(revision);
        groups.set(day, group);
      }
      for (const [day, revisionsForDay] of groups) {
        const details = document.createElement("details");
        details.className = "revision-recovery-group";
        const summary = document.createElement("summary");
        summary.textContent = `Recovery autosaves — ${day} (${revisionsForDay.length})`;
        details.appendChild(summary);
      for (const revision of revisionsForDay) {
        const button = document.createElement("button");
        button.className = "revision-row";
        button.type = "button";
        const label = document.createElement("span");
        label.textContent = new Date(revision.createdAt).toLocaleString();
        const detail = document.createElement("small");
        detail.textContent = `${actionLabel(revision)} · ${revision.createdByName}`;
        const thumb = document.createElement("img");
        thumb.src = revision.thumbnailUrl;
        thumb.alt = "";
        thumb.className = "revision-thumbnail";
        button.prepend(thumb);
        button.append(label, detail);
        button.addEventListener("click", () => {
          scrim.hidden = true;
          void openOnlineSketch({ id: sketchId }, revision.id);
        });
        details.appendChild(button);
      }
        list.appendChild(details);
      }
    }
  } catch (err) {
    list.textContent = err instanceof Error ? err.message : String(err);
  }
}

async function restoreCurrentRevision(): Promise<void> {
  const current = runtimeSketch;
  if (!current?.historical || !current.manageable) return;
  if (!window.confirm("Restore this version as the current saved version?")) return;
  const revision = await Online.saveRevision(current.id, {
    shader: current.loadedShaderSource,
    tweaks: current.loadedTweaks,
    kind: "manual",
    action: "restore",
    sourceRevisionId: current.loadedRevisionId,
  });
  localStorage.removeItem(Online.emergencyDraftKey(current.id));
  await openOnlineSketch({ id: current.id }, undefined, false);
  try {
    const restored = runtimeSketch;
    if (restored?.id === current.id && await requestRuntimeScreenshot(restored)) {
      await savePendingThumbnail(restored, revision.id, true);
    }
  } catch (err) {
    console.error("Restored thumbnail failed:", err);
  }
}

function exportActiveSketch(): void {
  if (!activeExperimentId || (!runtimeSketch?.owned && onlineUser.role !== "admin")) return;
  const id = activeExperimentId;
  const sketch = runtimeSketch;
  openExportPopup({
    single: {
      id,
      title: sketch?.title ?? id,
      thumbnailUrl: sketch?.thumbnailUrl ?? cachedThumbnailUrls.get(id),
      async load() {
        const payload = tweaks.filePayload();
        const files = await codePanel?.snapshotFiles() ?? {};
        let shader = files["shader.frag"] ?? sketch?.shaderSource;
        if (!shader) {
          const suffix = `/${id}/shader.frag`;
          const project = projects.find(candidate => Object.keys(candidate.sourceLoaders).some(path => path.endsWith(suffix)));
          const entry = project && Object.entries(project.sourceLoaders).find(([path]) => path.endsWith(suffix));
          shader = entry ? await entry[1]() : "";
        }
        return {
          shader,
          tweaks: { ...payload, main: "" },
          aspect: tweaks.sketchAspect,
          ownerName: sketch?.ownerName ?? "Unknown",
          note: sketch?.note,
          thumbnailUrl: await thumbnailUrlFor(id),
          includes: sketchIncludeFiles[id],
        };
      },
    },
  });
}

async function copyThumbnail(fromUrl: string | null, toId: string): Promise<void> {
  if (!fromUrl) return;
  const response = await fetch(fromUrl);
  if (!response.ok) return;
  const blob = await response.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  await Online.saveThumbnail(toId, { canonicalDataUrl: dataUrl });
}

interface SketchCopySource {
  id: string;
  type: "online" | "bundled";
  revisionId?: string;
  title: string;
  shader: string;
  tweaks: TweaksFile;
  thumbnailUrl: string | null;
  note: string;
  category: string;
  className: string;
  sectionId: string | null;
  ownerName?: string;
  createdAt?: string;
}

async function activeSketchCopySource(files: Record<string, string>): Promise<SketchCopySource> {
  if (!activeExperimentId) throw new Error("No sketch is loaded");
  const shader = files["shader.frag"] ?? runtimeSketch?.shaderSource;
  if (shader === undefined) throw new Error("shader.frag is missing");
  const current = runtimeSketch;
  const params = activeExperiment
    ? (activeExperiment.constructor as unknown as { sketchParams: SketchParams }).sketchParams
    : Experiment.sketchParams;
  const source: SketchCopySource = {
    id: current?.transient?.sourceSketchId ?? activeExperimentId,
    type: current?.transient?.sourceType ?? (current ? "online" : "bundled"),
    revisionId: current?.transient?.sourceRevisionId ?? current?.loadedRevisionId,
    title: current?.title ?? params.name,
    shader,
    tweaks: tweaks.copyPayload(),
    thumbnailUrl: current?.thumbnailUrl ?? null,
    note: current?.note ?? "",
    category: current?.category ?? params.category ?? "",
    className: current?.className ?? onlineUser.className,
    sectionId: current ? current.sectionId : onlineUser.sectionId,
    ownerName: current?.transient?.sourceOwnerName ?? (current ? onlineUser.displayName : "Bundled sketch"),
    createdAt: current?.transient?.sourceCreatedAt ?? (current ? undefined : params.date),
  };
  if (!source.thumbnailUrl) source.thumbnailUrl = await thumbnailUrlFor(activeExperimentId);
  return source;
}

async function openSketchCopy(
  kind: "fork" | "save_as",
  source: SketchCopySource,
  changes: SketchMetadataChanges = {},
  shouldPushState = true,
): Promise<void> {
  const name = (changes.title ?? source.title).trim() || "Untitled Shader";
  const title = kind === "save_as" ? `${name.slice(0, 113).trimEnd()} (Copy)` : name.slice(0, 120);
  await openTransientSketch({
    title,
    shader: source.shader,
    tweaks: source.tweaks,
    thumbnailUrl: source.thumbnailUrl,
    action: kind,
    metadata: {
      note: changes.note ?? source.note,
      category: changes.category ?? (onlineUser.studio && !availableCategories.some(category => category.id === source.category) ? "" : source.category),
      className: onlineUser.role === "admin" ? changes.className ?? source.className : onlineUser.className,
      sectionId: onlineUser.role === "admin"
        ? changes.sectionId === undefined ? source.sectionId : changes.sectionId
        : onlineUser.sectionId,
      visibility: "private",
      editableBy: "only_me",
    },
    ...(kind === "fork" ? {
      sourceSketchId: source.id,
      sourceType: source.type,
      sourceRevisionId: source.revisionId,
      sourceTitle: source.title,
      sourceOwnerName: source.ownerName,
      sourceCreatedAt: source.createdAt,
    } : {}),
  }, shouldPushState);
}

async function openCopyOfActiveSketch(
  kind: "fork" | "save_as",
  files: Record<string, string>,
  changes: SketchMetadataChanges,
): Promise<void> {
  if (runtimeSketch?.transient) return;
  await openSketchCopy(kind, await activeSketchCopySource(files), changes);
}

function discardRuntimeSketch(): void {
  if (!runtimeSketch) return;
  window.clearTimeout(runtimeRecoveryTimer);
  runtimeRecoveryTimer = undefined;
  pendingRuntimeRecovery = null;
  lastRuntimeRecoveryContent = "";
  stopUniformObserver?.();
  stopUniformObserver = null;
  stopControlObserver?.();
  stopControlObserver = null;
  stopShaderObserver?.();
  stopShaderObserver = null;
  stopTweaksObserver?.();
  stopTweaksObserver = null;
  stopMetadataObserver?.();
  stopMetadataObserver = null;
  window.clearInterval(collaborationUniformTimer);
  window.clearTimeout(collaborationTweaksTimer);
  window.clearTimeout(collaborationShaderTimer);
  collaborationUniformTimer = undefined;
  collaborationTweaksTimer = undefined;
  collaborationShaderTimer = undefined;
  collaboration?.destroy();
  collaboration = null;
  delete runtimeSketch.project.sourceLoaders[runtimeSketch.shaderPath];
  setRuntimeTweaksFile(runtimeSketch.id, null);
  cachedThumbnailUrls.delete(runtimeSketch.id);
  runtimeSketch = null;
  document.body.classList.remove("online-sketch");
}

function sameSharedValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function markCollaborativeUniformSaved(name: string): void {
  const meta = activeExperiment?.uniformParser?.metas.find((item) => item.name === name);
  if (!meta) return;
  const namespace = tweaks.valuesGroup.nameSpace as Record<string, { value: unknown; saved: unknown }>;
  const base = `${meta.folder} / ${meta.name}`;
  const keys = meta.components > 1 && !meta.isColor
    ? ["x", "y", "z", "w"].slice(0, meta.components).map((axis) => `${base}.${axis}`)
    : [base];
  for (const key of keys) {
    const prop = namespace[key];
    if (prop) prop.saved = Array.isArray(prop.value) ? prop.value.slice() : prop.value;
  }
}

function applyCollaborativeUniforms(names: Iterable<string>): void {
  if (!collaboration || !activeExperiment) return;
  for (const name of names) {
    const value = collaboration.uniforms.get(name);
    if (typeof value === "number" || Array.isArray(value)) {
      activeExperiment.setUniform(name, value);
      markCollaborativeUniformSaved(name);
      if (name === "u_drag" && Array.isArray(value) && value.length >= 2) {
        shaderCanvas.dragX = Number(value[0]) || 0;
        shaderCanvas.dragY = Number(value[1]) || 0;
        const pointer = input.pointer(0);
        if (!pointer.isDown) {
          pointer.dragOffset.x = shaderCanvas.dragX;
          pointer.dragOffset.y = shaderCanvas.dragY;
        }
      }
    }
  }
}

function collaborativeValue(value: unknown): value is CollaborativeValue {
  return typeof value === "number" || typeof value === "string" || typeof value === "boolean" ||
    (Array.isArray(value) && value.every((item) => typeof item === "number"));
}

function applyCollaborativeMetadata(value: CollaborativeRoomMetadata): void {
  if (!runtimeSketch) return;
  runtimeSketch.title = value.title;
  runtimeSketch.note = value.note;
  runtimeSketch.category = value.category;
  runtimeSketch.className = value.className;
  runtimeSketch.sectionId = value.sectionId;
  runtimeSketch.visibility = value.visibility;
  document.getElementById("header-editing-name")!.textContent = value.title;
  window.dispatchEvent(new Event("room-settings-change"));
}

function markCollaborativeControlSaved(name: string, value: CollaborativeValue): void {
  const prop = (tweaks.valuesGroup.nameSpace as Record<string, { value: unknown; saved: unknown }>)[name];
  if (prop) prop.saved = Array.isArray(value) ? value.slice() : value;
}

function applyCollaborativeControls(names: Iterable<string>): void {
  if (!collaboration) return;
  const namespace = tweaks.valuesGroup.nameSpace as Record<string, { value: unknown; saved: unknown }>;
  for (const name of names) {
    const value = collaboration.controls.get(name);
    const prop = namespace[name];
    if (!prop || !collaborativeValue(value)) continue;
    prop.value = Array.isArray(value) ? value.slice() : value;
    markCollaborativeControlSaved(name, value);
  }
}

function scheduleCollaborativeTweaks(): void {
  if (!collaboration || collaborationTweaksTimer !== undefined) return;
  collaborationTweaksTimer = window.setTimeout(() => {
    collaborationTweaksTimer = undefined;
    collaboration?.setTweaks(tweaks.filePayload());
  }, 1000);
}

function startCollaborativeRuntime(): void {
  if (!collaboration || !activeExperiment || !runtimeSketch?.room) return;
  const presence = document.getElementById("room-presence");
  const pointers = document.getElementById("room-pointers");
  if (presence && pointers) collaboration.attachPresence(presence, pointers);
  applyCollaborativeUniforms(collaboration.uniforms.keys());
  stopUniformObserver = collaboration.onUniforms((names) => applyCollaborativeUniforms(names));
  applyCollaborativeControls(collaboration.controls.keys());
  stopControlObserver = collaboration.onControls((names) => applyCollaborativeControls(names));
  if (Debug.isKiosk()) {
    stopShaderObserver = collaboration.onShader((source) => {
      window.clearTimeout(collaborationShaderTimer);
      collaborationShaderTimer = window.setTimeout(() => {
        collaborationShaderTimer = undefined;
        if (!runtimeSketch?.room) return;
        void applyShaderEdit(runtimeSketch.shaderPath, source);
      }, 400);
    });
  }
  stopTweaksObserver = collaboration.onTweaks((value) => {
    if (!runtimeSketch || !collaboration) return;
    setRuntimeTweaksFile(runtimeSketch.id, value);
    void tweaks.loadTweaksFile(runtimeSketch.id).then(() => {
      if (collaboration) {
        applyCollaborativeUniforms(collaboration.uniforms.keys());
        applyCollaborativeControls(collaboration.controls.keys());
      }
    });
  });
  if (!studioFromSketch(runtimeSketch?.id ?? "")) stopMetadataObserver = collaboration.onMetadata(applyCollaborativeMetadata);
  if (!runtimeSketch.editable) return;
  collaborationUniformTimer = window.setInterval(() => {
    if (!collaboration || !activeExperiment) return;
    let changed = false;
    for (const meta of activeExperiment.uniformParser?.metas ?? []) {
      if (meta.runtime) continue;
      const value = activeExperiment.getUniform(meta.name);
      if (typeof value !== "number" && !Array.isArray(value)) continue;
      if (sameSharedValue(value, collaboration.uniforms.get(meta.name))) continue;
      collaboration.setUniform(meta.name, value);
      markCollaborativeUniformSaved(meta.name);
      changed = true;
    }
    if (runtimeSketch?.room) {
      const now = performance.now();
      if (now - lastCollaborativeDragAt >= 250) {
        const drag = [input.pointer(0).dragOffset.x, input.pointer(0).dragOffset.y];
        if (!sameSharedValue(drag, collaboration.uniforms.get("u_drag"))) {
          collaboration.setUniform("u_drag", drag);
        }
        lastCollaborativeDragAt = now;
      }
    }
    const namespace = tweaks.valuesGroup.nameSpace as Record<string, { value: unknown }>;
    for (const [name, prop] of Object.entries(namespace)) {
      if (!collaborativeValue(prop.value)) continue;
      if (sameSharedValue(prop.value, collaboration.controls.get(name))) continue;
      collaboration.setControl(name, prop.value);
      markCollaborativeControlSaved(name, prop.value);
      changed = true;
    }
    if (changed) scheduleCollaborativeTweaks();
  }, 120);
}

async function saveRuntimeSketch(files: Record<string, string>): Promise<boolean> {
  if (!runtimeSketch) return false;
  const current = runtimeSketch;
  const existingSave = runtimeSaves.get(current);
  if (existingSave) return existingSave;
  const shader = files["shader.frag"] ?? current.shaderSource;
  const savedTweaks = tweaks.filePayload();
  const currentCollaboration = current.room ? collaboration : null;
  window.clearTimeout(runtimeRecoveryTimer);
  runtimeRecoveryTimer = undefined;
  pendingRuntimeRecovery = null;
  const previousUrl = window.location.href;
  const previousState = history.state;
  const url = urlForSketch(current.id);
  let ownedUrl = url.toString();
  let ownedGeneration = navigationGeneration;
  replaceHistoryState({ expId: current.id }, ownedUrl);

  const save: Promise<boolean> = runtimeRevisionQueue
    .catch(() => {})
    .then(async () => {
      try {
        if (current.transient) {
          const transient = current.transient;
          const createdId = randomUUID();
          const createInput: Parameters<typeof Online.createSketch>[0] = {
            id: createdId,
            space: editorStudio?.uri,
            title: current.title,
            shader,
            tweaks: savedTweaks,
            sourceSketchId: transient.sourceSketchId,
            sourceType: transient.sourceType,
            sourceRevisionId: transient.sourceRevisionId,
            sourceTitle: transient.sourceTitle,
            sourceOwnerName: transient.sourceOwnerName,
            sourceCreatedAt: transient.sourceCreatedAt,
            action: transient.action,
            editableBy: current.editableBy,
            visibility: current.visibility,
            note: current.note,
            category: current.category,
            className: current.className,
            sectionId: current.sectionId,
            isDraft: false,
          };
          let created: Online.SketchSummary;
          try {
            created = await Online.createSketch(createInput);
          } catch (error) {
            if (onlineUser.studio || transient.action !== "fork" || transient.sourceType !== "online" || !(error instanceof Error) || error.message !== "Source sketch not found") throw error;
            created = await Online.createSketch({
              ...createInput,
              sourceSketchId: undefined,
              sourceType: undefined,
              sourceRevisionId: undefined,
              sourceTitle: undefined,
              sourceOwnerName: undefined,
              sourceCreatedAt: undefined,
              action: "create",
            });
          }
          try {
            if (await requestRuntimeScreenshot(current)) {
              await uploadPendingThumbnail(current.id, created.id, undefined, true);
            } else if (runtimeSketch === current) {
              await copyThumbnail(transient.thumbnailUrl, created.id);
            }
          } catch (err) {
            console.error("Saved thumbnail failed:", err);
            if (runtimeSketch === current && err instanceof Error) Debug.showError(err.message);
          }
          if (runtimeSketch !== current || activeExperimentId !== current.id) return true;
          if (created.shortId) sketchShortIds.set(created.id, created.shortId);
          const savedUrl = urlForSketch(created.id);
          ownedUrl = savedUrl.toString();
          replaceHistoryState({ expId: created.id }, ownedUrl);
          ownedGeneration = navigationGeneration + 1;
          await openOnlineSketch(created, undefined, false);
        } else {
          if (current.room) {
            if (!currentCollaboration) throw new Error("Collaboration is unavailable");
            currentCollaboration.setTweaks(savedTweaks);
            const revision = await Online.saveRevision(current.id, { kind: "manual", action: "collaboration_snapshot" });
            current.loadedTweaks = structuredClone(savedTweaks);
            current.savedTweaksSignature = JSON.stringify(savedTweaks);
            current.savedRevisionId = revision.id;
            current.loadedRevisionId = revision.id;
            try {
              if (current.manageable && await requestRuntimeScreenshot(current)) {
                await savePendingThumbnail(current, revision.id, true);
              }
            } catch (err) {
              console.error("Saved thumbnail failed:", err);
              if (runtimeSketch === current && err instanceof Error) Debug.showError(err.message);
            }
            return true;
          }
          if (!current.editable || current.historical) throw new Error("Use Save As to make an editable copy");
          try {
            localStorage.setItem(
              Online.emergencyDraftKey(current.id),
              JSON.stringify({ version: 1, sketchId: current.id, basedOnRevisionId: current.savedRevisionId, shader, tweaks: savedTweaks, updatedAt: new Date().toISOString() }),
            );
          } catch (err) {
            console.error("Local draft save failed:", err);
          }
          const revision = await Online.saveRevision(current.id, {
            shader,
            tweaks: savedTweaks,
            baseRevisionId: current.savedRevisionId,
            kind: "manual",
            action: "save",
          });
          current.shaderSource = shader;
          current.loadedShaderSource = shader;
          current.loadedTweaks = structuredClone(savedTweaks);
          current.savedTweaksSignature = JSON.stringify(savedTweaks);
          current.savedRevisionId = revision.id;
          current.loadedRevisionId = revision.id;
          current.project.sourceLoaders[current.shaderPath] = async () => shader;
          localStorage.removeItem(Online.emergencyDraftKey(current.id));
          if (runtimeSketch === current) {
            lastRuntimeRecoveryContent = JSON.stringify([shader, savedTweaks]);
          }
          try {
            if (current.manageable && await requestRuntimeScreenshot(current)) {
              await savePendingThumbnail(current, revision.id, true);
            }
          } catch (err) {
            console.error("Saved thumbnail failed:", err);
            if (runtimeSketch === current && err instanceof Error) Debug.showError(err.message);
          }
        }
        return true;
      } catch (err) {
        if (window.location.href === ownedUrl && navigationGeneration === ownedGeneration) {
          replaceHistoryState(previousState ?? {}, previousUrl);
        }
        throw err;
      } finally {
        if (runtimeSaves.get(current) === save) runtimeSaves.delete(current);
      }
    });
  runtimeSaves.set(current, save);
  runtimeRevisionQueue = save.then(() => {}, () => {});
  return save;
}

async function flushRuntimeRecovery(): Promise<void> {
  window.clearTimeout(runtimeRecoveryTimer);
  runtimeRecoveryTimer = undefined;
  const pending = pendingRuntimeRecovery;
  pendingRuntimeRecovery = null;
  if (autosaveDisabled || !pending || runtimeSketch !== pending.sketch || runtimeSaves.has(pending.sketch)) return;
  const signature = JSON.stringify([pending.shader, pending.tweaks]);
  if (signature === lastRuntimeRecoveryContent) return;
  const upload = runtimeRevisionQueue
    .catch(() => {})
    .then(async () => {
      if (runtimeSketch !== pending.sketch || runtimeSaves.has(pending.sketch)) return;
      const revision = await Online.saveRevision(pending.sketch.id, {
        shader: pending.shader,
        tweaks: pending.tweaks,
        kind: "autosave",
        action: "autosave",
        trigger: pending.trigger,
      });
      lastRuntimeRecoveryContent = signature;
      if (!revision.unchanged) {
        if (await requestRuntimeScreenshot(pending.sketch)) {
          await savePendingThumbnail(pending.sketch, revision.id, false);
        }
      }
    });
  const handled = upload.catch((err) => {
    console.error("Recovery autosave failed:", err);
    if (runtimeSketch === pending.sketch) pendingRuntimeRecovery = pending;
  });
  runtimeRevisionQueue = handled;
  await handled;
}

async function autosaveRuntimeSketch(
  files: Record<string, string>,
  trigger: "compile" | "tweak_change" | "periodic" = "compile",
  flush = false,
): Promise<boolean> {
  const current = runtimeSketch;
  if (
    autosaveDisabled ||
    !current ||
    current.transient !== undefined ||
    !current.editable ||
    current.historical ||
    current.room ||
    runtimeSaves.has(current)
  ) return false;
  const shader = files["shader.frag"] ?? current.shaderSource;
  const tweakData = tweaks.filePayload();
  const draftKey = Online.emergencyDraftKey(current.id);
  const unchanged = shader === current.loadedShaderSource &&
    JSON.stringify(tweakData) === current.savedTweaksSignature;
  if (unchanged) {
    localStorage.removeItem(draftKey);
    pendingRuntimeRecovery = null;
    window.clearTimeout(runtimeRecoveryTimer);
    runtimeRecoveryTimer = undefined;
    return false;
  }
  try {
    localStorage.setItem(draftKey, JSON.stringify({ version: 1, sketchId: current.id, basedOnRevisionId: current.savedRevisionId, shader, tweaks: tweakData, updatedAt: new Date().toISOString() }));
  } catch (err) {
    console.error("Local draft save failed:", err);
  }
  current.shaderSource = shader;
  pendingRuntimeRecovery = { sketch: current, shader, tweaks: structuredClone(tweakData), trigger };
  window.clearTimeout(runtimeRecoveryTimer);
  runtimeRecoveryTimer = window.setTimeout(() => void flushRuntimeRecovery(), 10000);
  if (flush) await flushRuntimeRecovery();
  return true;
}

function scheduleRuntimeTweaksAutosave(): void {
  window.clearTimeout(runtimeTweaksAutosaveTimer);
  runtimeTweaksAutosaveTimer = window.setTimeout(() => {
    runtimeTweaksAutosaveTimer = undefined;
    const current = runtimeSketch;
    if (!current?.editable || current.historical || current.room || !codePanel) return;
    void codePanel.snapshotFiles().then((files) => autosaveRuntimeSketch(files, "tweak_change"));
  }, 1500);
}

let startTime = 0;
let lastTime = 0;
/** Set by the Tweaks panel's Screenshot button; captured after the next render. */
let screenshotPending = false;
const requestScreenshot = (experimentId = activeExperimentId) => new Promise<boolean>((resolve) => {
  screenshotWaiters.push({ experimentId, resolve });
  screenshotPending = true;
  tweaks.setScreenshotStatus("saving");
});

const requestRuntimeScreenshot = (sketch: RuntimeSketch): Promise<boolean> =>
  runtimeSketch === sketch && activeExperimentId === sketch.id
    ? requestScreenshot(sketch.id)
    : Promise.resolve(false);

const cancelScreenshotRequests = (experimentId: string | null): void => {
  const cancelled = screenshotWaiters.filter((waiter) => waiter.experimentId === experimentId);
  screenshotWaiters = screenshotWaiters.filter((waiter) => waiter.experimentId !== experimentId);
  screenshotPending = screenshotWaiters.length > 0;
  for (const waiter of cancelled) waiter.resolve(false);
  if (!screenshotPending) tweaks?.setScreenshotStatus("idle");
};
let pendingThumbnailDataUrl: string | null = null;
let pendingRevisionThumbnailDataUrl: string | null = null;
let pendingThumbnailExperimentId: string | null = null;
let screenshotRevision = 0;
let screenshotWaiters: Array<{
  experimentId: string | null;
  resolve: (captured: boolean) => void;
}> = [];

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

function categoryName(category: string): string {
  return availableCategories.find((item) => item.id === category)?.name ?? category;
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
}

function setActiveSortOption(value: string): void {
  sortOptions.forEach((opt) => {
    const isActive = opt.dataset.value === value;
    opt.classList.toggle("active", isActive);
    opt.textContent =
      (isActive ? "âœ“ " : "") + opt.textContent!.replace(/^âœ“\s*/, "");
  });
}

let sortOptions: NodeListOf<HTMLButtonElement> = document.querySelectorAll(".sort-option");
let pollDemoUniforms: (() => boolean) | null = null;
let demoPlayback: import("./Demo").DemoPlayback | null = null;
let isPaused = false;
let pausedClockTime = 0;
let roomClockOffset = 0;
let syncTimeControls = () => {};

function teardownActiveExperiment(): void {
  const previousId = activeExperimentId;
  cancelScreenshotRequests(previousId);
  pauseBtn.classList.add("hidden");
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
  syncTimeControls();
}

/** What a sketch is called in a list: its category ahead of its name when it
 *  has one, so related sketches read as a set. */
function displayName(definition: ExperimentDefinition): string {
  return definition.category
    ? `${categoryName(definition.category)} / ${definition.name}`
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
  img.classList.add("thumbnail-loading");
  img.decoding = "async";
  img.onload = () => {
    img.classList.remove("thumbnail-loading");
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
        const label = definition.category ? categoryName(definition.category) : "";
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

    btn.addEventListener("click", () => void (async () => {
      if (!await confirmUserNavigation()) return;
      setMenuOpen(false);
      await launch(definition);
    })());
    parent.appendChild(btn);
  };

  const autosaves: ExperimentDefinition[] = [];
  const regularExperiments = experiments.filter(
    (definition) => !!definition.category,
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

function launch(
  definition: ExperimentDefinition,
  shouldPushState = true,
  /** Re-launch even if this sketch is already the running one. Used by the
   *  index.ts hot-swap, where the id is unchanged but the class behind it is
   *  new â€” without this the early-out below would re-render the UI from the
   *  old instance and the edit would appear to do nothing. */
  force = false,
  generation = ++navigationGeneration,
): Promise<void> {
  if (shouldPushState && document.body.classList.contains("demo-editor")) {
    window.location.href = urlForSketch(definition.id).toString();
    return Promise.resolve();
  }
  const pending = launchQueue
    .catch(() => {})
    .then(() => performLaunch(definition, shouldPushState, force, generation));
  launchQueue = pending.catch(() => {});
  return pending;
}

async function performLaunch(
  definition: ExperimentDefinition,
  shouldPushState: boolean,
  force: boolean,
  generation: number,
): Promise<void> {
  if (generation !== navigationGeneration) return;
  showEditorPage();
  if (!force && definition.id === activeExperimentId && activeExperiment) {
    updateLaunchUI(activeExperiment);
    return;
  }

  teardownActiveExperiment();
  const loadingOverlay = document.getElementById("loading-overlay");

  // Hide loader immediately so it doesn't block the thumbnail view

  // Show thumbnail immediately when sketch is selected
  if (loadingOverlay) {
    const thumbnailUrl = await thumbnailUrlFor(definition.id);
    if (generation !== navigationGeneration) return;
    const loadingImage = loadingOverlay.querySelector("img");
    if (loadingImage) {
      if (thumbnailUrl) loadingImage.src = thumbnailUrl;
      else loadingImage.removeAttribute("src");
    }
    loadingOverlay.classList.remove("hidden");
  }
  const ExperimentCtor = await definition.getExperimentCtor();
  if (generation !== navigationGeneration) {
    if (runtimeSketch?.id === definition.id) discardRuntimeSketch();
    return;
  }
  activeExperimentId = definition.id;
  document.body.classList.toggle("online-sketch", !!runtimeSketch);
  if (!runtimeSketch) document.body.classList.add("online-readonly");
  activeExperiment = new ExperimentCtor();
  startTime = performance.now() / 1000;
  lastTime = startTime;
  pausedClockTime = 0;
  roomClockOffset = 0;
  shaderCanvas.playbackSettings = normalizeSketchPlayback();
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
  codePanel?.setCompileError(null);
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
    if (runtimeSketch?.room) discardRuntimeSketch();
    loadingOverlay?.classList.add("hidden");
    return;
  }

  // 2. Hand the sketch to Tweaks: it builds the merged group (shader uniforms +
  // sketch tweaks() + sources), loads the committed tweaks.json, and the loop's
  // applyTweaks() drives uniforms/passes/textures/extensions from there.
  await tweaks?.launch(activeExperiment, shaderCanvas, activeExperimentId);
  if (generation !== navigationGeneration) {
    teardownActiveExperiment();
    return;
  }
  if (runtimeSketch?.id === activeExperimentId && !runtimeSketch.draftRecovered) {
    runtimeSketch.savedTweaksSignature = JSON.stringify(tweaks.filePayload());
  }
  if (runtimeSketch && tweaks.sketchTwoPass !== shaderCanvas.hasSecondPass) {
    shaderCanvas.clearPass();
    if (tweaks.sketchTwoPass) shaderCanvas.attachPass(new ShaderPass(shaderCanvas.webglContext), PassMode.TwoPass);
    shaderCanvas.setFrameFeedback(tweaks.sketchTwoPass && tweaks.sketchFrameFeedback);
    shaderCanvas.loadShader(runtimeSketch.shaderSource);
  } else if (runtimeSketch) {
    shaderCanvas.setFrameFeedback(tweaks.sketchTwoPass && tweaks.sketchFrameFeedback);
  }
  applyDownsample(shaderCanvas, tweaks?.sketchDownsample);
  startCollaborativeRuntime();

  // Toggled, not added: switching from a sketch with timelines to one without
  // used to leave the class behind, which showed an empty panel â€” and now
  // would also offer a Timeline menu item with nothing to reveal.
  document.body.classList.toggle(
    "has-timeline",
    timelinesEnabled && activeExperiment.snapshotTimelines.length > 0 && Debug.isEditing(),
  );

  // Show UI immediately while shaders compile in the background
  if (!demoPlayback) updateLaunchUI(activeExperiment);
  syncTimeControls();
  // The sketch's saved framing applies wherever it runs, panel or not. Once
  // now and once after layout settles: the size is derived from the space the
  // canvas has, and at launch the panels have not finished claiming theirs, so
  // measuring immediately gives the pre-layout box.
  applySketchAspect(tweaks?.sketchAspect ?? null);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (generation === navigationGeneration) applySketchAspect(tweaks?.sketchAspect ?? null);
    });
  });
  if (!demoPlayback) codePanel?.refresh();

  if (shouldPushState) {
    const url = urlForSketch(definition.id);
    pushHistoryState({ expId: definition.id }, url.toString());
  }

  // Compile shaders in the background (non-blocking with KHR_parallel_shader_compile)
  // Schedule these to happen after the UI is shown. Hold the experiment in a
  // local: a frame is long enough for the back button (or another launch) to
  // tear this one down, and applying tweaks to a destroyed sketch throws.
  const launched = activeExperiment;
  requestAnimationFrame(async () => {
    if (generation !== navigationGeneration || activeExperiment !== launched) return; // superseded while we waited

    // 3. Render the very first frame so the canvas has the new content
    shaderCanvas.time = playbackPlaying() && runtimeSketch?.room ? (Date.now() / 1000) % 4096 : 0;
    launched.applyTweaks();
    if (!demoPlayback) codePanel?.refresh();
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
 * compile-error message, null on success, or undefined if cancelled. The code
 * panel shows errors in its status bar; hot-reload relies on the Debug overlay.
 */
export function applyShaderEdit(
  path: string,
  content: string,
): Promise<string | null | undefined> {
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
      path.startsWith(CORE_INCLUDE_PREFIX) ||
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
          () => {
            Debug.clear();
            codePanel?.setCompileError(null);
            resolve(null);
          },
          (err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            Debug.showError(msg);
            codePanel?.setCompileError(msg);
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
      shaderCanvas.startShaderRecompile(
        sourceToLoad,
        async () => {
          try {
            // Rebuild shader-derived uniform metadata while preserving the
            // live group values, so an edit picks up added/removed uniforms
            // without reloading tweaks.json over unsaved edits.
            if (activeExperiment) {
              await tweaks.refreshShaderUniforms();
            }
            Debug.clear();
            codePanel?.setCompileError(null);
            resolve(null);
          } catch (innerErr) {
            const msg =
              innerErr instanceof Error ? innerErr.message : String(innerErr);
            Debug.showError(msg);
            codePanel?.setCompileError(msg);
            console.error("Shader post-recompile failed:", innerErr);
            resolve(msg);
          }
        },
        (msg) => resolve(msg),
        () => resolve(undefined),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      Debug.showError(msg);
      codePanel?.setCompileError(msg);
      console.error("Shader edit failed:", err);
      resolve(msg);
    }
  });
}

function updateLaunchUI(exp: Experiment): void {
  const sketchParams: SketchParams = { ...Experiment.sketchParams, ...(exp.constructor as any).sketchParams };
  const editing = document.getElementById("header-editing");
  if (editing && !Debug.isKiosk()) {
    editing.hidden = false;
    document.getElementById("header-editing-name")!.textContent = runtimeSketch?.title ?? sketchParams.name;
  }

  // Pause button
  if (sketchParams.showPauseButton) {
    pauseBtn.classList.remove("hidden");
    pauseBtn.onclick = () => setPlaybackPlaying(!playbackPlaying());
    pauseBtn.textContent = isPaused ? "\u25b6" : "\u23f8";
  } else {
    pauseBtn.classList.add("hidden");
    pauseBtn.onclick = null;
  }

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
    loadingOverlay?.classList.add("hidden");
    menuBtn.classList.add("visible");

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
  const el = canvasEl as WebkitFullscreenElement;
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
  const el = (document.body.classList.contains("demo-editor") ? document.getElementById("viewport-column") ?? canvasEl : canvasEl) as WebkitFullscreenElement;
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
  document.body.classList.toggle("is-fullscreen", isFullscreen());
  shaderCanvas.resize();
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
  navigationGeneration++;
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
    loadingOverlay.querySelector("img")?.removeAttribute("src");
  }


  menuBtn.classList.remove("visible");
  setMenuOpen(false);

  if (shouldPushState) {
    const url = new URL(window.location.href);
    url.pathname = "/";
    url.searchParams.delete("exp");
    url.searchParams.delete("revision");
    pushHistoryState({}, url.toString());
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
let preview: { length: number; time: number; fps: number; playing: boolean } | null = null;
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
  next: { length?: number; time?: number; fps?: number; playing?: boolean } | null,
): void {
  if (!next) {
    if (!preview) return;
    // Carry the wall clock forward from where the preview left off. Resuming
    // the real elapsed time would jump the sketch by however long the tab was
    // open, which reads as a glitch rather than as handing the clock back.
    startTime = performance.now() / 1000 - preview.time;
    pausedClockTime = preview.time;
    roomClockOffset = preview.time - (Date.now() / 1000) % 4096;
    preview = null;
    for (const { tl, t, playing } of previewRestore) {
      tl.setTime(t);
      if (playing) tl.startPlay({ loop: true });
    }
    previewRestore = [];
    return;
  }
  const entering = !preview;
  if (!preview) {
    // Entering: park the timelines, exactly as a capture does, so their own
    // playback does not fight the per-frame seek below.
    const timelines = (activeExperiment?.snapshotTimelines ?? []).filter(
      (tl) => tl.applied,
    );
    previewRestore = timelines.map((tl) => ({ tl, t: tl.t, playing: tl.playing }));
    for (const { tl } of previewRestore) tl.stopPlay();
    preview = { length: 3, time: 0, fps: 60, playing: false };
  }
  if (next.length !== undefined) preview.length = Math.max(0.1, next.length);
  if (next.time !== undefined) preview.time = next.time;
  if (next.fps !== undefined) preview.fps = Math.max(1, Math.round(next.fps));
  if (next.playing !== undefined) preview.playing = next.playing;
  preview.time = Math.min(Math.max(0, preview.time), preview.length);
  if (!demoPlayback) {
    if (!preview.playing) shaderCanvas.pauseUrlMedia();
    if (entering || next.time !== undefined) shaderCanvas.seekAudioPlayback(preview.time);
  }
}

/** Advance and apply the preview clock; returns the time `u_time` should take. */
function tickPreview(delta: number): number {
  const p = preview!;
  const totalFrames = Math.max(1, Math.round(p.length * p.fps));
  const frameDuration = totalFrames / p.fps;
  const audioTime = demoPlayback ? null : shaderCanvas.audioPlaybackTime(p.time, p.playing, frameDuration);
  if (audioTime !== null) p.time = audioTime;
  else if (p.playing) {
    p.time += delta;
    if (p.time >= frameDuration) p.time -= frameDuration * Math.floor(p.time / frameDuration);
  }
  const frame = Math.min(totalFrames - 1, Math.floor(p.time * p.fps));
  const frameTime = frame / p.fps;
  const progress = totalFrames > 1 ? frame / (totalFrames - 1) : 0;
  for (const tl of activeExperiment?.snapshotTimelines ?? []) {
    if (tl.applied) tl.setTime(progress);
  }
  onPreviewTick?.(frameTime, p.playing);
  return frameTime;
}

function playbackPlaying(): boolean {
  return demoPlayback ? demoPlayback.playing() : preview ? preview.playing : !isPaused;
}

function seekPlayback(time: number): void {
  if (demoPlayback) { demoPlayback.seek(time); return; }
  const duration = preview?.length ?? shaderCanvas.playbackSettings.duration;
  const target = Math.max(0, Math.min(duration, Number.isFinite(time) ? time : 0));
  if (preview) {
    setPreview({ time: target });
  } else {
    startTime = performance.now() / 1000 - target;
    roomClockOffset = target - (Date.now() / 1000) % 4096;
    pausedClockTime = target;
    for (const timeline of activeExperiment?.snapshotTimelines ?? []) {
      if (timeline.applied && timeline.duration > 0) timeline.setTime((target % timeline.duration) / timeline.duration);
    }
  }
  shaderCanvas.time = target;
  shaderCanvas.resetFrameFeedback();
  if (playbackPlaying()) shaderCanvas.resumeUrlMedia(preview?.length ?? shaderCanvas.playbackSettings.duration);
  else {
    shaderCanvas.pauseUrlMedia();
    shaderCanvas.seekAudioPlayback(target);
  }
  syncTimeControls();
}

function setPlaybackPlaying(playing: boolean): void {
  if (demoPlayback) { demoPlayback.setPlaying(playing); return; }
  if (preview) {
    setPreview({ playing });
  } else {
    const time = shaderCanvas.time;
    pausedClockTime = time;
    startTime = performance.now() / 1000 - time;
    roomClockOffset = time - (Date.now() / 1000) % 4096;
    isPaused = !playing;
    pauseBtn.textContent = playing ? "\u23f8" : "\u25b6";
    activeExperiment?._onPauseChange(!playing);
  }
  if (playing) shaderCanvas.resumeUrlMedia(preview?.length ?? shaderCanvas.playbackSettings.duration);
  else shaderCanvas.pauseUrlMedia();
  syncTimeControls();
}

function loop(): void {
  rafId = requestAnimationFrame(loop);
  // A capture sets the time, seeks the timelines and renders each frame
  // itself; letting the live loop run alongside would overwrite the clock
  // between frames and put motion in the file that was never asked for.
  if (capturing) return;

  pollDemoUniforms?.();
  syncTimeControls();

  const now = performance.now() / 1000;
  const delta = now - lastTime;
  lastTime = now;
  // The capture tab's scrub stands in for elapsed time while it is open.
  let time = preview
    ? tickPreview(delta)
    : isPaused
      ? pausedClockTime
      : runtimeSketch?.room
        ? (Date.now() / 1000) % 4096 + roomClockOffset
        : now - startTime;
  if (!preview) {
    const audioTime = shaderCanvas.audioPlaybackTime(time, !isPaused);
    if (audioTime !== null) {
      time = audioTime;
      startTime = now - time;
      pausedClockTime = time;
      roomClockOffset = time - (Date.now() / 1000) % 4096;
    }
  }
  if (!preview && !isPaused && time >= shaderCanvas.playbackSettings.duration) {
    time %= shaderCanvas.playbackSettings.duration;
    seekPlayback(time);
  }

  shaderCanvas.audioPlaying = playbackPlaying();
  shaderCanvas.time = time;
  shaderCanvas.playbackFadeOverride = demoPlayback?.fade() ?? null;
  if (audio.ready) audio.setVolume((audioMuted() ? 0 : audioVolume()) * shaderCanvas.playbackFade);
  shaderCanvas.mouseX = input.pointer(0).pos.x;
  shaderCanvas.mouseY = input.pointer(0).pos.y;
  shaderCanvas.mouseButton = input.pointer(0).isDown ? 1 : 0;
  shaderCanvas.scrollX = input.scrollOffset.x * SCROLL_UNITS_PER_PIXEL;
  shaderCanvas.scrollY = input.scrollOffset.y * SCROLL_UNITS_PER_PIXEL;
  shaderCanvas.zoomTowardsMouseX = input.zoomTowardsMouse.x;
  shaderCanvas.zoomTowardsMouseY = input.zoomTowardsMouse.y;
  shaderCanvas.zoomTowardsMouseScale = input.zoomTowardsMouse.z;
  if (!runtimeSketch?.room) {
    shaderCanvas.dragX = input.pointer(0).dragOffset.x;
    shaderCanvas.dragY = input.pointer(0).dragOffset.y;
  }
  if (delta > 0) {
    shaderCanvas.fps += (1 / delta - shaderCanvas.fps) * 0.05;
  }

  const playbackDelta = playbackPlaying() ? delta : 0;
  activeExperiment?.update(time, playbackDelta);
  // Push the tweak group (uniforms + passes + plugged-in sources) to the shader
  // every frame. Centralised here so sketches don't each wire it.
  activeExperiment?.applyTweaks(playbackDelta);
  applyDownsample(shaderCanvas, demoPlayback?.downsample() ?? demoRenderSettings?.downsample ?? tweaks?.sketchDownsample);
  shaderCanvas.render();
  syncTimeControls();
  graphPanel?.update();
  pointProbe?.update();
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

async function captureThumbnail(): Promise<void> {
  const experimentId = activeExperimentId;
  const waiters = screenshotWaiters.splice(0);
  const requested = waiters.some((waiter) => waiter.experimentId === experimentId);
  let captured = false;
  try {
    if (requested) captured = await captureThumbnailFrame();
    else tweaks?.setScreenshotStatus("idle");
  } catch (error) {
    console.error("Screenshot capture failed:", error);
    tweaks?.setScreenshotStatus("failed");
  } finally {
    for (const waiter of waiters) {
      waiter.resolve(captured && waiter.experimentId === experimentId);
    }
  }
}

async function captureThumbnailFrame(): Promise<boolean> {
  if (!activeExperimentId) {
    // Nothing is loaded, so there is no directory to write into. Reported
    // rather than returned quietly: to the person pressing the button this is
    // indistinguishable from a save that failed.
    console.error("Screenshot: no sketch is loaded.");
    tweaks?.setScreenshotStatus("failed");
    return false;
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
    return false;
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
  const revisionCanvas = document.createElement("canvas");
  revisionCanvas.width = 180;
  revisionCanvas.height = Math.round(
    (revisionCanvas.width * THUMBNAIL_ASPECT_RATIO.height) / THUMBNAIL_ASPECT_RATIO.width,
  );
  const revisionContext = revisionCanvas.getContext("2d");
  if (!revisionContext) {
    tweaks?.setScreenshotStatus("failed");
    return false;
  }
  revisionContext.drawImage(tmp, 0, 0, revisionCanvas.width, revisionCanvas.height);
  const revisionDataUrl = revisionCanvas.toDataURL("image/webp", 0.6);
  pendingThumbnailDataUrl = dataUrl;
  pendingRevisionThumbnailDataUrl = revisionDataUrl;
  pendingThumbnailExperimentId = activeExperimentId;
  screenshotRevision++;
  return true;
}

async function uploadPendingThumbnail(
  sourceId: string,
  targetId: string,
  revisionId?: string,
  canonical = false,
): Promise<void> {
  if (pendingThumbnailExperimentId !== sourceId || !pendingThumbnailDataUrl) return;
  const canonicalDataUrl = pendingThumbnailDataUrl;
  const revisionDataUrl = pendingRevisionThumbnailDataUrl;
  try {
    await Online.saveThumbnail(targetId, {
      canonicalDataUrl: canonical ? canonicalDataUrl : undefined,
      revisionDataUrl: revisionDataUrl ?? undefined,
      revisionId,
    });
  } catch (error) {
    tweaks?.setScreenshotStatus("failed");
    throw error;
  }
  tweaks?.setScreenshotStatus("saved");
  if (canonical) cachedThumbnailUrls.set(targetId, canonicalDataUrl);
  if (pendingThumbnailDataUrl === canonicalDataUrl) {
    pendingThumbnailDataUrl = null;
    pendingRevisionThumbnailDataUrl = null;
    pendingThumbnailExperimentId = null;
  }
}

async function savePendingThumbnail(
  sketch: RuntimeSketch,
  revisionId?: string,
  canonical = false,
): Promise<void> {
  if (!sketch.editable || sketch.historical) throw new Error("Use Save As to make an editable copy");
  await uploadPendingThumbnail(sketch.id, sketch.id, revisionId, canonical);
}

function restorePendingThumbnail(): void {
  pendingThumbnailDataUrl = null;
  pendingRevisionThumbnailDataUrl = null;
  pendingThumbnailExperimentId = null;
  screenshotRevision++;
}

/** Restore all pass settings to their defaults (enabled, default downsample). */
function applyDownsample(c: ShaderCanvas, sketch: number | null | undefined): void {
  const quality = showcaseOverrides.quality;
  const value = quality === undefined ? effectiveDownsample(sketch) : Math.min(quality, sketch ?? quality);
  const clearFixedResolution = quality !== undefined && c.fixedPassResolution !== null;
  if (clearFixedResolution) c.fixedPassResolution = null;
  const changed = Object.values(c.passSettings).some((pass) => pass.downsample !== value);
  applyDownsampleToPassSettings(c.passSettings, value);
  if (changed || clearFixedResolution) c.resize();
}

window.addEventListener(DOWNSAMPLE_CHANGED, () => {
  if (shaderCanvas) applyDownsample(shaderCanvas, demoPlayback?.downsample() ?? demoRenderSettings?.downsample ?? tweaks?.sketchDownsample);
  codePanel?.refresh();
});

function resetPassSettings(c: ShaderCanvas): void {
  const shaderResolution = effectiveDownsample(null);
  for (const key of Object.keys(
    c.passSettings,
  ) as (keyof typeof c.passSettings)[]) {
    const ps = c.passSettings[key];
    ps.enabled = true;
    ps.downsample = shaderResolution;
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

export function initApp(ctx: MainAppContext): Promise<void> {
  return initAppMode(ctx, false);
}

export function initDemoPlayback(ctx: MainAppContext): Promise<void> {
  return initAppMode(ctx, true);
}

async function initAppMode(ctx: MainAppContext, playbackOnly: boolean): Promise<void> {
  const initialHistoryPosition = history.state?.[historyPositionKey];
  historyPosition = typeof initialHistoryPosition === "number" ? initialHistoryPosition : 0;
  replaceHistoryState(history.state ?? {}, window.location.href);
  document.body.classList.toggle("kiosk", Debug.isKiosk());
  const editingDemo = playbackOnly || /^\/demo\/[^/]+\/?$/.test(window.location.pathname);
  const showcaseFrame = window.parent !== window && isShowcasePlaybackSlug(publicSlugFromLocation());
  const demoPlayer = playbackOnly || editingDemo && (Debug.isKiosk() || new URLSearchParams(location.search).has("viewer") || document.body.classList.contains("demo-viewer"));
  document.body.classList.toggle("demo-editor", editingDemo);
  if (editingDemo) {
    document.getElementById("code-content")?.replaceChildren();
    document.getElementById("code-editor-row")?.remove();
  }
  if (ctx.demoSource) {
    anonymousPublicViewer = true;
    onlineUser = { username: "", displayName: "", role: "student", sectionId: null, sectionName: null, className: "" };
  } else {
    await loadFeatures();
    onlineUser = await requireOnlineUser();
  }
  if (!anonymousPublicViewer && !demoPlayer && onlineUser.studio && onlineUser.did) {
    const params = new URLSearchParams(location.search);
    const space = studioFromSketch(sketchIdFromLocation() ?? "") || studioFromSketch(params.get("fork") ?? "") || params.get("space");
    try {
      const context = await Online.selectedClassroom(onlineUser.did, space);
      if (context) applyEditorClassroom(context);
    } catch (cause) {
      document.getElementById("app-row")!.hidden = true;
      const status = document.createElement("p");
      status.setAttribute("role", "alert");
      status.textContent = cause instanceof Error ? cause.message : String(cause);
      document.getElementById("app-content")!.append(status);
      return;
    }
  } else if (!anonymousPublicViewer && !demoPlayer) {
    availableSections = await Online.sections();
    availableClasses = await Online.classes();
    availableCategories = await Online.categories();
    categoryOrder.splice(0, categoryOrder.length, ...availableCategories.map((category) => category.id));
  }
  updateAccountUi();
  // Register project includes and textures from the repository manifests
  for (const project of projects) {
    await registerProjectIncludes(project.includesLoaders);
    await registerSketchIncludes(project.sketchIncludesLoaders);
  }

  sortExperiments(experiments, currentSort);

  ({
    canvasEl,
    headerMenu,
    menuBtn,
    menuScrim,
    menuFullscreen,
    menuFullscreenSquare,
    menuPanels,
    menuTimeline,
    menuSketches,
    menuClose,
    pauseBtn,
  } = ctx);


  shaderCanvas = new ShaderCanvas(canvasEl, { preserveDrawingBuffer: true });
  // Dev-only: introspection handle for the GL smoke test (scripts/gl-smoke.mjs)
  // and loud reporting of GL errors that otherwise hide in the console.
  if (Debug.isEditing()) {
    (window as unknown as { __hatchi?: unknown }).__hatchi = {
      canvas: shaderCanvas,
      activeExperimentId: () => activeExperimentId,
    };
    shaderCanvas.debugCheckGlError = new URLSearchParams(window.location.search).has("gl-debug");
    shaderCanvas.onGlError = (msg) => Debug.showError(msg);
  }
  shaderCanvas.onRecompileError = (msg) => {
    Debug.showError(msg);
    codePanel?.setCompileError(msg);
  };
  shaderCanvas.onRecompileSuccess = () => {
    Debug.clear();
    codePanel?.setCompileError(null);
    pointProbe?.prepare();
    const showcaseReadyRun = new URLSearchParams(location.search).get("showcaseReadyRun");
    if (showcaseReadyRun && window.parent !== window && !editingDemo) {
      window.parent.postMessage({ type: "showcase-player-ready", run: showcaseReadyRun }, location.origin);
    }
  };
  resetPassSettings(shaderCanvas);
  input = new Input(canvasEl);
  shaderCanvas.interaction = input.interaction;
  audio = new Audio();
  const mute = document.querySelector<HTMLButtonElement>("#timecontrols-mute");
  if (mute) setupMasterVolume(mute);
  syncTimeControls = setupTimeControls({
    autoplayAudio: showcaseFrame && !editingDemo,
    audioKey: () => {
      if (demoPlayback) return document.body.classList.contains("demo-viewer") ? `demo:${location.pathname}` : null;
      const group = activeExperiment?.tweakGroup;
      if (!group) return null;
      const assigned = activeExperiment?.uniformParser?.textures.some(texture =>
        texture.name.startsWith("u_audio_") && audioSettings(group[`${texture.folder} / ${texture.name}`]).source,
      );
      return assigned ? activeExperimentId : null;
    },
    time: () => demoPlayback?.time() ?? shaderCanvas.time,
    duration: () => demoPlayback?.duration() ?? preview?.length ?? shaderCanvas.playbackSettings.duration,
    playing: playbackPlaying,
    status: () => editingDemo && !document.body.classList.contains("demo-viewer") && !document.body.classList.contains("kiosk") ? demoPlayback?.status() ?? "" : demoPlayback?.status() || shaderCanvas.audioPlaybackStatus,
    seek: seekPlayback,
    togglePlaying: () => setPlaybackPlaying(!playbackPlaying()),
    fullscreen: isFullscreen,
    toggleFullscreen: () => { void toggleFullscreen(); },
    canFullscreen: canGoNativeFullscreen,
  });
  syncTimeControls();
  tweaks = new Tweaking({ bindUnloadHandler: false });
  tweaks.materialize = async () =>
    saveRuntimeSketch((await codePanel?.snapshotFiles()) ?? {});
  tweaks.unsavedRuntime = () => runtimeSketch?.transient !== undefined;
  tweaks.init();
  if (import.meta.env.MODE === "demo-archive" || Debug.isKiosk()) {
    const style = document.createElement("style");
    style.textContent = ".gui_panel { display: none !important; }";
    document.head.appendChild(style);
  } else {
    setupDevPanel();
    const pointCanvas = document.getElementById("canvas") as HTMLCanvasElement | null;
    if (pointCanvas && Debug.debugToolsEnabled()) {
      const { PointProbe } = await import("./editor/PointProbe");
      pointProbe = new PointProbe(
        pointCanvas,
        () => shaderCanvas.pointPresentation(),
        () => !!document.getElementById("code-panel")?.getClientRects().length && (!pointsOnlyOnDebugTab || (tweaks.activeTab === "Debug" && !!document.getElementById("function-graph")?.getClientRects().length)),
        (x, y, request, key) => shaderCanvas.samplePoints(x, y, request, key),
        (key) => shaderCanvas.releasePointSample(key),
        () => runtimeSketch?.id ?? activeExperimentId ?? "",
        () => GUI.requestRender(),
        {
          select: async (reference) => {
            if (!codePanel) throw new Error("The code panel is still loading. Try again.");
            await codePanel.selectPoint(reference);
          },
          edit: async (reference, coordinates) => {
            if (!codePanel) throw new Error("The code panel is still loading. Try again.");
            await codePanel.setPointPin(reference, coordinates);
          },
        },
      );
    }
    tweaks.pointProbe = pointProbe;
    const graphRoot = document.getElementById("function-graph");
    if (graphRoot && !Debug.debugToolsEnabled()) graphRoot.hidden = true;
    if (graphRoot && Debug.debugToolsEnabled()) {
      const { GraphPanel } = await import("./editor/GraphPanel");
      graphPanel = new GraphPanel(
        graphRoot,
        (source, width, height, limits, spacing, sourceLineMap) => shaderCanvas.renderGraphSource(source, width, height, limits, spacing, sourceLineMap),
        (error) => codePanel?.setGraphCompileError(error),
      );
    }
    if (timelinesEnabled) setupTimelinePanel();
    setupOrientationPanels();
    if (!anonymousPublicViewer) setupNewSketchButton();
    const { setupCodePanel, setupCodePanelResize } = await import("./editor/CodePanel");
    if (editingDemo) {
      const panel = document.getElementById("code-panel");
      const handle = document.getElementById("code-panel-resize-handle");
      panel?.classList.add("visible");
      handle?.classList.add("visible");
      if (panel && handle) {
        setupCodePanelResize(panel, handle);
      }
    } else await setupCodePanel(
      {
          intellisenseEnabled,
          intellisenseSettings,
          activeExperimentId: () => activeExperimentId,
          includeSpace: () => runtimeSketch
            ? studioFromSketch(runtimeSketch.id) || (runtimeSketch.transient ? editorStudio?.uri : undefined)
            : undefined,
          projects,
          runtimeSketchIndexSource: () => runtimeSketch?.indexSource ?? null,
          collaborative: () => !!runtimeSketch?.room && !runtimeSketch.historical,
          publicViewer: () => !!publicSlugFromLocation(),
          isAdmin: () => onlineUser.role !== "student",
          bindCollaborativeModel: (model, editor) => collaboration
            ? collaboration.bindModel(model, editor)
            : Promise.resolve(),
          isApplyingRemoteChange: () => collaboration?.isApplyingRemoteChange() ?? false,
          onlineMetadata: () => runtimeSketch ? {
            id: runtimeSketch.transient ? null : runtimeSketch.id,
            shortId: sketchShortIds.get(runtimeSketch.id),
            title: runtimeSketch.title,
            note: runtimeSketch.note,
            category: runtimeSketch.category,
            className: runtimeSketch.className,
            editableBy: runtimeSketch.editableBy,
            purpose: runtimeSketch.purpose,
            studio: onlineUser.studio,
            canSetEditableBy: runtimeSketch.manageable && (onlineUser.studio || allowUsersToSetEditableBy || onlineUser.role !== "student"),
            sectionId: runtimeSketch.sectionId,
            visibility: runtimeSketch.visibility,
            userSectionId: onlineUser.sectionId,
            editable: runtimeSketch.editable,
            manageable: runtimeSketch.manageable,
            owned: runtimeSketch.owned,
            publicLink: runtimeSketch.publicLink,
            collaborative: !!runtimeSketch.room,
            historical: runtimeSketch.historical,
            transient: runtimeSketch.transient !== undefined,
            isAdmin: onlineUser.role === "admin",
            isVisitor: onlineUser.role === "visitor",
            sections: availableSections,
            categories: availableCategories,
            classes: availableClasses,
          } : activeExperiment && document.body.classList.contains("online-readonly") ? (() => {
            const params = activeExperiment!.constructor as unknown as { sketchParams?: SketchParams };
            const sketchParams = { ...Experiment.sketchParams, ...(params.sketchParams ?? {}) };
            return {
              id: null,
              title: sketchParams.name,
              note: "",
              category: sketchParams.category ?? "",
              className: "",
              editableBy: "only_me" as const,
              purpose: null,
              canSetEditableBy: false,
              sectionId: null,
              visibility: "professor" as const,
              userSectionId: onlineUser.sectionId,
              editable: false,
              manageable: false,
              owned: false,
              publicLink: null,
              collaborative: false,
              historical: false,
              transient: false,
              isAdmin: onlineUser.role === "admin",
              isVisitor: onlineUser.role === "visitor",
              sections: availableSections,
              categories: availableCategories,
              classes: availableClasses,
            };
          })() : null,
          saveOnlineMetadata: async (input) => {
            const current = runtimeSketch;
            if (!current || !Object.keys(input).length) return false;
            if (current.transient) {
              if (input.title !== undefined) current.title = input.title;
              if (input.note !== undefined) current.note = input.note;
              if (input.category !== undefined) current.category = input.category;
              if (input.className !== undefined) current.className = input.className;
              if (input.editableBy !== undefined) current.editableBy = input.editableBy;
              if (input.sectionId !== undefined) current.sectionId = input.sectionId;
              if (input.visibility !== undefined) current.visibility = input.visibility;
              if (runtimeSketch === current) document.getElementById("header-editing-name")!.textContent = current.title;
              return false;
            }
            const roomModeChanged = !onlineUser.studio && input.editableBy !== undefined && input.editableBy !== current.editableBy;
            const currentCollaboration = current.room ? collaboration : null;
            const updated = await Online.updateSketch(current.id, input);
            current.title = updated.title;
            current.note = updated.note;
            current.category = updated.category;
            current.className = updated.className;
            current.editableBy = updated.editableBy;
            current.sectionId = updated.sectionId;
            current.visibility = updated.visibility;
            if (runtimeSketch !== current) return false;
            document.getElementById("header-editing-name")!.textContent = updated.title;
            if (!onlineUser.studio && currentCollaboration && collaboration === currentCollaboration && current.room) {
              currentCollaboration.setMetadata({
                title: current.title,
                note: current.note,
                category: current.category,
                className: current.className,
                sectionId: current.sectionId,
                visibility: current.visibility,
              });
            }
            window.dispatchEvent(new Event("room-settings-change"));
            return roomModeChanged;
          },
          createPublicLink: async () => {
            const current = runtimeSketch;
            if (!current) throw new Error("No online sketch is open");
            const link = await Online.createPublicLink(current.id);
            if (runtimeSketch === current) current.publicLink = link;
            return link;
          },
          revokePublicLink: async () => {
            const current = runtimeSketch;
            if (!current) throw new Error("No online sketch is open");
            await Online.revokePublicLink(current.id);
            if (runtimeSketch === current) current.publicLink = null;
          },
          deleteSketch: async () => {
            const current = runtimeSketch;
            if (!current) throw new Error("No online sketch is open");
            await Online.deleteSketch(current.id);
            codePanel?.setNavigatingAway(true);
            window.location.href = "/browse?list=my";
          },
          openRevisions: () => void showRevisions(),
          exportSketch: exportActiveSketch,
          forkSketch: (changes) => {
            if (anonymousPublicViewer) {
              window.location.href = `/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`;
              return;
            }
            void (async () => {
              const files = await codePanel?.snapshotFiles() ?? {};
              await openCopyOfActiveSketch("fork", files, changes);
            })();
          },
          restoreRevision: () => void restoreCurrentRevision(),
          openSavedSketch: () => {
            const current = runtimeSketch;
            if (current) void openOnlineSketch({ id: current.id });
          },
          saveRuntimeSketch,
          autosaveRuntimeSketch,
          runtimeDraftSource: (path) => {
            const current = runtimeSketch;
            if (!current || path !== current.shaderPath || current.shaderSource === current.loadedShaderSource) return null;
            return current.shaderSource;
          },
          applyEdit: applyShaderEdit,
          applyPointCoordinates: (path, content) => !shaderCanvas.hasChain && (runtimeSketch ? path === runtimeSketch.shaderPath : path.endsWith(`/${activeExperimentId}/shader.frag`)) && shaderCanvas.updatePointCoordinates(content),
          sourceChanged: (path, content) => {
            if (runtimeSketch && path === runtimeSketch.shaderPath) graphPanel?.setSource(content);
          },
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
          playbackSettings: () => tweaks.playbackSettings,
          setPlaybackSettings: (settings) => {
            tweaks.playbackSettings = normalizeSketchPlayback({ ...tweaks.playbackSettings, ...settings });
            shaderCanvas.playbackSettings = tweaks.playbackSettings;
            if (!preview && shaderCanvas.time > tweaks.playbackSettings.duration) seekPlayback(tweaks.playbackSettings.duration);
            syncTimeControls();
          },
          renderSettings: () => ({
            maxResolution: shaderCanvas.maxResolution,
            mainDownsample: tweaks?.sketchDownsample ?? readUserSettings().downsampleOverride ?? (window.matchMedia("(max-width: 700px)").matches ? 0.5 : SHADER_PIXEL_SCALE),
            downsampleOverridden: tweaks?.sketchDownsample != null,
            fixedResolution: shaderCanvas?.fixedPassResolution ?? null,
            twoPass: tweaks?.sketchTwoPass ?? false,
            frameFeedback: tweaks?.sketchFrameFeedback ?? false,
          }),
          setRenderSettings: (settings) => {
            if (!shaderCanvas) return;
            const applyTwoPass = (enabled: boolean) => {
              if (!runtimeSketch || enabled === shaderCanvas.hasSecondPass) return;
              shaderCanvas.clearPass();
              if (enabled) shaderCanvas.attachPass(new ShaderPass(shaderCanvas.webglContext), PassMode.TwoPass);
              Debug.clear();
              codePanel?.setCompileError(null);
              shaderCanvas.loadShader(runtimeSketch.shaderSource);
            };
            if (settings.mainDownsample !== undefined) {
              tweaks.sketchDownsample = settings.mainDownsample;
              applyDownsample(shaderCanvas, tweaks.sketchDownsample);
            }
            if (settings.maxResolution !== undefined) shaderCanvas.maxResolution = settings.maxResolution;
            if (settings.fixedResolution !== undefined) shaderCanvas.fixedPassResolution = settings.fixedResolution;
            if (settings.twoPass !== undefined && settings.twoPass !== tweaks.sketchTwoPass) {
              tweaks.sketchTwoPass = settings.twoPass;
              if (!settings.twoPass) tweaks.sketchFrameFeedback = false;
              applyTwoPass(settings.twoPass);
            }
            if (settings.frameFeedback !== undefined) {
              tweaks.sketchFrameFeedback = settings.frameFeedback && tweaks.sketchTwoPass;
              shaderCanvas.setFrameFeedback(tweaks.sketchFrameFeedback);
              if (runtimeSketch) {
                Debug.clear();
                codePanel?.setCompileError(null);
                shaderCanvas.loadShader(runtimeSketch.shaderSource);
              }
            }
            shaderCanvas.resize();
          },
          renderResolution: () => {
            const size = shaderCanvas?.passPixelSize("main");
            return size ? { width: size.width, height: size.height } : null;
          },
          /**
           * The sketch's settings as data, for the tab's save/revert. Only
           * what the tab owns: the timelines it declared and the framing.
           * Everything else in tweaks.json belongs to the tweaks panel.
           */
          sketchSnapshot: () =>
            JSON.stringify({
              aspect: tweaks.sketchAspect,
              playback: tweaks.playbackSettings,
              timelines: tweaks.dataTimelines,
              render: {
                mainDownsample: tweaks.sketchDownsample,
                fixedResolution: shaderCanvas?.fixedPassResolution ?? null,
                maxResolution: shaderCanvas.maxResolution,
                twoPass: tweaks.sketchTwoPass,
                frameFeedback: tweaks.sketchFrameFeedback,
              },
            }),
          savedSketchSnapshot: () => runtimeSketch
            ? JSON.stringify({
                aspect: runtimeSketch.loadedTweaks.baseline.aspect ?? null,
                playback: normalizeSketchPlayback(runtimeSketch.loadedTweaks.baseline),
                timelines: runtimeSketch.loadedTweaks.baseline.timelines ?? [],
                render: {
                  mainDownsample: runtimeSketch.loadedTweaks.baseline.downsample ?? null,
                  fixedResolution: runtimeSketch.loadedTweaks.baseline.fixedResolution ?? null,
                  maxResolution: runtimeSketch.loadedTweaks.baseline.maxResolution === null ? null : runtimeSketch.loadedTweaks.baseline.maxResolution ?? 1920,
                  twoPass: runtimeSketch.loadedTweaks.baseline.twoPass ?? false,
                  frameFeedback: runtimeSketch.loadedTweaks.baseline.frameFeedback ?? false,
                },
              })
            : null,
          restoreSketchSnapshot: (json) => {
            const snap = JSON.parse(json) as {
              aspect: number | null;
              playback?: SketchPlaybackSettings;
              timelines: typeof tweaks.dataTimelines;
              render?: { maxResolution?: number | null; mainDownsample?: number; fixedResolution?: number | null; twoPass?: boolean; frameFeedback?: boolean };
            };
            tweaks.sketchAspect = snap.aspect;
            tweaks.playbackSettings = normalizeSketchPlayback(snap.playback);
            shaderCanvas.playbackSettings = tweaks.playbackSettings;
            syncTimeControls();
            shaderCanvas.maxResolution = snap.render?.maxResolution === null ? null : snap.render?.maxResolution ?? 1920;
            tweaks.sketchDownsample = snap.render?.mainDownsample ?? null;
            tweaks.sketchTwoPass = snap.render?.twoPass ?? false;
            tweaks.sketchFrameFeedback = snap.render?.frameFeedback ?? false;
            tweaks.dataTimelines = snap.timelines.slice();
            if (snap.render) {
              if (snap.render.mainDownsample !== undefined && shaderCanvas) applyDownsample(shaderCanvas, snap.render.mainDownsample);
              if (shaderCanvas && snap.render.fixedResolution !== undefined) shaderCanvas.fixedPassResolution = snap.render.fixedResolution;
              if (shaderCanvas && runtimeSketch && tweaks.sketchTwoPass !== shaderCanvas.hasSecondPass) {
                shaderCanvas.clearPass();
                if (tweaks.sketchTwoPass) shaderCanvas.attachPass(new ShaderPass(shaderCanvas.webglContext), PassMode.TwoPass);
                shaderCanvas.loadShader(runtimeSketch.shaderSource);
              }
              shaderCanvas?.setFrameFeedback(tweaks.sketchTwoPass && tweaks.sketchFrameFeedback);
              shaderCanvas?.resize();
            }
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
          hasUnsavedTweaks: () => runtimeSketch
            ? runtimeSketch.editable && !runtimeSketch.historical && (runtimeSketch.transient !== undefined ||
              !tweaks.launching &&
                !!tweaks.valuesGroup &&
                !!tweaks.passesGroup &&
                JSON.stringify(tweaks.filePayload()) !== runtimeSketch.savedTweaksSignature)
            : tweaks.hasUnsaved(),
          revertUnsavedTweaks: () => tweaks.revertUnsaved(),
          restoreSavedSketch: async () => {
            if (!runtimeSketch) return;
            window.clearTimeout(runtimeRecoveryTimer);
            runtimeRecoveryTimer = undefined;
            pendingRuntimeRecovery = null;
            await runtimeRevisionQueue.catch(() => {});
            if (!runtimeSketch) return;
            const current = runtimeSketch;
            const shader = current.loadedShaderSource;
            const savedTweaks = structuredClone(current.loadedTweaks);
            localStorage.removeItem(Online.emergencyDraftKey(current.id));
            current.shaderSource = shader;
            current.project.sourceLoaders[current.shaderPath] = async () => shader;
            setRuntimeTweaksFile(current.id, savedTweaks);
            tweaks.dataTimelines = (savedTweaks.baseline.timelines ?? []).slice();
            tweaks.sketchAspect = savedTweaks.baseline.aspect ?? null;
            tweaks.sketchDownsample = savedTweaks.baseline.downsample ?? null;
            if (shaderCanvas) {
              shaderCanvas.fixedPassResolution = savedTweaks.baseline.fixedResolution ?? null;
              shaderCanvas.maxResolution = savedTweaks.baseline.maxResolution === null ? null : savedTweaks.baseline.maxResolution ?? 1920;
            }
            tweaks.lockedKeys = new Set(savedTweaks.baseline.locked ?? []);
            tweaks.savedLockedKeys = new Set(tweaks.lockedKeys);
            await tweaks.loadTweaksFile(current.id);
            current.savedTweaksSignature = JSON.stringify(tweaks.filePayload());
            current.draftRecovered = false;
            await applyShaderEdit(current.shaderPath, shader);
          },
          screenshotRevision: () => screenshotRevision,
          saveScreenshot: async () => {
            const target = runtimeSketch;
            if (target) {
              const save = runtimeRevisionQueue.then(async () => {
                if (!await requestRuntimeScreenshot(target)) throw new Error("Could not capture the shader frame");
                await savePendingThumbnail(target, target.loadedRevisionId, true);
              });
              runtimeRevisionQueue = save.then(() => {}, () => {});
              await save;
              return;
            }
            const id = activeExperimentId;
            if (!id || !await requestScreenshot(id) || pendingThumbnailExperimentId !== id || !pendingThumbnailDataUrl) {
              throw new Error("Could not capture the shader frame");
            }
            const dataUrl = pendingThumbnailDataUrl;
            try {
              const response = await fetch("/api/save-thumbnail", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ id, dataUrl }),
              });
              if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
              cachedThumbnailUrls.set(id, dataUrl);
              if (pendingThumbnailDataUrl === dataUrl && pendingThumbnailExperimentId === id) {
                pendingThumbnailDataUrl = null;
                pendingRevisionThumbnailDataUrl = null;
                pendingThumbnailExperimentId = null;
              }
              tweaks?.setScreenshotStatus("saved");
            } catch (error) {
              tweaks?.setScreenshotStatus("failed");
              throw error;
            }
          },
          restoreScreenshot: restorePendingThumbnail,
          thumbnailUrl: () =>
            pendingThumbnailExperimentId === activeExperimentId && pendingThumbnailDataUrl
              ? Promise.resolve(pendingThumbnailDataUrl)
              : thumbnailUrlFor(activeExperimentId ?? ""),
          saveSketchAs: (files, changes) => openCopyOfActiveSketch("save_as", files, changes),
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
      })
      .then((handle) => {
        codePanel = handle;
      })
      .catch((err) => {
        console.error("Code panel failed to load:", err);
      });
  }
  window.addEventListener("resize", reapplySketchAspect);

  menuBtn.addEventListener("click", () => setMenuOpen(!isMenuOpen()));
  if (headerMenu !== menuBtn) headerMenu.addEventListener("click", () => setMenuOpen(!isMenuOpen()));
  document.getElementById("header-browse")?.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void openLibrary("my");
  });
  document.getElementById("header-space")?.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void navigateAway("/spaces");
  });
  document.getElementById("header-admin")?.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void navigateAway(editorStudio ? `/admin?${studioQuery(editorStudio.uri)}` : "/admin");
  });
  document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]").forEach((button) => {
    button.addEventListener("click", () => void openLibrary(button.dataset.list as Online.SketchList));
  });
  document.getElementById("revision-close")!.addEventListener("click", () => {
    document.getElementById("revision-scrim")!.hidden = true;
  });
  const signout = document.getElementById("menu-signout")!;
  if (anonymousPublicViewer) signout.textContent = "Sign in";
  signout.addEventListener("click", async () => {
    if (anonymousPublicViewer) {
      await navigateAway(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      return;
    }
    const confirmed = await (demoPlayback?.confirmDeparture() ?? confirmUserNavigation());
    if (!confirmed) return;
    await Online.logout();
    demoPlayback?.setNavigatingAway();
    codePanel?.setNavigatingAway(true);
    window.location.reload();
  });
  // Anywhere outside the sidebar dismisses it. The scrim covers the viewport,
  // so this is the tap-outside case; the sidebar stops its own clicks below.
  menuScrim.addEventListener("click", () => setMenuOpen(false));
  menuScrim
    .querySelector("#menu-sidebar")
    ?.addEventListener("click", (e) => e.stopPropagation());
  menuClose.addEventListener("click", () => setMenuOpen(false));
  menuFullscreen.addEventListener("click", () => {
    setMenuOpen(false);
    void toggleFullscreen();
  });
  menuFullscreenSquare.addEventListener("click", () => void toggleFullscreen());
  document.getElementById("kiosk-fullscreen")?.addEventListener("click", () => void toggleFullscreen());
  if (Debug.isKiosk() && !showcaseFrame) setupKioskIdle();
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
    if ((e.ctrlKey || e.metaKey) && e.code === "KeyS" && !document.body.classList.contains("demo-editor")) {
      e.preventDefault();
      e.stopPropagation();
      const saveButton = document.getElementById(editingDemo ? "demo-save" : "code-save-sketch") as HTMLButtonElement | null;
      if (!e.repeat && saveButton && !saveButton.hidden && !saveButton.disabled) saveButton.click();
    }
    if (e.key === "Escape" && isMenuOpen()) setMenuOpen(false);
  }, { capture: true });
  window.addEventListener("resize", () => {
    shaderCanvas.resize();
  });
  // DevPanel removed â€” all tweaking now goes through the Tweaks panel (top-right).
  const routeHistoryLocation = () => {
    if (window.location.pathname === "/admin") {
      codePanel?.setNavigatingAway(true);
      window.location.reload();
      return;
    }
    if (window.location.pathname === "/browse" || window.location.pathname === "/") {
      const requested = new URLSearchParams(window.location.search).get("list");
      const list: Online.SketchList = requested === "class" || requested === "professor" || requested === "rooms" ? requested : "my";
      codePanel?.setNavigatingAway(true);
      void openLibrary(list, false);
      return;
    }
    if (window.location.pathname === "/new-shader") {
      void openTransientFromLocation(false).catch(() => openLibrary("my"));
      return;
    }
    const expId = sketchIdFromLocation();
    if (expId) {
      const definition = experiments.find((def) => def.id === expId);
      if (definition) {
        launch(definition, false);
      } else {
        const params = new URLSearchParams(window.location.search);
        void openOnlineSketch({ id: expId }, params.get("revision") ?? undefined, false, params.get("public") ?? undefined)
          .catch(handleSketchOpenError);
      }
    }
  };
  let ignoredHistoryPosition: number | null = null;
  let historyNavigationVersion = 0;
  window.addEventListener("popstate", (event) => {
    const targetPosition = event.state?.[historyPositionKey];
    if (typeof targetPosition !== "number") {
      routeHistoryLocation();
      return;
    }
    if (ignoredHistoryPosition === targetPosition) {
      ignoredHistoryPosition = null;
      return;
    }
    const version = ++historyNavigationVersion;
    const previousPosition = historyPosition;
    const targetUrl = window.location.href;
    const targetState = event.state;
    void (async () => {
      if (!await confirmUserNavigation() || version !== historyNavigationVersion) {
        if (version !== historyNavigationVersion) return;
        if (targetPosition !== previousPosition) {
          ignoredHistoryPosition = previousPosition;
          history.go(previousPosition - targetPosition);
        }
        return;
      }
      historyPosition = targetPosition;
      history.replaceState(targetState, "", targetUrl);
      routeHistoryLocation();
    })();
  });
  // Deliberately no teardown on "beforeunload": the code panel's own
  // beforeunload listener calls preventDefault when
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

  const initialParams = new URLSearchParams(window.location.search);
  const initialExpId = sketchIdFromLocation();
  const initialDefinition = initialExpId
    ? experiments.find((def) => def.id === initialExpId)
    : undefined;
  const demoMatch = window.location.pathname.match(/^\/demo\/([^/]+)\/?$/);
  if (playbackOnly || demoMatch || window.location.pathname === "/new-demo") {
    document.body.classList.add("demo-editor");
    const [{ initDemo }, { sampleDemoAudioTrack }] = await Promise.all([import("./Demo"), import("./demoAudio")]);
    const packageForDemo = (source: Online.SketchPackage | null, demo: Online.DemoRecord): Online.SketchPackage => {
      return source ? {
          ...source, tweaks: { ...source.tweaks, baseline: source.tweaks.baseline ?? {} },
          editable: false, manageable: false, owned: false, room: null,
        } : {
          id: `demo-black-${demo.id}`, title: "Black", shader: "void main() { fragColor = vec4(0., 0., 0., 1.); }", tweaks: { baseline: {} },
          visibility: "private", editableBy: "only_me", purpose: null, owned: false, isDraft: false,
          ownerName: demo.ownerName, sectionId: null, sectionName: null, className: "",
          sourceSketchId: null, sourceSketchTitle: null, sourceSketchType: null,
          savedRevisionId: "", revisionId: "", revisionKind: "create", revisionCreatedAt: demo.createdAt,
          createdAt: demo.createdAt, updatedAt: demo.updatedAt, savedAt: demo.savedAt,
          note: "", category: "", editable: false, manageable: false, publicLink: null, hasPublicLink: false,
          room: null, thumbnailUrl: "", historical: false, provenance: [],
      };
    };
    const demoSketchKey = (source: Online.SketchPackage, item?: Online.DemoItem) => {
      const overrides = Object.entries(item?.audioOverrides ?? {}).map(([key, { muted, ...settings }]) => [key, settings]);
      return JSON.stringify([source.id, source.revisionId, overrides]);
    };
    const mutedSketchAudio = (item?: Online.DemoItem) => new Set([
      ...item?.mutedAudioUniforms ?? [],
      ...Object.entries(item?.audioOverrides ?? {}).filter(([, settings]) => settings.muted).map(([key]) => key.slice(key.lastIndexOf(" / ") + 3)),
    ]);
    const callbacks = {
      success: shaderCanvas.onRecompileSuccess,
      error: shaderCanvas.onRecompileError,
    };
    const freshCanvas = () => {
      const canvas = new ShaderCanvas(canvasEl, { preserveDrawingBuffer: true, observeResize: false });
      canvas.audioPlaying = false;
      canvas.demoAudioMix = channel => demoPlayback?.audioMix(channel);
      canvas.interaction = input.interaction;
      canvas.onRecompileSuccess = callbacks.success;
      canvas.onRecompileError = callbacks.error;
      return canvas;
    };
    let releaseDemoBuffer: (() => void) | null = null;
    const applyDemoVisuals = () => {
      if (capturing) return;
      const maxResolution = demoPlayback?.maxResolution();
      const baseline = runtimeSketch?.loadedTweaks.baseline;
      shaderCanvas.maxResolution = maxResolution !== undefined ? maxResolution : baseline?.maxResolution === null ? null : baseline?.maxResolution ?? 1920;
      applyDownsample(shaderCanvas, demoPlayback?.downsample() ?? demoRenderSettings?.downsample ?? tweaks.sketchDownsample);
      shaderCanvas.fixedPassResolution = showcaseOverrides.quality === undefined ? demoRenderSettings?.fixedResolution ?? null : null;
      applySketchAspect(demoRenderSettings?.aspect ?? null);
      shaderCanvas.resize();
    };
    const showcaseRun = showcaseFrame ? initialParams.get("showcaseRun") : null;
    const showcaseReadyRun = showcaseFrame ? initialParams.get("showcaseReadyRun") : null;
    const playbackFinished = showcaseRun ? (duration: number | null) => {
      window.parent.postMessage({ type: showcaseDemoCompletionMessage, run: showcaseRun, duration }, location.origin);
    } : undefined;
    if (playbackFinished) {
      window.addEventListener("error", event => {
        if (event instanceof ErrorEvent) playbackFinished(null);
      });
      window.addEventListener("unhandledrejection", () => playbackFinished(null));
      canvasEl.addEventListener("webglcontextlost", () => playbackFinished(null));
    }
    await initDemo(demoMatch ? decodeURIComponent(demoMatch[1]) : null, {
      playbackReady: showcaseReadyRun ? () => {
        window.parent.postMessage({ type: "showcase-player-ready", run: showcaseReadyRun }, location.origin);
      } : undefined,
      playbackFinished,
      playbackProgress: showcaseRun ? () => {
        window.parent.postMessage({ type: showcaseDemoProgressMessage, run: showcaseRun }, location.origin);
      } : undefined,
      draftsEnabled: demoDraftsEnabled,
      playback: controls => { demoPlayback = controls; },
      flushUniforms: () => { pollDemoUniforms?.(); },
      prepare: async (sources, demo, progress, signal, existing) => {
        if (existing) {
          await existing.update(sources, demo, progress, signal);
          return existing;
        }
        releaseDemoBuffer?.();
        setPreview(null);
        cancelAnimationFrame(rafId);
        activeExperiment?.destroy();
        shaderCanvas.dispose();
        activeExperiment = null;
        activeExperimentId = null;
        const entries: Array<{ key: string; canvas: ShaderCanvas; session: SketchRenderSession; experiment: Experiment; runtime: RuntimeSketch; state: Tweaking; source: Online.SketchPackage; uniforms: DemoUniforms }> = [];
        const byId = new Map<string, number>();
        const indices: number[] = [];
        let active = -1;
        let activeSlot = -1;
        let mediaPlaying = false;
        let disposed = false;
        const poll = () => {
          const entry = entries[active];
          if (!entry || activeSlot < 0) return false;
          const edits = entry.uniforms.edits();
          if (!edits.length) return false;
          demoPlayback?.recordUniforms(activeSlot, edits, demoUniformControls.get(entry.state.valuesGroup)?.autoAdd);
          return true;
        };
        pollDemoUniforms = poll;
        const dispose = () => {
          if (disposed) return;
          disposed = true;
          pollDemoUniforms = null;
          setPreview(null);
          cancelAnimationFrame(rafId);
          activeExperiment = null;
          activeExperimentId = null;
          discardRuntimeSketch();
          for (const entry of entries) {
            entry.experiment.destroy();
            entry.session.dispose();
          }
          if (!entries.some(entry => entry.canvas === shaderCanvas)) shaderCanvas.dispose();
          shaderCanvas = freshCanvas();
          rafId = 0;
          releaseDemoBuffer = null;
        };
        releaseDemoBuffer = dispose;
        const update = async (
          nextSources: Array<Online.SketchPackage | null>,
          nextDemo: Online.DemoRecord,
          nextProgress: (loaded: number, total: number) => void,
          nextSignal: AbortSignal,
        ) => {
          if (disposed) throw new Error("Demo buffer has been released");
          const initialCount = entries.length;
          const nextIndices: number[] = [];
          sources = nextSources;
          demo = nextDemo;
          progress = nextProgress;
          signal = nextSignal;
          try {
            for (let index = 0; index < sources.length; index++) {
              signal.throwIfAborted();
              let source = packageForDemo(sources[index], demo);
              const key = demoSketchKey(source, demo.items[index]);
              let entryIndex = byId.get(key);
              if (entryIndex === undefined) {
                let fallbackRevision: string | undefined;
                for (;;) {
                  progress(index + 0.05, sources.length);
                  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
                  signal.throwIfAborted();
                  cancelAnimationFrame(rafId);
                  setPreview(null);
                  if (!entries.some(entry => entry.canvas === shaderCanvas)) shaderCanvas.dispose();
                  const canvas = freshCanvas();
                  shaderCanvas = canvas;
                  let compileError: string | undefined;
                  canvas.onRecompileSuccess = () => {
                    compileError = undefined;
                    callbacks.success?.();
                  };
                  canvas.onRecompileError = message => {
                    compileError = message;
                    callbacks.error?.(message);
                  };
                  if (ctx.demoSource) {
                    canvas.onTextureLoadError = (name, url) => {
                      demoPlayback?.reportError(`${source.title}: Unable to load texture ${name} (${url})`);
                    };
                  }
                  canvas.demoAudioOverrides = structuredClone(demo.items[index]?.audioOverrides);
                  active = -1;
                  activeSlot = -1;
                  activeExperiment = null;
                  activeExperimentId = null;
                  const session = new SketchRenderSession(canvas);
                  try {
                    await launch(onlineDefinition(source), false, true);
                    progress(index + 0.25, sources.length);
                    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
                    cancelAnimationFrame(rafId);
                    if (compileError) throw new Error(compileError);
                    if (!activeExperiment || !runtimeSketch) throw new Error(`Could not prepare ${source.title}`);
                    const experiment = activeExperiment as Experiment;
                    for (const timeline of experiment.snapshotTimelines) { timeline.stopPlay(); timeline.editorApplyOverride = false; }
                    experiment.applyTweaks(0);
                    const uniforms = new DemoUniforms(experiment.tweakGroup!, experiment.uniformParser!);
                    const entry = { key, uniforms, canvas, session, experiment, runtime: runtimeSketch as RuntimeSketch, state: Object.assign(new Tweaking({ bindUnloadHandler: false }), tweaks), source };
                    await session.prepare(signal, fraction => progress(index + 0.25 + 0.7 * fraction, sources.length));
                    canvas.time = 0;
                    experiment.applyTweaks(0);
                    session.renderAt(canvas.time);
                    if (compileError) throw new Error(compileError);
                    canvas.webglContext.finish();
                    canvas.geoPass?.resetFeedback();
                    canvas.onRecompileSuccess = callbacks.success;
                    canvas.onRecompileError = callbacks.error;
                    entries.push(entry);
                    entryIndex = entries.length - 1;
                    byId.set(key, entryIndex);
                    break;
                  } catch (cause) {
                    cancelAnimationFrame(rafId);
                    teardownActiveExperiment();
                    discardRuntimeSketch();
                    if (!compileError || ctx.demoSource || !source.revisionId) throw cause;
                    signal.throwIfAborted();
                    const fallback = await Online.loadLastCompiledDemoSketch(source.id, initialParams.get("public"), signal, fallbackRevision).catch(() => null);
                    signal.throwIfAborted();
                    if (!fallback || fallback.revisionId === source.revisionId) throw cause;
                    source = packageForDemo(fallback, demo);
                    fallbackRevision = fallback.revisionId;
                  }
                }
              }
              nextIndices.push(entryIndex);
              progress(index + 1, sources.length);
            }
            const added = entries.length !== initialCount;
            const used = new Set(nextIndices);
            const remap = new Map<number, number>();
            const retained = entries.filter((_, index) => {
              if (!used.has(index)) return false;
              remap.set(index, remap.size);
              return true;
            });
            if (active >= 0 && !used.has(active)) {
              cancelAnimationFrame(rafId);
              rafId = 0;
              setPreview(null);
              activeExperiment = null;
              activeExperimentId = null;
              discardRuntimeSketch();
              shaderCanvas = retained[0]?.canvas ?? freshCanvas();
            }
            active = remap.get(active) ?? -1;
            for (const [index, entry] of entries.entries()) if (!used.has(index)) {
              entry.canvas.pauseUrlMedia();
              entry.experiment.destroy();
              entry.session.dispose();
            }
            entries.splice(0, entries.length, ...retained);
            byId.clear();
            entries.forEach((entry, index) => byId.set(entry.key, index));
            indices.splice(0, indices.length, ...nextIndices.map(index => remap.get(index)!));
            activeSlot = -1;
            if (added) rafId = 0;
          } catch (cause) {
            cancelAnimationFrame(rafId);
            if (!entries.some(entry => entry.canvas === shaderCanvas)) shaderCanvas.dispose();
            for (const entry of entries.splice(initialCount)) {
              byId.delete(entry.key);
              entry.experiment.destroy();
              entry.session.dispose();
            }
            activeExperiment = null;
            activeExperimentId = null;
            discardRuntimeSketch();
            shaderCanvas = entries[0]?.canvas ?? freshCanvas();
            active = -1;
            activeSlot = -1;
            rafId = 0;
            throw cause;
          }
        };
        const activate = (index: number, time: number, duration: number, playing = false, prepareMedia = true) => {
          if (disposed) return;
          if (!capturing) poll();
          const entryIndex = indices[index];
          const entry = entries[entryIndex];
          if (!entry) return;
          if (active !== entryIndex) {
            shaderCanvas.pauseUrlMedia();
            setPreview(null);
            active = entryIndex;
            mediaPlaying = false;
            shaderCanvas = entry.canvas;
            activeExperiment = entry.experiment;
            activeExperimentId = entry.source.id;
            runtimeSketch = entry.runtime;
            runtimeSketch.project.sourceLoaders[runtimeSketch.shaderPath] = async () => entry.source.shader;
            setRuntimeTweaksFile(runtimeSketch.id, entry.source.tweaks as TweaksFile);
            Object.assign(tweaks, entry.state);
            for (const timeline of activeExperiment.snapshotTimelines) { timeline.stopPlay(); timeline.editorApplyOverride = false; }
            applyDemoVisuals();
            shaderCanvas.resize();
            shaderCanvas.geoPass?.resetFeedback();
            updateLaunchUI(activeExperiment);
            codePanel?.refresh();
            document.getElementById("header-editing-name")!.textContent = demo.title;
            document.getElementById("loading-overlay")?.classList.add("hidden");
            document.body.classList.add("online-sketch", "online-readonly");
            lastTime = performance.now() / 1000;
          }
          if (!demoUniformControls.has(entry.state.valuesGroup)) {
            demoUniformControls.set(entry.state.valuesGroup, {
              autoAdd: false,
              randomize: mutate => demoPlayback?.editUniforms(() => {
                if (mutate) mutateGroup(entry.state.valuesGroup, entry.state.lockedKeys);
                else randomizeGroup(entry.state.valuesGroup, entry.state.lockedKeys);
              }),
              editable: () => demo.editable && !demo.historical && !capturing,
              active: key => demoPlayback?.keyframeActive(activeSlot, key) ?? false,
              animated: key => !!demoPlayback?.item(activeSlot)?.keyframes?.[key]?.length,
              pending: key => entry.uniforms.pending(demoPlayback?.item(activeSlot), demoPlayback?.keyframeTime(activeSlot, key) ?? preview?.time ?? shaderCanvas.time, key),
              edited: key => entry.uniforms.edited(key),
              add: key => {
                poll();
                const prop = entry.state.valuesGroup.nameSpace[key];
                if (prop) demoPlayback?.recordUniforms(activeSlot, [{ key, value: structuredClone(prop.value) as Online.DemoUniformValue, baseline: structuredClone(prop.value) as Online.DemoUniformValue }], true);
              },
              toggle: key => {
                poll();
                const prop = entry.state.valuesGroup.nameSpace[key];
                if (prop) demoPlayback?.toggleKeyframe(activeSlot, { key, value: structuredClone(prop.value) as Online.DemoUniformValue, baseline: structuredClone(prop.value) as Online.DemoUniformValue });
              },
            });
          }
          const slotChanged = activeSlot !== index;
          if (slotChanged) {
            activeSlot = index;
            shaderCanvas.setDemoAudioMuted(mutedSketchAudio(demoPlayback?.item(index) ?? demo.items[index]));
            shaderCanvas.geoPass?.resetFeedback();
          }
          const maxResolution = demoPlayback?.item(index)?.downsample != null ? demoPlayback.item(index)?.maxResolution : undefined;
          const baseline = (entry.source.tweaks as TweaksFile).baseline;
          shaderCanvas.maxResolution = maxResolution !== undefined ? maxResolution : baseline?.maxResolution === null ? null : baseline?.maxResolution ?? 1920;
          if (!capturing) shaderCanvas.resize();
          applyDownsample(shaderCanvas, demoPlayback?.item(index)?.downsample ?? demoRenderSettings?.downsample ?? entry.state.sketchDownsample);
          shaderCanvas.time = time;
          shaderCanvas.playbackFadeOverride = demoPlayback?.fade(index, time) ?? null;
          if (playing !== mediaPlaying || playing && slotChanged) {
            mediaPlaying = playing;
            if (playing) shaderCanvas.resumeUrlMedia(duration);
            else shaderCanvas.pauseUrlMedia();
          }
          shaderCanvas.audioPlaybackTime(time, playing, duration, true);
          entry.uniforms.apply(demoPlayback?.item(index) ?? demo.items[index], time);
          if (prepareMedia && !playing && !capturing) void shaderCanvas.prepareUrlMedia(time).catch(cause => Debug.showError(String(cause)));
          setPreview({ time, length: duration, playing: false, fps: 60 });
          if (!rafId) rafId = requestAnimationFrame(loop);
        };
        const updateAudioMute = (item: Online.DemoItem) => {
          if (demo.items[activeSlot]?.id === item.id) shaderCanvas.setDemoAudioMuted(mutedSketchAudio(item));
        };
        const reset = () => {
          activeSlot = -1;
          mediaPlaying = false;
          shaderCanvas.pauseUrlMedia();
        };
        try {
          await update(sources, demo, progress, signal);
          const has = (source: Online.SketchPackage | null, item?: Online.DemoItem) => {
            const sketch = packageForDemo(source, demo);
            return !disposed && byId.has(demoSketchKey(sketch, item));
          };
          const record = import.meta.env.MODE === "demo-archive" ? undefined : async (settings: CaptureSettings, onProgress: (frame: number, total: number) => void, signal: { cancelled: boolean }, soundtrack: () => Promise<CaptureAudioTrack[]>) => {
            const prepared: CaptureAudioTrack[] = [];
            let soundtrackTracks: CaptureAudioTrack[] = [];
            const size = { width: settings.width, height: settings.height };
            const aspect = shaderCanvas.basePixelSize();
            const referenceAspect = initialParams.get("public")?.startsWith("render.") ? settings.referenceAspect : aspect.width / aspect.height;
            capturing = true;
            reset();
            let previousSlot = -1;
            try {
              for (const entry of entries) {
                entry.canvas.pauseUrlMedia();
                applyDownsample(entry.canvas, demoRenderSettings?.downsample ?? entry.state.sketchDownsample);
                entry.canvas.fixedPassResolution = demoRenderSettings?.fixedResolution ?? null;
                entry.canvas.setCaptureSize(size);
                entry.canvas.setCaptureViewport(cropViewport({ ...settings, referenceAspect: demoRenderSettings?.aspect ?? referenceAspect }, size));
                entry.canvas.captureFullRes = settings.fullRes;
                entry.canvas.resetFrameFeedback();
              }
              return await captureToMp4({
                canvas: shaderCanvas,
                timelines: () => [],
                effectiveSize: () => size,
                audioFade: time => demoFade(time, settings.length, demo.fadeInDuration, demo.fadeOutDuration),
                prepareAudio: async () => {
                  soundtrackTracks = await soundtrack();
                  prepared.push(...soundtrackTracks);
                  const tracks: CaptureAudioTrack[] = soundtrackTracks.map(source => ({ ...source, restore() {} }));
                  const audioByEntry = new Map<number, Awaited<ReturnType<ShaderCanvas["prepareCaptureAudio"]>>>();
                  let offset = 0;
                  for (let index = 0; index < demo.items.length; index++) {
                    if (signal.cancelled) throw new DOMException("Export cancelled", "AbortError");
                    const item = demo.items[index];
                    const duration = item.duration ?? demo.defaultDuration;
                    const entryIndex = indices[index];
                    let audio = audioByEntry.get(entryIndex);
                    if (!audio) {
                      const captureDuration = Math.max(...demo.items.filter((_, slot) => indices[slot] === entryIndex).map(clip => clip.duration ?? demo.defaultDuration));
                      audio = await entries[entryIndex].canvas.prepareCaptureAudio(captureDuration, signal);
                      prepared.push(...audio);
                      audioByEntry.set(entryIndex, audio);
                    }
                    const muted = mutedSketchAudio(item);
                    for (const source of audio) {
                      if (!muted.has(source.uniformName)) tracks.push({ ...source, start: offset, duration, fade: time => demoFade(time, duration, item.fadeInDuration, item.fadeOutDuration), restore() {} });
                    }
                    offset += duration;
                  }
                  return tracks;
                },
                renderFrame: async (seconds = 0) => {
                  let offset = 0;
                  let index = 0;
                  for (; index < demo.items.length - 1; index++) {
                    const duration = demo.items[index].duration ?? demo.defaultDuration;
                    if (seconds < offset + duration) break;
                    offset += duration;
                  }
                  const item = demo.items[index];
                  const duration = item.duration ?? demo.defaultDuration;
                  const localTime = seconds - offset;
                  activate(index, localTime, duration, false);
                  const entry = entries[indices[index]];
                  if (previousSlot !== index) {
                    shaderCanvas.setCaptureSize(size);
                    shaderCanvas.setCaptureViewport(cropViewport({ ...settings, referenceAspect: demoRenderSettings?.aspect ?? referenceAspect }, size));
                    shaderCanvas.resetFrameFeedback();
                    previousSlot = index;
                  }
                  shaderCanvas.time = localTime;
                  shaderCanvas.audioPlaying = false;
                  activeExperiment?.update(localTime, 1 / settings.fps);
                  applyDownsample(shaderCanvas, item.downsample ?? demoRenderSettings?.downsample ?? entry.state.sketchDownsample);
                  entry.uniforms.apply(item, localTime);
                  activeExperiment?.applyTweaks(1 / settings.fps);
                  shaderCanvas.playbackFadeOverride = demoFade(seconds, settings.length, demo.fadeInDuration, demo.fadeOutDuration) * demoFade(localTime, duration, item.fadeInDuration, item.fadeOutDuration);
                  await shaderCanvas.prepareUrlMedia(localTime);
                  const canvas = shaderCanvas;
                  const liveMix = canvas.demoAudioMix;
                  if (canvas.hasMixedAudio()) {
                    const fade = demoFade(seconds, settings.length, demo.fadeInDuration, demo.fadeOutDuration);
                    const samples = await Promise.all(soundtrackTracks.map(track => sampleDemoAudioTrack(track, seconds, fade)));
                    canvas.demoAudioMix = channel => ({
                      sources: samples.filter((sample, index): sample is AudioMixSource =>
                        sample !== null && (!channel || soundtrackTracks[index].channel === channel)),
                      time: seconds,
                      playing: true,
                      sampleRate: 48000,
                    });
                  }
                  try {
                    canvas.render();
                  } finally {
                    canvas.demoAudioMix = liveMix;
                  }
                },
                onProgress,
              }, { ...settings, referenceAspect: demoRenderSettings?.aspect ?? referenceAspect }, signal);
            } finally {
              for (const source of prepared) source.restore();
              for (const entry of entries) {
                entry.canvas.pauseUrlMedia();
                entry.canvas.captureFullRes = false;
                entry.canvas.setCaptureViewport(null);
                entry.canvas.setCaptureSize(null);
              }
              capturing = false;
              reset();
            }
          };
          const uniformPreview = () => {
            const entry = entries[active];
            const item = demoPlayback?.item(activeSlot);
            const time = preview?.time ?? shaderCanvas.time;
            const edits = entry?.uniforms.previewEdits().filter(edit => entry.uniforms.pending(item, demoPlayback?.keyframeTime(activeSlot, edit.key) ?? time, edit.key)) ?? [];
            return edits.length ? { index: activeSlot, time, edits } : null;
          };
          const restoreUniformPreview = (index: number, edits: import("./demoUniforms").DemoUniformEdit[]) => {
            if (index !== activeSlot) return;
            entries[active]?.uniforms.restorePreview(edits);
          };
          const randomize = (mutate: boolean) => {
            const entry = entries[active];
            if (entry) demoUniformControls.get(entry.state.valuesGroup)?.randomize(mutate);
          };
          const renderStart = async (index: number, time: number, duration: number, signal: AbortSignal) => {
            signal.throwIfAborted();
            activate(index, time, duration, false, false);
            const entry = entries[indices[index]];
            if (!entry) return;
            entry.experiment.applyTweaks(0);
            await entry.session.seek(time, signal);
            entry.session.renderAt(entry.canvas.time);
          };
          const audioReady = (index: number, time: number, duration: number) => entries[indices[index]]?.canvas.demoAudioReady(time, duration) ?? true;
          const audioStalled = (index: number) => entries[indices[index]]?.canvas.demoAudioStalled ?? false;
          const audioNeedsInteraction = () => entries.some(entry => entry.canvas.demoAudioNeedsInteraction);
          const prepareAudio = (index: number, time: number, duration: number, signal: AbortSignal) => entries[indices[index]]?.canvas.prepareDemoAudio(time, duration, signal) ?? Promise.resolve();
          return { activate, dispose, update, reset, updateAudioMute, has, record, uniformPreview, restoreUniformPreview, randomize, renderStart, audioReady, audioStalled, audioNeedsInteraction, prepareAudio };
        } catch (cause) {
          dispose();
          throw cause;
        }
      },
      visuals: settings => { demoRenderSettings = settings ?? null; applyDemoVisuals(); },
      resize: applyDemoVisuals,
      pause: () => shaderCanvas.pauseUrlMedia(),
      thumbnail: () => new Promise(resolve => {
        shaderCanvas.render();
        const thumbnail = document.createElement("canvas");
        thumbnail.width = 480;
        thumbnail.height = 270;
        const context = thumbnail.getContext("2d");
        if (!context) { resolve(null); return; }
        const source = ctx.canvasEl;
        const height = Math.min(source.height, source.width * 9 / 16);
        const width = height * 16 / 9;
        context.drawImage(source, (source.width - width) / 2, (source.height - height) / 2, width, height, 0, 0, thumbnail.width, thumbnail.height);
        thumbnail.toBlob(resolve, "image/jpeg", 0.85);
      }),
    }, ctx.demoSource).catch(cause => {
      if (ctx.demoSource) throw cause;
      playbackFinished?.(null);
      document.getElementById("app-row")!.hidden = true;
      const status = document.createElement("p");
      status.setAttribute("role", "alert");
      status.textContent = cause instanceof Error ? cause.message : String(cause);
      document.getElementById("app-content")!.append(status);
      const exportRun = initialParams.get("showcaseExport");
      if (exportRun && window.parent !== window) {
        window.parent.postMessage({ type: "showcase-export-load-error", run: exportRun, message: status.textContent }, location.origin);
      }
    });
  } else if (window.location.pathname === "/new-shader") {
    void openTransientFromLocation(false).catch(() => openLibrary("my"));
  } else if (window.location.pathname === "/browse" || !initialExpId) {
    const requested = initialParams.get("list");
    const list: Online.SketchList = requested === "class" || requested === "professor" || requested === "rooms" ? requested : "my";
    void openLibrary(list, false);
  } else if (initialDefinition) {
    launch(initialDefinition, false);
  } else if (initialExpId) {
    void openOnlineSketch({ id: initialExpId }, initialParams.get("revision") ?? undefined, false, initialParams.get("public") ?? undefined)
      .catch(handleSketchOpenError);
  }
  window.setInterval(() => {
    const current = runtimeSketch;
    if (!current?.editable || current.historical || !codePanel) return;
    void codePanel.snapshotFiles().then((files) => autosaveRuntimeSketch(files, "periodic", true));
  }, 30000);
  window.setInterval(() => {
    const current = runtimeSketch;
    if (!current?.editable || current.historical || current.room) {
      runtimeTweaksAutosaveKey = undefined;
      window.clearTimeout(runtimeTweaksAutosaveTimer);
      runtimeTweaksAutosaveTimer = undefined;
      return;
    }
    if (tweaks.launching || !tweaks.valuesGroup || !tweaks.passesGroup) return;
    const key = JSON.stringify(tweaks.filePayload());
    if (runtimeTweaksAutosaveKey === undefined) {
      runtimeTweaksAutosaveKey = key;
      return;
    }
    if (runtimeTweaksAutosaveKey !== key) {
      runtimeTweaksAutosaveKey = key;
      scheduleRuntimeTweaksAutosave();
    }
  }, 250);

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
