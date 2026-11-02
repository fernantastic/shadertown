export type PointMarker = {
  label: string;
  expression: string;
  circle?: boolean;
  showPoint?: boolean;
  geometry?: "line" | "ray";
  pinExpression?: string;
  vertices?: string[];
  space?: string;
  start: number;
  end: number;
  line: number;
  column: number;
  text: string;
  coordinates?: [number, number];
  coordinateEnd?: number;
  error?: string;
};

export type PointReference = PointMarker & {
  file: string;
  lines: Array<[number, string]>;
};

const drawingAnnotations: Record<string, Pick<PointMarker, "circle" | "geometry" | "showPoint">> = {
  point: { showPoint: true },
  circle: { circle: true },
  "circle-and-point": { circle: true, showPoint: true },
  line: { geometry: "line" },
  ray: { geometry: "ray" },
};

export function drawingAnnotation(text: string): ({ header: string } & Pick<PointMarker, "circle" | "geometry" | "showPoint">) | null {
  const match = /^\/\/\s*([a-z][\w-]*)\b/.exec(text);
  if (!match || !Object.prototype.hasOwnProperty.call(drawingAnnotations, match[1])) return null;
  return { header: match[0], ...drawingAnnotations[match[1]] };
}

export function pointExpressions(expression: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < expression.length; index++) {
    const character = expression[index];
    if (character === "(" || character === "[") depth++;
    else if (character === ")" || character === "]") depth--;
    else if (character === "," && depth === 0) {
      parts.push(expression.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(expression.slice(start).trim());
  return parts;
}

export function pointMarkers(source: string): PointMarker[] {
  const markers: PointMarker[] = [];
  for (const token of source.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g)) {
    const header = drawingAnnotation(token[0]);
    if (!header) continue;
    const start = token.index!;
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const marker: PointMarker = {
      label: "", expression: "", start, end: start + token[0].length,
      line: source.slice(0, start).split("\n").length,
      column: start - lineStart + 1, text: token[0],
    };
    marker.circle = header.circle;
    marker.showPoint = header.showPoint;
    marker.geometry = header.geometry;
    let rest = token[0].slice(header.header.length);
    let arguments_: string[] | undefined;
    const argumentOffset = header.header.length + (marker.geometry ? rest.length - rest.trimStart().length : 0);
    if (marker.geometry) rest = rest.trimStart();
    if (rest.startsWith("(")) {
      let depth = 0;
      let close = -1;
      for (let index = 0; index < rest.length; index++) {
        if (rest[index] === "(") depth++;
        else if (rest[index] === ")" && --depth === 0) { close = index; break; }
      }
      if (close < 0) {
        marker.error = "Expected a closing parenthesis in the drawing annotation.";
        rest = "";
      } else {
        marker.coordinateEnd = argumentOffset + close + 1;
        const coordinates = pointExpressions(rest.slice(1, close));
        if (marker.geometry) arguments_ = coordinates;
        const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
        const values = coordinates.map(Number);
        if (marker.geometry) {
          marker.pinExpression = coordinates.length > 1 ? coordinates[0] || undefined : undefined;
        } else if (coordinates.length === 2 && coordinates.every((value) => number.test(value))) {
          if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
            marker.error = "Point coordinates must be two finite numbers between 0 and 1, measured from the bottom-left.";
          } else marker.coordinates = [values[0], values[1]];
        } else if (coordinates.length <= 2 && coordinates.every(Boolean)) {
          marker.pinExpression = coordinates.length === 2 ? `vec2(${coordinates.join(", ")})` : coordinates[0];
        } else marker.error = "Expected a vec2, vec3, or vec4 expression or two scalar expressions for the pin.";
        rest = rest.slice(close + 1);
      }
    }
    if (marker.geometry) {
      const values = arguments_ ?? [];
      marker.vertices = values.length === 1 ? ["", values[0]] : values;
      marker.expression = marker.vertices[1] ?? "";
      if (!arguments_ || rest.trim().replace(/;\s*$/, "").trim()) marker.error ??= `Use //${marker.geometry}(origin, ${marker.geometry === "ray" ? "direction" : "point, ..."}) with arguments inside the parentheses.`;
      if (!marker.expression || marker.vertices.slice(1).some((value) => !value)) marker.error ??= "Expected a vec2, vec3, or vec4 endpoint or direction.";
      if (marker.vertices.length > (marker.geometry === "ray" ? 2 : 8)) marker.error = marker.geometry === "ray" ? "A ray takes an origin and one direction." : "A line supports at most eight points.";
      marker.vertices = marker.vertices.slice(0, 8);
      marker.label = marker.expression || `(empty ${marker.geometry})`;
      markers.push(marker);
      continue;
    }
    marker.expression = rest.trim().replace(/;\s*$/, "").trim();
    if (marker.circle) {
      let depth = 0;
      for (let index = 0; index < marker.expression.length; index++) {
        const character = marker.expression[index];
        if (character === "(" || character === "[") depth++;
        else if (character === ")" || character === "]") depth--;
        else if (character === "," && depth === 0) {
          marker.space = marker.expression.slice(index + 1).trim();
          marker.expression = marker.expression.slice(0, index).trim();
          if (!marker.space) marker.error = "Expected a vec2, vec3, or vec4 coordinate expression after the comma.";
          break;
        }
      }
    }
    const declaration = /\b(?:float|int|uint|bool|[biu]?vec[234])\s+([A-Za-z_]\w*)\s*(?:=[^;]*)?;\s*$/.exec(source.slice(lineStart, start));
    if (!marker.expression) {
      if (declaration) marker.expression = declaration[1];
      else if (marker.pinExpression && !marker.geometry) marker.expression = marker.pinExpression;
      else marker.error ??= "Provide a drawing expression, or put the annotation after a scalar or vector declaration.";
    }
    marker.label = marker.expression || "(empty point)";
    markers.push(marker);
  }
  return markers;
}

export function pointCoordinateSource(source: string, preserveOperations = false): string {
  const markers = pointMarkers(source);
  for (const marker of markers.reverse()) {
    if (marker.coordinateEnd === undefined || (preserveOperations && (marker.pinExpression || marker.geometry))) continue;
    source = source.slice(0, marker.start) + pointComment(marker, null) + source.slice(marker.end);
  }
  return source;
}

export function pointComment(marker: PointMarker, coordinates: [number, number] | null): string {
  const header = drawingAnnotation(marker.text)!;
  const remainder = marker.text.slice(marker.coordinateEnd ?? header.header.length);
  if (marker.geometry) {
    const values = marker.vertices?.slice(1) ?? [];
    if (coordinates) values.unshift(`vec2(${coordinates.map((value) => Number(value.toFixed(6))).join(", ")})`);
    else if (values.length > 1) values.unshift("");
    return `${header.header}(${values.join(", ")})${remainder}`;
  }
  const suffix = remainder && !/^[\s;]/.test(remainder) ? ` ${remainder}` : remainder;
  const position = coordinates ? `(${coordinates.map((value) => Number(value.toFixed(6))).join(", ")})` : "";
  if (!coordinates && marker.pinExpression && !marker.geometry && !remainder.trim() && marker.expression === marker.pinExpression) return `${header.header} ${marker.expression}`;
  return header.header + position + suffix;
}

export function canvasPointCoordinates(x: number, y: number, rect: { left: number; top: number; width: number; height: number }): [number, number] {
  return [Math.max(0, Math.min(1, (x - rect.left) / rect.width)), Math.max(0, Math.min(1, 1 - (y - rect.top) / rect.height))];
}
