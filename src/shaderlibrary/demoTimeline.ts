import { renderClipFades } from "./demoClipFades";
import type { DemoItem, DemoKeyframe, SketchSummary } from "../online";
import { DEMO_AUDIO_TRACK_COUNT, DEMO_MIN_DURATION } from "./demoDefaults";
import { demoWaveformPath, type ChunkedDemoWaveform, type DemoWaveform } from "./demoWaveform";

interface SketchAudioRow {
  name: string;
  selected: boolean;
  muted: boolean;
  toggleMute(): void;
  select(): void;
  loop: boolean;
  waveform(): DemoWaveform | ChunkedDemoWaveform | null;
  request(start: number, end: number): void;
}

interface FrameSelection { itemId: string; key: string; id: string; time: number; }

interface DemoPointer {
  id: number;
  kind: "scrub" | "pan" | "clip" | "resize" | "keyframe" | "fade-in" | "fade-out" | "select" | "audio-start" | "audio-end" | "audio-move";
  startX: number;
  startY: number;
  latestX: number;
  latestY: number;
  startScroll: number;
  scale: number;
  item: DemoItem | null;
  key: string | null;
  frame: DemoKeyframe | null;
  originalValue: number;
  value: number;
  target: DemoItem | null;
  insertion: number | null;
  moved: boolean;
  editable: boolean;
  fitting: boolean;
  fittedItemId: string | null;
  shift: boolean;
  clone: boolean;
  additive: boolean;
  startContentX: number;
  startContentY: number;
  selection: Set<string>;
  frames: FrameSelection[];
  selectSketchOnScrub: boolean;
  audioIndex: number | null;
  audioStart: number;
  audioSourceOffset: number;
  audioEnd: number;
  spacePan: boolean;
}

export class DemoTimeline {
  readonly container = document.createElement("div");
  readonly header = document.createElement("div");
  readonly footer = document.createElement("div");
  private readonly horizontalScroll = document.createElement("div");
  private readonly horizontalSpacer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly rulerScroll = document.createElement("div");
  private readonly rulerSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly actions = document.createElement("div");
  readonly row = document.createElement("div");
  readonly toolbar = document.createElement("div");
  readonly audioToolbar = document.createElement("div");
  readonly audioToolbars = Array.from({ length: DEMO_AUDIO_TRACK_COUNT }, (_, index) => index === 0 ? this.audioToolbar : document.createElement("div"));
  private readonly audioLabel = document.createElement("div");
  private readonly keyframeActions = document.createElement("div");
  readonly scroll = document.createElement("div");
  readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly fadeLabel = document.createElement("div");
  private readonly heading = document.createElement("div");
  private readonly labelResize = document.createElement("div");
  private labelWidth?: number;
  private readonly keyframeLabels = document.createElement("div");
  private pointer: DemoPointer | null = null;
  private dragFrame = 0;
  private selectedFrames = new Set<string>();
  private lastPrimary: string | null = null;
  private hoveredResize: string | null = null;
  private masterFadeHovered = false;
  private playhead: SVGLineElement | null = null;
  private playheadHit: SVGLineElement | null = null;
  private tip: SVGPathElement | null = null;
  private ruler: SVGGElement | null = null;
  private rulerPlayhead: SVGLineElement | null = null;
  private pixelsPerSecond = 48;
  private fitting = true;
  private fittedItemId: string | null = null;
  private currentTime = 0;
  private total = 0;
  private touches = new Map<number, { x: number; y: number }>();
  private pinching = false;
  private gestureScale: number | null = null;
  private touchScrollTop = 0;
  private spaceDown = false;
  private spaceStarted = 0;
  private spaceUsed = false;
  private lastLaneClick: { itemId: string; key: string; x: number; y: number; at: number } | null = null;
  private observer: ResizeObserver;
  private resizeFrame = 0;
  private waveformFrame = 0;
  private readonly sketchWaveforms: { row: SketchAudioRow; rect: SVGRectElement; path: SVGPathElement; mutedLabel?: SVGForeignObjectElement }[] = [];
  private disposed = false;
  private readonly releasePointer = (event: PointerEvent) => this.pointerUp(event);

