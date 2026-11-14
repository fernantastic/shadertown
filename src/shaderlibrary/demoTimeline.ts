import type { DemoItem, DemoKeyframe, SketchSummary } from "../online";
import { DEMO_AUDIO_TRACK_COUNT } from "./demoDefaults";
import { demoWaveformPath, type DemoWaveform } from "./demoWaveform";

interface FrameSelection { itemId: string; key: string; id: string; time: number; }

interface DemoPointer {
  id: number;
  kind: "scrub" | "pan" | "clip" | "resize" | "keyframe" | "fade-in" | "fade-out" | "select";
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
}

export class DemoTimeline {
  readonly container = document.createElement("div");
  readonly header = document.createElement("div");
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
  private readonly keyframeLabels = document.createElement("div");
  private pointer: DemoPointer | null = null;
  private dragFrame = 0;
  private selectedFrames = new Set<string>();
  private lastPrimary: string | null = null;
  private hoveredResize: string | null = null;
  private playhead: SVGLineElement | null = null;
  private tip: SVGPathElement | null = null;
  private ruler: SVGGElement | null = null;
  private rulerPlayhead: SVGLineElement | null = null;
  private pixelsPerSecond = 48;
  private fitting = true;
  private fittedItemId: string | null = null;
  private currentTime = 0;
  private total = 0;
  private observer: ResizeObserver;
  private resizeFrame = 0;
  private waveformFrame = 0;
  private disposed = false;

