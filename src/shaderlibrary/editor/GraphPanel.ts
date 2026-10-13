import commonFragmentSource from "../includes/common.frag?raw";

type Limits = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

type GraphFunction = {
  source: string;
  call: string;
  queueIndex?: number;
};

type ParsedGraphs = {
  graphs: GraphFunction[];
  errors: string[];
};

type CompiledShader = {
  shader: WebGLShader | null;
  error: string | null;
};

const vertexSource = `#version 300 es
in vec2 position;
out vec2 graphPosition;
out vec2 vUV;
uniform vec4 limits;

void main() {
  graphPosition = mix(limits.xy, limits.zw, position * 0.5 + 0.5);
  vUV = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}
`;

function matchingBrace(source: string, open: number): number {
  let depth = 0;
  let lineComment = false;
  let blockComment = false;
  let quote = "";
  for (let i = open; i < source.length; i++) {
    const char = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      i++;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      i++;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{") depth++;
    if (char === "}" && --depth === 0) return i;
  }
  return -1;
}

function zeroValue(type: string): string | null {
  if (type === "float") return "0.0";
  if (type === "int") return "0";
  if (type === "bool") return "false";
  if (/^[bi]?vec[234]$/.test(type) || /^mat[234](x[234])?$/.test(type)) return `${type}(0.0)`;
  return null;
}

function functionGraph(source: string, start: number): ParsedGraphs {
    const signature = /^[\t ]*float\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/.exec(source.slice(start));
    if (!signature) return { graphs: [], errors: ["Expected a float function immediately after //graph"] };
    const parameters = signature[2].split(",").map((value) => value.trim()).filter(Boolean);
    if (!parameters.length || !/^(?:in\s+)?(?:lowp\s+|mediump\s+|highp\s+)?float\s+[A-Za-z_]\w*$/.test(parameters[0])) {
      return { graphs: [], errors: ["The graphed function must take a float as its first parameter"] };
    }
    const args = ["graphX"];
    let valid = true;
    for (const parameter of parameters.slice(1)) {
      const parameterMatch = /^(?:in\s+)?(?:lowp\s+|mediump\s+|highp\s+)?([A-Za-z_]\w*)\s+[A-Za-z_]\w*$/.exec(parameter);
      const value = parameterMatch ? zeroValue(parameterMatch[1]) : null;
      if (!value) {
        valid = false;
        break;
      }
      args.push(value);
    }
    if (!valid) return { graphs: [], errors: ["The graphed function has an unsupported additional parameter"] };
    const open = start + signature[0].lastIndexOf("{");
    const close = matchingBrace(source, open);
    if (close < 0) return { graphs: [], errors: ["The graphed function has an unmatched brace"] };
    return {
      graphs: [{
        source: source.slice(start, close + 1),
        call: `${signature[1]}(${args.join(", ")})`,
      }],
      errors: [],
    };
}

function declaresFloat(source: string, name: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\r\n]*/g, "");
  for (const declaration of code.matchAll(/\bfloat\s+([^;]+)/g)) {
    if (declaration[1].split(",").some((part) => new RegExp(`^\\s*${name}\\b`).test(part))) return true;
  }
  return false;
}