  constructor(private readonly options: {
    items(): DemoItem[];
    duration(item: DemoItem): number;
    sketch(id: string): SketchSummary | undefined;
    selected(): number;
    clipSelected(index: number): boolean;
    playing(): boolean;
    togglePlaying(): void;
    selectedKeyframe(): string | null;
    audioSource(index: number): string | null;
    audioClip(index: number): boolean;
    audioMuted(index: number): boolean;
    toggleAudioMute(index: number): void;
    sidebarResized(): void;
    audioFade(index: number, field: "fadeInDuration" | "fadeOutDuration"): number;
    changeAudioFade(index: number, field: "fadeInDuration" | "fadeOutDuration", value: number): void;
    audioRange(index: number, total: number): { start: number; end: number; duration: number; sourceOffset?: number };
    resizeAudio(index: number, start: number, duration: number | null, sourceOffset?: number): void;
    sketchAudioLabelItem(): string | null;
    sketchAudioRows(item: DemoItem): SketchAudioRow[];
    audioWaveform(index: number): DemoWaveform | ChunkedDemoWaveform | null;
    requestAudioWaveform(index: number, start: number, end: number, loop: boolean): void;
    audioStatus(index: number): "error" | "loading" | "waveform" | "";
    audioLoop(index: number): boolean;
    audioSelected(index: number): boolean;
    selectAudio(index: number): void;
    addAudio(index: number): void;
    addSketch(): void;
    editable(): boolean;
    selectable(): boolean;
    beginEdit(): boolean;
    moveKeyframes(frames: FrameSelection[], delta: number, clone: boolean): string[];
    selectKeyframes(frames: FrameSelection[]): void;
    removeKeyframes(ids: Set<string>): void;
    swapSketches(first: DemoItem, second: DemoItem): void;
    moveSketch(item: DemoItem, boundary: number): void;
    resizeSketch(item: DemoItem, duration: number, stretch: boolean): void;
    fade(field: "fadeInDuration" | "fadeOutDuration", item?: DemoItem | null): number;
    changeFade(field: "fadeInDuration" | "fadeOutDuration", duration: number, item?: DemoItem | null): void;
    selectSketch(item: DemoItem, modifiers?: { range: boolean; additive: boolean }): void;
    selectKeyframe(item: DemoItem, key: string, frame: DemoKeyframe): void;
    addKeyframe(item: DemoItem, key: string, time: number): void;
    seek(time: number, selectSketch?: boolean): void;
    assign(item: DemoItem): void;
  }) {
    this.container.className = "demo-timeline-body";
    this.header.className = "demo-timeline-header";
    this.rulerScroll.className = "demo-ruler-scroll";
    this.rulerSvg.classList.add("demo-ruler");
    this.rulerScroll.append(this.rulerSvg);
    this.header.append(document.createElement("div"), this.rulerScroll, document.createElement("div"));
    this.footer.className = "demo-timeline-header demo-timeline-footer";
    this.horizontalScroll.className = "demo-horizontal-scroll";
    this.horizontalScroll.tabIndex = 0;
    this.horizontalScroll.setAttribute("aria-label", "Scroll demo timeline");
    this.horizontalSpacer.setAttribute("height", "1");
    this.horizontalScroll.append(this.horizontalSpacer);
    this.footer.append(document.createElement("div"), this.horizontalScroll, document.createElement("div"));
    this.horizontalScroll.addEventListener("scroll", () => { this.scroll.scrollLeft = this.horizontalScroll.scrollLeft; });
    this.row.className = "demo-track-row";
    this.toolbar.className = "demo-track-toolbar";
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "Sketch actions");
    this.heading.className = "tl-track-label";
    this.setTrackLabel(this.heading, "Sketch");
    this.keyframeLabels.className = "demo-keyframe-labels";
    this.scroll.className = "demo-timeline-scroll";
    this.svg.classList.add("demo-timeline");
    this.svg.setAttribute("aria-label", "Demo timeline");
    this.scroll.append(this.svg);
    this.fadeLabel.className = "demo-keyframe-label demo-fade-label";
    this.setTrackLabel(this.fadeLabel, "Fade");
    for (let index = 0; index < DEMO_AUDIO_TRACK_COUNT; index++) {
      const label = document.createElement("div");
      label.className = "demo-keyframe-label demo-audio-label";

      this.audioLabel.append(label);
      this.audioToolbars[index].className = "demo-audio-toolbar";
    }
    this.actions.className = "demo-track-actions";
    const fadeSpacer = document.createElement("div");
    fadeSpacer.className = "demo-master-fade-spacer demo-keyframe-label";
    this.setTrackLabel(fadeSpacer, "Fade");
    const fadeActionSpacer = document.createElement("div");
    fadeActionSpacer.className = "demo-master-fade-spacer";
    this.actions.append(fadeActionSpacer, this.toolbar, this.keyframeActions, ...this.audioToolbars);
    this.labelResize.className = "demo-track-label-resize";
    this.labelResize.tabIndex = 0;
    this.labelResize.setAttribute("role", "separator");
    this.labelResize.setAttribute("aria-orientation", "vertical");
    this.labelResize.setAttribute("aria-label", "Resize demo track labels");
    const width = () => this.row.getBoundingClientRect().width;
    let resizeStart = 0;
    this.labelResize.onpointerdown = event => {
      if (event.button !== 0) return;
      resizeStart = event.clientX - width();
      this.labelResize.setPointerCapture(event.pointerId);
      this.labelResize.classList.add("dragging");
      this.labelResize.focus();
      event.preventDefault();
    };
    this.labelResize.onpointermove = event => {
      if (this.labelResize.hasPointerCapture(event.pointerId)) this.resizeTrackLabels(event.clientX - resizeStart);
    };
    this.labelResize.onlostpointercapture = () => {
      this.labelResize.classList.remove("dragging");
      this.options.sidebarResized();
    };
    this.labelResize.onkeydown = event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      this.resizeTrackLabels(width() + (event.key === "ArrowRight" ? 8 : -8));
      this.options.sidebarResized();
    };
    this.row.append(fadeSpacer, this.fadeLabel, this.heading, this.keyframeLabels, this.audioLabel, this.labelResize);
    this.container.append(this.row, this.scroll, this.actions);
    this.scroll.tabIndex = 0;
    this.rulerScroll.addEventListener("wheel", event => this.navigateWheel(event), { passive: false });
    this.scroll.addEventListener("wheel", event => this.navigateWheel(event), { passive: false });
    for (const surface of [this.scroll, this.rulerScroll]) {
      surface.addEventListener("gesturestart", event => {
        event.preventDefault();
        this.gestureScale = 1;
      }, { passive: false });
      surface.addEventListener("gesturechange", event => {
        event.preventDefault();
        const gesture = event as Event & { scale: number; clientX: number };
        if (this.pointer || this.gestureScale === null || !Number.isFinite(gesture.scale) || gesture.scale <= 0) return;
        const x = Math.max(0, Math.min(this.scroll.clientWidth, gesture.clientX - this.scroll.getBoundingClientRect().left));
        this.zoomAt(gesture.scale / this.gestureScale, x);
        this.gestureScale = gesture.scale;
      }, { passive: false });
      surface.addEventListener("gestureend", event => {
        event.preventDefault();
        this.gestureScale = null;
      }, { passive: false });
      surface.addEventListener("pointerdown", event => {
        if (event.pointerType !== "touch") return;
        if ((event.target as Element).closest("button, input, select, textarea, .demo-sketch-audio-row")) return;
        this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (this.touches.size === 1) this.touchScrollTop = this.container.parentElement?.scrollTop ?? 0;
        if (this.touches.size > 1) { this.pinching = true; this.cancelPointer(); }
        surface.setPointerCapture(event.pointerId);
      }, true);
      surface.addEventListener("pointermove", event => {
        if (!this.touches.has(event.pointerId)) return;
        const before = [...this.touches.values()];
        this.touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (!this.pinching) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (before.length !== 2) return;
        const after = [...this.touches.values()];
        const oldDistance = Math.hypot(before[1].x - before[0].x, before[1].y - before[0].y);
        const distance = Math.hypot(after[1].x - after[0].x, after[1].y - after[0].y);
        const oldX = (before[0].x + before[1].x) / 2;
        const newX = (after[0].x + after[1].x) / 2;
        if (oldDistance > 0 && distance > 0) this.zoomAt(distance / oldDistance, oldX - this.scroll.getBoundingClientRect().left);
        this.scroll.scrollLeft += oldX - newX;
        if (this.container.parentElement) this.container.parentElement.scrollTop += (before[0].y + before[1].y - after[0].y - after[1].y) / 2;
      }, true);
      const endTouch = (event: PointerEvent) => {
        if (!this.touches.delete(event.pointerId)) return;
        if (this.pinching) { event.stopImmediatePropagation(); event.preventDefault(); }
        if (!this.touches.size) this.pinching = false;
      };
      surface.addEventListener("pointerup", endTouch, true);
      surface.addEventListener("pointercancel", endTouch, true);
    }
    this.rulerScroll.addEventListener("pointerdown", event => this.pointerDown(event));
    this.scroll.addEventListener("pointerdown", event => this.pointerDown(event));
    this.scroll.addEventListener("scroll", () => { this.rulerScroll.scrollLeft = this.scroll.scrollLeft; this.horizontalScroll.scrollLeft = this.scroll.scrollLeft; this.refreshWaveforms(); });
    this.scroll.addEventListener("pointermove", event => this.pointerMove(event));
    window.addEventListener("pointerup", this.releasePointer, true);
    this.scroll.addEventListener("pointercancel", () => this.cancelPointer());
    this.scroll.addEventListener("lostpointercapture", event => {
      const p = this.pointer;
      if (!p || p.id !== event.pointerId) return;
      this.pointerUp(new PointerEvent("pointerup", { pointerId: p.id, clientX: p.latestX, clientY: p.latestY }));
    });
    this.scroll.addEventListener("pointerleave", () => {
      this.masterFadeHovered = false;
      this.syncMasterFadeHover();
      if (!this.pointer && this.hoveredResize) { this.hoveredResize = null; this.render(); }
    });
    window.addEventListener("keydown", this.cancelKey, true);
    window.addEventListener("keyup", this.modifierKey, true);
    window.addEventListener("blur", this.resetSpacePan);
    this.observer = new ResizeObserver(() => {
      if (this.resizeFrame) return;
      this.resizeFrame = requestAnimationFrame(() => { this.resizeFrame = 0; this.render(); });
    });
    this.observer.observe(this.scroll);
  }

  private setTrackLabel(row: HTMLElement, label: string, mute?: { muted: boolean; disabled: boolean; name: string; toggle(): void }): void {
    const text = document.createElement("span");
    text.className = "demo-track-label-text";
    text.textContent = label;
    const action = document.createElement("div");
    action.className = "demo-track-label-action";
    if (mute) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-track-mute";
      button.disabled = mute.disabled;
      button.title = `${mute.muted ? "Unmute" : "Mute"} ${mute.name}`;
      button.setAttribute("aria-label", button.title);
      button.setAttribute("aria-pressed", String(mute.muted));
      const icon = document.createElement("span");
      icon.className = "icon";
      icon.dataset.icon = "symbol audio sound volume music";
      icon.setAttribute("aria-hidden", "true");
      button.append(icon);
      button.onclick = mute.toggle;
      action.append(button);
    }
    row.replaceChildren(text, action);
  }

  private resizeTrackLabels(width: number): void {
    const styles = getComputedStyle(this.container);
    const minimum = parseFloat(styles.getPropertyValue("--demo-track-label-min-width"));
    const maximum = Math.min(parseFloat(styles.getPropertyValue("--demo-track-label-max-width")), this.container.clientWidth / 2);
    this.labelWidth = Math.max(minimum, Math.min(width, maximum));
    this.container.closest<HTMLElement>("#demo-panel")?.style.setProperty("--demo-track-label-width", `${this.labelWidth}px`);
    this.labelResize.setAttribute("aria-valuemin", String(minimum));
    this.labelResize.setAttribute("aria-valuemax", String(Math.max(minimum, Math.round(maximum))));
    this.labelResize.setAttribute("aria-valuenow", String(Math.round(this.labelWidth)));
  }

  private readonly modifierKey = (event: KeyboardEvent) => {
    if (event.code === "Space" && this.spaceDown) {
      event.preventDefault();
      event.stopPropagation();
      this.spaceDown = false;
      this.syncPanCursor();
      if (!this.spaceUsed && performance.now() - this.spaceStarted < 300) this.options.togglePlaying();
      return;
    }
    if (!["Shift", "Alt"].includes(event.key) || !this.pointer) return;
    this.pointer.shift = event.shiftKey;
    this.pointer.clone = event.altKey;
    if (this.pointer.kind === "scrub") { this.scrub(this.pointer.latestX); return; }
    if (this.pointer.moved) { this.updateDrag(); this.render(); }
  };

  private readonly cancelKey = (event: KeyboardEvent) => {
    if (event.code === "Space") {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !this.container.getClientRects().length || document.body.classList.contains("demo-viewer") || document.body.classList.contains("kiosk")) return;
      const target = event.target;
      if (target instanceof Element && (target.closest("input, textarea, select, [contenteditable], [role=textbox], .monaco-editor, dialog, .master-volume, .demo-sketch-audio-row, .demo-track-mute") || (target.closest("button, a, [role=button]") && !target.closest("#demo-panel")))) return;
      event.preventDefault();
      event.stopPropagation();
      if (!this.spaceDown) { this.spaceDown = true; this.spaceStarted = performance.now(); this.spaceUsed = false; }
      this.syncPanCursor();
      return;
    }
    this.modifierKey(event);
    if (event.key === "Escape" && this.pointer) { event.preventDefault(); this.cancelPointer(); }
  };

  private readonly resetSpacePan = () => {
    this.spaceDown = false;
    this.spaceUsed = true;
    if (this.pointer?.spacePan) this.cancelPointer();
    this.syncPanCursor();
  };

  private syncPanCursor(): void {
    for (const element of [this.container, this.header]) {
      element.classList.toggle("demo-space-pan", this.spaceDown || !!this.pointer?.spacePan);
      element.classList.toggle("demo-space-dragging", !!this.pointer?.spacePan);
    }
  }

  private pointerDown(event: PointerEvent): void {
    this.syncMasterFadeHover(event);
    if (event.button !== 0 || this.pointer || this.pinching) return;
    const target = this.keyframeAt(event) ?? event.target as Element;
    if (target.closest(".demo-add") || !this.spaceDown && target.closest(".demo-sketch-audio-row")) return;
    if (!this.options.selectable() && !this.spaceDown && target.closest("[data-demo-start], .demo-clip-keyframes, .demo-keyframe, .demo-audio-row, .demo-fade-handle")) {
      const marker = target.closest<SVGGElement>(".demo-keyframe");
      const item = marker ? this.options.items()[Number(marker.dataset.index)] : null;
      const key = marker?.dataset.uniform;
      const frame = key && item ? item.keyframes?.[key]?.find(frame => frame.id === marker?.dataset.keyframeId) : null;
      if (item && key && frame) {
        event.preventDefault();
        this.options.selectKeyframe(item, key, frame);
      }
      return;
    }
    const audioEdge = target.closest<SVGRectElement>(".demo-audio-resize");
    const audioRow = target.closest<SVGGElement>(".demo-audio-row");
    const audioIndex = audioRow ? Number(audioRow.dataset.audioIndex) : null;
    const audioRange = audioIndex !== null ? this.options.audioRange(audioIndex, this.total) : { start: 0, end: 0, duration: 0, sourceOffset: 0 };
    if (!this.spaceDown && audioRow && this.options.audioClip(Number(audioRow.dataset.audioIndex))) {
      event.preventDefault();
      this.scroll.focus({ preventScroll: true });
      this.options.selectAudio(Number(audioRow.dataset.audioIndex));
    }
    const marker = target.closest<SVGGElement>(".demo-keyframe");
    const edge = target.closest<SVGRectElement>(".demo-clip-resize");
    const fadeHandle = target.closest<SVGElement>(".demo-fade-handle");
    const clip = target.closest<SVGGElement>("[data-demo-start]");
    const lane = target.closest<SVGGElement>(".demo-keyframes-row[data-uniform]");
    const keyframeTrack = lane?.closest<SVGGElement>(".demo-clip-keyframes");
    const index = Number(marker?.dataset.index ?? edge?.dataset.index ?? fadeHandle?.dataset.index ?? clip?.dataset.index ?? keyframeTrack?.dataset.index ?? -1);
    const item = this.spaceDown ? null : this.options.items()[index] ?? null;
    const key = marker?.dataset.uniform ?? lane?.dataset.uniform ?? null;
    const frame = key && item ? item.keyframes?.[key]?.find(frame => frame.id === marker?.dataset.keyframeId) ?? null : null;
    const ruler = !!target.closest(".demo-timeline-ruler, .demo-playhead-hit, .demo-playhead-tip");
    const head = Math.abs(event.clientX - this.svg.getBoundingClientRect().left - this.currentTime * this.pixelsPerSecond) <= 8;
    const kind: DemoPointer["kind"] = this.spaceDown ? "pan" : audioEdge ? (audioEdge.dataset.edge === "start" ? "audio-start" : "audio-end") : fadeHandle ? (fadeHandle.dataset.fade === "fadeInDuration" ? "fade-in" : "fade-out") : audioRow && audioIndex !== null && this.options.audioClip(audioIndex) ? "audio-move" : marker ? "keyframe" : edge ? "resize" : target.closest(".demo-keyframes-row, .demo-clip-keyframes") ? "select" : ruler || target.closest(".demo-fade-row, .demo-master-fade-row") ? "scrub" : clip ? "clip" : head ? "scrub" : "pan";
    const editable = (kind === "select" || kind === "audio-move" || !!item || !!fadeHandle || !!audioEdge) && ["keyframe", "resize", "clip", "fade-in", "fade-out", "select", "audio-start", "audio-end", "audio-move"].includes(kind) && this.options.editable() && this.options.beginEdit();
    const originalValue = kind === "audio-move" ? audioRange.start : audioEdge ? (kind === "audio-start" ? audioRange.start : audioRange.end) : kind === "fade-in" ? audioIndex !== null ? this.options.audioFade(audioIndex, "fadeInDuration") : this.options.fade("fadeInDuration", item) : kind === "fade-out" ? audioIndex !== null ? this.options.audioFade(audioIndex, "fadeOutDuration") : this.options.fade("fadeOutDuration", item) : frame?.time ?? (item ? this.options.duration(item) : 0);
    const previousSelection = new Set(this.selectedFrames);
    if (frame && !this.selectedFrames.has(frame.id)) {
      if (!event.ctrlKey && !event.metaKey) this.selectedFrames.clear();
      this.selectedFrames.add(frame.id);
    }
    const bounds = this.svg.getBoundingClientRect();
    this.pointer = {
      id: event.pointerId, kind, startX: event.clientX, startY: event.clientY, latestX: event.clientX, latestY: event.clientY,
      startScroll: this.scroll.scrollLeft, scale: this.pixelsPerSecond, item, key, frame,
      originalValue, audioIndex, audioSourceOffset: audioRange.sourceOffset ?? 0, audioStart: audioRange.start, audioEnd: audioRange.end, spacePan: this.spaceDown,
      selectSketchOnScrub: kind === "scrub",
      value: originalValue, target: null, insertion: null, moved: false, editable,
      fitting: this.fitting, fittedItemId: this.fittedItemId,
      shift: event.shiftKey, clone: event.altKey, additive: event.ctrlKey || event.metaKey, startContentX: event.clientX - bounds.left, startContentY: event.clientY - bounds.top, selection: previousSelection, frames: this.frameSelection(),
    };
    if (this.spaceDown) this.spaceUsed = true;
    this.syncPanCursor();
    this.scroll.focus({ preventScroll: true });
    this.scroll.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (kind === "scrub") this.scrub(event.clientX);
    if (kind === "resize") { this.hoveredResize = item?.id ?? null; this.render(); }
  }

  private masterFadeActive(): boolean {
    const pointer = this.pointer;
    return this.masterFadeHovered || !!(pointer && !pointer.item && pointer.audioIndex === null && (pointer.kind === "fade-in" || pointer.kind === "fade-out"));
  }

  private syncMasterFadeHover(event?: PointerEvent): void {
    if (event) {
      const bounds = this.svg.getBoundingClientRect();
      const viewport = this.scroll.getBoundingClientRect();
      const height = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-master-fade-height"));
      this.masterFadeHovered = event.clientX >= viewport.left && event.clientX <= viewport.right && event.clientY >= bounds.top && event.clientY <= bounds.top + height;
    }
    this.svg.querySelector(".demo-master-fade-row")?.classList.toggle("is-hovered", this.masterFadeActive());
  }

  private pointerMove(event: PointerEvent): void {
    this.syncMasterFadeHover(event);
    const p = this.pointer;
    if (!p) {
      this.container.classList.toggle("demo-keyframe-hover", !!this.keyframeAt(event));
      const edge = (event.target as Element).closest<SVGRectElement>(".demo-clip-resize");
      const id = edge ? this.options.items()[Number(edge.dataset.index)]?.id ?? null : null;
      if (id !== this.hoveredResize) { this.hoveredResize = id; this.render(); }
      return;
    }
    if (event.pointerId !== p.id) return;
    p.shift = event.shiftKey;
    p.clone = event.altKey;
    p.latestX = event.clientX;
    p.latestY = event.clientY;
    p.moved ||= Math.hypot(event.clientX - p.startX, event.clientY - p.startY) > 3;
    if (event.pointerType === "touch" && ["clip", "select", "pan"].includes(p.kind) && p.moved) {
      p.kind = "pan";
      this.scroll.scrollLeft = p.startScroll + p.startX - event.clientX;
      if (this.container.parentElement) this.container.parentElement.scrollTop = this.touchScrollTop + p.startY - event.clientY;
      return;
    }
    if (p.kind === "scrub") { this.scrub(event.clientX); return; }
    if (p.kind === "pan" || (p.kind === "clip" && !p.editable)) {
      if (p.moved) this.scroll.scrollLeft = p.startScroll + p.startX - event.clientX;
      return;
    }
    if (!p.moved || !p.editable) return;
    if (p.kind === "resize") { this.fitting = false; this.fittedItemId = null; }
    this.updateDrag();
    this.render();
    this.startAutoPan();
  }

  keyframeAtTime(index: number, key: string, time: number): string | undefined {
    const point = new DOMPoint(time * this.pixelsPerSecond, 0).matrixTransform(this.svg.getScreenCTM()!);
    for (const marker of this.svg.querySelectorAll<SVGGElement>(".demo-keyframe")) {
      if (Number(marker.dataset.index) !== index || marker.dataset.uniform !== key) continue;
      const hit = marker.querySelector(".demo-keyframe-hit")?.getBoundingClientRect();
      if (hit && point.x >= hit.left && point.x <= hit.right) return marker.dataset.keyframeId;
    }
  }

  private keyframeAt(event: PointerEvent): SVGGElement | null {
    for (const element of document.elementsFromPoint(event.clientX, event.clientY)) {
      const marker = element.closest<SVGGElement>(".demo-keyframe");
      if (marker && this.svg.contains(marker)) return marker;
    }
    return null;
  }

  private updateDrag(): void {
    const p = this.pointer;
    if (!p) return;
    const delta = (p.latestX - p.startX + this.scroll.scrollLeft - p.startScroll) / p.scale;
    if (p.kind === "audio-move") {
      p.value = Math.max(0, Math.min(Math.max(0, this.total - 0.25), Math.round((p.originalValue + delta) * 1000) / 1000));
      return;
    }
    if (p.kind === "audio-start" || p.kind === "audio-end") {
      const time = Math.round((p.originalValue + delta) * 1000) / 1000;
      p.value = p.kind === "audio-start" ? Math.max(Math.max(0, p.audioStart - p.audioSourceOffset), Math.min(p.audioEnd - 0.25, time)) : Math.max(p.audioStart + 0.25, Math.min(this.total, time));
      return;
    }
    if (p.kind === "fade-in" || p.kind === "fade-out") {
      p.value = Math.max(0, Math.min(p.audioIndex !== null ? p.audioEnd - p.audioStart : p.item ? this.options.duration(p.item) : this.total, Math.round((p.originalValue + delta * (p.kind === "fade-out" ? -1 : 1)) * 60) / 60));
      return;
    }
    if (p.kind === "select") {
      const box = this.selectionBox(p);
      this.selectedFrames = p.additive ? new Set(p.selection) : new Set();
      const bounds = this.svg.getBoundingClientRect();
      for (const marker of this.svg.querySelectorAll<SVGGElement>(".demo-keyframe")) {
        const diamond = marker.querySelector(".demo-keyframe-diamond")!.getBoundingClientRect();
        const x = diamond.left + diamond.width / 2 - bounds.left;
        const y = diamond.top + diamond.height / 2 - bounds.top;
        if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) this.selectedFrames.add(marker.dataset.keyframeId!);
      }
      return;
    }
    if (!p.item) return;
    if (p.kind === "keyframe") {
      let next = Math.round((p.originalValue + delta) * 60) / 60;
      if (p.shift) {
        const offset = this.options.items().slice(0, this.options.items().findIndex(item => item.id === p.item!.id)).reduce((sum, item) => sum + this.options.duration(item), 0);
        const cursorTime = (p.latestX - this.svg.getBoundingClientRect().left) / p.scale - offset;
        const candidates = Object.values(p.item.keyframes ?? {}).flat().filter(frame => !this.selectedFrames.has(frame.id));
        const nearest = candidates.sort((a, b) => Math.abs(a.time - cursorTime) - Math.abs(b.time - cursorTime))[0];
        const distance = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-keyframe-hit-width")) / 2;
        if (nearest && Math.abs(nearest.time - cursorTime) * p.scale <= distance) next = nearest.time;
      }
      const minimum = Math.max(...p.frames.map(frame => -frame.time));
      const maximum = Math.min(...p.frames.map(frame => {
        const item = this.options.items().find(item => item.id === frame.itemId)!;
        return Math.max(this.options.duration(item), frame.time) - frame.time;
      }));
      p.value = p.originalValue + Math.max(minimum, Math.min(maximum, next - p.originalValue));
      const offset = this.options.items().slice(0, this.options.items().indexOf(p.item)).reduce((sum, item) => sum + this.options.duration(item), 0);
      this.options.seek(offset + p.value);
    }
    if (p.kind === "resize") p.value = Math.max(0.25, Math.round((p.originalValue + delta) * 60) / 60);
    if (p.kind === "clip") {
      const x = (p.latestX - this.svg.getBoundingClientRect().left) / p.scale;
      const y = p.latestY - this.svg.getBoundingClientRect().top;
      let offset = 0;
      p.target = null;
      p.insertion = null;
      if (y < this.heading.getBoundingClientRect().top - this.svg.getBoundingClientRect().top || y > this.heading.getBoundingClientRect().bottom - this.svg.getBoundingClientRect().top) return;
      if (p.shift && x < 0) return;
      const items = this.options.items();
      for (const [index, item] of items.entries()) {
        const duration = this.options.duration(item);
        if (x < offset + duration) {
          p.target = item.id === p.item.id ? null : item;
          p.insertion = index + (x >= offset + duration / 2 ? 1 : 0);
          return;
        }
        offset += duration;
      }
      p.insertion = items.length;
    }
  }

  private startAutoPan(): void {
    if (this.dragFrame) return;
    const step = () => {
      this.dragFrame = 0;
      const p = this.pointer;
      if (!p?.moved || !p.editable) return;
      const bounds = this.scroll.getBoundingClientRect();
      const direction = p.latestX < bounds.left + 24 ? -1 : p.latestX > bounds.right - 24 ? 1 : 0;
      if (!direction) return;
      const before = this.scroll.scrollLeft;
      this.scroll.scrollLeft += direction * 12;
      if (this.scroll.scrollLeft === before) return;
      this.updateDrag();
      this.render();
      this.dragFrame = requestAnimationFrame(step);
    };
    this.dragFrame = requestAnimationFrame(step);
  }

  selectedKeyframes(): FrameSelection[] {
    return this.frameSelection();
  }

  restoreKeyframeSelection(ids: string[]): void {
    const existing = new Set(this.options.items().flatMap(item => Object.values(item.keyframes ?? {}).flat().map(frame => frame.id)));
    this.selectedFrames = new Set(ids.filter(id => existing.has(id)));
    this.lastPrimary = this.options.selectedKeyframe();
    this.render();
  }

  private frameSelection(): FrameSelection[] {
    return this.options.items().flatMap(item => Object.entries(item.keyframes ?? {}).flatMap(([key, frames]) => frames.filter(frame => this.selectedFrames.has(frame.id)).map(frame => ({ itemId: item.id, key, id: frame.id, time: frame.time }))));
  }

  private selectionBox(p: DemoPointer) {
    const bounds = this.svg.getBoundingClientRect();
    const x = p.latestX - bounds.left;
    const y = p.latestY - bounds.top;
    return { x: Math.min(p.startContentX, x), y: Math.min(p.startContentY, y), width: Math.abs(x - p.startContentX), height: Math.abs(y - p.startContentY) };
  }

  deleteSelection(): boolean {
    if (!this.options.editable() || !this.selectedFrames.size) return false;
    this.options.removeKeyframes(new Set(this.selectedFrames));
    this.selectedFrames.clear();
    this.render();
    return true;
  }

  selectAll(track?: { itemId: string; key: string }): void {
    if (!this.options.selectable()) return;
    this.selectedFrames = new Set(this.options.items().flatMap(item => Object.entries(item.keyframes ?? {}).filter(([key]) => !track || item.id === track.itemId && key === track.key).flatMap(([, frames]) => frames.filter(frame => frame.time <= this.options.duration(item)).map(frame => frame.id))));
    this.options.selectKeyframes(this.frameSelection());
    this.render();
  }

  clearSelection(notify = true): void {
    this.selectedFrames.clear();
    if (notify) this.options.selectKeyframes([]);
    this.render();
  }

  private navigateWheel(event: WheelEvent): void {
    if (event.ctrlKey || event.metaKey) { this.zoomWheel(event); return; }
    const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
    if (horizontal) {
      event.preventDefault();
      event.stopPropagation();
      const delta = event.deltaX || event.deltaY;
      this.scroll.scrollLeft += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.scroll.clientWidth : 1);
    } else this.zoomWheel(event);
  }

  zoomWheel(event: WheelEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (this.pointer || this.gestureScale !== null || this.total <= 0 || event.deltaY === 0) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.scroll.clientHeight : 1);
    const x = Math.max(0, Math.min(this.scroll.clientWidth, event.clientX - this.scroll.getBoundingClientRect().left));
    this.zoomAt(Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.003), x);
  }

  zoomAt(factor: number, x = this.scroll.clientWidth / 2): void {
    const time = (this.scroll.scrollLeft + x) / this.pixelsPerSecond;
    this.zoom(Math.max(0.1, Math.min(10000, this.pixelsPerSecond * factor)));
    this.scroll.scrollLeft = Math.max(0, time * this.pixelsPerSecond - x);
    this.rulerScroll.scrollLeft = this.scroll.scrollLeft;
    this.horizontalScroll.scrollLeft = this.scroll.scrollLeft;
    this.refreshWaveforms();
    this.container.dispatchEvent(new Event("demo-view-change"));
  }

  zoomToPlayhead(scale: number): void {
    const position = this.currentTime * this.pixelsPerSecond - this.scroll.scrollLeft;
    const anchor = position >= 0 && position <= this.scroll.clientWidth ? position : this.scroll.clientWidth / 2;
    this.zoom(scale);
    this.scroll.scrollLeft = Math.max(0, this.currentTime * this.pixelsPerSecond - anchor);
    this.rulerScroll.scrollLeft = this.scroll.scrollLeft;
    this.horizontalScroll.scrollLeft = this.scroll.scrollLeft;
  }

  private pointerUp(event: PointerEvent): void {
    const p = this.pointer;
    if (!p || p.id !== event.pointerId) return;
    p.shift = event.shiftKey;
    p.clone = event.altKey;
    p.latestX = event.clientX;
    p.latestY = event.clientY;
    p.moved ||= Math.hypot(event.clientX - p.startX, event.clientY - p.startY) > 3;
    if (p.moved && (p.kind === "pan" || (p.kind === "clip" && !p.editable))) this.scroll.scrollLeft = p.startScroll + p.startX - event.clientX;
    else if (p.moved && p.editable) this.updateDrag();
    if (p.kind === "scrub") { p.shift = event.shiftKey; this.scrub(event.clientX); }
    cancelAnimationFrame(this.dragFrame);
    this.dragFrame = 0;
    this.pointer = null;
    this.syncMasterFadeHover(event);
    if (this.scroll.hasPointerCapture(event.pointerId)) this.scroll.releasePointerCapture(event.pointerId);
    this.hoveredResize = null;
    this.render();
    const previousClick = this.lastLaneClick;
    this.lastLaneClick = null;
    if (p.kind === "select" && !p.moved && p.editable && p.item && p.key && !p.additive) {
      const now = performance.now();
      if (previousClick?.itemId === p.item.id && previousClick.key === p.key && now - previousClick.at < 450 && Math.hypot(previousClick.x - event.clientX, previousClick.y - event.clientY) <= 5) {
        event.preventDefault();
        const offset = this.options.items().slice(0, this.options.items().indexOf(p.item)).reduce((sum, clip) => sum + this.options.duration(clip), 0);
        const time = Math.max(0, Math.min(this.options.duration(p.item), Math.round((this.timeAt(event.clientX, p.shift) - offset) * 1000) / 1000));
        this.options.addKeyframe(p.item, p.key, time);
        return;
      }
      this.lastLaneClick = { itemId: p.item.id, key: p.key, x: event.clientX, y: event.clientY, at: now };
    }
    if ((p.kind === "audio-start" || p.kind === "audio-end" || p.kind === "audio-move") && p.audioIndex !== null) {
      if (p.moved && p.editable) {
        const start = p.kind === "audio-start" || p.kind === "audio-move" ? p.value : p.audioStart;
        const end = p.kind === "audio-move" ? start + p.audioEnd - p.audioStart : p.kind === "audio-end" ? p.value : p.audioEnd;
        this.options.resizeAudio(p.audioIndex, start, p.kind === "audio-move" ? null : end - start, p.kind === "audio-start" ? Math.max(0, p.audioSourceOffset + start - p.audioStart) : p.audioSourceOffset);
      }
    } else if (p.kind === "select") {
      if (!p.moved) this.selectedFrames = p.additive ? new Set(p.selection) : new Set();
      this.options.selectKeyframes(this.frameSelection());
      this.render();
    } else if (p.kind === "keyframe" && p.item && p.key && p.frame) {
      if (p.moved && p.editable) {
        const ids = this.options.moveKeyframes(p.frames, p.value - p.originalValue, p.clone);
        if (ids.length) this.selectedFrames = new Set(ids);
        this.render();
      }
      else {
        if (!p.moved && p.additive && p.selection.has(p.frame.id)) this.selectedFrames.delete(p.frame.id);
        if (this.selectedFrames.size > 1 || !this.selectedFrames.has(p.frame.id)) this.options.selectKeyframes(this.frameSelection());
        else this.options.selectKeyframe(p.item, p.key, p.frame);
      }
    } else if ((p.kind === "fade-in" || p.kind === "fade-out") && p.moved && p.editable) {
      const field = p.kind === "fade-in" ? "fadeInDuration" : "fadeOutDuration";
      if (p.audioIndex !== null) this.options.changeAudioFade(p.audioIndex, field, p.value);
      else this.options.changeFade(field, p.value, p.item);
    }
    else if (p.kind === "resize" && p.item && p.moved && p.editable) this.options.resizeSketch(p.item, p.value, p.shift);
    else if (p.kind === "clip" && p.item && p.moved && p.editable) {
      if (p.shift && p.target) this.options.swapSketches(p.item, p.target);
      else if (!p.shift && p.insertion !== null) this.options.moveSketch(p.item, p.insertion);
    } else if (!p.moved && p.item) this.options.selectSketch(p.item, p.kind === "clip" ? { range: p.shift, additive: p.additive } : undefined);
  }

  private cancelPointer(): void {
    const p = this.pointer;
    if (!p) return;
    this.pointer = null;
    cancelAnimationFrame(this.dragFrame);
    this.dragFrame = 0;
    this.selectedFrames = new Set(p.selection);
    this.fitting = p.fitting;
    this.fittedItemId = p.fittedItemId;
    this.hoveredResize = null;
    if (this.scroll.hasPointerCapture(p.id)) this.scroll.releasePointerCapture(p.id);
    this.render();
    if (p.kind === "keyframe" && p.moved && p.editable) this.options.seek(this.currentTime);
  }

  private audioRange(index: number) {
    const range = this.options.audioRange(index, this.total);
    const p = this.pointer;
    if (p?.audioIndex !== index || !p.moved || !p.editable) return range;
    const start = p.kind === "audio-start" || p.kind === "audio-move" ? p.value : range.start;
    const end = p.kind === "audio-move" ? Math.min(this.total, start + p.audioEnd - p.audioStart) : p.kind === "audio-end" ? p.value : range.end;
    return { start, end, duration: Math.max(0, end - start), sourceOffset: p.kind === "audio-start" ? Math.max(0, p.audioSourceOffset + start - p.audioStart) : range.sourceOffset ?? 0 };
  }

  private clipDuration(item: DemoItem): number {
    const p = this.pointer;
    return p?.kind === "resize" && p.item?.id === item.id && p.moved && p.editable ? p.value : this.options.duration(item);
  }

  private scrub(x: number): void {
    this.options.seek(this.timeAt(x, this.pointer?.shift ?? false), this.pointer?.selectSketchOnScrub ?? false);
  }

  private timeAt(x: number, snap: boolean): number {
    const time = (x - this.svg.getBoundingClientRect().left) / this.pixelsPerSecond;
    if (!snap) return time;
    let closest = time;
    let distance = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-playhead-snap-distance"));
    let edge = 0;
    for (const duration of [0, ...this.options.items().map(item => this.options.duration(item))]) {
      edge += duration;
      const pixels = Math.abs(edge - time) * this.pixelsPerSecond;
      if (pixels <= distance) { closest = edge; distance = pixels; }
    }
    let offset = 0;
    for (const item of this.options.items()) {
      const duration = this.options.duration(item);
      for (const frames of Object.values(item.keyframes ?? {})) {
        for (const frame of frames) {
          if (frame.time < 0 || frame.time > duration) continue;
          const position = offset + frame.time;
          const pixels = Math.abs(position - time) * this.pixelsPerSecond;
          if (pixels <= distance) { closest = position; distance = pixels; }
        }
      }
      offset += duration;
    }
    return closest;
  }

  get interacting(): boolean { return this.pointer !== null; }

  get draggingKeyframes(): boolean { return this.pointer?.kind === "keyframe" && this.pointer.moved; }

  previewItem(item: DemoItem | undefined): DemoItem | undefined {
    const p = this.pointer;
    if (!item || p?.kind !== "keyframe" || !p.moved || !p.editable || !item.keyframes) return item;
    const selected = p.frames.filter(frame => frame.itemId === item.id);
    if (!selected.length) return item;
    const delta = p.value - p.originalValue;
    const keyframes = { ...item.keyframes };
    for (const key of new Set(selected.map(frame => frame.key))) {
      const frames = item.keyframes[key] ?? [];
      const selection = selected.filter(frame => frame.key === key);
      const moved = selection.flatMap(frame => {
        const source = frames.find(candidate => candidate.id === frame.id);
        return source ? [{ ...source, time: frame.time + delta }] : [];
      });
      keyframes[key] = [
        ...frames.filter(frame => (p.clone || !selection.some(selected => selected.id === frame.id)) && !moved.some(target => Math.abs(target.time - frame.time) < 0.0005)),
        ...moved,
      ].sort((a, b) => a.time - b.time);
    }
    return { ...item, keyframes };
  }

  viewState() {
    return { labelWidth: this.labelWidth, scale: this.pixelsPerSecond, fitting: this.fitting, fittedItemId: this.fittedItemId, scrollLeft: this.scroll.scrollLeft, scrollTop: this.container.parentElement?.scrollTop ?? 0, keyframes: [...this.selectedFrames] };
  }

  restoreView(state: ReturnType<DemoTimeline["viewState"]>): void {
    if (typeof state.labelWidth === "number" && Number.isFinite(state.labelWidth)) this.resizeTrackLabels(state.labelWidth);
    if (Number.isFinite(state.scale) && state.scale > 0) this.pixelsPerSecond = Math.min(10000, state.scale);
    this.fitting = state.fitting === true;
    this.fittedItemId = typeof state.fittedItemId === "string" ? state.fittedItemId : null;
    this.selectedFrames = new Set(Array.isArray(state.keyframes) ? state.keyframes.filter(id => typeof id === "string") : []);
    this.lastPrimary = this.options.selectedKeyframe();
    this.render();
    if (Number.isFinite(state.scrollLeft)) this.scroll.scrollLeft = Math.max(0, state.scrollLeft);
    if (Number.isFinite(state.scrollTop) && this.container.parentElement) this.container.parentElement.scrollTop = Math.max(0, state.scrollTop);
    this.rulerScroll.scrollLeft = this.scroll.scrollLeft;
    this.horizontalScroll.scrollLeft = this.scroll.scrollLeft;
  }

  fit(): void { this.fitting = true; this.fittedItemId = null; this.scroll.scrollLeft = 0; this.render(); }
  fitIfOverflow(): void {
    const total = Math.max(DEMO_MIN_DURATION, this.options.items().reduce((sum, item) => sum + this.options.duration(item), 0));
    const addWidth = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-add-sketch-width"));
    if (total * this.pixelsPerSecond > (this.scroll.clientWidth - addWidth - 1) * 0.97) this.fit();
  }
  fitSketch(index: number): void {
    const item = this.options.items()[index];
    if (!item) return;
    this.fitting = false;
    this.fittedItemId = item.id;
    this.render();
  }
  zoom(scale: number): void { this.fitting = false; this.fittedItemId = null; this.pixelsPerSecond = scale; this.render(); }
  destroy(): void { window.removeEventListener("pointerup", this.releasePointer, true); this.disposed = true; this.observer.disconnect(); cancelAnimationFrame(this.resizeFrame); cancelAnimationFrame(this.dragFrame); cancelAnimationFrame(this.waveformFrame); window.removeEventListener("keydown", this.cancelKey, true); window.removeEventListener("keyup", this.modifierKey, true); window.removeEventListener("blur", this.resetSpacePan); }

  refreshWaveforms(): void {
    if (this.disposed || this.waveformFrame) return;
    this.waveformFrame = requestAnimationFrame(() => { this.waveformFrame = 0; this.paintWaveforms(); });
  }

  refreshAudioStatus(): void {
    const labels = { error: "Audio unavailable", loading: "Loading...", waveform: "Generating Waveform...", "": "" };
    for (const label of this.svg.querySelectorAll<HTMLElement>(".demo-audio-load-state")) {
      const state = this.options.audioStatus(Number(label.dataset.audioIndex));
      if (label.dataset.state === state) continue;
      label.dataset.state = state;
      label.textContent = labels[state];
      label.hidden = !state;
    }
  }

  private paintWaveforms(): void {
    this.refreshAudioStatus();
    const left = this.scroll.scrollLeft;
    const right = Math.min(this.total * this.pixelsPerSecond, left + this.scroll.clientWidth);
    for (const row of this.svg.querySelectorAll<SVGGElement>(".demo-audio-row")) {
      const index = Number(row.dataset.audioIndex);
      const waveform = this.options.audioWaveform(index);
      const rect = row.querySelector("rect")!;
      const path = row.querySelector("path")!;
      const add = row.querySelector("foreignObject:not(.demo-muted-label)");
      if (add) {
        const start = Math.max(left, Number(rect.getAttribute("x")));
        const end = Math.min(left + this.scroll.clientWidth, Number(rect.getAttribute("x")) + Number(rect.getAttribute("width")));
        add.setAttribute("x", String(start));
        add.setAttribute("width", String(Math.max(0, end - start)));
      }
      const range = this.audioRange(index);
      const visibleStart = Math.max(left, range.start * this.pixelsPerSecond);
      const visibleEnd = Math.min(right, range.end * this.pixelsPerSecond);
      const offset = range.start - (range.sourceOffset ?? 0);
      const loop = this.options.audioLoop(index);
      this.options.requestAudioWaveform(index, Math.max(0, visibleStart / this.pixelsPerSecond - offset), visibleEnd / this.pixelsPerSecond - offset, loop);
      this.paintWaveform(path, rect, waveform, visibleStart, visibleEnd, loop, offset);
      this.positionMutedLabel(row.querySelector<SVGForeignObjectElement>("foreignObject.demo-muted-label"), visibleStart, visibleEnd);
    }
    for (const { row, rect, path, mutedLabel } of this.sketchWaveforms) {
      const x = Number(rect.getAttribute("x"));
      const start = Math.max(left, x);
      const end = Math.min(right, x + Number(rect.getAttribute("width")));
      row.request((start - x) / this.pixelsPerSecond, (end - x) / this.pixelsPerSecond);
      this.paintWaveform(path, rect, row.waveform(), start, end, row.loop, x / this.pixelsPerSecond);
      this.positionMutedLabel(mutedLabel, start, end);
    }
  }

  private positionMutedLabel(label: SVGForeignObjectElement | null | undefined, start: number, end: number): void {
    if (!label) return;
    label.setAttribute("x", String(start));
    label.setAttribute("width", String(Math.max(0, end - start)));
  }

  private showMutedLabel(row: SVGGElement, y: number, height: number): SVGForeignObjectElement {
    const overlay = this.element("foreignObject", { class: "demo-muted-label", y, height }, row);
    const label = document.createElement("div");
    label.className = "demo-track-add-content";
    label.textContent = "Muted";
    overlay.append(label);
    return overlay;
  }

  private paintWaveform(path: SVGPathElement, rect: SVGRectElement, waveform: DemoWaveform | ChunkedDemoWaveform | null, start: number, end: number, loop: boolean, offset: number): void {
    const data = waveform && end > start ? demoWaveformPath(waveform, start, end, this.pixelsPerSecond, Number(rect.getAttribute("y")), Number(rect.getAttribute("height")), loop, offset) : "";
    if (path.getAttribute("d") !== data) path.setAttribute("d", data);
  }

  update(time: number): void {
    this.currentTime = Math.max(0, Math.min(this.total, time));
    const x = this.currentTime * this.pixelsPerSecond;
    this.playhead?.setAttribute("x1", String(x));
    this.playhead?.setAttribute("x2", String(x));
    this.playheadHit?.setAttribute("x1", String(x));
    this.playheadHit?.setAttribute("x2", String(x));
    this.rulerPlayhead?.setAttribute("x1", String(x));
    this.rulerPlayhead?.setAttribute("x2", String(x));
    this.tip?.setAttribute("transform", `translate(${x} 0)`);
    this.ruler?.setAttribute("aria-valuenow", this.currentTime.toFixed(3));
    if (this.options.playing() && (x < this.scroll.scrollLeft || x > this.scroll.scrollLeft + this.scroll.clientWidth)) this.scroll.scrollLeft = Math.max(0, x - this.scroll.clientWidth / 3);
    this.rulerScroll.scrollLeft = this.scroll.scrollLeft;
  }

  private element<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent: SVGElement = this.svg): SVGElementTagNameMap[K] {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    parent.append(node);
    return node;
  }

  render(): void {
    if (!this.scroll.clientWidth) return;
    this.syncPanCursor();
    const items = this.options.items();
    const primary = this.options.selectedKeyframe();
    if (primary !== this.lastPrimary) {
      if (primary && !this.selectedFrames.has(primary)) this.selectedFrames = new Set([primary]);
      else if (!primary && this.lastPrimary) this.selectedFrames.clear();
      this.lastPrimary = primary;
    }
    const existing = new Set(items.flatMap(item => Object.values(item.keyframes ?? {}).flat().map(frame => frame.id)));
    for (const id of this.selectedFrames) if (!existing.has(id)) this.selectedFrames.delete(id);
    this.total = Math.max(DEMO_MIN_DURATION, items.reduce((sum, item) => sum + this.clipDuration(item), 0));
    const dragging = !!this.pointer?.moved;
    this.scroll.classList.toggle("demo-dragging", dragging);
    this.scroll.classList.toggle("demo-editable", this.options.editable());
    const fittedIndex = this.fittedItemId ? items.findIndex(item => item.id === this.fittedItemId) : -1;
    this.actions.hidden = ![this.toolbar, ...this.audioToolbars].some(toolbar => [...toolbar.children].some(child => !child.hasAttribute("hidden")));
    const addWidth = this.options.editable() || !this.options.selectable() ? parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-add-sketch-width")) : 0;
    if (this.fittedItemId && fittedIndex < 0) { this.fittedItemId = null; this.fitting = true; }
    if (!this.pointer && fittedIndex >= 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - 1) / this.options.duration(items[fittedIndex]));
    if (!this.pointer && this.fitting && this.total > 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - addWidth - 1) * 0.97 / this.total);
    if (this.total > 0) this.pixelsPerSecond = Math.max(this.pixelsPerSecond, this.scroll.clientWidth / (this.total * 1.5));
    const width = Math.max(this.scroll.clientWidth, this.total * this.pixelsPerSecond + addWidth, 1);
    const clipRows = items.map(item => Object.entries(item.keyframes ?? {}).filter(([, frames]) => frames.length).map(([key]) => key).sort());
    const audioRows = items.map(item => this.options.sketchAudioRows(item));
    const rowCount = Math.max(0, ...clipRows.map((rows, index) => rows.length + audioRows[index].length));
    const focusedMute = document.activeElement?.closest(".demo-track-mute");
    const focusedSketchRow = focusedMute ? [...this.keyframeLabels.children].indexOf(focusedMute.parentElement!.parentElement!) : -1;
    this.keyframeLabels.replaceChildren();
    this.keyframeActions.replaceChildren();
    const labelItem = items.findIndex(item => item.id === this.options.sketchAudioLabelItem());
    for (let row = 0; row < rowCount; row++) {
      const label = document.createElement("div");
      label.className = "demo-keyframe-label";
      const audio = labelItem >= 0 ? audioRows[labelItem][row - clipRows[labelItem].length] : undefined;
      if (audio) this.setTrackLabel(label, "Sketch Audio", {
        muted: audio.muted, disabled: !this.options.editable(), name: audio.name, toggle: audio.toggleMute,
      });
      this.keyframeLabels.append(label);
      const spacer = document.createElement("div");
      spacer.className = "demo-keyframe-label";
      this.keyframeActions.append(spacer);
    }
    if (focusedSketchRow >= 0) this.keyframeLabels.children[focusedSketchRow]?.querySelector("button")?.focus();
    for (const [index, label] of [...this.audioLabel.children].entries()) {
      const name = index === 0 ? "Audio" : `Audio ${index + 1}`;
      const focused = !!focusedMute && label.contains(focusedMute);
      this.setTrackLabel(label as HTMLElement, name, {
        muted: this.options.audioMuted(index),
        disabled: !this.options.editable() || !this.options.audioClip(index),
        name,
        toggle: () => this.options.toggleAudioMute(index),
      });
      if (focused) label.querySelector("button")?.focus();
    }
    const masterFadeHeight = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-master-fade-height"));
    const rowHeight = this.fadeLabel.getBoundingClientRect().height;
    const clipTop = masterFadeHeight + Math.ceil(parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-fade-handle-radius")) + parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-drop-outline-width")));
    const height = Math.max(clipTop, masterFadeHeight + this.heading.getBoundingClientRect().height);
    const clipBottom = height;
    const audioTop = clipBottom + rowCount * rowHeight;
    const audioHeight = this.audioLabel.firstElementChild!.getBoundingClientRect().height;
    const totalHeight = audioTop + DEMO_AUDIO_TRACK_COUNT * audioHeight;
    this.sketchWaveforms.length = 0;
    this.svg.replaceChildren();
    this.rulerSvg.replaceChildren();
    this.header.style.setProperty("--demo-track-actions-width", `${this.actions.getBoundingClientRect().width}px`);
    this.footer.style.setProperty("--demo-track-actions-width", `${this.actions.getBoundingClientRect().width}px`);
    this.horizontalSpacer.setAttribute("width", String(width));
    this.horizontalScroll.scrollLeft = this.scroll.scrollLeft;
    this.svg.dataset.pixelsPerSecond = String(this.pixelsPerSecond);
    this.svg.setAttribute("width", String(width));
    this.svg.setAttribute("height", String(totalHeight));
    const backgroundDefs = this.element("defs", {});
    const stripeSize = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-empty-stripe-size"));
    const pattern = this.element("pattern", { id: "demo-empty-track-pattern", patternUnits: "userSpaceOnUse", width: stripeSize, height: stripeSize, patternTransform: "rotate(45)" }, backgroundDefs);
    this.element("rect", { width: stripeSize, height: stripeSize, fill: "var(--demo-empty-stripe-background)" }, pattern);
    this.element("line", { x1: 0, y1: 0, x2: 0, y2: stripeSize, stroke: "var(--demo-empty-stripe-color)", opacity: "var(--demo-empty-stripe-opacity)" }, pattern);
    const selectedInset = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-selected-outline-width")) / 2;
    const selectionOverlay = (x: number, y: number, width: number, height: number, parent: SVGElement) => this.element("rect", { x: x + selectedInset, y: y + selectedInset, width: Math.max(0, width - selectedInset * 2), height: Math.max(0, height - selectedInset * 2), class: "demo-selected-clip-overlay" }, parent);
    this.element("rect", { x: 0, y: 0, width, height: totalHeight, fill: "var(--panel-color)", "pointer-events": "none" });
    const demoEnd = this.total * this.pixelsPerSecond;
    this.element("rect", { x: demoEnd, y: 0, width: Math.max(0, width - demoEnd), height: totalHeight, fill: "url(#demo-empty-track-pattern)", "pointer-events": "none" });
    if (rowCount) this.element("rect", { x: 0, y: clipBottom, width, height: rowCount * rowHeight, fill: "transparent", class: "demo-keyframes-row" });
    for (const y of [0, masterFadeHeight, clipBottom, ...Array.from({ length: rowCount }, (_, row) => clipBottom + (row + 1) * rowHeight), ...Array.from({ length: DEMO_AUDIO_TRACK_COUNT }, (_, row) => audioTop + (row + 1) * audioHeight)]) {
      this.element("line", { x1: 0, x2: width, y1: y, y2: y, stroke: "var(--border-color)", "pointer-events": "none" });
    }
    this.rulerSvg.setAttribute("width", String(width));
    this.rulerSvg.setAttribute("height", "28");
    this.ruler = this.element("g", { class: "demo-timeline-ruler", role: "slider", tabindex: 0, "aria-label": "Scrub demo", "aria-valuemin": 0, "aria-valuemax": this.total, "aria-valuenow": this.currentTime }, this.rulerSvg);
    this.element("rect", { x: 0, y: 0, width, height: 28, fill: "var(--panel-color)" }, this.ruler);
    const rulerDefs = this.element("defs", {}, this.rulerSvg);
    const rulerPattern = pattern.cloneNode(true) as SVGPatternElement;
    rulerPattern.id = "demo-empty-ruler-pattern";
    rulerDefs.append(rulerPattern);
    this.element("rect", { x: demoEnd, y: 0, width: Math.max(0, width - demoEnd), height: 28, fill: "url(#demo-empty-ruler-pattern)", "pointer-events": "none" }, this.ruler);
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(0.1, 70 / this.pixelsPerSecond))));
    const interval = step * (70 / this.pixelsPerSecond / step > 5 ? 10 : 70 / this.pixelsPerSecond / step > 2 ? 5 : 2);
    for (let tick = 0; tick <= Math.max(this.total, width / this.pixelsPerSecond); tick += interval) {
      const x = tick * this.pixelsPerSecond;
      this.element("line", { x1: x, x2: x, y1: 16, y2: 28, stroke: "var(--border-color)" }, this.ruler);
      this.element("text", { x: x + 4, y: 12, class: "tl-ruler-label", fill: "var(--muted-color)" }, this.ruler).textContent = `${Number(tick.toFixed(3))}s`;
    }
    const masterDuration = this.total;
    const masterEnd = masterDuration * this.pixelsPerSecond;
    const masterFade = this.element("g", { class: `demo-master-fade-row${this.masterFadeActive() ? " is-hovered" : ""}` });
    this.element("rect", { x: 0, y: 0, width: masterEnd, height: masterFadeHeight, fill: "transparent" }, masterFade);
    const masterPointer = this.pointer;
    const masterPattern = this.element("pattern", { id: "demo-master-fade-pattern", patternUnits: "userSpaceOnUse", width: stripeSize, height: stripeSize, patternTransform: "rotate(45)" }, backgroundDefs);
    this.element("line", { x1: 0, y1: 0, x2: 0, y2: stripeSize, class: "demo-master-fade-stripe" }, masterPattern);
    const masterValue = (field: "fadeInDuration" | "fadeOutDuration") => {
      const kind = field === "fadeInDuration" ? "fade-in" : "fade-out";
      const value = masterPointer && !masterPointer.item && masterPointer.audioIndex === null && masterPointer.kind === kind ? masterPointer.value : this.options.fade(field);
      return Math.max(0, Math.min(masterDuration, value));
    };
    const middleStart = masterValue("fadeInDuration") * this.pixelsPerSecond;
    const middleEnd = (masterDuration - masterValue("fadeOutDuration")) * this.pixelsPerSecond;
    this.element("rect", { x: middleStart, y: 0, width: Math.max(0, middleEnd - middleStart), height: masterFadeHeight, fill: "url(#demo-master-fade-pattern)", "pointer-events": "none" }, masterFade);
    renderClipFades(masterFade, {
      id: "master", x: 0, top: 0, bottom: masterFadeHeight,
      curve: "linear", handlePosition: "center", handleLine: true,
      patternFill: "url(#demo-master-fade-pattern)",
      hitPadding: parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-master-fade-hit-padding")),
      width: masterEnd, duration: masterDuration, pixelsPerSecond: this.pixelsPerSecond,
      radius: parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-fade-handle-radius")),
      editable: this.options.editable() && masterDuration > 0, attributes: {},
      dragging: masterPointer && !masterPointer.item && masterPointer.audioIndex === null && masterPointer.moved && (masterPointer.kind === "fade-in" || masterPointer.kind === "fade-out") ? { field: masterPointer.kind === "fade-in" ? "fadeInDuration" : "fadeOutDuration", value: masterPointer.value } : undefined,
      read: field => this.options.fade(field),
      change: (field, value) => this.options.changeFade(field, value),
      beginEdit: () => this.options.beginEdit(),
    });
    let offset = 0;
    items.forEach((item, index) => {
      const x = offset * this.pixelsPerSecond;
      const clipDuration = this.clipDuration(item);
      const boxWidth = clipDuration * this.pixelsPerSecond;
      const p = this.pointer;
      const source = dragging && p?.kind === "clip" && p.item?.id === item.id;
      const target = dragging && p?.kind === "clip" && p.shift && p.target?.id === item.id;
      const summary = item.sketchId ? this.options.sketch(item.sketchId) : null;
      const title = summary?.title ?? (item.sketchId ? "Unavailable sketch" : "Assign sketch");
      const group = this.element("g", { class: `demo-clip${this.options.clipSelected(index) ? " active" : ""}${source ? " drag-source" : ""}${target ? " drop-target" : ""}`, "data-demo-start": offset, "data-index": index, role: "button", tabindex: 0, "aria-label": `Slot ${index + 1}: ${title}, ${this.options.duration(item).toFixed(3)} seconds` });
      const defs = this.element("defs", {}, group);
      const clip = this.element("clipPath", { id: `demo-clip-${item.id}` }, defs);
      this.element("rect", { x, y: clipTop, width: Math.max(0, boxWidth - 2), height: height - clipTop }, clip);
      this.element("rect", { x, y: clipTop, width: Math.max(0, boxWidth - 2), height: height - clipTop, rx: 2, class: "demo-clip-box" }, group);
      const inside = this.element("g", { "clip-path": `url(#demo-clip-${item.id})` }, group);
      if (summary) {
        const image = this.element("image", { href: summary.thumbnailUrl, x: x + 1, y: clipTop + 1, width: Math.max(0, boxWidth - 4), height: Math.max(0, height - clipTop - 2), preserveAspectRatio: "xMidYMid slice" }, inside);
        image.addEventListener("error", () => image.remove());
      }
      if (this.options.clipSelected(index)) selectionOverlay(x, clipTop, Math.max(0, boxWidth - 2), height - clipTop, group);
      else if (audioRows[index].some(row => row.selected)) this.element("rect", {
        x, y: clipTop, width: Math.max(0, boxWidth - 2), height: height - clipTop,
        fill: "var(--demo-selected-color)", "fill-opacity": "calc(var(--demo-selected-fill-opacity) / 2)", "pointer-events": "none",
      }, inside);
      if (this.options.editable()) {
        const handleWidth = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-resize-hit-width"));
        const handle = this.element("rect", { x: x + Math.max(0, boxWidth - handleWidth), y: clipTop, width: Math.min(handleWidth, boxWidth), height: height - clipTop, class: "demo-clip-resize", "data-index": index }, group);
        this.element("title", {}, handle).textContent = "Drag to change duration. Existing keyframes are preserved.";
      }
      renderClipFades(group, {
        id: item.id, x, top: clipTop, bottom: height, width: boxWidth, duration: clipDuration,
        pixelsPerSecond: this.pixelsPerSecond,
        radius: parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-fade-handle-radius")),
        editable: this.options.editable() && this.options.clipSelected(index), attributes: { "data-index": index },
        dragging: p?.item?.id === item.id && p.moved && (p.kind === "fade-in" || p.kind === "fade-out") ? { field: p.kind === "fade-in" ? "fadeInDuration" : "fadeOutDuration", value: p.value } : undefined,
        read: field => this.options.fade(field, item),
        change: (field, value) => this.options.changeFade(field, value, item),
        beginEdit: () => this.options.beginEdit(),
      });
      group.ondblclick = () => this.options.assign(item);
      group.onkeydown = event => {
        if (event.key === "Enter") this.options.selectSketch(item);
      };
      const keyframes = this.element("g", { class: `demo-clip-keyframes${this.options.clipSelected(index) ? " active" : ""}`, "data-index": index });
      if (this.options.clipSelected(index)) this.element("rect", { x, y: clipBottom, width: Math.max(0, boxWidth - 2), height: rowCount * rowHeight, fill: "var(--demo-selected-keyframe-background)", "pointer-events": "none" }, keyframes);
      const labelClip = this.element("clipPath", { id: `demo-keyframe-labels-${item.id}` }, defs);
      this.element("rect", { x, y: clipBottom, width: Math.max(0, boxWidth - 2), height: (clipRows[index].length + audioRows[index].length) * rowHeight }, labelClip);
      clipRows[index].forEach((key, row) => {
        const y = clipBottom + row * rowHeight;
        const lane = this.element("g", { class: "demo-keyframes-row", "data-uniform": key }, keyframes);
        this.element("rect", { x, y, width: Math.max(0, boxWidth - 2), height: rowHeight, fill: "var(--panel-color)", stroke: "var(--border-color)" }, lane);
        this.element("text", { x: x + boxWidth / 2, y: y + rowHeight / 2, "text-anchor": "middle", "dominant-baseline": "middle", "clip-path": `url(#demo-keyframe-labels-${item.id})`, class: "demo-uniform-label tl-ruler-label" }, lane).textContent = key.split(" / ").pop() ?? key;
        const frameTime = (frame: DemoKeyframe) => {
          if (p?.kind === "resize" && p.item?.id === item.id && p.moved && p.editable && p.shift) return frame.time * p.value / p.originalValue;
          if (p?.kind === "keyframe" && p.moved && p.editable && p.frames.some(selected => selected.id === frame.id && selected.itemId === item.id)) return frame.time + p.value - p.originalValue;
          return frame.time;
        };
        const entries = Object.entries(item.keyframes ?? {}).filter(([uniform]) => uniform === key).flatMap(([uniform, frames]) => frames.filter(frame => frameTime(frame) <= clipDuration).map(frame => ({ key: uniform, frame })));
        const times = [...new Set(entries.map(entry => frameTime(entry.frame)))].sort((a, b) => a - b);
        for (const [timeIndex, time] of times.entries()) {
          const coincident = entries.filter(entry => frameTime(entry.frame) === time);
          const entry = coincident.find(entry => p?.kind === "keyframe" && p.frame?.id === entry.frame.id) ?? coincident.find(entry => this.options.selectedKeyframe() === entry.frame.id) ?? coincident[0];
          const frame = entry.frame;
          if (p?.clone && p.kind === "keyframe" && p.moved && p.editable && this.selectedFrames.has(frame.id)) {
            const originalX = Math.max(x + 6, Math.min(x + boxWidth - 7, x + frame.time * this.pixelsPerSecond));
            const originalY = y + rowHeight / 2;
            this.element("path", { d: `M ${originalX} ${originalY - 5} L ${originalX + 5} ${originalY} L ${originalX} ${originalY + 5} L ${originalX - 5} ${originalY} Z`, class: "demo-keyframe-diamond" }, lane);
          }
          const markerX = Math.max(x + 6, Math.min(x + boxWidth - 7, x + time * this.pixelsPerSecond));
          const markerY = y + rowHeight / 2;
          const moving = p?.kind === "keyframe" && this.selectedFrames.has(frame.id) && p.moved;
          const marker = this.element("g", {
            class: `demo-keyframe${this.selectedFrames.has(frame.id) || moving ? " active" : ""}`,
            "data-keyframe-id": frame.id, "data-uniform": entry.key, "data-time": time, "data-index": index,
            tabindex: 0, role: "button", "aria-label": coincident.length > 1 ? `${coincident.length} uniform keyframes at ${time.toFixed(3)} seconds` : `${entry.key.split(" / ").pop()} keyframe at ${time.toFixed(3)} seconds`,
            "aria-pressed": String(this.selectedFrames.has(frame.id)),
          }, lane);
          const hitWidth = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-keyframe-hit-width"));
          const previousX = timeIndex > 0 ? Math.max(x + 6, Math.min(x + boxWidth - 7, x + times[timeIndex - 1] * this.pixelsPerSecond)) : x;
          const nextX = timeIndex < times.length - 1 ? Math.max(x + 6, Math.min(x + boxWidth - 7, x + times[timeIndex + 1] * this.pixelsPerSecond)) : x + boxWidth;
          const left = Math.max(x, markerX - hitWidth / 2, timeIndex > 0 ? (previousX + markerX) / 2 : x);
          const right = Math.min(x + boxWidth - 2, markerX + hitWidth / 2, timeIndex < times.length - 1 ? (nextX + markerX) / 2 : x + boxWidth);
          this.element("rect", { x: left, y, width: Math.max(1, right - left), height: rowHeight, class: "demo-keyframe-hit" }, marker);
          this.element("path", { d: `M ${markerX} ${markerY - 5} L ${markerX + 5} ${markerY} L ${markerX} ${markerY + 5} L ${markerX - 5} ${markerY} Z`, class: "demo-keyframe-diamond" }, marker);
          marker.onclick = event => { if (event.detail === 0) { event.stopPropagation(); this.options.selectKeyframe(item, entry.key, frame); } };
          marker.onkeydown = event => {
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); this.options.selectKeyframe(item, entry.key, frame); }
          };
          this.element("title", {}, marker).textContent = coincident.map(entry => `${entry.key}: ${JSON.stringify(entry.frame.value)} (${entry.frame.interpolation})`).join("\n");
        }
      });
      audioRows[index].forEach((row, audioIndex) => {
        const y = clipBottom + (clipRows[index].length + audioIndex) * rowHeight;
        const lane = this.element("g", {
          class: "demo-keyframes-row demo-sketch-audio-row",
          "data-muted": String(row.muted),
          role: "button", tabindex: 0, "aria-label": row.name, "aria-pressed": String(row.selected),
        }, keyframes);
        lane.onclick = () => { if (!this.spaceDown) row.select(); };
        lane.onkeydown = event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          row.select();
        };
        const content = this.element("g", { class: "demo-audio-clip-content" }, lane);
        const rect = this.element("rect", { x, y, width: Math.max(0, boxWidth - 2), height: rowHeight, fill: "var(--panel-color)", stroke: "var(--border-color)" }, content);
        const path = this.element("path", { class: "demo-audio-waveform", "aria-hidden": "true" }, content);
        if (row.selected) this.element("rect", {
          x, y, width: Math.max(0, boxWidth - 2), height: rowHeight, class: "demo-selected-clip-overlay",
        }, content);
        this.element("rect", { x, y, width: Math.max(0, boxWidth - 2), height: rowHeight, class: "demo-audio-hover-outline" }, lane);
        const mutedLabel = row.muted ? this.showMutedLabel(lane, y, rowHeight) : undefined;
        this.sketchWaveforms.push({ row, rect, path, mutedLabel });
        if (!row.muted) this.element("text", { x: x + boxWidth / 2, y: y + rowHeight / 2, "text-anchor": "middle", "dominant-baseline": "middle", "clip-path": `url(#demo-keyframe-labels-${item.id})`, class: "demo-uniform-label tl-ruler-label" }, content).textContent = row.name;
      });
      if (rowCount > 0) {
        for (const edge of [x, x + Math.max(0, boxWidth - 2)]) {
          this.element("line", { x1: edge, x2: edge, y1: clipBottom, y2: audioTop, stroke: "var(--border-color)", "pointer-events": "none" });
        }
      }
      offset += clipDuration;
    });
    if (!items.length && (this.options.editable() || !this.options.selectable())) {
      const empty = this.element("foreignObject", { x: 0, y: clipTop, width: demoEnd, height: height - clipTop });
      const content = document.createElement("div");
      content.className = "demo-track-add-content";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-add";
      button.textContent = "+ Add sketch";
      button.disabled = !this.options.editable() || this.options.playing();
      button.onclick = event => { event.stopPropagation(); this.options.addSketch(); };
      button.onkeydown = event => event.stopPropagation();
      content.append(button);
      empty.append(content);
    }
    if (addWidth > 0) {
      const end = this.element("foreignObject", { x: this.total * this.pixelsPerSecond, y: clipTop, width: addWidth, height: height - clipTop });
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-add demo-add-sketch-end-button";
      button.textContent = "+ Add sketch";
      button.setAttribute("aria-label", "+ Add sketch at end");
      button.disabled = !this.options.editable() || this.options.playing();
      button.onclick = event => { event.stopPropagation(); this.options.addSketch(); };
      button.onkeydown = event => event.stopPropagation();
      end.append(button);
    }
    for (let index = 0; index < DEMO_AUDIO_TRACK_COUNT; index++) {
      const assigned = this.options.audioClip(index);
      const range = this.audioRange(index);
      const audioX = assigned ? range.start * this.pixelsPerSecond : 0;
      const audioWidth = assigned ? range.duration * this.pixelsPerSecond : demoEnd || this.scroll.clientWidth;
      const muted = this.options.audioMuted(index);
      const audio = this.element("g", { class: `demo-audio-row${assigned && this.options.audioSelected(index) ? " active" : ""}`, "data-audio-index": index, "data-muted": String(muted), "aria-label": index === 0 ? "Demo audio" : `Demo audio ${index + 1}` });
      if (assigned) { audio.setAttribute("role", "button"); audio.setAttribute("tabindex", "0"); }
      const clipContent = this.element("g", { class: "demo-audio-clip-content" }, audio);
      this.element("rect", { x: audioX, y: audioTop + index * audioHeight, width: audioWidth, height: audioHeight, fill: "transparent", class: demoEnd > 0 ? assigned ? "demo-audio-clip" : "demo-clip-box" : "" }, clipContent);
      this.element("path", { class: "demo-audio-waveform", "aria-hidden": "true" }, clipContent);
      if (assigned && this.options.audioSelected(index)) selectionOverlay(audioX, audioTop + index * audioHeight, audioWidth, audioHeight, clipContent);
      if (!this.options.audioSource(index) && (assigned || this.options.editable() || !this.options.selectable())) {
        const add = this.element("foreignObject", { x: 0, y: audioTop + index * audioHeight, width: this.scroll.clientWidth, height: audioHeight }, clipContent);
        const content = document.createElement("div");
        content.className = "demo-track-add-content";
        const button = document.createElement(assigned ? "span" : "button");
        if (button instanceof HTMLButtonElement) {
          button.type = "button";
          button.className = "demo-add demo-audio-add-button";
          button.textContent = "+ Add audio";
          button.disabled = !this.options.editable();
          button.setAttribute("aria-label", index === 0 ? "+ Add audio" : `+ Add audio ${index + 1}`);
          button.onclick = event => { event.stopPropagation(); this.options.addAudio(index); };
          button.onkeydown = event => event.stopPropagation();
        } else {
          button.textContent = "Load an audio URL on the sidebar";
        }
        content.append(button);
        add.append(content);
      } else if (assigned && !muted && this.options.audioSource(index)) {
        const overlay = this.element("foreignObject", { x: audioX, y: audioTop + index * audioHeight, width: audioWidth, height: audioHeight, class: "demo-audio-state-overlay" }, clipContent);
        const content = document.createElement("div");
        content.className = "demo-track-add-content";
        const label = document.createElement("span");
        label.className = "demo-audio-load-state";
        label.dataset.audioIndex = String(index);
        label.setAttribute("role", "status");
        label.hidden = true;
        content.append(label);
        overlay.append(content);
      }
      if (assigned && this.options.editable() && range.duration > 0) {
        const handleWidth = Math.min(audioWidth / 2, parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-resize-hit-width")));
        for (const edge of ["start", "end"]) {
          const handle = this.element("rect", { x: edge === "start" ? audioX : audioX + audioWidth - handleWidth, y: audioTop + index * audioHeight, width: handleWidth, height: audioHeight, class: "demo-audio-resize", "data-edge": edge }, clipContent);
          this.element("title", {}, handle).textContent = edge === "start" ? "Drag to change audio start" : "Drag to change audio length";
        }
      }
      if (assigned && range.duration > 0) {
        const pointer = this.pointer;
        renderClipFades(clipContent, {
          id: `audio-${index}`, x: audioX, top: audioTop + index * audioHeight,
          bottom: audioTop + (index + 1) * audioHeight, width: audioWidth, duration: range.duration,
          pixelsPerSecond: this.pixelsPerSecond,
          radius: parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-fade-handle-radius")),
          editable: this.options.editable() && this.options.audioSelected(index), attributes: { "data-audio-index": index },
          dragging: pointer?.audioIndex === index && pointer.moved && (pointer.kind === "fade-in" || pointer.kind === "fade-out") ? { field: pointer.kind === "fade-in" ? "fadeInDuration" : "fadeOutDuration", value: pointer.value } : undefined,
          read: field => this.options.audioFade(index, field),
          change: (field, value) => this.options.changeAudioFade(index, field, value),
          beginEdit: () => this.options.beginEdit(),
        });
      }
      this.element("rect", {
        x: audioX, y: audioTop + index * audioHeight, width: audioWidth, height: audioHeight, class: "demo-audio-hover-outline",
      }, audio);
      if (muted) this.showMutedLabel(audio, audioTop + index * audioHeight, audioHeight);
      audio.onkeydown = event => {
        if (assigned && event.key === "Enter") { event.preventDefault(); this.options.selectAudio(index); }
      };
    }
    const drag = this.pointer;
    if (drag?.kind === "select" && drag.moved) this.element("rect", { ...this.selectionBox(drag), class: "demo-keyframe-selection" });
    if (drag?.kind === "clip" && drag.moved && drag.editable && drag.item) {
      const start = items.slice(0, items.findIndex(item => item.id === drag.item!.id)).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
      const ghost = this.element("g", { class: "demo-swap-preview" });
      this.element("rect", { x: Math.max(0, start + drag.latestX - drag.startX + this.scroll.scrollLeft - drag.startScroll), y: clipTop, width: this.options.duration(drag.item) * this.pixelsPerSecond, height: height - clipTop }, ghost);
    }
    const hovered = items.find(item => item.id === this.hoveredResize);
    if (hovered) {
      const style = getComputedStyle(this.container);
      const hintWidth = Math.min(this.scroll.clientWidth, parseFloat(style.getPropertyValue("--demo-duration-hint-width")));
      const padding = parseFloat(style.getPropertyValue("--demo-duration-hint-padding"));
      const edge = items.slice(0, items.indexOf(hovered) + 1).reduce((sum, item) => sum + this.clipDuration(item), 0) * this.pixelsPerSecond;
      const hintX = Math.max(this.scroll.scrollLeft, Math.min(edge - hintWidth, this.scroll.scrollLeft + this.scroll.clientWidth - hintWidth));
      const hint = this.element("g", { class: "demo-duration-hint", transform: `translate(${hintX} ${clipBottom - rowHeight})` });
      this.element("rect", { width: hintWidth, height: rowHeight }, hint);
      this.element("text", { x: padding, y: rowHeight / 2, "dominant-baseline": "middle", class: "tl-ruler-label" }, hint).textContent = `${this.clipDuration(hovered).toFixed(3)} s`;
    }
    this.element("line", { x1: demoEnd, x2: demoEnd, y1: 0, y2: totalHeight, class: "demo-end-line" });
    this.element("line", { x1: demoEnd, x2: demoEnd, y1: 0, y2: 28, class: "demo-end-line" }, this.rulerSvg);
    this.playhead = this.element("line", { x1: 0, x2: 0, y1: 0, y2: totalHeight, class: "demo-playhead" });
    this.playheadHit = this.element("line", { x1: 0, x2: 0, y1: 0, y2: totalHeight, class: "demo-playhead-hit" });
    for (const marker of this.svg.querySelectorAll(".demo-keyframe")) this.svg.append(marker);
    this.rulerPlayhead = this.element("line", { x1: 0, x2: 0, y1: 14, y2: 28, class: "demo-playhead" }, this.rulerSvg);
    this.tip = this.element("path", { d: "M -5 0 L 5 0 L 0 7 Z", class: "demo-playhead-tip" }, this.rulerSvg);
    if (drag?.kind === "clip" && drag.moved && drag.editable && !drag.shift && drag.insertion !== null) {
      const x = items.slice(0, drag.insertion).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
      this.element("line", { x1: x, x2: x, y1: clipTop, y2: clipBottom, class: "demo-clip-insertion" });
      this.element("line", { x1: x, x2: x, y1: 0, y2: 28, class: "demo-clip-insertion" }, this.rulerSvg);
    }
    if (!this.pointer && fittedIndex >= 0) this.scroll.scrollLeft = items.slice(0, fittedIndex).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
    this.update(this.currentTime);
    this.paintWaveforms();
    this.container.dispatchEvent(new Event("demo-view-change"));
  }
}
