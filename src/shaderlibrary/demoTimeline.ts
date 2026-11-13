import type { DemoItem, DemoKeyframe, SketchSummary } from "../online";

export class DemoTimeline {
  readonly container = document.createElement("div");
  readonly row = document.createElement("div");
  readonly toolbar = document.createElement("div");
  readonly scroll = document.createElement("div");
  readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private readonly heading = document.createElement("div");
  private readonly keyframeLabels = document.createElement("div");
  private readonly toggle = document.createElement("button");
  private expanded = false;
  private playhead: SVGLineElement | null = null;
  private tip: SVGPathElement | null = null;
  private ruler: SVGGElement | null = null;
  private pixelsPerSecond = 48;
  private fitting = true;
  private fittedItemId: string | null = null;
  private currentTime = 0;
  private total = 0;
  private dragged = false;
  private observer: ResizeObserver;

  constructor(private readonly options: {
    items(): DemoItem[];
    duration(item: DemoItem): number;
    sketch(id: string): SketchSummary | undefined;
    selected(): number;
    playing(): boolean;
    selectedKeyframe(): string | null;
    selectSketch(item: DemoItem, time?: number): void;
    selectKeyframe(item: DemoItem, key: string, frame: DemoKeyframe): void;
    seek(time: number): void;
    assign(item: DemoItem): void;
  }) {
    this.container.className = "demo-timeline-body";
    this.row.className = "demo-track-row";
    this.toolbar.className = "demo-track-toolbar";
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "Track 1 actions");
    this.heading.className = "tl-track-label";
    this.toggle.textContent = "\u25b8 Track 1";
    this.toggle.setAttribute("aria-expanded", "false");
    this.toggle.setAttribute("aria-label", "Expand uniform keyframes");
    this.toggle.onclick = () => {
      this.expanded = !this.expanded;
      this.toggle.textContent = `${this.expanded ? "\u25be" : "\u25b8"} Track 1`;
      this.toggle.setAttribute("aria-expanded", String(this.expanded));
      this.toggle.setAttribute("aria-label", this.expanded ? "Collapse uniform keyframes" : "Expand uniform keyframes");
      this.render();
    };
    this.heading.append(this.toggle);
    this.keyframeLabels.className = "demo-keyframe-labels";
    this.scroll.className = "demo-timeline-scroll";
    this.svg.classList.add("demo-timeline");
    this.svg.setAttribute("aria-label", "Demo timeline");
    this.scroll.append(this.svg);
    this.row.append(this.heading, this.keyframeLabels);
    this.container.append(this.row, this.scroll, this.toolbar);
    let pointer: { id: number; x: number; scroll: number; scrub: boolean; clipIndex: number | null } | null = null;
    this.scroll.addEventListener("pointerdown", event => {
      if (event.button !== 0 || (event.target as Element).closest(".demo-keyframe")) return;
      this.dragged = false;
      const clip = (event.target as Element).closest<SVGGElement>("[data-demo-start]");
      pointer = { clipIndex: clip ? Number(clip.dataset.index) : null, id: event.pointerId, x: event.clientX, scroll: this.scroll.scrollLeft, scrub: event.clientY - this.svg.getBoundingClientRect().top < 28 || (event.target as Element).closest(".demo-keyframes-row") !== null || Math.abs(event.clientX - this.svg.getBoundingClientRect().left - this.currentTime * this.pixelsPerSecond) <= 8 };
      this.scroll.setPointerCapture(event.pointerId);
      if (pointer.scrub) { event.preventDefault(); this.scrub(event.clientX); }
    });
    this.scroll.addEventListener("pointermove", event => {
      if (!pointer || event.pointerId !== pointer.id) return;
      this.dragged ||= Math.abs(event.clientX - pointer.x) > 3;
      if (pointer.scrub) this.scrub(event.clientX);
      else if (this.dragged) this.scroll.scrollLeft = pointer.scroll + pointer.x - event.clientX;
    });
    this.scroll.addEventListener("pointerup", event => {
      if (pointer && !this.dragged && pointer.clipIndex !== null) {
        const item = this.options.items()[pointer.clipIndex];
        if (item) this.options.selectSketch(item, (event.clientX - this.svg.getBoundingClientRect().left) / this.pixelsPerSecond);
      }
      pointer = null;
    });
    this.scroll.addEventListener("pointercancel", () => { pointer = null; });
    this.observer = new ResizeObserver(() => this.render());
    this.observer.observe(this.scroll);
  }

  private scrub(x: number): void {
    this.options.seek((x - this.svg.getBoundingClientRect().left) / this.pixelsPerSecond);
  }

  fit(): void { this.fitting = true; this.fittedItemId = null; this.scroll.scrollLeft = 0; this.render(); }
  fitSketch(index: number): void {
    const item = this.options.items()[index];
    if (!item) return;
    this.fitting = false;
    this.fittedItemId = item.id;
    this.render();
  }
  zoom(scale: number): void { this.fitting = false; this.fittedItemId = null; this.pixelsPerSecond = scale; this.render(); }
  destroy(): void { this.observer.disconnect(); }

  update(time: number): void {
    this.currentTime = Math.max(0, Math.min(this.total, time));
    const x = this.currentTime * this.pixelsPerSecond;
    this.playhead?.setAttribute("x1", String(x));
    this.playhead?.setAttribute("x2", String(x));
    this.tip?.setAttribute("transform", `translate(${x} 0)`);
    this.ruler?.setAttribute("aria-valuenow", this.currentTime.toFixed(2));
    if (this.options.playing() && (x < this.scroll.scrollLeft || x > this.scroll.scrollLeft + this.scroll.clientWidth)) this.scroll.scrollLeft = Math.max(0, x - this.scroll.clientWidth / 3);
  }

  private element<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent: SVGElement = this.svg): SVGElementTagNameMap[K] {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    parent.append(node);
    return node;
  }

  render(): void {
    const items = this.options.items();
    this.total = items.reduce((sum, item) => sum + this.options.duration(item), 0);
    const fittedIndex = this.fittedItemId ? items.findIndex(item => item.id === this.fittedItemId) : -1;
    if (this.fittedItemId && fittedIndex < 0) { this.fittedItemId = null; this.fitting = true; }
    if (fittedIndex >= 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - 1) / this.options.duration(items[fittedIndex]));
    if (this.fitting && this.total > 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - 1) / this.total);
    const width = Math.max(this.scroll.clientWidth, this.total * this.pixelsPerSecond, 1);
    const keys = [...new Set(items.flatMap(item => Object.entries(item.keyframes ?? {}).filter(([, frames]) => frames.length).map(([key]) => key)))].sort();
    const rows = this.expanded && keys.length ? keys : [""];
    this.keyframeLabels.replaceChildren();
    for (const key of rows) {
      const label = document.createElement("div");
      label.className = "demo-keyframe-label";
      label.textContent = key ? key.split(" / ").pop() ?? key : "Keyframes";
      label.title = key || "All uniform keyframes";
      this.keyframeLabels.append(label);
    }
    const height = this.heading.getBoundingClientRect().height;
    const rowHeight = this.keyframeLabels.firstElementChild!.getBoundingClientRect().height;
    const totalHeight = height + rows.length * rowHeight;
    this.svg.replaceChildren();
    this.svg.dataset.pixelsPerSecond = String(this.pixelsPerSecond);
    this.svg.setAttribute("width", String(width));
    this.svg.setAttribute("height", String(totalHeight));
    this.ruler = this.element("g", { role: "slider", tabindex: 0, "aria-label": "Scrub demo", "aria-valuemin": 0, "aria-valuemax": this.total, "aria-valuenow": this.currentTime });
    this.element("rect", { x: 0, y: 0, width, height: 28, fill: "var(--panel-color)" }, this.ruler);
    const step = Math.pow(10, Math.floor(Math.log10(Math.max(0.1, 70 / this.pixelsPerSecond))));
    const interval = step * (70 / this.pixelsPerSecond / step > 5 ? 10 : 70 / this.pixelsPerSecond / step > 2 ? 5 : 2);
    for (let tick = 0; tick <= Math.max(this.total, width / this.pixelsPerSecond); tick += interval) {
      const x = tick * this.pixelsPerSecond;
      this.element("line", { x1: x, x2: x, y1: 16, y2: 28, stroke: "var(--border-color)" }, this.ruler);
      this.element("text", { x: x + 4, y: 12, class: "tl-ruler-label", fill: "var(--muted-color)" }, this.ruler).textContent = `${Number(tick.toFixed(2))}s`;
    }
    this.ruler.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      this.options.seek(event.key === "Home" ? 0 : event.key === "End" ? this.total : this.currentTime + (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 1 : 0.1));
    });
    let offset = 0;
    items.forEach((item, index) => {
      const x = offset * this.pixelsPerSecond;
      const boxWidth = this.options.duration(item) * this.pixelsPerSecond;
      const summary = item.sketchId ? this.options.sketch(item.sketchId) : null;
      const title = summary?.title ?? (item.sketchId ? "Unavailable sketch" : "Assign sketch");
      const group = this.element("g", { class: `demo-clip${this.options.selected() === index ? " active" : ""}`, "data-demo-start": offset, "data-index": index, role: "button", tabindex: 0, "aria-label": `Slot ${index + 1}: ${title}, ${this.options.duration(item)} seconds` });
      const defs = this.element("defs", {}, group);
      const clip = this.element("clipPath", { id: `demo-clip-${item.id}` }, defs);
      this.element("rect", { x, y: 30, width: Math.max(0, boxWidth - 2), height: height - 32 }, clip);
      this.element("rect", { x, y: 30, width: Math.max(0, boxWidth - 2), height: height - 32, rx: 2, class: "demo-clip-box" }, group);
      const inside = this.element("g", { "clip-path": `url(#demo-clip-${item.id})` }, group);
      if (summary) {
        const image = this.element("image", { href: summary.thumbnailUrl, x: x + 1, y: 31, width: Math.max(0, boxWidth - 4), height: Math.max(0, height - 76), preserveAspectRatio: "xMidYMid slice" }, inside);
        image.addEventListener("error", () => image.remove());
      }
      this.element("text", { x: x + 8, y: height - 28, fill: "var(--text-color)", class: "tl-ruler-label" }, inside).textContent = title;
      this.element("text", { x: x + 8, y: height - 10, fill: "var(--muted-color)", class: "tl-ruler-label" }, inside).textContent = `${this.options.duration(item)} s`;
      group.ondblclick = () => this.options.assign(item);
      group.onkeydown = event => {
        if (event.key === "Enter") this.options.selectSketch(item);
      };
      const keyframes = this.element("g", { class: "demo-clip-keyframes", "data-index": index });
      rows.forEach((key, row) => {
        const y = height + row * rowHeight;
        const lane = this.element("g", { class: "demo-keyframes-row", "data-uniform": key }, keyframes);
        this.element("rect", { x, y, width: Math.max(0, boxWidth - 2), height: rowHeight, fill: "var(--panel-color)", stroke: "var(--border-color)" }, lane);
        const entries = Object.entries(item.keyframes ?? {}).filter(([uniform]) => !key || uniform === key).flatMap(([uniform, frames]) => frames.filter(frame => frame.time <= this.options.duration(item)).map(frame => ({ key: uniform, frame })));
        const times = [...new Set(entries.map(entry => entry.frame.time))].sort((a, b) => a - b);
        for (const time of times) {
          const coincident = entries.filter(entry => entry.frame.time === time);
          const entry = coincident.find(entry => this.options.selectedKeyframe() === entry.frame.id) ?? coincident[0];
          const frame = entry.frame;
          const markerX = Math.max(x + 6, Math.min(x + boxWidth - 7, x + time * this.pixelsPerSecond));
          const markerY = y + rowHeight / 2;
          const marker = this.element("path", {
            d: `M ${markerX} ${markerY - 5} L ${markerX + 5} ${markerY} L ${markerX} ${markerY + 5} L ${markerX - 5} ${markerY} Z`,
            class: `demo-keyframe${this.options.selectedKeyframe() === frame.id ? " active" : ""}`,
            "data-keyframe-id": frame.id, "data-uniform": entry.key, "data-time": frame.time,
            tabindex: 0, role: "button", "aria-label": coincident.length > 1 ? `${coincident.length} uniform keyframes at ${time.toFixed(2)} seconds` : `${entry.key.split(" / ").pop()} keyframe at ${time.toFixed(2)} seconds`,
            "aria-pressed": String(this.options.selectedKeyframe() === frame.id),
          }, lane);
          marker.onclick = event => { event.stopPropagation(); this.options.selectKeyframe(item, entry.key, frame); };
          marker.onkeydown = event => {
            if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); this.options.selectKeyframe(item, entry.key, frame); }
          };
          this.element("title", {}, marker).textContent = coincident.map(entry => `${entry.key}: ${JSON.stringify(entry.frame.value)} (${entry.frame.interpolation})`).join("\n");
        }
      });
      offset += this.options.duration(item);
    });
    this.playhead = this.element("line", { x1: 0, x2: 0, y1: 0, y2: totalHeight, class: "demo-playhead" });
    this.tip = this.element("path", { d: "M -5 0 L 5 0 L 0 7 Z", class: "demo-playhead-tip" });
    if (fittedIndex >= 0) this.scroll.scrollLeft = items.slice(0, fittedIndex).reduce((sum, item) => sum + this.options.duration(item), 0) * this.pixelsPerSecond;
    this.update(this.currentTime);
  }
}
