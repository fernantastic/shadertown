export type FadeField = "fadeInDuration" | "fadeOutDuration";
export type ClipFades = Partial<Record<FadeField, number>>;

interface FadeControlOptions {
  storageKey: string;
  label: string;
  defaults: Record<FadeField, number>;
  read(): ClipFades;
  mixed?(field: FadeField): boolean;
  change(field: FadeField, value: number): void;
  duration(): number;
  disabled(): boolean;
  begin?(): void;
  end?(): void;
  invalid?(field: FadeField, value: string | null): void;
}

const refreshControls = new WeakMap<Element, () => void>();

export function updateClipFadeControls(root: Element): void {
  for (const row of root.querySelectorAll("[data-clip-fade-controls]")) refreshControls.get(row)?.();
}

export function createClipFadeControls(options: FadeControlOptions): HTMLDivElement {
  const updates: Array<() => void> = [];
  function control(field: FadeField) {
    const control = document.createElement("div");
    control.className = "demo-clip-fade-control";
    const heading = document.createElement("label");
    heading.textContent = field === "fadeInDuration" ? "Fade In" : "Fade Out";
    const valueRow = document.createElement("div");
    valueRow.className = "demo-clip-fade-value";
    const input = document.createElement("input");
    input.id = `${options.storageKey}-${field}`;
    heading.htmlFor = input.id;
    input.type = "number";
    input.min = "0";
    input.step = "any";
    input.required = true;
    input.setAttribute("aria-label", `${options.label} ${field === "fadeInDuration" ? "fade in" : "fade out"} (seconds)`);
    const unit = document.createElement("span");
    unit.textContent = "s.";
    valueRow.append(input, unit);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "demo-clip-fade";
    button.dataset.demoClipFade = field;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 200 100");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", field === "fadeInDuration" ? "M0 100 L200 0" : "M0 0 L200 100");
    const fill = document.createElementNS("http://www.w3.org/2000/svg", "path");
    fill.setAttribute("class", "demo-clip-fade-fill");
    fill.setAttribute("d", field === "fadeInDuration" ? "M0 100 L200 0 V100 Z" : "M0 0 L200 100 H0 Z");
    svg.append(fill, path);
    button.append(svg);
    const storageKey = `${options.storageKey}:${field}`;
    const remember = (value: number) => {
      if (value > 0) try { localStorage.setItem(storageKey, String(value)); } catch { }
    };
    const restore = () => {
      try {
        const value = Number(localStorage.getItem(storageKey));
        if (Number.isFinite(value) && value > 0) return value;
      } catch { }
      return options.defaults[field];
    };
    const set = (value: number) => {
      remember(value);
      options.invalid?.(field, null);
      options.change(field, value);
      update();
    };
    const toggle = () => {
      if (button.disabled) return;
      const value = options.read()[field] ?? 0;
      remember(value);
      set(value > 0 || options.mixed?.(field) ? 0 : restore());
    };
    button.onpointerdown = event => {
      if (event.button !== 0 || button.disabled) return;
      event.preventDefault();
      options.begin?.();
      button.focus();
      const startX = event.clientX;
      const startValue = options.read()[field] ?? 0;
      remember(startValue);
      button.setPointerCapture(event.pointerId);
      let dragging = false;
      const move = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== event.pointerId) return;
        const delta = moveEvent.clientX - startX;
        if (!dragging && Math.abs(delta) < 3) return;
        dragging = true;
        set(Math.round(Math.max(0, Math.min(options.duration(), startValue + delta * 0.01)) * 1000) / 1000);
      };
      const end = (endEvent: PointerEvent) => {
        if (endEvent.pointerId !== event.pointerId) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        if (!dragging && endEvent.type === "pointerup") toggle();
        options.end?.();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    };
    button.onclick = event => { if (event.detail === 0) toggle(); };
    input.oninput = () => {
      if (button.disabled) return;
      if (!input.validity.valid || !Number.isFinite(input.valueAsNumber)) {
        options.invalid?.(field, input.value);
        return;
      }
      remember(options.read()[field] ?? 0);
      set(input.valueAsNumber);
    };
    input.onchange = () => { if (!input.validity.valid) input.reportValidity(); };
    input.onblur = () => {
      if (options.mixed?.(field)) { input.value = ""; input.placeholder = "?"; }
      else if (input.validity.valid) input.value = String(Number((options.read()[field] ?? 0).toFixed(3)));
    };
    control.append(button, valueRow);
    const update = () => {
      const value = options.read()[field] ?? 0;
      const name = field === "fadeInDuration" ? "Fade in" : "Fade out";
      const mixed = options.mixed?.(field) ?? false;
      button.setAttribute("aria-pressed", String(mixed || value > 0));
      button.setAttribute("aria-label", `${name}: ${Number(value.toFixed(3))} seconds`);
      button.title = `${name}: ${Number(value.toFixed(3))} s`;
      button.disabled = options.disabled();
      control.classList.toggle("is-off", !mixed && value <= 0);
      input.disabled = button.disabled;
      input.placeholder = mixed ? "?" : "";
      if (input !== document.activeElement) input.value = mixed ? "" : String(Number(value.toFixed(3)));
    };
    updates.push(update);
    update();
    const column = document.createElement("div");
    column.className = "demo-clip-fade-column";
    column.append(heading, control);
    return column;
  }
  const row = document.createElement("div");
  row.className = "demo-clip-fades";
  row.dataset.clipFadeControls = "";
  row.append(control("fadeInDuration"), control("fadeOutDuration"));
  refreshControls.set(row, () => updates.forEach(update => update()));
  return row;
}

