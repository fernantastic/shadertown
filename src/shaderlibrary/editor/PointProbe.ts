import { pointMarkers, pointCoordinateSource, canvasPointCoordinates, type PointReference } from "./PointMarkers";

export type PointSource = { source: string; labels: string[]; errors: Array<string | undefined> };
export type PointCompilation = { poll: () => WebGLProgram | null; cancel: () => void };
type PointDraw = (program: WebGLProgram, base: [number, number], size: { width: number; height: number }) => void;

export function instrumentPoints(source: string, disabled = new Set<number>()): PointSource {
  const labels: string[] = [];
  const markers = new Map(pointMarkers(source).map((marker) => [marker.start, marker]));
  const vertexCount = Math.max(1, ...Array.from(markers.values(), (marker) => marker.vertices?.length ?? (marker.pinExpression ? 1 : 0)));
  const errors: Array<string | undefined> = [];
  const globalCaptures: string[] = [];
  let depth = 0;
  const tokens = /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|[{}]|\b(?:gl_FragCoord|vUV|main)\b/g;
  let transformed = source.replace(tokens, (token, offset: number) => {
    if (token === "{") { depth++; return token; }
    if (token === "}") { depth--; return token; }
    if (token.startsWith("/*")) return token;
    if (token.startsWith("//")) {
      const marker = markers.get(offset);
      if (!marker) return token;
      const index = labels.length;
      labels.push(marker.label);
      errors[index] = marker.error;
      if (!marker.expression || (marker.geometry && marker.error)) return "";
      let expression = marker.expression;
      if (disabled.has(index)) return "";
      expression = expression.replace(/\b(gl_FragCoord|vUV)\b/g, (name) => name === "vUV" ? "rouPointUV" : "rouPointCoord");
      const space = (marker.space ?? "rouPointUV")
        .replace(/\b(gl_FragCoord|vUV)\b/g, (name) => name === "vUV" ? "rouPointUV" : "rouPointCoord");
      const rewrite = (value: string) => value.replace(/\b(gl_FragCoord|vUV)\b/g, (name) => name === "vUV" ? "rouPointUV" : "rouPointCoord");
      const vertices = marker.vertices ?? (marker.pinExpression ? [marker.pinExpression] : []);
      const positions = vertices.map((value, vertex) => {
        if (vertex === 0 && !marker.pinExpression) {
          const origin = marker.coordinates ? `vec2(${marker.coordinates.join(", ")})` : "rouPointUV";
          return `rouPointPosition(${index}, 0, ${origin});`;
        }
        return `rouPointPosition(${index}, ${vertex}, vec2((${rewrite(value)})));`;
      }).join(" ");
      const capture = `rouPointCapture(${index}, (${expression}));${marker.circle ? ` rouPointCircle(${index}, vec2((${space})));` : ""} ${positions}`;
      if (depth === 0) { globalCaptures.push(capture); return ""; }
      return capture;
    }
    if (token === "main") return "rouPointUserMain";
    return token === "vUV" ? "rouPointUV" : "rouPointCoord";
  });
  if (!labels.length) return { source: "", labels, errors };
  transformed = transformed
    .replace(/(?:layout\s*\([^)]*\)\s*)?out\s+(?:(?:lowp|mediump|highp)\s+)?vec4\s+(fragColor|fragData)\s*;/g, "vec4 $1;")
    .replace(/\bin\s+vec2\s+rouPointUV\s*;/g, "");
  const overloads: string[] = [];
  for (const [kind, scalar, vector] of [[1, "float", "vec"], [2, "int", "ivec"], [3, "uint", "uvec"], [4, "bool", "bvec"]] as const) {
    for (let size = 1; size <= 4; size++) {
      const type = size === 1 ? scalar : `${vector}${size}`;
      const values = Array.from({ length: 4 }, (_, component) => {
        if (component >= size) return "0u";
        const value = size === 1 ? "value" : `value.${"xyzw"[component]}`;
        return kind === 1 ? `floatBitsToUint(${value})` : kind === 2 ? `uint(${value})` : kind === 4 ? `(${value} ? 1u : 0u)` : value;
      });
      overloads.push(`void rouPointCapture(int index, ${type} value) { rouPointCounts[index]++; if (rouPointOccurrence != 0 && rouPointCounts[index] != rouPointOccurrence) return; rouPointValues[index] = uvec4(${values.join(", ")}); rouPointTypes[index] = uvec4(${size}u, ${kind}u, 1u, 0u); }`);
    }
  }
  const prelude = `
precision highp int;
uniform vec2 rouPointBase;
uniform vec2 rouPointResolution;
vec4 rouPointCoord;
vec2 rouPointUV;
uvec4 rouPointValues[${labels.length}];
uvec4 rouPointTypes[${labels.length}];
vec2 rouPointSpaces[${labels.length}];
int rouPointCounts[${labels.length}];
int rouPointOccurrence;
uvec4 rouPointPositions[${labels.length * vertexCount}];
layout(location = 0) out highp uvec4 rouPointOutput;
${overloads.join("\n")}
void rouPointPosition(int index, int vertex, vec2 value) {
  if (rouPointOccurrence != 0 && rouPointCounts[index] != rouPointOccurrence) return;
  rouPointPositions[index * ${vertexCount} + vertex] = uvec4(floatBitsToUint(value), 1u, 0u);
}
void rouPointCircle(int index, vec2 coordinates) {
  if (rouPointOccurrence != 0 && rouPointCounts[index] != rouPointOccurrence) return;
  if (rouPointTypes[index].x == 1u && rouPointTypes[index].y != 4u) {
    rouPointSpaces[index] = coordinates;
    rouPointTypes[index].w = 1u;
  }
}
`;
  transformed = transformed.replace(/precision\s+(?:lowp|mediump|highp)\s+float\s*;/, (precision) => precision + prelude);
  return {
    labels,
    errors,
    source: transformed + `
void main() {
  rouPointOccurrence = int(gl_FragCoord.x) / ${labels.length * 2};
  vec2 local = mod(gl_FragCoord.xy, 2.0);
  rouPointCoord = vec4(rouPointBase + local, 0.5, 1.0);
  rouPointUV = rouPointCoord.xy / rouPointResolution;
  for (int i = 0; i < ${labels.length}; i++) { rouPointValues[i] = uvec4(0u); rouPointTypes[i] = uvec4(0u); rouPointSpaces[i] = rouPointUV; rouPointCounts[i] = 0; }
  for (int i = 0; i < ${labels.length * vertexCount}; i++) rouPointPositions[i] = uvec4(0u);
  rouPointUserMain();
  ${globalCaptures.join("\n  ")}
  for (int i = 0; i < ${labels.length}; i++) {
    vec2 unitsPerPixel = vec2(length(dFdx(rouPointSpaces[i])), length(dFdy(rouPointSpaces[i])));
    if (rouPointTypes[i].w == 1u) rouPointValues[i].yz = floatBitsToUint(1.0 / (unitsPerPixel * rouPointResolution));
  }
  if (rouPointOccurrence == 0) for (int i = 0; i < ${labels.length}; i++) rouPointTypes[i].z = uint(rouPointCounts[i]);
  int index = (int(gl_FragCoord.x) / 2) % ${labels.length};
  rouPointOutput = uvec4(0u);
  ${Array.from({ length: labels.length }, (_, index) => `if (index == ${index}) { if (gl_FragCoord.y < 2.0) rouPointOutput = rouPointValues[${index}]; else if (gl_FragCoord.y < 4.0) rouPointOutput = rouPointTypes[${index}]; ${Array.from({ length: vertexCount }, (_, vertex) => `else if (gl_FragCoord.y < ${6 + vertex * 2}.0) rouPointOutput = rouPointPositions[${index * vertexCount + vertex}];`).join(" ")} }`).join("\n  ")}
}
`,
  };
}

