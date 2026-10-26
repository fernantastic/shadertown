export type PointMarker = {
  label: string;
  expression: string;
  circle?: boolean;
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

export function pointMarkers(source: string): PointMarker[] {
  const markers: PointMarker[] = [];
  for (const token of source.matchAll(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g)) {
    const header = /^\/\/\s*point(?:-circle)?\b/.exec(token[0]);
    if (!header) continue;
    const start = token.index!;
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const marker: PointMarker = {
      label: "", expression: "", start, end: start + token[0].length,
      line: source.slice(0, start).split("\n").length,
      column: start - lineStart + 1, text: token[0],
    };
    marker.circle = header[0].endsWith("-circle");
    let rest = token[0].slice(header[0].length);
    if (rest.startsWith("(")) {
      const close = rest.indexOf(")");
      if (close < 0) {
        marker.error = "Expected //point(x, y) expression with a closing parenthesis.";
        rest = "";
      } else {
        marker.coordinateEnd = header[0].length + close + 1;
        const coordinates = rest.slice(1, close).split(",").map((value) => value.trim());
        const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
        const values = coordinates.map(Number);
        if (coordinates.length !== 2 || coordinates.some((value) => !number.test(value)) || values.some((value) => !Number.isFinite(value) || value < 0 || value > 1)) {
          marker.error = "Point coordinates must be two finite numbers between 0 and 1, measured from the bottom-left.";
        } else {
          marker.coordinates = [values[0], values[1]];
        }
        rest = rest.slice(close + 1);
      }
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
          if (!marker.space) marker.error = "Expected a vec2 coordinate expression after the comma.";
          break;
        }
      }
    }
    if (!marker.expression) {
      const declaration = /\b(?:float|int|uint|bool|[biu]?vec[234])\s+([A-Za-z_]\w*)\s*(?:=[^;]*)?;\s*$/.exec(source.slice(lineStart, start));
      if (declaration) marker.expression = declaration[1];
      else marker.error ??= "Use //point expression, or put //point after a scalar or vector declaration.";
    }
    marker.label = marker.expression || "(empty point)";
    markers.push(marker);
  }
  return markers;
}

export function pointCoordinateSource(source: string): string {
  const markers = pointMarkers(source);
  for (const marker of markers.reverse()) {
    if (marker.coordinateEnd === undefined) continue;
    source = source.slice(0, marker.start) + pointComment(marker, null) + source.slice(marker.end);
  }
  return source;
}

export function pointComment(marker: PointMarker, coordinates: [number, number] | null): string {
  const header = /^\/\/\s*point(?:-circle)?\b/.exec(marker.text)!;
  const remainder = marker.text.slice(marker.coordinateEnd ?? header[0].length);
  const suffix = remainder && !/^[\s;]/.test(remainder) ? ` ${remainder}` : remainder;
  const position = coordinates ? `(${coordinates.map((value) => Number(value.toFixed(6))).join(", ")})` : "";
  return header[0] + position + suffix;
}

export function canvasPointCoordinates(x: number, y: number, rect: { left: number; top: number; width: number; height: number }): [number, number] {
  return [Math.max(0, Math.min(1, (x - rect.left) / rect.width)), Math.max(0, Math.min(1, 1 - (y - rect.top) / rect.height))];
}
