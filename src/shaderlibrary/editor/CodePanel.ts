import site from "../../../site.config.json" with { type: "json" };
/**
 * The code panel: a Monaco editor docked on the left, mirroring the tweaks
 * panel on the right.
 *
 * Editing is live but not destructive. A keystroke recompiles the running
 * shader from the in-memory buffer — no HTTP round trip, no file written — and
 * only an explicit save (Cmd/Ctrl+S) puts it on disk. So experimenting never
 * dirties the working tree; committing is always a decision.
 *
 * Monaco is imported dynamically so it lands in its own chunk. The mode is a
 * runtime `?kiosk` check rather than a build flag, which means this panel
 * exists in production builds too — the dynamic import is what keeps a kiosk
 * load from ever downloading the editor.
 */

import type * as Monaco from "monaco-editor";
import { createClipFadeControls } from "../demoClipFades";
import { bindVisualSettings } from "../visualSettings";
import type { ProjectDefinition } from "../Registry";
import { GLSL_LANGUAGE_ID } from "./glslLanguage";
import { loadMonaco } from "./loadMonaco";
import { setupFolding } from "./folding";
import { clearerErrors } from "./clearerErrors";
import { coreIncludeSources, includeFiles, sketchIncludeFiles } from "../ShaderCanvas";
import { setClearerErrors } from "../Debug";
import { ScrubberWidget } from "./ScrubberWidget";
import { formatFloat, uniformDeclSites } from "./scrubber";
import { pointMarkers, pointComment, pointCoordinateSource, type PointReference } from "./PointMarkers";
import {
  ASPECT_RATIOS,
  BUILTIN_PRESETS,
  DEFAULT_SETTINGS,
  loadPresets,
  savePresets,
  capturePlan,
  STILL_FORMATS,
  type CapturePreset,
  VIDEO_FORMATS,
  CROP_MODES,
  LENGTH_PRESETS,
  captureStill,
  RESOLUTION_WIDTHS,
  canEncode,
  cropViewport,
  downloadBlob,
  loadSettings,
  saveSettings,
  type CaptureSettings,
} from "../capture/capture";
import { closePopupOnBackdrop, confirmUnsavedChanges } from "../popup";
import { loadSpaceIncludes } from "../../online";
import { referencedSpaceIncludes, registerSpaceIncludes } from "../../spaceIncludes";
import { createSketchMetadataSettings, sketchRenderWarnings, type SketchMetadataChanges, type SketchPlaybackSettings } from "../sketchSettings";
import { readUserSettings } from "../downsampling";

export interface CodePanelHost {
  intellisenseEnabled?: boolean;
  intellisenseSettings?: { dockCodePopup?: boolean; floatingPopup?: boolean; floatingPopupUnderCaret?: boolean; floatingPopupStaysOnCaret?: boolean; transparentPopup?: boolean; popupOnHover?: boolean; showOriginOnPopup?: boolean; trimSuggestionsExtensionMacros?: boolean; trimSuggestionsBuiltinLimits?: boolean };
  /** The launched experiment, or null on the loader screen. */
  activeExperimentId(): string | null;
  includeSpace(): string | undefined;
  /** Discovered projects, used to locate a sketch's source files. */
  projects: ProjectDefinition[];
  /** Toggle the app's menu sidebar, exactly as its own button does. The panel
   *  can cover that button, so the tab strip offers the same way in. */
  toggleMenu(): void;
  /**
   * Push an edited buffer into the running sketch. Resolves to a compile
   * error message, null when the shader compiled, or undefined when cancelled.
   */
  applyEdit(path: string, content: string): Promise<string | null | undefined>;
  applyPointCoordinates(path: string, content: string): boolean;
  sourceChanged(path: string, content: string): void;
  /** Write a uniform through the tweak group, as the panel's controls do.
   *  Always an array, so a vec3 and a float take the same path. */
  setUniform(name: string, values: number[]): void;
  /** What the tweak group knows about a uniform, or null if it owns none by
   *  that name. Lets the scrubber reuse the panel's own range and value
   *  rather than guessing its own. */
  uniformInfo(name: string): UniformInfo | null;
  /** The running shader with its #includes resolved. Built-ins are declared
   *  there rather than in any sketch file, so it is the only place their
   *  types can be found. */
  resolvedSource(): string;
  /** What a uniform was last set to on the canvas, built-ins included. */
  canvasUniform(name: string): readonly number[] | undefined;
  /** Snapshot timelines on the running sketch, and where each came from. */
  timelines(): TimelineSummary[];
  /** Add a timeline as data (tweaks.json), not code. */
  addTimeline(id: string): void;
  /** Remove a data-declared timeline. Code-declared ones cannot be removed. */
  removeTimeline(id: string): void;
  /** Point the timeline window at this timeline. */
  editTimeline(id: string): void;
  /** Turn a timeline's output on or off. */
  setTimelineActive(id: string, active: boolean): void;
  /** Set how strongly a timeline contributes, 0..1. */
  setTimelineWeight(id: string, weight: number): void;
  /** sketchParams of the running sketch. */
  sketchParams(): Record<string, unknown> | null;
  /** The tab's own settings, serialised, for save/revert. */
  sketchSnapshot(): string;
  savedSketchSnapshot(): string | null;
  restoreSketchSnapshot(json: string): void;
  saveSketchSettings(): Promise<void>;
  hasUnsavedTweaks(): boolean;
  revertUnsavedTweaks(): void;
  restoreSavedSketch(): Promise<void>;
  thumbnailUrl(): Promise<string | null>;
  screenshotRevision(): number;
  saveScreenshot(): Promise<void>;
  restoreScreenshot(): void;
  saveSketchAs(files: Record<string, string>, metadata: SketchMetadataChanges): Promise<void>;
  runtimeSketchIndexSource(): string | null;
  collaborative(): boolean;
  publicViewer(): boolean;
  isAdmin(): boolean;
  bindCollaborativeModel(
    model: Monaco.editor.ITextModel,
    editor: Monaco.editor.IStandaloneCodeEditor,
  ): Promise<void>;
  /** Whether Yjs is synchronously applying another client's edit to Monaco. */
  isApplyingRemoteChange(): boolean;
  onlineMetadata(): {
    studio?: boolean;
    id: string | null;
    title: string;
    note: string;
    category: string;
    className: string;
    editableBy: "only_me" | "everyone";
    purpose: "party" | null;
    canSetEditableBy: boolean;
    sectionId: string | null;
    visibility: "private" | "class" | "professor";
    userSectionId: string | null;
    editable: boolean;
    manageable: boolean;
    owned: boolean;
    publicLink: string | null;
    collaborative: boolean;
    historical: boolean;
    transient: boolean;
    isAdmin: boolean;
    isVisitor?: boolean;
    sections: Array<{ id: string; name: string }>;
    categories: Array<{ id: string; name: string }>;
    classes: string[];
  } | null;
  saveOnlineMetadata(input: {
    title?: string;
    note?: string;
    category?: string;
    className?: string;
    editableBy?: "only_me" | "everyone";
    sectionId?: string | null;
    visibility?: "private" | "class" | "professor";
  }): Promise<boolean>;
  createPublicLink(): Promise<string>;
  revokePublicLink(): Promise<void>;
  deleteSketch(): Promise<void>;
  forkSketch(metadata: SketchMetadataChanges): void;
  restoreRevision(): void;
  openSavedSketch(): void;
  openRevisions(): void;
  exportSketch(): void;
  saveRuntimeSketch(files: Record<string, string>): Promise<boolean>;
  autosaveRuntimeSketch(files: Record<string, string>): Promise<boolean>;
  runtimeDraftSource(path: string): string | null;
  /** The sketch's own framing aspect (width/height), or null for the canvas. */
  sketchAspect(): number | null;
  setSketchAspect(ratio: number | null): void;
  playbackSettings(): SketchPlaybackSettings;
  setPlaybackSettings(settings: Partial<SketchPlaybackSettings>): void;
  renderSettings(): { maxResolution: number | null; mainDownsample: number; downsampleOverridden: boolean; fixedResolution: number | null; twoPass: boolean; frameFeedback: boolean };
  setRenderSettings(settings: { maxResolution?: number | null; mainDownsample?: number | null; fixedResolution?: number | null; twoPass?: boolean; frameFeedback?: boolean }): void;
  renderResolution(): { width: number; height: number } | null;
  /** Capture: render size, mirror window and recording. */
  capture: {
    setSize(
      size: { width: number; height: number } | null,
      viewport?: { x: number; y: number; w: number; h: number } | null,
    ): void;
    setSketchAspect(ratio: number | null): void;
    canvasWidth(): number;
    canvasAspect(): number;
    autoLength(): number | null;
    estimateGifFrameSize(): number | null;
    /** Drive u_time from the capture tab's scrub, or null to hand the clock
     *  back to the wall clock. Fields merge — a scrub passes only `time`. */
    setPreview(
      next: { length?: number; time?: number; fps?: number; playing?: boolean } | null,
    ): void;
    /** Notified each frame the preview clock is running, so the slider can
     *  follow playback. Null stops listening. */
    onPreviewTick(fn: ((time: number, playing: boolean) => void) | null): void;
    openKiosk(): void;
    still(settings: CaptureSettings): Promise<Blob>;
    record(
      settings: CaptureSettings,
      onProgress: (frame: number, total: number) => void,
      signal: { cancelled: boolean },
    ): Promise<Blob>;
  };
}

export interface TimelineSummary {
  id: string;
  /** Declared by addSnapshotTimeline() in the sketch, so not removable here. */
  fromCode: boolean;
  keyframes: number;
  /** Whether its values are currently reaching the sketch. */
  active: boolean;
  /** 0..1 contribution when blended with other timelines. */
  weight: number;
  /** Playhead position, 0..1. */
  t: number;
  /** Whether it is currently running. */
  playing: boolean;
}

export interface UniformInfo {
  components: number;
  min: number;
  max: number;
  values: number[];
}

export interface CodePanelHandle {
  selectPoint(reference: PointReference): Promise<void>;
  setPointPin(reference: PointReference, coordinates: [number, number] | null): Promise<void>;
  /** Rebuild the tab strip for the currently launched sketch. */
  refresh(): void;
  snapshotFiles(): Promise<Record<string, string>>;
  confirmNavigation(): Promise<boolean>;
  setNavigatingAway(value: boolean): void;
  setCompileError(error: string | null): void;
  setGraphCompileError(error: string | null): void;
}

interface OpenFile {
  path: string;
  label: string;
  /** Sketch files sort before project includes. */
  kind: "sketch" | "include";
  model: Monaco.editor.ITextModel | null;
  /** Buffer differs from what is on disk. */
  dirty: boolean;
  /** Buffer differs from what the running shader was built from. */
  pending: boolean;
  /** Last known on-disk text — the baseline for "dirty" and for reset. */
  diskText: string;
}

/** Recompile debounce. Long enough to not fight a fast typist, short enough
 *  that the shader feels like it is following along. */
const RECOMPILE_DELAY_MS = 150;

/** Editor font size bounds, and the key the chosen size persists under. */
const FONT_SIZE_KEY = "code_font_size";
const FONT_SIZE_MIN = 6;
const FONT_SIZE_MAX = 32;

/** The size to start at: whatever was last chosen, else the per-device default
 *  (a phone gets the panel at a quarter of the desktop width, where 12px wraps
 *  almost every line). Monaco sizes in CSS px and takes no notice of the
 *  document font-size, so the 30% bump on <html> never reaches it. */
function initialFontSize(): number {
  const stored = Number(localStorage.getItem(FONT_SIZE_KEY));
  if (Number.isFinite(stored) && stored >= FONT_SIZE_MIN && stored <= FONT_SIZE_MAX) {
    return stored;
  }
  return window.matchMedia("(max-width: 900px)").matches ? 9 : 12;
}

/** How long after a keystroke the caret watcher stays quiet. */
const TYPING_QUIET_MS = 400;

function shaderErrorLines(error: string, label: string): number[] {
  const lines = new Set<number>();
  for (const match of error.matchAll(/(?:^|\s)([^:\s]+):(\d+):/g)) {
    if (match[1] === "shader" || match[1] === label) lines.add(Number(match[2]));
  }
  return [...lines];
}

function shaderErrorStatus(error: string): string {
  const match = /(?:^|\s)([^:\s]+):(\d+):/.exec(error);
  return match
    ? `Shader error: ${match[1]}:${match[2]}`
    : `Compile failed: ${error}`;
}

/** Where unsaved buffers survive reloads and browser restarts. */
const DRAFT_KEY = "shaderlibrary_drafts";

type Drafts = Record<string, string>;

function readDrafts(): Drafts {
  try {
    return JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "{}") as Drafts;
  } catch {
    return {};
  }
}

function writeDraft(path: string, content: string | null): void {
  const drafts = readDrafts();
  if (content === null) delete drafts[path];
  else drafts[path] = content;
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));
  } catch {
    // Quota exceeded on a huge shader — losing the draft beats throwing.
  }
}

/**
 * Files belonging to a sketch: its own shaders, plus the includes its project
 * ships (which it can `#include` and will want to edit alongside).
 */
function filesForExperiment(
  projects: ProjectDefinition[],
  experimentId: string,
): Array<Omit<OpenFile, "model" | "dirty" | "pending" | "diskText">> {
  const out: Array<Omit<OpenFile, "model" | "dirty" | "pending" | "diskText">> = [];

  for (const project of projects) {
    for (const path of Object.keys(project.sourceLoaders)) {
      const isSketchFile = path.includes(`/${experimentId}/`);
      const isProjectInclude = path.startsWith(`${project.includesRootPath}/`);
      if (!isSketchFile && !isProjectInclude) continue;
      out.push({
        path,
        label: path.split("/").pop() ?? path,
        kind: isSketchFile ? "sketch" : "include",
      });
    }
  }

  for (const path of Object.keys(coreIncludeSources)) {
    out.push({ path, label: path.split("/").pop() ?? path, kind: "include" });
  }

  return out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "sketch" ? -1 : 1;
    // The main shader is what you almost always want first.
    const aMain = a.label === "shader.frag" ? 0 : 1;
    const bMain = b.label === "shader.frag" ? 0 : 1;
    return aMain - bMain || a.label.localeCompare(b.label);
  });
}

/**
 * Set `key` in a sketch's index.ts sketchParams, adding it when the sketch
 * never declared it — `category` is new, so every sketch written before it
 * existed has no line to replace. A new param is inserted directly above
 * `name`, the order the sketch tab lists them in. Null when there is no
 * sketchParams block to write into at all.
 */