export type PointSample = { pending?: boolean; warming?: boolean; instances?: PointSample[]; points?: PointReference[]; labels: string[]; pixels?: Uint32Array; error?: string; errors?: Array<string | undefined> };
type PointTarget = {
  texture: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  buffer: WebGLBuffer;
  fence: WebGLSync | null;
  pixels: Uint32Array;
  result: Uint32Array;
  ready: boolean;
  allocated: boolean;
  historyCount: number;
  instances?: PointSample[];
  offset: { x: number; y: number };
  size: { width: number; height: number };
};

export class PointSampler {
  private source = "";
  private rawSource = "";
  private labels: string[] = [];
  private error: string | undefined;
  private errors: Array<string | undefined> = [];
  private captureErrors: Array<string | undefined> = [];
  private program: WebGLProgram | null = null;
  private targets = new Map<string, PointTarget>();
  private maxTextureSize: number;
  private pending: { compilation: PointCompilation; instrumented: PointSource; disabled: Set<number> } | null = null;

  constructor(
    private gl: WebGL2RenderingContext,
    private compile: (source: string) => PointCompilation,
    private release: (program: WebGLProgram) => void,
    private draw: PointDraw,
  ) { this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE); }

  setDraw(draw: PointDraw): void { this.draw = draw; }

  reset(): void {
    this.pending?.compilation.cancel();
    this.pending = null;
    if (this.program) this.release(this.program);
    for (const key of this.targets.keys()) this.releaseSample(key);
    this.program = null;
    this.source = "";
    this.rawSource = "";
    this.labels = [];
    this.error = undefined;
    this.errors = [];
    this.captureErrors = [];
  }

  releaseSample(key: string): void {
    const target = this.targets.get(key);
    if (!target) return;
    const gl = this.gl;
    if (target.fence) gl.deleteSync(target.fence);
    gl.deleteTexture(target.texture);
    gl.deleteFramebuffer(target.framebuffer);
    gl.deleteBuffer(target.buffer);
    this.targets.delete(key);
  }

  sample(source: string, x: number, y: number, size: { width: number; height: number }, request: boolean, key = "cursor") {
    const gl = this.gl;
    if (source !== this.rawSource) {
      const canonical = pointCoordinateSource(source, true);
      if (canonical === this.source) {
        this.rawSource = source;
        const markers = pointMarkers(source);
        this.errors = markers.map((marker, index) => marker.error ?? this.captureErrors[index]);
      } else {
        this.pending?.compilation.cancel();
        this.pending = null;
        this.source = canonical;
        this.rawSource = source;
        this.error = undefined;
        this.captureErrors = [];
        try {
          const instrumented = instrumentPoints(source);
          this.labels = instrumented.labels;
          this.errors = instrumented.errors;
          if (this.labels.length) {
            if (this.labels.length * 2 > this.maxTextureSize) throw new Error("Too many point markers.");
            this.pending = { compilation: this.compile(instrumented.source), instrumented, disabled: new Set() };
          } else {
            if (this.program) this.release(this.program);
            this.program = null;
            for (const key of this.targets.keys()) this.releaseSample(key);
          }
        } catch (error) {
          this.error = error instanceof Error ? error.message : String(error);
          if (!this.labels.length) this.labels = ["point"];
        }
      }
    }
    const pending = this.pending;
    if (pending) {
      try {
        const program = pending.compilation.poll();
        if (program) {
          if (this.program) this.release(this.program);
          for (const key of this.targets.keys()) this.releaseSample(key);
          this.program = program;
          this.pending = null;
        }
      } catch (error) {
        pending.compilation.cancel();
        this.pending = null;
        const message = error instanceof Error ? error.message : String(error);
        const lines = pending.instrumented.source.split("\n");
        const failures = new Map<number, string[]>();
        for (const diagnostic of message.split("\n")) {
          const line = /(?:ERROR:\s*)?0:(\d+):/.exec(diagnostic);
          if (!line) continue;
          const sourceLine = lines[Number(line[1]) - 1] ?? "";
          for (const capture of sourceLine.matchAll(/rouPointCapture\((\d+),/g)) {
            const index = Number(capture[1]);
            if (pending.disabled.has(index)) continue;
            const messages = failures.get(index) ?? [];
            messages.push(diagnostic.replace(/(?:ERROR:\s*)?0:\d+:\s*/, "").trim());
            failures.set(index, messages);
          }
        }
        if (!failures.size) this.error = message;
        else {
          for (const [index, messages] of failures) {
            pending.disabled.add(index);
            this.errors[index] = [...new Set(messages)].join("\n");
            this.captureErrors[index] = this.errors[index];
          }
          try {
            const instrumented = instrumentPoints(source, pending.disabled);
            this.pending = { compilation: this.compile(instrumented.source), instrumented, disabled: pending.disabled };
          } catch (error) {
            this.error = error instanceof Error ? error.message : String(error);
          }
        }
      }
    }
    const result: PointSample = { labels: this.labels, error: this.error, errors: this.errors, pending: !!this.pending };
    if (this.pending || this.error || !this.program || !this.labels.length) return result;
    let target = this.targets.get(key);
    if (target && (target.size.width !== size.width || target.size.height !== size.height)) {
      this.releaseSample(key);
      target = undefined;
    }
    if (!target) {
      if (!request) { result.warming = true; return result; }
      const texture = gl.createTexture();
      const framebuffer = gl.createFramebuffer();
      const buffer = gl.createBuffer();
      if (!texture || !framebuffer || !buffer) {
        if (texture) gl.deleteTexture(texture);
        if (framebuffer) gl.deleteFramebuffer(framebuffer);
        if (buffer) gl.deleteBuffer(buffer);
        result.error = "Could not allocate the point sampler.";
        return result;
      }
      target = { texture, framebuffer, buffer, fence: null, pixels: new Uint32Array(this.labels.length * 160), result: new Uint32Array(this.labels.length * 160), ready: false, allocated: false, historyCount: 0, offset: { x: 0, y: 0 }, size: { ...size } };
      this.targets.set(key, target);
    }
    const historyCapacity = (target: PointTarget) => {
      let executions = 1;
      for (let index = 0; index < this.labels.length; index++) executions = Math.max(executions, target.result[this.labels.length * 16 + index * 8 + 2]);
      return executions > 1 ? Math.min(executions, 64, Math.floor(this.maxTextureSize / (this.labels.length * 2)) - 1) : 0;
    };
    const activeTarget = target;
    const publish = () => {
      const history = historyCapacity(activeTarget);
      result.warming = !activeTarget.ready || activeTarget.historyCount < history || (history > 0 && (activeTarget.instances?.length ?? 0) < history);
      if (!result.warming) { result.pixels = activeTarget.result; result.instances = history ? activeTarget.instances?.slice(0, history) : undefined; }
      else { result.pixels = undefined; result.instances = undefined; }
    };
    publish();
    const previousBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
    if (target.fence) {
      const status = gl.clientWaitSync(target.fence, 0, 0);
      if (status === gl.TIMEOUT_EXPIRED) return result;
      gl.deleteSync(target.fence);
      target.fence = null;
      if (status === gl.WAIT_FAILED) {
        this.error = "Could not read the point sample.";
        result.error = this.error;
        return result;
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, target.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, target.pixels);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, previousBuffer);
      const columns = this.labels.length * 2;
      const width = columns * (target.historyCount + 1);
      const copy = (occurrence: number, pixels: Uint32Array) => {
        for (let index = 0; index < this.labels.length; index++) {
          const from = ((target.offset.y * width) + occurrence * columns + index * 2 + target.offset.x) * 4;
          pixels.set(target.pixels.subarray(from, from + 4), index * 8);
          pixels.set(target.pixels.subarray(from + width * 8, from + width * 8 + 4), columns * 8 + index * 8);
          for (let vertex = 0; vertex < 8; vertex++) {
            const position = from + width * (16 + vertex * 8);
            pixels.set(target.pixels.subarray(position, position + 4), this.labels.length * 32 + index * 64 + vertex * 8);
          }
        }
      };
      copy(0, target.result);
      target.instances = target.historyCount ? Array.from({ length: target.historyCount }, (_, occurrence) => {
        const pixels = target.instances?.[occurrence]?.pixels ?? new Uint32Array(this.labels.length * 160);
        copy(occurrence + 1, pixels);
        return { labels: this.labels, pixels, errors: this.errors };
      }) : undefined;
      target.ready = true;
      publish();
    }
    if (!request) return result;
    const historyCount = Math.max(target.historyCount, historyCapacity(target));
    if (historyCount !== target.historyCount) {
      target.historyCount = historyCount;
      target.pixels = new Uint32Array(this.labels.length * 160 * (historyCount + 1));
      target.allocated = false;
    }
    const width = this.labels.length * 2 * (historyCount + 1);
    const previousDraw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const previousRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const previousViewport = gl.getParameter(gl.VIEWPORT);
    const previousProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const previousVAO = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const previousActive = gl.getParameter(gl.ACTIVE_TEXTURE);
    const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const previousMask = gl.getParameter(gl.COLOR_WRITEMASK);
    const capabilities = [gl.BLEND, gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.RASTERIZER_DISCARD, gl.DITHER];
    const enabled = capabilities.map((capability) => gl.isEnabled(capability));
    const packing = [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS];
    const packValues = packing.map((name) => gl.getParameter(name));
    try {
      capabilities.forEach((capability) => gl.disable(capability));
      gl.colorMask(true, true, true, true);
      gl.bindTexture(gl.TEXTURE_2D, target.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      if (!target.allocated) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, 20, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Point render target is incomplete.");
      gl.viewport(0, 0, width, 20);
      gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array(4));
      const px = Math.max(0, Math.min(size.width - 1, Math.floor(x * size.width)));
      const py = Math.max(0, Math.min(size.height - 1, Math.floor(y * size.height)));
      target.offset = { x: px % 2, y: py % 2 };
      this.draw(this.program, [px - target.offset.x, py - target.offset.y], size);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, target.buffer);
      if (!target.allocated) gl.bufferData(gl.PIXEL_PACK_BUFFER, target.pixels.byteLength, gl.STREAM_READ);
      target.allocated = true;
      packing.forEach((name, index) => gl.pixelStorei(name, index === 0 ? 4 : 0));
      gl.readPixels(0, 0, width, 20, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
      target.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!target.fence) throw new Error("Could not queue the point sample.");
      gl.flush();
    } catch (error) {
      this.error = error instanceof Error ? error.message : String(error);
      result.error = this.error;
    } finally {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, previousDraw);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previousRead);
      gl.viewport(previousViewport[0], previousViewport[1], previousViewport[2], previousViewport[3]);
      gl.useProgram(previousProgram);
      gl.bindVertexArray(previousVAO);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, previousBuffer);
      packing.forEach((name, index) => gl.pixelStorei(name, packValues[index]));
      gl.activeTexture(previousActive);
      gl.bindTexture(gl.TEXTURE_2D, previousTexture);
      gl.colorMask(previousMask[0], previousMask[1], previousMask[2], previousMask[3]);
      capabilities.forEach((capability, index) => enabled[index] ? gl.enable(capability) : gl.disable(capability));
    }
    return result;
  }
}

