import { DemoAudio } from "./demoAudio";
import { DEMO_SKETCH_DEFAULT_FADE, DEMO_DEFAULT_INTERPOLATION, DEMO_AUDIO_TRACK_COUNT } from "./demoDefaults";
import { createVisualSettings } from "./visualSettings";
import { openPlaybackWindow } from "./windowPlayback";
import { createRevisionRow } from "./revisionView";
import { audioSettings } from "./utils/audioTextures";
import { createAudioSelector } from "./utils/audioSelector";
import { demoFade } from "./demoFades";
import { DemoEditing, demoDraft } from "./demoEditing";
import { readDemoFile, writeDemoFile } from "./demoFile";
import { DemoHistory } from "./demoHistory";
import { DemoDraftStore, chooseDemoDraft } from "./demoDrafts";
import * as Online from "../online";
import type { DemoUniformEdit } from "./demoUniforms";
import { DemoTimeline } from "./demoTimeline";
import { randomUUID } from "../uuid";
import { closePopupOnBackdrop } from "./popup";
import { openVideoExport } from "./capture/videoExport";
import { downloadBlob, type CaptureSettings, type CaptureAudioTrack } from "./capture/capture";
import { createSketchMetadataSettings, type SketchMetadataChanges } from "./sketchSettings";

export interface PreparedDemo {
  update(sources: Array<Online.SketchPackage | null>, demo: Online.DemoRecord, progress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<void>;
  reset(): void;
  has(source: Online.SketchPackage | null): boolean;
  activate(index: number, time: number, duration: number, playing?: boolean): void;
  dispose(): void;
  record(settings: CaptureSettings, onProgress: (frame: number, total: number) => void, signal: { cancelled: boolean }, audio: () => Promise<CaptureAudioTrack[]>): Promise<Blob>;
}

export interface DemoPlayback {
  time(): number;
  duration(): number;
  fade(index?: number, localTime?: number): number;
  playing(): boolean;
  seek(time: number): void;
  setPlaying(playing: boolean): void;
  recordUniforms(index: number, edits: DemoUniformEdit[]): void;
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
}

export async function initDemo(id: string, host: DemoHost): Promise<void> {
  const publicToken = new URLSearchParams(window.location.search).get("public");
  const revisionId = new URLSearchParams(window.location.search).get("revision");
  let demo = await Online.loadDemo(id, publicToken, revisionId);
  if (demo.shortId) {
    const url = new URL(window.location.href);
    url.pathname = `/demo/${encodeURIComponent(demo.shortId)}`;
    history.replaceState(history.state, "", url);
  }
  const [user, sections, categories, classes] = publicToken ? [await Online.me().catch(() => null), [], [], []] as const : await Promise.all([Online.me(), Online.sections(), Online.categories(), Online.classes()]);
  const draftStore = host.draftsEnabled && user && !publicToken && !demo.historical ? new DemoDraftStore(user.username, demo.id) : null;
  const pendingDraft = draftStore?.read();
  let recoveryReady = false;
  const demoAudio = Array.from({ length: DEMO_AUDIO_TRACK_COUNT }, (_, index) => new DemoAudio(`demo_audio_${demo.id.replaceAll("-", "_")}${index ? `_${index + 1}` : ""}`, () => timeline.refreshWaveforms()));
  let selectedAudio = 0;
  const readAudio = (index = selectedAudio) => index === 0 ? demo.audio ?? null : demo.extraAudio?.[index - 1] ?? null;
  const writeAudio = (settings: ReturnType<typeof audioSettings> | null, index = selectedAudio) => {
    if (index === 0) demo.audio = settings;
    else {
      demo.extraAudio = [demo.extraAudio?.[0] ?? null, demo.extraAudio?.[1] ?? null];
      demo.extraAudio[index - 1] = settings;
    }
  };
  const summaries = publicToken ? [] : await Online.listSelectableSketches();
  const names = new Map(summaries.map(sketch => [sketch.id, sketch.title]));
  const sketchSummaries = new Map(summaries.map(sketch => [sketch.id, sketch]));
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
  restart.onclick = () => { void seek(0); };
  const save = document.createElement("button");
  save.id = "demo-save";
  save.className = "code-sketch-save";
  save.textContent = "Save demo";
  save.disabled = true;
  save.hidden = !demo.editable;
  const settings = document.createElement("button");
  settings.textContent = "Demo settings";
  const exportVideo = document.createElement("button");
  exportVideo.textContent = "Export Video";
  const sidebar = document.createElement("div");
  sidebar.id = "code-sketch-view";
  const demoSettings = document.createElement("div");
  const selectionDetails = document.createElement("div");
  selectionDetails.className = "demo-selection-details";
  selectionDetails.hidden = true;
  sidebar.append(demoSettings, selectionDetails);
  let sidebarMode: "demo" | "selection" | "audio" = "demo";
  let sidebarSelectionKey = "";
  let sidebarItem: Online.DemoItem | null = null;
  let audioSelector: ReturnType<typeof createAudioSelector> | null = null;
  document.getElementById("code-content")!.replaceChildren(sidebar);
  const sidebarSettings = document.getElementById("code-sketch") as HTMLButtonElement;
  document.getElementById("code-sketch-label")!.textContent = "demo settings";
  sidebarSettings.onclick = () => {
    if (sidebarMode === "demo") settings.click();
    else selectionDetails.scrollIntoView({ block: "nearest" });
  };
  const more = document.getElementById("code-more") as HTMLButtonElement;
  const moreMenu = document.getElementById("code-more-menu")!;
  const settingsRow = document.getElementById("code-settings-row")!;
  settingsRow.replaceChildren(more, sidebarSettings);
  settingsRow.hidden = false;
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-expanded", "false");
  const closeMore = () => { moreMenu.hidden = true; more.setAttribute("aria-expanded", "false"); };
  more.onclick = () => { moreMenu.hidden = !moreMenu.hidden; more.setAttribute("aria-expanded", String(!moreMenu.hidden)); };
  document.addEventListener("pointerdown", event => { if (!(event.target as Element).closest("#code-more, #code-more-menu")) closeMore(); });
  document.addEventListener("keydown", event => { if (event.key === "Escape") closeMore(); });
  let settingsApply: HTMLButtonElement | null = null;
  let defaultDurationInput: HTMLInputElement | null = null;
  let invalidDefaultDuration: string | null = null;
  const invalidDurations = new Map<string, string>();
  const invalidFades = new Map<string, string>();
  let saving = false;
  const editing = new DemoEditing(demo);
  const historySnapshot = () => ({
    draft: { ...demoDraft(demo), title: demo.title, note: demo.note, category: demo.category, className: demo.className },
    invalidDefaultDuration,
    invalidDurations: [...invalidDurations],
    invalidFades: [...invalidFades],
  });
  const demoHistory = new DemoHistory(historySnapshot(), 200);
  let restoringHistory = false;
  let pointerHistoryGroup: object | null = null;
  let fieldHistoryGroup: object | null = null;
  const beginHistoryGesture = () => { pointerHistoryGroup = {}; };
  const endHistoryGesture = () => { pointerHistoryGroup = null; fieldHistoryGroup = document.activeElement?.matches("input, textarea, select, [contenteditable]") ? {} : null; };
  const focusHistoryField = (event: FocusEvent) => {
    fieldHistoryGroup = event.target instanceof Element && event.target.matches("input, textarea, select, [contenteditable]") ? {} : null;
  };
  document.addEventListener("pointerdown", beginHistoryGesture, true);
  document.addEventListener("pointerup", endHistoryGesture);
  document.addEventListener("pointercancel", endHistoryGesture);
  document.addEventListener("focusin", focusHistoryField);
  window.addEventListener("pagehide", () => {
    document.removeEventListener("pointerdown", beginHistoryGesture, true);
    document.removeEventListener("pointerup", endHistoryGesture);
    document.removeEventListener("pointercancel", endHistoryGesture);
    document.removeEventListener("focusin", focusHistoryField);
  }, { once: true });
  const menuAction = (title: string, action: () => void, hidden = false, sketchAction?: string) => {
    const button = document.createElement("button");
    button.className = "code-tab";
    button.textContent = title;
    const icon = sketchAction ? document.getElementById(sketchAction)?.querySelector(".icon-label") : null;
    if (icon) button.prepend(icon.cloneNode(true));
    button.hidden = hidden;
    button.onclick = () => { closeMore(); action(); };
    return button;
  };
  let navigatingAway = false;
  const navigate = (url: URL | string) => { location.href = String(url); };
  const copy = async (action: "fork" | "save_as") => {
    host.flushUniforms();
    stop();
    if (!user) { navigate(`/login?return=${encodeURIComponent(location.pathname + location.search)}`); return; }
    if (invalidDefaultDuration !== null || invalidDurations.size || invalidFades.size) { status.textContent = "Correct invalid values before copying"; return; }
    try {
      const submitted = demoDraft(demo);
      const result = await Online.copyDemo(demo.id, action, submitted, demo.revisionId);
      if (!editing.matches(demo, submitted)) { status.textContent = "Copy saved; newer changes remain in this demo"; window.open(`/demo/${result.shortId ?? result.id}`, "_blank"); return; }
      syncDirty();
      navigatingAway = true;
      navigate(`/demo/${result.shortId ?? result.id}`);
    } catch (cause) { report(cause); }
  };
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
    host.flushUniforms();
    if (invalidDefaultDuration !== null || invalidDurations.size || invalidFades.size) { status.textContent = "Correct invalid values before exporting"; return; }
    const name = demo.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "demo";
    downloadBlob(new Blob([writeDemoFile(demo)], { type: "application/json" }), `${name}.json`);
  };
  const importJSON = () => {
    if (!demo.editable || preparing || loading || saving || exporting || timeline.interacting) return;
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
        if (!demo.editable || preparing || loading || saving || exporting || timeline.interacting) throw new Error("Wait for the current operation before importing");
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
  moreMenu.replaceChildren(
    menuAction("Save As", () => { void copy("save_as"); }, false, "code-save-as"),
    menuAction("Fork", () => { void copy("fork"); }),
    menuAction("get video", () => exportVideo.click(), false, "code-capture"),
    menuAction("Export JSON", exportJSON, false, "code-export"),
    menuAction("Import JSON", importJSON, !demo.editable, "code-save-as"),
    menuAction("Revisions", () => { void showRevisions(); }, !!publicToken, "code-revisions"),
    menuAction("pop out", () => { openPlaybackWindow(); }, false, "code-pop-out"),
  );
  const timeDisplay = document.createElement("output");
  timeDisplay.className = "tl-time";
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
  zoom.oninput = () => timeline.zoom(zoom.valueAsNumber);
  const transport = document.createElement("div");
  transport.className = "demo-transport";
  transport.append(restart, play);
  const actions = document.createElement("div");
  actions.className = "demo-actions";
  actions.append(timeDisplay, settings, save, exportVideo);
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
  let selectedKeyframe: { itemId: string; key: string; id: string } | null = null;
  let generation = 0;
  let playing = false;
  let dirty = false;
  let loading = false;
  let exporting = false;
  let preparing: AbortController | null = null;
  let buffer: PreparedDemo | null = null;
  const loadedSketches = new Map<string, Online.SketchPackage | null>();
  let currentTime = 0;
  let playbackFrame = 0;
  let seekQueue = Promise.resolve();
  const totalDuration = () => demo.items.reduce((sum, item) => sum + duration(item), 0);
  const timeline = new DemoTimeline({
    items: () => demo.items,
    duration: item => duration(item),
    sketch: id => sketchSummaries.get(id),
    selected: () => selected,
    playing: () => playing,
    selectedKeyframe: () => selectedKeyframe?.id ?? null,
    audioSource: index => readAudio(index)?.source ?? null,
    addSketch: () => add.click(),
    audioWaveform: index => demoAudio[index].waveform,
    audioLoop: index => readAudio(index)?.loop ?? false,
    audioSelected: index => sidebarMode === "audio" && selectedAudio === index,
    selectAudio: index => {
      selectedAudio = index;
      sidebarMode = "audio";
      stop();
      renderSlots();
    },
    addAudio: index => {
      selectedAudio = index;
      sidebarMode = "audio";
      if (!readAudio()) { writeAudio(audioSettings(null)); markDirty(); }
      else { stop(); renderSlots(); }
    },
    editable: () => demo.editable && !preparing && !loading && !exporting,
    beginEdit: () => {
      if (!demo.editable || preparing || loading || exporting) return false;
      stop();
      renderSlots();
      return true;
    },
    selectKeyframes: frames => {
      sidebarMode = "selection";
      const first = frames[0];
      selectedKeyframe = first ? { itemId: first.itemId, key: first.key, id: first.id } : null;
      renderSlots();
    },
    removeKeyframes: ids => {
      if (!demo.editable) return;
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
      if (!demo.editable || !frames.length) return [];
      const movingIds = new Set(frames.map(frame => frame.id));
      const edits = frames.map(selection => {
        const item = demo.items.find(item => item.id === selection.itemId);
        const channel = item?.keyframes?.[selection.key];
        const frame = channel?.find(frame => frame.id === selection.id);
        const time = selection.time + delta;
        return { item, channel, frame, time, selection };
      });
      if (edits.some(edit => !edit.frame || !edit.channel || edit.time < 0 || edit.channel.some(frame => (clone || !movingIds.has(frame.id)) && Math.abs(frame.time - edit.time) < 0.0005))) return [];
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
      selectedKeyframe = { itemId: first.itemId, key: first.key, id: ids[0] };
      if (delta !== 0 || clone) markDirty();
      const index = demo.items.findIndex(item => item.id === first.itemId);
      void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + first.time + delta, index);
      return ids;
    },
    swapSketches: (first, second) => {
      const from = demo.items.findIndex(item => item.id === first.id);
      const to = demo.items.findIndex(item => item.id === second.id);
      if (!demo.editable || from < 0 || to < 0 || from === to) return;
      [demo.items[from], demo.items[to]] = [demo.items[to], demo.items[from]];
      sidebarMode = "selection";
      selectedKeyframe = null;
      markDirty();
      void preview(to);
    },
    fade: (field, item) => (item ?? demo)[field] ?? 0,
    changeFade: (field, nextDuration, item) => {
      if (!demo.editable) return;
      const owner = item ?? demo;
      const invalid = invalidFades.delete(JSON.stringify([item?.id ?? null, field]));
      if (item) { sidebarMode = "selection"; selectedKeyframe = null; }
      if ((owner[field] ?? 0) !== nextDuration || invalid) {
        owner[field] = nextDuration;
        markDirty();
      }
      const label = `${item ? "Sketch" : "Demo"} ${field === "fadeInDuration" ? "fade in" : "fade out"} (seconds)`;
      const input = panel.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) ?? sidebar.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      if (input) input.value = String(nextDuration);
      const index = item ? demo.items.indexOf(item) : -1;
      const offset = demo.items.slice(0, Math.max(0, index)).reduce((sum, clip) => sum + duration(clip), 0);
      void seek(item ? Math.max(offset, Math.min(offset + duration(item), currentTime)) : currentTime, item ? index : undefined);
    },
    resizeSketch: (item, nextDuration, stretch) => {
      const index = demo.items.findIndex(clip => clip.id === item.id);
      const current = demo.items[index];
      if (!demo.editable || !current) return;
      sidebarMode = "selection";
      selectedKeyframe = null;
      if (Math.abs(duration(current) - nextDuration) > 0.000001) {
        const previousDuration = duration(current);
        current.duration = Math.max(0.25, nextDuration);
        if (stretch) for (const frames of Object.values(current.keyframes ?? {})) for (const frame of frames) frame.time *= current.duration / previousDuration;
        markDirty();
      }
      const offset = demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0);
      void seek(Math.max(offset, Math.min(offset + duration(current), currentTime)), index);
    },
    selectKeyframe: (item, key, frame) => {
      sidebarMode = "selection";
      selectedKeyframe = { itemId: item.id, key, id: frame.id };
      const index = demo.items.indexOf(item);
      void seek(demo.items.slice(0, index).reduce((sum, clip) => sum + duration(clip), 0) + frame.time, index);
    },
    selectSketch: (item, time) => {
      sidebarMode = "selection";
      selectedKeyframe = null;
      const index = demo.items.indexOf(item);
      if (time === undefined) void preview(index);
      else void seek(time, index);
    },
    seek: time => { if (!preparing) void seek(time); },
    assign: item => { if (demo.editable && !playing && !preparing) pick(item); },
  });
  content.append(timeline.container);
  fixedHeader.append(timeline.header);
  panel.addEventListener("wheel", event => {
    if (event.ctrlKey) timeline.zoomWheel(event);
  }, { capture: true, passive: false });
  const updateTime = (time: number) => {
    currentTime = Math.max(0, Math.min(totalDuration(), time));
    timeline.update(currentTime);
    demoAudio.forEach((audio, index) => audio.sync(readAudio(index), currentTime, playing, demoFade(currentTime, totalDuration(), demo.fadeInDuration, demo.fadeOutDuration)));
    timeDisplay.textContent = `${currentTime.toFixed(2)} / ${totalDuration().toFixed(2)} s`;
    syncSidebar();
  };
  const syncDirty = () => {
    for (const id of invalidDurations.keys()) if (!demo.items.some(item => item.id === id)) invalidDurations.delete(id);
    for (const key of invalidFades.keys()) {
      const [id] = JSON.parse(key) as [string | null, string];
      if (id !== null && !demo.items.some(item => item.id === id)) invalidFades.delete(key);
    }
    if (!restoringHistory) demoHistory.record(historySnapshot(), pointerHistoryGroup ?? fieldHistoryGroup);
    dirty = editing.dirty(demo) || invalidDefaultDuration !== null || invalidDurations.size > 0 || invalidFades.size > 0;
    if (recoveryReady && draftStore && demo.editable) {
      if (!dirty) draftStore.clear();
      else if (!draftStore.write(historySnapshot(), demo.editVersion ?? 0)) status.textContent = "Local recovery storage is unavailable. Save your demo before leaving this page.";
    }
    save.disabled = saving || !dirty || !demo.editable;
    save.classList.toggle("dirty", dirty);
    if (settingsApply) { settingsApply.disabled = save.disabled; settingsApply.classList.toggle("dirty", dirty); }
  };
  const markDirty = () => { stop(); syncDirty(); renderSlots(); };
  const report = (cause: unknown) => { status.textContent = cause instanceof Error ? cause.message : String(cause); };
  const stop = () => {
    generation++;
    playing = false;
    preparing?.abort();
    cancelAnimationFrame(playbackFrame);
    host.pause();
    for (const audio of demoAudio) audio.pause();
    updatePlay(false);
  };
  const duration = (item: Online.DemoItem) => item.duration ?? demo.defaultDuration;
  const ensureBuffered = async () => {
    const knownSources = demo.items.length
      ? demo.items.map(item => item.sketchId ? loadedSketches.get(item.sketchId) : null)
      : [null];
    if (buffer && knownSources.every(source => source !== undefined && buffer!.has(source))) {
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
        if (item.sketchId && !loadedSketches.has(item.sketchId)) loadedSketches.set(item.sketchId, await (publicToken ? Online.loadDemoSketch(publicToken, item.sketchId) : Online.loadSketch(item.sketchId)).catch(() => null));
        sources.push(item.sketchId ? loadedSketches.get(item.sketchId) ?? null : null);
      }
      if (!sources.length) sources.push(null);
      for (const source of sources) if (source) { names.set(source.id, source.title); sketchSummaries.set(source.id, source); }
      abort.signal.throwIfAborted();
      buffer = await host.prepare(sources, demo, (loaded, total) => { status.textContent = `Buffering ${loaded} / ${total}`; }, abort.signal, buffer);
      abort.signal.throwIfAborted();
      status.textContent = "Buffered";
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
  const pick = (item: Online.DemoItem) => {
    stop();
    const dialog = document.createElement("dialog");
    dialog.className = "popup demo-picker";
    const close = document.createElement("button");
    close.textContent = "Close";
    const frame = document.createElement("iframe");
    const picker = randomUUID();
    frame.title = "Select a sketch";
    frame.src = `/browse?list=my&picker=${encodeURIComponent(picker)}`;
    close.onclick = () => dialog.close();
    dialog.append(close, frame);
    const receive = async (event: MessageEvent) => {
      if (event.origin !== location.origin || event.source !== frame.contentWindow || event.data?.type !== "demo-sketch-selection" || event.data.picker !== picker || typeof event.data.sketchId !== "string") return;
      try {
        const sketch = await Online.loadSketch(event.data.sketchId);
        loadedSketches.set(sketch.id, sketch);
        if (item.sketchId !== sketch.id) { delete item.keyframes; selectedKeyframe = null; }
        sidebarMode = "selection";
        item.sketchId = sketch.id;
        names.set(sketch.id, sketch.title);
        sketchSummaries.set(sketch.id, sketch);
        markDirty();
        dialog.close();
        await preview(demo.items.indexOf(item));
      } catch (cause) { report(cause); }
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
    const item = { id: randomUUID(), sketchId: null, duration: null, fadeInDuration: DEMO_SKETCH_DEFAULT_FADE, fadeOutDuration: DEMO_SKETCH_DEFAULT_FADE };
    demo.items.push(item);
    selected = demo.items.length - 1;
    sidebarMode = "selection";
    selectedKeyframe = null;
    markDirty();
    renderSlots();
    pick(item);
  };
  if (demo.editable) timeline.toolbar.append(add);

  function syncSidebar() {
    if (sidebarMode === "audio") {
      demoSettings.hidden = true;
      selectionDetails.hidden = false;
      selectionDetails.classList.remove("demo-sketch-selected");
      document.getElementById("code-sketch-label")!.textContent = "audio";
      const index = selectedAudio;
      const signature = `audio:${index}:${readAudio(index)?.source ?? ""}:${readAudio(index) !== null}`;
      if (sidebarSelectionKey === signature) { audioSelector?.update(); return; }
      sidebarSelectionKey = signature;
      const heading = document.createElement("h2");
      heading.textContent = index === 0 ? "Demo audio" : `Demo audio ${index + 1}`;
      const selector = createAudioSelector({
        uniformName: demoAudio[index].uniformName,
        label: "Audio",
        read: () => audioSettings(readAudio(index)),
        change: settings => { if (!demo.editable) return; writeAudio(settings, index); markDirty(); },
        disabled: !demo.editable,
        inlineSettings: true,
        expanded: true,
        collapsible: false,
        allowMicrophone: false,
        advancedBeatSettings: true,
      });
      audioSelector = selector;
      const remove = document.createElement("button");
      remove.textContent = "Remove audio";
      remove.hidden = !demo.editable || !readAudio(index);
      remove.onclick = () => { writeAudio(null, index); sidebarSelectionKey = ""; markDirty(); };
      selectionDetails.replaceChildren(heading, selector.element, remove);
      return;
    }
    const item = demo.items[selected];
    if (!item) sidebarMode = "demo";
    const showSelection = sidebarMode === "selection" && !!item;
    demoSettings.hidden = showSelection;
    selectionDetails.hidden = !showSelection;
    const headingLabel = document.getElementById("code-sketch-label")!;
    headingLabel.textContent = showSelection ? selectedKeyframe?.itemId === item?.id ? "keyframe" : "sketch" : "demo settings";
    if (!showSelection || !item) return;
    const index = demo.items.indexOf(item);
    const source = item.sketchId ? sketchSummaries.get(item.sketchId) : null;
    const title = item.sketchId ? source?.title ?? names.get(item.sketchId) ?? "Unavailable sketch" : "Empty sketch slot";
    const selection = selectedKeyframe?.itemId === item.id ? selectedKeyframe : null;
    const frame = selection ? item.keyframes?.[selection.key]?.find(frame => frame.id === selection.id) : null;
    const available = !publicToken && !!item.sketchId && (!loadedSketches.has(item.sketchId) || loadedSketches.get(item.sketchId) !== null);
    const signature = JSON.stringify([item.id, index, item.sketchId, title, source?.shortId, source?.thumbnailUrl, available, selection?.key, frame]);
    if (signature === sidebarSelectionKey && sidebarItem === item) {
      for (const input of selectionDetails.querySelectorAll<HTMLInputElement>("input[data-demo-duration], input[data-demo-fade]")) {
        input.disabled = !demo.editable || playing || !!preparing;
        if (input === document.activeElement) continue;
        const field = input.dataset.demoFade as "fadeInDuration" | "fadeOutDuration" | undefined;
        input.value = field ? invalidFades.get(JSON.stringify([item.id, field])) ?? String(item[field] ?? 0) : invalidDurations.get(item.id) ?? (item.duration === null ? "" : String(item.duration));
        if (!field) input.placeholder = String(demo.defaultDuration);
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
    heading.textContent = frame ? "Keyframe" : title;
    const description = document.createElement("p");
    description.textContent = frame ? title : `Sketch ${index + 1} in this demo`;
    const info = (name: string, value: string) => {
      const row = document.createElement("div");
      row.className = "code-sketch-row";
      const label = document.createElement("span");
      label.className = "code-sketch-label";
      label.textContent = name;
      const text = document.createElement("span");
      text.textContent = value;
      row.append(label, text);
      return row;
    };
    if (frame) details.append(heading);
    if (!frame && source?.thumbnailUrl) {
      const thumbnail = document.createElement("img");
      thumbnail.className = "code-sketch-thumbnail demo-sketch-thumbnail";
      thumbnail.src = source.thumbnailUrl;
      thumbnail.alt = title;
      thumbnail.loading = "lazy";
      thumbnail.onerror = () => thumbnail.remove();
      details.append(thumbnail);
    }
    if (frame) details.append(description);
    if (frame && selection) {
      details.append(
        info("uniform", selection.key),
        info("time", `${frame.time.toFixed(2)} s`),
        info("value", JSON.stringify(frame.value)),
        info("interpolation", frame.interpolation),
      );
    } else {
      const label = document.createElement("label");
      label.className = "code-sketch-row";
      const seconds = document.createElement("input");
      seconds.className = "code-sketch-input";
      seconds.type = "number";
      seconds.min = "0.25";
      seconds.step = "any";
      seconds.dataset.demoDuration = "true";
      seconds.setAttribute("aria-label", "Sketch duration (seconds)");
      seconds.placeholder = String(demo.defaultDuration);
      seconds.value = invalidDurations.get(item.id) ?? (item.duration === null ? "" : String(item.duration));
      seconds.disabled = !demo.editable || playing || !!preparing;
      seconds.oninput = () => {
        if (!seconds.validity.valid || (seconds.value !== "" && (!Number.isFinite(seconds.valueAsNumber) || seconds.valueAsNumber < 0.25))) invalidDurations.set(item.id, seconds.value);
        else { invalidDurations.delete(item.id); item.duration = seconds.value === "" ? null : seconds.valueAsNumber; }
        stop();
        syncDirty();
        timeline.render();
        updateTime(currentTime);
      };
      seconds.onchange = () => { if (invalidDurations.has(item.id)) seconds.reportValidity(); };
      label.append("Duration (s) ", seconds);
      details.append(label, fadeControl("fadeInDuration", item.id, () => item), fadeControl("fadeOutDuration", item.id, () => item));
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit sketch";
    edit.disabled = !available;
    edit.onclick = () => {
      if (item.sketchId) window.open(`/sketch/${encodeURIComponent(source?.shortId ?? item.sketchId)}`, "_blank", "noopener,noreferrer");
    };
    if (frame) selectionDetails.append(edit);
    else {
      const action = document.createElement("div");
      action.className = "demo-edit-sketch";
      action.append(edit);
      selectionDetails.append(action);
    }
  }
  function renderSlots() {
    slots.replaceChildren();
    timeline.render();
    updateTime(currentTime);
    add.disabled = playing || !!preparing;
    fitSketch.disabled = !demo.items.length;
    exportVideo.disabled = !demo.items.length || !!preparing || loading || exporting;
    const item = selectedKeyframe ? demo.items.find(item => item.id === selectedKeyframe.itemId) : demo.items[selected];
    if (!item) return;
    const index = demo.items.indexOf(item);
    const slot = document.createElement("div");
    slot.className = "demo-slot";
    const selection = selectedKeyframe;
    const frame = selection ? item.keyframes?.[selection.key]?.find(frame => frame.id === selection.id) : null;
    if (frame && selection) {
      const label = document.createElement("span");
      label.textContent = `${selection.key.split(" / ").pop()} at ${frame.time.toFixed(2)} s`;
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
      const interpolation = document.createElement("select");
      interpolation.setAttribute("aria-label", "Keyframe interpolation");
      for (const [value, text] of [["linear", "Linear"], ["hold", "Hold"], ["ease-in", "Ease in"], ["ease-out", "Ease out"], ["ease-in-out", "Ease in/out"]]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        interpolation.append(option);
      }
      interpolation.value = frame.interpolation;
      interpolation.title = "Interpolation from this keyframe to the next";
      interpolation.disabled = !demo.editable;
      interpolation.onchange = () => { frame.interpolation = interpolation.value as Online.DemoInterpolation; markDirty(); void previewTime(); };
      const removeKeyframe = document.createElement("button");
      removeKeyframe.textContent = "Delete keyframe";
      removeKeyframe.disabled = !demo.editable;
      removeKeyframe.onclick = () => {
        if (timeline.deleteSelection()) return;
        const frames = item.keyframes![selection.key];
        frames.splice(frames.indexOf(frame), 1);
        if (!frames.length) delete item.keyframes![selection.key];
        selectedKeyframe = null;
        markDirty();
        void previewTime();
      };
      slot.append(label, interpolation, removeKeyframe);
    } else if (!selection) {
      const button = document.createElement("button");
      button.className = "demo-assign";
      button.textContent = "Replace Sketch";
      button.title = item.sketchId ? names.get(item.sketchId) ?? "Unavailable sketch" : "Empty slot";
      button.onclick = () => demo.editable && !playing ? pick(item) : void preview(index);
      slot.append(button);
      if (demo.editable) {
        const remove = document.createElement("button");
        remove.textContent = "Remove";
        remove.onclick = () => {
          demo.items.splice(index, 1);
          markDirty();
          void preview(Math.min(index, demo.items.length - 1));
        };
        const earlier = document.createElement("button");
        earlier.textContent = "Move left";
        earlier.disabled = index === 0;
        earlier.onclick = () => {
          [demo.items[index - 1], demo.items[index]] = [demo.items[index], demo.items[index - 1]];
          markDirty();
          void preview(index - 1);
        };
        const later = document.createElement("button");
        later.textContent = "Move Right";
        later.disabled = index === demo.items.length - 1;
        later.onclick = () => {
          [demo.items[index], demo.items[index + 1]] = [demo.items[index + 1], demo.items[index]];
          markDirty();
          void preview(index + 1);
        };
        slot.append(earlier, later, remove);
      }
      for (const control of slot.querySelectorAll("button")) control.disabled ||= playing || !!preparing;
    }
    if (slot.childNodes.length) slots.append(slot);
  }
  function fadeControl(field: "fadeInDuration" | "fadeOutDuration", itemId: string | null, owner: () => { fadeInDuration?: number; fadeOutDuration?: number }): HTMLLabelElement {
    const label = document.createElement("label");
    const input = document.createElement("input");
    const key = JSON.stringify([itemId, field]);
    const name = field === "fadeInDuration" ? "Fade In" : "Fade Out";
    input.type = "number";
    input.min = "0";
    input.step = "any";
    input.required = true;
    input.value = invalidFades.get(key) ?? String(owner()[field] ?? 0);
    input.dataset.demoFade = field;
    input.setAttribute("aria-label", `${itemId === null ? "Demo" : "Sketch"} ${name.toLowerCase()} (seconds)`);
    input.disabled = !demo.editable || (itemId !== null && (playing || !!preparing));
    input.oninput = () => {
      if (!input.validity.valid || !Number.isFinite(input.valueAsNumber) || input.valueAsNumber < 0) invalidFades.set(key, input.value);
      else { invalidFades.delete(key); owner()[field] = input.valueAsNumber; }
      stop();
      syncDirty();
      timeline.render();
      updateTime(currentTime);
    };
    input.onchange = () => { if (invalidFades.has(key)) input.reportValidity(); };
    label.className = "code-sketch-row";
    input.className = "code-sketch-input";
    label.append(`${name} (s) `, input);
    return label;
  }
  const previewTime = () => seek(currentTime, selected >= 0 ? selected : undefined);
  const togglePlaying = async () => {
    if (playing || preparing) { stop(); renderSlots(); return; }
    if (loading || !demo.items.length) return;
    await seekQueue;
    stop();
    const token = generation;
    try {
      await ensureBuffered();
      if (token !== generation) return;
      buffer!.reset();
      playing = true;
      updatePlay(true);
      selected = -1;
      const resumeTime = currentTime >= totalDuration() ? 0 : currentTime;
      const start = performance.now();
      const tick = (now: number) => {
        if (token !== generation || !playing) return;
        const time = Math.min(totalDuration(), resumeTime + (now - start) / 1000);
        let offset = 0;
        let index = demo.items.length - 1;
        for (let i = 0; i < demo.items.length; i++) {
          if (time < offset + duration(demo.items[i]) || i === demo.items.length - 1) { index = i; break; }
          offset += duration(demo.items[i]);
        }
        if (selected !== index) { selected = index; renderSlots(); }
        buffer!.activate(index, Math.min(duration(demo.items[index]), time - offset), duration(demo.items[index]), true);
        if (token !== generation || !playing) return;
        updateTime(time);
        status.textContent = "Buffered";
        if (time >= totalDuration()) { stop(); renderSlots(); }
        else playbackFrame = requestAnimationFrame(tick);
      };
      tick(start);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") status.textContent = "Buffering cancelled";
      else report(cause);
      if (token === generation) stop();
    } finally {
      renderSlots();
    }
  };

  play.onclick = () => { void togglePlaying(); };
  host.playback({
    time: () => currentTime,
    duration: totalDuration,
    fade: (index = selected, localTime) => {
      const item = demo.items[index];
      const offset = demo.items.slice(0, Math.max(0, index)).reduce((sum, item) => sum + duration(item), 0);
      const time = localTime ?? Math.max(0, currentTime - offset);
      const clipFade = item ? demoFade(time, duration(item), item.fadeInDuration, item.fadeOutDuration) : 1;
      return clipFade * demoFade(localTime === undefined ? currentTime : offset + time, totalDuration(), demo.fadeInDuration, demo.fadeOutDuration);
    },
    playing: () => playing,
    seek: time => { void seek(time); },
    setPlaying: active => { if (active !== playing || preparing) void togglePlaying(); },
    item: index => demo.items[index],
    recordUniforms: (index, edits) => {
      if (!demo.editable || !demo.items[index] || loading || preparing || exporting || !edits.length) return;
      selected = index;
      sidebarMode = "selection";
      const item = demo.items[selected];
      const offset = demo.items.slice(0, selected).reduce((sum, clip) => sum + duration(clip), 0);
      const time = Math.round(Math.max(0, Math.min(duration(item), currentTime - offset)) * 1000) / 1000;
      item.keyframes ??= {};
      for (const edit of edits) {
        const frames = item.keyframes[edit.key] ??= [];
        if (!frames.length && time > 0) frames.push({ id: randomUUID(), time: 0, value: edit.baseline, interpolation: DEMO_DEFAULT_INTERPOLATION });
        let frame = frames.find(frame => Math.abs(frame.time - time) < 0.0005);
        if (frame) frame.value = edit.value;
        else {
          frame = { id: randomUUID(), time, value: edit.value, interpolation: DEMO_DEFAULT_INTERPOLATION };
          frames.push(frame);
          frames.sort((a, b) => a.time - b.time);
        }
        selectedKeyframe = { itemId: item.id, key: edit.key, id: frame.id };
      }
      markDirty();
      status.textContent = "Keyframe recorded";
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
  window.addEventListener("resize", () => { stop(); host.resize(); });
  window.addEventListener("pagehide", () => { stop(); for (const audio of demoAudio) audio.dispose(); buffer?.dispose(); timeline.destroy(); });
  const saveDemo = async () => {
    if (saving || !demo.editable) return;
    saving = true;
    syncDirty();
    try {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      host.flushUniforms();
      syncDirty();
      if (!dirty) return;
      if (invalidDefaultDuration !== null) { settings.click(); defaultDurationInput?.reportValidity(); return; }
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
      const updated = await Online.updateDemo(demo.id, submitted, demo.editVersion ?? 0);
      demo.editVersion = updated.editVersion ?? demo.editVersion;
      editing.accept(submitted, updated);
      const unchanged = editing.matches(demo, submitted) && invalidDefaultDuration === null && !invalidDurations.size && !invalidFades.size;
      if (unchanged) { demo = updated; demoHistory.replace(historySnapshot()); }
      syncDirty();
      document.getElementById("header-editing-name")!.textContent = demo.title;
      renderSlots();
      status.textContent = dirty ? "Saved; newer changes are unsaved" : "Demo saved";
    } catch (cause) {
      report(cause);
    } finally {
      saving = false;
      syncDirty();
    }
  };
  save.onclick = () => { void saveDemo(); };
  settings.onclick = () => {
    sidebarMode = "demo";
    stop();
    renderSlots();
    closeMore();
    demoSettings.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Demo settings";
    const changes: SketchMetadataChanges = {};
    const fields = createSketchMetadataSettings({ ...demo, kind: "demo", purpose: null, publicLink: demo.publicLink ?? null, historical: !!demo.historical, canSetEditableBy: demo.manageable, canSetPermissions: demo.manageable, isAdmin: user?.role === "admin", sections: [...sections], categories: [...categories], classes: [...classes] }, changes, () => { Object.assign(demo, changes); markDirty(); }, () => { void copy("fork"); }, {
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
    });
    const defaultLabel = document.createElement("label");
    defaultLabel.className = "code-sketch-row";
    const seconds = document.createElement("input");
    seconds.className = "code-sketch-input";
    seconds.type = "number";
    seconds.min = "0.25";
    seconds.step = "any";
    seconds.required = true;
    seconds.value = invalidDefaultDuration ?? String(demo.defaultDuration);
    defaultDurationInput = seconds;
    seconds.disabled = !demo.editable;
    seconds.oninput = () => {
      if (!seconds.validity.valid || !Number.isFinite(seconds.valueAsNumber) || seconds.valueAsNumber < 0.25) invalidDefaultDuration = seconds.value;
      else { invalidDefaultDuration = null; demo.defaultDuration = seconds.valueAsNumber; }
      markDirty();
    };
    defaultLabel.append("Default duration (seconds)", seconds);
    const apply = document.createElement("button");
    settingsApply = apply;
    apply.className = "code-sketch-save";
    apply.textContent = "Save demo settings";
    apply.hidden = !demo.editable;
    const thumbnail = document.createElement("button");
    thumbnail.textContent = "Use current frame as thumbnail";
    thumbnail.dataset.demoAction = "thumbnail";
    thumbnail.hidden = !demo.editable;
    thumbnail.onclick = async () => {
      try {
        const blob = await host.thumbnail();
        if (blob) { await Online.uploadDemoThumbnail(demo.id, blob); status.textContent = "Demo thumbnail saved"; }
      } catch (cause) { report(cause); }
    };
    apply.onclick = () => { void saveDemo(); };
    const remove = document.createElement("button");
    remove.textContent = "Delete demo";
    remove.dataset.demoAction = "delete";
    remove.hidden = !demo.manageable;
    remove.onclick = async () => {
      if (!confirm(`Delete ${demo.title}?`)) return;
      try { await Online.deleteDemo(demo.id); dirty = false; location.href = "/browse?list=demos"; } catch (cause) { report(cause); }
    };
    demoSettings.append(heading, fields, defaultLabel, fadeControl("fadeInDuration", null, () => demo), fadeControl("fadeOutDuration", null, () => demo), apply, thumbnail, remove);
    demoSettings.append(createVisualSettings({ ...(demo.render ?? { aspect: null, downsample: null, fixedResolution: null }) }, changes => {
      demo.render = { ...(demo.render ?? { aspect: null, downsample: null, fixedResolution: null }), ...changes };
      host.visuals(demo.render);
      markDirty();
    }, demo.editable));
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
  exportVideo.onclick = () => {
    host.flushUniforms();
    stop();
    renderSlots();
    openVideoExport({
      id: `demo:${demo.id}`,
      title: demo.title,
      length: totalDuration(),
      record: async (settings, progress, signal) => {
        const restoreTime = currentTime;
        exporting = true;
        stop();
        renderSlots();
        try {
          await ensureBuffered();
          if (signal.cancelled) throw new DOMException("Export cancelled", "AbortError");
          return await buffer!.record(settings, progress, signal, async () => {
            const tracks: CaptureAudioTrack[] = [];
            try {
              for (const audio of demoAudio) tracks.push(...await audio.capture(settings.length, signal));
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
      },
    });
  };
  const restoreHistory = (redo: boolean) => {
    if (!demo.editable || preparing || timeline.interacting) return;
    host.flushUniforms();
    syncDirty();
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
      selectedKeyframe = null;
      sidebarSelectionKey = "";
      timeline.clearSelection(false);
      if (sidebarMode === "demo") settings.click();
      syncDirty();
      renderSlots();
      void seek(currentTime);
    } finally { restoringHistory = false; }
  };
  const navigateTimeline = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || timeline.interacting) return;
    const target = event.target;
    if (target instanceof Element && target.closest("input, textarea, select, [contenteditable], [role=textbox], .monaco-editor, dialog")) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault(); event.stopPropagation();
      restoreHistory(event.shiftKey);
      return;
    }
    if (command && event.key.toLowerCase() === "a") {
      event.preventDefault(); event.stopPropagation(); timeline.selectAll(); return;
    }
    if (command) return;
    if (["Delete", "Backspace"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation(); timeline.deleteSelection(); return;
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
  const refreshSources = async () => {
    refreshTimer = 0;
    if (refreshDisposed || document.hidden || publicToken || new URLSearchParams(location.search).has("kiosk")) return;
    if (!sourcesReady || refreshingSources || saving || exporting || preparing || loading || timeline.interacting || document.querySelector("dialog[open]")) {
      refreshTimer = window.setTimeout(() => { void refreshSources().catch(report); }, 500);
      return;
    }
    refreshingSources = true;
    try {
      const ids = [...new Set(demo.items.flatMap(item => item.sketchId ? [item.sketchId] : []))];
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
        if (sourceSignature(source) !== sourceSignature(previous.get(id))) changes.push([id, source]);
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
    if (refreshDisposed || publicToken || new URLSearchParams(location.search).has("kiosk")) return;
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
      const restore = demo.editable && sameTabAndVersion || await chooseDemoDraft(pendingDraft, demo.editable);
      if (restore) {
        Object.assign(demo, structuredClone(snapshot.draft));
        invalidDefaultDuration = snapshot.invalidDefaultDuration;
        for (const [id, value] of snapshot.invalidDurations) invalidDurations.set(id, value);
        for (const [id, value] of snapshot.invalidFades) invalidFades.set(id, value);
        recovered = true;
      } else if (demo.editable) draftStore.clear(pendingDraft);
    }
  }
  recoveryReady = true;
  host.visuals(demo.render);
  renderSlots();
  settings.click();
  await preview(demo.items.length ? 0 : -1);
  sourcesReady = true;
  if (new URLSearchParams(location.search).has("kiosk")) await togglePlaying();
  if (recovered) status.textContent = "Buffered; recovered unsaved demo changes";
}
