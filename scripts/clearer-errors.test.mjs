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

test("comma-separated local declarations shadow outer variables", () => {
  const prefix = fn + "vec2 radius = vec2(0.5);\n";
  const { hints } = analyze("float a = 0.0, radius = 0.5; float d = sdCircle(vec3(0.0), radius);", undefined, prefix);
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /vec3\(0.0\) should be vec2/);
  assert.doesNotMatch(hints[0].message, /radius/);
});

test("for-loop declarations shadow global variables only during the loop", () => {
  const prefix = fn + "vec2 radius = vec2(0.5);\n";
  const inside = analyze("for (float radius = .5; radius < 1.; radius += .1) { float d = sdCircle(vec3(0.), radius); }", undefined, prefix);
  assert.equal(inside.hints.length, 1);
  assert.doesNotMatch(inside.hints[0].message, /radius/);
  const after = analyze("for (float radius = .5; radius < 1.; radius += .1) {} float d = sdCircle(vec2(0.), radius);", undefined, prefix);
  assert.equal(after.hints.length, 1);
  assert.match(after.hints[0].message, /radius should be float/);
});

test("single-statement and nested loop bodies keep their own bindings", () => {
  const prefix = fn + "vec2 radius = vec2(0.5);\n";
  for (const body of [
    "for (float radius = .5; radius < 1.; radius += .1) sdCircle(vec3(0.), radius);",
    "for (float radius = .5; radius < 1.; radius += .1) if (radius > .6) sdCircle(vec3(0.), radius); else sdCircle(vec3(0.), radius);",
    "for (float radius = .5; radius < 1.; radius += .1) for (int i = 0; i < 2; i++) sdCircle(vec3(0.), radius);",
  ]) {
    const { hints } = analyze(body, undefined, prefix);
    assert.ok(hints.length > 0);
    assert.ok(hints.every(hint => !/radius should/.test(hint.message)));
  }
});

test("nested loop bindings stop at the matching body", () => {
  const prefix = fn + "vec2 radius = vec2(0.5);\n";
  const { hints } = analyze("for (vec2 radius = vec2(.5); radius.x < 1.; radius.x += .1) { for (float radius = .5; radius < 1.; radius += .1) {} float d = sdCircle(vec2(0.), radius); }", undefined, prefix);
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /radius should be float, but is declared as vec2/);
  assert.match(hints[0].suggestion, /Make radius a float/);
});

test("empty functions cannot contribute parameter bindings to other scopes", () => {
  const prefix = fn + "float radius = .5;\nvoid unused(vec2 radius) {}\n";
  const { hints } = analyze("float d = sdCircle(vec3(0.), radius);", undefined, prefix);
  assert.equal(hints.length, 1);
  assert.doesNotMatch(hints[0].message, /radius/);
});

test("case and default labels retain local declarations", () => {
  for (const label of ["case 1:", "default:"]) {
    const { hints } = analyze(`switch (1) { ${label} float radius = .4; float d = sdCircle(vec3(0.), radius); break; }`, undefined, fn + "vec2 radius = vec2(.5);\n");
    assert.equal(hints.length, 1);
    assert.doesNotMatch(hints[0].message, /radius/);
  }
});

test("while condition declarations shadow outer bindings and expire with the loop", () => {
  const prefix = "float checkCondition(vec2 p, bool radius) { return length(p); }\nvec2 radius = vec2(.5);\n";
  const before = analyze("while (bool radius = false) { float d = checkCondition(vec3(0.), radius); break; }", "'checkCondition' : no matching overloaded function found", prefix);
  assert.equal(before.hints.length, 1);
  assert.doesNotMatch(before.hints[0].message, /radius/);
  const after = analyze("while (bool radius = false) {} float d = checkCondition(vec2(0.), radius);", "'checkCondition' : no matching overloaded function found", prefix);
  assert.equal(after.hints.length, 1);
  assert.match(after.hints[0].message, /radius should be bool/);
});

test("for condition declarations also shadow outer bindings", () => {
  const prefix = "float checkCondition(vec2 p, bool radius) { return length(p); }\nvec2 radius = vec2(.5);\n";
  const { hints } = analyze("for (; bool radius = false;) { float d = checkCondition(vec3(0.), radius); break; }", "'checkCondition' : no matching overloaded function found", prefix);
  assert.equal(hints.length, 1);
  assert.doesNotMatch(hints[0].message, /radius/);
});