export type PointTest = {
  key: string;
  label: string;
  error?: string;
  pinned: boolean;
  reference?: PointReference;
  busy: boolean;
  color: string;
};

type PointPin = { x: number; y: number; overlays: PointOverlay[] };
type PointLabel = { text: string; color: string; radius?: [number, number]; negative?: boolean; path?: Array<[number, number]>; details?: boolean };

function pointPositions(sample: PointSample, index: number): Array<[number, number]> {
  const pixels = sample.pixels;
  if (!pixels) return [];
  const floats = new Float32Array(pixels.buffer, pixels.byteOffset, pixels.length);
  const positions: Array<[number, number]> = [];
  for (let vertex = 0; vertex < 8; vertex++) {
    const offset = sample.labels.length * 32 + index * 64 + vertex * 8;
    if (!pixels[offset + 2] || !Number.isFinite(floats[offset]) || !Number.isFinite(floats[offset + 1])) break;
    positions.push([floats[offset], floats[offset + 1]]);
  }
  return positions;
}

function pointRadius(sample: PointSample, index: number, rect: DOMRect): Pick<PointLabel, "radius" | "negative"> | undefined {
  const pixels = sample.pixels;
  if (!pixels) return;
  const offset = index * 8;
  const metadata = sample.labels.length * 16 + offset;
  if (!pixels[metadata + 2] || !pixels[metadata + 3]) return;
  const floats = new Float32Array(pixels.buffer, pixels.byteOffset, pixels.length);
  const kind = pixels[metadata + 1];
  const value = kind === 1 ? floats[offset] : kind === 2 ? new Int32Array(pixels.buffer, pixels.byteOffset, pixels.length)[offset] : pixels[offset];
  const distance = Math.abs(value);
  const radius: [number, number] = [distance * floats[offset + 1] * rect.width, distance * floats[offset + 2] * rect.height];
  if (radius.every((value) => Number.isFinite(value) && value > 0)) return { radius, negative: value < 0 };
}
const pointColors = ["point-color-3", "point-color-0", "point-color-5", "point-color-2", "point-color-4", "point-color-1"];

