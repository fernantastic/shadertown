/**
 * Turning a number in the shader into something you can drag.
 *
 * Two mechanisms, one gesture. Where the value can legally be a uniform, it is
 * *promoted* to one — the literal is replaced by a `uniform float`, the shader
 * recompiles once, and from then on dragging just writes to the tweak group.
 * That means no recompiling while you drag, and the value arrives in the panel
 * as an ordinary uniform: keyframable on a timeline, saved per variation,
 * persisted in tweaks.json. The tweak group stays the single source of truth.
 *
 * Where it can't (a `#define`, an array size, a `const` initialiser — all read
 * before any uniform exists), we fall back to rewriting the literal in place
 * and recompiling, which is slower to drag but is the only option for the
 * numbers that shape the shader's structure.
 *
 * Pure functions over text: no editor, no DOM. ScrubberWidget drives them.
 */

import { scanShaderComments, scanUniformDeclarations } from "../shaderDeclarations";
import { drawingAnnotation } from "./PointMarkers";

/** A numeric literal found in the source, located for editing. */
export interface NumericLiteral {
  /** 1-based, matching Monaco's line/column convention. */
  line: number;
  startCol: number;
  endCol: number;
  text: string;
  value: number;
  /** False when the value must stay a compile-time constant. */
  promotable: boolean;
}

/** Numeric literals, magnitude only. A leading sign is decided separately by
 *  {@link signStart}, because `-0.5` and `x-0.5` look identical to a regex. */
const NUMBER_RE = /(?<![\w.])(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?(?![\w.])/g;

/**
 * Where a literal really starts, once a unary minus is taken into account.
 *
 * The sign has to be *part of* the literal, not left sitting in front of it.
 * Scrubbing the magnitude of `-0.5` past zero writes `-` + `-0.3` — the `--`
 * that GLSL then rejects with "l-value required (can't modify a const)", or
 * silently reads as a pre-decrement where it happens to parse.
 *
 * Telling a sign from a subtraction is mostly a question of what precedes the
 * minus: after a value (`x`, `2.0`, `)`, `]`) it subtracts, and anywhere else —
 * an operator, a comma, an open bracket, the start of the line — it signs.
 *
 * Two cases look like the first but mean the second. `#define STEPS -8` is not
 * an expression at all: the name before the minus is what is being defined.
 * And `return -1.0` puts a keyword there rather than a variable. Both are
 * exactly where the `--` shows up, since a `#define` body and a `const` are
 * also the values that cannot be promoted and so get rewritten in place.
 */
const SIGN_AFTER = new Set(["return", "case"]);

function signStart(lineText: string, start: number): number {
  let i = start - 1;
  while (i >= 0 && /\s/.test(lineText[i])) i--;
  if (i < 0 || lineText[i] !== "-") return start;

  let j = i - 1;
  while (j >= 0 && /\s/.test(lineText[j])) j--;
  if (j < 0) return i;
  // A preprocessor line's body is not an expression.
  if (lineText.trimStart().startsWith("#")) return i;

  const ch = lineText[j];
  if (!/[\w.)\]]/.test(ch)) return i; // operator, comma, open bracket
  if (ch === ")" || ch === "]" || ch === ".") return start; // a value

  // A word: a variable subtracts, a keyword signs.
  let w = j;
  while (w >= 0 && /\w/.test(lineText[w])) w--;
  return SIGN_AFTER.has(lineText.slice(w + 1, j + 1)) ? i : start;
}

/** Where a line's code ends and a `//` comment begins. */
function codeEndOf(line: string): number {
  const graph = debugExpressionStart(line);
  if (graph !== null) {
    const i = line.indexOf("//", graph);
    return i === -1 ? line.length : i;
  }
  const i = line.indexOf("//");
  return i === -1 ? line.length : i;
}

function debugExpressionStart(line: string): number | null {
  const marker = /^[\t ]*\/\/\s*graph[\t ]+/.exec(line);
  if (marker) return marker[0].length;
  const comment = line.indexOf("//");
  const drawing = comment < 0 ? null : drawingAnnotation(line.slice(comment));
  return drawing ? comment + drawing.header.length : null;
}