function inlineGraph(source: string, markerIndex: number, expression: string, index: number): ParsedGraphs {
  const main = /\bvoid\s+main\s*\(\s*\)\s*\{/.exec(source);
  if (!main) return { graphs: [], errors: ["Inline //graph expressions must be inside main()"] };
  const open = main.index + main[0].lastIndexOf("{");
  const close = matchingBrace(source, open);
  if (close < 0) return { graphs: [], errors: ["main() has an unmatched brace"] };
  if (markerIndex <= open || markerIndex >= close) {
    return { graphs: [], errors: ["Inline //graph expressions must be inside main()"] };
  }
  const prefix = source.slice(open + 1, markerIndex).replaceAll("gl_FragCoord", "graphFragCoord");
  const hasX = declaresFloat(prefix, "x");
  const hasY = declaresFloat(prefix, "y");
  const axes = `${hasX ? "" : "float x = graphX;"}\n  ${hasY ? "" : "float y = graphPosition.y;"}`;
  const name = `graphInlineValue${index}`;
  return {
    graphs: [{
      source: `float ${name}(float graphX) {
  vec4 graphFragCoord = vec4(graphX * u_resolution.x, 0.5 * u_resolution.y, 0.0, 1.0);
  ${axes}
  ${prefix}
  return float(${expression});
}`,
      call: `${name}(graphX)`,
    }],
    errors: [],
  };
}

function parseGraphs(source: string): ParsedGraphs {
  const result: ParsedGraphs = { graphs: [], errors: [] };
  const instructions: Array<{ index: number; expression?: string; functionStart?: number }> = [];
  const marker = /^[\t ]*\/\/\s*graph(?:[\t ]+([^\r\n]*))?[\t ]*(?:\r?\n|$)/gm;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(source))) {
    const expression = match[1]?.trim();
    instructions.push(expression
      ? { index: match.index, expression }
      : { index: match.index, functionStart: marker.lastIndex });
  }
  const trailing = /float\s+([A-Za-z_]\w*)\s*=\s*([^;\r\n]+);\s*\/\/\s*graph\b/g;
  while ((match = trailing.exec(source))) {
    instructions.push({ index: match.index, expression: match[2].trim() });
  }
  instructions.sort((a, b) => a.index - b.index);
  for (const [queueIndex, instruction] of instructions.entries()) {
    const parsed = instruction.expression !== undefined
      ? inlineGraph(source, instruction.index, instruction.expression, result.graphs.length)
      : functionGraph(source, instruction.functionStart as number);
    for (const graph of parsed.graphs) graph.queueIndex = queueIndex;
    result.graphs.push(...parsed.graphs);
    result.errors.push(...parsed.errors);
  }
  return result;
}

export function graphFunction(source: string): GraphFunction | null {
  return parseGraphs(source).graphs[0] ?? null;
}

