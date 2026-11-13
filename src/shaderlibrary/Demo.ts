import * as Online from "../online";
import { DemoTimeline } from "./demoTimeline";
import { randomUUID } from "../uuid";
import { closePopupOnBackdrop } from "./popup";
import { createSketchMetadataSettings, type SketchMetadataChanges } from "./sketchSettings";

export interface PreparedDemo {
  update(sources: Array<Online.SketchPackage | null>, demo: Online.DemoRecord, progress: (loaded: number, total: number) => void, signal: AbortSignal): Promise<void>;
  reset(): void;
  has(source: Online.SketchPackage | null): boolean;
  activate(index: number, time: number, duration: number, playing?: boolean): void;
  dispose(): void;
}

export interface DemoPlayback {
  time(): number;
  duration(): number;
  playing(): boolean;
  seek(time: number): void;
  setPlaying(playing: boolean): void;
}

interface DemoHost {
  playback(controls: DemoPlayback): void;
  prepare(sources: Array<Online.SketchPackage | null>, demo: Online.DemoRecord, progress: (loaded: number, total: number) => void, signal: AbortSignal, existing?: PreparedDemo | null): Promise<PreparedDemo>;
  resize(): void;
  pause(): void;
  thumbnail(): Promise<Blob | null>;
}

export async function initDemo(id: string, host: DemoHost): Promise<void> {
  let demo = await Online.loadDemo(id);
  if (demo.shortId) {
    const url = new URL(window.location.href);
    url.pathname = `/demo/${encodeURIComponent(demo.shortId)}`;
    history.replaceState(history.state, "", url);
  }
  const [user, sections, categories, classes] = await Promise.all([Online.me(), Online.sections(), Online.categories(), Online.classes()]);
  const summaries = await Online.listSelectableSketches();
  const names = new Map(summaries.map(sketch => [sketch.id, sketch.title]));
  const sketchSummaries = new Map(summaries.map(sketch => [sketch.id, sketch]));
  const panel = document.createElement("div");
  panel.id = "demo-panel";
  panel.className = "gui_root gui_panel";
  const toolbar = document.createElement("div");
  toolbar.className = "code-header-row";
  const slots = document.createElement("div");
  slots.className = "demo-slots";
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
  save.textContent = "Save demo";
  save.disabled = true;
  save.hidden = !demo.editable;
  const settings = document.createElement("button");
  settings.textContent = "Demo settings";
  const sidebar = document.createElement("div");
  sidebar.id = "code-sketch-view";
  document.getElementById("code-content")!.replaceChildren(sidebar);
  const sidebarSettings = document.getElementById("code-sketch") as HTMLButtonElement;
  document.getElementById("code-sketch-label")!.textContent = "demo settings";
  sidebarSettings.onclick = () => settings.click();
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
  let settingsDirty = false;
  const menuAction = (title: string, action: () => void, hidden = false) => {
    const button = document.createElement("button");
    button.className = "code-tab";
    button.textContent = title;
    button.hidden = hidden;
    button.onclick = () => { closeMore(); action(); };
    return button;
  };
  moreMenu.replaceChildren(
    menuAction("Demo settings", () => settings.click()),
    menuAction("Save demo", () => save.click(), !demo.editable),
    menuAction("Use current frame as thumbnail", () => sidebar.querySelector<HTMLButtonElement>("[data-demo-action=thumbnail]")?.click(), !demo.editable),
    menuAction("Delete demo", () => sidebar.querySelector<HTMLButtonElement>("[data-demo-action=delete]")?.click(), !demo.manageable),
  );
  const timeDisplay = document.createElement("output");
  timeDisplay.className = "tl-time";
  const fit = document.createElement("button");
  fit.textContent = "Fit timeline";
  fit.onclick = () => timeline.fit();
  const zoom = document.createElement("input");
  zoom.type = "range";
  zoom.min = "10";
  zoom.max = "200";
  zoom.value = "48";
  zoom.setAttribute("aria-label", "Timeline zoom");
  zoom.oninput = () => timeline.zoom(zoom.valueAsNumber);
  toolbar.append(timeDisplay, restart, play, settings, save, fit, zoom);
  const content = document.createElement("div");
  content.className = "html demo-content";
  content.append(toolbar, slots);
  panel.append(content, status);
  const resizeHandle = document.createElement("div");
  resizeHandle.id = "demo-panel-resize-handle";
  resizeHandle.setAttribute("role", "separator");
  resizeHandle.setAttribute("aria-label", "Resize demo timeline");
  resizeHandle.setAttribute("aria-orientation", "horizontal");
  resizeHandle.tabIndex = 0;
  document.getElementById("app-content")!.append(resizeHandle, panel);
  let selected = -1;
  let generation = 0;
  let playing = false;
  let dirty = false;
  let editVersion = 0;
  let loading = false;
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
    seek: time => { if (!preparing) void seek(time); },
    assign: item => { if (demo.editable && !playing && !preparing) pick(item); },
  });
  content.insertBefore(timeline.container, slots);
  const updateTime = (time: number) => {
    currentTime = Math.max(0, Math.min(totalDuration(), time));
    timeline.update(currentTime);
    timeDisplay.textContent = `${currentTime.toFixed(2)} / ${totalDuration().toFixed(2)} s`;
  };
  const markDirty = () => { stop(); editVersion++; dirty = true; save.disabled = false; renderSlots(); };
  const report = (cause: unknown) => { status.textContent = cause instanceof Error ? cause.message : String(cause); };
  const stop = () => {
    generation++;
    playing = false;
    preparing?.abort();
    cancelAnimationFrame(playbackFrame);
    host.pause();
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
        if (item.sketchId && !loadedSketches.has(item.sketchId)) loadedSketches.set(item.sketchId, await Online.loadSketch(item.sketchId).catch(() => null));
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
    } finally { loading = false; }
  };

  const seek = (time: number): Promise<void> => {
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
    const item = { id: randomUUID(), sketchId: null, duration: null };
    demo.items.push(item);
    selected = demo.items.length - 1;
    markDirty();
    renderSlots();
    pick(item);
  };
  if (demo.editable) timeline.toolbar.append(add);

  function renderSlots() {
    slots.replaceChildren();
    timeline.render();
    updateTime(currentTime);
    demo.items.forEach((item, index) => {
      if (index !== selected) return;
      const slot = document.createElement("div");
      slot.className = "demo-slot";
      const button = document.createElement("button");
      button.className = "demo-assign";
      button.textContent = `Assign sketch: ${index + 1}. ${item.sketchId ? names.get(item.sketchId) ?? "Unavailable sketch" : "Empty"}`;
      button.title = item.sketchId ?? "Empty slot";
      button.classList.toggle("active", selected === index);
      button.onclick = () => demo.editable && !playing ? pick(item) : void preview(index);
      const seconds = document.createElement("input");
      seconds.type = "number";
      seconds.min = "0.01";
      seconds.step = "any";
      seconds.placeholder = String(demo.defaultDuration);
      seconds.value = item.duration === null ? "" : String(item.duration);
      seconds.setAttribute("aria-label", `Slot ${index + 1} duration in seconds; empty uses demo default`);
      seconds.disabled = !demo.editable || playing || !!preparing;
      seconds.onchange = () => {
        if (seconds.value !== "" && (!Number.isFinite(seconds.valueAsNumber) || seconds.valueAsNumber <= 0)) { seconds.reportValidity(); return; }
        item.duration = seconds.value === "" ? null : seconds.valueAsNumber;
        markDirty();
      };
      slot.append(button, seconds);
      if (demo.editable) {
        const remove = document.createElement("button");
        remove.textContent = "Remove";
        remove.disabled = playing;
        remove.onclick = () => { stop(); demo.items.splice(index, 1); markDirty(); renderSlots(); void preview(Math.min(index, demo.items.length - 1)); };
        const earlier = document.createElement("button");
        earlier.textContent = "Move left";
        earlier.disabled = playing || index === 0;
        earlier.onclick = () => {
          stop();
          [demo.items[index - 1], demo.items[index]] = [demo.items[index], demo.items[index - 1]];
          markDirty();
          renderSlots();
        };
        slot.append(earlier, remove);
      }
      for (const control of slot.querySelectorAll("button")) control.disabled ||= playing || !!preparing;
      slots.append(slot);
    });
    add.disabled = playing || !!preparing;
  }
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
    playing: () => playing,
    seek: time => { void seek(time); },
    setPlaying: active => { if (active !== playing || preparing) void togglePlaying(); },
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
  window.addEventListener("pagehide", () => { stop(); buffer?.dispose(); timeline.destroy(); });
  save.onclick = async () => {
    if (settingsDirty) { settingsApply?.click(); return; }
    save.disabled = true;
    const version = editVersion;
    try {
      const updated = await Online.updateDemo(demo.id, { items: demo.items, defaultDuration: demo.defaultDuration });
      if (version === editVersion) {
        demo = updated;
        renderSlots();
        dirty = false;
        status.textContent = "Demo saved";
      } else {
        save.disabled = false;
        status.textContent = "Saved; newer changes are unsaved";
      }
    } catch (cause) { report(cause); save.disabled = false; }
  };
  settings.onclick = () => {
    stop();
    renderSlots();
    closeMore();
    if (settingsDirty) { sidebar.scrollIntoView({ block: "nearest" }); return; }
    sidebar.replaceChildren();
    const heading = document.createElement("h2");
    heading.textContent = "Demo settings";
    const changes: SketchMetadataChanges = {};
    const fields = createSketchMetadataSettings({ ...demo, kind: "demo", purpose: null, publicLink: null, historical: false, canSetEditableBy: true, isAdmin: user?.role === "admin", sections, categories, classes }, changes, () => { settingsDirty = true; markDirty(); });
    const defaultLabel = document.createElement("label");
    defaultLabel.className = "code-sketch-row";
    const seconds = document.createElement("input");
    seconds.className = "code-sketch-input";
    seconds.type = "number";
    seconds.min = "0.01";
    seconds.step = "any";
    seconds.value = String(demo.defaultDuration);
    seconds.disabled = !demo.editable;
    seconds.oninput = () => { settingsDirty = true; markDirty(); };
    defaultLabel.append("Default duration (seconds)", seconds);
    const apply = document.createElement("button");
    settingsApply = apply;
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
    apply.onclick = async () => {
      if (!seconds.reportValidity() || !Number.isFinite(seconds.valueAsNumber) || seconds.valueAsNumber <= 0) return;
      apply.disabled = true;
      const version = editVersion;
      try {
        const updated = await Online.updateDemo(demo.id, { ...changes, defaultDuration: seconds.valueAsNumber, items: demo.items });
        if (version !== editVersion) {
          status.textContent = "Saved; newer changes are unsaved";
          apply.disabled = false;
          return;
        }
        demo = updated;
        settingsDirty = false;
        dirty = false;
        save.disabled = true;
        document.getElementById("header-editing-name")!.textContent = demo.title;
        status.textContent = "Demo saved";
        renderSlots();
        settings.click();
      } catch (cause) { report(cause); apply.disabled = false; }
    };
    const remove = document.createElement("button");
    remove.textContent = "Delete demo";
    remove.dataset.demoAction = "delete";
    remove.hidden = !demo.manageable;
    remove.onclick = async () => {
      if (!confirm(`Delete ${demo.title}?`)) return;
      try { await Online.deleteDemo(demo.id); dirty = false; location.href = "/browse?list=demos"; } catch (cause) { report(cause); }
    };
    sidebar.append(heading, fields, defaultLabel, apply, thumbnail, remove);
  };
  window.addEventListener("beforeunload", event => { if (dirty) { event.preventDefault(); event.returnValue = ""; } });
  renderSlots();
  settings.click();
  await preview(demo.items.length ? 0 : -1);
}
