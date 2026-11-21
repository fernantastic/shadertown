import { normalizeSketchPlayback } from "../sketchSettings";
import { syncTweaks } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import * as Debug from "../Debug";
import type { TweakGroup } from "../thirdparty/tweaks/tweaks/tweaks";
import type { Experiment } from "../Experiment";
import type { ShaderCanvas } from "../ShaderCanvas";
import type { DebugFunctionInfo } from "../UniformParser";
import type { PointProbe } from "../editor/PointProbe";
import {
  launchExperiment,
  refreshShaderUniforms as refreshShaderUniformsImpl,
} from "./experiment";
import { loadWatched, renderDebugControls, renderPanel, wireRowDblClick, wireRowLabelClick } from "./gui";
import { renderTimelineWindow } from "./timeline/timelineWindow";
import { allTimelineOverrideBase } from "./timeline/SnapshotTimeline";
import {
  commitTweaks,
  loadTweaksFile,
  locksDirty,
  revertLocks,
  nextPreset as nextPresetImpl,
  presetNames as presetNamesImpl,
  prevPreset as prevPresetImpl,
  saveNewSketch,
  saveAutosaveSketch,
  tweaksCopyPayload,
  saveToFile,
  tweaksFilePayload,
  getVersions,
  snapshot,
} from "./state";

export type { TweakSchema } from "./utils";
import type { TimelineDef, TweaksFile } from "./utils";

/** The Screenshot button's four states — see {@link Tweaking.screenshotStatus}. */
export type ScreenshotStatus = "idle" | "saving" | "saved" | "failed";

export class Tweaking {
  readonly DEFAULT_VARIATION = "default";
  readonly VKEY = "tweaks_versions";
  readonly WATCHED_KEY = "gui_watched";

  valuesGroup!: TweakGroup;
  inactiveAudioUniforms = new Map<string, { value: unknown; saved: unknown; variation: string }>();
  passesGroup!: TweakGroup;
  valueFolders: string[] = [];
  passFolders: string[] = [];
  debugRenderFn: (() => void) | null = null;
  pointProbe: PointProbe | null = null;

  presetVersion = "";
  mainVariation = "";
  sketch!: Experiment;
  canvas!: ShaderCanvas;
  experimentId = "";
  /** Timelines declared in tweaks.json rather than in the sketch's code.
   *  Kept so a save writes back exactly the ones it is responsible for. */
  dataTimelines: TimelineDef[] = [];
  /** The sketch's own framing aspect; null follows the canvas. */
  sketchAspect: number | null = null;
  playbackSettings = normalizeSketchPlayback();
  sketchDownsample: number | null = null;
  sketchTwoPass = false;
  sketchFrameFeedback = false;
  /**
   * Value keys Randomize and Mutate must leave alone.
   *
   * Sketch-scoped, like passes and timelines: a lock says "this one is settled,
   * stop throwing it around", which is a fact about the sketch you are working
   * on, not about the variation you happen to have selected. Held here rather
   * than on the props themselves so it survives a shader reload rebuilding the
   * group (see refreshShaderUniforms).
   */
  lockedKeys = new Set<string>();
  /** The lock set as last saved — what REVERT restores, and what "changed"
   *  is measured against (see locksDirty). */
  savedLockedKeys = new Set<string>();
  /** Whether the panel is in lock-editing mode — see the lock button in
   *  renderPresetsGroup. */
  lockMode = false;
  commitInProgress = false;
  launching = false;
  materialize: (() => Promise<boolean>) | null = null;
  unsavedRuntime: (() => boolean) | null = null;

  hasUnsaved(): boolean {
    const dirtyGroup = (group: TweakGroup | undefined) => !!group?.hasUnsaved();
    return dirtyGroup(this.valuesGroup) || dirtyGroup(this.passesGroup) || locksDirty(this) > 0;
  }

  revertUnsaved(): void {
    for (const group of [this.valuesGroup, this.passesGroup]) {
      if (!group) continue;
      for (const prop of Object.values(group.nameSpace) as Array<{ value: unknown; saved: unknown }>) {
        prop.value = Array.isArray(prop.saved) ? prop.saved.slice() : prop.saved;
      }
    }
    revertLocks(this);
    void this.refreshShaderUniforms();
    GUI.requestRender();
  }

  dynamicUniforms: Map<string, boolean> = new Map();
  debugPlotTargets = new Map<string, Record<string, any>>();
  debugFunctions: DebugFunctionInfo[] = [];
  debugFuncTargets = new Map<string, Record<string, any>>();

