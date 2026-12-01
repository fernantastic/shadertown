import features from "../../public/features.json";
import type { editor as MonacoEditor } from "monaco-editor";
import { loadPublicShowcase, loadPublicSketch } from "../online";
import { sharePath, showcasePlaybackSlug } from "../publicLinks";
import { interleaveShowcaseItemsBySection, showcaseDemoCompletionMessage, showcaseEntryKey, shuffleShowcaseItems, type PublicShowcaseGroup } from "../showcaseConfig";
import { GLSL_LANGUAGE_ID } from "./editor/glslLanguage";
import { loadMonaco } from "./editor/loadMonaco";

interface StreamPlayer extends EventTarget {
  currentTime: number;
  duration: number;
  play(): Promise<void> | void;
  pause(): void;
}

type StreamFactory = (frame: HTMLIFrameElement) => StreamPlayer;
let streamSdk: Promise<StreamFactory> | undefined;

function loadStreamSdk(): Promise<StreamFactory> {
  streamSdk ??= new Promise<StreamFactory>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://embed.cloudflarestream.com/embed/sdk.latest.js";
    script.onload = () => {
      const factory = (window as Window & { Stream?: StreamFactory }).Stream;
      if (factory) resolve(factory);
      else reject(new Error("Stream player unavailable"));
    };
    script.onerror = () => reject(new Error("Stream player unavailable"));
    document.head.append(script);
  }).catch(error => {
    streamSdk = undefined;
    throw error;
  });
  return streamSdk;
}

interface ItemCursor {
  key: string;
  remaining: number;
}