function pointValue(sample: PointSample, index: number): string | null {
  const pixels = sample.pixels;
  if (!pixels) return null;
  const valueOffset = index * 8;
  const metadataOffset = sample.labels.length * 16 + valueOffset;
  if (!pixels[metadataOffset + 2]) return "(not reached / discarded)";
  const size = pixels[metadataOffset];
  const kind = pixels[metadataOffset + 1];
  const floats = new Float32Array(pixels.buffer, pixels.byteOffset, pixels.length);
  const ints = new Int32Array(pixels.buffer, pixels.byteOffset, pixels.length);
  const components = Array.from({ length: size }, (_, component) => {
    const offset = valueOffset + component;
    if (kind === 4) return pixels[offset] ? "true" : "false";
    if (kind === 2) return String(ints[offset]);
    if (kind === 3) return String(pixels[offset]);
    const value = floats[offset];
    return Number.isFinite(value) ? String(Number(value.toFixed(4))) : String(value);
  });
  return `(${components.join(", ")})`;
}

class PointOverlay {
  readonly element = document.createElement("div");
  private dot = document.createElement("span");
  private values = document.createElement("pre");
  private dotPosition: Animation;
  private circlesPosition: Animation;
  private valuesPosition: Animation;
  private offset: number;
  private lines: HTMLSpanElement[] = [];
  private color: string | null = null;
  private circles = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  private shapes = document.createElementNS("http://www.w3.org/2000/svg", "g");
  private markers = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
  private positions = new WeakMap<Animation, [number, number]>();
  private valueSize = { width: 0, height: 0 };
  private valueObserver = new ResizeObserver((entries) => {
    const box = entries[0]?.borderBoxSize?.[0];
    if (box) this.valueSize = { width: box.inlineSize, height: box.blockSize };
  });