test("included overloads prevent advice based on an incomplete signature set", () => {
  const source = '#include "overload.frag"\n' + fn + "void main() { float radius = .4; float d = sdCircle(vec3(0.), radius); }";
  const context = { resolveInclude: name => name === "overload.frag" ? "float sdCircle(vec2 p, vec2 radius) { return 0.; }" : undefined };
  assert.equal(clearerErrors(source, "ERROR: shader:3: 'sdCircle' : no matching overloaded function found", "shader", context).length, 0);
});

test("unrelated includes preserve useful local diagnostics", () => {
  const source = '#include "unrelated.frag"\n' + fn + "void main() { float d = sdCircle(vec2(0.), vec2(.4)); }";
  const context = { resolveInclude: name => name === "unrelated.frag" ? "float unrelated(float x) { return x; }" : undefined };
  const hints = clearerErrors(source, "ERROR: shader:3: 'sdCircle' : no matching overloaded function found", "shader", context);
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /to \.4$/);
});

test("nested and implicit includes are included in overload checks", () => {
  const source = fn + "void main() { float d = sdCircle(vec3(0.), vec2(.4)); }";
  const sources = { "common.frag": '#include "nested.frag"', "nested.frag": "float sdCircle(vec2 p, vec2 r) { return 0.; }" };
  const context = { resolveInclude: name => sources[name], implicitIncludes: ["common.frag"] };
  assert.equal(clearerErrors(source, "ERROR: shader:2: 'sdCircle' : no matching overloaded function found", "shader", context).length, 0);
});

test("unresolved includes and included macros fail conservatively", () => {
  const source = '#include "external.frag"\n' + fn + "void main() { vec2 radius = vec2(.4); float d = sdCircle(vec3(0.), radius); }";
  const error = "ERROR: shader:3: 'sdCircle' : no matching overloaded function found";
  assert.equal(clearerErrors(source, error, "shader").length, 0);
  const hints = clearerErrors(source, error, "shader", { resolveInclude: () => "#define radius radius.x" });
  assert.ok(hints.every(hint => !/radius should/.test(hint.message)));
});

test("out and inout constructor arguments require a writable variable", () => {
  for (const qualifier of ["out", "inout"]) {
    const prefix = `float sdCircle(vec2 p, ${qualifier} float r) { r = .5; return length(p); }\n`;
    for (const value of ["vec2(.4)", "float(.4)", ".4"]) {
      const { hints } = analyze(`float d = sdCircle(vec2(0.), ${value});`, undefined, prefix);
      assert.equal(hints.length, 1);
      assert.equal(hints[0].hoverMessage, "needs a writable float variable");
      assert.match(hints[0].suggestion, /Use a writable float variable/);
      assert.doesNotMatch(hints[0].suggestion, /Change/);
    }
  }
});

test("out and inout reject readonly variables without blaming valid writable ones", () => {
  const prefix = "float sdCircle(vec2 p, out float r) { r = .5; return length(p); }\n";
  assert.equal(analyze("const float radius = .4; float d = sdCircle(vec2(0.), radius);", undefined, prefix).hints[0].hoverMessage, "needs a writable float variable");
  assert.equal(analyze("float radius = .4; float d = sdCircle(vec2(0.), radius);", undefined, prefix).hints.length, 0);
});

test("out literal compiler diagnostics still get a writable-variable explanation", () => {
  const prefix = "float sdCircle(vec2 p, out float r) { r = .5; return length(p); }\n";
  const { hints } = analyze("float d = sdCircle(vec2(0.), .4);", "'sdCircle' : Constant value cannot be passed for 'out' or 'inout' parameters.", prefix);
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /writable float variable/);
});

test("malformed empty arguments do not crash diagnostics", () => {
  assert.doesNotThrow(() => analyze("float d = sdCircle(, .4);"));
});

test("all names in a comma declaration retain their type and scope", () => {
  const { source, hints } = analyze("vec2 a = vec2(0.0, 1.0), radius = vec2(0.5); float d = sdCircle(a, radius);");
  assert.equal(hints.length, 1);
  assert.equal(source.slice(hints[0].related.start, hints[0].related.end), "radius");
  assert.match(hints[0].suggestion, /Make radius a float/);
  assert.doesNotMatch(hints[0].suggestion, /Change/);
});

test("comma declarations without initializers still resolve", () => {
  const { hints } = analyze("vec2 a, radius; float d = sdCircle(vec2(0.0), radius);");
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /radius should be float/);
});

test("unknown local types and arrays block an outer binding", () => {
  const prefix = fn + "vec2 radius = vec2(0.5);\nstruct Radius { float value; };\n";
  assert.equal(analyze("Radius radius; float d = sdCircle(vec2(0.0), radius);", undefined, prefix).hints.length, 0);
  assert.equal(analyze("float a = 0.0, radius[2]; float d = sdCircle(vec2(0.0), radius);", undefined, prefix).hints.length, 0);
});

