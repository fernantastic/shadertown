import site from "../../site.config.json" with { type: "json" };
import { setupMasterVolume } from "./masterVolume";
import { createValueControl, updateValueControls } from "./valueControl";
import { createToggleControl } from "./toggleControl";
import { createAspectControl } from "./aspectControl";
import { createClipFadeControls, updateClipFadeControls } from "./demoClipFades";
import { DEMO_AUDIO_BUFFER, DemoAudio, DemoAudioMix } from "./demoAudio";
import { createDemoReadiness, type DemoReadinessState } from "./demoReadiness";
import { GUI } from "./thirdparty/tweaks/tweaks/gui";
import { demoAudioFades, demoAudioRange, type DemoAudioSettings, type DemoSketchAudioSettings } from "./demoAudioClip";
import { DEMO_DEFAULT_DURATION, DEMO_DEFAULT_ASPECT, DEMO_MIN_DURATION, DEMO_SKETCH_DEFAULT_FADE, DEMO_DEFAULT_INTERPOLATION, DEMO_AUDIO_TRACK_COUNT, DEMO_AUDIO_DEFAULT_FADE_IN, DEMO_AUDIO_DEFAULT_FADE_OUT, DEMO_DEFAULT_FADE_IN, DEMO_DEFAULT_FADE_OUT } from "./demoDefaults";
import { createVisualSettings } from "./visualSettings";
import { openPlaybackWindow } from "./windowPlayback";
import { createRevisionRow } from "./revisionView";
import { audioSettings, type AudioSettings } from "./utils/audioTextures";
import { createAudioSelector } from "./utils/audioSelector";
import { audioSourceUrl, demoAudioSourceUrl } from "./utils/audioSourceUrl";
import { demoFade } from "./demoFades";
import { DemoEditing, demoDraft } from "./demoEditing";
import { readDemoFile, writeDemoFile } from "./demoFile";
import { DemoHistory } from "./demoHistory";
import { DemoDraftStore, chooseDemoDraft } from "./demoDrafts";
import * as Online from "../online";
import type { DemoUniformEdit } from "./demoUniforms";
import { sampleDemoUniform } from "./demoUniforms";
import { DemoTimeline } from "./demoTimeline";
import { randomUUID } from "../uuid";
import { closePopupOnBackdrop, confirmPopup, confirmUnsavedChanges, showDetailsPopup } from "./popup";
import { openVideoExport } from "./capture/videoExport";
import { downloadBlob, type CaptureSettings, type CaptureAudioTrack } from "./capture/capture";
import { createSketchMetadataSettings, type SketchMetadataChanges } from "./sketchSettings";
import { flattenNested, type TweaksFile } from "./tweaking/utils";
import { UniformParser } from "./UniformParser";
import { openExportPopup } from "./exportPopup";

export interface DemoPlaybackSource {
  loadDemo(): Promise<Online.DemoRecord>;
  loadSketch(id: string): Promise<Online.SketchPackage | null>;
  resolveAudio?(url: string, signal: AbortSignal): Promise<string | Blob>;
}

interface DemoSelectionState {
  clipId: string | null;
  clipIds: string[];
  anchor: string | null;
  keyframe: { itemId: string; key: string; id: string } | null;
  keyframeIds: string[];
  audio: number;
  sketchAudioKey?: string | null;
  sidebar: "intro" | "demo" | "selection" | "audio" | "sketch-audio";
  cleared: boolean;
}

