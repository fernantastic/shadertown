import type { editor as MonacoEditor } from "monaco-editor";
import { loadPublicShowcase, loadPublicSketch } from "../online";
import { sharePath, showcasePlaybackSlug } from "../publicLinks";
import { showcaseEntryKey, type PublicShowcaseGroup } from "../showcaseConfig";
import { GLSL_LANGUAGE_ID } from "./editor/glslLanguage";
import { loadMonaco } from "./editor/loadMonaco";

interface ItemCursor {
  key: string;
  remaining: number;
}

interface StoredPlayback {
  group: string;
  momentRemaining: number;
  cursors: Record<string, ItemCursor>;
}

function groupKey(group: PublicShowcaseGroup): string {
  return group.moment ? `moment:${group.moment.id}` : "ungrouped";
}

function remainingTime(value: unknown, duration: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(value, duration) : duration;
}

function restorePlayback(storageKey: string): Partial<StoredPlayback> {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? "null") ?? {};
  } catch {
    return {};
  }
}

function setupShowcaseCursor(player: HTMLIFrameElement): void {
  const root = document.documentElement;
  const idleClass = "showcase-cursor-idle";
  let idleTimer = 0;

  function setHidden(hidden: boolean) {
    root.classList.toggle(idleClass, hidden);
    player.contentDocument?.documentElement?.classList.toggle(idleClass, hidden);
  }

  function resetIdleTimer() {
    window.clearTimeout(idleTimer);
    setHidden(false);
    if (document.fullscreenElement) idleTimer = window.setTimeout(() => setHidden(true), 3000);
  }

  window.addEventListener("pointermove", resetIdleTimer, true);
  window.addEventListener("pointerdown", resetIdleTimer, true);
  document.addEventListener("fullscreenchange", resetIdleTimer);
  player.addEventListener("load", () => {
    const frame = player.contentDocument;
    frame?.addEventListener("pointermove", resetIdleTimer, true);
    frame?.addEventListener("pointerdown", resetIdleTimer, true);
    frame?.documentElement?.classList.toggle(idleClass, root.classList.contains(idleClass));
  });
}