  readonly debugViewOptions: Record<string, string> = {};
  screenshot: (() => void) | null = null;
  /**
   * What the Screenshot button is reporting right now.
   *
   * A thumbnail is written on the dev server and nowhere the user can see, so
   * without this the button is indistinguishable from a no-op — and it really
   * can be one, when there is no active sketch or the write fails. Set through
   * {@link setScreenshotStatus} rather than assigned, so the panel repaints on
   * the change instead of up to a render tick later.
   */
  screenshotStatus: ScreenshotStatus = "idle";
  private screenshotStatusTimer: ReturnType<typeof setTimeout> | undefined;

  setScreenshotStatus(status: ScreenshotStatus): void {
    this.screenshotStatus = status;
    clearTimeout(this.screenshotStatusTimer);
    // "saving" stands until the write resolves; an outcome is transient — long
    // enough to read, then the button goes back to inviting another press.
    if (status === "saved" || status === "failed") {
      this.screenshotStatusTimer = setTimeout(() => {
        this.screenshotStatus = "idle";
        GUI.requestRender();
      }, 2000);
    }
    GUI.requestRender();
  }

  activeTab = "";
  tabScrollPos = new Map<string, number>();
  scrollEl: HTMLElement | null = null;
  scrollInited = false;
  scrollRestoredTab: string | null = null;

  watchedKeys = new Set<string>();
  watchState: Record<string, boolean> = {};

  constructor(private readonly options: { bindUnloadHandler?: boolean } = {}) {}

  init(): void {
    if (this.options.bindUnloadHandler !== false) GUI.bindUnloadHandler();
    // syncTweaks hydrates persisted param values from localStorage — needed
    // regardless of whether the panel is ever shown. Everything below this
    // point is panel-only: registering with GUI.render() hooks the sketch's
    // whole tweak group (e.g. opening-03's ~330 params) into gui.js's
    // internal setInterval(renderInterval, 1000/FPS) redraw loop, which then
    // runs a full widget-tree diff 10x/second for the rest of the session —
    // previously happening even outside dev mode, where the panel is only
    // hidden with CSS (display:none) after being fully built and kept live.
    // Skipping registration entirely here means that loop's per-tick work is
    // zero (empty constructors list, empty widget list) instead of hidden.
    syncTweaks("localStorage");
    if (Debug.isKiosk()) return;
    loadWatched(this);
    wireRowDblClick();
    wireRowLabelClick();
    GUI.setPanelActions({
      save: () => saveToFile(this),
      // For any key a SnapshotTimeline is currently overriding, hand the panel
      // the authored *base* (the value before the override began) so its SAVE
      // commit and dirty count use that, not the live preview — this is what
      // makes a panel edit survive/persist through an override (see
      // SnapshotTimeline.overrideBase and state.ts's snapshot()).
      baseValues: () => allTimelineOverrideBase(this.sketch),
      // Locks are saved state that isn't a tweak value, so the bar cannot see
      // them by comparing value against saved — these two put them through it
      // anyway: the count lights SAVE and REVERT, and revert restores them
      // alongside the values.
      extraUnsaved: () => locksDirty(this) + (this.unsavedRuntime?.() ? 1 : 0),
      revert: () => revertLocks(this),
    });
    GUI.render(() => renderPanel(this));
    if (!document.body.classList.contains("timelines-disabled")) {
      GUI.render(() => renderTimelineWindow(this));
    }
  }

  async launch(sketch: Experiment, canvas: ShaderCanvas, experimentId = ""): Promise<void> {
    this.launching = true;
    try {
      await launchExperiment(this, sketch, canvas, experimentId);
    } finally {
      this.launching = false;
    }
  }

  async refreshShaderUniforms(): Promise<void> {
    await refreshShaderUniformsImpl(this);
  }

  async loadTweaksFile(id: string): Promise<void> {
    await loadTweaksFile(this, id);
  }

  renderDebugControls(canvas: ShaderCanvas): void {
    renderDebugControls(this, canvas);
  }

  get currentPresetName(): string {
    return this.presetVersion;
  }

  presetNames(): string[] {
    return presetNamesImpl(this);
  }

  prevPreset(): void {
    prevPresetImpl(this);
  }

  nextPreset(): void {
    nextPresetImpl(this);
  }

  async commitTweaks(): Promise<void> {
    await commitTweaks(this);
  }

  async saveNewSketch(newId: string, files: Record<string, string>): Promise<void> {
    await saveNewSketch(this, newId, files);
  }

  async saveAutosaveSketch(newId: string, files: Record<string, string>): Promise<void> {
    await saveAutosaveSketch(this, newId, files);
  }

  filePayload(): TweaksFile {
    const versions = { ...getVersions(this) };
    if (this.presetVersion) versions[this.presetVersion] = snapshot(this);
    return tweaksFilePayload(this, versions);
  }

  copyPayload(): TweaksFile {
    return tweaksCopyPayload(this);
  }

  destroy(): void {}
}
