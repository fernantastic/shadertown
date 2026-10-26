import { test } from "node:test";
import assert from "node:assert/strict";
import { clearerErrors } from "../src/shaderlibrary/editor/clearerErrors.ts";

const fn = "float sdCircle(vec2 p, float r) { return length(p) - r; }\n";
const analyze = (body, diagnostic = "'sdCircle' : no matching overloaded function found", prefix = fn) => {
  const source = `${prefix}void main() {\n${body}\n}`;
  const line = source.slice(0, source.indexOf(body)).split("\n").length;
  return { source, hints: clearerErrors(source, `ERROR: shader:${line}: ${diagnostic}`, "shader") };
};

test("scalar initializer gives a precise replacement and short hover", () => {
  const { source, hints } = analyze("vec2 radius = 0.5; float d = sdCircle(vec2(0.0), radius);");
  assert.equal(hints.length, 1);
  assert.equal(hints[0].hoverMessage, "should be float");
  assert.equal(source.slice(hints[0].start, hints[0].end), "vec2");
  assert.match(hints[0].suggestion, /Suggestion: line 3 > Change vec2 radius = 0.5; to float radius = 0.5;/);
  assert.doesNotMatch(hints[0].message, /call on line|function declaration/);
  assert.equal(source.slice(hints[0].related.start, hints[0].related.end), "radius");
});

test("vector initializer is preserved and suggestion targets the argument", () => {
  const { hints } = analyze("vec2 radius = vec2(0.5); float d = sdCircle(vec2(0.0), radius);");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /Suggestion: line 3 > Make radius a float\./);
  assert.doesNotMatch(hints[0].suggestion, /Change/);
});

test("nested constructor commas do not count as function arguments", () => {
  const { hints } = analyze("float d = sdCircle(vec2(0.0, 0.0));");
  assert.match(hints[0].message, /expects 2 arguments, but received 1/);
});

test("too many and zero arguments", () => {
  assert.match(analyze("float d = sdCircle();").hints[0].message, /received 0/);
  assert.match(analyze("float d = sdCircle(vec2(0.0), 0.5, 1.0);").hints[0].message, /received 3/);
});

test("argument hovers use the requested counts and pluralization", () => {
  assert.equal(analyze("float d = sdCircle(vec2(0.0));").hints[0].hoverMessage, "needs 1 more argument");
  assert.equal(analyze("float d = sdCircle();").hints[0].hoverMessage, "needs 2 more arguments");
  assert.equal(analyze("float d = sdCircle(vec2(0.0), 0.5, 1.0);").hints[0].hoverMessage, "1 too many argument");
  assert.equal(analyze("float d = sdCircle(vec2(0.0), 0.5, 1.0, 2.0);").hints[0].hoverMessage, "2 too many arguments");
});

test("component hovers distinguish missing components and mixed swizzles", () => {
  assert.equal(analyze("vec2 uv = vec2(0.0); float z = uv.z;", "field selection").hints[0].hoverMessage, "no .z on a vec2");
  assert.equal(analyze("vec2 uv = vec2(0.0); vec2 p = uv.xr;", "field selection").hints[0].hoverMessage, "wrong swizzle, use xy or rg");
  assert.equal(analyze("vec3 uv = vec3(0.0); vec2 p = uv.xr;", "field selection").hints[0].hoverMessage, "wrong swizzle, use xyz or rgb");
});

test("wrong vector size", () => {
  const { hints } = analyze("vec3 p = vec3(0.0); float d = sdCircle(p, 0.5);");
  assert.match(hints[0].message, /p should be vec2, but is declared as vec3/);
});

test("invalid swizzle points at the component", () => {
  const { source, hints } = analyze("vec2 uv = vec2(0.0); float z = uv.z;", "'z' : vector field selection out of range");
  assert.equal(source.slice(hints[0].start, hints[0].end), "z");
  assert.match(hints[0].message, /uv is vec2/);
});

test("valid and mixed naming swizzles", () => {
  assert.equal(analyze("vec2 uv = vec2(0.0); vec2 p = uv.xy;", "field selection").hints.length, 0);
  assert.equal(analyze("vec2 uv = vec2(0.0); vec2 p = uv.xr;", "field selection").hints.length, 1);
});

test("overloads, unknown functions and complex arguments fall back", () => {
  assert.equal(analyze("vec2 radius = vec2(0.5); float d = sdCircle(vec2(0.0), radius);", undefined, fn + "float sdCircle(vec2 p, vec2 r) { return 0.0; }\n").hints.length, 0);
  assert.equal(analyze("float d = unknown(0.5);").hints.length, 0);
  assert.equal(analyze("vec2 radius = vec2(0.5); float d = sdCircle(vec2(0.0), radius + radius);").hints.length, 0);
});

test("comments do not create signatures or declarations", () => {
  assert.equal(analyze("vec2 radius = vec2(0.5); float d = sdCircle(vec2(0.0), radius);", undefined, `/* ${fn} */\n`).hints.length, 0);
  const { hints } = analyze("/* vec3 radius; */ vec2 radius = 0.5; float d = sdCircle(vec2(0.0), radius);");
  assert.equal(hints.length, 1);
});

test("nearest visible declaration wins and sibling blocks are excluded", () => {
  assert.equal(analyze("vec2 radius = vec2(0.5); { float radius = 0.5; float d = sdCircle(vec2(0.0), radius); }").hints.length, 0);
  assert.equal(analyze("{ vec2 radius = vec2(0.5); } float radius = 0.5; float d = sdCircle(vec2(0.0), radius);").hints.length, 0);
});