/**
 * Whether a literal on this line can become a uniform.
 *
 * Conservative on purpose: a wrong "yes" produces a shader that fails to
 * compile, a wrong "no" just means you scrub the literal instead.
 */
function isPromotable(line: string, startCol: number): boolean {
  const debug = debugExpressionStart(line);
  if (debug !== null && startCol - 1 >= debug) return false;
  const trimmed = line.trimStart();

  // Preprocessor lines are resolved before compilation, so a uniform is
  // meaningless there — #define, #if, #version, and our own #include.
  if (trimmed.startsWith("#")) return false;

  // `const` initialisers must be constant expressions.
  if (/\bconst\b/.test(line.slice(0, startCol))) return false;

  if (/\b(?:int|uint)\s+\w+\s*=\s*$/.test(line.slice(0, startCol - 1))) return false;

  // Array sizes must be constant: `float xs[8];`, `vec3 v[MAX];`.
  const before = line.slice(0, startCol - 1);
  const after = line.slice(startCol - 1);
  const openBracket = before.lastIndexOf("[");
  if (openBracket !== -1) {
    const closed = before.indexOf("]", openBracket);
    if (closed === -1 && after.includes("]")) return false;
  }

  // A layout qualifier's numbers are compile-time too.
  if (/\blayout\s*\(/.test(line)) return false;

  return true;
}

/** The numeric literal at a position, or null. Columns are 1-based. */
export function literalAt(
  lineText: string,
  line: number,
  column: number,
): NumericLiteral | null {
  const codeEnd = codeEndOf(lineText);
  NUMBER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = NUMBER_RE.exec(lineText)) !== null) {
    const end = m.index + m[0].length;
    if (m.index >= codeEnd) break; // inside a trailing comment
    // A unary minus belongs to the literal, so the popup covers it and every
    // rewrite replaces it rather than writing a second sign in front of it.
    const graph = debugExpressionStart(lineText);
    const expression = graph === null || m.index < graph
      ? lineText
      : " ".repeat(graph) + lineText.slice(graph);
    const start = signStart(expression, m.index);
    const signed = start !== m.index;
    // Monaco columns are 1-based, and a click at the very end of the token
    // should still count as being on it.
    const startCol = start + 1;
    const endCol = end + 1;
    if (column >= startCol && column <= endCol) {
      // Normalised: `- 0.5` reports as `-0.5`, and writing it back closes the
      // gap. The span is what matters, and it still covers both characters.
      const text = signed ? `-${m[0]}` : m[0];
      return {
        line,
        startCol,
        endCol,
        text,
        value: parseFloat(text),
        promotable: isPromotable(lineText, startCol),
      };
    }
  }
  return null;
}

/** A sensible starting range for a freshly promoted value. */
export function inferRange(value: number): { min: number; max: number } {
  if (value === 0) return { min: 0, max: 1 };
  if (value > 0) return { min: 0, max: round(value * 2) };
  return { min: round(value * 2), max: 0 };
}

/** Trim float noise so generated annotations stay readable. */
function round(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/** Format a number back into GLSL, keeping floats unambiguous. */
export function formatFloat(n: number): string {
  const r = round(n);
  return Number.isInteger(r) ? `${r}.0` : String(r);
}

/** First `u_paramN` not already present in the source. */
export function nextParamName(source: string): string {
  let i = 1;
  while (new RegExp(`\\bu_param${i}\\b`).test(source)) i++;
  return `u_param${i}`;
}

/**
 * Where a new `uniform` declaration should go: after the last preprocessor
 * line at the top of the file, so it lands below `#include`s (whose contents
 * the declaration may reference) but above the code.
 */
export function declarationLineIndex(lines: string[]): number {
  let insertAt = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t.startsWith("#") || t === "" || t.startsWith("//")) {
      if (t.startsWith("#")) insertAt = i + 1;
      continue;
    }
    break;
  }
  return insertAt;
}

export interface PromotionResult {
  source: string;
  name: string;
  min: number;
  max: number;
}