  constructor(private pinned = false) {
    this.element.className = pinned ? "point-probe point-probe-pinned" : "point-probe";
    this.dot.className = "point-probe-dot";
    this.values.className = "point-probe-values";
    this.element.hidden = true;
    this.circles.classList.add("point-probe-circles");
    this.markers.append(this.dot);
    this.circles.append(this.shapes, this.markers);
    this.element.append(this.circles, this.values);
    document.body.insertBefore(this.element, pinned ? document.querySelector(".point-probe:not(.point-probe-pinned)") : null);
    this.valueObserver.observe(this.values);
    this.dotPosition = this.dot.animate([{ left: "0px", top: "0px" }], { duration: 1, fill: "both" });
    this.valuesPosition = this.values.animate([{ left: "0px", top: "0px" }], { duration: 1, fill: "both" });
    this.circlesPosition = this.circles.animate([{ left: "0px", top: "0px" }], { duration: 1, fill: "both" });
    this.circlesPosition.pause();
    this.dotPosition.pause();
    this.valuesPosition.pause();
    this.offset = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--point-probe-offset"));
  }

  private attribute(element: Element, name: string, value: string): void {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  }

  private position(animation: Animation, x: number, y: number): void {
    const previous = this.positions.get(animation);
    if (previous?.[0] === x && previous[1] === y) return;
    this.positions.set(animation, [x, y]);
    (animation.effect as KeyframeEffect).setKeyframes({ left: [`${x}px`, `${x}px`], top: [`${y}px`, `${y}px`] });
  }

