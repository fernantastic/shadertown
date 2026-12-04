import site from "../../site.config.json" with { type: "json" };
import type { editor as MonacoEditor } from "monaco-editor";
import { loadPublicShowcase, loadPublicSketch } from "../online";
import { sharePath, showcasePlaybackSlug } from "../publicLinks";
import { interleaveShowcaseItemsBySection, showcaseDemoCompletionMessage, showcaseDemoProgressMessage, showcaseEntryKey, shuffleShowcaseItems, type PublicShowcaseGroup } from "../showcaseConfig";
import { GLSL_LANGUAGE_ID } from "./editor/glslLanguage";
import { loadMonaco } from "./editor/loadMonaco";

import { loadStreamSdk, type StreamPlayer } from "./demoVideo";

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
  const params = new URLSearchParams(location.search);
  let token = params.get("public") ?? "";
  const demosOnly = params.has("demosonly");
  const bestVideo = params.has("bestvideo");
  const noVideo = params.has("novideo");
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
    if (!token && params.has("space")) {
      const response = await fetch(`/api/spaces/showcase/public-link?${new URLSearchParams({ space: params.get("space")! })}`);
      if (!response.ok) throw new Error("Showcase not available");
      const { publicLink } = await response.json() as { publicLink: string | null };
      if (!publicLink) throw new Error("This Space has no published Showcase.");
      token = new URL(publicLink, location.origin).searchParams.get("public") ?? "";
    }
    if (!token) {
      const response = await fetch("/api/public-showcase/link");
      if (!response.ok) throw new Error("Showcase not found");
      const link = await response.json() as { token: string };
      token = link.token;
    }
    const showcase = await loadPublicShowcase(token);
    const { settings } = showcase;
    const sourceGroups = demosOnly ? [{
      moment: [...showcase.groups].reverse().find(group => group.moment)?.moment ?? null,
      items: showcase.groups.flatMap(group => group.items).filter(item => item.kind === "demo"),
    }] : showcase.groups;
    const groups = sourceGroups.filter(group => group.items.length).map(group => ({
      ...group,
      items: !demosOnly && group.moment ? interleaveShowcaseItemsBySection(group.items) : shuffleShowcaseItems(group.items),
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

    const storageKey = `${site.slug}-showcase-playback:${token}${demosOnly ? ":demosonly" : ""}`;
    const stored: Partial<StoredPlayback> = demosOnly ? {} : restorePlayback(storageKey);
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
    let demoLastProgress = 0;
    const playbackTimeout = 30_000;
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
    const currentShortId = document.querySelector<HTMLElement>("#showcase-current-short-id")!;
    const playPause = document.querySelector<HTMLButtonElement>("#play-playpause")!;
    const playNext = document.querySelector<HTMLButtonElement>("#play-next")!;
    const momentTitle = document.getElementById("showcase-title")!;
    const momentDescription = document.getElementById("showcase-description")!;
    const itemTitle = document.getElementById("showcase-item-title")!;
    const itemUser = document.getElementById("showcase-item-user")!;
    const studentLabel = document.getElementById("showcase-student-label")!;
    const itemNote = document.getElementById("showcase-item-note")!;
    const momentTimer = document.getElementById("showcase-moment-timer")!;
    const itemTimer = document.getElementById("showcase-item-timer")!;
    const progressTrack = document.getElementById("showcase-progress-track")!;
    const separator = document.createElement("span");
    separator.setAttribute("aria-hidden", "true");
    separator.textContent = "·";
    const momentButtons = groups.map(({ moment }) => {
      if (!moment) return null;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = moment.label?.trim() || moment.title;
      button.title = moment.title;
      progressTrack.append(separator.cloneNode(true), button);
      return button;
    });
    if (progressTrack.childElementCount) progressTrack.append(separator);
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

    function showVideo(slug: string, title: string, run: string) {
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
        completeDemo(null);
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
          if (now - lastProgress >= playbackTimeout) unavailable();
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

    function showStream(slug: string, title: string, run: string, fallback: (hasStream: boolean) => void, realtime: () => void) {
      const controller = new AbortController();
      const { signal } = controller;
      const frame = document.createElement("iframe");
      frame.className = "showcase-video demo-video-frame";
      frame.title = title;
      frame.allow = "autoplay; encrypted-media; picture-in-picture";
      let stream: StreamPlayer | undefined;
      let hasStream = false;
      let lastProgress = performance.now();
      let playbackTime = 0;
      const unavailable = () => {
        if (signal.aborted) return;
        clearVideo();
        fallback(hasStream);
      };
      const failed = () => {
        if (signal.aborted) return;
        if (playbackTime === 0) {
          unavailable();
          return;
        }
        clearVideo();
        completeDemo(null);
      };
      activeVideo = {
        dispose() {
          controller.abort();
          stream?.destroy?.();
          frame.remove();
        },
        play() {
          lastProgress = performance.now();
          try {
            if (stream) void Promise.resolve(stream.play()).catch(() => {
              if (isPlaying) failed();
            });
          } catch {
            failed();
          }
        },
        pause: () => stream?.pause(),
        checkBuffer(now) {
          if (now - lastProgress >= playbackTimeout) (stream ? failed : unavailable)();
        },
      };
      player.hidden = true;
      player.removeAttribute("src");
      playerWrap.insertBefore(frame, thumbnail);
      if (isPlaying) status.textContent = "Buffering video…";
      void (async () => {
        const response = await fetch(`/api/public-showcase/stream/${encodeURIComponent(slug)}`, { signal });
        if (signal.aborted) return;
        if (response.status === 409) {
          clearVideo();
          realtime();
          return;
        }
        if (!response.ok) throw new Error("Stream video unavailable");
        const { url } = await response.json() as { url: string | null };
        if (!url) return unavailable();
        hasStream = true;
        const factory = await loadStreamSdk();
        if (signal.aborted) return;
        frame.src = url;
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
        stream.addEventListener("error", failed);
        stream.addEventListener("ended", () => {
          if (signal.aborted) return;
          if (stream && Number.isFinite(stream.duration) && stream.duration > 0) completeDemo(stream.duration);
          else failed();
        });
        if (isPlaying) activeVideo?.play();
      })().catch(unavailable);
    }

    function showCurrent(restartItem = false) {
      const group = groups[groupIndex];
      const item = group.items[cursors[groupIndex].index];
      currentShortId.textContent = item.shortId;
      const key = showcaseEntryKey(item);
      momentTitle.textContent = group.moment?.title ?? "Class Showcase";
      momentDescription.textContent = group.moment?.description ?? "";
      itemTitle.textContent = item.title;
      studentLabel.hidden = item.ownerUsername === "fernandoramallo" || item.ownerUsername === "jonbro";
      itemUser.textContent = item.ownerUsername === "jonbro" ? `${item.ownerName} (TA)` : item.ownerName;
      itemNote.textContent = item.note;
      for (const [index, button] of momentButtons.entries()) {
        button?.setAttribute("aria-current", index === groupIndex ? "true" : "false");
      }
      if (restartItem || activeItem !== key) {
        clearVideo();
        const slug = item.publicToken ?? showcasePlaybackSlug(token, item.shortId);
        if (activeItem !== key) void showCode(item.kind === "sketch" ? slug : null);
        activeItem = key;
        const url = new URL(sharePath(item.kind, item.shortId, slug), location.origin);
        url.searchParams.set("kiosk", "");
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
          demoLastProgress = performance.now();
          player.hidden = false;
          player.src = url.href;
        };
        if (noVideo) {
          showRealtime();
        } else if (item.kind === "demo") {
          if (item.publicToken) {
            if ((bestVideo || settings.playDemoVideo) && item.hasVideo) showVideo(slug, item.title, readyRun);
            else showRealtime();
          } else if (bestVideo) {
            showVideo(slug, item.title, readyRun);
          } else {
            showStream(slug, item.title, readyRun, hasStream => {
              if (hasStream || item.hasStreamVideo || (settings.playDemoVideo && item.hasVideo)) {
                showVideo(slug, item.title, readyRun);
              } else {
                showRealtime();
              }
            }, showRealtime);
          }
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
      if ((!shown && cursor.index === 0) || (minimum > 0 ? piecesShown >= minimum : momentRemaining <= 0)) advanceMoment();
      showCurrent(true);
      persist();
    }

    function completeDemo(duration: number | null) {
      waitingForDemo = null;
      lastTick = performance.now();
      if (duration === null) {
        finishItem(false);
        return;
      }
      if (minimumPieces() === 0) momentRemaining = Math.max(0, momentRemaining - duration * 1000);
      finishItem(true);
    }

    window.addEventListener("message", event => {
      if (activeVideo || event.origin !== location.origin || event.source !== player.contentWindow) return;
      if (event.data?.type === "showcase-player-ready" && event.data.run === String(itemRun)) {
        demoLastProgress = performance.now();
        revealPlayer(event.data.run);
        return;
      }
      if (waitingForDemo === null || event.data?.run !== waitingForDemo) return;
      if (event.data.type === showcaseDemoProgressMessage) {
        demoLastProgress = performance.now();
        return;
      }
      if (event.data.type !== showcaseDemoCompletionMessage) return;
      const duration: unknown = event.data.duration;
      if (duration !== null && (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0)) return;
      completeDemo(duration);
    });

    function tick() {
      const now = performance.now();
      const elapsed = now - lastTick;
      lastTick = now;
      if (!isPlaying) return;
      if (activeVideo) {
        activeVideo.checkBuffer(now);
        return;
      }
      if (waitingForDemo !== null) {
        if (now - demoLastProgress >= playbackTimeout) completeDemo(null);
        return;
      }
      const timed = minimumPieces() === 0;
      const cursor = cursors[groupIndex];
      const played = Math.min(elapsed, cursor.remaining, timed ? momentRemaining : Infinity);
      cursor.remaining -= played;
      if (timed) momentRemaining -= played;
      if (cursor.remaining <= 0) {
        finishItem(true);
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

    for (const [index, button] of momentButtons.entries()) {
      button?.addEventListener("click", () => {
        groupIndex = index;
        momentRemaining = momentDuration;
        piecesShown = 0;
        cursors[groupIndex].remaining = itemDuration;
        waitingForDemo = null;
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
    const playPauseIcon = playPause.querySelector<SVGSVGElement>("svg")!;
    const updatePlayPauseIcon = () => {
      playPauseIcon.innerHTML = isPlaying
        ? '<path d="M7 5h3v14H7zM14 5h3v14h-3z" />'
        : '<path d="M6 4.5 20 12 6 19.5z" />';
    };
    updatePlayPauseIcon();
    playPause.onclick = () => {
      isPlaying = !isPlaying;
      updatePlayPauseIcon();
      playPause.setAttribute("aria-label", isPlaying ? "Pause" : "Play");
      playPause.title = isPlaying ? "Pause" : "Play";
      lastTick = performance.now();
      demoLastProgress = lastTick;
      if (activeVideo) {
        if (isPlaying) activeVideo.play();
        else {
          activeVideo.pause();
          status.textContent = "";
        }
      }
    };
    document.getElementById("showcase-timers")!.hidden = false;
    progressTrack.hidden = demosOnly || !progressTrack.childElementCount;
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