export interface PreparedDemo {
  randomize(mutate: boolean): void;
  uniformPreview(): { index: number; time: number; edits: DemoUniformEdit[] } | null;
  restoreUniformPreview(index: number, edits: DemoUniformEdit[]): void;
  update(sources: Array<Online.SketchPackage | null>, demo: Online.DemoRecord, progress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<void>;
  reset(): void;
  updateAudioMute(item: Online.DemoItem): void;
  has(source: Online.SketchPackage | null, item?: Online.DemoItem): boolean;
  audioReady(index: number, time: number, duration: number): boolean;
  audioStalled(index: number): boolean;
  audioNeedsInteraction(): boolean;
  prepareAudio(index: number, time: number, duration: number, signal: AbortSignal): Promise<void>;
  renderStart(index: number, time: number, duration: number, signal: AbortSignal): Promise<void>;
  activate(index: number, time: number, duration: number, playing?: boolean): void;
  dispose(): void;
  record?(settings: CaptureSettings, onProgress: (frame: number, total: number) => void, signal: { cancelled: boolean }, audio: () => Promise<CaptureAudioTrack[]>): Promise<Blob>;
}

export interface DemoPlayback {
  reportError(message: string): void;
  confirmDeparture(): Promise<boolean>;
  setNavigatingAway(): void;
  status(): string;
  time(): number;
  duration(): number;
  downsample(): number | null;
  maxResolution(): number | null | undefined;
  fade(index?: number, localTime?: number): number;
  playing(): boolean;
  audioMix: NonNullable<import("./ShaderCanvas").ShaderCanvas["demoAudioMix"]>;
  seek(time: number): void;
  setPlaying(playing: boolean): void;
  recordUniforms(index: number, edits: DemoUniformEdit[], autoAdd?: boolean): void;
  editUniforms(action: () => void): void;
  keyframeActive(index: number, key: string): boolean;
  keyframeTime(index: number, key: string): number | undefined;
  toggleKeyframe(index: number, edit: DemoUniformEdit): void;
  item(index: number): Online.DemoItem | undefined;
}

interface DemoHost {
  draftsEnabled: boolean;
  playback(controls: DemoPlayback): void;
  prepare(sources: Array<Online.SketchPackage | null>, demo: Online.DemoRecord, progress: (loaded: number, total: number) => void, signal: AbortSignal, existing?: PreparedDemo | null): Promise<PreparedDemo>;
  resize(): void;
  pause(): void;
  thumbnail(): Promise<Blob | null>;
  flushUniforms(): void;
  visuals(settings: Online.DemoRecord["render"]): void;
  playbackReady?(): void;
  playbackProgress?(): void;
  playbackFinished?(duration: number | null): void;
}

export async function initDemo(id: string | null, host: DemoHost, offline?: DemoPlaybackSource): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const publicToken = id === null || offline ? null : params.get("public");
  const revisionId = params.get("revision");
  const kiosk = Boolean(offline) || params.has("kiosk");
  const showcaseExport = window.parent !== window ? params.get("showcaseExport") : null;
  const player = kiosk || params.has("viewer") || document.body.classList.contains("demo-viewer");
  const loadSketch = (sketchId: string) => offline ? offline.loadSketch(sketchId)
    : publicToken ? Online.loadDemoSketch(publicToken, sketchId) : Online.loadSketch(sketchId);
  const canvasReadiness = createDemoReadiness();
  const overlay = document.createElement("div");
  overlay.className = "demo-buffering demo-readiness-overlay";
  overlay.append(canvasReadiness.element);
  document.getElementById("canvas-parent")!.append(overlay);
  let unsaved = id === null && !offline;
  const newUser = unsaved ? await Online.me() : null;
  if (unsaved && !newUser) { location.href = "/login?return=%2Fnew-demo"; return; }
  let demo: Online.DemoRecord = offline ? await offline.loadDemo().catch(cause => { overlay.remove(); throw cause; }) : id === null ? {
    id: "new-demo", title: "Untitled Demo", note: "", category: "",
    visibility: "private", editableBy: "only_me", className: newUser!.className,
    sectionId: newUser!.sectionId, sectionName: newUser!.sectionName, ownerName: newUser!.displayName,
    owned: true, editable: true, manageable: true, defaultDuration: DEMO_DEFAULT_DURATION,
    fadeInDuration: DEMO_DEFAULT_FADE_IN, fadeOutDuration: DEMO_DEFAULT_FADE_OUT,
    render: { aspect: DEMO_DEFAULT_ASPECT, downsample: null, fixedResolution: null },
    items: [], createdAt: "", updatedAt: "", savedAt: "", thumbnailUrl: "",
  } : await Online.loadDemo(id, publicToken, revisionId).catch(cause => { overlay.remove(); throw cause; });
  if (!player && !offline && demo.id.startsWith("gallery-") && (await Online.me()).guest) {
    unsaved = true;
    demo = { ...demo, id: "new-demo", sourceDemoId: demo.id, owned: true, manageable: true, editable: true,
      visibility: "private", ownerName: (await Online.me()).displayName };
  }
  const rememberDemo = () => {
    try {
      const key = "shaderlibrary-recent-demos";
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      const recent = Array.isArray(stored) ? stored.filter((value): value is string => typeof value === "string" && value !== demo.id) : [];
      localStorage.setItem(key, JSON.stringify([demo.id, ...recent].slice(0, 50)));
    } catch {}
  };
  if (!unsaved && !offline) rememberDemo();
  const readOnly = !demo.editable || !!demo.historical;
  const canEditLocally = !readOnly;
  if (demo.shortId && !offline) {
    const url = new URL(window.location.href);
    url.pathname = `/demo/${encodeURIComponent(demo.shortId)}`;
    history.replaceState(history.state, "", url);
  }
  const audioMix = new DemoAudioMix();
  const demoAudio = Array.from({ length: DEMO_AUDIO_TRACK_COUNT }, (_, index) => new DemoAudio(`demo_audio_${demo.id.replaceAll("-", "_")}${index ? `_${index + 1}` : ""}`, audioMix, () => { if (!player) timeline.refreshWaveforms(); }, !player, offline?.resolveAudio));
  let selectedAudio = 0;
  const readAudio = (index = selectedAudio) => index === 0 ? demo.audio ?? null : demo.extraAudio?.[index - 1] ?? null;
  if (player) {
    const total = Math.max(DEMO_MIN_DURATION, demo.items.reduce((sum, item) => sum + (item.duration ?? demo.defaultDuration), 0));
    demoAudio.forEach((audio, index) => audio.sync(readAudio(index), 0, false, 0, total, 1, true));
  }
  const [user, sections, categories, classes] = player ? [null, [], [], []] as const : publicToken ? [await Online.me().catch(() => null), [], [], []] as const : await Promise.all([Online.me(), Online.sections(), Online.categories(), Online.classes()]);
  const canExport = user?.role !== "visitor" || demo.owned;
  let draftStore = !readOnly && host.draftsEnabled && user && !publicToken && !demo.historical ? new DemoDraftStore(user.username, demo.id) : null;
  const pendingDraft = draftStore?.read();
  let recoveryReady = false;
  const writeAudio = (settings: DemoAudioSettings | null, index = selectedAudio) => {
    if (index === 0) demo.audio = settings;
    else {
      demo.extraAudio = [demo.extraAudio?.[0] ?? null, demo.extraAudio?.[1] ?? null];
      demo.extraAudio[index - 1] = settings;
    }
  };
  const names = new Map<string, string>();
  const sketchSummaries = new Map<string, Online.SketchSummary>();
  const panel = document.createElement("div");
  panel.id = "demo-panel";
  panel.className = "gui_root gui_panel";
  const toolbar = document.createElement("div");
  toolbar.className = "code-header-row";
  const slots = document.createElement("div");
  slots.className = "html demo-slots";
  const status = document.createElement("div");
  status.className = "demo-status";
  status.setAttribute("role", "status");
  const play = document.createElement("button");
  const playIcon = document.createElement("span");
  playIcon.className = "icon";
  playIcon.setAttribute("aria-hidden", "true");
  play.append(playIcon);
  const updatePlay = (active: boolean, buffering = false) => {
    play.title = buffering ? "Cancel buffering" : active ? "Pause demo" : "Play demo";
    play.setAttribute("aria-label", play.title);
    if (active || buffering) {
      delete playIcon.dataset.icon;
      playIcon.textContent = "\u275a\u275a";
    } else {
      playIcon.dataset.icon = "symbol play";
      playIcon.textContent = "";
    }
  };
  updatePlay(false);
  const restart = document.createElement("button");
  restart.title = "Restart demo";
  restart.setAttribute("aria-label", restart.title);
  const restartIcon = document.createElement("span");
  restartIcon.className = "timecontrols-restart-icon";
  restartIcon.setAttribute("aria-hidden", "true");
  restart.append(restartIcon);
  restart.onclick = () => { clearDemoSelection(); void seek(0); };
  const save = document.createElement("button");
  save.id = "demo-save";
  save.className = "code-sketch-save";
  save.textContent = "Save";
  save.disabled = true;
  if (readOnly) save.title = "Viewing in Read-Only. Click Save As to make your own version";
  save.hidden = false;
  const settings = document.createElement("button");
  const settingsIcon = document.createElement("span");
  settingsIcon.className = "icon-label";
  settingsIcon.dataset.icon = "symbol gear settings preferences";
  settings.append(settingsIcon, "Demo settings");
  const exportVideo = document.createElement("button");
  exportVideo.textContent = "Export Video";
  exportVideo.hidden = true;
  const sidebar = document.createElement("div");
  sidebar.id = "code-sketch-view";
  const demoSettings = document.createElement("div");
  const demoOverview = document.createElement("div");
  demoOverview.className = "demo-selection-details";
  const overviewDetails = document.createElement("div");
  const overviewTitle = document.createElement("h2");
  overviewTitle.textContent = demo.title;
  const overviewNote = document.createElement("p");
  overviewNote.textContent = demo.note;
  const overviewAuthor = document.createElement("p");
  overviewAuthor.textContent = demo.ownerName;
  overviewDetails.append(overviewTitle, overviewNote, overviewAuthor);
  demoOverview.append(overviewDetails);
  const demoIntro = document.createElement("div");
  const selectionDetails = document.createElement("div");
  selectionDetails.className = "demo-selection-details";
  selectionDetails.hidden = true;
  sidebar.append(demoOverview, demoIntro, demoSettings, selectionDetails);
  let sidebarMode: DemoSelectionState["sidebar"] = "intro";
  let selectedSketchAudioKey: string | null = null;
  let sidebarSelectionKey = "";
  let sidebarItem: Online.DemoItem | null = null;
  let multipleKeyframeRefresh: (() => void) | null = null;
  let audioSelector: ReturnType<typeof createAudioSelector> | null = null;
  document.getElementById("code-content")!.replaceChildren(sidebar);
  const sidebarSettings = document.getElementById("code-sketch") as HTMLButtonElement;
  document.getElementById("code-sketch-label")!.textContent = "demo settings";
  sidebarSettings.onclick = () => settings.click();
  const more = document.getElementById("code-more") as HTMLButtonElement;
  const moreMenu = document.getElementById("code-more-menu")!;
  const menuIcons = new Map([...moreMenu.querySelectorAll<HTMLButtonElement>("button[id]")].map(button => [
    button.id, button.querySelector(".icon-label"),
  ] as const));
  const settingsRow = document.getElementById("code-settings-row")!;
  const sidebarSave = document.createElement("button");
  sidebarSave.id = "demo-sidebar-save";
  sidebarSave.type = "button";
  sidebarSave.className = "code-tab code-sketch-save";
  const saveIcon = document.querySelector("#code-save-sketch .icon-label");
  if (saveIcon) sidebarSave.append(saveIcon.cloneNode(true));
  sidebarSave.append("Save demo");
  sidebarSave.hidden = false;
  sidebarSave.disabled = true;
  sidebarSave.title = save.title;
  sidebarSave.onclick = () => save.click();
  if (!readOnly) settingsRow.replaceChildren(more, sidebarSettings, sidebarSave);
  else settingsRow.replaceChildren(more, sidebarSave);
  settingsRow.hidden = false;
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  const closeMore = () => { moreMenu.hidden = true; more.setAttribute("aria-expanded", "false"); };
  more.onclick = () => { moreMenu.hidden = !moreMenu.hidden; more.setAttribute("aria-expanded", String(!moreMenu.hidden)); };
  document.addEventListener("pointerdown", event => { if (!(event.target as Element).closest("#code-more, #code-more-menu")) closeMore(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeMore(); });
  let settingsApply: HTMLButtonElement | null = null;
  let invalidDefaultDuration: string | null = null;
  const invalidDurations = new Map<string, string>();
  const invalidFades = new Map<string, string>();
  let saving = false;
  let pendingSave: Promise<void> | null = null;
  let navigationConfirmation: Promise<boolean> | null = null;
  let buffer: PreparedDemo | null = null;
  const editing = new DemoEditing(demo);
  let readSelection: () => DemoSelectionState | null = () => null;
  let selectionHistoryReady = false;
  let lastSelectionHistory = "";
  const historySnapshot = () => ({
    selection: readSelection(),
    draft: { ...demoDraft(demo), title: demo.title, note: demo.note, category: demo.category, className: demo.className },
    invalidDefaultDuration,
    invalidDurations: [...invalidDurations],
    invalidFades: [...invalidFades],
    uniformPreview: buffer?.uniformPreview() ?? null,
  });
  const demoHistory = new DemoHistory(historySnapshot(), 200);
  let restoringHistory = false;
  let pointerHistoryGroup: object | null = null;
  let fieldHistoryGroup: object | null = null;
  let uniformPointer: number | null = null;
  const beginHistoryGesture = (event: PointerEvent) => {
    pointerHistoryGroup = {};
    if (event.target instanceof Element && !event.target.closest(".tweak_keyframe, .demo-keyframe-reminder") && event.target.closest("#dev-panel .number_row, #dev-panel .slider_row, #dev-panel .vector_row, #dev-panel .point2d_row, #dev-panel .scrubber_slider_row")) {
      uniformPointer = event.pointerId;
    }
  };
  const endHistoryGesture = () => {
    if (uniformPointer !== null) host.flushUniforms();
    uniformPointer = null;
    pointerHistoryGroup = null;
    fieldHistoryGroup = document.activeElement?.matches("input, textarea, select, [contenteditable]") ? {} : null;
  };
  const focusHistoryField = (event: FocusEvent) => {
    fieldHistoryGroup = event.target instanceof Element && event.target.matches("input, textarea, select, [contenteditable]") ? {} : null;
  };
  document.addEventListener("pointerdown", beginHistoryGesture, true);
  document.addEventListener("pointerup", endHistoryGesture);
  document.addEventListener("pointercancel", endHistoryGesture);
  window.addEventListener("blur", endHistoryGesture);
  document.addEventListener("focusin", focusHistoryField);
  window.addEventListener("pagehide", () => {
    document.removeEventListener("pointerdown", beginHistoryGesture, true);
    document.removeEventListener("pointerup", endHistoryGesture);
    document.removeEventListener("pointercancel", endHistoryGesture);
    window.removeEventListener("blur", endHistoryGesture);
    document.removeEventListener("focusin", focusHistoryField);
  }, { once: true });
  const menuAction = (title: string, action: () => void, hidden = false, sketchAction?: string) => {
    const button = document.createElement("button");
    button.className = "code-tab";
    button.textContent = title;
    const icon = sketchAction ? menuIcons.get(sketchAction) : null;
    if (icon) button.prepend(icon.cloneNode(true));
    button.hidden = hidden;
    button.onclick = () => { closeMore(); action(); };
    return button;
  };
  let navigatingAway = false;
  const navigate = (url: URL | string) => { location.href = String(url); };
  const copy = async (action: "fork" | "save_as") => {
    if (saving || loading || preparing || exporting || timeline.interacting) return;
    host.flushUniforms();
    stop();
    if (!user) { navigate(`/login?return=${encodeURIComponent(location.pathname + location.search)}`); return; }
    if (invalidDefaultDuration !== null || invalidDurations.size || invalidFades.size) { status.textContent = "Correct invalid values before copying"; return; }
    saving = true;
    syncDirty();
    try {
      const submitted = demoDraft(demo);
      if (action === "save_as" && !demo.owned) {
        const sketchIds = [...new Set(submitted.items.flatMap(item => item.sketchId ? [item.sketchId] : []))];
        const sketches = await Promise.all(sketchIds.map(id => Online.loadSketch(id)));
        const forkCount = sketches.filter(sketch => !sketch.owned).length;
        if (forkCount && !await confirmPopup("Save As", `${forkCount} ${forkCount === 1 ? "sketch will" : "sketches will"} be forked to your account. Continue with Save As?`, "Save As")) return;
      }
      const result = await Online.copyDemo(demo.id, action, submitted, demo.revisionId);
      if (!editing.matches(demo, submitted)) { status.textContent = "Copy saved; newer changes remain in this demo"; window.open(`/demo/${result.shortId ?? result.id}`, "_blank"); return; }
      syncDirty();
      navigatingAway = true;
      navigate(`/demo/${result.shortId ?? result.id}`);
    } catch (cause) { report(cause); }
    finally { saving = false; syncDirty(); }
  };
  if (readOnly) {
    demoIntro.className = "demo-edit-sketch demo-readonly-notice";
    const notice = document.createElement("p");
    notice.textContent = "Viewing in read-only mode.";
    const notice2 = document.createElement("p");
    notice2.textContent = "Use Save As to make your own version.";
    const saveAs = document.createElement("button");
    saveAs.textContent = "Save As";
    saveAs.onclick = () => { void copy("save_as"); };
    demoIntro.append(notice, notice2, saveAs);
  }
  const showRevisions = async () => {
    stop();
    const scrim = document.getElementById("revision-scrim")!;
    const list = document.getElementById("revision-list")!;
    document.getElementById("revision-close")!.onclick = () => { scrim.hidden = true; };
    scrim.hidden = false;
    list.replaceChildren();
    try {
      for (const revision of await Online.listDemoRevisions(demo.id)) {
        list.append(createRevisionRow(revision, () => {
          const url = new URL(location.href);
          url.searchParams.set("revision", revision.id);
          navigate(url);
        }));
      }
    } catch (cause) { list.textContent = cause instanceof Error ? cause.message : String(cause); }
  };
  const exportJSON = () => {
    if (import.meta.env.MODE === "demo-archive") return;
    if (!canExport) return;
    host.flushUniforms();
    if (invalidDefaultDuration !== null || invalidDurations.size || invalidFades.size) { status.textContent = "Correct invalid values before exporting"; return; }
    const name = demo.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "demo";
    downloadBlob(new Blob([writeDemoFile(demo)], { type: "application/json" }), `${name}.json`);
  };
  const importJSON = () => {
    if (!canEditLocally || preparing || loading || saving || exporting || timeline.interacting) return;
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.hidden = true;
    input.oncancel = () => input.remove();
    input.onchange = async () => {
      const file = input.files?.[0];
      input.remove();
      if (!file) return;
      try {
        const imported = readDemoFile(await file.text());
        if (!canEditLocally || preparing || loading || saving || exporting || timeline.interacting) throw new Error("Wait for the current operation before importing");
        host.flushUniforms();
        syncDirty();
        stop();
        const permissions = { visibility: demo.visibility, editableBy: demo.editableBy, sectionId: demo.sectionId, className: demo.className };
        Object.assign(demo, imported, permissions);
        if (demo.category && !categories.some(category => category.id === demo.category)) demo.category = "";
        invalidDefaultDuration = null;
        invalidDurations.clear();
        invalidFades.clear();
        selectedKeyframe = null;
        sidebarSelectionKey = "";
        pointerHistoryGroup = null;
        fieldHistoryGroup = null;
        timeline.clearSelection(false);
        host.visuals(demo.render);
        markDirty();
        settings.click();
        document.getElementById("header-editing-name")!.textContent = demo.title;
        await seek(Math.min(currentTime, totalDuration()));
      } catch (cause) { report(cause); }
    };
    document.body.append(input);
    input.click();
  };
  const renderMoreMenu = () => moreMenu.replaceChildren(
    menuAction("Save As", () => { void copy("save_as"); }, unsaved, "code-save-as"),
    menuAction("Fork", () => { void copy("fork"); }, true),
    menuAction("get video", () => exportVideo.click(), !canExport, "code-capture"),
    menuAction("Revisions", () => { void showRevisions(); }, !demo.owned || !!publicToken || unsaved, "code-revisions"),
    menuAction("pop out", () => { openPlaybackWindow(demo.render?.aspect); }, false, "code-pop-out"),
    menuAction("export zip", () => {
      host.flushUniforms();
      openExportPopup({ single: { ...demo, type: "demo", loadDemo: async () => structuredClone(demo) } });
    }, player || (!demo.owned && user?.role !== "admin"), "code-export"),
    menuAction("Export JSON", exportJSON, true, "code-export"),
    menuAction("Import JSON", importJSON, true, "code-save-as"),
  );
  renderMoreMenu();
  const timeDisplay = document.createElement("output");
  timeDisplay.className = "tl-time";
  const readiness = createDemoReadiness();
  const fit = document.createElement("button");
  fit.textContent = "Zoom All";
  fit.onclick = () => timeline.fit();
  const fitSketch = document.createElement("button");
  fitSketch.textContent = "Zoom to Sketch";
  fitSketch.hidden = true;
  fitSketch.onclick = () => timeline.fitSketch(selected);
  const zoom = document.createElement("input");
  zoom.type = "range";
  zoom.min = "10";
  zoom.max = "200";
  zoom.value = "48";
  zoom.setAttribute("aria-label", "Timeline zoom");
  zoom.oninput = () => timeline.zoomToPlayhead(zoom.valueAsNumber);
  const transport = document.createElement("div");
  transport.className = "demo-transport";
  const mute = document.createElement("button");
  mute.type = "button";
  const muteIcon = document.createElement("span");
  muteIcon.className = "icon";
  muteIcon.setAttribute("aria-hidden", "true");
  mute.append(muteIcon);
  const actions = document.createElement("div");
  actions.className = "demo-actions";
  const separator = document.createElement("span");
  separator.className = "demo-action-separator";
  separator.setAttribute("aria-hidden", "true");
  transport.append(restart, play, separator, mute, separator.cloneNode(), readiness.element, separator.cloneNode());
  actions.append(timeDisplay, save, settings, exportVideo);
  setupMasterVolume(mute);
  const timelineControls = document.createElement("div");
  timelineControls.className = "demo-timeline-controls";
  timelineControls.append(fit, fitSketch, zoom);
  toolbar.append(transport, actions, timelineControls);
  const fixedHeader = document.createElement("div");
  fixedHeader.className = "html demo-header";
  fixedHeader.append(toolbar);
  const content = document.createElement("div");
  content.className = "html demo-content";
  panel.append(fixedHeader, content, slots, status);
  const resizeHandle = document.createElement("div");
  resizeHandle.id = "demo-panel-resize-handle";
  resizeHandle.setAttribute("role", "separator");
  resizeHandle.setAttribute("aria-label", "Resize demo timeline");
  resizeHandle.setAttribute("aria-orientation", "horizontal");
  resizeHandle.tabIndex = 0;
  document.getElementById("app-content")!.append(resizeHandle, panel);
  let selected = -1;
  let selectionCleared = true;
  let selectedClipId: string | null = null;
  const selectedClipIds = new Set<string>();
  let clipSelectionAnchor: string | null = null;
  let selectedKeyframe: { itemId: string; key: string; id: string } | null = null;
  let generation = 0;
  let playing = false;
  let dirty = false;
  let loading = false;
  let exporting = false;
  let preparing: AbortController | null = null;
  let audioBuffering: AbortController | null = null;
  let playbackAudio: AbortController | null = null;
  let wantsPlayback = false;
  let shaderFailure: string | null = null;
  const sketchLoadErrors = new Map<string, string>();
  const renderErrors = new Set<string>();
  const loadPlaybackSketch = async (id: string) => {
    try {
      const sketch = await loadSketch(id);
      sketchLoadErrors.delete(id);
      return sketch;
    } catch (cause) {
      if (showcaseExport) throw new Error(`${id}: ${cause instanceof Error ? cause.message : String(cause)}`);
      if (offline) sketchLoadErrors.set(id, cause instanceof Error ? cause.message : String(cause));
      return null;
    }
  };
  const playbackErrors = () => {
    const errors = [...sketchLoadErrors.values(), ...renderErrors];
    if (shaderFailure) errors.unshift(shaderFailure);
    for (const [index, audio] of demoAudio.entries()) {
      if (audio.errorMessage) errors.push(`Audio ${index + 1}: ${audio.errorMessage}`);
    }
    return errors;
  };
  const showPlaybackErrors = () => {
    const errors = playbackErrors();
    if (errors.length) void showDetailsPopup("Error", errors);
  };
  readiness.error.onclick = showPlaybackErrors;
  canvasReadiness.error.onclick = showPlaybackErrors;
  const loadedSketches = new Map<string, Online.SketchPackage | null>();
  const sketchAudioSettings = new WeakMap<Online.SketchPackage, { key: string; name: string; settings: AudioSettings }[]>();
  const sketchAudioRows = new Map<string, { key: string; name: string; audio: DemoAudio; base: AudioSettings; settings: DemoSketchAudioSettings }[]>();

  function syncSketchAudioRows(): void {
    if (player) return;
    const previous = new Map(sketchAudioRows);
    sketchAudioRows.clear();
    for (const item of demo.items) {
      const source = item.sketchId ? loadedSketches.get(item.sketchId) : null;
      if (!source) continue;
      let uniforms = sketchAudioSettings.get(source);
      if (!uniforms) {
        const tweaks = source.tweaks as Partial<TweaksFile>;
        const variations = tweaks.variations ?? {};
        const remembered = sessionStorage.getItem(`tweaks_selected:${source.id}`) ?? "";
        const variation = variations[remembered] ?? variations[tweaks.main ?? ""] ?? Object.values(variations)[0];
        const values = flattenNested(variation?.sketch ?? tweaks.baseline?.sketch ?? {});
        uniforms = new UniformParser(source.shader).textures.filter(texture => texture.name.startsWith("u_audio_")).map(texture => ({
          key: `${texture.folder} / ${texture.name}`,
          name: texture.name,
          settings: audioSettings(values[`${texture.folder} / ${texture.name}`] ?? texture.defaultKey),
        }));
        sketchAudioSettings.set(source, uniforms);
      }
      if (!uniforms.length) continue;
      const oldRows = previous.get(item.id) ?? [];
      const rows = uniforms.map(({ key, name, settings: base }) => {
        const settings = item.audioOverrides?.[key] ?? base;
        const existing = oldRows.find(row => row.key === key && row.settings.source === settings.source);
        const audio = existing?.audio ?? new DemoAudio(`demo_sketch_audio:${item.id}:${name}`, null, () => timeline.refreshWaveforms(), true);
        return { key, name, audio, base, settings };
      });
      for (const row of oldRows) if (!rows.some(next => next.audio === row.audio)) row.audio.dispose();
      previous.delete(item.id);
      sketchAudioRows.set(item.id, rows);
    }
    for (const rows of previous.values()) for (const { audio } of rows) audio.dispose();
  }
  let currentTime = 0;
  let playbackFrame = 0;
  let seekQueue = Promise.resolve();
  const totalDuration = () => Math.max(DEMO_MIN_DURATION, demo.items.reduce((sum, item) => sum + duration(item), 0));
  const updateReadiness = () => {
    let state: DemoReadinessState = "loading";
    let label = "Loading shaders";
    const position = currentTime >= totalDuration() ? 0 : currentTime;
    if (playbackErrors().length) {
      state = "error";
      label = "Error";
    } else if (preparing || loading) {
      label = "Loading shaders";
    } else if (!demo.items.length) {
      state = "idle";
      label = "No clips";
    } else if (audioBuffering) {
      label = "Buffering";
    } else if (!playing && demoAudio.some(audio => audio.bufferFraction(position, DEMO_AUDIO_BUFFER) < 1)) {
      label = "Loading audio";
    } else if (buffer) {
      state = "ready";
      label = "Ready";
    }
    readiness.update(state, label);
    canvasReadiness.update(state, label);
    const hidden = player
      ? state === "ready" || state === "idle" || label === "Loading audio" && audioMix.needsInteraction
      : !(preparing || loading || audioBuffering);
    if (overlay.hidden !== hidden) overlay.hidden = hidden;
  };
  const readinessTimer = window.setInterval(() => { updateReadiness(); timeline.refreshAudioStatus(); }, 150);
  window.addEventListener("pagehide", () => window.clearInterval(readinessTimer), { once: true });
  const timeline = new DemoTimeline({
    items: () => demo.items,
    duration: item => duration(item),
    sketch: id => sketchSummaries.get(id),
    selectable: () => !readOnly,
    selected: () => selectionCleared || selectedKeyframe || sidebarMode === "audio" ? -1 : demo.items.findIndex(item => item.id === selectedClipId),
    clipSelected: index => {
      if (selectionCleared || selectedKeyframe || sidebarMode !== "selection" || !selectedClipId) return false;
      const item = demo.items[index];
      return !!item && (selectedClipIds.has(selectedClipId) ? selectedClipIds.has(item.id) : item.id === selectedClipId);
    },
    playing: () => playing,
    togglePlaying: () => { void togglePlaying(); },
    selectedKeyframe: () => selectedKeyframe?.id ?? null,
    audioSource: index => readAudio(index)?.source ?? null,
    audioClip: index => readAudio(index) !== null,
    sidebarResized: () => scheduleViewSave(),
    audioMuted: index => !!readAudio(index)?.muted,
    toggleAudioMute: index => {
      const settings = readAudio(index);
      if (!settings || !canEditLocally || preparing || loading || exporting) return;
      writeAudio({ ...settings, muted: settings.muted ? undefined : true }, index);
      recordMuteChange();
    },
    audioRange: (index, total) => demoAudioRange(readAudio(index), total),
    audioFade: (index, field) => demoAudioFades(readAudio(index))[field],
    changeAudioFade: (index, field, value) => {
      const settings = readAudio(index);
      if (!settings || !canEditLocally) return;
      openAudioClip(index);
      const fades = { ...demoAudioFades(settings), [field]: value };
      writeAudio({ ...settings, ...fades, fadeInOut: fades.fadeInDuration > 0 || fades.fadeOutDuration > 0 }, index);
      markDirty();
      void previewTime();
    },
    resizeAudio: (index, start, duration, sourceOffset) => {
      const settings = readAudio(index);
      if (!settings || !canEditLocally) return;
      openAudioClip(index);
      writeAudio({ ...settings, startTime: start, duration: duration === null ? settings.duration : duration, sourceOffset: sourceOffset ?? settings.sourceOffset }, index);
      markDirty();
    },
    addSketch: () => add.click(),
    sketchAudioLabelItem: () => selectedClipId ?? demo.items[selected]?.id ?? null,
    sketchAudioRows: item => (sketchAudioRows.get(item.id) ?? []).map(({ key, name, audio, settings }) => ({
      name,
      selected: sidebarMode === "sketch-audio" && selectedClipId === item.id && selectedSketchAudioKey === key,
      select: () => openSketchAudioClip(item, key),
      loop: settings.loop,
      muted: !!settings.muted || !!item.mutedAudioUniforms?.includes(name),
      toggleMute: () => {
        if (!canEditLocally || preparing || loading || exporting) return;
        const muted = new Set(item.mutedAudioUniforms);
        if (settings.muted || muted.has(name)) {
          muted.delete(name);
          if (settings.muted && item.audioOverrides) delete item.audioOverrides[key].muted;
        } else {
          muted.add(name);
        }
        if (muted.size) item.mutedAudioUniforms = [...muted];
        else delete item.mutedAudioUniforms;
        buffer?.updateAudioMute(item);
        recordMuteChange();
      },
      waveform: () => audio.waveform,
      request: (start, end) => {
        if (end > start) audio.sync(settings, 0, playing, 0, 0, 1, sketchWaveformsSuspended());
        audio.requestWaveform(start, end, settings.loop);
      },
    })),
    audioWaveform: index => demoAudio[index].waveform,
    requestAudioWaveform: (index, start, end, loop) => demoAudio[index].requestWaveform(start, end, loop),
    audioStatus: index => demoAudio[index].clipStatus,
    audioLoop: index => readAudio(index)?.loop ?? false,
    audioSelected: index => sidebarMode === "audio" && selectedAudio === index,
    selectAudio: index => openAudioClip(index),
    addAudio: index => addAudioClip(index),
    editable: () => canEditLocally && !preparing && !loading && !exporting,
    beginEdit: () => {
      if (!canEditLocally || preparing || loading || exporting) return false;
      stop();
      renderSlots();
      return true;
    },
    selectKeyframes: frames => {
      if (readOnly) return;
      if (!frames.length) { clearDemoSelection(); return; }
      selectedClipId = null;
      selectionCleared = false;
      sidebarMode = "selection";
      const first = frames[0];
      selectedKeyframe = first ? { itemId: first.itemId, key: first.key, id: first.id } : null;
      renderSlots();
    },
    removeKeyframes: ids => {
      if (!canEditLocally) return;
      for (const item of demo.items) {
        for (const [key, frames] of Object.entries(item.keyframes ?? {})) {
          item.keyframes![key] = frames.filter(frame => !ids.has(frame.id));
          if (!item.keyframes![key].length) delete item.keyframes![key];
        }
      }
      selectedKeyframe = null;
      markDirty();
      void seek(currentTime);
    },
    moveKeyframes: (frames, delta, clone) => {
      if (!canEditLocally || !frames.length) return [];
      selectionCleared = false;
      const movingIds = new Set(frames.map(frame => frame.id));
      const edits = frames.map(selection => {
        const item = demo.items.find(item => item.id === selection.itemId);
        const channel = item?.keyframes?.[selection.key];
        const frame = channel?.find(frame => frame.id === selection.id);
        const time = selection.time + delta;
        return { item, channel, frame, time, selection };
      });
      if (edits.some(edit => !edit.frame || !edit.channel || edit.time < 0)) return [];
      const replaced = new Set(edits.flatMap(edit => edit.channel!.filter(frame => (clone || !movingIds.has(frame.id)) && Math.abs(frame.time - edit.time) < 0.0005).map(frame => frame.id)));
      for (const channel of new Set(edits.map(edit => edit.channel!))) {
        for (let index = channel.length - 1; index >= 0; index--) {
          if (replaced.has(channel[index].id)) channel.splice(index, 1);
        }
      }
      const ids: string[] = [];
      for (const edit of edits) {
        if (clone) {
          const copy = { ...edit.frame!, id: randomUUID(), time: edit.time, value: structuredClone(edit.frame!.value) };
          edit.channel!.push(copy);
          ids.push(copy.id);
        } else {
          edit.frame!.time = edit.time;
          ids.push(edit.frame!.id);
        }
        edit.channel!.sort((a, b) => a.time - b.time);
      }
      sidebarMode = "selection";
      const first = frames[0];
      selectedClipId = null;
      selectedKeyframe = { itemId: first.itemId, key: first.key, id: ids[0] };
      if (delta !== 0 || clone) markDirty();
      const index = demo.items.findIndex(item => item.id === first.itemId);
      void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + first.time + delta, index);
      return ids;
    },
    swapSketches: (first, second) => {
      selectionCleared = false;
      const from = demo.items.findIndex(item => item.id === first.id);
      const to = demo.items.findIndex(item => item.id === second.id);
      if (!canEditLocally || from < 0 || to < 0 || from === to) return;
      [demo.items[from], demo.items[to]] = [demo.items[to], demo.items[from]];
      selectClip(first);
      markDirty();
      void preview(to);
    },
    moveSketch: (item, boundary) => {
      host.flushUniforms();
      const from = demo.items.findIndex(clip => clip.id === item.id);
      if (!canEditLocally || from < 0 || boundary < 0 || boundary > demo.items.length) return;
      const to = boundary > from ? boundary - 1 : boundary;
      if (from === to) return;
      demo.items.splice(from, 1);
      demo.items.splice(to, 0, item);
      selectClip(item);
      markDirty();
      void preview(to);
    },
    fade: (field, item) => (item ?? demo)[field] ?? 0,
    changeFade: (field, nextDuration, item) => {
      if (!canEditLocally) return;
      const owner = item ?? demo;
      const invalid = invalidFades.delete(JSON.stringify([item?.id ?? null, field]));
      if (item) selectClip(item);
      if ((owner[field] ?? 0) !== nextDuration || invalid) {
        owner[field] = nextDuration;
        markDirty();
      }
      const label = `${item ? "Sketch" : "Demo"} ${field === "fadeInDuration" ? "fade in" : "fade out"} (seconds)`;
      const input = panel.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) ?? sidebar.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (input) input.value = String(Number(nextDuration.toFixed(3)));
      const index = item ? demo.items.indexOf(item) : -1;
      const offset = demo.items.slice(0, Math.max(0, index)).reduce((sum, clip) => sum + duration(clip), 0);
      void seek(item ? Math.max(offset, Math.min(offset + duration(item), currentTime)) : currentTime, item ? index : undefined);
    },
    resizeSketch: (item, nextDuration, stretch) => {
      selectionCleared = false;
      const index = demo.items.findIndex(clip => clip.id === item.id);
      const current = demo.items[index];
      if (!canEditLocally || !current) return;
      selectClip(current);
      if (Math.abs(duration(current) - nextDuration) > 0.000001) {
        const previousDuration = duration(current);
        current.duration = Math.max(0.25, nextDuration);
        if (stretch) for (const frames of Object.values(current.keyframes ?? {})) for (const frame of frames) frame.time *= current.duration / previousDuration;
        markDirty();
      }
      const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
      void seek(Math.max(offset, Math.min(offset + duration(current), currentTime)), index);
    },
    addKeyframe: (item, key, time) => {
      if (!canEditLocally) return;
      host.flushUniforms();
      const frames = item.keyframes?.[key];
      if (!frames) return;
      const value = sampleDemoUniform(frames, time);
      if (value === undefined) return;
      let frame = frames.find(frame => Math.abs(frame.time - time) < 0.0005);
      if (!frame) {
        frame = { id: randomUUID(), time, value, interpolation: DEMO_DEFAULT_INTERPOLATION };
        frames.push(frame);
        frames.sort((a, b) => a.time - b.time);
        markDirty();
      }
      selectFrame(item, key, frame);
      const index = demo.items.indexOf(item);
      void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + time, index);
    },
    selectKeyframe: (item, key, frame) => {
      if (!readOnly) {
        selectionCleared = false;
        sidebarMode = "selection";
        selectedClipId = null;
        selectedKeyframe = { itemId: item.id, key, id: frame.id };
      }
      const index = demo.items.indexOf(item);
      void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + frame.time, index);
    },
    selectSketch: (item, modifiers) => {
      if (readOnly) return;
      selectionCleared = false;
      host.flushUniforms();
      stop();
      if (modifiers?.range || modifiers?.additive) {
        selectClipWithModifiers(item, modifiers);
        renderSlots();
        return;
      }
      selectClip(item);
      const index = demo.items.indexOf(item);
      const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
      void show(index, generation, Math.max(0, Math.min(duration(item), currentTime - offset))).catch(report);
    },
    seek: (time, selectSketch) => {
      if (preparing) return;
      if (selectSketch) selectSketchAtTime(time);
      void seek(time);
    },
    assign: item => { if (canEditLocally && !playing && !preparing) pick(item); },
  });
  readSelection = () => {
    const keyframeIds = selectedKeyframe ? timeline.selectedKeyframes().map(frame => frame.id) : [];
    if (selectedKeyframe && !keyframeIds.includes(selectedKeyframe.id)) keyframeIds.splice(0, keyframeIds.length, selectedKeyframe.id);
    return {
      clipId: selectedClipId,
      clipIds: selectedClips().map(item => item.id),
      anchor: clipSelectionAnchor,
      keyframe: selectedKeyframe,
      keyframeIds,
      audio: selectedAudio,
      sketchAudioKey: sidebarMode === "sketch-audio" ? selectedSketchAudioKey : null,
      sidebar: sidebarMode,
      cleared: selectionCleared,
    };
  };
  content.append(timeline.container);
  fixedHeader.append(timeline.header);
  const timelineFooter = document.createElement("div");
  timelineFooter.className = "html demo-footer";
  timelineFooter.append(timeline.footer);
  content.after(timelineFooter);
  let viewStorageKey = `${site.slug}:demo-view:${user?.username ?? "public"}:${demo.id}`;
  let viewReady = false;
  let restoredTimeline: ReturnType<typeof timeline.viewState> | null = null;
  let viewSaveTimer = 0;
  const saveView = () => {
    if (!viewReady) return;
    try {
      localStorage.setItem(viewStorageKey, JSON.stringify({ time: currentTime, timeline: timeline.viewState(), selectedClipId, selectedKeyframe, selectedAudio, selectedSketchAudioKey, sidebarMode, selectionCleared }));
    } catch { }
  };
  const scheduleViewSave = () => {
    if (!viewReady) return;
    window.clearTimeout(viewSaveTimer);
    viewSaveTimer = window.setTimeout(saveView, 150);
  };
  timeline.container.addEventListener("demo-view-change", scheduleViewSave);
  timeline.scroll.addEventListener("scroll", scheduleViewSave);
  content.addEventListener("scroll", scheduleViewSave);
  window.addEventListener("pagehide", () => { window.clearTimeout(viewSaveTimer); saveView(); }, { once: true });
  panel.addEventListener("wheel", event => {
    if (event.ctrlKey) timeline.zoomWheel(event);
  }, { capture: true, passive: false });
  const sketchWaveformsSuspended = () => wantsPlayback || playing || exporting || loading || !!preparing;
  let sketchWaveformsWereSuspended = false;
  const updateTime = (time: number) => {
    const suspended = sketchWaveformsSuspended();
    if (suspended !== sketchWaveformsWereSuspended) {
      sketchWaveformsWereSuspended = suspended;
      if (sketchAudioRows.size) timeline.refreshWaveforms();
    }
    currentTime = Math.max(0, Math.min(totalDuration(), time));
    timeline.update(currentTime);
    const activeVolume = demoAudio.reduce((sum, _, index) => {
      const settings = readAudio(index);
      const range = demoAudioRange(settings, totalDuration());
      return sum + (settings?.source && !settings.muted && currentTime >= range.start && currentTime < range.end ? settings.volume : 0);
    }, 0);
    const headroom = 0.94 / Math.max(1, activeVolume);
    const fade = demoFade(currentTime, totalDuration(), demo.fadeInDuration, demo.fadeOutDuration);
    demoAudio.forEach((audio, index) => audio.sync(readAudio(index), currentTime, playing, fade, totalDuration(), headroom, wantsPlayback || exporting || loading || !!preparing));
    timeDisplay.textContent = `${currentTime.toFixed(3)} / ${totalDuration().toFixed(3)} s`;
    syncSidebar();
    if (!playing) scheduleViewSave();
  };
  // A gallery project can be saved as-is, but opening it isn't an edit
  // and shouldn't trigger an unsaved-changes warning on navigation.
  const canSaveGalleryCopy = () => unsaved && demo.sourceDemoId?.startsWith("gallery-");
  const syncDirty = () => {
    for (const id of invalidDurations.keys()) if (!demo.items.some(item => item.id === id)) invalidDurations.delete(id);
    for (const key of invalidFades.keys()) {
      const [id] = JSON.parse(key) as [string | null, string];
      if (id !== null && !demo.items.some(item => item.id === id)) invalidFades.delete(key);
    }
    if (!restoringHistory) {
      const snapshot = historySnapshot();
      if (selectionHistoryReady) demoHistory.record(snapshot, pointerHistoryGroup ?? fieldHistoryGroup);
      else demoHistory.replace(snapshot);
      lastSelectionHistory = JSON.stringify(snapshot.selection);
    }
    dirty = editing.dirty(demo) || invalidDefaultDuration !== null || invalidDurations.size > 0 || invalidFades.size > 0;
    if (recoveryReady && draftStore && canEditLocally) {
      if (!dirty) draftStore.clear();
      else if (!draftStore.write(historySnapshot(), demo.editVersion ?? 0)) status.textContent = "Local recovery storage is unavailable. Save your demo before leaving this page.";
    }
    save.disabled = readOnly || saving || (!dirty && !canSaveGalleryCopy());
    save.classList.toggle("dirty", dirty);
    sidebarSave.disabled = save.disabled;
    sidebarSave.classList.toggle("dirty", dirty);
    if (settingsApply) { settingsApply.disabled = save.disabled; settingsApply.classList.toggle("dirty", dirty); }
  };
  const currentKeyframe = (index: number, key: string) => {
    const id = timeline.keyframeAtTime(index, key, currentTime);
    return demo.items[index]?.keyframes?.[key]?.find(frame => frame.id === id);
  };
  const recordMuteChange = () => { syncDirty(); renderSlots(); GUI.requestRender(); };
  const markDirty = () => { stop(); syncDirty(); renderSlots(); GUI.requestRender(); };
  const report = (cause: unknown) => { status.textContent = cause instanceof Error ? cause.message : String(cause); };
  const stop = () => {
    generation++;
    playing = false;
    wantsPlayback = false;
    playbackAudio?.abort();
    playbackAudio = null;
    if (audioBuffering) {
      audioBuffering.abort();
      audioBuffering = null;
      status.textContent = "Buffering cancelled";
    }
    preparing?.abort();
    cancelAnimationFrame(playbackFrame);
    host.pause();
    for (const audio of demoAudio) audio.pause();
    updatePlay(false);
  };
  const duration = (item: Online.DemoItem) => item.duration ?? demo.defaultDuration;
  const ensureBuffered = async () => {
    shaderFailure = null;
    const knownSources = demo.items.length
      ? demo.items.map(item => item.sketchId ? loadedSketches.get(item.sketchId) : null)
      : [null];
    if (buffer && knownSources.every((source, index) => source !== undefined && buffer!.has(source, demo.items[index]))) {
      await buffer.update(knownSources as Array<Online.SketchPackage | null>, demo, () => {}, new AbortController().signal);
      return;
    }
    const abort = new AbortController();
    preparing = abort;
    panel.setAttribute("aria-busy", "true");
    updatePlay(false, true);
    status.textContent = "Buffering demo...";
    settings.disabled = true;
    sidebarSettings.disabled = true;
    renderSlots();
    try {
      const sources: Array<Online.SketchPackage | null> = [];
      for (const item of demo.items) {
        abort.signal.throwIfAborted();
        if (item.sketchId && !loadedSketches.has(item.sketchId)) loadedSketches.set(item.sketchId, await loadPlaybackSketch(item.sketchId));
        sources.push(item.sketchId ? loadedSketches.get(item.sketchId) ?? null : null);
      }
      if (!sources.length) sources.push(null);
      for (const source of sources) if (source) { names.set(source.id, source.title); sketchSummaries.set(source.id, source); }
      abort.signal.throwIfAborted();
      buffer = await host.prepare(sources, demo, (loaded, total) => { status.textContent = `Buffering ${loaded} / ${total}`; }, abort.signal, buffer);
      abort.signal.throwIfAborted();
      status.textContent = "Buffered";
    } catch (cause) {
      if (!abort.signal.aborted) shaderFailure = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    } finally {
      if (preparing === abort) preparing = null;
      panel.removeAttribute("aria-busy");
      updatePlay(false);
      settings.disabled = false;
      sidebarSettings.disabled = false;
      renderSlots();
    }
  };
  const show = async (index: number, token: number, time = 0) => {
    selected = index;
    renderSlots();
    const item = demo.items[index];
    loading = true;
    try {
      await ensureBuffered();
      if (token === generation) buffer!.activate(Math.max(0, index), time, item ? duration(item) : demo.defaultDuration);
    } finally { loading = false; renderSlots(); }
  };

  const seek = (time: number, clipIndex?: number): Promise<void> => {
    host.flushUniforms();
    stop();
    updateTime(time);
    const token = generation;
    let offset = 0;
    let index = -1;
    for (let i = 0; i < demo.items.length; i++) {
      index = i;
      if (currentTime < offset + duration(demo.items[i]) || i === demo.items.length - 1) break;
      offset += duration(demo.items[i]);
    }
    if (clipIndex !== undefined) {
      index = clipIndex;
      offset = demo.items.slice(0, index).reduce((sum, item) => sum + duration(item), 0);
    }
    const localTime = Math.max(0, currentTime - offset);
    seekQueue = seekQueue.catch(() => {}).then(async () => {
      if (token !== generation) return;
      try { await show(index, token, localTime); } catch (cause) { report(cause); }
    });
    return seekQueue;
  };
  const preview = async (index: number) => {
    await seek(demo.items.slice(0, Math.max(0, index)).reduce((sum, item) => sum + duration(item), 0));
  };
  const pick = (item: Online.DemoItem, adding = false) => {
    stop();
    const dialog = document.createElement("dialog");
    dialog.className = "popup demo-picker";
    const close = document.createElement("button");
    close.textContent = "Close";
    const frame = document.createElement("iframe");
    const picker = randomUUID();
    frame.title = "Select a sketch";
    frame.src = `/browse?picker=${encodeURIComponent(picker)}`;
    close.onclick = () => dialog.close();
    const header = document.createElement("div");
    header.className = "popup-header";
    header.append(close);
    dialog.append(header, frame);
    let choosing = false;
    const receive = async (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== "demo-sketch-selection" || event.data.picker !== picker || typeof event.data.sketchId !== "string") return;
      if (choosing || !dialog.open) return;
      choosing = true;
      try {
        let sketch = await Online.loadSketch(event.data.sketchId);
        if (!dialog.open || !canEditLocally) return;
        if (!sketch.owned && user?.role !== "visitor") {
          if (!await confirmPopup("Fork sketch", `“${sketch.title}” will be forked to your account before being added to the demo.`, "Fork and Add")) return;
          if (!dialog.open || !canEditLocally) return;
          const fork = await Online.createSketch({ title: sketch.title, shader: sketch.shader, tweaks: sketch.tweaks, note: sketch.note, category: sketch.category, action: "fork", sourceSketchId: sketch.id, sourceRevisionId: sketch.revisionId, visibility: "private", editableBy: "only_me", isDraft: false });
          sketch = await Online.loadSketch(fork.id);
          if (!dialog.open || !canEditLocally) return;
        }
        if (adding) demo.items.push(item);
        loadedSketches.set(sketch.id, sketch);
        if (item.sketchId !== sketch.id) { delete item.keyframes; delete item.audioOverrides; delete item.mutedAudioUniforms; selectedKeyframe = null; }
        sidebarMode = "selection";
        item.sketchId = sketch.id;
        selectClip(item);
        names.set(sketch.id, sketch.title);
        sketchSummaries.set(sketch.id, sketch);
        markDirty();
        if (adding) timeline.fitIfOverflow();
        dialog.close();
        const index = demo.items.indexOf(item);
        const start = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
        const afterFade = Math.min(item.fadeInDuration ?? 0, Math.max(0, duration(item) - 1 / 60));
        if (adding) await seek(start + afterFade, index);
        else await seek(currentTime);
      } catch (cause) { report(cause); }
      finally { choosing = false; }
    };
    window.addEventListener("message", receive);
    dialog.addEventListener("close", () => { window.removeEventListener("message", receive); dialog.remove(); }, { once: true });
    document.body.append(dialog);
    closePopupOnBackdrop(dialog);
    dialog.showModal();
  };
  const add = document.createElement("button");
  add.className = "demo-add";
  add.textContent = "+ Add sketch";
  add.onclick = () => {
    if (!canEditLocally || playing || preparing || exporting) return;
    const item = { id: randomUUID(), sketchId: null, duration: demo.defaultDuration, fadeInDuration: DEMO_SKETCH_DEFAULT_FADE, fadeOutDuration: DEMO_SKETCH_DEFAULT_FADE };
    pick(item, true);
  };

  function clipDurationControl(name: string, read: () => number, change: (value: number) => void) {
    const label = document.createElement("label");
    label.className = "code-sketch-row";
    const input = document.createElement("input");
    input.className = "code-sketch-input";
    input.type = "number";
    input.min = "0.25";
    input.step = "any";
    input.required = true;
    input.value = read().toFixed(3);
    input.disabled = !canEditLocally || playing || !!preparing;
    input.setAttribute("aria-label", `${name} duration (seconds)`);
    input.onchange = () => {
      if (!canEditLocally || playing || preparing || !input.reportValidity() || !Number.isFinite(input.valueAsNumber)) return;
      stop();
      change(input.valueAsNumber);
    };
    input.onblur = () => { input.value = read().toFixed(3); };
    label.append("Duration (s) ", input);
    return label;
  }
  function audioClipControls(uniformName: string, read: () => DemoAudioSettings | null, write: (settings: DemoAudioSettings | null) => void, changed: () => void, adding = false, chooseSource?: () => void, sourceLoaded?: () => boolean, sketchAudio?: { name: string; editable: boolean; overridden: boolean }) {
    const editable = sketchAudio?.editable ?? canEditLocally;
    const heading = document.createElement("h2");
    heading.textContent = sketchAudio ? "Audio from the Sketch" : "Audio Clip";
    heading.hidden = adding;
    const selector = createAudioSelector({
      uniformName,
      label: "Audio",
      read: () => audioSettings(read()),
      change: settings => { if (!editable) return; write({ ...read(), ...settings }); changed(); },
      disabled: !editable,
      inlineSettings: true,
      expanded: true,
      collapsible: false,
      allowMicrophone: false,
      advancedBeatSettings: true,
      hideSummary: true,
      showSourceStatus: !adding,
      sourceLoaded,
      defaultSource: "url",
    });

    if (!adding) {
      const sourceHeading = document.createElement("h3");
      sourceHeading.textContent = "Source";
      const sourceName = document.createElement("p");
      const settings = read();
      const source = settings?.source ?? "";
      let filename = source.split("/").pop()?.split(/[?#]/)[0] || source;
      try { filename = decodeURIComponent(filename); } catch {}
      const name = settings?.libraryItem || filename;
      const shortName = name.length > 25 ? `${name.slice(0, 24)}…` : name;
      sourceName.textContent = `Source (${settings?.libraryItem ? "Library" : "via URL"}): ${shortName}`;
      sourceName.title = name;
      const browser = selector.element.querySelector(".texture_browser");
      if (sketchAudio) {
        const uniform = document.createElement("h3");
        uniform.textContent = sketchAudio.name;
        browser?.replaceWith(uniform, sourceHeading, sourceName);
      } else {
        const selectSource = document.createElement("button");
        selectSource.type = "button";
        selectSource.className = "demo-select-audio-source";
        selectSource.textContent = "Choose another sound file";
        selectSource.disabled = !editable;
        selectSource.onclick = () => chooseSource?.();
        browser?.replaceWith(sourceHeading, sourceName, selectSource);
      }
    }

    const audioSettingsHeading = document.createElement("h3");
    audioSettingsHeading.textContent = "Settings";
    const settingsFields = selector.element.querySelector<HTMLElement>(".popup-settings")!;
    settingsFields.prepend(audioSettingsHeading);
    settingsFields.hidden = adding;
    const advanced = selector.element.querySelector("details")!;
    advanced.hidden = adding;
    const fades = sketchAudio ? null : createClipFadeControls({
      storageKey: `${site.slug}:clip-fade:${user?.username ?? "local"}:${demo.id}:audio:${adding ? uniformName : selectedAudio}`,
      label: "Audio",
      defaults: { fadeInDuration: DEMO_AUDIO_DEFAULT_FADE_IN, fadeOutDuration: DEMO_AUDIO_DEFAULT_FADE_OUT },
      read: () => demoAudioFades(read()),
      duration: () => demoAudioRange(read(), totalDuration()).duration,
      disabled: () => !canEditLocally || playing || !!preparing || !read(),
      begin: () => { stop(); pointerHistoryGroup = {}; },
      end: () => { pointerHistoryGroup = null; },
      change: (field, value) => {
        const settings = read();
        if (!settings || !canEditLocally) return;
        const values = { ...demoAudioFades(settings), [field]: value };
        write({ ...settings, ...values, fadeInOut: values.fadeInDuration > 0 || values.fadeOutDuration > 0 });
        changed();
        if (!adding) void previewTime();
      },
    });
    if (fades) fades.hidden = adding;
    if (!adding) {
      const loopRow = selector.element.querySelector('[data-audio-setting="loop"]')!;
      const loop = createToggleControl(loopRow.querySelector("input")!, "Loop", "loop");
      const controlsRow = document.createElement("div");
      controlsRow.className = "demo-settings-controls";
      controlsRow.append(loop);
      if (fades) controlsRow.append(fades);
      loopRow.after(controlsRow);
    }
    if (!sketchAudio) {
      const audioDuration = clipDurationControl("Audio", () => demoAudioRange(read(), totalDuration()).duration, value => {
        const settings = read();
        if (!settings) return;
        write({ ...settings, duration: value });
        changed();
      });
      advanced.append(audioDuration);
    }
    const remove = document.createElement("button");
    remove.textContent = sketchAudio ? "Reset to sketch settings" : "Remove";
    remove.hidden = sketchAudio ? !canEditLocally : !editable || !read();
    if (sketchAudio) {
      remove.className = "demo-reset-sketch-audio";
      remove.disabled = !editable || !sketchAudio.overridden;
    }
    remove.onclick = () => { write(null); sidebarSelectionKey = ""; changed(); };
    const separator = document.createElement("hr");
    separator.hidden = remove.hidden;
    const actions = document.createElement("div");
    actions.className = "demo-sidebar-actions";
    if (!adding) actions.append(remove);
    return { element: [heading, selector.element, separator, adding ? remove : actions], selector, action: remove };

  }
  function addAudioClip(index: number, replacing = false) {
    if (!canEditLocally || loading || preparing || exporting || (replacing ? !readAudio(index) : readAudio(index))) return;
    const initial = replacing ? { ...readAudio(index)! } : { ...audioSettings(null), volume: 0.85, duration: null, fadeInOut: true, fadeInDuration: DEMO_AUDIO_DEFAULT_FADE_IN, fadeOutDuration: DEMO_AUDIO_DEFAULT_FADE_OUT };
    openAudioSourcePicker(initial, replacing, draft => {
      const current = readAudio(index);
      if (replacing ? !current : current) return false;
      writeAudio(replacing ? { ...current!, source: draft.source, libraryItem: draft.libraryItem } : draft, index);
      sidebarSelectionKey = "";
      markDirty();
      openAudioClip(index);
      return true;
    });
  }

  function openAudioSourcePicker(initial: DemoAudioSettings, replacing: boolean, apply: (settings: DemoAudioSettings) => boolean) {
    stop();
    const dialog = document.createElement("dialog");
    dialog.className = "popup demo-audio-picker";
    const close = document.createElement("button");
    close.textContent = "Close";
    close.onclick = () => dialog.close();
    let draft: DemoAudioSettings | null = initial;
    let validation: AbortController | null = null;
    const sourceStatus = document.createElement("p");
    sourceStatus.className = "audio-source-status";
    sourceStatus.setAttribute("role", "status");
    sourceStatus.textContent = "Set an audio URL";
    const validate = async () => {
      validation?.abort();
      const source = draft?.source;
      if (!source || !dialog.open) return;
      const controller = new AbortController();
      validation = controller;
      sourceStatus.textContent = "Validating...";
      controls.action.disabled = true;
      try {
        const target = new URL(audioSourceUrl(source), location.href).href;
        const proxy = demoAudioSourceUrl(source);
        const head = (url: string) => fetch(url, { method: "HEAD", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7500)]) });
        let response = await head(target).catch(() => undefined);
        if (!response?.ok && proxy !== target && !controller.signal.aborted) response = await head(proxy);
        if (!response?.ok) throw new Error("The audio URL could not be reached.");
        const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (type && !type.startsWith("audio/") && !["application/octet-stream", "video/mp4", "application/ogg"].includes(type)) throw new Error("The URL does not point to audio.");
        if (controller.signal.aborted || !dialog.open || !canEditLocally || !draft || draft.source !== source) return;
        if (apply(draft)) dialog.close();
      } catch (cause) {
        if (!controller.signal.aborted) sourceStatus.textContent = cause instanceof Error ? cause.message : String(cause);
      } finally {
        if (validation === controller) controls.action.disabled = false;
      }
    };
    const controls = audioClipControls(`demo_audio_picker_${randomUUID()}`, () => draft, settings => { draft = settings; }, () => { void validate(); }, true);
    controls.selector.element.querySelectorAll<HTMLElement>(".texture_source_prompt").forEach(element => { element.hidden = true; });
    controls.action.textContent = replacing ? "Select Audio Source" : "Add Audio";
    controls.action.disabled = true;
    controls.action.onclick = () => { void validate(); };
    const header = document.createElement("div");
    header.className = "popup-header";
    header.append(close);
    dialog.append(header, ...controls.element);
    dialog.insertBefore(sourceStatus, controls.action);
    dialog.addEventListener("close", () => { validation?.abort(); dialog.remove(); }, { once: true });
    document.body.append(dialog);
    closePopupOnBackdrop(dialog);
    dialog.showModal();
    controls.selector.element.querySelector<HTMLButtonElement>('.texture_source_button[data-source="url"]')?.click();
  }
  function openAudioClip(index: number) {
    if (readOnly || loading || preparing || exporting || !readAudio(index)) return;
    selectedClipIds.clear();
    clipSelectionAnchor = null;
    selectionCleared = false;
    selectedClipId = null;
    selectedKeyframe = null;
    timeline.clearSelection(false);
    selectedAudio = index;
    sidebarMode = "audio";
    stop();
    renderSlots();
  }
  function openSketchAudioClip(item: Online.DemoItem, key: string): void {
    if (loading || preparing || exporting || !demo.items.includes(item)) return;
    stop();
    if (!readOnly) selectClip(item);
    else { selectedClipId = item.id; selectionCleared = false; }
    selectedSketchAudioKey = key;
    sidebarMode = "sketch-audio";
    renderSlots();
  }

  function renderSketchAudioPanel(item: Online.DemoItem, row: NonNullable<ReturnType<typeof sketchAudioRows.get>>[number]): void {
    demoSettings.hidden = true;
    selectionDetails.hidden = false;
    selectionDetails.classList.remove("demo-sketch-selected");
    const editable = canEditLocally && !playing && !loading && !preparing && !exporting;
    const read = () => item.audioOverrides?.[row.key] ?? row.base;
    const signature = JSON.stringify(["sketch-audio", item.id, row.key, editable, row.base, read().source, read().libraryItem]);
    if (sidebarSelectionKey === signature) {
      audioSelector?.update();
      const reset = selectionDetails.querySelector<HTMLButtonElement>(".demo-reset-sketch-audio");
      if (reset) reset.disabled = !editable || !item.audioOverrides?.[row.key];
      return;
    }
    sidebarSelectionKey = signature;
    let previewTimer = 0;
    let pendingPreview = false;
    const previewAfterEdit = () => {
      pendingPreview = false;
      window.clearTimeout(previewTimer);
      previewTimer = window.setTimeout(() => {
        if (sidebarMode === "sketch-audio" && selectedClipId === item.id && selectedSketchAudioKey === row.key && !wantsPlayback && !playing && !loading && !preparing && !exporting) void previewTime();
      }, 150);
    };
    const canChange = () => canEditLocally && !playing && !loading && !preparing && !exporting && demo.items.includes(item);
    const change = (settings: DemoSketchAudioSettings | null) => {
      if (!canChange()) return;
      if (settings && JSON.stringify(settings) === JSON.stringify(read())) {
        timeline.refreshWaveforms();
        return;
      }
      if (settings) (item.audioOverrides ??= {})[row.key] = { ...audioSettings(settings), ...(settings.muted ? { muted: true } : {}) };
      else if (item.audioOverrides) {
        delete item.audioOverrides[row.key];
        if (!Object.keys(item.audioOverrides).length) delete item.audioOverrides;
        sidebarSelectionKey = "";
      }
      markDirty();
      const focused = document.activeElement;
      if (settings && focused instanceof HTMLInputElement &&
          selectionDetails.contains(focused) && (focused.type === "number" || focused.type === "range")) {
        window.clearTimeout(previewTimer);
        pendingPreview = true;
      } else {
        previewAfterEdit();
      }
    };
    const controls = audioClipControls(
      row.audio.uniformName, read, change, () => {}, false, undefined,
      () => sketchAudioRows.get(item.id)?.find(audio => audio.key === row.key)?.audio.loaded ?? false,
      { name: row.name, editable, overridden: !!item.audioOverrides?.[row.key] },
    );
    const selector = controls.selector;
    selector.element.addEventListener("focusout", event => {
      if (pendingPreview && !(event.relatedTarget instanceof Node && selector.element.contains(event.relatedTarget))) previewAfterEdit();
    });
    audioSelector = selector;
    selectionDetails.replaceChildren(...controls.element);
  }

  function syncSidebar() {
    updateClipFadeControls(demoSettings);
    demoOverview.hidden = true;
    if (sidebarMode === "sketch-audio") {
      const item = demo.items.find(clip => clip.id === selectedClipId);
      const row = item && sketchAudioRows.get(item.id)?.find(audio => audio.key === selectedSketchAudioKey);
      if (item && row) {
        demoIntro.hidden = true;
        renderSketchAudioPanel(item, row);
        return;
      }
      if (!item || item.sketchId && loadedSketches.has(item.sketchId)) sidebarMode = item ? "selection" : "intro";
    }
    if (sidebarMode === "selection" && !demo.items.some(item => item.id === (selectedKeyframe?.itemId ?? selectedClipId))) sidebarMode = "intro";
    demoIntro.hidden = sidebarMode !== "intro";
    if (sidebarMode === "intro") {
      demoSettings.hidden = true;
      selectionDetails.hidden = true;
      return;
    }
    if (sidebarMode === "audio") {
      demoSettings.hidden = true;
      selectionDetails.hidden = false;
      selectionDetails.classList.remove("demo-sketch-selected");
      const index = selectedAudio;
      const signature = `audio:${index}:${readAudio(index)?.source ?? ""}:${readAudio(index)?.libraryItem ?? ""}:${readAudio(index) !== null}`;
      if (sidebarSelectionKey === signature) { audioSelector?.update(); updateClipFadeControls(selectionDetails); return; }
      sidebarSelectionKey = signature;
      const controls = audioClipControls(demoAudio[index].uniformName, () => readAudio(index), settings => writeAudio(settings, index), markDirty, false, () => addAudioClip(index, true), () => demoAudio[index].loaded);
      audioSelector = controls.selector;
      selectionDetails.replaceChildren(...controls.element);
      return;
    }
    const keyframeEntries = selectedFrames();
    if (keyframeEntries.length > 1) {
      demoSettings.hidden = true;
      selectionDetails.hidden = false;
      renderMultipleKeyframes(keyframeEntries);
      return;
    }
    const clips = selectedClips();
    if (clips.length > 1) {
      demoSettings.hidden = true;
      selectionDetails.hidden = false;
      renderMultipleClips(clips);
      return;
    }
    const item = demo.items.find(item => item.id === (selectedKeyframe?.itemId ?? selectedClipId));
    const showSelection = sidebarMode === "selection" && !!item;
    demoSettings.hidden = showSelection;
    selectionDetails.hidden = !showSelection;
    if (!showSelection || !item) return;
    const index = demo.items.indexOf(item);
    const source = item.sketchId ? sketchSummaries.get(item.sketchId) : null;
    const title = item.sketchId ? source?.title ?? names.get(item.sketchId) ?? "Unavailable sketch" : "Empty sketch slot";
    const selection = selectedKeyframe?.itemId === item.id ? selectedKeyframe : null;
    const frame = selection ? item.keyframes?.[selection.key]?.find(frame => frame.id === selection.id) : null;
    const frames = selection ? [...(item.keyframes?.[selection.key] ?? [])].sort((a, b) => a.time - b.time) : [];
    const frameIndex = frame ? frames.findIndex(candidate => candidate.id === frame.id) : -1;
    const previous = frameIndex > 0 ? frames[frameIndex - 1] : null;
    const next = frameIndex >= 0 ? frames[frameIndex + 1] : null;
    const available = !publicToken && !!item.sketchId && (!loadedSketches.has(item.sketchId) || loadedSketches.get(item.sketchId) !== null);
    const signature = JSON.stringify([item.id, index, item.sketchId, title, source?.shortId, source?.thumbnailUrl, available, selection?.key, frame ? { ...frame, value: typeof frame.value, components: Array.isArray(frame.value) ? frame.value.length : null } : null, previous?.id, previous?.interpolation, next?.id, demo.items.length, canEditLocally, playing, !!preparing]);
    if (signature === sidebarSelectionKey && sidebarItem === item) {
      for (const input of selectionDetails.querySelectorAll<HTMLInputElement>("input[data-demo-keyframe-value]")) {
        input.disabled = !canEditLocally || playing || !!preparing;
        if (!frame || input === document.activeElement) continue;
        const value = Array.isArray(frame.value) ? frame.value[Number(input.dataset.demoKeyframeValue)] : frame.value;
        if (typeof value === "boolean") input.checked = value;
        else input.value = String(value);
      }
      updateValueControls(selectionDetails);
      updateClipFadeControls(selectionDetails);
      for (const split of selectionDetails.querySelectorAll<HTMLButtonElement>("button[data-demo-split]")) split.disabled = clipSplitTime(item) === null;
      for (const input of selectionDetails.querySelectorAll<HTMLInputElement>("input[data-demo-duration], input[data-demo-fade]")) {
        input.disabled = !canEditLocally || playing || !!preparing;
        if (input === document.activeElement) continue;
        const field = input.dataset.demoFade as "fadeInDuration" | "fadeOutDuration" | undefined;
        input.value = field ? invalidFades.get(JSON.stringify([item.id, field])) ?? String(Number((item[field] ?? 0).toFixed(3))) : invalidDurations.get(item.id) ?? (item.duration === null ? "" : String(Number(item.duration.toFixed(3))));
        if (!field) input.placeholder = demo.defaultDuration.toFixed(3);
      }
      return;
    }
    sidebarSelectionKey = signature;
    sidebarItem = item;
    selectionDetails.replaceChildren();
    selectionDetails.classList.toggle("demo-sketch-selected", !frame);
    const details = document.createElement("div");
    selectionDetails.append(details);
    const heading = document.createElement("h2");
    heading.textContent = frame && selection ? `Keyframe: ${selection.key.split(" / ").pop()}` : "Sketch Clip";
    details.append(heading);
    if (frame && selection) {
      const numeric = typeof frame.value === "number" || Array.isArray(frame.value);
      const valueRow = document.createElement(numeric ? "div" : "label");
      valueRow.className = numeric ? "demo-settings-controls" : "code-sketch-row";
      if (!numeric) valueRow.append("Value");
      const values = Array.isArray(frame.value) ? frame.value : [frame.value];
      values.forEach((value, component) => {
        const input = document.createElement("input");
        input.className = "code-sketch-input";
        input.dataset.demoKeyframeValue = String(component);
        input.type = typeof value === "boolean" ? "checkbox" : typeof value === "number" ? "number" : "text";
        input.setAttribute("aria-label", values.length > 1 ? `Value ${component + 1}` : "Value");
        if (typeof value === "boolean") input.checked = value;
        else input.value = String(value);
        if (typeof value === "number") input.step = "any";
        if (typeof value === "string") input.maxLength = 4096;
        input.disabled = !canEditLocally || playing || !!preparing;
        input.oninput = () => {
          if (!canEditLocally || playing || preparing) return;
          const next = typeof value === "boolean" ? input.checked : typeof value === "number" ? input.valueAsNumber : input.value;
          if (typeof next === "number" && (!Number.isFinite(next) || next === (Array.isArray(frame.value) ? frame.value[component] : frame.value))) return;
          host.flushUniforms();
          if (Array.isArray(frame.value)) frame.value[component] = next as number;
          else frame.value = next;
          markDirty();
          void previewTime();
        };
        if (typeof value === "number") {
          input.addEventListener("change", () => input.dispatchEvent(new Event("input", { bubbles: true })));
          valueRow.append(createValueControl(input, values.length > 1 ? `Value ${component + 1}` : "Value", "keyframe", "", {
            showValue: true,
            read: () => Array.isArray(frame.value) ? frame.value[component] : frame.value as number,
            begin: () => { stop(); pointerHistoryGroup = {}; },
            end: () => { pointerHistoryGroup = null; },
          }));
        } else valueRow.append(input);
      });
      const settingsHeading = document.createElement("h3");
      settingsHeading.textContent = "Smoothing";
      const easingRow = document.createElement("div");
      easingRow.className = "demo-interpolation-row";
      const incoming = keyframeControls(item, selection, previous ?? { ...frame, interpolation: DEMO_DEFAULT_INTERPOLATION }, true);
      incoming.interpolation.setAttribute("aria-description", "Interpolation from the previous keyframe to the selected keyframe");
      incoming.curveControls!.classList.toggle("is-endpoint", !previous);
      const { interpolation, remove, curveControls } = keyframeControls(item, selection, next ? frame : { ...frame, interpolation: DEMO_DEFAULT_INTERPOLATION }, true);
      interpolation.setAttribute("aria-description", "Interpolation from the selected keyframe to the next keyframe");
      curveControls!.classList.toggle("is-endpoint", !next);
      if (!previous) for (const button of incoming.curveControls!.querySelectorAll("button")) button.disabled = true;
      if (!next) for (const button of curveControls!.querySelectorAll("button")) button.disabled = true;
      const easeInLabel = document.createElement("div");
      easeInLabel.className = "demo-interpolation-label";
      easeInLabel.textContent = "Ease In";
      const easeOutLabel = document.createElement("div");
      easeOutLabel.className = "demo-interpolation-label";
      easeOutLabel.textContent = "Ease Out";
      const easeIn = document.createElement("div");
      easeIn.className = "demo-interpolation-column";
      easeIn.append(easeInLabel, incoming.curveControls!);
      const easeOut = document.createElement("div");
      easeOut.className = "demo-interpolation-column";
      easeOut.append(easeOutLabel, curveControls!);
      easingRow.append(easeIn, easeOut);
      remove.className = "demo-keyframe-delete";
      const actions = document.createElement("div");
      actions.className = "demo-sidebar-actions";
      actions.append(remove);
      details.append(valueRow, settingsHeading, easingRow, document.createElement("hr"), actions);
      return;
    }
    if (!frame) {
      const name = document.createElement("p");
      name.textContent = title;
      details.append(name);
    }
    if (!frame && source?.thumbnailUrl) {
      const thumbnail = document.createElement("img");
      thumbnail.className = "code-sketch-thumbnail demo-sketch-thumbnail";
      thumbnail.src = source.thumbnailUrl;
      thumbnail.alt = title;
      thumbnail.loading = "lazy";
      thumbnail.onerror = () => thumbnail.remove();
      details.append(thumbnail);
    }
    {
      const action = document.createElement("div");
      action.className = "demo-edit-sketch";
      if (user?.role !== "visitor") {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.textContent = "Edit sketch";
        edit.disabled = !available;
        edit.onclick = () => {
          if (item.sketchId) window.open(`/sketch/${encodeURIComponent(source?.shortId ?? item.sketchId)}`, "_blank", "noopener,noreferrer");
        };
        const note = document.createElement("p");
        note.textContent = "Changes will be reloaded automatically";
        const reload = document.createElement("button");
        reload.type = "button";
        reload.textContent = "Reload Sketch";
        reload.disabled = !available;
        reload.onclick = async () => {
          if (!item.sketchId) return;
          reload.disabled = true;
          try { await refreshSources(item.sketchId); }
          catch (cause) { report(cause); }
          finally { reload.disabled = !available; }
        };
        action.append(edit, note, reload);
      }
      const settingsHeading = document.createElement("h3");
      settingsHeading.textContent = "Settings";
      const fadeBoxes = createClipFadeControls({
        storageKey: `${site.slug}:clip-fade:${user?.username ?? "local"}:${demo.id}:${item.id}`,
        label: "Sketch",
        defaults: { fadeInDuration: DEMO_SKETCH_DEFAULT_FADE, fadeOutDuration: DEMO_SKETCH_DEFAULT_FADE },
        read: () => item,
        duration: () => duration(item),
        disabled: () => !canEditLocally || playing || !!preparing,
        begin: () => { stop(); pointerHistoryGroup = {}; },
        end: () => { pointerHistoryGroup = null; },
        invalid: (field, value) => {
          const key = JSON.stringify([item.id, field]);
          if (value === null) invalidFades.delete(key);
          else { invalidFades.set(key, value); syncDirty(); }
        },
        change: (field, value) => { item[field] = value; markDirty(); void previewTime(); },
      });
      const clipSettings = document.createElement("div");
      clipSettings.className = "demo-clip-settings";
      const sketchDuration = clipDurationControl("Sketch", () => duration(item), value => {
        item.duration = value;
        markDirty();
        void previewTime();
      });
      sketchDuration.querySelector("input")!.dataset.demoDuration = item.id;
      const durationControl = createValueControl(sketchDuration.querySelector("input")!, "Duration", "object watch time loading", "s.", {
        read: () => duration(item),
        begin: () => { stop(); pointerHistoryGroup = {}; },
        end: () => { pointerHistoryGroup = null; },
      });
      const controlsRow = document.createElement("div");
      controlsRow.className = "demo-settings-controls";
      controlsRow.append(durationControl, fadeBoxes);
      const qualityToggle = document.createElement("label");
      qualityToggle.className = "code-sketch-row";
      const qualityEnabled = document.createElement("input");
      qualityEnabled.type = "checkbox";
      qualityEnabled.checked = item.downsample != null;
      qualityEnabled.disabled = !canEditLocally || playing || !!preparing;
      qualityToggle.append("Custom quality", qualityEnabled);
      const qualityRow = document.createElement("label");
      qualityRow.className = "code-sketch-row";
      qualityRow.hidden = !qualityEnabled.checked;
      const quality = document.createElement("input");
      quality.type = "range";
      quality.className = "code-sketch-input";
      quality.min = "0.1";
      quality.max = "1";
      quality.step = "0.05";
      quality.value = String(item.downsample ?? 0.7);
      quality.disabled = qualityEnabled.disabled;
      quality.setAttribute("aria-label", "Quality");
      qualityRow.append("Quality", quality);
      const maxResolutionRow = document.createElement("label");
      maxResolutionRow.className = "code-sketch-row";
      maxResolutionRow.hidden = !qualityEnabled.checked;
      const maxResolution = document.createElement("select");
      maxResolution.className = "code-sketch-input";
      maxResolution.disabled = qualityEnabled.disabled;
      maxResolution.setAttribute("aria-label", "Max resolution");
      for (const value of [600, 1024, 1280, 1920, 2160]) maxResolution.add(new Option(`${value}px`, String(value)));
      maxResolution.add(new Option("Unlimited", ""));
      const sketchBaseline = (item.sketchId ? loadedSketches.get(item.sketchId)?.tweaks as TweaksFile | undefined : undefined)?.baseline;
      const inheritedMaxResolution = sketchBaseline?.maxResolution === null ? null : sketchBaseline?.maxResolution ?? 1920;
      const selectedMaxResolution = item.maxResolution === undefined ? inheritedMaxResolution : item.maxResolution;
      maxResolution.value = selectedMaxResolution === null ? "" : String(selectedMaxResolution);
      maxResolutionRow.append("Max resolution", maxResolution);
      qualityEnabled.onchange = () => {
        if (!canEditLocally) return;
        item.downsample = qualityEnabled.checked ? Number(quality.value) : null;
        if (qualityEnabled.checked) item.maxResolution = maxResolution.value ? Number(maxResolution.value) : null;
        else delete item.maxResolution;
        qualityRow.hidden = !qualityEnabled.checked;
        maxResolutionRow.hidden = !qualityEnabled.checked;
        markDirty();
        void previewTime();
      };
      quality.oninput = () => {
        if (!canEditLocally || !qualityEnabled.checked) return;
        item.downsample = Number(quality.value);
        markDirty();
        void previewTime();
      };
      maxResolution.onchange = () => {
        if (!canEditLocally || !qualityEnabled.checked) return;
        item.maxResolution = maxResolution.value ? Number(maxResolution.value) : null;
        markDirty();
        void previewTime();
      };
      clipSettings.append(settingsHeading, controlsRow, qualityToggle, maxResolutionRow, qualityRow);
      action.append(clipSettings, document.createElement("hr"), sketchActions(item));
      selectionDetails.append(action);
    }
  }
  function renderMultipleClips(items: Online.DemoItem[]) {
    const mixed = (field: "duration" | "fadeInDuration" | "fadeOutDuration") => {
      const read = (item: Online.DemoItem) => field === "duration" ? duration(item) : item[field] ?? 0;
      return items.some(item => read(item) !== read(items[0]));
    };
    const disabled = () => !canEditLocally || playing || !!preparing || loading || exporting;
    const signature = JSON.stringify(["multiple-clips", items.map(item => item.id), disabled()]);
    const updateDuration = () => {
      const input = selectionDetails.querySelector<HTMLInputElement>("input[data-demo-multiple-duration]");
      if (!input) return;
      input.disabled = disabled();
      const isMixed = mixed("duration");
      input.placeholder = isMixed ? "?" : "";
      if (input !== document.activeElement) input.value = isMixed ? "" : String(Number(duration(items[0]).toFixed(3)));
    };
    if (sidebarSelectionKey === signature && sidebarItem === items[0]) {
      updateDuration();
      updateClipFadeControls(selectionDetails);
      return;
    }
    sidebarSelectionKey = signature;
    sidebarItem = items[0];
    selectionDetails.classList.remove("demo-sketch-selected");
    selectionDetails.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Sketch Clips";
    const apply = (field: "duration" | "fadeInDuration" | "fadeOutDuration", value: number) => {
      if (disabled()) return;
      host.flushUniforms();
      syncDirty();
      for (const item of items) {
        item[field] = value;
        if (field === "duration") invalidDurations.delete(item.id);
        else invalidFades.delete(JSON.stringify([item.id, field]));
      }
      markDirty();
      void previewTime();
    };
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0.25";
    input.step = "any";
    input.required = true;
    input.dataset.demoMultipleDuration = "";
    input.setAttribute("aria-label", "Selected clips duration (seconds)");
    input.disabled = disabled();
    input.value = mixed("duration") ? "" : String(Number(duration(items[0]).toFixed(3)));
    input.placeholder = mixed("duration") ? "?" : "";
    input.onchange = () => {
      if (input.reportValidity() && Number.isFinite(input.valueAsNumber)) apply("duration", input.valueAsNumber);
    };
    const durationControl = createValueControl(input, "Duration", "object watch time loading", "s.", {
      read: () => duration(items[0]),
      begin: () => { stop(); pointerHistoryGroup = {}; },
      end: () => { pointerHistoryGroup = null; },
    });
    const fades = createClipFadeControls({
      storageKey: `${site.slug}:clip-fade:${user?.username ?? "local"}:${demo.id}:multiple:${items.map(item => item.id).join(":")}`,
      label: "Selected clips",
      defaults: { fadeInDuration: DEMO_SKETCH_DEFAULT_FADE, fadeOutDuration: DEMO_SKETCH_DEFAULT_FADE },
      read: () => items[0],
      mixed,
      duration: () => Math.min(...items.map(item => duration(item))),
      disabled,
      begin: () => { stop(); pointerHistoryGroup = {}; },
      end: () => { pointerHistoryGroup = null; },
      change: apply,
      invalid: (field, value) => {
        for (const item of items) {
          const key = JSON.stringify([item.id, field]);
          if (value === null) invalidFades.delete(key);
          else invalidFades.set(key, value);
        }
        if (value !== null) syncDirty();
      },
    });
    const row = document.createElement("div");
    row.className = "demo-settings-controls";
    row.append(durationControl, fades);
    selectionDetails.append(heading, row);
  }
  function renderMultipleKeyframes(entries: ReturnType<typeof selectedFrames>) {
    const disabled = () => !canEditLocally || playing || !!preparing || loading || exporting;
    const shape = (value: Online.DemoUniformValue) => Array.isArray(value) ? `vector:${value.length}` : typeof value;
    const signature = JSON.stringify(["multiple-keyframes", entries.map(entry => [entry.item.id, entry.key, entry.frame.id, entry.frame.time, shape(entry.frame.value)]), disabled()]);
    if (sidebarSelectionKey === signature && sidebarItem === entries[0].item) { multipleKeyframeRefresh?.(); return; }
    sidebarSelectionKey = signature;
    sidebarItem = entries[0].item;
    selectionDetails.classList.remove("demo-sketch-selected");
    selectionDetails.replaceChildren();
    const refreshers: Array<() => void> = [];
    const commit = (change: () => void) => {
      if (disabled()) return;
      host.flushUniforms();
      syncDirty();
      change();
      markDirty();
      void previewTime();
    };
    const heading = document.createElement("h2");
    heading.textContent = "Keyframes";
    selectionDetails.append(heading);
    const first = entries[0].frame.value;
    if (entries.every(entry => shape(entry.frame.value) === shape(first))) {
      const row = document.createElement("div");
      row.className = "demo-settings-controls";
      const count = Array.isArray(first) ? first.length : 1;
      for (let component = 0; component < count; component++) {
        const read = (frame: Online.DemoKeyframe) => Array.isArray(frame.value) ? frame.value[component] : frame.value;
        const mixed = () => entries.some(entry => read(entry.frame) !== read(entries[0].frame));
        const input = document.createElement("input");
        const value = read(entries[0].frame);
        input.type = typeof value === "number" ? "number" : typeof value === "boolean" ? "checkbox" : "text";
        input.step = "any";
        input.maxLength = 4096;
        input.setAttribute("aria-label", count > 1 ? `Selected keyframes value ${component + 1}` : "Selected keyframes value");
        const update = () => {
          input.disabled = disabled();
          input.placeholder = mixed() ? "-" : "";
          if (input.type === "checkbox") {
            input.indeterminate = mixed();
            input.checked = mixed() || read(entries[0].frame) === true;
          } else if (input !== document.activeElement) input.value = mixed() ? "" : String(read(entries[0].frame));
        };
        const change = () => {
          const next = typeof value === "number" ? input.valueAsNumber : typeof value === "boolean" ? input.checked : input.value;
          if (typeof next === "number" && !Number.isFinite(next)) return;
          commit(() => {
            for (const entry of entries) {
              if (Array.isArray(entry.frame.value)) entry.frame.value[component] = next as number;
              else entry.frame.value = next;
            }
          });
        };
        input.oninput = change;
        if (typeof value === "number") input.onchange = () => {
          if (mixed() || read(entries[0].frame) !== input.valueAsNumber) change();
        };
        update();
        refreshers.push(update);
        if (typeof value === "number") {
          row.append(createValueControl(input, count > 1 ? `Value ${component + 1}` : "Value", "keyframe", "", {
            showValue: true, mixed,
            read: () => read(entries[0].frame) as number,
            begin: () => { stop(); pointerHistoryGroup = {}; },
            end: () => { pointerHistoryGroup = null; },
          }));
        } else {
          const label = document.createElement("label");
          label.className = "code-sketch-row";
          label.append("Value", input);
          row.append(label);
        }
      }
      selectionDetails.append(row);
    }
    const smoothing = document.createElement("h3");
    smoothing.textContent = "Smoothing";
    const easingRow = document.createElement("div");
    easingRow.className = "demo-interpolation-row";
    for (const incoming of [true, false]) {
      const targets = [...new Map(entries.flatMap(entry => {
        const frames = [...(entry.item.keyframes?.[entry.key] ?? [])].sort((a, b) => a.time - b.time);
        const index = frames.findIndex(frame => frame.id === entry.frame.id);
        const frame = incoming ? frames[index - 1] : frames[index + 1] ? entry.frame : undefined;
        return frame ? [[frame.id, { ...entry, frame }] as const] : [];
      })).values()];
      const representative = targets[0] ?? { ...entries[0], frame: { ...entries[0].frame, interpolation: DEMO_DEFAULT_INTERPOLATION } };
      const controls = keyframeControls(representative.item, { key: representative.key, id: representative.frame.id }, representative.frame, true, {
        mixed: () => targets.some(target => target.frame.interpolation !== targets[0].frame.interpolation),
        change: mode => { if (targets.length) commit(() => { for (const target of targets) target.frame.interpolation = mode; }); },
      });
      const column = document.createElement("div");
      column.className = "demo-interpolation-column";
      const label = document.createElement("div");
      label.className = "demo-interpolation-label";
      label.textContent = incoming ? "Ease In" : "Ease Out";
      if (!targets.length) {
        controls.curveControls!.classList.add("is-endpoint");
        for (const button of controls.curveControls!.querySelectorAll("button")) button.disabled = true;
      }
      column.append(label, controls.curveControls!);
      easingRow.append(column);
      refreshers.push(controls.update);
    }
    const actions = document.createElement("div");
    actions.className = "demo-sidebar-actions";
    const remove = document.createElement("button");
    remove.textContent = "Delete Keyframes";
    remove.disabled = disabled();
    remove.onclick = () => timeline.deleteSelection();
    actions.append(remove);
    selectionDetails.append(smoothing, easingRow, document.createElement("hr"), actions);
    multipleKeyframeRefresh = () => {
      refreshers.forEach(refresh => refresh());
      updateValueControls(selectionDetails);
    };
    multipleKeyframeRefresh();
  }
  function keyframeControls(item: Online.DemoItem, selection: { key: string; id: string }, frame: Online.DemoKeyframe, curve = false, batch?: { mixed(): boolean; change(value: Online.DemoInterpolation): void }) {
    const options: [Online.DemoInterpolation, string][] = [["linear", "Linear"], ["hold", "Hold"], ["ease-in", "Ease in"], ["ease-out", "Ease out"], ["ease-in-out", "Ease in/out"], ["linear-with-easing", "Linear with Easing"]];
    const change = (value: Online.DemoInterpolation) => {
      if (!canEditLocally || playing || preparing) return;
      if (batch) { batch.change(value); return; }
      frame.interpolation = value;
      markDirty();
      void previewTime();
    };
    let interpolation: HTMLButtonElement | HTMLSelectElement;
    let curveControls: HTMLDivElement | undefined;
    let update = () => {};
    if (curve) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-interpolation-curve";
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 200 100");
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      const presets = document.createElement("div");
      presets.className = "demo-interpolation-presets";
      const drawCurve = (path: SVGPathElement, mode: Online.DemoInterpolation) => {
        const curves: Record<Online.DemoInterpolation, string> = {
          "linear-with-easing": "",
          "linear": "M0 100 L200 0",
          "hold": "M0 100 H200 V0",
          "ease-in": "M0 100 C110 100 180 100 200 0",
          "ease-out": "M0 100 C20 0 90 0 200 0",
          "ease-in-out": "M0 100 C100 100 100 0 200 0",
        };
        if (mode === "linear-with-easing") {
          const ramp = 0.26;
          const distance = 2 * ramp / Math.PI;
          const speed = 1 / (2 * distance + 1 - 2 * ramp);
          const sineIn = (t: number) => speed * distance * (1 - Math.cos(t / ramp * Math.PI / 2));
          path.setAttribute("d", Array.from({ length: 201 }, (_, i) => {
            const t = i / 200;
            const value = t < ramp ? sineIn(t) : t > 1 - ramp ? 1 - sineIn(1 - t) : speed * (distance + t - ramp);
            return `${i ? "L" : "M"}${i} ${100 - value * 100}`;
          }).join(" "));
        } else path.setAttribute("d", curves[mode]);
      };
      for (const [mode, name] of options) {
        const preset = document.createElement("button");
        preset.type = "button";
        preset.className = "demo-interpolation-curve demo-interpolation-preset";
        preset.dataset.interpolation = mode;
        preset.setAttribute("aria-label", name);
        preset.title = name;
        preset.disabled = !canEditLocally || playing || !!preparing;
        const preview = svg.cloneNode(false) as SVGSVGElement;
        const previewPath = path.cloneNode(false) as SVGPathElement;
        drawCurve(previewPath, mode);
        preview.append(previewPath);
        preset.append(preview);
        preset.onpointerenter = () => { if (!preset.disabled) draw(mode); };
        preset.onpointerleave = () => draw();
        preset.onfocus = () => draw(mode);
        preset.onblur = () => draw();
        preset.onclick = () => { change(mode); draw(); };
        presets.append(preset);
      }
      const mixedLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
      mixedLabel.setAttribute("x", "100");
      mixedLabel.setAttribute("y", "50");
      mixedLabel.setAttribute("text-anchor", "middle");
      mixedLabel.setAttribute("dominant-baseline", "central");
      mixedLabel.setAttribute("class", "demo-interpolation-mixed");
      mixedLabel.textContent = "-";
      const draw = (preview?: Online.DemoInterpolation) => {
        const mode = preview ?? frame.interpolation;
        const mixed = batch?.mixed() ?? false;
        const showMixed = mixed && preview === undefined;
        path.setAttribute("visibility", showMixed ? "hidden" : "visible");
        mixedLabel.setAttribute("visibility", showMixed ? "visible" : "hidden");
        const name = showMixed ? "-" : options.find(([value]) => value === mode)![1];
        button.setAttribute("aria-label", `${name}. Cycle keyframe interpolation`);
        button.title = name;
        drawCurve(path, mode);
        for (const preset of presets.querySelectorAll<HTMLButtonElement>("button")) preset.setAttribute("aria-pressed", String(!mixed && preset.dataset.interpolation === frame.interpolation));
      };
      draw();
      update = () => draw();
      svg.append(path, mixedLabel);
      button.append(svg);
      button.onclick = () => {
        change(options[(options.findIndex(([value]) => value === frame.interpolation) + 1) % options.length][0]);
        draw();
      };
      curveControls = document.createElement("div");
      curveControls.className = "demo-interpolation-control";
      curveControls.append(presets, button);
      interpolation = button;
    } else {
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Keyframe interpolation");
      for (const [value, text] of options) select.add(new Option(text, value));
      select.value = frame.interpolation;
      select.title = "Interpolation from this keyframe to the next";
      select.onchange = () => change(select.value as Online.DemoInterpolation);
      interpolation = select;
    }
    interpolation.disabled = !canEditLocally || playing || !!preparing;
    const remove = document.createElement("button");
    remove.textContent = "Delete Keyframe";
    remove.disabled = !canEditLocally;
    remove.onclick = () => {
      if (timeline.deleteSelection()) return;
      const frames = item.keyframes?.[selection.key];
      if (!frames) return;
      const index = frames.findIndex(candidate => candidate.id === frame.id);
      if (index < 0) return;
      frames.splice(index, 1);
      if (!frames.length) delete item.keyframes![selection.key];
      clearDemoSelection();
      markDirty();
      void previewTime();
    };
    return { interpolation, remove, curveControls, update };
  }
  function duplicateClip(item: Online.DemoItem) {
    if (!canEditLocally || playing || preparing) return;
    host.flushUniforms();
    const current = demo.items.indexOf(item);
    if (current < 0 || demo.items.length >= 10000) return;
    const copy = structuredClone(item);
    copy.id = randomUUID();
    for (const frames of Object.values(copy.keyframes ?? {})) for (const frame of frames) frame.id = randomUUID();
    demo.items.splice(current + 1, 0, copy);
    selectClip(copy);
    markDirty();
    timeline.fitIfOverflow();
    const start = demo.items.slice(0, current + 1).reduce((sum, clip) => sum + duration(clip), 0);
    const afterFade = Math.min(copy.fadeInDuration ?? 0, Math.max(0, duration(copy) - 1 / 60));
    void seek(start + afterFade, current + 1);
  }
  function clipSplitTime(item: Online.DemoItem): number | null {
    const index = demo.items.indexOf(item);
    if (index < 0 || !canEditLocally || playing || preparing || loading || exporting || demo.items.length >= 10000) return null;
    const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
    const time = currentTime - offset;
    return time >= 0.25 && duration(item) - time >= 0.25 ? time : null;
  }
  function splitClip(item: Online.DemoItem) {
    if (clipSplitTime(item) === null) return;
    host.flushUniforms();
    const time = clipSplitTime(item);
    if (time === null) return;
    pointerHistoryGroup = null;
    fieldHistoryGroup = null;
    syncDirty();
    const index = demo.items.indexOf(item);
    const right = structuredClone(item);
    right.id = randomUUID();
    right.duration = duration(item) - time;
    right.fadeInDuration = 0;
    const leftFrames: NonNullable<Online.DemoItem["keyframes"]> = {};
    const rightFrames: NonNullable<Online.DemoItem["keyframes"]> = {};
    for (const [key, frames] of Object.entries(item.keyframes ?? {})) {
      if (!frames.length) continue;
      const sorted = [...frames].sort((a, b) => a.time - b.time);
      const value = sampleDemoUniform(sorted, time)!;
      const interpolation = [...sorted].reverse().find(frame => frame.time <= time)?.interpolation ?? sorted[0].interpolation;
      leftFrames[key] = sorted.filter(frame => frame.time < time);
      leftFrames[key].push({ id: randomUUID(), time, value: structuredClone(value), interpolation });
      rightFrames[key] = sorted.filter(frame => frame.time >= time).map(frame => ({ ...structuredClone(frame), id: randomUUID(), time: frame.time - time }));
      if (!rightFrames[key].some(frame => frame.time === 0)) rightFrames[key].unshift({ id: randomUUID(), time: 0, value: structuredClone(value), interpolation });
    }
    if (Object.keys(leftFrames).length) {
      item.keyframes = leftFrames;
      right.keyframes = rightFrames;
    }
    item.duration = time;
    item.fadeOutDuration = 0;
    demo.items.splice(index + 1, 0, right);
    selectClip(right);
    markDirty();
    void seek(currentTime, index + 1);
  }
  function moveClip(item: Online.DemoItem, to: number) {
    if (!canEditLocally || playing || preparing || loading || exporting || restoringHistory) return;
    host.flushUniforms();
    const from = demo.items.indexOf(item);
    if (from < 0 || to < 0 || to >= demo.items.length || from === to) return;
    demo.items.splice(from, 1);
    demo.items.splice(to, 0, item);
    selectClip(item);
    markDirty();
    void preview(to);
  }
  function sketchActions(item: Online.DemoItem, timelineLabels = false): HTMLElement {
    const row = document.createElement("div");
    row.className = timelineLabels ? "demo-slot" : "demo-slot demo-sidebar-actions";
    const index = demo.items.indexOf(item);
    const replace = document.createElement("button");
    replace.className = "demo-assign";
    replace.textContent = timelineLabels ? "Replace Sketch" : "Replace";
    replace.disabled = !canEditLocally || playing || !!preparing;
    replace.onclick = () => { if (canEditLocally && !playing && !preparing) pick(item); };
    const duplicate = document.createElement("button");
    duplicate.textContent = "Duplicate";
    duplicate.disabled = replace.disabled || demo.items.length >= 10000;
    duplicate.onclick = () => duplicateClip(item);
    const split = document.createElement("button");
    split.textContent = "Split";
    split.dataset.demoSplit = item.id;
    split.disabled = clipSplitTime(item) === null;
    split.onclick = () => splitClip(item);
    const move = (offset: number) => moveClip(item, demo.items.indexOf(item) + offset);
    const earlier = document.createElement("button");
    earlier.textContent = "Move left";
    earlier.disabled = !canEditLocally || playing || !!preparing || index <= 0;
    earlier.onclick = () => move(-1);
    const later = document.createElement("button");
    later.textContent = timelineLabels ? "Move Right" : "Move right";
    later.disabled = !canEditLocally || playing || !!preparing || index >= demo.items.length - 1;
    later.onclick = () => move(1);
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.disabled = !canEditLocally || playing || !!preparing;
    remove.onclick = () => {
      const current = demo.items.indexOf(item);
      if (!canEditLocally || playing || preparing || current < 0) return;
      demo.items.splice(current, 1);
      clearDemoSelection();
      markDirty();
      void preview(Math.min(current, demo.items.length - 1));
    };
    row.append(replace, duplicate, split, earlier, later, remove);
    return row;
  }
  function renderSlots() {
    slots.replaceChildren();
    syncSketchAudioRows();
    timeline.render();
    const selectionSignature = JSON.stringify(readSelection());
    if (selectionHistoryReady && !restoringHistory && selectionSignature !== lastSelectionHistory) {
      demoHistory.record(historySnapshot(), pointerHistoryGroup);
      lastSelectionHistory = selectionSignature;
    }
    updateTime(currentTime);
    add.disabled = readOnly || playing || !!preparing;
    fitSketch.disabled = !demo.items.length;
    exportVideo.disabled = !demo.items.length || !!preparing || loading || exporting;
    if (selectionCleared || sidebarMode === "audio" || selectedClips().length > 1 || selectedFrames().length > 1) return;
    const selectedItemId = selectedKeyframe?.itemId ?? selectedClipId;
    const item = demo.items.find(item => item.id === selectedItemId);
    if (!item) return;
    const index = demo.items.indexOf(item);
    const slot = document.createElement("div");
    slot.className = "demo-slot";
    const selection = selectedKeyframe;
    const frame = selection ? item.keyframes?.[selection.key]?.find(frame => frame.id === selection.id) : null;
    if (frame && selection) {
      const label = document.createElement("span");
      label.textContent = `${selection.key.split(" / ").pop()} at ${frame.time.toFixed(3)} s`;
      const coincident = Object.entries(item.keyframes ?? {}).flatMap(([key, frames]) => frames.filter(other => other.time === frame.time).map(other => ({ key, frame: other })));
      if (coincident.length > 1) {
        const uniform = document.createElement("select");
        uniform.setAttribute("aria-label", "Selected keyframe uniform");
        for (const entry of coincident) {
          const option = document.createElement("option");
          option.value = entry.frame.id;
          option.textContent = entry.key.split(" / ").pop() ?? entry.key;
          uniform.append(option);
        }
        uniform.value = frame.id;
        uniform.onchange = () => {
          const entry = coincident.find(entry => entry.frame.id === uniform.value)!;
          sidebarMode = "selection";
          selectedKeyframe = { itemId: item.id, key: entry.key, id: entry.frame.id };
          void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + entry.frame.time, index);
        };
        slot.append(uniform);
      }
      const { interpolation, remove: removeKeyframe } = keyframeControls(item, selection, frame);
      slot.append(label, interpolation, removeKeyframe);
    } else if (!selection) {
      slot.append(...sketchActions(item, true).childNodes);
    }
    if (slot.childNodes.length) slots.append(slot);
  }
  const previewTime = () => seek(currentTime, selected >= 0 ? selected : undefined);
  const slotAt = (time: number) => {
    let offset = 0;
    for (let index = 0; index < demo.items.length; index++) {
      const length = duration(demo.items[index]);
      if (time < offset + length || index === demo.items.length - 1) return { index, localTime: Math.min(length, time - offset), length };
      offset += length;
    }
    return { index: 0, localTime: 0, length: demo.defaultDuration };
  };
  const waitForSoundtrack = async (time: number, signal: AbortSignal) => {
    const started = performance.now();
    let lastProgress = started;
    let best = 0;
    while (true) {
      signal.throwIfAborted();
      const now = performance.now();
      const lead = Math.min(8, DEMO_AUDIO_BUFFER + Math.max(0, now - started - 1500) / 2000);
      demoAudio.forEach(audio => audio.prime(time));
      const progress = Math.min(...demoAudio.map(audio => audio.bufferFraction(time, lead)));
      if (progress >= 1) return;
      if (progress > best + 0.01) {
        best = progress;
        lastProgress = now;
      }
      if (demoAudio.some(audio => audio.downloading)) lastProgress = now;
      if (now - lastProgress > 20000) {
        demoAudio.forEach(audio => audio.markUnavailable(time, lead));
        throw new Error("Audio unavailable");
      }
      await new Promise<void>(resolve => setTimeout(resolve, 75));
    }
  };
  const togglePlaying = async (skipFailedTracks = false) => {
    if (wantsPlayback || playing || preparing) { stop(); renderSlots(); return; }
    if (loading || !demo.items.length || audioMix.needsInteraction || player && buffer?.audioNeedsInteraction()) return;
    const activation = audioMix.resume();
    void activation.catch(() => {});
    stop();
    const token = generation;
    const audioRun = new AbortController();
    playbackAudio = audioRun;
    wantsPlayback = true;
    demoAudio.forEach(audio => audio.retry(skipFailedTracks));

    const startAt = async (position: number): Promise<void> => {
      const abort = new AbortController();
      audioBuffering = abort;
      playing = false;
      host.pause();
      buffer!.reset();
      const slot = slotAt(position);
      selected = slot.index;
      updateTime(position);
      updatePlay(false, true);
      status.textContent = "Buffering audio...";
      try {
        const prepareVisuals = async () => {
          try {
            const render = buffer!.renderStart(slot.index, slot.localTime, slot.length, abort.signal);
            if (player) await Promise.all([render, buffer!.prepareAudio(slot.index, slot.localTime, slot.length, abort.signal)]);
            else await render;
          } catch (cause) {
            if (!abort.signal.aborted) shaderFailure = cause instanceof Error ? cause.message : String(cause);
            throw cause;
          }
        };
        await Promise.all([
          prepareVisuals(),
          activation,
          waitForSoundtrack(position, abort.signal),
        ]);
        if (token !== generation) return;
        await Promise.all(demoAudio.map(audio => audio.start(position)));
        if (token !== generation) return;
        playing = true;
        updatePlay(true);
        status.textContent = "Buffered";
        host.playbackReady?.();
        let previous = performance.now();
        let lastProgress = previous;
        let prefetchIndex = -1;
        const tick = (now: number) => {
          if (token !== generation || !playing) return;
          const time = Math.min(totalDuration(), currentTime + Math.max(0, now - previous) / 1000);
          previous = now;
          if (demoAudio.some(audio => audio.stalled(time)) || player && buffer!.audioStalled(selected)) {
            void startAt(currentTime).catch(fail);
            return;
          }
          const { index, localTime, length } = slotAt(time);
          if (player && index !== selected && !buffer!.audioReady(index, localTime, length)) {
            void startAt(time - localTime).catch(fail);
            return;
          }
          if (player && length - localTime < DEMO_AUDIO_BUFFER && index + 1 < demo.items.length && prefetchIndex !== index + 1) {
            prefetchIndex = index + 1;
            void buffer!.prepareAudio(prefetchIndex, 0, duration(demo.items[prefetchIndex]), audioRun.signal).catch(() => {});
          }
          if (selected !== index) { selected = index; renderSlots(); }
          buffer!.activate(index, localTime, length, true);
          if (token !== generation || !playing) return;
          updateTime(time);
          if (host.playbackProgress && now - lastProgress >= 1000) {
            host.playbackProgress();
            lastProgress = now;
          }
          if (time >= totalDuration()) {
            stop();
            renderSlots();
            host.playbackFinished?.(time);
          } else playbackFrame = requestAnimationFrame(tick);
        };
        buffer!.activate(slot.index, slot.localTime, slot.length, true);
        updateTime(position);
        playbackFrame = requestAnimationFrame(tick);
      } finally {
        abort.abort();
        if (audioBuffering === abort) {
          audioBuffering = null;
        }
      }
    };
    const fail = (cause: unknown) => {
      if (token !== generation) return;
      stop();
      if (cause instanceof DOMException && cause.name === "AbortError") status.textContent = "Buffering cancelled";
      else report(cause);
      renderSlots();
      const message = status.textContent;
      if (message?.startsWith("Audio unavailable")) {
        if (host.playbackFinished) {
          console.error("Showcase demo skipped because audio was unavailable.", cause);
          host.playbackFinished(null);
          return;
        }
        const failedGeneration = generation;
        void confirmPopup("Audio unavailable", message, "Skip failed tracks").then(skip => {
          if (generation !== failedGeneration) return;
          if (skip) void togglePlaying(true);
          else host.playbackFinished?.(null);
        });
      } else {
        host.playbackFinished?.(null);
      }
    };
    try {
      await seekQueue;
      if (token !== generation) return;
      await ensureBuffered();
      if (token !== generation) return;
      await startAt(currentTime >= totalDuration() ? 0 : currentTime);
    } catch (cause) {
      fail(cause);
    }
  };

  play.onclick = () => { void togglePlaying(); };
  const canvas = document.getElementById("canvas");
  const toggleCanvasPlayback = () => { void togglePlaying(); };
  canvas?.addEventListener("click", toggleCanvasPlayback);
  window.addEventListener("pagehide", () => canvas?.removeEventListener("click", toggleCanvasPlayback), { once: true });
  host.playback({
    reportError: message => { renderErrors.add(message); },
    confirmDeparture: async () => {
      await pendingSave;
      host.flushUniforms();
      syncDirty();
      if (!dirty) return true;
      if (navigationConfirmation) return navigationConfirmation;
      navigationConfirmation = confirmUnsavedChanges({
        kind: "demo",
        save: readOnly ? undefined : async () => {
          await saveDemo();
          return !dirty;
        },
        saveError: () => status.textContent,
        onDiscard: () => {
          draftStore?.clear();
          draftStore = null;
        },
      }).finally(() => { navigationConfirmation = null; });
      return navigationConfirmation;
    },
    setNavigatingAway: () => { navigatingAway = true; },
    status: () => preparing || audioBuffering || status.textContent?.startsWith("Audio unavailable") ? status.textContent ?? "" : audioMix.needsInteraction || player && buffer?.audioNeedsInteraction() ? "Tap to enable audio" : "",
    time: () => currentTime,
    duration: totalDuration,
    downsample: () => demo.items[selected]?.downsample ?? null,
    maxResolution: () => demo.items[selected]?.downsample != null ? demo.items[selected]?.maxResolution : undefined,
    fade: (index = selected, localTime) => {
      if (!exporting && (timeline.draggingKeyframes || uniformPointer !== null)) return 1;
      const item = demo.items[index];
      const offset = demo.items.slice(0, Math.max(0, index)).reduce((sum, item) => sum + duration(item), 0);
      const time = localTime ?? Math.max(0, currentTime - offset);
      const clipFade = item ? demoFade(time, duration(item), item.fadeInDuration, item.fadeOutDuration) : 1;
      return clipFade * demoFade(localTime === undefined ? currentTime : offset + time, totalDuration(), demo.fadeInDuration, demo.fadeOutDuration);
    },
    playing: () => playing,
    audioMix: channel => ({
      sources: channel ? demoAudio.slice(channel - 1, channel) : demoAudio,
      time: currentTime,
      playing,
      sampleRate: audioMix.sampleRate,
    }),
    seek: time => { selectSketchAtTime(time); void seek(time); },
    setPlaying: active => { if (active !== playing || preparing || wantsPlayback && !playing) void togglePlaying(); },
    item: index => timeline.previewItem(demo.items[index]),
    keyframeActive: (index, key) => !!currentKeyframe(index, key),
    keyframeTime: (index, key) => currentKeyframe(index, key)?.time,
    toggleKeyframe: (index, edit) => {
      if (!canEditLocally || loading || preparing || exporting || !demo.items[index]) return;
      stop();
      const item = demo.items[index];
      const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
      const time = Math.round(Math.max(0, Math.min(duration(item), currentTime - offset)) * 1000) / 1000;
      item.keyframes ??= {};
      const frames = item.keyframes[edit.key] ??= [];
      const existing = frames.findIndex(frame => frame.id === currentKeyframe(index, edit.key)?.id);
      if (existing >= 0) {
        frames.splice(existing, 1);
        if (!frames.length) {
          delete item.keyframes[edit.key];
        }
        selectedKeyframe = null;
      } else {
        const frame = { id: randomUUID(), time, value: structuredClone(edit.value), interpolation: DEMO_DEFAULT_INTERPOLATION };
        frames.push(frame);
        frames.sort((a, b) => a.time - b.time);
        selectFrame(item, edit.key, frame);
      }
      buffer?.activate(index, Math.max(0, currentTime - offset), duration(item));
      markDirty();
    },
    editUniforms: action => {
      if (!canEditLocally || playing || loading || preparing || exporting || restoringHistory) return;
      host.flushUniforms();
      pointerHistoryGroup = null;
      fieldHistoryGroup = null;
      syncDirty();
      pointerHistoryGroup = {};
      try {
        action();
        host.flushUniforms();
        syncDirty();
      } finally { pointerHistoryGroup = null; }
    },
    recordUniforms: (index, edits, autoAdd = false) => {
      if (!canEditLocally || !demo.items[index] || loading || preparing || exporting || !edits.length) return;
      const item = demo.items[index];
      const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
      const time = Math.round(Math.max(0, Math.min(duration(item), currentTime - offset)) * 1000) / 1000;
      let changed = false;
      for (const edit of edits) {
        if (autoAdd) {
          const frames = (item.keyframes ??= {})[edit.key] ??= [];
          let frame = currentKeyframe(index, edit.key);
          if (frame) frame.value = structuredClone(edit.value);
          else {
            frame = { id: randomUUID(), time, value: structuredClone(edit.value), interpolation: DEMO_DEFAULT_INTERPOLATION };
            frames.push(frame);
          }
          frames.sort((a, b) => a.time - b.time);
          selectFrame(item, edit.key, frame);
          changed = true;
        } else if (!item.keyframes?.[edit.key]?.length) {
          (item.uniforms ??= {})[edit.key] = structuredClone(edit.value);
          changed = true;
        }
      }
      if (changed) markDirty();
      else syncDirty();
    },
  });

  const resizePanel = (height: number) => {
    stop();
    const next = Math.max(120, Math.min(window.innerHeight * 0.6, height));
    document.documentElement.style.setProperty("--demo-height", `${next}px`);
    localStorage.setItem("demo_panel_height", String(next));
    resizeHandle.setAttribute("aria-valuenow", String(Math.round(next)));
    host.resize();
  };
  const storedHeight = Number(localStorage.getItem("demo_panel_height"));
  if (storedHeight > 0) resizePanel(storedHeight);
  let resizing = false;
  resizeHandle.onpointerdown = event => { if (preparing) return; resizing = true; resizeHandle.classList.add("dragging"); resizeHandle.setPointerCapture(event.pointerId); event.preventDefault(); };
  resizeHandle.onpointermove = event => { if (resizing) resizePanel(panel.getBoundingClientRect().bottom - event.clientY); };
  const endResize = () => { resizing = false; resizeHandle.classList.remove("dragging"); };
  resizeHandle.onpointerup = endResize;
  resizeHandle.onpointercancel = endResize;
  resizeHandle.onkeydown = event => { if (preparing) return; if (["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); resizePanel(panel.clientHeight + (event.key === "ArrowUp" ? 20 : -20)); } };
  window.addEventListener("resize", () => host.resize());
  window.addEventListener("pagehide", () => { stop(); for (const audio of demoAudio) audio.dispose(); for (const rows of sketchAudioRows.values()) for (const { audio } of rows) audio.dispose(); audioMix.dispose(); buffer?.dispose(); timeline.destroy(); });
  const performSaveDemo = async () => {
    if (readOnly) return;
    saving = true;
    syncDirty();
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      host.flushUniforms();
      syncDirty();
      if (unsaved && !dirty && !canSaveGalleryCopy()) return;
      if (invalidDefaultDuration !== null) { status.textContent = "Invalid default demo duration"; return; }
      if (invalidDurations.size) {
        status.textContent = "Correct the invalid clip duration before saving";
        sidebar.querySelector<HTMLInputElement>("input[data-demo-duration]:invalid")?.reportValidity();
        return;
      }
      if (invalidFades.size) {
        status.textContent = "Correct the invalid fade duration before saving";
        (panel.querySelector<HTMLInputElement>("input[data-demo-fade]:invalid") ?? sidebar.querySelector<HTMLInputElement>("input[data-demo-fade]:invalid"))?.reportValidity();
        return;
      }
      const submitted = demoDraft(demo);
      const wasUnsaved = unsaved;
      const updated = unsaved ? await Online.createDemo(submitted) : await Online.updateDemo(demo.id, submitted, demo.editVersion ?? 0);
      if (wasUnsaved) {
        draftStore?.clear();
        unsaved = false;
        demo.id = updated.id;
        demo.shortId = updated.shortId;
        demo.createdAt = updated.createdAt;
        demo.updatedAt = updated.updatedAt;
        demo.savedAt = updated.savedAt;
        demo.thumbnailUrl = updated.thumbnailUrl;
        draftStore = host.draftsEnabled && user ? new DemoDraftStore(user.username, updated.id) : null;
        const url = new URL(location.href);
        url.pathname = `/demo/${encodeURIComponent(updated.shortId ?? updated.id)}`;
        url.searchParams.delete("public");
        url.searchParams.delete("revision");
        history.replaceState(history.state, "", url);
        rememberDemo();
        try { localStorage.removeItem(viewStorageKey); } catch {}
        viewStorageKey = `${site.slug}:demo-view:${user?.username ?? "public"}:${updated.id}`;
        renderMoreMenu();
      }
      demo.editVersion = updated.editVersion ?? demo.editVersion;
      demo.thumbnailManual = demo.thumbnailManual || updated.thumbnailManual;
      if (user?.guest) {
        // Guest saves copy public dependencies into IndexedDB. Reconcile only
        // the IDs that still match the submission, preserving in-flight edits.
        const copies = new Map(updated.items.map(item => [item.id, item.sketchId]));
        for (const item of submitted.items) {
          const localId = copies.get(item.id);
          if (!item.sketchId?.startsWith("gallery-") || !localId) continue;
          const current = demo.items.find(candidate => candidate.id === item.id);
          if (current?.sketchId === item.sketchId) current.sketchId = localId;
          item.sketchId = localId;
        }
      }
      editing.accept(submitted, updated);
      const unchanged = editing.matches(demo, submitted) && invalidDefaultDuration === null && !invalidDurations.size && !invalidFades.size;
      if (unchanged) { demo = updated; demoHistory.replace(historySnapshot()); }
      syncDirty();
      document.getElementById("header-editing-name")!.textContent = demo.title;
      renderSlots();
      if (wasUnsaved) settings.click();
      let thumbnailFailed = false;
      if (!demo.thumbnailManual) {
        const restoreTime = currentTime;
        const restoreIndex = selected;
        const resumePlaying = playing;
        try {
          const first = demo.items[0];
          const thumbnailTime = Math.min(Math.max(0, totalDuration() - 1 / 60), Math.max(0.5, Math.max(demo.fadeInDuration ?? 0, first?.fadeInDuration ?? 0) + 0.25));
          await seek(thumbnailTime);
          const blob = await host.thumbnail();
          if (!blob) throw new Error("Could not generate demo thumbnail");
          await Online.uploadDemoThumbnail(demo.id, blob, false);
        } catch {
          thumbnailFailed = true;
        } finally {
          await seek(restoreTime, restoreIndex >= 0 && restoreIndex < demo.items.length ? restoreIndex : undefined);
          if (resumePlaying) await togglePlaying();
        }
      }
      status.textContent = dirty ? "Saved; newer changes are unsaved" : "Demo saved";
      if (thumbnailFailed) status.textContent += "; thumbnail could not be updated";
    } catch (cause) {
      report(cause);
    } finally {
      saving = false;
      syncDirty();
    }
  };
  const saveDemo = () => pendingSave ??= performSaveDemo().finally(() => { pendingSave = null; });
  save.onclick = () => { void saveDemo(); };
  const saveShortcut = (event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && !timeline.interacting && !loading && !preparing && !exporting) void saveDemo();
  };
  window.addEventListener("keydown", saveShortcut, { capture: true });
  window.addEventListener("pagehide", () => window.removeEventListener("keydown", saveShortcut, { capture: true }), { once: true });
  settings.hidden = readOnly;
  settings.onclick = () => {
    if (readOnly) return;
    sidebarMode = "demo";
    stop();
    renderSlots();
    closeMore();
    demoSettings.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Demo settings";
    const changes: SketchMetadataChanges = {};
    const fields = createSketchMetadataSettings({ ...demo, guest: user?.guest, id: unsaved ? null : demo.id, kind: "demo", purpose: null, publicLink: demo.publicLink ?? null, historical: !!demo.historical, canSetEditableBy: demo.manageable, canSetPermissions: demo.manageable, isAdmin: user?.role === "admin", isVisitor: user?.role === "visitor", sections: [...sections], categories: [...categories], classes: [...classes] }, changes, () => { Object.assign(demo, changes); markDirty(); }, () => { void copy("save_as"); }, {
      create: async () => {
        const link = await Online.createPublicLink(demo.id, "demo");
        demo.publicLink = link;
        demo.hasPublicLink = true;
        return link;
      },
      revoke: async () => {
        await Online.revokePublicLink(demo.id, "demo");
        demo.publicLink = null;
        demo.hasPublicLink = false;
      },
    }, confirmPopup);
    const apply = document.createElement("button");
    settingsApply = apply;
    apply.className = "code-sketch-save";
    apply.textContent = "Save demo settings";
    apply.hidden = !canEditLocally;
    const thumbnail = document.createElement("button");
    thumbnail.textContent = "Regenerate thumbnail";
    thumbnail.dataset.demoAction = "thumbnail";
    thumbnail.hidden = !canEditLocally || unsaved;
    thumbnail.onclick = async () => {
      thumbnail.disabled = true;
      try {
        const blob = await host.thumbnail();
        if (blob) { await Online.uploadDemoThumbnail(demo.id, blob); demo.thumbnailManual = true; status.textContent = "Demo thumbnail saved"; }
      } catch (cause) { report(cause); }
      finally {
        thumbnail.disabled = false;
      }
    };
    apply.onclick = () => { void saveDemo(); };
    const remove = document.createElement("button");
    remove.textContent = "Delete demo";
    remove.dataset.demoAction = "delete";
    remove.hidden = !demo.manageable || unsaved;
    remove.onclick = async () => {
      if (!await confirmPopup("Delete demo", `Delete ${demo.title}?`, "Delete demo")) return;
      try { await Online.deleteDemo(demo.id); dirty = false; location.href = "/browse?list=demos"; } catch (cause) { report(cause); }
    };
    const visuals = createVisualSettings({ ...(demo.render ?? { aspect: null, downsample: null, fixedResolution: null }) }, changes => {
      demo.render = { ...(demo.render ?? { aspect: null, downsample: null, fixedResolution: null }), ...changes };
      host.visuals(demo.render);
      markDirty();
    }, canEditLocally, { hideFixedResolution: true });
    const fades = createClipFadeControls({
      storageKey: `${site.slug}:clip-fade:${user?.username ?? "local"}:${demo.id}:main`,
      label: "Demo",
      defaults: { fadeInDuration: DEMO_DEFAULT_FADE_IN, fadeOutDuration: DEMO_DEFAULT_FADE_OUT },
      read: () => demo,
      duration: totalDuration,
      disabled: () => !canEditLocally || playing || !!preparing,
      begin: () => { stop(); pointerHistoryGroup = {}; },
      end: () => { pointerHistoryGroup = null; },
      invalid: (field, value) => {
        const key = JSON.stringify([null, field]);
        if (value === null) invalidFades.delete(key);
        else { invalidFades.set(key, value); syncDirty(); }
      },
      change: (field, value) => { demo[field] = value; markDirty(); void seek(currentTime); },
    });
    const aspectRow = visuals.firstElementChild!;
    const aspect = createAspectControl(aspectRow.querySelector("select")!);
    aspectRow.remove();
    const controlsRow = document.createElement("div");
    controlsRow.className = "demo-settings-controls";
    controlsRow.append(aspect, fades);
    const quality = document.createElement("h3");
    quality.textContent = "Quality";
    visuals.prepend(quality);
    const infoHeading = fields.querySelector("h3");
    if (infoHeading?.textContent === "Info") infoHeading.remove();
    fields.querySelector("textarea")!.closest("label")!.after(controlsRow);
    demoSettings.append(heading, fields, visuals, apply, thumbnail, remove);
    if (demo.historical) {
      const saved = document.createElement("button");
      saved.textContent = "Open saved demo";
      saved.onclick = () => { const url = new URL(location.href); url.searchParams.delete("revision"); navigate(url); };
      const restore = document.createElement("button");
      restore.textContent = "Restore revision";
      restore.hidden = !demo.canRestore;
      restore.onclick = async () => {
        restore.disabled = true;
        try {
          await Online.updateDemo(demo.id, { restoreRevisionId: demo.revisionId }, demo.editVersion ?? 0);
          saved.click();
        } catch (cause) { report(cause); restore.disabled = false; }
      };
      demoSettings.append(saved, restore);
    }
    syncDirty();
  };
  const recordVideo = async (settings: CaptureSettings, progress: (frame: number, total: number) => void, signal: { cancelled: boolean }) => {
        const restoreTime = currentTime;
        exporting = true;
        stop();
        renderSlots();
        try {
          await ensureBuffered();
          if (signal.cancelled) throw new DOMException("Export cancelled", "AbortError");
          const record = buffer?.record;
          if (!record) throw new DOMException("Export unavailable", "NotSupportedError");
          return await record(settings, progress, signal, async () => {
            const tracks: CaptureAudioTrack[] = [];
            try {
              for (const [index, audio] of demoAudio.entries()) {
                const clips = await audio.capture(settings.length, signal);
                tracks.push(...clips.map(clip => ({ ...clip, channel: index + 1 })));
              }
              return tracks;
            } catch (cause) {
              for (const track of tracks) track.restore();
              throw cause;
            }
          });
        } finally {
          exporting = false;
          await seek(restoreTime);
          host.resize();
          renderSlots();
        }
      };
  exportVideo.onclick = () => {
    if (import.meta.env.MODE === "demo-archive") return;
    if (!canExport) return;
    host.flushUniforms();
    stop();
    renderSlots();
    openVideoExport({ id: `demo:${demo.id}`, title: demo.title, length: totalDuration(), record: recordVideo });
  };
  const restoreHistory = async (redo: boolean) => {
    if (!canEditLocally || preparing || timeline.interacting || restoringHistory) return;
    host.flushUniforms();
    const snapshot = redo ? demoHistory.redo() : demoHistory.undo();
    if (!snapshot) return;
    stop();
    restoringHistory = true;
    try {
      Object.assign(demo, snapshot.draft);
      host.visuals(demo.render);
      invalidDefaultDuration = snapshot.invalidDefaultDuration;
      invalidDurations.clear();
      invalidFades.clear();
      for (const [id, value] of snapshot.invalidDurations) invalidDurations.set(id, value);
      for (const [id, value] of snapshot.invalidFades) invalidFades.set(id, value);
      pointerHistoryGroup = null;
      fieldHistoryGroup = null;
      const selection = snapshot.selection;
      if (selection) {
        selectedClipId = demo.items.some(item => item.id === selection.clipId) ? selection.clipId : null;
        selectedClipIds.clear();
        for (const id of selection.clipIds) if (demo.items.some(item => item.id === id)) selectedClipIds.add(id);
        clipSelectionAnchor = demo.items.some(item => item.id === selection.anchor) ? selection.anchor : selectedClipId;
        const frame = selection.keyframe;
        selectedKeyframe = frame && demo.items.find(item => item.id === frame.itemId)?.keyframes?.[frame.key]?.some(candidate => candidate.id === frame.id) ? frame : null;
        selectedAudio = selection.audio;
        selectedSketchAudioKey = selection.sketchAudioKey ?? null;
        sidebarMode = selection.sidebar;
        if (sidebarMode === "selection" && !selectedClipId && !selectedKeyframe || sidebarMode === "audio" && !readAudio(selectedAudio)) sidebarMode = "intro";
        selectionCleared = selection.cleared || sidebarMode === "intro";
        timeline.restoreKeyframeSelection(selection.keyframeIds);
      }
      lastSelectionHistory = JSON.stringify(readSelection());
      sidebarSelectionKey = "";
      if (sidebarMode === "demo") settings.click();
      syncDirty();
      renderSlots();
      const preview = snapshot.uniformPreview;
      const previewItem = preview ? demo.items[preview.index] : null;
      const time = preview && previewItem ? demo.items.slice(0, preview.index).reduce((sum, item) => sum + duration(item), 0) + preview.time : currentTime;
      await seek(time, preview && previewItem ? preview.index : undefined);
      if (preview && previewItem) buffer?.restoreUniformPreview(preview.index, preview.edits);
      GUI.requestRender();
    } finally { restoringHistory = false; }
  };
  function selectSketchAtTime(time: number) {
    if (readOnly) return;
    let offset = 0;
    const item = demo.items.find((item, index) => {
      offset += duration(item);
      return time < offset || index === demo.items.length - 1;
    });
    if (item && (selectionCleared || selectedClipId !== item.id || selectedKeyframe || sidebarMode !== "selection")) selectClip(item);
  }
  function selectFrame(item: Online.DemoItem, key: string, frame: Online.DemoKeyframe) {
    selectionCleared = false;
    selectedClipId = null;
    selectedKeyframe = { itemId: item.id, key, id: frame.id };
    sidebarMode = "selection";
    timeline.clearSelection(false);
  }
  function selectedFrames() {
    if (selectionCleared || sidebarMode !== "selection" || !selectedKeyframe) return [];
    return timeline.selectedKeyframes().flatMap(selection => {
      const item = demo.items.find(item => item.id === selection.itemId);
      const frame = item?.keyframes?.[selection.key]?.find(frame => frame.id === selection.id);
      return item && frame ? [{ item, key: selection.key, frame }] : [];
    });
  }
  function selectedClips(): Online.DemoItem[] {
    if (selectionCleared || selectedKeyframe || sidebarMode !== "selection" || !selectedClipId) return [];
    if (!selectedClipIds.has(selectedClipId)) return demo.items.filter(item => item.id === selectedClipId);
    return demo.items.filter(item => selectedClipIds.has(item.id));
  }
  function selectClipWithModifiers(item: Online.DemoItem, modifiers: { range: boolean; additive: boolean }) {
    const current = selectedClips();
    if (!current.length) { selectClip(item); return; }
    selectedClipIds.clear();
    for (const clip of current) selectedClipIds.add(clip.id);
    if (modifiers.range) {
      const anchor = demo.items.findIndex(clip => clip.id === (clipSelectionAnchor ?? selectedClipId));
      const end = demo.items.indexOf(item);
      if (!modifiers.additive) selectedClipIds.clear();
      for (const clip of demo.items.slice(Math.min(anchor < 0 ? end : anchor, end), Math.max(anchor < 0 ? end : anchor, end) + 1)) selectedClipIds.add(clip.id);
    } else {
      if (selectedClipIds.has(item.id)) selectedClipIds.delete(item.id);
      else selectedClipIds.add(item.id);
      clipSelectionAnchor = item.id;
    }
    if (!selectedClipIds.size) { clearDemoSelection(); return; }
    selectedClipId = selectedClipIds.has(item.id) ? item.id : demo.items.find(clip => selectedClipIds.has(clip.id))!.id;
    selectedKeyframe = null;
    selectionCleared = false;
    sidebarMode = "selection";
    timeline.clearSelection(false);
  }
  function selectClip(item: Online.DemoItem) {
    if (readOnly) return;
    selectionCleared = false;
    selectedClipId = item.id;
    selectedClipIds.clear();
    selectedClipIds.add(item.id);
    clipSelectionAnchor = item.id;
    selectedKeyframe = null;
    sidebarMode = "selection";
    timeline.clearSelection(false);
  }
  function clearDemoSelection() {
    if (selectionCleared && !selectedKeyframe && sidebarMode === "intro") return;
    selectionCleared = true;
    selectedClipId = null;
    selectedClipIds.clear();
    clipSelectionAnchor = null;
    selectedKeyframe = null;
    sidebarMode = "intro";
    sidebarSelectionKey = "";
    timeline.clearSelection(false);
    renderSlots();
  }
  let emptyClick: { id: number; x: number; y: number } | null = null;
  const beginEmptyClick = (event: PointerEvent) => {
    emptyClick = null;
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    if (event.target.closest(".demo-space-pan")) return;
    if (!event.target.closest(".demo-timeline, .demo-transport") || event.target.closest("[data-demo-start], .demo-keyframe, .demo-clip-resize, .demo-audio-row[role=button], .demo-playhead-hit")) return;
    if (event.target.closest("button, input, textarea, select, label, summary, a, dialog, [contenteditable], [role=button], [role=slider], [role=separator], .ui_item, .demo-playhead, .demo-playhead-tip, #code-panel-resize-handle, #dev-panel-resize-handle")) return;
    emptyClick = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const endEmptyClick = (event: PointerEvent) => {
    const click = emptyClick;
    emptyClick = null;
    if (!event.defaultPrevented && click?.id === event.pointerId && Math.hypot(event.clientX - click.x, event.clientY - click.y) <= 3) clearDemoSelection();
  };
  const cancelEmptyClick = () => { emptyClick = null; };
  document.addEventListener("pointerdown", beginEmptyClick, true);
  document.addEventListener("pointerup", endEmptyClick);
  document.addEventListener("pointercancel", cancelEmptyClick);
  window.addEventListener("pagehide", () => {
    document.removeEventListener("pointerdown", beginEmptyClick, true);
    document.removeEventListener("pointerup", endEmptyClick);
    document.removeEventListener("pointercancel", cancelEmptyClick);
  }, { once: true });
  let randomizingClip = false;
  const randomizeClip = async (item: Online.DemoItem, mutate: boolean) => {
    if (randomizingClip) return;
    randomizingClip = true;
    try {
      const index = demo.items.indexOf(item);
      if (index < 0) return;
      if (selected !== index) {
        const start = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
        await seek(start, index);
      }
      if (selectedClipId === item.id && !playing && !loading && !preparing && !exporting) buffer?.randomize(mutate);
    } catch (cause) { report(cause); }
    finally { randomizingClip = false; }
  };
  const navigateTimeline = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || timeline.interacting) return;
    const target = event.target;
    if (target instanceof Element && target.closest(".demo-track-label-resize") && ["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const command = event.ctrlKey || event.metaKey;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable], [role=textbox], .monaco-editor, dialog") && !(command && event.key.toLowerCase() === "z" && target.closest("#dev-panel [data-tweak-key]"))) return;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault(); event.stopPropagation();
      void restoreHistory(event.shiftKey);
      return;
    }
    if (command && event.key.toLowerCase() === "a") {
      if (selectionCleared || sidebarMode !== "selection" && sidebarMode !== "audio") return;
      event.preventDefault();
      event.stopPropagation();
      if (sidebarMode === "audio") return;
      if (selectedKeyframe) {
        timeline.selectAll({ itemId: selectedKeyframe.itemId, key: selectedKeyframe.key });
      } else if (selectedClipId) {
        for (const item of demo.items) selectedClipIds.add(item.id);
        renderSlots();
      }
      return;
    }
    if (command && !event.shiftKey && ["d", "r", "m"].includes(event.key.toLowerCase())) {
      if (!canEditLocally || playing || preparing || loading || exporting || restoringHistory || selectionCleared || sidebarMode !== "selection" || !selectedClipId || selectedKeyframe) return;
      const item = demo.items.find(item => item.id === selectedClipId);
      if (!item) return;
      event.preventDefault(); event.stopPropagation();
      if (event.repeat) return;
      if (event.key.toLowerCase() === "d") duplicateClip(item);
      else void randomizeClip(item, event.key.toLowerCase() === "m");
      return;
    }
    if (command && !event.shiftKey && ["ArrowLeft", "ArrowRight"].includes(event.key) && !selectionCleared && sidebarMode === "selection" && selectedClipId && !selectedKeyframe) {
      if (!canEditLocally || playing || preparing || loading || exporting || restoringHistory) return;
      const index = demo.items.findIndex(item => item.id === selectedClipId);
      if (index < 0) return;
      event.preventDefault();
      event.stopPropagation();
      const left = event.key === "ArrowLeft";
      moveClip(demo.items[index], index + (left ? -1 : 1));
      return;
    }
    if (command) return;
    if (["Delete", "Backspace"].includes(event.key)) {
      if (!canEditLocally || playing || preparing || loading || exporting) return;
      event.preventDefault(); event.stopPropagation();
      if (timeline.deleteSelection()) return;
      if (sidebarMode === "audio" && readAudio(selectedAudio)) {
        stop();
        writeAudio(null);
        sidebarSelectionKey = "";
        clearDemoSelection();
        markDirty();
        void seek(currentTime);
      } else if (!selectionCleared && sidebarMode === "selection" && selectedClipId && !selectedKeyframe) {
        const clips = selectedClips();
        const index = demo.items.findIndex(item => item.id === selectedClipId);
        if (index < 0) return;
        const ids = new Set(clips.map(item => item.id));
        demo.items = demo.items.filter(item => !ids.has(item.id));
        clearDemoSelection();
        markDirty();
        void preview(Math.min(index, demo.items.length - 1));
      }
      return;
    }
    if (event.key === "Escape") { timeline.clearSelection(); return; }
    if (["+", "=", "-", "_"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation(); timeline.zoomAt(["+", "="].includes(event.key) ? 1.25 : 0.8); return;
    }
    if (event.key.toLowerCase() === "f") {
      event.preventDefault(); event.stopPropagation();
      if (event.shiftKey) timeline.fitSketch(selected); else timeline.fit();
      return;
    }
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    let next = currentTime;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = totalDuration();
    else if (event.shiftKey) next += event.key === "ArrowLeft" ? -0.25 : 0.25;
    else next = (event.key === "ArrowLeft" ? Math.ceil(currentTime * 60 - 0.000001) - 1 : Math.floor(currentTime * 60 + 0.000001) + 1) / 60;
    void seek(next);
  };
  window.addEventListener("keydown", navigateTimeline, { capture: true });
  window.addEventListener("pagehide", () => window.removeEventListener("keydown", navigateTimeline, { capture: true }), { once: true });
  window.addEventListener("beforeunload", event => {
    host.flushUniforms();
    syncDirty();
    if (dirty && !navigatingAway) { event.preventDefault(); event.returnValue = ""; }
  });
  let sourcesReady = false;
  let refreshDisposed = false;
  let refreshingSources = false;
  let refreshTimer = 0;
  const sourceSignature = (source: Online.SketchPackage | null | undefined) => source ? JSON.stringify([source.revisionId, source.shader, source.tweaks, source.title, source.thumbnailUrl]) : "";
  const refreshSources = async (sketchId?: string) => {
    refreshTimer = 0;
    if (offline || refreshDisposed || document.hidden || publicToken || new URLSearchParams(location.search).has("kiosk")) return;
    if (!sourcesReady || refreshingSources || saving || exporting || preparing || loading || timeline.interacting || document.querySelector("dialog[open]")) {
      refreshTimer = window.setTimeout(() => { void refreshSources(sketchId).catch(report); }, 500);
      return;
    }
    refreshingSources = true;
    try {
      const ids = [...new Set(demo.items.flatMap(item => item.sketchId && (!sketchId || item.sketchId === sketchId) ? [item.sketchId] : []))];
      const previous = new Map(ids.map(id => [id, loadedSketches.get(id)]));
      const results = await Promise.allSettled(ids.map(id => Online.loadSketch(id, undefined, { cache: "no-store" })));
      if (refreshDisposed || document.hidden) return;
      if (saving || exporting || preparing || loading || timeline.interacting || document.querySelector("dialog[open]")) { requestSourceRefresh(); return; }
      const changes: Array<[string, Online.SketchPackage | null]> = [];
      results.forEach((result, index) => {
        const id = ids[index];
        if (!demo.items.some(item => item.sketchId === id) || loadedSketches.get(id) !== previous.get(id)) return;
        if (result.status === "rejected" && !(result.reason instanceof Error && result.reason.message === "Sketch not found")) return;
        const source = result.status === "fulfilled" ? result.value : null;
        if (sketchId || sourceSignature(source) !== sourceSignature(previous.get(id))) changes.push([id, source]);
      });
      if (!changes.length) return;
      host.flushUniforms();
      stop();
      for (const [id, source] of changes) {
        loadedSketches.set(id, source);
        if (source) { names.set(id, source.title); sketchSummaries.set(id, source); }
        else { names.delete(id); sketchSummaries.delete(id); }
      }
      sidebarSelectionKey = "";
      await seek(currentTime, selected >= 0 && selected < demo.items.length ? selected : undefined);
    } finally { refreshingSources = false; }
  };
  const requestSourceRefresh = () => {
    if (offline || refreshDisposed || publicToken || new URLSearchParams(location.search).has("kiosk")) return;
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => { void refreshSources().catch(report); }, 150);
  };
  const onDemoVisibility = () => {
    if (document.hidden) { host.flushUniforms(); syncDirty(); }
    else requestSourceRefresh();
  };
  window.addEventListener("focus", requestSourceRefresh);
  document.addEventListener("visibilitychange", onDemoVisibility);
  window.addEventListener("pagehide", () => {
    refreshDisposed = true;
    window.clearTimeout(refreshTimer);
    window.removeEventListener("focus", requestSourceRefresh);
    document.removeEventListener("visibilitychange", onDemoVisibility);
  }, { once: true });
  let recovered = false;
  if (pendingDraft && draftStore) {
    const snapshot = pendingDraft.snapshot;
    const valid = snapshot.invalidDefaultDuration === null && !snapshot.invalidDurations.length && !snapshot.invalidFades.length;
    if (valid && editing.matches(snapshot.draft, demo)) draftStore.clear(pendingDraft);
    else {
      const sameTabAndVersion = pendingDraft.tabId === draftStore.tabId && pendingDraft.baseVersion === (demo.editVersion ?? 0);
      const restore = canEditLocally && sameTabAndVersion || await chooseDemoDraft(pendingDraft, canEditLocally);
      if (restore) {
        Object.assign(demo, structuredClone(snapshot.draft));
        invalidDefaultDuration = snapshot.invalidDefaultDuration;
        for (const [id, value] of snapshot.invalidDurations) invalidDurations.set(id, value);
        for (const [id, value] of snapshot.invalidFades) invalidFades.set(id, value);
        recovered = true;
      } else if (canEditLocally) draftStore.clear(pendingDraft);
    }
  }
  recoveryReady = true;
  host.visuals(demo.render);
  renderSlots();
  settings.click();
  sidebarMode = "intro";
  syncSidebar();
  if (!kiosk) {
    try {
      const storedView = localStorage.getItem(viewStorageKey);
      const saved = JSON.parse(storedView ?? "null");
      if (saved && typeof saved === "object") {
        if (typeof saved.time === "number" && Number.isFinite(saved.time)) currentTime = Math.max(0, Math.min(totalDuration(), saved.time));
        selectedClipId = typeof saved.selectedClipId === "string" && demo.items.some(item => item.id === saved.selectedClipId) ? saved.selectedClipId : null;
        const frame = saved.selectedKeyframe;
        selectedKeyframe = frame && typeof frame.itemId === "string" && typeof frame.key === "string" && typeof frame.id === "string" && demo.items.find(item => item.id === frame.itemId)?.keyframes?.[frame.key]?.some(candidate => candidate.id === frame.id) ? { itemId: frame.itemId, key: frame.key, id: frame.id } : null;
        if (Number.isInteger(saved.selectedAudio) && saved.selectedAudio >= 0 && saved.selectedAudio < DEMO_AUDIO_TRACK_COUNT) selectedAudio = saved.selectedAudio;
        selectedSketchAudioKey = typeof saved.selectedSketchAudioKey === "string" ? saved.selectedSketchAudioKey : null;
        sidebarMode = saved.sidebarMode === "sketch-audio" && selectedClipId && selectedSketchAudioKey ? "sketch-audio" : saved.sidebarMode === "demo" && !readOnly ? "demo" : saved.sidebarMode === "audio" && readAudio(selectedAudio) !== null ? "audio" : saved.sidebarMode === "selection" && (selectedClipId || selectedKeyframe) ? "selection" : "intro";
        selectionCleared = sidebarMode === "intro" || saved.selectionCleared === true;
        sidebarSelectionKey = "";
        renderSlots();
        if (saved.timeline && typeof saved.timeline === "object") {
          restoredTimeline = saved.timeline;
          timeline.restoreView(saved.timeline);
        }
      } else if (storedView === null) {
        currentTime = Math.min(totalDuration(), (demo.fadeInDuration ?? 0) + 0.1);
      }
    } catch { }
  }
  if (readOnly) clearDemoSelection();
  loading = true;
  renderSlots();
  syncSidebar();
  if (!player) await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await Promise.all([...new Set(demo.items.map(item => item.sketchId).filter((id): id is string => !!id))].map(async id => {
    const source = await loadPlaybackSketch(id);
    loadedSketches.set(id, source);
    if (!source) return;
    names.set(source.id, source.title);
    sketchSummaries.set(source.id, source);
    renderSlots();
    syncSidebar();
    if (!player && source.thumbnailUrl) {
      const thumbnail = new Image();
      thumbnail.src = source.thumbnailUrl;
      await thumbnail.decode().catch(() => {});
    }
  }));
  if (!player) {
    await document.fonts.ready;
    await new Promise<void>(resolve => {
      if ("requestIdleCallback" in window) window.requestIdleCallback(() => resolve(), { timeout: 1000 });
      else setTimeout(resolve, 0);
    });
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await new Promise<void>(resolve => setTimeout(resolve, 250));
  }
  try {
    if (showcaseExport) await ensureBuffered();
    else await seek(currentTime);
  } finally {
    loading = false;
    syncDirty();
    renderSlots();
  }
  if (!kiosk) {
    if (restoredTimeline) timeline.restoreView(restoredTimeline);
    zoom.value = String(timeline.viewState().scale);
    viewReady = true;
    saveView();
  }
  demoHistory.replace(historySnapshot());
  lastSelectionHistory = JSON.stringify(readSelection());
  selectionHistoryReady = true;
  sourcesReady = true;
  if (kiosk && !showcaseExport) {
    if (demo.items.length) await togglePlaying();
    else host.playbackFinished?.(null);
  }
  if (showcaseExport) {
    const parentOrigin = location.origin;
    const onExport = async (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== parentOrigin || event.data?.type !== "showcase-export-video") return;
      const { requestId, settings } = event.data as { requestId: string; settings: CaptureSettings };
      try {
        const blob = await recordVideo(settings, (frame, total) => window.parent.postMessage({ type: "showcase-export-progress", requestId, frame, total }, parentOrigin), { cancelled: false });
        window.parent.postMessage({ type: "showcase-export-result", requestId, blob }, parentOrigin);
      } catch (cause) {
        window.parent.postMessage({ type: "showcase-export-error", requestId, message: cause instanceof Error ? cause.message : String(cause) }, parentOrigin);
      }
    };
    window.addEventListener("message", onExport);
    window.parent.postMessage({ type: "showcase-export-ready", run: showcaseExport, demoId: demo.id, length: totalDuration(), aspect: demo.render?.aspect }, parentOrigin);
  }
  if (recovered) status.textContent = "Buffered; recovered unsaved demo changes";
}