interface StoredPlayback {
  group: string;
  momentRemaining: number;
  piecesShown: number;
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
    const playerWrap = document.getElementById("showcase-player-wrap")!;
    const thumbnail = document.querySelector<HTMLElement>("#showcase-thumbnail")!;
    for (let index = 0; index < 4; index++) thumbnail.append(document.createElement("div"));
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
    const showcase = await loadPublicShowcase(token);
    const { settings } = showcase;
    const groups = showcase.groups.map(group => ({
      ...group,
      items: group.moment ? interleaveShowcaseItemsBySection(group.items) : shuffleShowcaseItems(group.items),
    }));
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
    let piecesShown = rememberedGroup >= 0 && typeof stored.piecesShown === "number"
      && Number.isSafeInteger(stored.piecesShown) && stored.piecesShown >= 0 ? stored.piecesShown : 0;
    let lastStoredAt = lastTick;
    let activeItem = "";
    let demoRun = 0;
    let itemRun = 0;
    let waitingForDemo: string | null = null;
    let demoUnavailable = false;
    let isPlaying = true;
    let activeVideo: {
      pause: () => void;
      dispose: () => void;
      play: () => void;
      checkBuffer: (now: number) => void;
    } | null = null;
    const minimumPieces = () => groups[groupIndex].moment?.minimumPieces ?? 0;
    const previous = document.querySelector<HTMLButtonElement>("#showcase-previous")!;
    const next = document.querySelector<HTMLButtonElement>("#showcase-next")!;
    const playPrevious = document.querySelector<HTMLButtonElement>("#play-prev")!;
    const playPause = document.querySelector<HTMLButtonElement>("#play-playpause")!;
    const playNext = document.querySelector<HTMLButtonElement>("#play-next")!;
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
      const dot = document.createElement(className === "showcase-progress-moment" ? "button" : "span");
      dot.className = className;
      dot.style.left = timelinePosition(index, offset);
      if (dot instanceof HTMLButtonElement) {
        const title = groups[index].moment?.title ?? "Class Showcase";
        dot.type = "button";
        dot.setAttribute("aria-label", `Go to ${title}`);
        dot.title = title;
      }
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
        const firstLine = 1 + Math.floor((viewer.getModel()?.getLineCount() ?? 1) * 0.2);
        viewer.setScrollTop(viewer.getTopForLineNumber(firstLine));
      } catch {
        if (!request.signal.aborted) codeMount.hidden = true;
      }
    }

    function persist() {
      const snapshot: StoredPlayback = {
        group: groupKey(groups[groupIndex]),
        momentRemaining,
        piecesShown,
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
      const minimum = minimumPieces();
      const momentText = minimum > 0 ? `Moment ${piecesShown}/${minimum}` : `Moment ${Math.ceil(momentRemaining / 1000)}s`;
      const group = groups[groupIndex];
      const cursor = cursors[groupIndex];
      const itemText = group.items[cursor.index].kind === "demo" ? "Demo" : `Sketch ${Math.ceil(cursor.remaining / 1000)}s`;
      if (momentTimer.textContent !== momentText) momentTimer.textContent = momentText;
      if (itemTimer.textContent !== itemText) itemTimer.textContent = itemText;
      const itemProgress = 1 - cursor.remaining / itemDuration;
      position.style.left = timelinePosition(groupIndex, itemOffset(group, cursor.index + itemProgress));
    }

    function clearVideo() {
      const video = activeVideo;
      activeVideo = null;
      video?.dispose();
      status.textContent = "";
    }

    function revealPlayer(run: string) {
      thumbnail.classList.add("loaded");
      window.setTimeout(() => {
        if (run === String(itemRun)) thumbnail.hidden = true;
      }, 500);
    }

    function showVideo(slug: string, title: string, run: string, fallback: () => void) {
      const element = document.createElement("video");
      const listeners = new AbortController();
      const { signal } = listeners;
      element.className = "showcase-video";
      element.preload = "auto";
      element.playsInline = true;
      element.setAttribute("aria-label", title);
      let lastProgress = performance.now();
      let playbackTime = 0;
      const unavailable = () => {
        if (signal.aborted) return;
        clearVideo();
        fallback();
      };
      activeVideo = {
        pause: () => element.pause(),
        dispose() {
          listeners.abort();
          element.pause();
          element.removeAttribute("src");
          element.load();
          element.remove();
        },
        play() {
          lastProgress = performance.now();
          if (element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) status.textContent = "Buffering video…";
          void element.play().catch((cause: unknown) => {
            if (cause instanceof DOMException && cause.name === "AbortError") return;
            if (isPlaying) unavailable();
          });
        },
        checkBuffer(now) {
          if (now - lastProgress >= 30_000) unavailable();
        },
      };
      element.addEventListener("loadeddata", () => revealPlayer(run), { signal, once: true });
      element.addEventListener("playing", () => { status.textContent = ""; }, { signal });
      element.addEventListener("waiting", () => {
        if (isPlaying) status.textContent = "Buffering video…";
      }, { signal });
      element.addEventListener("timeupdate", () => {
        if (element.currentTime > playbackTime) {
          playbackTime = element.currentTime;
          lastProgress = performance.now();
        }
      }, { signal });
      element.addEventListener("error", unavailable, { signal });
      element.addEventListener("ended", () => {
        if (Number.isFinite(element.duration) && element.duration > 0) completeDemo(element.duration);
        else unavailable();
      }, { signal });
      player.hidden = true;
      player.removeAttribute("src");
      playerWrap.insertBefore(element, thumbnail);
      status.textContent = isPlaying ? "Buffering video…" : "";
      element.src = `/api/public-showcase/video/${encodeURIComponent(slug)}`;
      if (isPlaying) activeVideo.play();
    }

    function showStream(slug: string, title: string, run: string, fallback: () => void) {
      const controller = new AbortController();
      const { signal } = controller;
      const frame = document.createElement("iframe");
      frame.className = "showcase-video";
      frame.title = title;
      frame.allow = "autoplay; encrypted-media; picture-in-picture";
      let stream: StreamPlayer | undefined;
      let lastProgress = performance.now();
      let playbackTime = 0;
      const unavailable = () => {
        if (signal.aborted) return;
        clearVideo();
        showVideo(slug, title, run, fallback);
      };
      activeVideo = {
        dispose() {
          controller.abort();
          frame.remove();
        },
        play() {
          lastProgress = performance.now();
          if (stream) Promise.resolve(stream.play()).catch(unavailable);
        },
        pause: () => stream?.pause(),
        checkBuffer(now) {
          if (now - lastProgress >= 30000) unavailable();
        },
      };
      player.hidden = true;
      player.removeAttribute("src");
      if (isPlaying) status.textContent = "Buffering video…";
      void (async () => {
        const response = await fetch(`/api/public-showcase/stream/${encodeURIComponent(slug)}`, { signal });
        if (!response.ok) throw new Error("Stream video unavailable");
        const { url } = await response.json() as { url: string | null };
        if (!url) return unavailable();
        const factory = await loadStreamSdk();
        if (signal.aborted) return;
        frame.src = url;
        playerWrap.insertBefore(frame, thumbnail);
        stream = factory(frame);
        stream.addEventListener("playing", () => {
          if (signal.aborted) return;
          status.textContent = "";
          revealPlayer(run);
          if (!isPlaying) stream?.pause();
        });
        stream.addEventListener("timeupdate", () => {
          if (!signal.aborted && stream && stream.currentTime > playbackTime) {
            playbackTime = stream.currentTime;
            lastProgress = performance.now();
          }
        });
        stream.addEventListener("error", unavailable);
        stream.addEventListener("ended", () => {
          if (signal.aborted) return;
          if (stream && Number.isFinite(stream.duration) && stream.duration > 0) completeDemo(stream.duration);
          else unavailable();
        });
        if (isPlaying) activeVideo?.play();
      })().catch(unavailable);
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
        clearVideo();
        const slug = showcasePlaybackSlug(token, item.shortId);
        if (activeItem !== key) void showCode(item.kind === "sketch" ? slug : null);
        activeItem = key;
        const url = new URL(sharePath(item.kind, item.shortId, slug), location.origin);
        url.searchParams.set("kiosk", "");
        demoUnavailable = false;
        waitingForDemo = item.kind === "demo" ? String(++demoRun) : null;
        if (waitingForDemo !== null) url.searchParams.set("showcaseRun", waitingForDemo);
        const readyRun = String(++itemRun);
        url.searchParams.set("showcaseReadyRun", readyRun);
        if (item.aspect !== undefined) url.searchParams.set("aspect", String(item.aspect));
        if (item.quality !== undefined) url.searchParams.set("quality", String(item.quality));
        player.title = item.title;
        thumbnail.style.setProperty("--showcase-thumbnail-image", item.thumbnailUrl ? `url("${item.thumbnailUrl}")` : "none");
        thumbnail.classList.remove("loaded");
        thumbnail.hidden = !item.thumbnailUrl;
        playerWrap.hidden = false;
        const showRealtime = () => {
          player.hidden = false;
          player.src = url.href;
        };
        if (item.kind === "demo" && settings.playDemoVideo && item.hasVideo) {
          const play = features.useLegacyVideoExportAndPlay ? showVideo : showStream;
          play(slug, item.title, readyRun, showRealtime);
        } else {
          showRealtime();
        }
      }
      showTimers();
    }

    function advanceMoment(direction: -1 | 1 = 1) {
      groupIndex = (groupIndex + direction + groups.length) % groups.length;
      momentRemaining = momentDuration;
      piecesShown = 0;
    }

    function finishItem(shown: boolean) {
      const cursor = cursors[groupIndex];
      cursor.index = (cursor.index + 1) % groups[groupIndex].items.length;
      cursor.remaining = itemDuration;
      const minimum = minimumPieces();
      if (minimum > 0 && shown) piecesShown++;
      if (minimum > 0 ? piecesShown >= minimum : momentRemaining <= 0) advanceMoment();
      showCurrent(true);
      persist();
    }

    function completeDemo(duration: number | null) {
      waitingForDemo = null;
      lastTick = performance.now();
      if (duration === null) {
        demoUnavailable = true;
        finishItem(false);
        return;
      }
      if (minimumPieces() === 0) momentRemaining = Math.max(0, momentRemaining - duration * 1000);
      finishItem(true);
    }

    window.addEventListener("message", event => {
      if (activeVideo || event.origin !== location.origin || event.source !== player.contentWindow) return;
      if (event.data?.type === "showcase-player-ready" && event.data.run === String(itemRun)) {
        revealPlayer(event.data.run);
        return;
      }
      if (waitingForDemo === null || event.data?.type !== showcaseDemoCompletionMessage || event.data.run !== waitingForDemo) return;
      const duration: unknown = event.data.duration;
      if (duration !== null && (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0)) return;
      completeDemo(duration);
    });

    function tick() {
      const now = performance.now();
      const elapsed = now - lastTick;
      lastTick = now;
      if (!isPlaying) return;
      activeVideo?.checkBuffer(now);
      if (waitingForDemo !== null) return;
      const timed = minimumPieces() === 0;
      const cursor = cursors[groupIndex];
      const played = Math.min(elapsed, cursor.remaining, timed ? momentRemaining : Infinity);
      cursor.remaining -= played;
      if (timed) momentRemaining -= played;
      if (cursor.remaining <= 0) {
        finishItem(!demoUnavailable);
      } else if (timed && momentRemaining <= 0) {
        advanceMoment();
        showCurrent();
        persist();
      } else {
        showTimers();
        if (now - lastStoredAt >= 1000) persist();
      }
    }

    function step(direction: -1 | 1) {
      const nextItem = cursors[groupIndex].index + direction;
      if (nextItem >= 0 && nextItem < groups[groupIndex].items.length) {
        cursors[groupIndex] = { index: nextItem, remaining: itemDuration };
      } else {
        advanceMoment(direction);
        const index = direction === 1 ? 0 : groups[groupIndex].items.length - 1;
        cursors[groupIndex] = { index, remaining: itemDuration };
      }
      lastTick = performance.now();
      showCurrent();
      persist();
    }

    for (const [index, marker] of momentMarkers.entries()) {
      marker?.addEventListener("click", () => {
        groupIndex = index;
        momentRemaining = momentDuration;
        piecesShown = 0;
        cursors[groupIndex].remaining = itemDuration;
        waitingForDemo = null;
        demoUnavailable = false;
        lastTick = performance.now();
        showCurrent(true);
        persist();
      });
    }

    previous.disabled = next.disabled = groups.length === 1 && groups[0].items.length === 1;
    previous.onclick = () => step(-1);
    next.onclick = () => step(1);
    playPrevious.disabled = playNext.disabled = previous.disabled;
    playPrevious.onclick = () => step(-1);
    playNext.onclick = () => step(1);
    playPause.onclick = () => {
      isPlaying = !isPlaying;
      const icon = playPause.querySelector<HTMLElement>("[data-icon]")!;
      icon.dataset.icon = isPlaying ? "symbol next" : "symbol play";
      playPause.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
      playPause.title = isPlaying ? "Pause" : "Play";
      lastTick = performance.now();
      if (activeVideo) {
        if (isPlaying) activeVideo.play();
        else {
          activeVideo.pause();
          status.textContent = "";
        }
      }
    };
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