  show(labels: PointLabel[], x: number, y: number, rect: DOMRect): void {
    const details = labels.filter((label) => label.details !== false);
    this.attribute(this.markers, "visibility", details.length ? "visible" : "hidden");
    this.attribute(this.circles, "viewBox", `0 0 ${rect.width} ${rect.height}`);
    this.attribute(this.circles, "width", String(rect.width));
    this.attribute(this.circles, "height", String(rect.height));
    this.attribute(this.markers, "width", String(rect.width));
    this.attribute(this.markers, "height", String(rect.height));
    this.position(this.circlesPosition, rect.left, rect.top);
    const circles = labels.filter((label) => label.radius || label.path);
    while (this.shapes.childElementCount > circles.length) this.shapes.lastElementChild!.remove();
    circles.forEach((label, index) => {
      let circle: Element | null = this.shapes.children.item(index);
      const tag = label.path ? "polyline" : "ellipse";
      if (circle && circle.localName !== tag) { circle.remove(); circle = null; }
      if (!circle) {
        circle = document.createElementNS("http://www.w3.org/2000/svg", tag);
        this.shapes.insertBefore(circle, this.shapes.children[index] ?? null);
      }
      this.attribute(circle, "class", label.negative ? `${label.color} point-probe-negative` : label.color);
      if (label.path) {
        this.attribute(circle, "points", label.path.map(([px, py]) => `${px - rect.left},${py - rect.top}`).join(" "));
        return;
      }
      this.attribute(circle, "cx", String(x - rect.left));
      this.attribute(circle, "cy", String(y - rect.top));
      this.attribute(circle, "rx", String(label.radius![0]));
      this.attribute(circle, "ry", String(label.radius![1]));
    });
    while (this.lines.length > labels.length) this.lines.pop()!.remove();
    labels.forEach((label, index) => {
      let line = this.lines[index];
      if (!line) {
        line = document.createElement("span");
        this.lines.push(line);
        this.values.append(line);
      }
      if (line.hidden !== (label.details === false)) line.hidden = label.details === false;
      const text = label.text + (line.hidden || label === details[details.length - 1] ? "" : "\n");
      if (line.textContent !== text) line.textContent = text;
      if (line.className !== label.color) line.className = label.color;
    });
    if (this.pinned && labels[0]?.color !== this.color) {
      if (this.color) this.element.classList.remove(this.color);
      this.color = labels[0]?.color ?? null;
      if (this.color) this.element.classList.add(this.color);
    }
    if (this.element.hidden) this.element.hidden = false;
    const hideValues = !details.length || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
    if (this.values.hidden !== hideValues) this.values.hidden = hideValues;
    if (details.length) this.position(this.dotPosition, x - rect.left, y - rect.top);
    if (!hideValues) {
      const size = this.valueSize;
      const left = Math.max(0, Math.min(x, window.innerWidth - size.width));
      const top = y + size.height + this.offset < window.innerHeight ? y + this.offset : Math.max(0, y - size.height - this.offset);
      this.position(this.valuesPosition, left, top);
    }
  }

  hide(): void { if (!this.element.hidden) this.element.hidden = true; }

  dispose(): void {
    this.valueObserver.disconnect();
    this.circlesPosition.cancel();
    this.dotPosition.cancel();
    this.valuesPosition.cancel();
    this.element.remove();
  }
}

export class PointProbe {
  readonly tests: PointTest[] = [];
  pinning: string | null = null;
  private cursor = new PointOverlay();
  private pins = new Map<string, PointPin>();
  private pointer: { x: number; y: number } | null = null;
  private lastSample = 0;
  private lastScope = "";
  private panelState = "";
  private actionErrors = new Map<string, string>();
  private busy = new Map<string, symbol>();