/**
 * Replace a literal with a new uniform and declare it.
 *
 * The declaration carries the same `// <default> [min, max]` annotation the
 * library already uses for hand-written uniforms, so UniformParser turns it
 * into a panel control with no extra wiring — and the annotation stays the
 * value's home if the tweaks.json is ever deleted.
 */
function literalUniformExpression(literal: NumericLiteral, name: string): string {
  return /[.eEfF]/.test(literal.text) ? name : `int(floor(${name} + 0.5))`;
}

export function promoteLiteral(
  source: string,
  literal: NumericLiteral,
  name = nextParamName(source),
): PromotionResult {
  const { min, max } = inferRange(literal.value);
  const lines = source.split("\n");

  const lineIdx = literal.line - 1;
  const line = lines[lineIdx];
  lines[lineIdx] =
    line.slice(0, literal.startCol - 1) + literalUniformExpression(literal, name) + line.slice(literal.endCol - 1);

  const decl = `uniform float ${name}; // ${formatFloat(literal.value)} [${min}, ${max}]`;
  lines.splice(declarationLineIndex(lines), 0, decl);

  return { source: lines.join("\n"), name, min, max };
}

/** Rewrite a literal in place — the fallback for values that can't be uniforms. */
export function replaceLiteral(
  source: string,
  literal: NumericLiteral,
  value: number,
): { source: string; text: string } {
  const lines = source.split("\n");
  const lineIdx = literal.line - 1;
  const line = lines[lineIdx];
  // Keep an integer-looking literal integral: `#define STEPS 86` must not
  // become `86.0`, which would not compile where an int is expected.
  const isInt = !/[.eEfF]/.test(literal.text);
  const text = isInt ? String(Math.round(value)) : formatFloat(value);
  lines[lineIdx] =
    line.slice(0, literal.startCol - 1) + text + line.slice(literal.endCol - 1);
  return { source: lines.join("\n"), text };
}

/** Rename a promoted uniform everywhere it appears, declaration included. */
export function renameUniform(
  source: string,
  from: string,
  to: string,
): string {
  return source.replace(new RegExp(`\\b${from}\\b`, "g"), to);
}

/** Rewrite a uniform declaration's annotated range, so the panel's slider
 *  bounds survive a reload (and a deleted tweaks.json). */
export function setUniformRange(
  source: string,
  name: string,
  min: number,
  max: number,
): string {
  const declaration = scanUniformDeclarations(source).find(item => item.name === name && item.comment);
  if (!declaration?.comment) return source;
  const match = declaration.comment.match(/^(\/\/[^\S\r\n]*)([^\[\r\n]*)(?:\[[^\]\r\n]*\])?/);
  if (!match) return source;
  const [annotation, head, value] = match;
  return source.slice(0, declaration.commentStart) +
    `${head}${value.trim() || "0.0"} [${min}, ${max}]` +
    source.slice(declaration.commentStart + annotation.length);
}

// Vector constructors

/** A `vecN(...)` constructor whose arguments are all numeric literals. */
export interface VectorLiteral {
  line: number;
  startCol: number;
  endCol: number;
  /** "vec2" | "vec3" | "vec4" */
  ctor: string;
  values: number[];
  promotable: boolean;
}

const VEC_RE = /\b(vec2|vec3|vec4)\s*\(([^()]*)\)/g;

/**
 * The vector constructor at a position, if every argument is a plain number.
 *
 * A `vec3(a, b, sin(t))` is deliberately rejected: only part of it is a
 * constant, so there is nothing coherent to promote. Nested parens are
 * excluded by the pattern itself.
 */
export function vectorAt(
  lineText: string,
  line: number,
  column: number,
): VectorLiteral | null {
  const codeEnd = codeEndOf(lineText);
  VEC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VEC_RE.exec(lineText)) !== null) {
    if (m.index >= codeEnd) break;
    const startCol = m.index + 1;
    const endCol = m.index + m[0].length + 1;
    if (column < startCol || column > endCol) continue;

    const args = m[2].split(",").map((a) => a.trim());
    const want = Number(m[1].slice(3));
    // A single-argument constructor (`vec3(0.5)`) is valid GLSL but expands to
    // all components; treat only the explicit form as a vector target.
    if (args.length !== want) return null;
    if (!args.every((a) => /^-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?$/.test(a))) {
      return null;
    }

    return {
      line,
      startCol,
      endCol,
      ctor: m[1],
      values: args.map(parseFloat),
      promotable: isPromotable(lineText, startCol),
    };
  }
  return null;
}