test("a shadow in a sibling block does not mask the global binding", () => {
  const { hints } = analyze("{ float a = 0.0, radius = 0.5; } float d = sdCircle(vec2(0.0), radius);", undefined, fn + "vec2 radius = vec2(0.5);\n");
  assert.equal(hints.length, 1);
  assert.match(hints[0].message, /radius should be float/);
});

test("inline vector constructor boxes its type and suggests the scalar literal", () => {
  const { source, hints } = analyze("float radius = 1.; float d = sdCircle(vec2(0.0), vec2(.4));");
  assert.equal(hints.length, 1);
  assert.equal(source.slice(hints[0].start, hints[0].end), "vec2");
  assert.equal(hints[0].start, source.lastIndexOf("vec2"));
  assert.equal(hints[0].hoverMessage, "should be float");
  assert.match(hints[0].suggestion, /Change vec2\(\.4\) to \.4$/);
  assert.equal(hints[0].related, undefined);
});

test("multi-component and nested constructors do not invent scalar replacements", () => {
  const multiple = analyze("float d = sdCircle(vec2(0.0), vec2(.4, .5));").hints;
  assert.equal(multiple.length, 1);
  assert.match(multiple[0].suggestion, /Use a float value/);
  const nested = analyze("float d = sdCircle(vec2(0.0), vec2(sin(.4)));").hints;
  assert.equal(nested.length, 1);
  assert.match(nested[0].suggestion, /Use a float value/);
});

test("constructor expressions with operators remain conservative", () => {
  assert.equal(analyze("float d = sdCircle(vec2(0.0), vec2(.4) + vec2(.5));").hints.length, 0);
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

test("assignment constructors respect the destination type", () => {
  for (const [statement, expected, actual] of [
    ["float radius = vec2(2.,1.);", "float", "vec2"],
    ["vec2 p = vec3(1.,2.,3.);", "vec2", "vec3"],
    ["vec3 color = vec2(.5);", "vec3", "vec2"],
  ]) {
    const { source, hints } = analyze(statement, "'=' : dimension mismatch");
    assert.equal(hints.length, 1);
    assert.equal(hints[0].hoverMessage, `should be ${expected}`);
    assert.equal(source.slice(hints[0].start, hints[0].end), actual);
    assert.match(hints[0].suggestion, /Assign .* value to/);
  }
});

test("a scalar vector constructor gets an exact literal replacement", () => {
  const { hints } = analyze("float radius = vec2(.4);", "'=' : cannot convert from vector to float");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /Change vec2\(\.4\) to \.4$/);
});

test("later assignments and variable sources are supported", () => {
  const source = "void main() {\n vec2 position = vec2(0.);\n float radius;\n radius = position;\n}";
  const hints = clearerErrors(source, "ERROR: shader:4: '=' : cannot convert", "shader");
  assert.equal(hints.length, 1);
  assert.equal(source.slice(hints[0].start, hints[0].end), "position");
  assert.equal(hints[0].hoverMessage, "should be float");
  assert.match(hints[0].suggestion, /Assign a single float value to radius/);
});

test("read-only writes and ambiguous assignment expressions fall back", () => {
  for (const statement of [
    "float a; float b; a = b = vec2(.4);",
    "float radius; radius += vec2(.4);",
    "float radius = vec2(.4) + vec2(.5);",
    "vec2 position; position.x = vec2(.4);",
    "float values[2]; values[0] = vec2(.4);",
    "float a = vec2(.4), b = vec2(.5);",
  ]) {
    assert.equal(analyze(statement, "'=' : dimension mismatch").hints.length, 0);
  }
  const source = "void main() {\n const float radius = .4;\n radius = vec2(.5);\n}";
  assert.equal(clearerErrors(source, "ERROR: shader:3: '=' : cannot convert", "shader").length, 0);
});

test("const initializers can get type help but uniform initializers cannot", () => {
  assert.equal(analyze("const float radius = vec2(.4);", "'=' : cannot convert").hints.length, 1);
  assert.equal(analyze("", "'=' : cannot convert", "uniform float radius = vec2(.4);\n").hints.length, 0);
});

test("function argument diagnostics take priority over conflicting initializer advice", () => {
  const source = fn + "void main() {\n vec2 radius = .4;\n float d = sdCircle(vec2(0.), radius);\n}";
  const hints = clearerErrors(source, "ERROR: shader:3: '=' : dimension mismatch\nERROR: shader:4: 'sdCircle' : no matching overloaded function found", "shader");
  assert.equal(hints.length, 1);
  assert.match(hints[0].suggestion, /Change vec2 radius = .4; to float radius = .4;/);
});