export async function initShowcase(): Promise<void> {
  document.title = `Class Showcase - ${document.title}`;
  const status = document.getElementById("showcase-status")!;
  const token = new URLSearchParams(location.search).get("public") ?? "";
  const start = document.getElementById("showcase-start")!;
  const stage = document.getElementById("showcase-stage")!;
  const navigatorPanel = document.getElementById("showcase-navigator")!;
  const fullscreen = document.querySelector<HTMLButtonElement>("#showcase-fullscreen")!;
  const begin = document.querySelector<HTMLButtonElement>("#showcase-begin")!;
  const player = document.querySelector<HTMLIFrameElement>("#showcase-player")!;
  setupShowcaseCursor(player);

  function closeStart() {
    start.hidden = true;
    stage.inert = false;
    navigatorPanel.inert = false;
  }

  fullscreen.disabled = !document.fullscreenEnabled;
  if (!fullscreen.disabled) fullscreen.focus();
  fullscreen.onclick = async () => {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen().catch(() => {});
  };

  try {
    const { settings, groups } = await loadPublicShowcase(token);
    if (!groups.length) {
      closeStart();
      status.textContent = "No showcase items yet.";
      return;
    }

    await new Promise<void>(resolve => {
      begin.onclick = () => {
        begin.disabled = true;
        closeStart();
        resolve();
      };
      begin.disabled = false;
      if (fullscreen.disabled) begin.focus();
    });

    const storageKey = `restofus-showcase-playback:${token}`;
    const stored = restorePlayback(storageKey);
    const itemDuration = settings.itemDuration * 1000;
    const momentDuration = settings.momentDuration * 1000;
    const rememberedGroup = groups.findIndex(group => groupKey(group) === stored.group);
    const firstMoment = groups.findIndex(group => group.moment !== null);
    let groupIndex = rememberedGroup >= 0 ? rememberedGroup : Math.max(0, firstMoment);
    const cursors = groups.map(group => {
      const cursor = stored.cursors?.[groupKey(group)];
      const index = group.items.findIndex(item => showcaseEntryKey(item) === cursor?.key);
      return { index: Math.max(0, index), remaining: remainingTime(index >= 0 ? cursor?.remaining : undefined, itemDuration) };
    });
    let lastTick = performance.now();
    let momentRemaining = remainingTime(rememberedGroup >= 0 ? stored.momentRemaining : undefined, momentDuration);
    let lastStoredAt = lastTick;
    let activeItem = "";
    const previous = document.querySelector<HTMLButtonElement>("#showcase-previous")!;
    const next = document.querySelector<HTMLButtonElement>("#showcase-next")!;
    const momentTitle = document.getElementById("showcase-title")!;
    const momentDescription = document.getElementById("showcase-description")!;
    const itemTitle = document.getElementById("showcase-item-title")!;
    const itemUser = document.getElementById("showcase-item-user")!;
    const itemNote = document.getElementById("showcase-item-note")!;
    const momentTimer = document.getElementById("showcase-moment-timer")!;
    const itemTimer = document.getElementById("showcase-item-timer")!;
    const progress = document.getElementById("showcase-progress")!;
    const timelineMarkers = document.getElementById("showcase-progress-markers")!;
    const position = document.getElementById("showcase-progress-position")!;
    const timelinePosition = (index: number, offset: number) => `${100 * (index + offset) / groups.length}%`;
    const itemOffset = (group: PublicShowcaseGroup, index: number) => (index + 1) / (group.items.length + 1);
    const addMarker = (className: string, index: number, offset: number) => {
      const dot = document.createElement("span");
      dot.className = className;
      dot.style.left = timelinePosition(index, offset);
      timelineMarkers.append(dot);
      return dot;
    };
    const momentMarkers = groups.map((group, index) => {
      const marker = group.moment ? addMarker("showcase-progress-moment", index, 0) : null;
      for (const itemIndex of group.items.keys()) {
        addMarker("showcase-progress-item", index, itemOffset(group, itemIndex));
      }
      return marker;
    });
    const codeMount = document.getElementById("showcase-code")!;
    let codeEditor: MonacoEditor.IStandaloneCodeEditor | undefined;
    let editorPromise: Promise<MonacoEditor.IStandaloneCodeEditor> | undefined;
    let sourceRequest: AbortController | undefined;

    async function showCode(slug: string | null) {
      sourceRequest?.abort();
      codeMount.hidden = slug === null;
      codeEditor?.setValue("");
      if (slug === null) return;
      const request = new AbortController();
      sourceRequest = request;
      editorPromise ??= loadMonaco(false).then(monaco => {
        codeEditor = monaco.editor.create(codeMount, {
          value: "",
          language: GLSL_LANGUAGE_ID,
          theme: "vs-dark",
          automaticLayout: true,
          readOnly: true,
          domReadOnly: true,
          minimap: { enabled: false },
          scrollbar: { vertical: "hidden", horizontal: "hidden" },
          overviewRulerLanes: 0,
          lineNumbers: "off",
          glyphMargin: false,
          folding: false,
          renderLineHighlight: "none",
          scrollBeyondLastLine: false,
          wordWrap: "on",
          ariaLabel: "Shader source",
        });
        return codeEditor;
      });
      try {
        const [viewer, sketch] = await Promise.all([editorPromise, loadPublicSketch(slug, { signal: request.signal })]);
        if (request.signal.aborted) return;
        viewer.setValue(sketch.shader);
        viewer.setScrollTop(0);
      } catch {
        if (!request.signal.aborted) codeMount.hidden = true;
      }
    }

    function persist() {
      const snapshot: StoredPlayback = {
        group: groupKey(groups[groupIndex]),
        momentRemaining,
        cursors: Object.fromEntries(groups.map((group, index) => {
          const cursor = cursors[index];
          return [groupKey(group), { key: showcaseEntryKey(group.items[cursor.index]), remaining: cursor.remaining }];
        })),
      };
      try {
        localStorage.setItem(storageKey, JSON.stringify(snapshot));
      } catch {}
      lastStoredAt = performance.now();
    }

    function showTimers() {
      const momentText = `Moment ${Math.ceil(momentRemaining / 1000)}s`;
      const group = groups[groupIndex];
      const cursor = cursors[groupIndex];
      const itemText = `${group.items[cursor.index].kind === "demo" ? "Demo" : "Sketch"} ${Math.ceil(cursor.remaining / 1000)}s`;
      if (momentTimer.textContent !== momentText) momentTimer.textContent = momentText;
      if (itemTimer.textContent !== itemText) itemTimer.textContent = itemText;
      const itemProgress = 1 - cursor.remaining / itemDuration;
      position.style.left = timelinePosition(groupIndex, itemOffset(group, cursor.index + itemProgress));
    }

    function showCurrent(restartItem = false) {
      const group = groups[groupIndex];
      const item = group.items[cursors[groupIndex].index];
      const key = showcaseEntryKey(item);
      momentTitle.textContent = group.moment?.title ?? "Class Showcase";
      momentDescription.textContent = group.moment?.description ?? "";
      itemTitle.textContent = item.title;
      itemUser.textContent = item.ownerName;
      itemNote.textContent = item.note;
      for (const [index, marker] of momentMarkers.entries()) marker?.classList.toggle("current", index === groupIndex);
      if (restartItem || activeItem !== key) {
        const slug = showcasePlaybackSlug(token, item.shortId);
        if (activeItem !== key) void showCode(item.kind === "sketch" ? slug : null);
        activeItem = key;
        const url = new URL(sharePath(item.kind, item.shortId, slug), location.origin);
        url.searchParams.set("kiosk", "");
        if (item.aspect !== undefined) url.searchParams.set("aspect", String(item.aspect));
        if (item.quality !== undefined) url.searchParams.set("quality", String(item.quality));
        player.title = item.title;
        player.src = url.href;
        player.hidden = false;
      }
      showTimers();
    }

    function tick() {
      const now = performance.now();
      const elapsed = Math.min(now - lastTick, momentRemaining);
      lastTick = now;
      const cursor = cursors[groupIndex];
      cursor.remaining -= elapsed;
      momentRemaining -= elapsed;
      const itemFinished = cursor.remaining <= 0;
      const momentFinished = momentRemaining <= 0;
      if (itemFinished) {
        const overrun = -cursor.remaining;
        const advance = 1 + Math.floor(overrun / itemDuration);
        cursor.index = (cursor.index + advance) % groups[groupIndex].items.length;
        cursor.remaining = itemDuration - overrun % itemDuration;
      }
      if (momentFinished) {
        groupIndex = (groupIndex + 1) % groups.length;
        momentRemaining = momentDuration;
      }
      if (itemFinished || momentFinished) showCurrent(itemFinished && (!momentFinished || groups.length === 1));
      else showTimers();
      if (itemFinished || momentFinished || now - lastStoredAt >= 1000) persist();
    }

    function step(direction: -1 | 1) {
      const nextItem = cursors[groupIndex].index + direction;
      if (nextItem >= 0 && nextItem < groups[groupIndex].items.length) {
        cursors[groupIndex] = { index: nextItem, remaining: itemDuration };
      } else {
        groupIndex = (groupIndex + direction + groups.length) % groups.length;
        const index = direction === 1 ? 0 : groups[groupIndex].items.length - 1;
        cursors[groupIndex] = { index, remaining: itemDuration };
        momentRemaining = momentDuration;
      }
      lastTick = performance.now();
      showCurrent();
      persist();
    }

    previous.disabled = next.disabled = groups.length === 1 && groups[0].items.length === 1;
    previous.onclick = () => step(-1);
    next.onclick = () => step(1);
    document.getElementById("showcase-timers")!.hidden = false;
    progress.hidden = false;
    showCurrent();
    persist();
    let timer = window.setInterval(tick, 100);
    window.addEventListener("pagehide", () => {
      window.clearInterval(timer);
      persist();
    });
    window.addEventListener("pageshow", event => {
      if (!event.persisted) return;
      lastTick = performance.now();
      timer = window.setInterval(tick, 100);
    });
  } catch (cause) {
    closeStart();
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}