function withSketchParam(
  source: string,
  key: string,
  value: string | boolean,
): string | null {
  const literal =
    typeof value === "boolean" ? String(value) : JSON.stringify(String(value));

  const existing = new RegExp(`(\\b${key}\\s*:\\s*)([^,\\n]*)`);
  if (existing.test(source)) return source.replace(existing, `$1${literal}`);

  const anchor = /^([ \t]*)name\s*:/m.exec(source);
  if (anchor) {
    return (
      source.slice(0, anchor.index) +
      `${anchor[1]}${key}: ${literal},\n` +
      source.slice(anchor.index)
    );
  }

  const open = /sketchParams\s*(?::[^=]*)?=\s*\{/.exec(source);
  if (open) {
    const at = open.index + open[0].length;
    return source.slice(0, at) + `\n    ${key}: ${literal},` + source.slice(at);
  }
  return null;
}

/** The directive as the shader preprocessor sees it, so a commented-out
 *  `#include` no more counts here than it does there. Kept in step with
 *  ShaderCanvas.preprocessShader. */
const INCLUDE_RE = /^\s*#include\s+["<]([^">]+)[">]/;

/** The names a source pulls in directly, in the order it pulls them. */
function includedNames(source: string): string[] {
  const names: string[] = [];
  for (const line of source.split("\n")) {
    const m = line.match(INCLUDE_RE);
    if (m) names.push(m[1]);
  }
  return names;
}

/**
 * Which of a sketch's candidate files it actually reaches. Its own sources are
 * always in; a project include only when something the sketch compiles
 * `#include`s it, directly or through another include.
 *
 * A project ships its includes to every sketch in it, and a given sketch uses
 * one or two — the rest were tabs for files that have nothing to do with what
 * is on screen.
 */
async function reachableFiles(
  candidates: Array<Pick<OpenFile, "path" | "label" | "kind">>,
  readText: (path: string) => Promise<string>,
): Promise<Set<string>> {
  // Includes resolve by basename, and a sketch's own file of that name wins
  // over the project's — the same order the preprocessor looks them up in.
  const byName = new Map<string, (typeof candidates)[number]>();
  for (const file of candidates) {
    const held = byName.get(file.label);
    if (!held || (held.kind === "include" && file.kind === "sketch")) {
      byName.set(file.label, file);
    }
  }

  const reached = new Set<string>();
  const queue = candidates.filter((f) => f.kind === "sketch");
  for (const file of queue) reached.add(file.path);

  for (let i = 0; i < queue.length; i++) {
    const text = await readText(queue[i].path);
    for (const name of includedNames(text)) {
      const target = byName.get(name);
      if (!target || reached.has(target.path)) continue;
      reached.add(target.path);
      queue.push(target);
    }
  }

  return reached;
}

/**
 * Read a file's current text. Prefers the dev server, which reads from disk and
 * therefore reflects edits made in a real editor; falls back to the bundled
 * copy where no dev server exists (an editing session on a deployed build).
 */
async function readSource(
  path: string,
  loader: (() => Promise<string>) | undefined,
): Promise<string> {
  if (document.body.classList.contains("online-sketch")) {
    return loader ? await loader() : "";
  }
  const fromDisk = await readSourceFromDisk(path);
  if (fromDisk !== null) return fromDisk;
  return loader ? await loader() : "";
}

/**
 * Ask the dev server for a file, or null where there is no dev server.
 *
 * A 200 is not on its own proof that the middleware answered: a static host
 * serving a built copy (Cloudflare Pages, say) falls back to index.html for
 * any path it does not recognise, so /api/load-source comes back as the whole
 * page with a cheerful 200. That HTML then landed in the editor and in the
 * shader compiler, which reported it as `'<' : syntax error`. The header is
 * set only by the middleware, so it — not the status — is the real test.
 */
async function readSourceFromDisk(path: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/load-source?path=${encodeURIComponent(path)}`);
    if (!res.ok || res.headers.get("X-Source-From-Disk") !== "1") return null;
    return await res.text();
  } catch {
    return null;
  }
}

export async function setupCodePanel(
  host: CodePanelHost,
): Promise<CodePanelHandle | null> {
  const panel = document.getElementById("code-panel");
  const handle = document.getElementById("code-panel-resize-handle");
  const headerEl = document.getElementById("code-header");
  const contentEl = document.getElementById("code-content");
  const editorParentEl = document.getElementById("code-editor-parent");
  const tabsEl = document.getElementById("code-tabs");
  const addInclude = document.querySelector<HTMLButtonElement>("#code-add-include");
  const includePicker = document.querySelector<HTMLDialogElement>("#code-include-picker");
  const editorEl = document.getElementById("code-editor");
  const sketchEl = document.getElementById("code-sketch-view");
  const captureEl = document.getElementById("code-capture-view");
  const maxResolution = sketchEl?.querySelector<HTMLSelectElement>("#code-max-resolution");
  const mainDownsample = sketchEl?.querySelector<HTMLInputElement>("#code-main-downsample");
  const downsampleEnabled = sketchEl?.querySelector<HTMLInputElement>("#code-downsample-enabled");
  const fixedResolutionEnabled = sketchEl?.querySelector<HTMLInputElement>("#code-fixed-resolution-enabled");
  const fixedResolutionRow = sketchEl?.querySelector<HTMLElement>("#code-fixed-resolution-row");
  const fixedResolution = sketchEl?.querySelector<HTMLSelectElement>("#code-fixed-resolution");
  const sketchAspect = sketchEl?.querySelector<HTMLSelectElement>("#code-sketch-aspect");
  const durationInput = sketchEl?.querySelector<HTMLInputElement>("#code-sketch-duration");
  const fadeControls = sketchEl?.querySelector<HTMLElement>("#code-sketch-fades");
  const downsampleWarning = sketchEl?.querySelector<HTMLElement>("#code-downsample-warning");
  const downsampleResolution = sketchEl?.querySelector<HTMLElement>("#code-downsample-resolution");
  const twoPassEnabled = sketchEl?.querySelector<HTMLInputElement>("#code-two-pass-enabled");
  const frameFeedbackEnabled = sketchEl?.querySelector<HTMLInputElement>("#code-frame-feedback-enabled");
  // Monaco owns the element it is created in, so it gets its own child of
  // #code-editor and the actions row sits below it inside the same box —
  // hidden with it whenever a settings view takes over the panel.
  const editorMountEl = document.getElementById("code-editor-mount");
  const statusEl = document.getElementById("code-status");
  if (!panel || !handle || !headerEl || !contentEl || !editorParentEl || !tabsEl || !editorEl || !editorMountEl || !statusEl || !sketchEl || !captureEl || !maxResolution || !mainDownsample || !downsampleEnabled || !fixedResolutionEnabled || !fixedResolutionRow || !fixedResolution || !sketchAspect || !durationInput || !fadeControls || !downsampleWarning || !downsampleResolution || !twoPassEnabled || !frameFeedbackEnabled) {
    return null;
  }
  const renderSettings = [...sketchEl.children];
  sketchEl.replaceChildren();

  const moreMenu = document.getElementById("code-more-menu");
  document.addEventListener("click", (event) => {
    if (moreMenu && !(event.target as Element).closest("#code-more-menu, #code-more")) {
      moreMenu.hidden = true;
    }
  });

  panel.classList.add("visible");
  handle.classList.add("visible");
  setupCodePanelResize(panel, handle);

  const monaco = await loadMonaco(host.intellisenseEnabled !== false);
  const intellisense = host.intellisenseEnabled !== false
    ? await import('./intellisense') : null;

  const editor = monaco.editor.create(editorMountEl, {
    value: "",
    language: GLSL_LANGUAGE_ID,
    theme: "vs-dark",
    automaticLayout: true,
    minimap: { enabled: false },
    // Smaller on a phone. Monaco sizes in CSS px and takes no notice of the
    // document's font-size, so the 30% bump on <html> that scales the rest of
    // the UI never reached it — but the panel it sits in is a quarter of the
    // width it gets on a desktop, and 12px there wraps almost every line.
    fontSize: initialFontSize(),
    lineNumbers: "on",
    matchBrackets: "always",
    folding: true,
    foldingStrategy: "auto",
    foldingHighlight: false,
    showFoldingControls: "always",
    scrollBeyondLastLine: false,
    renderWhitespace: "none",
    copyWithSyntaxHighlighting: false,
    tabSize: 4,
    // The panel is narrow and docked; horizontal scrolling to read a long
    // line is worse than wrapping it.
    wordWrap: "on",
  });
  setupFolding(monaco, editor);
  const compileErrors = editor.createDecorationsCollection();
  if (intellisense) {
    intellisense.setupExperimentalIntellisense(monaco, editor, {
      dockCodePopup: host.intellisenseSettings?.dockCodePopup,
      floatingPopup: host.intellisenseSettings?.floatingPopup,
      floatingPopupUnderCaret: host.intellisenseSettings?.floatingPopupUnderCaret,
      floatingPopupStaysOnCaret: host.intellisenseSettings?.floatingPopupStaysOnCaret,
      transparentPopup: host.intellisenseSettings?.transparentPopup,
      popupOnHover: host.intellisenseSettings?.popupOnHover,
      showOriginOnPopup: host.intellisenseSettings?.showOriginOnPopup,
      trimSuggestionsExtensionMacros: host.intellisenseSettings?.trimSuggestionsExtensionMacros,
      trimSuggestionsBuiltinLimits: host.intellisenseSettings?.trimSuggestionsBuiltinLimits,
      scope: () => host.activeExperimentId(),
      openInclude: async (name, line, column) => {
        const file = allFiles.find(f => f.label === name && f.kind === "sketch") ?? allFiles.find(f => f.label === name);
        if (!file) return;
        await openFile(file);
        if (editor.getModel() !== file.model) return;
        const position = new monaco.Position(line, column);
        editor.setPosition(position);
        editor.revealPositionInCenter(position);
        editor.focus();
      },
      resolveInclude: name => sketchIncludeFiles[host.activeExperimentId() ?? '']?.[name] ?? includeFiles[`./includes/${name}`],
    });
  }
  const clearerHighlights = editor.createDecorationsCollection();
  let clearerCaretHover = false;
  let clearerCaretDismissed = false;
  let clearerCaretFrame: number | undefined;
  const keepClearerCaretHover = (keepOpen: boolean) => {
    const controller = editor.getContribution<Monaco.editor.IEditorContribution & {
      shouldKeepOpenOnEditorMouseMoveOrLeave: boolean;
    }>("editor.contrib.contentHover");
    if (controller) controller.shouldKeepOpenOnEditorMouseMoveOrLeave = keepOpen;
  };
  const syncClearerCaretHover = () => {
    if (clearerCaretFrame !== undefined) window.cancelAnimationFrame(clearerCaretFrame);
    clearerCaretFrame = window.requestAnimationFrame(() => {
      clearerCaretFrame = undefined;
      const position = editor.getPosition();
      const selection = editor.getSelection();
      const visiblePosition = position && editor.getScrolledVisiblePosition(position);
      const highlighted = !clearerCaretDismissed && editor.hasTextFocus() && selection?.isEmpty() && position
        && visiblePosition && visiblePosition.top + visiblePosition.height > 0
        && visiblePosition.top < editor.getLayoutInfo().height
        && !document.body.classList.contains("clearer-errors-disabled")
        && clearerHighlights.getRanges().some(range => range.containsPosition(position));
      if (highlighted) {
        clearerCaretHover = true;
        editor.trigger("clearer-errors", "editor.action.showHover", { focus: "noAutoFocus" });
        keepClearerCaretHover(true);
      } else if (clearerCaretHover) {
        clearerCaretHover = false;
        keepClearerCaretHover(false);
        editor.trigger("clearer-errors", "editor.action.hideHover", undefined);
      }
    });
  };
  editor.onDidChangeCursorSelection(() => {
    clearerCaretDismissed = false;
    syncClearerCaretHover();
  });
  editor.onDidFocusEditorText(() => {
    clearerCaretDismissed = false;
    syncClearerCaretHover();
  });
  editor.onDidBlurEditorText(syncClearerCaretHover);
  editor.onDidChangeModel(syncClearerCaretHover);
  editor.onMouseUp(syncClearerCaretHover);
  editor.onDidScrollChange(syncClearerCaretHover);
  editor.onDidLayoutChange(syncClearerCaretHover);
  editor.onKeyDown(event => {
    if (event.keyCode !== monaco.KeyCode.Escape || !clearerCaretHover) return;
    clearerCaretDismissed = true;
    syncClearerCaretHover();
  });
  editor.onDidDispose(() => {
    if (clearerCaretFrame !== undefined) window.cancelAnimationFrame(clearerCaretFrame);
  });
  const graphCompileErrors = editor.createDecorationsCollection();
  let compileErrorFrame: number | undefined;
  const applyCompileErrorLines = () => {
    editorMountEl.querySelectorAll(".view-line.compile-error").forEach((line) => {
      line.classList.remove("compile-error");
    });
  };
  const syncCompileErrorLines = () => {
    if (compileErrorFrame !== undefined) window.cancelAnimationFrame(compileErrorFrame);
    compileErrorFrame = window.requestAnimationFrame(() => {
      applyCompileErrorLines();
      compileErrorFrame = window.requestAnimationFrame(() => {
        applyCompileErrorLines();
        compileErrorFrame = undefined;
      });
    });
  };
  editor.onDidScrollChange(syncCompileErrorLines);
  editor.onDidLayoutChange(syncCompileErrorLines);
  editor.onDidChangeModel(syncCompileErrorLines);

  /** Every editable file of the sketch, whether or not it is reached. */
  let allFiles: OpenFile[] = [];
  /** The subset shown as tabs: what the sketch actually compiles. */
  let files: OpenFile[] = [];
  let active: OpenFile | null = null;
  let openRequest = 0;
  let recompileTimer: number | undefined;
  let compileQueue: Promise<void> = Promise.resolve();
  let pendingCompileError: string | null = null;
  let pendingGraphCompileError: string | null = null;

  const setGraphCompileError = (error: string | null) => {
    pendingGraphCompileError = error;
    if (!active?.model || editor.getModel() !== active.model) return;
    const lineCount = active.model.getLineCount();
    const lines = error ? shaderErrorLines(error, active.label) : [];
    graphCompileErrors.set(lines.filter((line) => line > 0 && line <= lineCount).map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        inlineClassName: "graph-compile-error",
        lineNumberClassName: "graph-compile-error",
      },
    })));
    syncCompileErrorLines();
  };

  const setCompileError = (error: string | null) => {
    pendingCompileError = error;
    clearerHighlights.clear();
    syncClearerCaretHover();
    setClearerErrors([]);
    if (!active?.model || editor.getModel() !== active.model) return;
    if (error && !document.body.classList.contains("clearer-errors-disabled")) {
      const model = active.model;
      const hints = clearerErrors(model.getValue(), error, active.label, {
        resolveInclude: name => sketchIncludeFiles[host.activeExperimentId() ?? ""]?.[name] ?? includeFiles[`./includes/${name}`],
        implicitIncludes: ["common.frag"],
      });
      setClearerErrors(hints.map(hint => [hint.message, hint.suggestion].filter(Boolean).join("\n")));
      clearerHighlights.set(hints.flatMap(hint => [
        { ...hint, className: "clearer-error-token" },
        ...(hint.related ? [{ ...hint.related, hoverMessage: hint.hoverMessage, className: "clearer-error-related" }] : []),
      ].map(mark => {
        const start = model.getPositionAt(mark.start);
        const end = model.getPositionAt(mark.end);
        return {
          range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
          options: {
            inlineClassName: mark.className,
            hoverMessage: { value: mark.hoverMessage.replace(/[\\`*_{}\[\]()<>#+.!|~-]/g, "\\$&") },
          },
        };
      })));
    }
    const lineCount = active.model.getLineCount();
    const lines = error ? shaderErrorLines(error, active.label) : [];
    compileErrors.set(lines.filter((line) => line > 0 && line <= lineCount).map((line) => ({
      range: new monaco.Range(line, 1, line, 1),
      options: {
        isWholeLine: true,
        inlineClassName: "compile-error",
        lineNumberClassName: "compile-error",
      },
    })));
    syncCompileErrorLines();
    if (error) setStatus(shaderErrorStatus(error), "error");
  };

  /** Timestamp of the last content change, so the caret watcher can tell
   *  "you moved to a number" from "you are in the middle of typing one". */
  let lastEditAt = 0;
  /** True while the sketch settings view replaces the editor. */
  let sketchView = false;
  /** True while the capture settings view replaces the editor. */
  let captureView = false;
  /** Set by the scrubber while it keeps a literal in step with its slider:
   *  the edit should still count as a change, but recompiling would discard
   *  the preview uniform that is already rendering the result. */
  let quietEdit = false;
  /** Set when the panel is deliberately navigating (save-as opens the copy),
   *  so the unsaved-changes guard does not challenge a departure we asked for
   *  — the edits it would be warning about have just been written elsewhere. */
  let navigatingAway = false;

  const compileBtn = document.getElementById("code-compile") as HTMLButtonElement;
  const searchButton = document.getElementById("code-search-button") as HTMLButtonElement;
  const searchBar = document.getElementById("code-search") as HTMLElement;
  const searchInput = document.getElementById("code-search-input") as HTMLInputElement;
  const searchCount = document.getElementById("code-search-count") as HTMLOutputElement;
  const searchMatches = editor.createDecorationsCollection();
  let matches: Monaco.editor.FindMatch[] = [];
  let matchIndex = -1;
  const selectMatch = (direction = 0, reveal = true) => {
    if (matches.length) {
      matchIndex = (matchIndex + direction + matches.length) % matches.length;
      const range = matches[matchIndex].range;
      if (reveal) {
        editor.setSelection(range);
        editor.revealRangeInCenterIfOutsideViewport(range);
      }
    }
    searchCount.textContent = searchInput.value ? `${matches.length ? matchIndex + 1 : 0}/${matches.length}` : "";
  };
  const refreshSearch = (reveal = false) => {
    if (searchBar.hidden) return;
    const model = editor.getModel();
    matches = searchInput.value && model ? model.findMatches(searchInput.value, false, false, false, null, false) : [];
    matchIndex = matches.length ? 0 : -1;
    searchMatches.set(matches.map(match => ({ range: match.range, options: { inlineClassName: "code-search-match" } })));
    selectMatch(0, reveal);
  };
  const closeSearch = () => {
    searchBar.hidden = true;
    searchButton.setAttribute("aria-expanded", "false");
    searchMatches.clear();
    editor.focus();
  };
  const openSearch = () => {
    const selection = editor.getSelection();
    const selected = selection && editor.getModel()?.getValueInRange(selection);
    if (selected && !selected.includes("\n")) searchInput.value = selected;
    searchBar.hidden = false;
    searchButton.setAttribute("aria-expanded", "true");
    refreshSearch();
    searchInput.focus({ preventScroll: true });
    searchInput.select();
  };
  searchButton.addEventListener("click", () => searchBar.hidden ? openSearch() : closeSearch());
  searchInput.addEventListener("input", () => refreshSearch());
  searchInput.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      selectMatch(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    }
  });
  document.getElementById("code-search-close")?.addEventListener("click", closeSearch);
  editor.onDidChangeModel(() => queueMicrotask(refreshSearch));
  editor.onDidChangeModelContent(() => {
    clearerHighlights.clear();
    syncClearerCaretHover();
    setClearerErrors([]);
    queueMicrotask(refreshSearch);
  });
  editor.addAction({
    id: "shaderlibrary.search",
    label: "Search shader code",
    keybindings: [monaco.KeyMod.WinCtrl | monaco.KeyCode.KeyF, monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF],
    run: openSearch,
  });
  panel.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f" && !editorParentEl.hidden && editorParentEl.checkVisibility()) {
      event.preventDefault();
      event.stopPropagation();
      openSearch();
    } else if (event.key === "Escape" && !searchBar.hidden) {
      event.preventDefault();
      closeSearch();
    }
  });
  const resetBtn = document.getElementById("code-reset") as HTMLButtonElement;
  const saveBtn = document.getElementById("code-save") as HTMLButtonElement;
  const autoLabel = document.getElementById("code-auto") as HTMLLabelElement;
  const autoInput = document.getElementById("code-auto-input") as HTMLInputElement;
  const showOthersLabel = document.getElementById("code-show-others") as HTMLLabelElement;
  const showOthersInput = document.getElementById("code-show-others-input") as HTMLInputElement;

  // Auto-compile is on by default — the shader following along as you type is
  // the point — but a heavy sketch can make every keystroke stutter, so it's
  // switchable and the choice persists.
  let autoCompile = localStorage.getItem("code_auto_compile") !== "0";
  autoInput.checked = autoCompile;
  autoLabel.classList.toggle("on", autoCompile);
  autoInput.addEventListener("change", () => {
    autoCompile = autoInput.checked;
    autoLabel.classList.toggle("on", autoCompile);
    localStorage.setItem("code_auto_compile", autoCompile ? "1" : "0");
    syncActions();
    // Turning it back on should catch up rather than wait for a keystroke.
    if (autoCompile && active?.pending) void compileNow(active);
  });

  showOthersLabel.hidden = !host.isAdmin() || !host.collaborative();
  let showOthers = localStorage.getItem("code_show_others") !== "0";
  showOthersInput.checked = showOthers;
  showOthersLabel.classList.toggle("on", showOthers);
  const syncRemoteVisibility = () => {
    editorMountEl.classList.toggle("hide-remote-users", host.isAdmin() && host.collaborative() && !showOthers);
  };
  syncRemoteVisibility();
  showOthersInput.addEventListener("change", () => {
    showOthers = showOthersInput.checked;
    localStorage.setItem("code_show_others", showOthers ? "1" : "0");
    showOthersLabel.classList.toggle("on", showOthers);
    syncRemoteVisibility();
  });

  // Editor font size. The panel is narrow, so being able to trade legibility
  // against how much fits on a line is worth a control; the choice persists.
  const fontDecBtn = document.getElementById("code-font-dec") as HTMLButtonElement;
  const fontIncBtn = document.getElementById("code-font-inc") as HTMLButtonElement;
  let fontSize = initialFontSize();
  const applyFontSize = (next: number) => {
    fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, next));
    editor.updateOptions({ fontSize });
    localStorage.setItem(FONT_SIZE_KEY, String(fontSize));
    fontDecBtn.disabled = fontSize <= FONT_SIZE_MIN;
    fontIncBtn.disabled = fontSize >= FONT_SIZE_MAX;
    fontDecBtn.title = `Smaller editor font (${fontSize}px)`;
    fontIncBtn.title = `Larger editor font (${fontSize}px)`;
  };
  applyFontSize(fontSize);
  fontDecBtn.addEventListener("click", () => applyFontSize(fontSize - 1));
  fontIncBtn.addEventListener("click", () => applyFontSize(fontSize + 1));

  // Click a number to scrub it. Promotion rewrites the buffer, so it routes
  // through the same compile path as typing rather than touching the canvas
  // directly — the tweak group remains the only thing that drives uniforms.
  const scrubber = new ScrubberWidget({
    monaco,
    editor,
    setUniform: host.setUniform,
    uniformInfo: host.uniformInfo,
    resolvedSource: host.resolvedSource,
    canvasUniform: host.canvasUniform,
    // Compiles a source the buffer never sees — how the scrubber's temporary
    // uniform drives the shader without dirtying your file.
    compileSource: (source, signal) => {
      const file = active;
      if (!file || signal.aborted) return Promise.resolve(false);
      let ready = false;
      compileQueue = compileQueue
        .catch(() => {})
        .then(async () => {
          if (signal.aborted || active !== file || file.model?.isDisposed()) return;
          ready = await host.applyEdit(file.path, source) === null;
        });
      return compileQueue.then(() => ready);
    },
    setQuiet: (q) => {
      quietEdit = q;
    },
    recompile: () => {
      if (active) void compileNow(active);
    },
    remoteChangeActive: host.isApplyingRemoteChange,
  });
  let localEditorInput = false;
  let localEditorInputTimer: number | undefined;
  // The caret is the trigger, not the click. Clicking is only one way to put
  // the caret on a number — arrow keys and Find are others — and a click that
  // lands a pixel off the token used to do nothing at all.
  const considerCaret = (
    ignoreTypingQuiet = false,
    position?: Monaco.Position,
  ) => {
    if (active?.kind === "include") return scrubber.hide();
    // y-monaco restores this user's selection after a remote transaction.
    // That restoration is not a local navigation intent and must not dismiss
    // an interaction anchored to source that still exists.
    if (scrubber.isOpen() && host.isApplyingRemoteChange()) return;
    // A range selection means you are working with the text, not sitting on one
    // number: the popup would cover what you just selected, and it is anyone's
    // guess which of the selected literals it would claim to be scrubbing.
    // Checked ahead of the typing guard so selecting always closes it.
    const sel = editor.getSelection();
    if (sel && !sel.isEmpty()) return scrubber.hide();
    // Typing moves the caret constantly; opening a popup mid-word would fight
    // whatever you are writing.
    if (!ignoreTypingQuiet && Date.now() - lastEditAt < TYPING_QUIET_MS) return;
    const pos = position ?? editor.getPosition();
    if (pos) scrubber.onCaret(pos);
    else scrubber.hide();
  };
  // Selection rather than position: a drag that only grows the selection past
  // an anchor the caret already sits on still has to close the popup, and every
  // plain caret move is a selection change too.
  editor.onDidChangeCursorSelection(() => considerCaret());
  editor.onMouseDown((event) => {
    // The caret moves after mousedown, so look once it has landed.
    window.setTimeout(() => {
      if (
        event.target.type !== monaco.editor.MouseTargetType.CONTENT_TEXT ||
        !event.target.position
      ) {
        scrubber.hide();
        return;
      }
      considerCaret(true, event.target.position);
    }, 0);
  });
  // Escape closes the scrubber and puts the value back. Handled here rather
  // than as an action with an Escape keybinding, which would swallow the key
  // for everything else the editor uses it for — leaving Find, dismissing a
  // suggestion — whenever no popup happened to be open.
  editor.onKeyDown((e) => {
    localEditorInput = true;
    window.clearTimeout(localEditorInputTimer);
    localEditorInputTimer = window.setTimeout(() => {
      localEditorInput = false;
      localEditorInputTimer = undefined;
    }, 0);
    if (e.keyCode !== monaco.KeyCode.Escape || !scrubber.isOpen()) return;
    e.preventDefault();
    e.stopPropagation();
    scrubber.cancel();
  });

  // Reset: throw the buffer away and take what is on disk.
  resetBtn.addEventListener("click", () => {
    if (!active) return;
    if (active.dirty && !window.confirm("Discard unsaved changes?")) return;
    void resetFile(active);
  });

  const setStatus = (text: string, kind: "" | "ok" | "error" = "") => {
    statusEl.textContent = text;
    statusEl.className = kind;
  };

  const loaderFor = (path: string) => {
    if (Object.hasOwn(coreIncludeSources, path)) return async () => coreIncludeSources[path];
    for (const project of host.projects) {
      const loader = project.sourceLoaders[path];
      if (loader) return loader;
    }
    return undefined;
  };

  /** Source text for the reachability scan. An open buffer counts before disk
   *  — the tab strip should follow the `#include` you just typed — and a file
   *  read only for the scan is cached, so a rescan costs nothing until a new
   *  name appears. Cleared on refresh, when the sketch changes underneath it. */
  const scanCache = new Map<string, string>();
  const scanText = async (path: string): Promise<string> => {
    const file = allFiles.find((f) => f.path === path);
    if (file?.model) return file.model.getValue();
    const cached = scanCache.get(path);
    if (cached !== undefined) return cached;
    const text = await readSource(path, loaderFor(path));
    scanCache.set(path, text);
    return text;
  };

  const syncVisibleFiles = async () => {
    const reached = await reachableFiles(allFiles, scanText);
    files = allFiles.filter((f) => reached.has(f.path));
  };

  const canSaveOriginal = () => {
    const metadata = host.onlineMetadata();
    return !host.publicViewer() && (!metadata || metadata.editable && !metadata.historical);
  };

  /** Save and reset only mean something when the buffer differs from disk. */
  const syncActions = () => {
    const dirty = !!active?.dirty;
    const pending = !!active?.pending;
    compileBtn.disabled = !pending;
    compileBtn.classList.toggle("pending", pending);
    compileBtn.title = compileBtn.disabled
      ? "No changes to compile"
      : "Recompile now (Cmd/Ctrl+Enter)";
    saveBtn.disabled = !dirty || !canSaveOriginal();
    resetBtn.disabled = !dirty;
    saveBtn.title = !canSaveOriginal() ? "Fork this shader to save changes" : dirty ? "Save code" : "No changes to save";
    resetBtn.title = dirty
      ? "Discard edits and reload this file from disk"
      : "No changes to discard";
  };

  const syncSketchActions = () => {
    const saveSketchTab = document.getElementById("code-save-sketch") as HTMLButtonElement | null;
    const revertSketchTab = document.getElementById("code-revert-sketch") as HTMLButtonElement | null;
    const dirty = hasUnsavedChanges();
    const saveSketchIcon = saveSketchTab?.querySelector<HTMLElement>(".icon-label");
    saveSketchTab?.classList.toggle("dirty", dirty);
    revertSketchTab?.classList.toggle("dirty", dirty);
    if (saveSketchTab) {
      saveSketchTab.disabled = sketchSaving || !dirty || !canSaveOriginal();
      saveSketchTab.title = !canSaveOriginal()
        ? "Fork this shader to save changes"
        : sketchSaving
        ? "Saving shader files, variations, and sketch settings"
        : dirty
          ? "Save shader files, variations, and sketch settings"
          : "No changes to save";
    }
    saveSketchIcon?.setAttribute(
      "data-icon",
      dirty ? "symbol zap" : "symbol check tick checkmark punctuation correct grade",
    );
    if (revertSketchTab) {
      revertSketchTab.disabled = sketchSaving || !dirty;
      revertSketchTab.title = dirty ? "Discard all unsaved changes" : "No changes to revert";
    }
  };

  const includeTarget = () => {
    const metadata = host.onlineMetadata();
    return host.includeSpace() && metadata?.editable && !metadata.historical && !host.publicViewer()
      ? allFiles.find(file => file.kind === "sketch" && file.label === "shader.frag")
      : undefined;
  };

  const renderTabs = () => {
    if (addInclude) addInclude.disabled = !includePicker || !includeTarget();
    syncActions();
    showOthersLabel.hidden = !host.isAdmin() || !host.collaborative();
    syncRemoteVisibility();
    const saveSketchTab = document.getElementById("code-save-sketch");
    const revertSketchTab = document.getElementById("code-revert-sketch") as HTMLButtonElement | null;
    const moreButton = document.getElementById("code-more");
    const moreMenu = document.getElementById("code-more-menu");
    const forkMenuButton = document.getElementById("code-fork-menu") as HTMLButtonElement | null;
    const saveAsButton = document.getElementById("code-save-as") as HTMLButtonElement | null;
    const captureButton = document.getElementById("code-capture");
    const popOutButton = document.getElementById("code-pop-out");
    const revisionsButton = document.getElementById("code-revisions");
    const exportButton = document.getElementById("code-export");
    tabsEl.replaceChildren();
    const headerTopRow = document.getElementById("code-settings-row") as HTMLElement;
    const headerBottomRow = document.getElementById("code-editor-row") as HTMLElement;
    headerTopRow.hidden = false;
    headerBottomRow.hidden = !sketchView && !captureView;

    // Not a view at all: it opens the app's menu sidebar, the same thing the
    // canvas's menu button does. It leads the strip because it is the way out
    // of the panel rather than something within it.
    const codeTab = document.getElementById("code-editor-button") as HTMLButtonElement;
    codeTab.className = "code-tab";
    codeTab.classList.add("code-tab-edit");
    codeTab.textContent = "back to editor";
    codeTab.title = "Open the code editor";
    codeTab.hidden = !sketchView && !captureView;
    if (sketchView || captureView) codeTab.classList.add("active");
    codeTab.onclick = () => {
      const file = active ?? files[0];
      if (file) void openFile(file);
    };

    // The sketch tab is a view, not a file — it edits sketchParams and the
    // sketch's timelines rather than a buffer.
    const sketchTab = document.getElementById("code-sketch") as HTMLButtonElement;
    sketchTab.className = "code-tab";
    document.getElementById("code-sketch-label")!.textContent = "settings";
    sketchTab.title = document.body.classList.contains("timelines-disabled")
      ? "Sketch settings: parameters"
      : "Sketch settings: parameters and timelines";
    if (sketchView) sketchTab.classList.add("active");
    sketchTab.onclick = () => {
      if (sketchView) {
        const file = active ?? files[0];
        if (file) void openFile(file);
        return;
      }
      openSketchView();
    };

    const forkTab = document.getElementById("code-fork") as HTMLButtonElement;
    const restoreRevision = document.getElementById("code-restore-revision") as HTMLButtonElement;
    const backSaved = document.getElementById("code-back-saved") as HTMLButtonElement;
    const currentMetadata = host.onlineMetadata();
    const canManageSettings = !currentMetadata?.collaborative || currentMetadata.manageable;
    const publicViewer = host.publicViewer();
    sketchTab.hidden = publicViewer || !canManageSettings;
    forkTab.hidden = !currentMetadata || currentMetadata.transient || currentMetadata.editable && !currentMetadata.historical;
    forkTab.textContent = currentMetadata?.historical ? "fork this version" : "fork this shader";
    forkTab.onclick = () => void host.forkSketch({ ...pendingMetadata });
    restoreRevision.hidden = !currentMetadata?.historical || !currentMetadata.manageable;
    restoreRevision.onclick = () => void host.restoreRevision();
    backSaved.hidden = !currentMetadata?.historical;
    backSaved.onclick = () => void host.openSavedSketch();

    if (saveSketchTab) {
      saveSketchTab.hidden = !canManageSettings || !canSaveOriginal();
      saveSketchTab.onclick = () => void saveSketch();
    }
    if (revertSketchTab) {
      revertSketchTab.onclick = () => void revertAll();
    }
    syncSketchActions();
    if (moreButton && moreMenu && forkMenuButton && saveAsButton && captureButton && popOutButton && revisionsButton && exportButton) {
      const visitorViewingOtherWork = currentMetadata?.isVisitor && !currentMetadata.owned;
      exportButton.hidden = !currentMetadata?.owned && (!host.isAdmin() || !!visitorViewingOtherWork);
      captureButton.hidden = !!visitorViewingOtherWork;
      moreButton.hidden = publicViewer;
      if (publicViewer) moreMenu.hidden = true;
      forkMenuButton.hidden = publicViewer;
      forkMenuButton.disabled = !!currentMetadata?.transient;
      saveAsButton.disabled = !!currentMetadata?.transient;
      moreButton.onclick = (event) => {
        event.stopPropagation();
        moreMenu.hidden = !moreMenu.hidden;
      };
      forkMenuButton.onclick = () => {
        moreMenu.hidden = true;
        host.forkSketch({ ...pendingMetadata });
      };
      saveAsButton.onclick = () => {
        moreMenu.hidden = true;
        void saveAs();
      };
      captureButton.onclick = () => {
        moreMenu.hidden = true;
        openCaptureView();
      };
      popOutButton.onclick = () => {
        moreMenu.hidden = true;
        host.capture.openKiosk();
      };
      revisionsButton.onclick = () => {
        moreMenu.hidden = true;
        host.openRevisions();
      };
      exportButton.onclick = () => {
        moreMenu.hidden = true;
        host.exportSketch();
      };
    }

    for (const file of files) {
      const btn = document.createElement("button");
      btn.className = "code-tab";
      btn.textContent = file.label;
      btn.title = file.path;
      if (file.kind === "include" || host.publicViewer()) btn.classList.add("read-only");
      if (file === active && !sketchView) btn.classList.add("active");
      if (file.dirty) btn.classList.add("dirty");
      btn.addEventListener("click", () => void openFile(file));
      tabsEl.appendChild(btn);
    }
    syncActions();
  };

  const openFile = async (file: OpenFile) => {
    const request = ++openRequest;
    const current = () => request === openRequest && allFiles.includes(file);
    if (!file.model) {
      const onDisk = await readSource(file.path, loaderFor(file.path));
      if (!current()) return;
      // A draft from before a reload wins over the file, so a refresh never
      // silently throws away what you were writing.
      const metadata = host.onlineMetadata();
      if (metadata) writeDraft(file.path, null);
      const draft = metadata
        ? metadata.historical || metadata.collaborative ? undefined : host.runtimeDraftSource(file.path) ?? undefined
        : readDrafts()[file.path];
      const text = draft ?? onDisk;
      file.diskText = onDisk;
      file.dirty = draft !== undefined && draft !== onDisk;
      file.model = monaco.editor.createModel(
        text,
        GLSL_LANGUAGE_ID,
        monaco.Uri.parse(`shaderlibrary:///${file.path}`),
      );
      host.sourceChanged(file.path, text);
      file.model.onDidChangeContent((event) => {
        const value = file.model!.getValue();
        host.sourceChanged(file.path, value);
        if (host.collaborative() && file.kind === "sketch") {
          file.diskText = value;
          file.dirty = false;
          writeDraft(file.path, null);
        } else {
          file.dirty = value !== file.diskText;
          writeDraft(file.path, metadata ? null : file.dirty ? value : null);
        }
        lastEditAt = Date.now();
        renderTabs();
        // An open scrubber follows the number being typed. The caret watcher
        // cannot do this: it deliberately stands down while you type, which is
        // exactly when the value in the buffer is changing. It also takes over
        // the recompile while a preview is up, because compiling the buffer
        // there would retire the uniform the popup is driving.
        const scrubbing = scrubber.onBufferChanged(
          event,
          host.isApplyingRemoteChange() ||
            (host.collaborative() && scrubber.isOpen() && !localEditorInput),
        );
        if (!quietEdit && !scrubbing) scheduleRecompile(file);
      });
      if (host.collaborative() && file.kind === "sketch") {
        if (file.model.isDisposed()) return;
        await host.bindCollaborativeModel(file.model, editor);
        if (!current() || file.model.isDisposed()) return;
      }
      // A restored draft hasn't been compiled into the running shader yet.
      if (file.dirty) scheduleRecompile(file);
    }
    if (!current()) return;
    scrubber.hide();
    if (captureView) {
      host.capture.setSketchAspect(host.sketchAspect());
      closeCaptureView();
    }
    sketchView = false;
    captureView = false;
    sketchEl.hidden = true;
    captureEl.hidden = true;
    editorParentEl.hidden = false;
    active = file;
    const metadata = host.onlineMetadata();
    const visitorViewingOtherWork = metadata?.isVisitor && !metadata.owned;
    editor.updateOptions({ readOnly: file.kind === "include" || host.publicViewer() || !!visitorViewingOtherWork });
    editor.setModel(file.model);
    renderTabs();
    const name = metadata?.title ?? host.sketchParams()?.name ?? host.activeExperimentId() ?? file.label;
    setStatus(!canSaveOriginal() && !host.publicViewer() && !visitorViewingOtherWork ? "Edits are local. Fork this shader to save them." : metadata?.historical ? `viewing historical revision of ${String(name)}` : "");
    if (pendingCompileError) setCompileError(pendingCompileError);
    setGraphCompileError(pendingGraphCompileError);
  };

  const compileNow = (file: OpenFile): Promise<void> => {
    scrubber.cancelPendingPreview();
    window.clearTimeout(recompileTimer);
    const content = file.model?.getValue() ?? "";
    compileQueue = compileQueue
      .catch(() => {})
      .then(async () => {
        const error = await host.applyEdit(file.path, content);
        if (file.model && !file.model.isDisposed() && file.model.getValue() === content) {
          file.pending = false;
        }
        if (error === undefined) {
          syncActions();
          return;
        }
        let autosaved = false;
        if (!error && host.runtimeSketchIndexSource()) {
          autosaved = await host.autosaveRuntimeSketch(
            await liveSketchFiles(host.activeExperimentId() ?? ""),
          );
        }
        if (error) setStatus(shaderErrorStatus(error), "error");
        else setStatus(`compiled`, "ok");
        await syncVisibleFiles();
        renderTabs();
        if (autosaved) setStatus("draft autosaved locally", "ok");
      });
    return compileQueue;
  };

  const scheduleRecompile = (file: OpenFile) => {
    file.pending = true;
    syncActions();
    if (!autoCompile) {
      if (file.model && host.applyPointCoordinates(file.path, file.model.getValue())) {
        file.pending = false;
        setStatus("");
        syncActions();
        return;
      }
      // Manual mode: mark that the running shader is behind the buffer, and
      // leave it to you to decide when to interrupt it.
      setStatus(`edited, press compile`);
      return;
    }
    window.clearTimeout(recompileTimer);
    recompileTimer = window.setTimeout(
      () => void compileNow(file),
      RECOMPILE_DELAY_MS,
    );
  };

  const markFilesSaved = (savedFiles: OpenFile[]) => {
    for (const file of savedFiles) {
      file.diskText = file.model?.getValue() ?? file.diskText;
      file.dirty = false;
      writeDraft(file.path, null);
    }
    renderTabs();
  };

  const save = async (file: OpenFile): Promise<boolean> => {
    if (!canSaveOriginal()) {
      setStatus("Fork this shader to save changes.", "error");
      return false;
    }
    const content = file.model?.getValue() ?? "";
    try {
      if (host.runtimeSketchIndexSource()) {
        const saved = await host.saveRuntimeSketch(await liveSketchFiles(host.activeExperimentId() ?? ""));
        if (saved) {
          markFilesSaved(allFiles.filter((current) => current.kind === "sketch"));
        }
        return saved;
      }
      const res = await fetch("/api/save-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: file.path, content }),
      });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: res.statusText }));
        setStatus(`save failed: ${error}`, "error");
        return false;
      }
      markFilesSaved([file]);
      setStatus(`saved ${file.path}`, "ok");
      return true;
    } catch (err) {
      // No dev server: an editing session on a deployed build is preview-only.
      setStatus(
        `save unavailable (no dev server): ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
      return false;
    }
  };

  /** Discard the buffer and reload from disk. */
  const resetFile = async (file: OpenFile) => {
    const text = await readSource(file.path, loaderFor(file.path));
    file.diskText = text;
    writeDraft(file.path, null);
    scrubber.hide();
    // setValue rather than a ranged edit: reset is meant to be a clean break,
    // and this keeps it a single undo step.
    file.model?.setValue(text);
    file.dirty = false;
    renderTabs();
    await compileNow(file);
    setStatus(`reset ${file.path} to disk`, "ok");
  };

  async function revertAll(): Promise<void> {
    if (!allFiles.some((file) => file.dirty) && !host.hasUnsavedTweaks() && !sketchDirty()) return;
    if (!window.confirm("Discard all unsaved changes?")) return;
    for (const file of allFiles) writeDraft(file.path, null);
    const id = host.activeExperimentId();
    if (id) {
      localStorage.removeItem(`${site.slug}_draft_${id}`);
      localStorage.removeItem(`${site.slug}_emergency_${id}`);
    }
    quietEdit = true;
    try {
      await host.restoreSavedSketch();
      for (const file of allFiles) {
        const text = await readSource(file.path, loaderFor(file.path));
        file.diskText = text;
        file.model?.setValue(text);
        file.dirty = false;
      }
    } finally {
      quietEdit = false;
    }
    host.revertUnsavedTweaks();
    pendingParams = {};
    pendingMetadata = {};
    host.restoreSketchSnapshot(savedSketch);
    host.restoreScreenshot();
    savedScreenshotRevision = host.screenshotRevision();
    renderTabs();
    setStatus("reverted all unsaved changes", "ok");
  }

  // addAction rather than addCommand: it registers a real editor action, which
  // binds the keystroke reliably and shows up in the command palette.
  editor.addAction({
    id: "shaderlibrary.save",
    label: "Save shader",
    run: () => {
      const saveButton = document.getElementById("code-save-sketch") as HTMLButtonElement;
      if (!saveButton.hidden && !saveButton.disabled) saveButton.click();
    },
  });

  saveBtn.addEventListener("click", () => {
    if (active) void save(active);
  });
  compileBtn.addEventListener("click", () => {
    if (active) void compileNow(active);
  });
  // Monaco's own comment action lives in a contrib module that editor.api.js
  // does not pull in — which is the point of importing the API rather than the
  // full bundle, but it also means Ctrl+/ reached nothing at all. Ours is a few
  // lines and binds the key that was actually asked for: Ctrl+/ on a Mac is
  // WinCtrl, and CtrlCmd covers Cmd+/ here and Ctrl+/ everywhere else.
  editor.addAction({
    id: "shaderlibrary.toggleLineComment",
    label: "Toggle line comment",
    keybindings: [
      monaco.KeyMod.WinCtrl | monaco.KeyCode.Slash,
      monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash,
    ],
    run: (ed) => toggleLineComment(monaco, ed),
  });

  editor.addAction({
    id: "shaderlibrary.compile",
    label: "Recompile the shader from the buffer",
    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
    run: () => {
      if (active) void compileNow(active);
    },
  });

  // Sketch settings view

  sketchEl.hidden = true;

  // Capture

  captureEl.hidden = true;

  let captureSettingsSketchId: string | null = null;
  let settings: CaptureSettings = { ...DEFAULT_SETTINGS };
  let captureAspect = 16 / 9;
  let captureCanvasWidth = 1920;
  const currentPlan = () => capturePlan(settings, captureAspect, host.sketchAspect());
  let advancedOpen = false;
  let presetSelection: string | null = null;
  const captureDefaults = (): CaptureSettings => ({
    ...DEFAULT_SETTINGS,
    width: DEFAULT_SETTINGS.width,
    height: Math.round(DEFAULT_SETTINGS.width / (host.sketchAspect() ?? captureAspect) / 2) * 2,
  });
  let autoLength = true;
  let recording: { cancelled: boolean } | null = null;
  let gifEstimateId = 0;
  /** Preview playback state, mirrored here so a re-render restores the button
   *  and slider as they were. The clock itself lives in Main (see setPreview). */
  let previewPlaying = true;
  let previewTime = 0;
  /** True between pointerdown and pointerup on the scrub. The per-frame tick
   *  must not write `value` back while a drag owns it, or the thumb fights the
   *  pointer. */
  let scrubbing = false;
  // On window rather than the slider, so a drag released off the thumb still
  // ends; registered once here rather than per render, which would pile up a
  // listener on every settings change.
  window.addEventListener("pointerup", () => (scrubbing = false));

  const openCaptureView = () => {
    const metadata = host.onlineMetadata();
    if (metadata?.isVisitor && !metadata.owned) return;
    const sketchId = host.activeExperimentId();
    if (!captureView) {
      previewPlaying = true;
      captureAspect = host.capture.canvasAspect();
      captureCanvasWidth = host.capture.canvasWidth();
    }
    if (sketchId !== captureSettingsSketchId) {
      captureSettingsSketchId = sketchId;
      settings = loadSettings(sketchId, captureDefaults());
      settings.fullRes = true;
      autoLength = true;
      previewPlaying = true;
      previewTime = 0;
      presetSelection = null;
    }
    scrubber.hide();
    captureView = true;
    sketchView = false;
    sketchEl.hidden = true;
    editorParentEl.hidden = true;
    captureEl.hidden = false;
    renderTabs();
    // The preview clock is this tab's, so it is taken here and given back in
    // closeCaptureView — outside the tab u_time is the ordinary path.
    host.capture.setPreview({
      length: settings.length,
      time: previewTime,
      fps: settings.fps,
      playing: previewPlaying,
    });
    renderCaptureView();
    // Framing is part of the settings, so entering the tab shows the sketch at
    // the capture aspect straight away rather than after a first record.
    const plan = currentPlan();
    const out = plan.size;
    host.capture.setSize(out, cropViewport(plan.settings, out));
    setStatus(`capture ${out.width}×${out.height}`);
  };

  /** Hand the clock back and stop listening. Called from every path that leaves
   *  the capture tab, so no route out can leave u_time parked on the scrub. */
  const closeCaptureView = () => {
    host.capture.onPreviewTick(null);
    host.capture.setPreview(null);
  };

  const updateCaptureSize = (showStatus = true) => {
    if (!captureView || recording) return;
    const previous = currentPlan().size;
    captureAspect = host.capture.canvasAspect();
    const plan = currentPlan();
    host.capture.setSize(plan.size, cropViewport(plan.settings, plan.size));
    if (plan.size.width !== previous.width || plan.size.height !== previous.height) renderCaptureView();
    if (showStatus) setStatus(`capture ${plan.size.width}×${plan.size.height}`);
  };

  window.addEventListener("resize", () => {
    updateCaptureSize();
  });

  const captureCanvas = document.getElementById("canvas-parent");
  if (captureCanvas) {
    new ResizeObserver(() => updateCaptureSize()).observe(captureCanvas);
  }

  const renderCaptureView = () => {
    captureEl.replaceChildren();

    const section = (title: string, parent: HTMLElement = captureEl) => {
      const h = document.createElement("div");
      h.className = "code-sketch-head";
      h.textContent = title;
      parent.appendChild(h);
    };
    const row = (label: string, control: HTMLElement, parent: HTMLElement = captureEl) => {
      const r = document.createElement("label");
      r.className = "code-sketch-row";
      const l = document.createElement("span");
      l.className = "code-sketch-label";
      l.textContent = label;
      r.append(l, control);
      parent.appendChild(r);
      return r;
    };
    const pairedRow = (label: string, left: HTMLElement, right: HTMLElement) => {
      const r = document.createElement("div");
      r.className = "code-sketch-row";
      const l = document.createElement("span");
      l.className = "code-sketch-label";
      l.textContent = label;
      left.classList.add("code-capture-paired-field");
      right.classList.add("code-capture-paired-field");
      r.append(l, left, right);
      captureEl.appendChild(r);
      return r;
    };

    const resetRow = document.createElement("div");
    resetRow.className = "code-sketch-row";
    const reset = document.createElement("button");
    reset.className = "code-sketch-add";
    reset.textContent = "reset to defaults";
    reset.addEventListener("click", () => {
      settings = captureDefaults();
      autoLength = true;
      previewPlaying = true;
      previewTime = 0;
      host.capture.setPreview({ time: 0, playing: true });
      apply("");
    });
    resetRow.appendChild(reset);
    captureEl.appendChild(resetRow);

    const allPresets = (): CapturePreset[] => [...BUILTIN_PRESETS, ...loadPresets(captureSettingsSketchId)];
    const presetSel = document.createElement("select");
    presetSel.className = "code-sketch-input";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = "None";
    presetSel.appendChild(none);
    for (const p of allPresets()) {
      const o = document.createElement("option");
      o.value = p.name;
      o.textContent = p.name;
      presetSel.appendChild(o);
    }
    const defaults = captureDefaults();
    const defaultsSelected = settings.width === defaults.width
      && (!settings.overrideAspect || settings.height === defaults.height)
      && settings.crop === defaults.crop
      && settings.cropCustomized === defaults.cropCustomized
      && settings.overrideAspect === defaults.overrideAspect;
    if (presetSelection === null && !defaultsSelected) {
      const custom = document.createElement("option");
      custom.value = "__custom__";
      custom.textContent = "custom";
      custom.selected = true;
      presetSel.appendChild(custom);
    } else {
      presetSel.value = presetSelection ?? "";
    }
    presetSel.addEventListener("change", () => {
      if (!presetSel.value) {
        settings = {
          ...settings,
          width: defaults.width,
          height: defaults.height,
          crop: defaults.crop,
          cropCustomized: defaults.cropCustomized,
          overrideAspect: defaults.overrideAspect,
        };
        apply("");
        return;
      }
      const found = allPresets().find((p) => p.name === presetSel.value);
      if (!found) return;
      const { width, height, overrideAspect } = found.settings;
      settings = {
        ...settings,
        width: width ?? settings.width,
        height: height ?? settings.height,
        crop: found.settings.crop ?? settings.crop,
        cropCustomized: found.settings.crop === undefined ? settings.cropCustomized : true,
        overrideAspect: overrideAspect ?? settings.overrideAspect,
      };
      apply(found.name);
    });
    row("preset", presetSel);

    const userPresets = loadPresets(captureSettingsSketchId);
    if (userPresets.length) {
      const saveRow = document.createElement("div");
      saveRow.className = "code-sketch-row";
      const del = document.createElement("button");
      del.className = "code-sketch-del";
      del.textContent = "delete";
      del.title = "Delete the selected preset (built-in ones cannot be deleted)";
      del.addEventListener("click", () => {
        const name = presetSel.value;
        if (!name || BUILTIN_PRESETS.some((p) => p.name === name)) {
          setStatus("select one of your own presets to delete", "error");
          return;
        }
        savePresets(captureSettingsSketchId, loadPresets(captureSettingsSketchId).filter((p) => p.name !== name));
        presetSelection = null;
        renderCaptureView();
        setStatus(`deleted preset "${name}"`, "ok");
      });
      saveRow.appendChild(del);
      captureEl.appendChild(saveRow);
    }

    section("output");

    const resolution = document.createElement("input");
    resolution.className = "code-sketch-input";
    resolution.type = "number";
    resolution.min = "2";
    resolution.step = "1";
    resolution.value = String(settings.width);
    resolution.title = "Output width in pixels";

    const res = document.createElement("select");
    res.className = "code-sketch-input";
    res.title = "Choose a resolution preset";
    const canvasWidth = document.createElement("option");
    canvasWidth.value = String(captureCanvasWidth);
    canvasWidth.textContent = `canvas width (${captureCanvasWidth}px)`;
    res.appendChild(canvasWidth);
    for (const width of RESOLUTION_WIDTHS) {
      if (width === captureCanvasWidth) continue;
      const option = document.createElement("option");
      option.value = String(width);
      option.textContent = `${width}px`;
      res.appendChild(option);
    }
    if (![captureCanvasWidth, ...RESOLUTION_WIDTHS].includes(settings.width)) {
      const custom = document.createElement("option");
      custom.value = String(settings.width);
      custom.textContent = `${settings.width}px`;
      res.appendChild(custom);
    }
    res.value = String(settings.width);
    const setResolution = (width: number) => {
      const ratio = settings.overrideAspect ? settings.width / settings.height : currentPlan().size.width / currentPlan().size.height;
      settings.width = Math.max(2, Math.round(width));
      settings.height = Math.round(settings.width / ratio / 2) * 2;
      resolution.value = String(settings.width);
      apply(null);
    };
    resolution.addEventListener("change", () => {
      const width = parseInt(resolution.value, 10);
      setResolution(Number.isFinite(width) ? width : settings.width);
    });
    res.addEventListener("change", () => {
      if (!res.value) return;
      setResolution(Number(res.value));
    });
    pairedRow("resolution", resolution, res);

    const fps = document.createElement("input");
    fps.className = "code-sketch-input";
    fps.type = "number";
    fps.min = "1";
    fps.step = "1";
    fps.value = String(settings.fps);
    fps.title = "Output frame rate in frames per second";

    const fpsPreset = document.createElement("select");
    fpsPreset.className = "code-sketch-input";
    fpsPreset.title = "Choose a frame-rate preset";
    const frameRates = [12, 15, 24, 30, 60];
    for (const f of frameRates) {
      const o = document.createElement("option");
      o.value = String(f);
      o.textContent = `${f} fps`;
      fpsPreset.appendChild(o);
    }
    if (!frameRates.includes(settings.fps)) {
      const custom = document.createElement("option");
      custom.value = String(settings.fps);
      custom.textContent = `${settings.fps} fps`;
      fpsPreset.appendChild(custom);
    }
    fpsPreset.value = String(settings.fps);
    const setFrameRate = (value: number) => {
      settings.fps = Math.max(1, Math.round(value));
      fps.value = String(settings.fps);
      apply();
    };
    fps.addEventListener("change", () => {
      const value = parseInt(fps.value, 10);
      setFrameRate(Number.isFinite(value) ? value : settings.fps);
    });
    fpsPreset.addEventListener("change", () => {
      if (!fpsPreset.value) return;
      setFrameRate(Number(fpsPreset.value));
    });
    pairedRow("frame rate", fps, fpsPreset);

    const isStill = false;
    const timelinesEnabled = !document.body.classList.contains("timelines-disabled");
    const fromTimelines = timelinesEnabled ? host.capture.autoLength() : null;
    if (!timelinesEnabled) autoLength = false;
    if (autoLength && fromTimelines) settings.length = fromTimelines;

    const length = document.createElement("input");
    length.className = "code-sketch-input";
    length.type = "number";
    length.min = "0.1";
    length.step = "any";
    length.value = settings.length.toFixed(3);
    length.disabled = isStill || (autoLength && !!fromTimelines);
    length.addEventListener("change", () => {
      settings.length = Math.max(0.1, parseFloat(length.value) || 3);
      length.value = settings.length.toFixed(3);
      autoLength = false;
      apply();
    });

    const preset = document.createElement("select");
    preset.className = "code-sketch-input";
    const customLen = document.createElement("option");
    customLen.value = "";
    customLen.textContent = `${settings.length.toFixed(3)}s`;
    preset.appendChild(customLen);
    for (const p of LENGTH_PRESETS) {
      const o = document.createElement("option");
      o.value = String(p.seconds);
      o.textContent = p.label;
      if (Math.abs(p.seconds - settings.length) < 1e-3) o.selected = true;
      preset.appendChild(o);
    }
    const sketchDuration = document.createElement("option");
    sketchDuration.value = "sketch-duration";
    sketchDuration.textContent = "Sketch Duration";
    preset.appendChild(sketchDuration);
    preset.disabled = isStill;
    preset.title =
      "Multiples of \u03c0 loop seamlessly for anything driven by sin/cos of u_time";
    preset.addEventListener("change", () => {
      if (!preset.value) return;
      autoLength = false;
      settings.length = preset.value === "sketch-duration" ? host.playbackSettings().duration : parseFloat(preset.value);
      apply();
    });
    pairedRow("seconds", length, preset);

    if (timelinesEnabled) {
      const auto = document.createElement("input");
      auto.type = "checkbox";
      auto.checked = autoLength;
      auto.addEventListener("change", () => {
        autoLength = auto.checked;
        apply();
      });
      const autoRow = row("from timelines", auto);
      autoRow.classList.add("code-capture-timeline-row");
      autoRow.title = fromTimelines
        ? `Longest active timeline: ${fromTimelines.toFixed(3)}s`
        : "No active timeline to take a length from";
    }

      const override = document.createElement("input");
      override.type = "checkbox";
      override.checked = settings.overrideAspect;
      override.title =
        "Choose the aspect here rather than taking it from the sketch";
      override.addEventListener("change", () => {
        settings.overrideAspect = override.checked;
        apply(null);
      });
      row("override aspect", override);

      const plan = currentPlan();
      const out = plan.size;

      const aspect = document.createElement("select");
      aspect.className = "code-sketch-input";
      const currentRatio = out.width / out.height;
      for (const a of ASPECT_RATIOS) {
        const o = document.createElement("option");
        o.value = String(a.ratio);
        o.textContent = a.label;
        if (Math.abs(a.ratio - currentRatio) < 0.01) o.selected = true;
        aspect.appendChild(o);
      }
      aspect.title = "Aspect of the captured frame";
      aspect.addEventListener("change", () => {
        const ratio = parseFloat(aspect.value);
        settings.height = Math.round(settings.width / ratio / 2) * 2;
        apply(null);
      });
      if (settings.overrideAspect) row("aspect", aspect);

      const crop = document.createElement("select");
      crop.className = "code-sketch-input";
      for (const m of CROP_MODES) {
        const o = document.createElement("option");
        o.value = m.value;
        o.textContent = m.label;
        if (m.value === plan.settings.crop) o.selected = true;
        crop.appendChild(o);
      }
      crop.title = "How the sketch is framed into the selected aspect";
      crop.addEventListener("change", () => {
        settings.crop = crop.value as CaptureSettings["crop"];
        settings.cropCustomized = true;
        apply(null);
      });
      if (settings.overrideAspect) row("crop", crop);

    const advanced = document.createElement("details");
    advanced.open = advancedOpen;
    const advancedSummary = document.createElement("summary");
    advancedSummary.textContent = "advanced";
    advanced.appendChild(advancedSummary);
    advanced.addEventListener("toggle", () => (advancedOpen = advanced.open));

    if (settings.videoFormat === "gif") settings.videoFormat = "mp4";
    const videoFormat = document.createElement("select");
    videoFormat.className = "code-sketch-input";
    for (const f of VIDEO_FORMATS) {
      const o = document.createElement("option");
      o.value = f.value;
      o.textContent = f.label;
      if (f.value === settings.videoFormat) o.selected = true;
      videoFormat.appendChild(o);
    }
    videoFormat.addEventListener("change", () => {
      settings.videoFormat = videoFormat.value as CaptureSettings["videoFormat"];
      if (settings.videoFormat === "webm" && settings.audioFormat === "aac") settings.audioFormat = "auto";
      apply();
    });
    row("video format", videoFormat, advanced);

    const bitrate = document.createElement("select");
    bitrate.className = "code-sketch-input";
    for (const [label, bps] of [
      ["10 Mbps", 10_000_000],
      ["25 Mbps", 25_000_000],
      ["40 Mbps", 40_000_000],
      ["80 Mbps", 80_000_000],
      ["120 Mbps", 120_000_000],
    ] as Array<[string, number]>) {
      const o = document.createElement("option");
      o.value = String(bps);
      o.textContent = label;
      if (bps === settings.bitrate) o.selected = true;
      bitrate.appendChild(o);
    }
    bitrate.addEventListener("change", () => {
      settings.bitrate = parseInt(bitrate.value, 10);
      apply();
    });
    row("video bitrate", bitrate, advanced);

    const audioFormat = document.createElement("select");
    audioFormat.className = "code-sketch-input";
    for (const [value, label] of [["auto", "Auto (AAC / Opus)"], ["aac", "AAC"], ["opus", "Opus"]]) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      option.disabled = value === "aac" && settings.videoFormat === "webm";
      option.selected = value === settings.audioFormat;
      audioFormat.append(option);
    }
    audioFormat.addEventListener("change", () => { settings.audioFormat = audioFormat.value as CaptureSettings["audioFormat"]; apply(); });
    row("audio format", audioFormat, advanced);

    const audioBitrate = document.createElement("select");
    audioBitrate.className = "code-sketch-input";
    for (const value of [96_000, 128_000, 192_000, 256_000, 320_000]) {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = `${value / 1000} kbps`;
      option.selected = value === settings.audioBitrate;
      audioBitrate.append(option);
    }
    audioBitrate.addEventListener("change", () => { settings.audioBitrate = Number(audioBitrate.value); apply(); });
    row("audio bitrate", audioBitrate, advanced);

    const stillFormat = document.createElement("select");
    stillFormat.className = "code-sketch-input";
    for (const f of STILL_FORMATS) {
      const o = document.createElement("option");
      o.value = f.value;
      o.textContent = f.label;
      if (f.value === settings.stillFormat) o.selected = true;
      stillFormat.appendChild(o);
    }
    stillFormat.addEventListener("change", () => {
      settings.stillFormat = stillFormat.value as CaptureSettings["stillFormat"];
      apply();
    });
    row("still format", stillFormat, advanced);

    const fullRes = document.createElement("input");
    fullRes.type = "checkbox";
    fullRes.checked = settings.fullRes;
    fullRes.title =
      "Render every pass at full resolution, ignoring its downsample. Those " +
      "settings keep a sketch interactive while you work; that is the wrong " +
      "trade for a frame going into a file. Applies only while capturing.";
    fullRes.addEventListener("change", () => {
      settings.fullRes = fullRes.checked;
      apply();
    });
    row("override downsample (SUPER HI RES)", fullRes, advanced);
    captureEl.appendChild(advanced);

    // Preview: scrub u_time over the clip rather than watching the sketch run.
    // The slider spans exactly the clip length and the timelines are seeked by
    // position, so this shows the frames a capture would encode — which is the
    // point of having it here rather than reusing the timeline window.
    host.capture.setPreview({ length: settings.length, fps: settings.fps });

    const previewRow = document.createElement("div");
    previewRow.className = "code-sketch-row";

    const playBtn = document.createElement("button");
    playBtn.className = "code-sketch-del";
    const syncPlayBtn = () => {
      playBtn.textContent = previewPlaying ? "❚❚" : "▶";
      playBtn.title = previewPlaying ? "Pause the preview" : "Play the preview";
    };
    syncPlayBtn();
    playBtn.addEventListener("click", () => {
      previewPlaying = !previewPlaying;
      host.capture.setPreview({ playing: previewPlaying });
      syncPlayBtn();
    });
    previewRow.appendChild(playBtn);

    const timeLabel = () =>
      `${previewTime.toFixed(3)} / ${settings.length.toFixed(3)}s`;
    const readout = document.createElement("span");
    readout.className = "code-sketch-meta";
    readout.textContent = timeLabel();

    const scrub = document.createElement("input");
    scrub.className = "code-sketch-weight code-capture-scrub";
    scrub.type = "range";
    scrub.min = "0";
    scrub.max = settings.length.toFixed(3);
    // A thousand steps across the clip whatever its length, so the scrub has
    // the same feel at 1s as at 30s.
    scrub.step = String(settings.length / 1000);
    scrub.value = String(Math.min(previewTime, settings.length));
    scrub.title = "Scrub u_time across the clip";
    const pausePreviewForScrub = () => {
      if (!previewPlaying) return;
      previewPlaying = false;
      host.capture.setPreview({ playing: false });
      syncPlayBtn();
    };
    scrub.addEventListener("pointerdown", () => {
      scrubbing = true;
      pausePreviewForScrub();
    });
    scrub.addEventListener("input", () => {
      pausePreviewForScrub();
      previewTime = parseFloat(scrub.value);
      host.capture.setPreview({ time: previewTime });
      readout.textContent = timeLabel();
    });
    previewRow.appendChild(scrub);
    previewRow.appendChild(readout);

    captureEl.appendChild(previewRow);

    // Updated in place rather than by re-rendering: a re-render every frame
    // would rebuild the slider out from under a drag, and churn the whole tab.
    host.capture.onPreviewTick((t, playing) => {
      previewTime = t;
      if (!scrubbing) scrub.value = String(t);
      readout.textContent = timeLabel();
      if (playing !== previewPlaying) {
        previewPlaying = playing;
        syncPlayBtn();
      }
    });

    const actions = document.createElement("div");
    actions.className = "code-sketch-row code-capture-actions";
    const go = document.createElement("button");
    go.className = "code-sketch-add";
    go.textContent = `record ${settings.videoFormat.toUpperCase()}`;
    go.addEventListener("click", () => {
      if (recording) return;
      void record();
    });
    actions.appendChild(go);

    const gifBtn = document.createElement("button");
    gifBtn.className = "code-sketch-add";
    gifBtn.textContent = "record GIF";
    gifBtn.disabled = !!recording;
    gifBtn.title = "GIF exports use a maximum of 100 fps";
    gifBtn.addEventListener("click", () => void record("gif"));
    actions.appendChild(gifBtn);
    captureEl.appendChild(actions);

    const estimateId = ++gifEstimateId;
    if (!recording) {
      const gifEstimateRow = document.createElement("div");
      gifEstimateRow.className = "code-capture-gif-estimate-row";
      const gifEstimate = document.createElement("div");
      gifEstimate.className = "code-sketch-empty code-capture-gif-estimate";
      const gifEstimateValue = document.createElement("div");
      gifEstimateValue.textContent = "Estimating GIF size…";
      const gifEstimateWarning = document.createElement("div");
      gifEstimateWarning.className = "code-capture-gif-warning";
      gifEstimateWarning.textContent = "Huge file! Try a smaller resolution or duration or frame rate.";
      gifEstimateWarning.hidden = true;
      gifEstimate.append(gifEstimateValue, gifEstimateWarning);
      gifEstimateRow.appendChild(gifEstimate);
      captureEl.appendChild(gifEstimateRow);
      requestAnimationFrame(() => requestAnimationFrame(() => void (async () => {
        const samples: number[] = [];
        try {
          for (let sample = 0; sample < 4; sample++) {
            if (!captureView || recording || estimateId !== gifEstimateId) return;
            const bytes = host.capture.estimateGifFrameSize();
            if (bytes !== null) samples.push(bytes);
            if (sample < 3) await new Promise((resolve) => setTimeout(resolve, 125));
          }
          if (!captureView || recording || estimateId !== gifEstimateId) return;
          if (!samples.length) {
            gifEstimateValue.textContent = "GIF size estimate unavailable";
            return;
          }
          const averageFrameSize = samples.reduce((sum, bytes) => sum + bytes, 0) / samples.length;
          const frames = Math.max(1, Math.round(settings.length * Math.min(settings.fps, 100)));
          const estimatedBytes = averageFrameSize * frames;
          gifEstimateValue.textContent = `Estimated GIF size: ~${formatCaptureSize(estimatedBytes)}`;
          gifEstimateWarning.hidden = estimatedBytes <= 10_000_000;
        } catch {
          gifEstimateValue.textContent = "GIF size estimate unavailable";
        }
      })()));
    }
    const stillBtn = document.createElement("button");
    stillBtn.className = "code-sketch-add";
    stillBtn.textContent = `capture ${settings.stillFormat.toUpperCase()}`;
    stillBtn.disabled = !!recording;
    stillBtn.addEventListener("click", () => void captureOneFrame());
    actions.appendChild(stillBtn);

    const cancelRow = document.createElement("div");
    cancelRow.className = "code-sketch-row code-capture-cancel-row";
    const cancelBtn = document.createElement("button");
    cancelBtn.className = "code-sketch-add code-capture-cancel";
    cancelBtn.textContent = "cancel capture";
    cancelBtn.disabled = !recording;
    cancelBtn.addEventListener("click", () => {
      if (recording) recording.cancelled = true;
    });
    cancelRow.appendChild(cancelBtn);
    captureEl.appendChild(cancelRow);
  };

  /** Re-render and push the new framing to the canvas. */
  const apply = (selectedPreset: string | null = presetSelection) => {
    presetSelection = selectedPreset;
    captureAspect = host.capture.canvasAspect();
    saveSettings(captureSettingsSketchId, settings);
    const plan = currentPlan();
    const out = plan.size;
    host.capture.setSize(out, cropViewport(plan.settings, out));
    renderCaptureView();
    setStatus(`capture ${out.width}×${out.height}`);
  };

  const captureOneFrame = async () => {
    try {
      captureAspect = host.capture.canvasAspect();
      const plan = currentPlan();
      const out = plan.size;
      const blob = await host.capture.still(plan.settings);
      downloadBlob(
        blob,
        `${host.activeExperimentId() ?? "sketch"}-${out.width}x${out.height}.${settings.stillFormat}`,
      );
      setStatus(`captured ${(blob.size / 1e3).toFixed(0)} KB`, "ok");
    } catch (err) {
      setStatus(
        `capture failed: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  const record = async (format: CaptureSettings["videoFormat"] = settings.videoFormat) => {
    captureAspect = host.capture.canvasAspect();
    const plan = currentPlan();
    const captureSettings = { ...plan.settings, videoFormat: format };
    const out = plan.size;
    if (format === "gif") {
      const frameBytes = host.capture.estimateGifFrameSize();
      if (frameBytes !== null) {
        const frames = Math.max(1, Math.round(captureSettings.length * Math.min(captureSettings.fps, 100)));
        const estimatedBytes = frameBytes * frames;
        if (
          estimatedBytes > 60_000_000 &&
          !window.confirm(
            `This GIF is estimated at ~${formatCaptureSize(estimatedBytes)} and may be quite large. Continue exporting?`,
          )
        ) {
          return;
        }
      }
    }
    const support = await canEncode({ ...captureSettings, width: out.width, height: out.height });
    if (!support.ok) {
      setStatus(`cannot capture: ${support.reason}`, "error");
      return;
    }
    recording = { cancelled: false };
    renderCaptureView();
    try {
      const blob = await host.capture.record(
        captureSettings,
        (frame, total) =>
          setStatus(
            `capturing ${frame}/${total} (${Math.round((frame / total) * 100)}%)`,
          ),
        recording,
      );
      const cancelled = recording.cancelled;
      downloadBlob(
        blob,
        `${host.activeExperimentId() ?? "sketch"}-${out.width}x${out.height}.${format}`,
      );
      setStatus(
        cancelled
          ? `stopped early — saved what was rendered (${(blob.size / 1e6).toFixed(1)} MB)`
          : `captured ${(blob.size / 1e6).toFixed(1)} MB`,
        "ok",
      );
    } catch (err) {
      setStatus(
        recording?.cancelled ? "capture cancelled" : `capture failed: ${err instanceof Error ? err.message : String(err)}`,
        recording?.cancelled ? "ok" : "error",
      );
    } finally {
      recording = null;
      updateCaptureSize(false);
      renderCaptureView();
    }
  };

  /** Settings as they were at the last save — what revert goes back to, and
   *  what "changed" is measured against. */
  let savedSketch = "";
  let savedScreenshotRevision = 0;
  let renderSettingsDirty = false;
  /** sketchParams edited but not yet written to index.ts. */
  let pendingParams: Record<string, string | boolean> = {};
  let pendingMetadata: SketchMetadataChanges = {};
  /** Which sketch the staged params belong to. A refresh for the same sketch
   *  keeps them; only moving to another sketch throws them away. */
  let pendingParamsFor: string | null = null;

  const sketchDirty = () =>
    host.sketchSnapshot() !== savedSketch ||
    host.screenshotRevision() !== savedScreenshotRevision ||
    renderSettingsDirty ||
    Object.keys(pendingParams).length > 0 ||
    Object.keys(pendingMetadata).length > 0;

  const isDemoRoute = () =>
    window.location.pathname === "/new-demo" || window.location.pathname.startsWith("/demo/");

  const hasUnsavedChanges = () =>
    !isDemoRoute() && (
      allFiles.some((file) => file.dirty) ||
      host.hasUnsavedTweaks() ||
      sketchDirty()
    );

  let sketchSaving = false;

  const setSketchSaveState = (message: string, kind: "" | "ok" | "error" = "") => {
    setStatus(message, kind);
  };

  const openSketchView = () => {
    scrubber.hide();
    if (captureView) {
      host.capture.setSketchAspect(host.sketchAspect());
      closeCaptureView();
    }
    sketchView = true;
    captureView = false;
    captureEl.hidden = true;
    editorParentEl.hidden = true;
    sketchEl.hidden = false;
    renderTabs();
    renderSketchView();
    setStatus("sketch settings");
  };

  const renderSketchView = () => {
    const renderRoot = sketchEl;
    const state = host.renderSettings();
    const playback = host.playbackSettings();
    durationInput.value = playback.duration.toFixed(3);
    const playbackChanged = (settings: Partial<SketchPlaybackSettings>) => {
      host.setPlaybackSettings(settings);
      renderSettingsDirty = true;
      syncSketchActions();
    };
    durationInput.oninput = () => { if (durationInput.value !== "" && Number.isFinite(durationInput.valueAsNumber)) playbackChanged({ duration: durationInput.valueAsNumber }); };
    durationInput.onblur = () => { if (durationInput.value !== "" && Number.isFinite(durationInput.valueAsNumber)) durationInput.value = String(Number(durationInput.valueAsNumber.toFixed(3))); };
    fadeControls.replaceChildren(createClipFadeControls({
      storageKey: `${site.slug}:sketch-fade:${host.onlineMetadata()?.id ?? pendingParamsFor ?? "local"}`,
      label: "Sketch",
      defaults: { fadeInDuration: 3, fadeOutDuration: 5 },
      read: () => {
        const current = host.playbackSettings();
        return { fadeInDuration: current.fadeInOut ? current.fadeInDuration : 0, fadeOutDuration: current.fadeInOut ? current.fadeOutDuration : 0 };
      },
      duration: () => host.playbackSettings().duration,
      disabled: () => host.onlineMetadata()?.editable === false,
      change: (field, value) => {
        const current = host.playbackSettings();
        const fades = {
          fadeInDuration: current.fadeInOut ? current.fadeInDuration : 0,
          fadeOutDuration: current.fadeInOut ? current.fadeOutDuration : 0,
          [field]: value,
        };
        playbackChanged({ ...fades, fadeInOut: fades.fadeInDuration > 0 || fades.fadeOutDuration > 0 });
      },
    }));
    maxResolution.value = state.maxResolution === null ? "" : String(state.maxResolution);
    maxResolution.onchange = () => {
      host.setRenderSettings({ maxResolution: maxResolution.value ? Number(maxResolution.value) : null });
      renderSettingsDirty = true;
      renderSketchView();
      syncSketchActions();
    };
    mainDownsample.value = String(state.mainDownsample);
    downsampleEnabled.checked = state.downsampleOverridden;
    mainDownsample.disabled = !downsampleEnabled.checked;
    fixedResolutionEnabled.checked = state.fixedResolution !== null;
    fixedResolutionRow.hidden = !fixedResolutionEnabled.checked;
    fixedResolution.value = String(state.fixedResolution ?? 512);
    twoPassEnabled.checked = state.twoPass;
    frameFeedbackEnabled.checked = state.frameFeedback;
    frameFeedbackEnabled.disabled = !state.twoPass;
    const globalDownsample = readUserSettings().downsampleOverride;
    const warnings = sketchRenderWarnings(state, globalDownsample ?? null);
    downsampleWarning.hidden = warnings.length === 0;
    downsampleWarning.textContent = warnings.join(" ");
    const size = host.renderResolution();
    downsampleResolution.textContent = size ? `Current main pass: ${size.width}×${size.height}` : "";
    sketchAspect.value = host.sketchAspect() == null ? "" : String(host.sketchAspect());
    bindVisualSettings({ aspect: sketchAspect, custom: downsampleEnabled, downsample: mainDownsample, fixed: fixedResolutionEnabled, resolution: fixedResolution }, { aspect: host.sketchAspect(), downsample: state.downsampleOverridden ? state.mainDownsample : null, fixedResolution: state.fixedResolution }, settings => {
      if (settings.aspect !== undefined) { host.setSketchAspect(settings.aspect); host.capture.setSketchAspect(settings.aspect); }
      if (settings.downsample !== undefined) host.setRenderSettings({ mainDownsample: settings.downsample });
      if (settings.fixedResolution !== undefined) host.setRenderSettings({ fixedResolution: settings.fixedResolution });
      renderSettingsDirty = true;
      renderSketchView();
      syncSketchActions();
    }, true, state.mainDownsample);
    twoPassEnabled.onchange = () => { host.setRenderSettings({ twoPass: twoPassEnabled.checked }); renderSettingsDirty = true; renderSketchView(); syncSketchActions(); };
    frameFeedbackEnabled.onchange = () => { host.setRenderSettings({ frameFeedback: frameFeedbackEnabled.checked }); renderSettingsDirty = true; renderSketchView(); syncSketchActions(); };
    sketchEl.replaceChildren();
    const params = host.sketchParams();
    if (!params) {
      const empty = document.createElement("div");
      empty.className = "code-sketch-empty";
      empty.textContent = "no sketch launched";
      sketchEl.appendChild(empty);
      return;
    }

    let sectionParent: HTMLElement = sketchEl;
    const section = (title: string) => {
      const h = document.createElement("div");
      h.className = "code-sketch-head";
      h.textContent = title;
      sectionParent.appendChild(h);
    };

    const screenshotBtn = document.createElement("button");
    screenshotBtn.className = "code-sketch-save";
    const screenshotIcon = document.createElement("span");
    screenshotIcon.className = "icon";
    screenshotIcon.dataset.icon = "symbol reload reload refresh";
    screenshotBtn.append(screenshotIcon, "Refresh Cover");
    const screenshotMetadata = host.onlineMetadata();
    const unsavedSketch = !!screenshotMetadata?.transient;
    screenshotBtn.disabled = unsavedSketch ||
      (!!screenshotMetadata && (!screenshotMetadata.manageable || screenshotMetadata.historical));
    screenshotBtn.title = unsavedSketch
      ? "Save your shader before creating a cover"
      : "Save the next frame as this sketch's thumbnail";
    screenshotBtn.addEventListener("click", () => {
      void (async () => {
        try {
          await host.saveScreenshot();
          savedScreenshotRevision = host.screenshotRevision();
          setSketchSaveState("Screenshot updated", "ok");
        } catch (err) {
          setSketchSaveState(`screenshot failed: ${err instanceof Error ? err.message : String(err)}`, "error");
        }
        renderSketchView();
      })();
    });

    const settingsRow = document.createElement("div");
    settingsRow.className = "code-sketch-settings-row";
    const thumbnailColumn = document.createElement("div");
    thumbnailColumn.className = "code-sketch-thumbnail-column";
    const thumbnail = document.createElement("img");
    thumbnail.className = "code-sketch-thumbnail";
    thumbnail.alt = "Sketch thumbnail";
    void host.thumbnailUrl().then((url) => {
      if (url && renderRoot.contains(thumbnail)) thumbnail.src = url;
    });
    thumbnailColumn.append(thumbnail, screenshotBtn);
    const settingsColumn = document.createElement("div");
    settingsColumn.className = "code-sketch-settings-column";
    const metadata = host.onlineMetadata();
    sectionParent = settingsColumn;
    settingsRow.append(thumbnailColumn, settingsColumn);
    sketchEl.appendChild(settingsRow);
    const appendSettings = (element: Node) => settingsColumn.appendChild(element);
    if (metadata) appendSettings(createSketchMetadataSettings(metadata, pendingMetadata, syncSketchActions, () => host.forkSketch({ ...pendingMetadata }), {
      create: host.createPublicLink,
      revoke: host.revokePublicLink,
    }));
    if (metadata?.manageable && !metadata.historical && !metadata.transient) {
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "code-sketch-save button-accent";
      deleteButton.textContent = "DELETE THIS SHADER";
      deleteButton.addEventListener("click", async () => {
        if (!window.confirm(`Delete “${metadata.title}”? This cannot be undone.`)) return;
        deleteButton.disabled = true;
        try {
          await host.deleteSketch();
        } catch (cause) {
          deleteButton.disabled = false;
          setSketchSaveState(`delete failed: ${cause instanceof Error ? cause.message : String(cause)}`, "error");
        }
      });
      settingsColumn.appendChild(deleteButton);
    }

    // Only the params worth editing by hand. The rest are behavioural flags
    // the sketch's own code is the right place for.
    const paramKeys = host.runtimeSketchIndexSource() ? [] : ["category", "name", "draft"];
    for (const key of paramKeys) {
      if (!(key in params)) continue;
      const row = document.createElement("label");
      row.className = "code-sketch-row";
      const label = document.createElement("span");
      label.className = "code-sketch-label";
      label.textContent = key;
      row.appendChild(label);

      // A staged edit shows its own value, not what is still on disk.
      const value = key in pendingParams ? pendingParams[key] : params[key];
      if (typeof value === "boolean") {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = value;
        box.addEventListener("change", () => {
          pendingParams[key] = box.checked;
          syncSketchActions();
        });
        row.appendChild(box);
      } else {
        const field = document.createElement("input");
        field.className = "code-sketch-input";
        field.value = String(value ?? "");
        // `input`, not `change`: change only fires once the field loses focus,
        // so typing (or clearing) a param and going straight for SAVE left
        // nothing staged — and SAVE sat disabled, swallowing the click.
        field.addEventListener("input", () => {
          pendingParams[key] = field.value;
          syncSketchActions();
        });
        row.appendChild(field);
      }
      appendSettings(row);
    }

    const settingsRows = [...settingsColumn.querySelectorAll<HTMLElement>(".code-sketch-row")];
    const visibilityRow = settingsRows.find((row) => row.querySelector(".code-sketch-label")?.textContent === "visibility");
    const editableByRow = settingsRows.find((row) => row.querySelector(".code-sketch-label")?.textContent === "editable by");
    const metadataSettings = visibilityRow?.parentElement;
    if (metadataSettings && editableByRow?.parentElement === metadataSettings && editableByRow !== visibilityRow.nextElementSibling) {
      metadataSettings.insertBefore(editableByRow, visibilityRow.nextElementSibling);
    }
    if (!metadata || (metadata.editable && !metadata.historical)) settingsColumn.append(...renderSettings);

    if (document.body.classList.contains("timelines-disabled")) return;
    section("timelines");
    const timelines = host.timelines();
    if (!timelines.length) {
      const none = document.createElement("div");
      none.className = "code-sketch-empty";
      none.textContent = "none yet";
      settingsColumn.appendChild(none);
    }
    for (const tl of timelines) {
      const row = document.createElement("div");
      row.className = "code-sketch-row";

      // Active: whether this timeline's values reach the sketch at all.
      const active = document.createElement("input");
      active.type = "checkbox";
      active.checked = tl.active;
      active.title = tl.active
        ? "Driving the sketch — untick to mute it"
        : "Muted — tick to let it drive the sketch";
      active.addEventListener("change", () => {
        host.setTimelineActive(tl.id, active.checked);
        window.setTimeout(renderSketchView, 200);
      });
      row.appendChild(active);

      const name = document.createElement("span");
      name.className = "code-sketch-label";
      name.textContent = tl.id;
      const meta = document.createElement("span");
      meta.className = "code-sketch-meta";
      meta.textContent = `${tl.keyframes} keys${tl.fromCode ? " · in code" : ""}`;

      // Where the playhead is, updated in place rather than by re-rendering
      // the row — a re-render would yank the weight slider out from under a
      // drag. `data-tl` is how the poller finds it again.
      const time = document.createElement("span");
      time.className = "code-sketch-time";
      time.dataset.tl = tl.id;
      const bar = document.createElement("span");
      bar.className = "code-sketch-time-bar";
      time.appendChild(bar);

      row.append(name, meta, time);

      // The mixer: how much of this timeline lands. Keyframable by another
      // timeline, which is what lets one fade others in and out.
      const weight = document.createElement("input");
      weight.className = "code-sketch-weight";
      weight.type = "range";
      weight.min = "0";
      weight.max = "1";
      weight.step = "0.001";
      weight.value = String(tl.weight);
      weight.title = `weight ${tl.weight.toFixed(3)}`;
      weight.addEventListener("input", () => {
        host.setTimelineWeight(tl.id, parseFloat(weight.value));
        weight.title = `weight ${weight.value}`;
      });
      // On release, not on every frame of the drag: re-rendering mid-drag
      // would tear the slider out from under the pointer, but the bar still
      // has to find out the sketch is now dirty.
      weight.addEventListener("change", () => renderSketchView());
      row.appendChild(weight);

      const edit = document.createElement("button");
      edit.className = "code-sketch-del";
      edit.textContent = "edit";
      edit.title = "Open this timeline in the timeline window";
      edit.addEventListener("click", () => host.editTimeline(tl.id));
      row.appendChild(edit);
      if (!tl.fromCode) {
        const del = document.createElement("button");
        del.className = "code-sketch-del";
        del.textContent = "×";
        del.title = "Delete this timeline";
        del.addEventListener("click", () => {
          host.removeTimeline(tl.id);
          window.setTimeout(renderSketchView, 300);
        });
        row.appendChild(del);
      } else {
        const lock = document.createElement("span");
        lock.className = "code-sketch-del";
        lock.textContent = "";
        lock.title =
          "Declared by addSnapshotTimeline() in this sketch, so it is removed " +
          "by editing the code — deleting it here would only come back on the " +
          "next launch.";
        row.appendChild(lock);
      }
      settingsColumn.appendChild(row);
    }

    const addRow = document.createElement("div");
    addRow.className = "code-sketch-row";
    const input = document.createElement("input");
    input.className = "code-sketch-input";
    input.placeholder = "new timeline id";
    const add = document.createElement("button");
    add.className = "code-sketch-add";
    add.textContent = "add";
    const doAdd = () => {
      const id = input.value.trim();
      if (!/^[\w.-]+$/.test(id)) return;
      host.addTimeline(id);
      input.value = "";
      window.setTimeout(renderSketchView, 300);
    };
    add.addEventListener("click", doAdd);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doAdd();
    });
    addRow.append(input, add);
    sketchEl.appendChild(addRow);
  };

  /**
   * The sketch's own files as they stand in the editor, keyed relative to the
   * sketch folder.
   *
   * These are laid over the server's copy of what is on disk, so a file that
   * was never opened is deliberately absent: leaving it out means the copy
   * keeps it, which is what we want. Only what the editor is actually holding
   * a different version of needs to travel.
   */
  const liveSketchFiles = async (
    expId: string,
  ): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    const drafts = readDrafts();
    const marker = `/${expId}/`;

    for (const file of files) {
      if (file.kind !== "sketch") continue;
      // lastIndexOf, not indexOf: a project and a sketch may share a name, and
      // the sketch folder is always the later of the two segments.
      const at = file.path.lastIndexOf(marker);
      if (at === -1) continue;
      // An unopened file has no model, but may still have a draft from before
      // a reload — that draft is the newest version of it that exists.
      const text = file.model?.getValue() ?? drafts[file.path];
      if (text !== undefined) out[file.path.slice(at + marker.length)] = text;
    }

    // Staged sketchParams live in this panel until a save writes them into
    // index.ts, and index.ts is not one of the editor's tabs — so apply them
    // to a fresh read rather than letting the copy take the stale file.
    const staged = Object.entries(pendingParams);
    const sibling = files.find((f) => f.kind === "sketch");
    if (staged.length && sibling) {
      const target = sibling.path.replace(/[^/]+$/, "index.ts");
      let source =
        host.runtimeSketchIndexSource() ??
        await readSource(target, loaderFor(target));
      for (const [key, value] of staged) {
        source = withSketchParam(source, key, value) ?? source;
      }
      out["index.ts"] = source;
    }

    return out;
  };

  const saveAs = async () => {
    if (host.onlineMetadata()?.transient) return;
    const expId = host.activeExperimentId();
    if (!expId) return setStatus("no sketch launched", "error");
    try {
      const liveFiles = await liveSketchFiles(expId);
      await host.saveSketchAs(liveFiles, { ...pendingMetadata });
    } catch (err) {
      return setStatus(
        `save as failed: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  };

  /** Write every staged change: params into index.ts, the rest into tweaks.json. */
  const saveSketchSettings = async (
    showSuccess = true,
    reloadForModeChange = true,
  ): Promise<boolean> => {
    const metadata = host.onlineMetadata();
    if (metadata && (!metadata.editable || metadata.historical)) {
      setSketchSaveState("This shader is read only. Fork it to save changes.", "error");
      return false;
    }
    if (sketchSaving) return false;
    sketchSaving = true;
    setSketchSaveState("Saving…");
    syncSketchActions();
    if (host.runtimeSketchIndexSource()) {
      const savingExperimentId = host.activeExperimentId();
      const savingMetadata = pendingMetadata;
      pendingMetadata = {};
      const modeChanging = !!metadata && !metadata.studio && !metadata.transient &&
        savingMetadata.editableBy !== undefined &&
        savingMetadata.editableBy !== metadata.editableBy;
      const saveContent = !metadata?.studio || metadata.transient || allFiles.some(file => file.dirty) ||
        host.hasUnsavedTweaks() || host.sketchSnapshot() !== savedSketch ||
        host.screenshotRevision() !== savedScreenshotRevision || renderSettingsDirty;
      let metadataSaved = false;
      let saved = false;
      let reloadAfterSave = false;
      try {
        const liveFiles = await liveSketchFiles(savingExperimentId ?? "");
        if (modeChanging) {
          saved = await host.saveRuntimeSketch(liveFiles);
          if (!saved) throw new Error("save did not complete");
          reloadAfterSave = await host.saveOnlineMetadata(savingMetadata);
          metadataSaved = true;
        } else {
          reloadAfterSave = await host.saveOnlineMetadata(savingMetadata);
          metadataSaved = true;
          saved = !saveContent || await host.saveRuntimeSketch(liveFiles);
        }
        if (!saved) throw new Error("save did not complete");
        if (host.activeExperimentId() === savingExperimentId) {
          markFilesSaved(allFiles.filter((file) => file.kind === "sketch"));
          savedSketch = host.savedSketchSnapshot() ?? host.sketchSnapshot();
          renderSettingsDirty = false;
          savedScreenshotRevision = host.screenshotRevision();
          if (showSuccess) setSketchSaveState("Saved sketch settings", "ok");
          if (reloadAfterSave && reloadForModeChange) {
            navigatingAway = true;
            window.location.reload();
          }
        }
      } catch (err) {
        if (!metadataSaved && host.activeExperimentId() === savingExperimentId) {
          pendingMetadata = { ...savingMetadata, ...pendingMetadata };
        }
        if (host.activeExperimentId() === savingExperimentId) {
          setSketchSaveState(
            `save failed: ${err instanceof Error ? err.message : String(err)}`,
            "error",
          );
        }
      } finally {
        sketchSaving = false;
        syncSketchActions();
      }
      renderSketchView();
      return saved;
    }
    // Snapshot before the first write: writing index.ts hot-swaps the sketch,
    // which refreshes the panel — reading each value out of pendingParams
    // lazily could pick up undefined halfway through the loop.
    const staged = Object.entries(pendingParams);
    pendingParams = {};
    for (const [key, value] of staged) {
      if (!await writeSketchParam(key, value)) {
        pendingParams = { ...Object.fromEntries(staged), ...pendingParams };
        sketchSaving = false;
        syncSketchActions();
        renderSketchView();
        return false;
      }
    }
    let saved = false;
    try {
      await host.saveSketchSettings();
      await host.saveScreenshot();
      savedSketch = host.sketchSnapshot();
      renderSettingsDirty = false;
      savedScreenshotRevision = host.screenshotRevision();
      saved = true;
      if (showSuccess) setSketchSaveState("Saved sketch settings", "ok");
    } catch (err) {
      setSketchSaveState(
        `save failed: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    } finally {
      sketchSaving = false;
      syncSketchActions();
    }
    renderSketchView();
    return saved;
  };

  const saveSketch = async (reloadForModeChange = true): Promise<boolean> => {
    if (!canSaveOriginal()) {
      setStatus("Fork this shader to save changes.", "error");
      return false;
    }
    if (host.runtimeSketchIndexSource()) {
      const saved = await saveSketchSettings(false, reloadForModeChange);
      if (saved) setStatus("");
      return saved && !hasUnsavedChanges();
    }
    for (const file of allFiles.filter((file) => file.dirty)) {
      if (!await save(file)) return false;
    }
    const saved = await saveSketchSettings(false);
    if (saved) setStatus("");
    return saved && !hasUnsavedChanges();
  };

  /**
   * Rewrite one entry of the sketch's `static readonly sketchParams`.
   *
   * A targeted replacement rather than a re-serialisation of the whole object:
   * sketchParams is hand-written code that spreads Experiment.sketchParams and
   * may carry comments, and rewriting it wholesale would flatten all of that.
   */
  const writeSketchParam = async (key: string, value: string | boolean): Promise<boolean> => {
    const expId = host.activeExperimentId();
    if (!expId) return false;
    // The sketch's index.ts sits beside its shader files.
    const sibling = files.find((f) => f.kind === "sketch");
    if (!sibling) {
      setStatus("cannot locate index.ts", "error");
      return false;
    }
    const target = sibling.path.replace(/[^/]+$/, "index.ts");

    const source = await readSourceFromDisk(target);
    if (source === null) {
      setStatus("cannot read index.ts (no dev server)", "error");
      return false;
    }

    const next = withSketchParam(source, key, value);
    if (next === null) {
      setStatus("no sketchParams block in index.ts", "error");
      return false;
    }

    try {
      const res = await fetch("/api/save-source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: target, content: next }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? res.statusText);
      // The write triggers Vite's hot-swap, which re-launches the sketch; the
      // view then re-reads the new params.
      setStatus(`${key} updated`, "ok");
      window.setTimeout(renderSketchView, 600);
      return true;
    } catch (err) {
      setStatus(
        `save failed: ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
      return false;
    }
  };

  // Live values

  /**
   * Show each uniform's current value beside its declaration, so dragging a
   * slider in the tweaks panel is visible in the code.
   *
   * Decorations, not edits: the annotation in the source is the sketch's
   * *default*, and the live value belongs to the tweak group. Writing it into
   * the buffer would dirty the file every time you touched a slider and
   * quietly redefine what the annotation means. This is a read-out that
   * happens to sit in the gutter of the code.
   */
  const liveValues = editor.createDecorationsCollection();
  let liveSignature = "";

  const updateLiveValues = () => {
    const model = editor.getModel();
    if (!model || sketchView || !panel.classList.contains("visible")) return;
    if (!document.body.classList.contains("codeeditor-show-uniform-values")) {
      liveSignature = "";
      liveValues.clear();
      return;
    }

    const decorations: Monaco.editor.IModelDeltaDecoration[] = [];
    const parts: string[] = [];

    for (const site of uniformDeclSites(model.getValue())) {
      const info = host.uniformInfo(site.name);
      if (!info) continue;
      const shown = info.values.map((v) => formatFloat(v)).join(", ");
      parts.push(`${site.name}=${shown}`);
      decorations.push({
        // Spanning the line, not a zero-width range at its end: Monaco renders
        // nothing at all for injected text on an empty range.
        range: new monaco.Range(site.line, 1, site.line, site.endCol),
        options: {
          after: {
            content: `   ${shown}`,
            inlineClassName: "code-live-value",
          },
        },
      });
    }

    // Only touch the editor when something actually moved; setting
    // decorations every tick makes Monaco re-render for nothing.
    const signature = parts.join("|");
    if (signature === liveSignature) return;
    liveSignature = signature;
    liveValues.set(decorations);
  };

  /** Move each timeline's playhead marker without re-rendering its row —
   *  a re-render would pull the weight slider out from under a drag. */
  const updateTimeMarkers = () => {
    if (!sketchView) return;
    for (const tl of host.timelines()) {
      const el = sketchEl.querySelector<HTMLElement>(
        `.code-sketch-time[data-tl="${CSS.escape(tl.id)}"]`,
      );
      const bar = el?.firstElementChild as HTMLElement | null;
      if (!el || !bar) continue;
      bar.style.setProperty("--left", `${Math.max(0, Math.min(1, tl.t)) * 100}%`);
      el.classList.toggle("playing", tl.playing);
      el.title = `t ${tl.t.toFixed(3)}${tl.playing ? " · playing" : ""}`;
    }
  };

  // The panel's sliders are dragged outside our control, so poll rather than
  // hook them — cheap, since the signature check short-circuits a no-op.
  const liveTimer = window.setInterval(() => {
    updateLiveValues();
    updateTimeMarkers();
    syncSketchActions();
  }, 120);
  window.addEventListener("beforeunload", () => window.clearInterval(liveTimer));

  window.addEventListener("beforeunload", (e) => {
    if (navigatingAway) return;
    if (!hasUnsavedChanges()) return;
    // Browsers show their own wording, not ours; preventDefault is what asks.
    e.preventDefault();
    e.returnValue = "unsaved";
  });

  let navigationConfirmation: Promise<boolean> | null = null;
  const confirmNavigation = async (): Promise<boolean> => {
    if (!hasUnsavedChanges()) return true;
    if (navigationConfirmation) return navigationConfirmation;
    navigationConfirmation = confirmUnsavedChanges({
      kind: "shader",
      save: canSaveOriginal() ? async () => await saveSketch(false) && !hasUnsavedChanges() : undefined,
      saveError: () => statusEl.classList.contains("error") ? statusEl.textContent : null,
      unsavableMessage: "Fork this shader to save your edits before leaving.",
    });
    return navigationConfirmation.finally(() => {
      navigationConfirmation = null;
    });
  };

  const refresh = async () => {
    if (isDemoRoute()) {
      setStatus("");
      return;
    }
    openRequest++;
    scrubber.hide();
    // A launched sketch takes its saved framing straight away — the aspect is
    // part of how the sketch looks, not something you re-apply each time.
    if (!captureView) host.capture.setSketchAspect(host.sketchAspect());
    savedSketch = host.savedSketchSnapshot() ?? host.sketchSnapshot();
    renderSettingsDirty = false;
    savedScreenshotRevision = host.screenshotRevision();
    const expId = host.activeExperimentId();
    if (expId && expId !== captureSettingsSketchId && captureView) {
      closeCaptureView();
      host.capture.setSize(null);
      captureAspect = host.capture.canvasAspect();
      captureCanvasWidth = host.capture.canvasWidth();
      openCaptureView();
    }
    // A refresh is not only a sketch change: every hot-swap of the running
    // sketch comes through here, and one happens whenever any of its files is
    // written — a shader saved from the code tab, uniform values written by the
    // tweaks panel's SAVE. Discarding staged params on those meant typing a
    // param, pressing an unrelated SAVE, and watching the field snap back to
    // what is still on disk.
    // `expId &&`: a relaunch tears the old sketch down first, and that teardown
    // refreshes the panel with no sketch at all. Treating that as a change of
    // sketch would clear the staging a moment before the same sketch comes
    // back, which is the whole bug.
    if (expId && expId !== pendingParamsFor) {
      pendingParams = {};
      pendingMetadata = {};
      pendingParamsFor = expId;
    }
    for (const file of allFiles) file.model?.dispose();
    allFiles = [];
    files = [];
    active = null;
    scanCache.clear();
    editor.setModel(null);

    if (!expId) {
      renderTabs();
      setStatus("no sketch launched");
      return;
    }

    allFiles = filesForExperiment(host.projects, expId).map((f) => ({
      ...f,
      model: null,
      dirty: false,
      pending: false,
      diskText: "",
    }));
    files = allFiles.filter((f) => f.kind === "sketch");
    renderTabs();
    if (files.length) void openFile(files[0]);
    else setStatus(`no editable sources found for ${expId}`);
    await syncVisibleFiles();
    renderTabs();
  };

  window.addEventListener("room-settings-change", () => {
    renderTabs();
    if (sketchView) renderSketchView();
  });
  const locatePoint = async (reference: PointReference) => {
    const experimentId = host.activeExperimentId();
    const candidates = allFiles.filter((file) => file.path.endsWith(".frag") && (reference.file === "shader" || file.path.endsWith(`/${reference.file}`)));
    const matches: Array<{ file: OpenFile; marker: ReturnType<typeof pointMarkers>[number] }> = [];
    for (const file of candidates) {
      const text = file.model?.getValue() ?? await scanText(file.path);
      const lines = text.split(/\r?\n/);
      if (!reference.lines.length || reference.lines.some(([line, expected]) => pointCoordinateSource(lines[line - 1] ?? "") !== pointCoordinateSource(expected))) continue;
      const marker = pointMarkers(text).find((marker) => marker.line === reference.line && marker.column === reference.column && marker.label === reference.label);
      if (marker) matches.push({ file, marker });
    }
    if (host.activeExperimentId() !== experimentId) throw new Error("The sketch changed. Select the point again.");
    if (matches.length !== 1) throw new Error("The point's source changed or is ambiguous. Compile the current code and try again.");
    const { file } = matches[0];
    await openFile(file);
    if (host.activeExperimentId() !== experimentId || !file.model || file.model.isDisposed() || editor.getModel() !== file.model) throw new Error("The source changed while opening it. Try again.");
    const lines = file.model.getValue().split(/\r?\n/);
    if (reference.lines.some(([line, expected]) => pointCoordinateSource(lines[line - 1] ?? "") !== pointCoordinateSource(expected))) throw new Error("The source changed while opening it. Compile the current code and try again.");
    const marker = pointMarkers(file.model.getValue()).find((marker) => marker.line === reference.line && marker.column === reference.column && marker.label === reference.label);
    if (!marker) throw new Error("The point was removed. Compile the current code and try again.");
    return { model: file.model, marker };
  };
  const selectPoint = async (reference: PointReference) => {
    const { model, marker } = await locatePoint(reference);
    const start = model.getPositionAt(marker.start);
    const end = model.getPositionAt(marker.end);
    const range = new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column);
    editor.setSelection(range);
    editor.revealRangeInCenterIfOutsideViewport(range);
    editor.focus();
  };
  const setPointPin = async (reference: PointReference, coordinates: [number, number] | null) => {
    if (host.publicViewer()) throw new Error("This source is read-only.");
    if (coordinates?.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error("Point coordinates must be between 0 and 1.");
    const { model, marker } = await locatePoint(reference);
    scrubber.hide();
    const start = model.getPositionAt(marker.start);
    const end = model.getPositionAt(marker.end);
    editor.pushUndoStop();
    editor.executeEdits("point-pin", [{ range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column), text: pointComment(marker, coordinates) }]);
    editor.pushUndoStop();
  };
  if (addInclude && includePicker) {
    const list = includePicker.querySelector("ul")!;
    const status = includePicker.querySelector<HTMLElement>('[role="status"]')!;
    let request = 0;
    includePicker.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => includePicker.close();
    closePopupOnBackdrop(includePicker);
    addInclude.onclick = async () => {
      const file = includeTarget();
      const space = host.includeSpace();
      const id = host.activeExperimentId();
      if (!file || !space || !id || includePicker.open) return;
      const activeRequest = ++request;
      const current = () => request === activeRequest && includePicker.open && host.activeExperimentId() === id
        && host.includeSpace() === space && includeTarget() === file;
      list.replaceChildren();
      list.hidden = true;
      status.textContent = "Loading…";
      status.hidden = false;
      includePicker.showModal();
      try {
        const [includes] = await Promise.all([loadSpaceIncludes(space), openFile(file)]);
        if (!current() || !file.model) return;
        const model = file.model;
        const names = Object.keys(includes).sort();
        const buttons = new Map<string, HTMLButtonElement>();
        for (const name of names) {
          const row = document.createElement("li");
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = name;
          buttons.set(name, button);
          button.onclick = () => {
            if (!current() || editor.getModel() !== model || model.isDisposed()) return;
            if (referencedSpaceIncludes(model.getValue()).includes(name)) {
              button.disabled = true;
              return;
            }
            registerSpaceIncludes(id, includes);
            const firstLine = model.getLineContent(1);
            const position = /^\s*#version/.test(firstLine)
              ? new monaco.Position(1, model.getLineMaxColumn(1))
              : new monaco.Position(1, 1);
            const directive = `#include "${name}"`;
            const text = position.column === 1 ? directive + model.getEOL() : model.getEOL() + directive;
            editor.pushUndoStop();
            editor.executeEdits("space-include", [{ range: monaco.Range.fromPositions(position), text }]);
            editor.pushUndoStop();
            includePicker.close();
            editor.focus();
          };
          row.append(button);
          list.append(row);
        }
        const syncAdded = () => {
          const added = new Set(referencedSpaceIncludes(model.getValue()));
          for (const [name, button] of buttons) button.disabled = added.has(name);
        };
        syncAdded();
        const listener = model.onDidChangeContent(syncAdded);
        includePicker.addEventListener("close", () => listener.dispose(), { once: true });
        list.hidden = !names.length;
        status.hidden = !!names.length;
        status.textContent = names.length ? "" : "No shader files in this Space.";
      } catch (cause) {
        if (current()) status.textContent = cause instanceof Error ? cause.message : String(cause);
      }
    };
  }
  void refresh();
  return {
    selectPoint,
    setPointPin,
    refresh,
    snapshotFiles: () => liveSketchFiles(host.activeExperimentId() ?? ""),
    confirmNavigation,
    setNavigatingAway: (value) => {
      navigatingAway = value;
    },
    setCompileError,
    setGraphCompileError,
  };
}