/**
 * Replace a `vecN(...)` with a single `uniform vecN`.
 *
 * One uniform rather than N floats, because UniformParser already expands a
 * vecN into per-component sliders — and into a colour picker when the name
 * contains "col". Promoting to one declaration therefore gets both behaviours
 * from the code that already exists, and leaves the value as a single
 * keyframable entity in the panel rather than three unrelated rows.
 */
export function promoteVector(
  source: string,
  vec: VectorLiteral,
  name = nextParamName(source),
): PromotionResult {
  const spread = Math.max(...vec.values.map((v) => Math.abs(v)));
  // Components in 0..1 are almost always a colour or a normalised factor.
  const max = spread <= 1 ? 1 : round(spread * 2);
  const min = vec.values.some((v) => v < 0) ? -max : 0;

  const lines = source.split("\n");
  const lineIdx = vec.line - 1;
  const line = lines[lineIdx];
  lines[lineIdx] =
    line.slice(0, vec.startCol - 1) + name + line.slice(vec.endCol - 1);

  const args = vec.values.map(formatFloat).join(", ");
  const decl = `uniform ${vec.ctor} ${name}; // (${args}) [${min}, ${max}]`;
  lines.splice(declarationLineIndex(lines), 0, decl);

  return { source: lines.join("\n"), name, min, max };
}

// Preview uniform

/**
 * The stand-in uniform a scrub drives while the popup is open.
 *
 * Declared `no-edit`, which keeps it out of the tweaks panel and out of the
 * tweak group entirely — Experiment.setUniform then falls straight through to
 * the canvas, so a drag reaches the shader immediately. It exists only in the
 * source we hand the compiler; the editor buffer never sees it.
 */
export const PREVIEW_UNIFORM = "u_scrub_preview";

/** Source to compile while scrubbing a scalar: the literal stands in as a
 *  uniform so dragging needs no recompile, without touching the buffer. */
export function previewSourceForLiteral(
  source: string,
  literal: NumericLiteral,
  min: number,
  max: number,
): string {
  const lines = source.split("\n");
  const idx = literal.line - 1;
  const line = lines[idx];
  lines[idx] =
    line.slice(0, literal.startCol - 1) +
    literalUniformExpression(literal, PREVIEW_UNIFORM) +
    line.slice(literal.endCol - 1);
  lines.splice(
    declarationLineIndex(lines),
    0,
    `uniform float ${PREVIEW_UNIFORM}; // ${formatFloat(literal.value)} [${min}, ${max}] no-edit`,
  );
  return lines.join("\n");
}

/** The same, for a vecN constructor. */
export function previewSourceForVector(
  source: string,
  vec: VectorLiteral,
  min: number,
  max: number,
): string {
  const lines = source.split("\n");
  const idx = vec.line - 1;
  const line = lines[idx];
  lines[idx] =
    line.slice(0, vec.startCol - 1) + PREVIEW_UNIFORM + line.slice(vec.endCol - 1);
  const args = vec.values.map(formatFloat).join(", ");
  lines.splice(
    declarationLineIndex(lines),
    0,
    `uniform ${vec.ctor} ${PREVIEW_UNIFORM}; // (${args}) [${min}, ${max}] no-edit`,
  );
  return lines.join("\n");
}

/** Write a vector constructor's arguments back into the source. */
export function replaceVector(
  source: string,
  vec: VectorLiteral,
  values: number[],
): { source: string; text: string } {
  const lines = source.split("\n");
  const idx = vec.line - 1;
  const line = lines[idx];
  const text = `${vec.ctor}(${values.map(formatFloat).join(", ")})`;
  lines[idx] =
    line.slice(0, vec.startCol - 1) + text + line.slice(vec.endCol - 1);
  return { source: lines.join("\n"), text };
}

/** The GLSL text a scalar literal becomes at `value`, preserving int-ness so
 *  `#define STEPS 86` never turns into `86.0`. */
