import { resumeAudioSources } from "./utils/audioTextures";

interface TimeControls {
  autoplayAudio?: boolean;
  audioKey?(): string | null;
  time(): number;
  duration(): number;
  playing(): boolean;
  status?(): string;
  seek(time: number): void;
  togglePlaying(): void;
  fullscreen(): boolean;
  toggleFullscreen(): void;
  canFullscreen(): boolean;
}

export function setupKioskIdle(): void {
  let idleTimer = 0;
  const hide = () => document.body.classList.add("kiosk-idle");
  const show = () => {
    document.body.classList.remove("kiosk-idle");
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(hide, 2000);
  };
  window.addEventListener("pointermove", show);
  window.addEventListener("pointerdown", show);
  window.addEventListener("pointerleave", hide);
  window.addEventListener("keydown", show);
  document.addEventListener("fullscreenchange", show);
  show();
}

export function setupTimeControls(controls: TimeControls): () => void {
  return configureTimeControls(controls, resumeAudioSources);
}

export function configureTimeControls(controls: TimeControls, resumeAudio: typeof resumeAudioSources, root: ParentNode = document): () => void {
  const panel = root.querySelector<HTMLElement>("#timecontrols-panel");
  if (!panel) return () => {};
  const button = (id: string) => panel.querySelector<HTMLButtonElement>(`#timecontrols-${id}`)!;
  const restart = button("restart");
  const play = button("play");
  const fullscreen = button("fullscreen");
  const seek = panel.querySelector<HTMLInputElement>("#timecontrols-seek")!;
  const output = panel.querySelector<HTMLOutputElement>("#timecontrols-time")!;
  let lastPointerMovement = performance.now();
  let wasFullscreen = false;
  const showControls = () => {
    lastPointerMovement = performance.now();
    panel.classList.remove("timecontrols-idle");
  };
  window.addEventListener("pointermove", showControls);
  window.addEventListener("pagehide", () => window.removeEventListener("pointermove", showControls), { once: true });
  let dragging = false;
  let audioKey: string | null = null;
  let waitingForStart = false;
  let waitingForInteraction = false;
  const start = document.createElement("button");
  start.type = "button";
  start.className = "playback-start";
  const startIcon = document.createElement("span");
  startIcon.className = "playback-start-icon";
  startIcon.setAttribute("aria-hidden", "true");
  const startText = document.createElement("span");
  startText.textContent = "Click to start sketch";
  start.append(startIcon, startText);
  start.setAttribute("aria-label", "Start playback");
  start.hidden = true;
  const enableAudio = document.createElement("button");
  enableAudio.type = "button";
  enableAudio.className = "playback-start playback-enable-audio";
  enableAudio.textContent = "Click needed to enable audio";
  enableAudio.hidden = true;
  if (controls.audioKey) root.querySelector("#canvas")?.parentElement?.append(start, enableAudio);
  enableAudio.addEventListener("click", () => { void resumeAudio(); });
  start.addEventListener("click", async () => {
    await resumeAudio();
    if (!controls.playing()) controls.togglePlaying();
  });
  restart.addEventListener("click", () => controls.seek(0));
  play.addEventListener("click", controls.togglePlaying);
  fullscreen.addEventListener("click", controls.toggleFullscreen);
  const pauseForSeek = () => {
    if (controls.playing()) controls.togglePlaying();
  };
  seek.addEventListener("pointerdown", () => {
    dragging = true;
    pauseForSeek();
  });
  const finishSeek = () => {
    if (!dragging) return;
    dragging = false;
  };
  window.addEventListener("pointerup", finishSeek);
  window.addEventListener("pointercancel", finishSeek);
  seek.addEventListener("input", () => {
    const time = seek.valueAsNumber;
    pauseForSeek();
    controls.seek(time);
  });
  window.addEventListener("keydown", event => {
    if (document.body.classList.contains("demo-editor") && !document.body.classList.contains("demo-viewer") && !document.body.classList.contains("kiosk") && document.querySelector(".demo-timeline-body")?.getClientRects().length) return;
    if (event.code !== "Space" || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || (root === document && !panel.getClientRects().length && !document.getElementById("demo-panel"))) return;
    const target = event.target;
    if (target instanceof Element) {
      if (target.closest("dialog, .master-volume")) return;
      if (target !== seek && target.closest("input, textarea, select, [contenteditable], [role=textbox], .monaco-editor")) return;
      if (target.closest("button, a, [role=button], dialog") && !panel.contains(target) && !target.closest("#demo-panel")) return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) controls.togglePlaying();
  }, { capture: true });
  const label = (element: HTMLButtonElement, text: string) => {
    if (element.title === text) return;
    element.title = text;
    element.setAttribute("aria-label", text);
  };
  const format = (time: number) => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, "0")}`;
  return () => {
    const fullscreenActive = controls.fullscreen();
    if (fullscreenActive !== wasFullscreen) showControls();
    wasFullscreen = fullscreenActive;
    panel.classList.toggle("timecontrols-idle", fullscreenActive && document.body.classList.contains("demo-editor") && performance.now() - lastPointerMovement >= 2000);
    startText.textContent = document.body.classList.contains("demo-editor") ? "Click to start demo" : "Click to start sketch";
    const nextAudioKey = controls.audioKey?.() ?? null;
    const audioChanged = nextAudioKey !== audioKey;
    audioKey = nextAudioKey;
    if (!nextAudioKey) waitingForStart = false;
    if (nextAudioKey && audioChanged && !controls.autoplayAudio) {
      waitingForStart = true;
      if (controls.playing()) controls.togglePlaying();
      controls.seek(0);
    }
    if (controls.playing()) waitingForStart = false;
    const status = controls.status?.() ?? "";
    const buffering = /^(Loading|Buffering)/.test(status);
    const needsInteraction = status === "Tap to enable audio";
    if (audioChanged) waitingForInteraction = false;
    if (needsInteraction && !controls.playing()) waitingForInteraction = true;
    if (controls.playing()) waitingForInteraction = false;
    const demoEditor = document.body.classList.contains("demo-editor") && !document.body.classList.contains("demo-viewer") && !document.body.classList.contains("kiosk");
    enableAudio.hidden = !demoEditor || !needsInteraction;
    start.hidden = demoEditor || !(needsInteraction || waitingForInteraction || nextAudioKey && waitingForStart);
    const duration = controls.duration();
    const time = Math.max(0, controls.time());
    seek.max = String(duration);
    if (!dragging) seek.value = String(Math.min(time, duration));
    const timeText = `${format(time)} / ${format(duration)}`;
    if (output.textContent !== timeText) output.textContent = timeText;
    output.title = status;
    output.setAttribute("aria-busy", String(buffering));
    seek.setAttribute("aria-valuetext", timeText);
    const playing = controls.playing();
    const playLabel = playing ? "Pause playback" : "Play playback";
    if (play.title !== playLabel) {
      label(play, playLabel);
      const icon = play.querySelector<HTMLElement>("span")!;
      if (playing) {
        delete icon.dataset.icon;
        icon.textContent = "\u275a\u275a";
      } else {
        icon.dataset.icon = "symbol play";
        icon.textContent = "";
      }
    }
    label(fullscreen, controls.fullscreen() ? "Exit fullscreen" : "Fullscreen");
    fullscreen.disabled = !controls.canFullscreen();
  };
}