/**
 * Comment or uncomment the current line, or every line the selection touches.
 *
 * A toggle, so it uncomments only when *every* non-blank line in the range is
 * already commented — a mixed block gets commented, which is what makes the
 * key safe to hit twice. The `//` goes at the shallowest indent in the range
 * rather than at each line's own, so a commented block keeps its shape.
 */
function toggleLineComment(
  monaco: typeof Monaco,
  ed: Monaco.editor.ICodeEditor,
): void {
  const model = ed.getModel();
  const sel = ed.getSelection();
  if (!model || !sel) return;

  // A selection ending at column 1 stops on the line above: that last line is
  // where the anchor landed, not a line anyone meant to include.
  let endLine = sel.endLineNumber;
  if (endLine > sel.startLineNumber && sel.endColumn === 1) endLine--;

  const lines: Array<{ n: number; text: string; indent: number }> = [];
  for (let n = sel.startLineNumber; n <= endLine; n++) {
    const text = model.getLineContent(n);
    if (!text.trim()) continue; // blank lines come along, uncommented
    lines.push({ n, text, indent: text.length - text.trimStart().length });
  }
  if (!lines.length) return;

  const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
  if (lines.every((l) => l.text.trimStart().startsWith("//"))) {
    for (const l of lines) {
      // Take back the space commenting added, when it is there.
      const len = l.text.startsWith("// ", l.indent) ? 3 : 2;
      edits.push({
        range: new monaco.Range(l.n, l.indent + 1, l.n, l.indent + 1 + len),
        text: "",
      });
    }
  } else {
    const col = Math.min(...lines.map((l) => l.indent)) + 1;
    for (const l of lines) {
      edits.push({ range: new monaco.Range(l.n, col, l.n, col), text: "// " });
    }
  }
  ed.executeEdits("shaderlibrary.comment", edits);
}