  constructor(
    private canvas: HTMLCanvasElement,
    private presentation: () => { image: DOMRect; visible: DOMRect },
    private enabled: () => boolean,
    private sample: (x: number, y: number, request: boolean, key: string) => PointSample,
    private release: (key: string) => void,
    private scope: () => string,
    private changed: () => void,
    private actions: {
      select: (reference: PointReference) => Promise<void>;
      edit: (reference: PointReference, coordinates: [number, number] | null) => Promise<void>;
    },
  ) {
    canvas.addEventListener("pointermove", (event) => { this.pointer = { x: event.clientX, y: event.clientY }; });
    canvas.addEventListener("pointerleave", () => { this.pointer = null; this.cursor.hide(); });
    window.addEventListener("blur", () => { this.pointer = null; this.cursor.hide(); this.cancelPinning(); });
    window.addEventListener("keydown", (event) => { if (event.key === "Escape") this.cancelPinning(); });
    canvas.addEventListener("pointerdown", (event) => {
      if (!this.pinning || !this.enabled()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    canvas.addEventListener("click", (event) => {
      if (!this.pinning || !this.enabled()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const { image: rect, visible } = this.presentation();
      if (!rect.width || !rect.height || !visible.width || !visible.height || event.clientX < visible.left || event.clientX >= visible.right || event.clientY < visible.top || event.clientY >= visible.bottom) return;
      const key = this.pinning;
      const coordinates = canvasPointCoordinates(event.clientX, event.clientY, rect);
      const test = this.tests.find((test) => test.key === key);
      if (test?.reference) {
        this.runAction(key, () => this.actions.edit(test.reference!, coordinates));
      }
      this.cancelPinning();
      this.changed();
    }, true);
  }

  togglePin(key: string): void {
    if (this.busy.has(key)) return;
    const test = this.tests.find((test) => test.key === key);
    if (!test?.reference) return;
    if (test.pinned) {
      this.cancelPinning();
      this.runAction(key, () => this.actions.edit(test.reference!, null));
      return;
    }
    if (this.pinning === key) {
      this.cancelPinning();
    } else {
      this.pinning = key;
      this.canvas.classList.add("point-probe-pinning");
    }
    this.changed();
  }

  selectPoint(key: string): void {
    const reference = this.tests.find((test) => test.key === key)?.reference;
    if (reference) this.runAction(key, () => this.actions.select(reference));
  }

  private runAction(key: string, action: () => Promise<void>): void {
    if (this.busy.has(key)) return;
    const scope = this.scope();
    const token = Symbol();
    this.busy.set(key, token);
    this.actionErrors.delete(key);
    void action().catch((error) => {
      if (scope === this.scope() && this.busy.get(key) === token) this.actionErrors.set(key, error instanceof Error ? error.message : String(error));
    }).finally(() => {
      if (this.busy.get(key) === token) this.busy.delete(key);
      this.changed();
    });
    this.changed();
  }

  private cancelPinning(): void {
    if (!this.pinning) return;
    this.pinning = null;
    this.canvas.classList.remove("point-probe-pinning");
    this.changed();
  }

  prepare(): void {
    if (this.enabled()) this.sample(0.5, 0.5, false, "cursor");
  }

  update(): void {
    const scope = this.scope();
    if (scope !== this.lastScope) {
      this.lastScope = scope;
      for (const [key, pin] of this.pins) { pin.overlays.forEach((overlay) => overlay.dispose()); this.release(key); }
      this.pins.clear();
      this.tests.length = 0;
      this.actionErrors.clear();
      this.busy.clear();
      this.cancelPinning();
    }
    if (!this.enabled()) {
      this.cursor.hide();
      for (const pin of this.pins.values()) pin.overlays.forEach((overlay) => overlay.hide());
      this.cancelPinning();
      return;
    }
    const { image: rect, visible } = this.presentation();
    if (!rect.width || !rect.height || !visible.width || !visible.height) {
      this.cursor.hide();
      for (const pin of this.pins.values()) pin.overlays.forEach((overlay) => overlay.hide());
      return;
    }
    const pointer = this.pointer;
    const hovered = pointer && pointer.x >= visible.left && pointer.x < visible.right && pointer.y >= visible.top && pointer.y < visible.bottom;
    const now = performance.now();
    const request = now - this.lastSample >= 1000 / 30;
    if (request) this.lastSample = now;
    const coordinates = hovered ? canvasPointCoordinates(pointer.x, pointer.y, rect) : [0.5, 0.5];
    const result = this.sample(coordinates[0], coordinates[1], !!hovered && request, "cursor");
    const occurrences = new Map<string, number>();
    const keys = result.labels.map((label) => {
      const occurrence = occurrences.get(label) ?? 0;
      occurrences.set(label, occurrence + 1);
      return JSON.stringify([label, occurrence]);
    });
    for (const [key, pin] of this.pins) {
      if (keys.includes(key)) continue;
      pin.overlays.forEach((overlay) => overlay.dispose());
      this.pins.delete(key);
      this.release(key);
      if (this.pinning === key) this.cancelPinning();
    }
    if (this.pinning && !keys.includes(this.pinning)) this.cancelPinning();
    if (result.pending) {
      if (this.tests.some((test) => !test.pinned && !keys.includes(test.key))) this.cursor.hide();
      return;
    }
    for (const [index, key] of keys.entries()) {
      const reference = result.points?.[index];
      let pin = this.pins.get(key);
      const location = reference?.coordinates ?? (reference?.pinExpression || reference?.geometry ? hovered ? coordinates : [pin?.x ?? 0.5, pin?.y ?? 0.5] : undefined);
      if (location) {
        if (!pin) {
          pin = { x: location[0], y: location[1], overlays: [] };
          this.pins.set(key, pin);
        }
        pin.x = location[0];
        pin.y = location[1];
      } else if (pin) {
        pin.overlays.forEach((overlay) => overlay.dispose());
        this.pins.delete(key);
        this.release(key);
      }
    }
    this.tests.splice(0, this.tests.length, ...result.labels.map((label, index) => ({
      key: keys[index], label, error: result.errors?.[index] ?? result.error ?? result.points?.[index]?.error ?? this.actionErrors.get(keys[index]),
      pinned: !!(result.points?.[index]?.coordinates || result.points?.[index]?.pinExpression), reference: result.points?.[index], busy: this.busy.has(keys[index]),
      color: pointColors[index % pointColors.length],
    })));
    const cursorLines: PointLabel[] = [];
    const pinnedSamples = new Map<string, PointSample>();
    for (const [index, test] of this.tests.entries()) {
      if (!result.warming && !test.pinned && !test.error && !test.reference?.geometry) {
        for (const instance of result.instances ?? [result]) {
          if (!instance.pixels?.[instance.labels.length * 16 + index * 8 + 2]) continue;
          const value = pointValue(instance, index);
          cursorLines.push({ text: `${test.label.slice(0, 5)} ${value ?? "(sampling...)"}`, color: test.color, ...pointRadius(instance, index, rect), details: test.reference?.showPoint ?? !test.reference?.circle });
        }
      }
      const pin = this.pins.get(test.key);
      if (!pin) continue;
      const reference = result.points?.[index];
      const location = `${pin.x},${pin.y}`;
      const sampled = !test.pinned || (reference?.pinExpression && hovered) ? result : pinnedSamples.get(location) ?? this.sample(pin.x, pin.y, request, test.key);
      if (sampled !== result) pinnedSamples.set(location, sampled);
      const pinned = sampled;
      if (pinned.pending || (pinned.warming && !pinned.error && !test.error)) {
        if (!test.pinned && !hovered) pin.overlays.forEach((overlay) => overlay.hide());
        continue;
      }
      test.error = pinned.errors?.[index] ?? pinned.error ?? test.error;
      const instances = pinned.instances ?? [pinned];
      while (pin.overlays.length > instances.length) pin.overlays.pop()!.dispose();
      for (const [occurrence, instance] of instances.entries()) {
        const overlay = pin.overlays[occurrence] ?? (pin.overlays[occurrence] = new PointOverlay(true));
        const positions = pointPositions(instance, index);
        const origin = test.pinned ? positions[0] : positions.length ? [pin.x, pin.y] : undefined;
        const x = rect.left + (origin?.[0] ?? pin.x) * rect.width;
        const y = rect.top + (1 - (origin?.[1] ?? pin.y)) * rect.height;
        let path = reference?.geometry ? positions.map(([px, py]): [number, number] => [rect.left + px * rect.width, rect.top + (1 - py) * rect.height]) : undefined;
        if (path?.length && !test.pinned) path[0] = [x, y];
        if (reference?.geometry === "ray" && origin && positions[1]) {
          const dx = positions[1][0] * rect.width;
          const dy = positions[1][1] * rect.height;
          const length = Math.hypot(dx, dy);
          if (length > 0) {
            const distance = (Math.hypot(rect.width, rect.height) + Math.hypot(x - rect.left, y - rect.top)) / length;
            path = [[x, y], [x + dx * distance, y - dy * distance]];
          } else path = [[x, y], [x, y]];
        }
        if ((pinned.instances && !instance.pixels?.[instance.labels.length * 16 + index * 8 + 2]) || (!test.pinned && !hovered) || test.error || ((reference?.pinExpression || reference?.geometry) && !origin)) overlay.hide();
        else overlay.show([{ text: `${test.label.slice(0, 5)} ${pointValue(instance, index) ?? "(sampling...)"}`, color: test.color, ...pointRadius(instance, index, rect), path, details: reference?.showPoint ?? (!reference?.circle && !reference?.geometry) }], x, y, visible);
      }
    }
    if (hovered && cursorLines.length) this.cursor.show(cursorLines, pointer.x, pointer.y, visible);
    else if (!result.warming || !hovered) this.cursor.hide();
    const panelState = JSON.stringify([this.tests.map(({ key, label, error, pinned, busy, color, reference }) => [key, label, error, pinned, busy, color, reference?.line]), this.pinning]);
    if (panelState !== this.panelState) { this.panelState = panelState; this.changed(); }
  }
}