test("other files, unrelated errors and successful compiles produce no hints", () => {
  const source = fn + "void main() { vec2 radius = 0.5; float d = sdCircle(vec2(0.0), radius); }";
  assert.equal(clearerErrors(source, "ERROR: other.frag:2: no matching overloaded function found", "shader").length, 0);
  assert.equal(clearerErrors(source, "ERROR: shader:2: syntax error", "shader").length, 0);
  assert.equal(clearerErrors(source, "", "shader").length, 0);
});

test("multiline signatures, qualifiers and CRLF preserve line numbers", () => {
  const source = "float sdCircle(\r\n in vec2 p,\r\n const highp float r\r\n) { return length(p)-r; }\r\nvoid main() {\r\n vec2 radius = 0.5;\r\n float d = sdCircle(vec2(0.0), radius);\r\n}";
  const hints = clearerErrors(source, "ERROR: shader:7: 'sdCircle' : no matching overloaded function found", "shader");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /line 6/);
  assert.doesNotMatch(hints[0].message, /call on line|function declaration/);
});

test("function parameters override globals and belong only to their own body", () => {
  const source = fn + "vec2 radius = vec2(0.5);\nfloat helper(float radius) { return sdCircle(vec2(0.0), radius); }\nvoid main() { float d = sdCircle(vec2(0.0), radius); }";
  assert.equal(clearerErrors(source, "ERROR: shader:3: 'sdCircle' : no matching overloaded function found", "shader").length, 0);
  assert.equal(clearerErrors(source, "ERROR: shader:4: 'sdCircle' : no matching overloaded function found", "shader").length, 1);
});

test("vector parameters can be traced to their declaration", () => {
  const source = fn + "float helper(vec2 radius) { return sdCircle(vec2(0.0), radius); }";
  const hints = clearerErrors(source, "ERROR: shader:2: 'sdCircle' : no matching overloaded function found", "shader");
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /radius should be float/);
});

test("preprocessor definitions and conditional source fall back", () => {
  assert.equal(analyze("float d = sdCircle();", undefined, "#define sdCircle(x) x\n" + fn).hints.length, 0);
  assert.equal(analyze("float d = sdCircle();", undefined, "#ifdef SOMETHING\n" + fn + "#endif\n").hints.length, 0);
});

test("unrelated SMOOTHNESS macro preserves both reported radius diagnostics", () => {
  const prefix = "#define SMOOTHNESS 0.006\nfloat smoothEdge(in float distance) { return smoothstep(-SMOOTHNESS, SMOOTHNESS, -distance); }\n" + fn;
  const scalar = analyze("vec2 radius = 0.4; float d = sdCircle(vec2(0.0), radius);", undefined, prefix);
  assert.equal(scalar.hints.length, 1);
  assert.match(scalar.hints[0].suggestion, /Change vec2 radius = 0.4; to float radius = 0.4;/);
  const vector = analyze("vec2 radius = vec2(2.,1.); float d = sdCircle(vec2(0.0), radius);", undefined, prefix);
  assert.equal(vector.hints.length, 1);
  assert.match(vector.hints[0].message, /radius should be float, but is declared as vec2/);
  assert.match(vector.hints[0].suggestion, /Make radius a float\./);
});

test("macros affecting arguments, parameter types or GLSL types fall back", () => {
  assert.equal(analyze("vec2 radius = vec2(0.5); float d = sdCircle(vec2(0.0), radius);", undefined, "#define radius otherRadius\n" + fn).hints.length, 0);
  assert.equal(analyze("float d = sdCircle();", undefined, "#define RADIUS_TYPE float\nfloat sdCircle(vec2 p, RADIUS_TYPE r) { return 0.0; }\n").hints.length, 0);
  assert.equal(analyze("float d = sdCircle();", undefined, "#define float vec2\n" + fn).hints.length, 0);
});

test("commented directives are ignored and multiline macro bodies are masked", () => {
  const prefix = "/*\n#if UNUSED\n*/\n#define UNUSED(x) \\\n  sdCircle(x, x)\n" + fn;
  const { hints } = analyze("vec2 radius = 0.4; float d = sdCircle(vec2(0.0), radius);", undefined, prefix);
  assert.equal(hints.length, 1);
});

test("compiler symbol restricts hints to the failing call", () => {
  assert.equal(analyze("float d = sdCircle(); float x = missing();", "'missing' : no matching overloaded function found").hints.length, 0);
});

test("array declarations are not mistaken for scalar or vector variables", () => {
  assert.equal(analyze("vec2 radius[2]; float d = sdCircle(vec2(0.0), radius);").hints.length, 0);
});

test("named include files keep their own line references", () => {
  const source = fn + "void main() { float d = sdCircle(); }";
  assert.equal(clearerErrors(source, "ERROR: shapes.frag:2: 'sdCircle' : no matching overloaded function found", "shapes.frag").length, 1);
});

test("the reported example uses declaration line 84 and call line 85", () => {
  const source = fn + "\n".repeat(81) + "void main() {\nvec2 radius = 0.5;\nfloat circle = sdCircle(vec2(0.0), radius);\n}";
  const error = "ERROR: shader:84: '=' : dimension mismatch\nERROR: shader:84: '=' : cannot convert from 'const float' to 'highp 2-component vector of float'\nERROR: shader:85: 'sdCircle' : no matching overloaded function found";
  const hints = clearerErrors(source, error, "shader");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /Suggestion: line 84 > Change vec2 radius = 0.5; to float radius = 0.5;/);
  assert.doesNotMatch(hints[0].message, /call on line|function declaration/);
});