/** Drag-to-resize, mirroring the tweaks panel's handle on the other side. */
function formatCaptureSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}

export function setupCodePanelResize(panel: HTMLElement, handle: HTMLElement): void {
  const MIN_WIDTH = 260;
  const clampWidth = (w: number) =>
    Math.max(MIN_WIDTH, Math.min(w, window.innerWidth - 200));
  let resizeFrame = 0;

  const applyWidth = (w: number) => {
    document.documentElement.style.setProperty("--code-width", `${w}px`);
    if (!resizeFrame) {
      resizeFrame = window.requestAnimationFrame(() => {
        resizeFrame = 0;
        window.dispatchEvent(new Event("resize"));
      });
    }
  };

  const stored = parseFloat(localStorage.getItem("code_panel_width") || "");
  if (isFinite(stored)) applyWidth(clampWidth(stored));

  let dragging = false;
  handle.addEventListener("pointerdown", (e) => {
    dragging = true;
    handle.classList.add("dragging");
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  handle.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    // Panel is on the left, so its width is simply the pointer's x.
    applyWidth(clampWidth(e.clientX));
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove("dragging");
    handle.releasePointerCapture?.(e.pointerId);
    const w = getComputedStyle(document.documentElement)
      .getPropertyValue("--code-width")
      .trim();
    localStorage.setItem("code_panel_width", String(parseFloat(w)));
  };
  handle.addEventListener("pointerup", endDrag);
  handle.addEventListener("pointercancel", endDrag);
  void panel;
}