export function literalText(literal: NumericLiteral, value: number): string {
  const isInt = !/[.eEfF]/.test(literal.text);
  return isInt ? String(Math.round(value)) : formatFloat(value);
}

/** The GLSL text a vector constructor becomes at `values`. */
export function vectorText(vec: VectorLiteral, values: number[]): string {
  return `${vec.ctor}(${values.map(formatFloat).join(", ")})`;
}

// Identifiers

/** An identifier under the caret. */
export interface Identifier {
  line: number;
  startCol: number;
  endCol: number;
  name: string;
}

export type GlslType = "float" | "int" | "vec2" | "vec3" | "vec4";

const TYPE_RE = /^(float|int|vec2|vec3|vec4)$/;

export function componentsOf(type: GlslType): number {
  return type === "vec2" ? 2 : type === "vec3" ? 3 : type === "vec4" ? 4 : 1;
}

const IDENT_RE = /[A-Za-z_]\w*/g;
/** Words that are types or keywords, never something to scrub. */
const NOT_SCRUBBABLE = new Set([
  "float", "int", "uint", "bool", "void", "vec2", "vec3", "vec4", "ivec2",
  "ivec3", "ivec4", "bvec2", "bvec3", "bvec4", "mat2", "mat3", "mat4",
  "uniform", "varying", "attribute", "const", "in", "out", "inout", "if",
  "else", "for", "while", "do", "return", "discard", "struct", "break",
  "continue", "switch", "case", "default", "precision", "highp", "mediump",
  "lowp", "true", "false", "layout", "sampler2D", "sampler3D", "samplerCube",
  "sampler2DShadow", "samplerCubeShadow", "isampler2D", "isampler3D",
  "isamplerCube", "usampler2D", "usampler3D", "usamplerCube", "uvec2", "uvec3",
  "uvec4", "gl_FragCoord", "gl_FragColor", "gl_FrontFacing", "gl_PointCoord",
  "gl_Position", "gl_VertexID", "gl_InstanceID", "gl_PrimitiveID", "gl_Layer",
  "gl_ViewportIndex",
]);

/** The identifier at a position — the caret may sit on it or just after it. */
export function identifierAt(
  lineText: string,
  line: number,
  column: number,
): Identifier | null {
  const codeEnd = codeEndOf(lineText);
  IDENT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IDENT_RE.exec(lineText)) !== null) {
    if (m.index >= codeEnd) break;
    const startCol = m.index + 1;
    const endCol = m.index + m[0].length + 1;
    if (column < startCol || column > endCol) continue;
    if (NOT_SCRUBBABLE.has(m[0])) return null;
    // A swizzle or member access (`v.xyz`) is part of an expression, not a
    // value we can stand in for.
    if (lineText[m.index - 1] === ".") return null;
    // A function call is not a value either.
    if (/^\s*\(/.test(lineText.slice(m.index + m[0].length))) return null;
    return { line, startCol, endCol, name: m[0] };
  }
  return null;
}

/**
 * A type word — with any qualifiers — immediately before the caret's word, i.e.
 * this occurrence *introduces* the name rather than reading it.
 */