  constructor(private readonly options: {
    items(): DemoItem[];
    duration(item: DemoItem): number;
    sketch(id: string): SketchSummary | undefined;
    selected(): number;
    playing(): boolean;
    selectedKeyframe(): string | null;
    audioSource(index: number): string | null;
    audioWaveform(index: number): DemoWaveform | null;
    audioLoop(index: number): boolean;
    audioSelected(index: number): boolean;
    selectAudio(index: number): void;
    addAudio(index: number): void;
    addSketch(): void;
    editable(): boolean;
    beginEdit(): boolean;
    moveKeyframes(frames: FrameSelection[], delta: number, clone: boolean): string[];
    selectKeyframes(frames: FrameSelection[]): void;
    removeKeyframes(ids: Set<string>): void;
    swapSketches(first: DemoItem, second: DemoItem): void;
    resizeSketch(item: DemoItem, duration: number, stretch: boolean): void;
    fade(field: "fadeInDuration" | "fadeOutDuration", item?: DemoItem | null): number;
    changeFade(field: "fadeInDuration" | "fadeOutDuration", duration: number, item?: DemoItem | null): void;
    selectSketch(item: DemoItem, time?: number): void;
    selectKeyframe(item: DemoItem, key: string, frame: DemoKeyframe): void;
    seek(time: number): void;
    assign(item: DemoItem): void;
  }) {
    this.container.className = "demo-timeline-body";
    this.header.className = "demo-timeline-header";
    this.rulerScroll.className = "demo-ruler-scroll";
    this.rulerSvg.classList.add("demo-ruler");
    this.rulerScroll.append(this.rulerSvg);
    this.header.append(document.createElement("div"), this.rulerScroll, document.createElement("div"));
    this.row.className = "demo-track-row";
    this.toolbar.className = "demo-track-toolbar";
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "Track 1 actions");
    this.heading.className = "tl-track-label";
    this.heading.textContent = "Track 1";
    this.keyframeLabels.className = "demo-keyframe-labels";
    this.scroll.className = "demo-timeline-scroll";
    this.svg.classList.add("demo-timeline");
    this.svg.setAttribute("aria-label", "Demo timeline");
    this.scroll.append(this.svg);
    this.fadeLabel.className = "demo-keyframe-label demo-fade-label";
    this.fadeLabel.textContent = "Fade";
    for (let index = 0; index < DEMO_AUDIO_TRACK_COUNT; index++) {
      const label = document.createElement("div");
      label.className = "demo-keyframe-label demo-audio-label";
      label.textContent = index === 0 ? "Audio" : `Audio ${index + 1}`;
      this.audioLabel.append(label);
      this.audioToolbars[index].className = "demo-audio-toolbar";
    }
    this.actions.className = "demo-track-actions";
    this.actions.append(this.toolbar, this.keyframeActions, ...this.audioToolbars);
    this.row.append(this.fadeLabel, this.heading, this.keyframeLabels, this.audioLabel);
    this.container.append(this.row, this.scroll, this.actions);
    this.scroll.tabIndex = 0;
    this.rulerScroll.addEventListener("wheel", event => this.zoomWheel(event), { passive: false });
    this.rulerScroll.addEventListener("pointerdown", event => this.pointerDown(event));
    this.scroll.addEventListener("pointerdown", event => this.pointerDown(event));
    this.scroll.addEventListener("scroll", () => { this.rulerScroll.scrollLeft = this.scroll.scrollLeft; this.refreshWaveforms(); });
    this.scroll.addEventListener("pointermove", event => this.pointerMove(event));
    this.scroll.addEventListener("pointerup", event => this.pointerUp(event));
    this.scroll.addEventListener("pointercancel", () => this.cancelPointer());
    this.scroll.addEventListener("lostpointercapture", () => { if (this.pointer) this.cancelPointer(); });
    this.scroll.addEventListener("pointerleave", () => {
      if (!this.pointer && this.hoveredResize) { this.hoveredResize = null; this.render(); }
    });
    window.addEventListener("keydown", this.cancelKey);
    window.addEventListener("keyup", this.modifierKey);
    this.observer = new ResizeObserver(() => {
      if (this.resizeFrame) return;
      this.resizeFrame = requestAnimationFrame(() => { this.resizeFrame = 0; this.render(); });
    });
    this.observer.observe(this.scroll);
  }

  private readonly modifierKey = (event: KeyboardEvent) => {
    if (!["Shift", "Alt"].includes(event.key) || !this.pointer) return;
    this.pointer.shift = event.shiftKey;
    this.pointer.clone = event.altKey;
    if (this.pointer.kind === "scrub") { this.scrub(this.pointer.latestX); return; }
    if (this.pointer.moved) { this.updateDrag(); this.render(); }
  };

  private readonly cancelKey = (event: KeyboardEvent) => {
    this.modifierKey(event);
    if (event.key === "Escape" && this.pointer) { event.preventDefault(); this.cancelPointer(); }
  };

  private pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || this.pointer) return;
    const target = event.target as Element;
    if (target.closest(".demo-audio-add-button, .demo-add-sketch-end-button")) return;
    const audioRow = target.closest<SVGGElement>(".demo-audio-row");
    if (audioRow) {
      event.preventDefault();
      this.scroll.focus({ preventScroll: true });
      this.options.selectAudio(Number(audioRow.dataset.audioIndex));
      return;
    }
    const marker = target.closest<SVGGElement>(".demo-keyframe");
    const edge = target.closest<SVGRectElement>(".demo-clip-resize");
    const fadeHandle = target.closest<SVGRectElement>(".demo-fade-handle");
    const clip = target.closest<SVGGElement>("[data-demo-start]");
    const index = Number(marker?.dataset.index ?? edge?.dataset.index ?? fadeHandle?.dataset.index ?? clip?.dataset.index ?? -1);
    const item = this.options.items()[index] ?? null;
    const key = marker?.dataset.uniform ?? null;
    const frame = key && item ? item.keyframes?.[key]?.find(frame => frame.id === marker?.dataset.keyframeId) ?? null : null;
    const ruler = !!target.closest(".demo-timeline-ruler");
    const head = Math.abs(event.clientX - this.svg.getBoundingClientRect().left - this.currentTime * this.pixelsPerSecond) <= 8;
    const kind: DemoPointer["kind"] = fadeHandle ? (fadeHandle.dataset.fade === "fadeInDuration" ? "fade-in" : "fade-out") : marker ? "keyframe" : edge ? "resize" : target.closest(".demo-keyframes-row, .demo-clip-keyframes") ? "select" : ruler || target.closest(".demo-fade-row") ? "scrub" : clip && !head ? "clip" : head ? "scrub" : "pan";
    const editable = (kind === "select" || !!item || !!fadeHandle) && ["keyframe", "resize", "clip", "fade-in", "fade-out", "select"].includes(kind) && this.options.editable() && this.options.beginEdit();
    const originalValue = kind === "fade-in" ? this.options.fade("fadeInDuration", item) : kind === "fade-out" ? this.options.fade("fadeOutDuration", item) : frame?.time ?? (item ? this.options.duration(item) : 0);
    const previousSelection = new Set(this.selectedFrames);
    if (frame && !this.selectedFrames.has(frame.id)) {
      if (!event.ctrlKey && !event.metaKey) this.selectedFrames.clear();
      this.selectedFrames.add(frame.id);
    }
    const bounds = this.svg.getBoundingClientRect();
    this.pointer = {
      id: event.pointerId, kind, startX: event.clientX, startY: event.clientY, latestX: event.clientX, latestY: event.clientY,
      startScroll: this.scroll.scrollLeft, scale: this.pixelsPerSecond, item, key, frame,
      originalValue,
      value: originalValue, target: null, moved: false, editable,
      fitting: this.fitting, fittedItemId: this.fittedItemId,
      shift: event.shiftKey, clone: event.altKey, additive: event.ctrlKey || event.metaKey, startContentX: event.clientX - bounds.left, startContentY: event.clientY - bounds.top, selection: previousSelection, frames: this.frameSelection(),
    };
    this.scroll.focus({ preventScroll: true });
    this.scroll.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (kind === "scrub") this.scrub(event.clientX);
    if (kind === "resize") { this.hoveredResize = item?.id ?? null; this.render(); }
  }

  private pointerMove(event: PointerEvent): void {
    const p = this.pointer;
    if (!p) {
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

  private updateDrag(): void {
    const p = this.pointer;
    if (!p) return;
    const delta = (p.latestX - p.startX + this.scroll.scrollLeft - p.startScroll) / p.scale;
    if (p.kind === "fade-in" || p.kind === "fade-out") {
      p.value = Math.max(0, Math.min(p.item ? this.options.duration(p.item) : this.total, Math.round((p.originalValue + delta * (p.kind === "fade-out" ? -1 : 1)) * 60) / 60));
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
    }
    if (p.kind === "resize") p.value = Math.max(0.25, Math.round((p.originalValue + delta) * 60) / 60);
    if (p.kind === "clip") {
      const x = (p.latestX - this.svg.getBoundingClientRect().left) / p.scale;
      const y = p.latestY - this.svg.getBoundingClientRect().top;
      let offset = 0;
      p.target = null;
      for (const item of this.options.items()) {
        if (y >= this.heading.getBoundingClientRect().top - this.svg.getBoundingClientRect().top && y <= this.heading.getBoundingClientRect().bottom - this.svg.getBoundingClientRect().top && x >= offset && x < offset + this.options.duration(item)) { p.target = item.id === p.item.id ? null : item; break; }
        offset += this.options.duration(item);
      }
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

  selectAll(): void {
    this.selectedFrames = new Set(this.options.items().flatMap(item => Object.values(item.keyframes ?? {}).flat().filter(frame => frame.time <= this.options.duration(item)).map(frame => frame.id)));
    this.options.selectKeyframes(this.frameSelection());
    this.render();
  }

  clearSelection(notify = true): void {
    this.selectedFrames.clear();
    if (notify) this.options.selectKeyframes([]);
    this.render();
  }

  zoomWheel(event: WheelEvent): void {
    event.preventDefault();
    event.stopPropagation();
    if (this.pointer || this.total <= 0 || event.deltaY === 0) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.scroll.clientHeight : 1);
    const x = Math.max(0, Math.min(this.scroll.clientWidth, event.clientX - this.scroll.getBoundingClientRect().left));
    this.zoomAt(Math.exp(-Math.max(-200, Math.min(200, delta)) * 0.003), x);
  }

  zoomAt(factor: number, x = this.scroll.clientWidth / 2): void {
    const time = (this.scroll.scrollLeft + x) / this.pixelsPerSecond;
    this.zoom(Math.max(0.1, Math.min(10000, this.pixelsPerSecond * factor)));
    this.scroll.scrollLeft = Math.max(0, time * this.pixelsPerSecond - x);
  }

  private keyframeCollision(p: DemoPointer): boolean {
    const delta = p.value - p.originalValue;
    return p.frames.some(moving => {
      const item = this.options.items().find(item => item.id === moving.itemId);
      return (item?.keyframes?.[moving.key] ?? []).some(frame => (p.clone || !this.selectedFrames.has(frame.id)) && Math.abs(frame.time - moving.time - delta) < 0.0005);
    });
  }

  private pointerUp(event: PointerEvent): void {
    const p = this.pointer;
    if (!p || p.id !== event.pointerId) return;
    if (p.kind === "scrub") { p.shift = event.shiftKey; this.scrub(event.clientX); }
    cancelAnimationFrame(this.dragFrame);
    this.dragFrame = 0;
    this.pointer = null;
    if (this.scroll.hasPointerCapture(event.pointerId)) this.scroll.releasePointerCapture(event.pointerId);
    this.hoveredResize = null;
    this.render();
    if (p.kind === "select") {
      if (!p.moved) this.selectedFrames = p.additive ? new Set(p.selection) : new Set();
      this.options.selectKeyframes(this.frameSelection());
      this.render();
    } else if (p.kind === "keyframe" && p.item && p.key && p.frame) {
      if (p.moved && p.editable && !this.keyframeCollision(p)) {
        const ids = this.options.moveKeyframes(p.frames, p.value - p.originalValue, p.clone);
        if (ids.length) this.selectedFrames = new Set(ids);
        this.render();
      }
      else {
        if (!p.moved && p.additive && p.selection.has(p.frame.id)) this.selectedFrames.delete(p.frame.id);
        if (this.selectedFrames.size > 1 || !this.selectedFrames.has(p.frame.id)) this.options.selectKeyframes(this.frameSelection());
        else this.options.selectKeyframe(p.item, p.key, p.frame);
      }
    } else if ((p.kind === "fade-in" || p.kind === "fade-out") && p.moved && p.editable) this.options.changeFade(p.kind === "fade-in" ? "fadeInDuration" : "fadeOutDuration", p.value, p.item);
    else if (p.kind === "resize" && p.item && p.moved && p.editable) this.options.resizeSketch(p.item, p.value, p.shift);
    else if (p.kind === "clip" && p.item && p.moved && p.editable && p.target) this.options.swapSketches(p.item, p.target);
    else if (!p.moved && p.item) this.options.selectSketch(p.item, this.timeAt(event.clientX, event.shiftKey));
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
  }

  private clipDuration(item: DemoItem): number {
    const p = this.pointer;
    return p?.kind === "resize" && p.item?.id === item.id && p.moved && p.editable ? p.value : this.options.duration(item);
  }

  private scrub(x: number): void {
    this.options.seek(this.timeAt(x, this.pointer?.shift ?? false));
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
    return closest;
  }

  get interacting(): boolean { return this.pointer !== null; }

  fit(): void { this.fitting = true; this.fittedItemId = null; this.scroll.scrollLeft = 0; this.render(); }
  fitSketch(index: number): void {
    const item = this.options.items()[index];
    if (!item) return;
    this.fitting = false;
    this.fittedItemId = item.id;
    this.render();
  }
  zoom(scale: number): void { this.fitting = false; this.fittedItemId = null; this.pixelsPerSecond = scale; this.render(); }
  destroy(): void { this.disposed = true; this.observer.disconnect(); cancelAnimationFrame(this.resizeFrame); cancelAnimationFrame(this.dragFrame); cancelAnimationFrame(this.waveformFrame); window.removeEventListener("keydown", this.cancelKey); window.removeEventListener("keyup", this.modifierKey); }

  refreshWaveforms(): void {
    if (this.disposed || this.waveformFrame) return;
    this.waveformFrame = requestAnimationFrame(() => { this.waveformFrame = 0; this.paintWaveforms(); });
  }

  private paintWaveforms(): void {
    const left = this.scroll.scrollLeft;
    const right = Math.min(this.total * this.pixelsPerSecond, left + this.scroll.clientWidth);
    for (const row of this.svg.querySelectorAll<SVGGElement>(".demo-audio-row")) {
      const index = Number(row.dataset.audioIndex);
      const waveform = this.options.audioWaveform(index);
      const rect = row.querySelector("rect")!;
      const path = row.querySelector("path")!;
      const add = row.querySelector("foreignObject");
      if (add) {
        const start = Math.max(left, Number(rect.getAttribute("x")));
        const end = Math.min(left + this.scroll.clientWidth, Number(rect.getAttribute("x")) + Number(rect.getAttribute("width")));
        add.setAttribute("x", String(start));
        add.setAttribute("width", String(Math.max(0, end - start)));
      }
      const data = waveform ? demoWaveformPath(waveform, left, right, this.pixelsPerSecond, Number(rect.getAttribute("y")), Number(rect.getAttribute("height")), this.options.audioLoop(index)) : "";
      if (path.getAttribute("d") !== data) path.setAttribute("d", data);
    }
  }

  update(time: number): void {
    this.currentTime = Math.max(0, Math.min(this.total, time));
    const x = this.currentTime * this.pixelsPerSecond;
    this.playhead?.setAttribute("x1", String(x));
    this.playhead?.setAttribute("x2", String(x));
    this.rulerPlayhead?.setAttribute("x1", String(x));
    this.rulerPlayhead?.setAttribute("x2", String(x));
    this.tip?.setAttribute("transform", `translate(${x} 0)`);
    this.ruler?.setAttribute("aria-valuenow", this.currentTime.toFixed(2));
    if (this.options.playing() && (x < this.scroll.scrollLeft || x > this.scroll.scrollLeft + this.scroll.clientWidth)) this.scroll.scrollLeft = Math.max(0, x - this.scroll.clientWidth / 3);
    this.rulerScroll.scrollLeft = this.scroll.scrollLeft;
  }

  private element<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent: SVGElement = this.svg): SVGElementTagNameMap[K] {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    parent.append(node);
    return node;
  }

  private fadeHandles(parent: SVGGElement, x: number, y: number, width: number, height: number, duration: number, index = -1): void {
    if (!this.options.editable() || width <= 0) return;
    const item = this.options.items()[index] ?? null;
    const size = Math.min(width / 2, height, parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-fade-handle-width")));
    for (const field of ["fadeInDuration", "fadeOutDuration"] as const) {
      const kind = field === "fadeInDuration" ? "fade-in" : "fade-out";
      const p = this.pointer;
      const moving = p?.kind === kind && p.item?.id === item?.id && p.moved && p.editable;
      const value = Math.min(duration, Math.max(0, moving ? p.value : this.options.fade(field, item)));
      const time = field === "fadeInDuration" ? value : duration - value;
      const handle = this.element("rect", { x: x + Math.max(0, Math.min(width - size, time * this.pixelsPerSecond - size / 2)), y: y + (height - size) / 2, width: size, height: size, class: "demo-fade-handle", "data-fade": field, "data-index": index, "aria-label": `${item ? `Sketch ${index + 1}` : "Demo"} ${field === "fadeInDuration" ? "fade in" : "fade out"}` }, parent);
      this.element("title", {}, handle).textContent = `${value.toFixed(2)} s`;
    }
  }

  render(): void {
    const items = this.options.items();
    const primary = this.options.selectedKeyframe();
    if (primary !== this.lastPrimary) {
      if (primary && !this.selectedFrames.has(primary)) this.selectedFrames = new Set([primary]);
      else if (!primary && this.lastPrimary) this.selectedFrames.clear();
      this.lastPrimary = primary;
    }
    const existing = new Set(items.flatMap(item => Object.values(item.keyframes ?? {}).flat().map(frame => frame.id)));
    for (const id of this.selectedFrames) if (!existing.has(id)) this.selectedFrames.delete(id);
    this.total = items.reduce((sum, item) => sum + this.clipDuration(item), 0);
    const dragging = !!this.pointer?.moved;
    this.scroll.classList.toggle("demo-dragging", dragging);
    this.scroll.classList.toggle("demo-editable", this.options.editable());
    const fittedIndex = this.fittedItemId ? items.findIndex(item => item.id === this.fittedItemId) : -1;
    const addWidth = this.options.editable() ? parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-add-sketch-width")) : 0;
    if (this.fittedItemId && fittedIndex < 0) { this.fittedItemId = null; this.fitting = true; }
    if (!this.pointer && fittedIndex >= 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - 1) / this.options.duration(items[fittedIndex]));
    if (!this.pointer && this.fitting && this.total > 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - addWidth - 1) / this.total);
    const width = Math.max(this.scroll.clientWidth, this.total * this.pixelsPerSecond + addWidth, 1);
    const clipRows = items.map(item => Object.entries(item.keyframes ?? {}).filter(([, frames]) => frames.length).map(([key]) => key).sort());
    const rowCount = Math.max(0, ...clipRows.map(rows => rows.length));
    this.keyframeLabels.replaceChildren();
    this.keyframeActions.replaceChildren();
    const sketchFadeLabel = document.createElement("div");
    sketchFadeLabel.className = "demo-keyframe-label";
    sketchFadeLabel.textContent = "Fade";
    this.keyframeLabels.append(sketchFadeLabel);
    const sketchFadeActions = document.createElement("div");
    sketchFadeActions.className = "demo-keyframe-label";
    this.keyframeActions.append(sketchFadeActions);
    for (let row = 0; row < rowCount; row++) {
      const label = document.createElement("div");
      label.className = "demo-keyframe-label";
      this.keyframeLabels.append(label);
      const spacer = document.createElement("div");
      spacer.className = "demo-keyframe-label";
      this.keyframeActions.append(spacer);
    }
    const height = this.heading.getBoundingClientRect().height;
    const rowHeight = this.keyframeLabels.firstElementChild!.getBoundingClientRect().height;
    const clipTop = 2 + rowHeight;
    const clipBottom = rowHeight + height;
    const audioTop = clipBottom + (rowCount + 1) * rowHeight;
    const audioHeight = this.audioLabel.firstElementChild!.getBoundingClientRect().height;
    const totalHeight = audioTop + DEMO_AUDIO_TRACK_COUNT * audioHeight;
    this.svg.replaceChildren();
    this.rulerSvg.replaceChildren();
    this.header.style.setProperty("--demo-track-actions-width", `${this.actions.getBoundingClientRect().width}px`);
    this.svg.dataset.pixelsPerSecond = String(this.pixelsPerSecond);
    this.svg.setAttribute("width", String(width));
    this.svg.setAttribute("height", String(totalHeight));
    this.rulerSvg.setAttribute("width", String(width));
    this.rulerSvg.setAttribute("height", "28");
    this.ruler = this.element("g", { class: "demo-timeline-ruler", role: "slider", tabindex: 0, "aria-label": "Scrub demo", "aria-valuemin": 0, "aria-valuemax": this.total, "aria-valuenow": this.currentTime }, this.rulerSvg);
    this.element("rect", { x: 0, y: 0, width, height: 28, fill: "var(--panel-color)" }, this.ruler);
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(0.1, 70 / this.pixelsPerSecond))));
    const interval = step * (70 / this.pixelsPerSecond / step > 5 ? 10 : 70 / this.pixelsPerSecond / step > 2 ? 5 : 2);
    for (let tick = 0; tick <= Math.max(this.total, width / this.pixelsPerSecond); tick += interval) {
      const x = tick * this.pixelsPerSecond;
      this.element("line", { x1: x, x2: x, y1: 16, y2: 28, stroke: "var(--border-color)" }, this.ruler);
      this.element("text", { x: x + 4, y: 12, class: "tl-ruler-label", fill: "var(--muted-color)" }, this.ruler).textContent = `${Number(tick.toFixed(2))}s`;
    }
    const fade = this.element("g", { class: "demo-fade-row" });
    const fadeWidth = this.total * this.pixelsPerSecond;
    this.element("rect", { x: 0, y: 0, width: Math.max(0, fadeWidth), height: rowHeight, fill: "var(--panel-color)", stroke: "var(--border-color)" }, fade);
    this.fadeHandles(fade, 0, 0, fadeWidth, rowHeight, this.total);
    let offset = 0;
    items.forEach((item, index) => {
      const x = offset * this.pixelsPerSecond;
      const clipDuration = this.clipDuration(item);
      const boxWidth = clipDuration * this.pixelsPerSecond;
      const p = this.pointer;
      const source = dragging && p?.kind === "clip" && p.item?.id === item.id;
      const target = dragging && p?.kind === "clip" && p.target?.id === item.id;
      const summary = item.sketchId ? this.options.sketch(item.sketchId) : null;
      const title = summary?.title ?? (item.sketchId ? "Unavailable sketch" : "Assign sketch");
      const group = this.element("g", { class: `demo-clip${this.options.selected() === index ? " active" : ""}${source ? " drag-source" : ""}${target ? " drop-target" : ""}`, "data-demo-start": offset, "data-index": index, role: "button", tabindex: 0, "aria-label": `Slot ${index + 1}: ${title}, ${this.options.duration(item)} seconds` });
      const defs = this.element("defs", {}, group);
      const clip = this.element("clipPath", { id: `demo-clip-${item.id}` }, defs);
      this.element("rect", { x, y: clipTop, width: Math.max(0, boxWidth - 2), height: height - 2 }, clip);
      this.element("rect", { x, y: clipTop, width: Math.max(0, boxWidth - 2), height: height - 2, rx: 2, class: "demo-clip-box" }, group);
      const inside = this.element("g", { "clip-path": `url(#demo-clip-${item.id})` }, group);
      if (summary) {
        const image = this.element("image", { href: summary.thumbnailUrl, x: x + 1, y: clipTop + 1, width: Math.max(0, boxWidth - 4), height: Math.max(0, height - 4), preserveAspectRatio: "xMidYMid slice" }, inside);
        image.addEventListener("error", () => image.remove());
      }
      if (this.options.editable()) {
        const handleWidth = parseFloat(getComputedStyle(this.container).getPropertyValue("--demo-clip-resize-hit-width"));
        const handle = this.element("rect", { x: x + Math.max(0, boxWidth - handleWidth), y: clipTop, width: Math.min(handleWidth, boxWidth), height: height - 2, class: "demo-clip-resize", "data-index": index }, group);
        this.element("title", {}, handle).textContent = "Drag to change duration. Existing keyframes are preserved.";
      }
      group.ondblclick = () => this.options.assign(item);
      group.onkeydown = event => {
        if (event.key === "Enter") this.options.selectSketch(item);
      };
      const sketchFade = this.element("g", { class: "demo-fade-row demo-sketch-fade-row", "data-index": index });
      this.element("rect", { x, y: clipBottom, width: Math.max(0, boxWidth - 2), height: rowHeight, fill: "var(--panel-color)", stroke: "var(--border-color)" }, sketchFade);
      this.fadeHandles(sketchFade, x, clipBottom, boxWidth, rowHeight, clipDuration, index);
      const keyframes = this.element("g", { class: "demo-clip-keyframes", "data-index": index });
      const labelClip = this.element("clipPath", { id: `demo-keyframe-labels-${item.id}` }, defs);
      this.element("rect", { x, y: clipBottom + rowHeight, width: Math.max(0, boxWidth - 2), height: clipRows[index].length * rowHeight }, labelClip);
      clipRows[index].forEach((key, row) => {
        const y = clipBottom + (row + 1) * rowHeight;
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
            class: `demo-keyframe${this.selectedFrames.has(frame.id) || moving ? " active" : ""}${moving && this.keyframeCollision(p!) ? " invalid" : ""}`,
            "data-keyframe-id": frame.id, "data-uniform": entry.key, "data-time": time, "data-index": index,
            tabindex: 0, role: "button", "aria-label": coincident.length > 1 ? `${coincident.length} uniform keyframes at ${time.toFixed(2)} seconds` : `${entry.key.split(" / ").pop()} keyframe at ${time.toFixed(2)} seconds`,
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
      offset += clipDuration;
    });
    if (addWidth > 0) {
      const end = this.element("foreignObject", { x: this.total * this.pixelsPerSecond, y: clipTop, width: addWidth, height: height - 2 });
      const button = document.createElement("button");
      button.type = "button";
      button.className = "demo-add demo-add-sketch-end-button";
      button.textContent = "+ Add sketch";
      button.setAttribute("aria-label", "+ Add sketch at end");
      button.disabled = this.options.playing();
      button.onclick = event => { event.stopPropagation(); this.options.addSketch(); };
      button.onkeydown = event => event.stopPropagation();
      end.append(button);
    }
    for (let index = 0; index < DEMO_AUDIO_TRACK_COUNT; index++) {
      const audio = this.element("g", { class: `demo-audio-row${this.options.audioSelected(index) ? " active" : ""}`, "data-audio-index": index, role: "button", tabindex: 0, "aria-label": index === 0 ? "Demo audio" : `Demo audio ${index + 1}` });
      this.element("rect", { x: 0, y: audioTop + index * audioHeight, width: Math.max(this.total * this.pixelsPerSecond, this.scroll.clientWidth, 1), height: audioHeight, class: this.options.audioSource(index) ? "demo-audio-clip" : "demo-clip-box" }, audio);
      this.element("path", { class: "demo-audio-waveform", "aria-hidden": "true" }, audio);
      if (!this.options.audioSource(index) && this.options.editable()) {
        const add = this.element("foreignObject", { x: 0, y: audioTop + index * audioHeight, width: this.scroll.clientWidth, height: audioHeight }, audio);
        const content = document.createElement("div");
        content.className = "demo-audio-add-content";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "demo-add demo-audio-add-button";
        button.textContent = "+ Add audio";
        button.setAttribute("aria-label", index === 0 ? "+ Add audio" : `+ Add audio ${index + 1}`);
        button.onclick = event => { event.stopPropagation(); this.options.addAudio(index); };
        button.onkeydown = event => event.stopPropagation();
        content.append(button);
        add.append(content);
      }
      audio.onkeydown = event => {
        if (event.key === "Enter") { event.preventDefault(); this.options.selectAudio(index); }
      };
    }
    const drag = this.pointer;
    if (drag?.kind === "select" && drag.moved) this.element("rect", { ...this.selectionBox(drag), class: "demo-keyframe-selection" });
    if (drag?.kind === "clip" && drag.moved && drag.editable && drag.item) {
      const start = items.slice(0, items.findIndex(item => item.id === drag.item!.id)).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
      const ghost = this.element("g", { class: "demo-swap-preview" });
      this.element("rect", { x: Math.max(0, start + drag.latestX - drag.startX + this.scroll.scrollLeft - drag.startScroll), y: clipTop, width: this.options.duration(drag.item) * this.pixelsPerSecond, height: height - 2 }, ghost);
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
      this.element("text", { x: padding, y: rowHeight / 2, "dominant-baseline": "middle", class: "tl-ruler-label" }, hint).textContent = `${this.clipDuration(hovered).toFixed(2)} s`;
    }
    this.playhead = this.element("line", { x1: 0, x2: 0, y1: 0, y2: totalHeight, class: "demo-playhead" });
    this.rulerPlayhead = this.element("line", { x1: 0, x2: 0, y1: 14, y2: 28, class: "demo-playhead" }, this.rulerSvg);
    this.tip = this.element("path", { d: "M -5 0 L 5 0 L 0 7 Z", class: "demo-playhead-tip" }, this.rulerSvg);
    if (!this.pointer && fittedIndex >= 0) this.scroll.scrollLeft = items.slice(0, fittedIndex).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
    this.update(this.currentTime);
    this.paintWaveforms();
  }
}