interface TimelineFadeOptions {
  id: string;
  x: number;
  top: number;
  bottom: number;
  width: number;
  duration: number;
  pixelsPerSecond: number;
  radius: number;
  editable: boolean;
  curve?: "linear" | "cubic";
  handlePosition?: "top" | "center";
  handleLine?: boolean;
  hitPadding?: number;
  patternFill?: string;
  attributes: Record<string, string | number>;
  dragging?: { field: FadeField; value: number };
  read(field: FadeField): number;
  change(field: FadeField, value: number): void;
  beginEdit(): boolean;
}

export function renderClipFades(parent: SVGElement, options: TimelineFadeOptions): void {
  const element = <K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number>, parent: SVGElement): SVGElementTagNameMap[K] => {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    parent.append(node);
    return node;
  };
  const { x, top, bottom, width: boxWidth, duration: clipDuration, radius: fadeRadius } = options;
  const clipId = `demo-fades-${options.id}`;
  const defs = element("defs", {}, parent);
  const clip = element("clipPath", { id: clipId }, defs);
  element("rect", { x, y: top, width: Math.max(0, boxWidth - 2), height: bottom - top }, clip);
  const fades = element("g", { class: "demo-clip-fades-overlay" }, parent);
  for (const field of ["fadeInDuration", "fadeOutDuration"] as const) {
    const incoming = field === "fadeInDuration";
    const value = options.dragging?.field === field ? options.dragging.value : options.read(field);
    const seconds = Math.max(0, Math.min(clipDuration, value));
    const boundary = x + (incoming ? seconds : clipDuration - seconds) * options.pixelsPerSecond;
    const region = element("g", { class: `demo-clip-fade-region${options.dragging?.field === field ? " is-dragging" : ""}` }, fades);
    const fadeX = incoming ? x : boundary;
    const fadeWidth = seconds * options.pixelsPerSecond;
    const curve = options.curve === "linear"
      ? `M${fadeX} ${incoming ? bottom : top} L${fadeX + fadeWidth} ${incoming ? top : bottom}`
      : incoming
      ? `M${fadeX} ${bottom} C${fadeX + fadeWidth / 3} ${top} ${fadeX + fadeWidth * 2 / 3} ${top} ${fadeX + fadeWidth} ${top}`
      : `M${fadeX} ${top} C${fadeX + fadeWidth / 3} ${top} ${fadeX + fadeWidth * 2 / 3} ${top} ${fadeX + fadeWidth} ${bottom}`;
    if (seconds > 0 && options.patternFill) element("path", {
      d: `${curve} L${fadeX + fadeWidth} ${bottom} H${fadeX} Z`,
      fill: options.patternFill, "pointer-events": "none", "clip-path": `url(#${clipId})`,
    }, region);
    if (seconds > 0) element("path", {
      d: `${curve} L${fadeX + fadeWidth} ${top} H${fadeX} Z`,
      class: "demo-clip-fade-shade", "clip-path": `url(#${clipId})`,
    }, region);
    element("rect", {
      x: incoming ? x : boundary, y: top,
      width: seconds * options.pixelsPerSecond, height: bottom - top,
      class: "demo-clip-fade-hover", "clip-path": `url(#${clipId})`,
    }, region);
    if (seconds > 0) element("path", {
      d: curve,
      class: "demo-clip-fade-indicator", "clip-path": `url(#${clipId})`,
    }, region);
    if (options.editable) {
      if (options.handleLine) element("line", {
        x1: boundary, x2: boundary, y1: top, y2: bottom,
        class: "demo-clip-fade-handle-line",
      }, region);
      const attributes = {
        ...options.attributes, "data-fade": field,
        tabindex: 0, role: "slider", "aria-label": incoming ? "Clip fade in" : "Clip fade out",
        "aria-valuemin": 0, "aria-valuemax": clipDuration, "aria-valuenow": seconds,
      };
      const circleY = options.handlePosition === "center" ? (top + bottom) / 2 : top;
      if (options.hitPadding !== undefined) element("circle", {
        cx: boundary, cy: circleY, r: fadeRadius,
        class: "demo-clip-fade-drag", "aria-hidden": "true",
      }, region);
      const handle = options.hitPadding !== undefined
        ? element("rect", {
          x: boundary - fadeRadius - options.hitPadding, y: top,
          width: (fadeRadius + options.hitPadding) * 2, height: bottom - top,
          class: "demo-fade-handle demo-clip-fade-hit", ...attributes,
        }, region)
        : element("circle", {
          cx: boundary, cy: circleY, r: fadeRadius,
          class: "demo-fade-handle demo-clip-fade-drag", ...attributes,
        }, region);
      element("title", {}, handle).textContent = `${incoming ? "Fade in" : "Fade out"}: ${Number(seconds.toFixed(3))} s`;
      handle.ondblclick = event => event.stopPropagation();
      handle.onkeydown = event => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        event.stopPropagation();
        if (!options.beginEdit()) return;
        const direction = (event.key === "ArrowRight" ? 1 : -1) * (incoming ? 1 : -1);
        options.change(field, Math.max(0, Math.min(clipDuration, Math.round((seconds + direction / 60) * 60) / 60)));
      };
    }
  }
}