const DECLARATOR_BEFORE =
  /(?:^|[\s(,])(?:(?:const|uniform|attribute|varying|in|out|inout|highp|mediump|lowp)\s+)*(?:float|int|uint|bool|vec[234]|ivec[234]|bvec[234]|mat[234])\s+$/;

/**
 * Whether this occurrence of a name is a *use* of it, and so something a value
 * can be substituted for.
 *
 * A declaration or a parameter is the same word in the same shape, but writing
 * a value over it produces `uniform vec3 vec3(0.8, 0.2, 0.2);` or
 * `float main_step(float 0.5)` — a shader that no longer compiles, from a
 * button that looked like it would work.
 */
export function isBakeableUse(lineText: string, ident: Identifier): boolean {
  return !DECLARATOR_BEFORE.test(lineText.slice(0, ident.startCol - 1));
}

/** A variable's declaration, as found in the buffer. */
export interface Declaration {
  kind: "uniform" | "local";
  type: GlslType;
  /** 1-based line of the declaration. */
  line: number;
  /** Column just after the variable's name, where an initialiser would start. */
  nameEndCol: number;
  /** Column of the `;` ending the declaration. */
  endCol: number;
  /** Existing initialiser expression, if any. */
  init: string | null;
  /**
   * Whether the initialiser is a plain constant we can safely overwrite.
   * A computed one (`length(st - mouse)`) is code, not a value — scrubbing it
   * previews, but must never replace the computation.
   */
  initIsConstant: boolean;
}

const CONSTANT_INIT_RE =
  /^\s*(?:-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?|(?:vec[234])\s*\([-\d.,\s eEfF]*\))\s*$/;

/** Find where `name` is declared in this source. */
export function declarationOf(source: string, name: string): Declaration | null {
  const scanned = scanShaderComments(source);
  const uniform = scanUniformDeclarations(source, scanned).find(
    item => item.name === name && SCRUBBABLE_TYPES.has(item.type) && !item.array,
  );
  if (uniform) {
    const lineStart = source.lastIndexOf("\n", uniform.end - 1) + 1;
    if (uniform.nameEnd < lineStart) return null;
    return {
      kind: "uniform",
      type: uniform.type as GlslType,
      line: source.slice(0, lineStart).split("\n").length,
      nameEndCol: uniform.nameEnd - lineStart + 1,
      endCol: uniform.end - lineStart,
      init: null,
      initIsConstant: true,
    };
  }
  const lines = source.split("\n");
  const maskedLines = scanned.code.split("\n");
  const decl = new RegExp(
    `^((?:\\s*)(float|int|vec2|vec3|vec4)\\s+)${name}\\s*(=([^;]*))?;`,
  );
  for (let i = 0; i < lines.length; i++) {
    const maskedLine = maskedLines[i];
    const m = maskedLine.match(decl);
    if (!m) continue;
    const type = m[2] as GlslType;
    if (!TYPE_RE.test(type)) continue;
    const init = m[4] === undefined ? null : lines[i].slice(m[0].length - 1 - m[4].length, m[0].length - 1);
    const nameEnd = m[1].length + name.length;
    return {
      kind: "local",
      type,
      line: i + 1,
      nameEndCol: nameEnd + 1,
      endCol: m[0].length,
      init,
      initIsConstant: init === null || CONSTANT_INIT_RE.test(init),
    };
  }
  return null;
}

/** The types the scrubber knows how to stand in for. */
const SCRUBBABLE_TYPES = new Set(["float", "int", "vec2", "vec3", "vec4"]);

/**
 * The declared type of `name` exactly as written — including types the scrubber
 * cannot drive.
 *
 * {@link declarationOf} only matches the numeric types, so it answers "no
 * declaration" for a `sampler2D` just as it does for a built-in. Those two
 * cases need opposite treatment: a built-in should be overridden, a sampler
 * must be left alone. Overriding one rewrites `uniform sampler2D u_tex;` into
 * `uniform sampler2D u_scrub_preview;`, then declares a *float* of the same
 * name beside it — hence the "redefinition" and "textureLod: no matching
 * overloaded function" pair. This is how the two are told apart.
 */
export function declaredTypeOf(source: string, name: string): string | null {
  const scanned = scanShaderComments(source);
  const declaration = scanUniformDeclarations(source, scanned).find(item => item.name === name);
  if (declaration) return declaration.type;
  const m = scanned.code.match(
    new RegExp(
      `^\\s*(?:(?:uniform|const|attribute|varying|in|out|highp|mediump|lowp)\\s+)*` +
        `(\\w+)\\s+${name}\\s*(?:\\[[^\\]]*\\])?\\s*(?:=[^;]*)?;`,
      "m",
    ),
  );
  return m ? m[1] : null;
}

/** Whether a name can be scrubbed at all: unknown (a built-in) is fine, a
 *  known non-numeric type is not. */
export function isScrubbableName(source: string, name: string): boolean {
  const type = declaredTypeOf(source, name);
  return type === null || SCRUBBABLE_TYPES.has(type);
}

/** A value of `type` written as GLSL. */
export function valueText(type: GlslType, values: number[]): string {
  const n = componentsOf(type);
  if (n === 1) {
    return type === "int"
      ? String(Math.round(values[0]))
      : formatFloat(values[0]);
  }
  return `${type}(${values.slice(0, n).map(formatFloat).join(", ")})`;
}

/**
 * Preview a *declared* variable by initialising it from the stand-in uniform:
 * `vec3 col_t;` → `vec3 col_t = u_scrub_preview;`. Works whether or not it had
 * an initialiser, and covers computed ones too — previewing a computation is
 * fine, it is only *committing* over one that would be destructive.
 */
export function previewSourceForDeclared(
  source: string,
  decl: Declaration,
  min: number,
  max: number,
  seed: number[],
): string {
  const lines = source.split("\n");
  const i = decl.line - 1;
  const line = lines[i];
  lines[i] =
    line.slice(0, decl.nameEndCol - 1) +
    ` = ${PREVIEW_UNIFORM}` +
    line.slice(decl.endCol - 1);
  const args = valueText(decl.type, seed);
  lines.splice(
    declarationLineIndex(lines),
    0,
    `uniform ${decl.type} ${PREVIEW_UNIFORM}; // ${decl.type === "float" || decl.type === "int" ? args : args.replace(/^\w+\(/, "(")} [${min}, ${max}] no-edit`,
  );
  return lines.join("\n");
}

/**
 * Preview something with no declaration in this buffer — a built-in like
 * `u_resolution`, or a uniform from an include. Every use in the buffer is
 * swapped for the stand-in, so the override is coherent across the shader.
 */
export function previewSourceForOverride(
  source: string,
  name: string,
  type: GlslType,
  min: number,
  max: number,
  seed: number[],
): string {
  const swapped = source.replace(
    new RegExp(`\\b${name}\\b`, "g"),
    PREVIEW_UNIFORM,
  );
  const lines = swapped.split("\n");
  const args = valueText(type, seed);
  lines.splice(
    declarationLineIndex(lines),
    0,
    `uniform ${type} ${PREVIEW_UNIFORM}; // ${type === "float" || type === "int" ? args : args.replace(/^\w+\(/, "(")} [${min}, ${max}] no-edit`,
  );
  return lines.join("\n");
}

/** Write a constant initialiser onto a declaration, replacing any existing one. */
export function writeDeclarationInit(
  source: string,
  decl: Declaration,
  values: number[],
): { source: string; text: string } {
  const lines = source.split("\n");
  const i = decl.line - 1;
  const line = lines[i];
  const text = ` = ${valueText(decl.type, values)}`;
  lines[i] =
    line.slice(0, decl.nameEndCol - 1) + text + line.slice(decl.endCol - 1);
  return { source: lines.join("\n"), text };
}

/** Read a constant initialiser's numbers, or null if it isn't one. */
export function parseConstantInit(init: string | null): number[] | null {
  if (init === null) return null;
  const s = init.trim();
  const scalar = s.match(/^-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?$/);
  if (scalar) return [parseFloat(s)];
  const vec = s.match(/^vec[234]\s*\(([^)]*)\)$/);
  if (!vec) return null;
  const parts = vec[1].split(",").map((a) => a.trim());
  if (!parts.every((a) => /^-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fF]?$/.test(a))) {
    return null;
  }
  return parts.map(parseFloat);
}

/** A `uniform` declaration found while scanning a buffer, for the live-value
 *  overlay: just the name and where its line ends. */
export interface UniformDeclSite {
  name: string;
  line: number;
  /** Column after the end of the line, where an annotation can be appended. */
  endCol: number;
}

/** Every uniform declared in this source, in line order. */
export function uniformDeclSites(source: string): UniformDeclSite[] {
  return scanUniformDeclarations(source)
    .filter(({ type, array }) => SCRUBBABLE_TYPES.has(type) && !array)
    .map(({ name, end, endOfLine }) => {
      const lineStart = source.lastIndexOf("\n", end - 1) + 1;
      const line = source.slice(0, lineStart).split("\n").length;
      const endCol = endOfLine - lineStart + (source[endOfLine - 1] === "\r" ? 0 : 1);
      return { name, line, endCol };
    });
}
