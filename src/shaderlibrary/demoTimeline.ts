import type { DemoItem, SketchSummary } from "../online";

export class DemoTimeline {
  readonly container = document.createElement("div");
  readonly row = document.createElement("div");
  readonly toolbar = document.createElement("div");
  readonly scroll = document.createElement("div");
  readonly svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private playhead: SVGLineElement | null = null;
  private tip: SVGPathElement | null = null;
  private ruler: SVGGElement | null = null;
  private pixelsPerSecond = 48;
  private fitting = true;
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
    seek(time: number): void;
    assign(item: DemoItem): void;
  }) {
    this.container.className = "demo-timeline-body";
    this.row.className = "demo-track-row";
    this.toolbar.className = "demo-track-toolbar";
    this.toolbar.setAttribute("role", "toolbar");
    this.toolbar.setAttribute("aria-label", "Track 1 actions");
    const label = document.createElement("div");
    label.className = "tl-track-label";
    label.textContent = "Track 1";
    this.scroll.className = "demo-timeline-scroll";
    this.svg.classList.add("demo-timeline");
    this.svg.setAttribute("aria-label", "Demo timeline");
    this.scroll.append(this.svg);
    this.row.append(label);
    this.container.append(this.row, this.scroll, this.toolbar);
    let pointer: { id: number; x: number; scroll: number; scrub: boolean } | null = null;
    this.scroll.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      this.dragged = false;
      pointer = { id: event.pointerId, x: event.clientX, scroll: this.scroll.scrollLeft, scrub: event.clientY - this.svg.getBoundingClientRect().top < 28 || Math.abs(event.clientX - this.svg.getBoundingClientRect().left - this.currentTime * this.pixelsPerSecond) <= 8 };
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
      if (pointer && !pointer.scrub && !this.dragged) {
        const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<SVGGElement>("[data-demo-start]");
        if (target) this.options.seek(Number(target.dataset.demoStart));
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

  fit(): void { this.fitting = true; this.scroll.scrollLeft = 0; this.render(); }
  zoom(scale: number): void { this.fitting = false; this.pixelsPerSecond = scale; this.render(); }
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
    if (this.fitting && this.total > 0) this.pixelsPerSecond = Math.max(0.1, (this.scroll.clientWidth - 1) / this.total);
    const width = Math.max(this.scroll.clientWidth, this.total * this.pixelsPerSecond, 1);
    const height = this.svg.clientHeight;
    this.svg.replaceChildren();
    this.svg.dataset.pixelsPerSecond = String(this.pixelsPerSecond);
    this.svg.setAttribute("width", String(width));
    this.svg.setAttribute("height", String(height));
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
      const start = offset;
      group.onkeydown = event => {
        if (event.key === "Enter") this.options.seek(start);
      };
      offset += this.options.duration(item);
    });
    this.playhead = this.element("line", { x1: 0, x2: 0, y1: 0, y2: height, class: "demo-playhead" });
    this.tip = this.element("path", { d: "M -5 0 L 5 0 L 0 7 Z", class: "demo-playhead-tip" });
    this.update(this.currentTime);
  }
}