function graphColor(queueIndex: number): string {
  let hash = 2166136261;
  for (const char of `graph-queue-${queueIndex}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  const hue = (hash >>> 0) % 360;
  const channel = (offset: number) => {
    const value = Math.abs(((hue / 60 + offset) % 6) - 3) - 1;
    return (0.34 + 0.42 * Math.max(0, Math.min(1, value))).toFixed(4);
  };
  return `vec3(${channel(0)}, ${channel(4)}, ${channel(2)})`;
}

function shaderSource(graphs: GraphFunction[]): string {
  const evaluator = graphs.length
    ? graphs.map((graph, index) => `${graph.source}\nfloat graphValue${index}(float graphX) { return ${graph.call}; }`).join("\n")
    : "";
  const layers = graphs.map((graph, index) => `
  float fill${index} = step(graphPosition.y, graphValue${index}(graphPosition.x));
  color = mix(color, ${graphColor(graph.queueIndex ?? index)}, fill${index} * 0.62);`).join("");
  return `${commonFragmentSource}
in vec2 graphPosition;
uniform vec4 limits;
uniform vec2 resolution;
uniform vec2 graphGridSpacing;

${evaluator}

float gridLine(float value, float spacing, float width) {
  float distanceToLine = abs(fract(value / spacing + 0.5) - 0.5) * spacing;
  return 1.0 - step(width, distanceToLine);
}

void main() {
  vec2 span = limits.zw - limits.xy;
  float xGrid = gridLine(graphPosition.x, graphGridSpacing.x, span.x / resolution.x);
  float yGrid = gridLine(graphPosition.y, graphGridSpacing.y, span.y / resolution.y);
  float xAxis = 1.0 - step(span.y / resolution.y * 1.5, abs(graphPosition.y));
  float yAxis = 1.0 - step(span.x / resolution.x * 1.5, abs(graphPosition.x));
  vec3 background = vec3(0.976);
  vec3 gridColor = vec3(0.82);
  vec3 axisColor = vec3(0.2);
  vec3 color = mix(background, gridColor, max(xGrid, yGrid) * 0.6);
  color = mix(color, axisColor, max(xAxis, yAxis));
${layers}
  fragColor = vec4(color, 1.0);
}
`;
}

function compile(gl: WebGLRenderingContext, type: number, source: string): CompiledShader {
  const shader = gl.createShader(type);
  if (!shader) return { shader: null, error: "Could not create the graph shader" };
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return { shader, error: null };
  const error = gl.getShaderInfoLog(shader)?.trim() || "The graph expression did not compile";
  gl.deleteShader(shader);
  return { shader: null, error };
}

export class GraphPanel {
  private readonly root: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly labelsCanvas: HTMLCanvasElement;
  private readonly labelsContext: CanvasRenderingContext2D | null;
  private readonly status: HTMLElement;
  private readonly gl: WebGL2RenderingContext | null;
  private readonly vertexShader: WebGLShader | null;
  private readonly vertexBuffer: WebGLBuffer | null;
  private readonly resizeObserver: ResizeObserver;
  private limits: Limits = { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  private program: WebGLProgram | null = null;
  private source = "";
  private pointer: { x: number; y: number } | null = null;
  private resizePointer: { y: number; size: number } | null = null;
  private heightRatio = 1;

  constructor(root: HTMLElement) {
    this.root = root;
    this.canvas = root.querySelector(".function-graph-canvas") as HTMLCanvasElement;
    this.labelsCanvas = root.querySelector(".function-graph-labels") as HTMLCanvasElement;
    this.labelsContext = this.labelsCanvas.getContext("2d");
    this.status = root.querySelector(".function-graph-status") as HTMLElement;
    this.gl = this.canvas.getContext("webgl2", { antialias: true, preserveDrawingBuffer: true });
    this.vertexShader = this.gl ? compile(this.gl, this.gl.VERTEX_SHADER, vertexSource).shader : null;
    this.vertexBuffer = this.gl?.createBuffer() ?? null;
    if (this.gl && this.vertexBuffer) {
      this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.vertexBuffer);
      this.gl.bufferData(this.gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), this.gl.STATIC_DRAW);
    }
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    if (root.parentElement) this.resizeObserver.observe(root.parentElement);
    root.querySelector<HTMLButtonElement>("[data-graph-collapse]")?.addEventListener("click", () => this.toggle());
    root.querySelector<HTMLButtonElement>("[data-graph-preset='zero-one']")?.addEventListener("click", () => this.setLimits(0, 1));
    root.querySelector<HTMLButtonElement>("[data-graph-preset='negative-one-one']")?.addEventListener("click", () => this.setLimits(-1, 1));
    const handle = root.querySelector<HTMLElement>("[data-graph-resize-handle]");
    handle?.addEventListener("pointerdown", (event) => { this.resizePointer = { y: event.clientY, size: this.canvas.closest<HTMLElement>(".function-graph-plot")?.clientHeight || this.canvas.clientHeight || root.clientWidth }; handle.classList.add("dragging"); handle.setPointerCapture(event.pointerId); });
    handle?.addEventListener("pointermove", (event) => { if (this.resizePointer) { const width = this.root.clientWidth; const max = Math.min(width, this.availablePlotHeight()); const min = Math.min(160, max); const height = Math.max(min, Math.min(max, this.resizePointer.size - (event.clientY - this.resizePointer.y))); this.heightRatio = height / width; this.root.style.setProperty("--graph-height", `${height}px`); } });
    handle?.addEventListener("pointerup", () => { this.resizePointer = null; handle.classList.remove("dragging"); });
    handle?.addEventListener("pointercancel", () => { this.resizePointer = null; handle.classList.remove("dragging"); });
    this.canvas.addEventListener("pointerdown", (event) => {
      this.pointer = { x: event.clientX, y: event.clientY };
      this.canvas.setPointerCapture(event.pointerId);
    });
    this.canvas.addEventListener("pointermove", (event) => this.move(event));
    this.canvas.addEventListener("pointerup", () => (this.pointer = null));
    this.canvas.addEventListener("pointercancel", () => (this.pointer = null));
    this.applyCollapsed(localStorage.getItem("graph_panel_collapsed") === "true");
    this.setProgram([]);
  }

  setSource(source: string): void {
    if (source === this.source) return;
    this.source = source;
    const parsed = parseGraphs(source);
    if (parsed.errors.length) this.setStatus(parsed.errors.join(" | "));
    else this.setStatus(parsed.graphs.length ? "" : "Graph a value with //graph [instruction, e.g. sin(x)]", false);
    this.setProgram(parsed.graphs);
  }

  private setStatus(error: string | null, isError = true): void {
    this.status.hidden = this.root.classList.contains("collapsed");
    this.status.textContent = error ? (isError ? `Graph error: ${error}` : error) : "";
  }

  private setProgram(graphs: GraphFunction[]): void {
    const gl = this.gl;
    if (!gl || !this.vertexShader || !this.vertexBuffer) return;
    let compiled = compile(gl, gl.FRAGMENT_SHADER, shaderSource(graphs));
    if (!compiled.shader && graphs.length) {
      this.setStatus(compiled.error);
      compiled = compile(gl, gl.FRAGMENT_SHADER, shaderSource([]));
    }
    const fragmentShader = compiled.shader;
    if (!fragmentShader) return;
    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, this.vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (graphs.length) this.setStatus(gl.getProgramInfoLog(program)?.trim() || "The graph program did not link");
      gl.deleteProgram(program);
      if (graphs.length) this.setProgram([]);
      return;
    }
    if (this.program) gl.deleteProgram(this.program);
    this.program = program;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vertexBuffer);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    this.render();
  }

  private setLimits(min: number, max: number): void {
    this.limits = { minX: min, maxX: max, minY: min, maxY: max };
    this.render();
  }

  private toggle(): void {
    const collapsed = !this.root.classList.contains("collapsed");
    localStorage.setItem("graph_panel_collapsed", String(collapsed));
    this.applyCollapsed(collapsed);
  }

  private applyCollapsed(collapsed: boolean): void {
    this.root.classList.toggle("collapsed", collapsed);
    const button = this.root.querySelector<HTMLButtonElement>("[data-graph-collapse]");
    if (button) {
      button.textContent = `${collapsed ? "↑" : "↓"} graph`;
      button.title = collapsed ? "Expand graph" : "Collapse graph";
      button.setAttribute("aria-expanded", String(!collapsed));
    }
    if (!collapsed) requestAnimationFrame(() => this.resize());
    this.status.hidden = collapsed;
  }

  private move(event: PointerEvent): void {
    if (!this.pointer) return;
    const width = this.canvas.clientWidth || 1;
    const height = this.canvas.clientHeight || 1;
    const xSpan = this.limits.maxX - this.limits.minX;
    const ySpan = this.limits.maxY - this.limits.minY;
    const dx = (event.clientX - this.pointer.x) / width * xSpan;
    const dy = (event.clientY - this.pointer.y) / height * ySpan;
    this.limits.minX -= dx;
    this.limits.maxX -= dx;
    this.limits.minY += dy;
    this.limits.maxY += dy;
    this.pointer = { x: event.clientX, y: event.clientY };
    this.render();
  }

  private resize(): void {
    if (this.root.classList.contains("collapsed")) return;
    this.root.style.setProperty("--graph-height", `${Math.min(this.root.clientWidth * this.heightRatio, this.availablePlotHeight())}px`);
    const pixelRatio = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(this.canvas.clientWidth * pixelRatio));
    const height = Math.max(1, Math.round(this.canvas.clientHeight * pixelRatio));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const labelsWidth = Math.max(1, Math.round(this.labelsCanvas.clientWidth * pixelRatio));
    const labelsHeight = Math.max(1, Math.round(this.labelsCanvas.clientHeight * pixelRatio));
    if (this.labelsCanvas.width !== labelsWidth || this.labelsCanvas.height !== labelsHeight) {
      this.labelsCanvas.width = labelsWidth;
      this.labelsCanvas.height = labelsHeight;
    }
    this.render();
  }

  private availablePlotHeight(): number {
    const panel = this.root.parentElement;
    const plot = this.root.querySelector<HTMLElement>(".function-graph-plot");
    if (!panel || !plot) return this.root.clientWidth;
    const panelTop = panel.getBoundingClientRect().top;
    const tabsBottom = panel.querySelector<HTMLElement>(".tabs_row")?.getBoundingClientRect().bottom ?? panelTop;
    const graphChrome = this.root.offsetHeight - plot.offsetHeight;
    return Math.max(0, panel.clientHeight - (tabsBottom - panelTop) - graphChrome);
  }

  private format(value: number): string {
    const absolute = Math.abs(value);
    if (absolute < 1e-10) return "0";
    if (absolute >= 1000 || absolute < 0.001) return value.toExponential(2);
    return Number(value.toPrecision(3)).toString();
  }

  private niceSpacing(span: number): number {
    const targetLines = Math.max(3, Math.min(6, Math.floor(this.canvas.clientWidth / 56)));
    const rough = span / targetLines;
    const power = Math.pow(10, Math.floor(Math.log10(rough)));
    const fraction = rough / power;
    const niceFraction = fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10;
    return niceFraction * power;
  }

  private renderLabels(): void {
    const context = this.labelsContext;
    if (!context) return;
    const { minX, maxX, minY, maxY } = this.limits;
    const xSpan = maxX - minX;
    const ySpan = maxY - minY;
    const left = this.canvas.offsetLeft;
    const top = this.canvas.offsetTop;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    const pixelRatio = window.devicePixelRatio || 1;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.clearRect(0, 0, this.labelsCanvas.clientWidth, this.labelsCanvas.clientHeight);
    if (!width || !height || !xSpan || !ySpan) return;
    const fontSize = Math.max(10, Math.min(12, width / 24));
    const fontFamily = getComputedStyle(this.root).getPropertyValue("--font-monospace").trim() || "monospace";
    context.fillStyle = "#222";
    context.font = `${fontSize}px ${fontFamily}`;
    context.textBaseline = "middle";
    context.textAlign = "left";
    context.fillText(this.format(minX), left, top + height + (this.labelsCanvas.clientHeight - top - height) / 2);
    context.textAlign = "right";
    context.fillText(this.format(maxX), left + width, top + height + (this.labelsCanvas.clientHeight - top - height) / 2);
    context.textAlign = "left";
    context.fillText(this.format(maxY), 2, top / 2);
    context.fillText(this.format(minY), 2, top + height + (this.labelsCanvas.clientHeight - top - height) / 2);
    context.textAlign = "center";
    context.font = `italic ${fontSize}px ${fontFamily}`;
    context.fillText("x", left + width / 2, this.labelsCanvas.clientHeight - fontSize / 2);
    context.save();
    context.translate(fontSize / 2 + 2, top + height / 2);
    context.rotate(-Math.PI / 2);
    context.fillText("y", 0, 0);
    context.restore();
    context.font = `${fontSize}px ${fontFamily}`;
    const xAxisY = top + Math.min(1, Math.max(0, (maxY / ySpan))) * height;
    const yAxisX = left + Math.min(1, Math.max(0, (-minX / xSpan))) * width;
    const xSpacing = this.niceSpacing(xSpan);
    const ySpacing = this.niceSpacing(ySpan);
    context.textAlign = "center";
    context.textBaseline = xAxisY > top + fontSize * 1.5 ? "bottom" : "top";
    for (let value = Math.ceil(minX / xSpacing) * xSpacing; value <= maxX + xSpacing * 1e-6; value += xSpacing) {
      if (value <= minX + xSpacing * 0.05 || value >= maxX - xSpacing * 0.05) continue;
      if (Math.abs(value) >= 1e-10) context.fillText(this.format(value), left + (value - minX) / xSpan * width, xAxisY - 3);
    }
    context.textAlign = yAxisX < left + width - fontSize * 3 ? "left" : "right";
    context.textBaseline = "middle";
    for (let value = Math.ceil(minY / ySpacing) * ySpacing; value <= maxY + ySpacing * 1e-6; value += ySpacing) {
      if (value <= minY + ySpacing * 0.05 || value >= maxY - ySpacing * 0.05) continue;
      if (Math.abs(value) >= 1e-10) {
        const offset = context.textAlign === "left" ? 4 : -4;
        context.fillText(this.format(value), yAxisX + offset, top + (maxY - value) / ySpan * height);
      }
    }
  }

  private render(): void {
    const gl = this.gl;
    const program = this.program;
    if (!gl || !program) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(program);
    gl.uniform4f(gl.getUniformLocation(program, "limits"), this.limits.minX, this.limits.minY, this.limits.maxX, this.limits.maxY);
    gl.uniform2f(gl.getUniformLocation(program, "resolution"), this.canvas.width, this.canvas.height);
    gl.uniform2f(gl.getUniformLocation(program, "u_resolution"), this.canvas.width, this.canvas.height);
    gl.uniform2f(
      gl.getUniformLocation(program, "graphGridSpacing"),
      this.niceSpacing(this.limits.maxX - this.limits.minX),
      this.niceSpacing(this.limits.maxY - this.limits.minY),
    );
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    this.renderLabels();
  }
}
