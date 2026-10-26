import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, firefox } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3002");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Use the local D1 backend only");
const browserName = process.env.TEST_BROWSER ?? "chromium";
if (!["chromium", "firefox"].includes(browserName)) throw new Error("Choose chromium or firefox");
const browser = await ({ chromium, firefox })[browserName].launch();
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/clearer-errors-local.json", viewport: { width: 1600, height: 1100 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const artifacts = `playwright/clearer-errors/${browserName}`;
await mkdir(artifacts, { recursive: true });
const fn = "float sdCircle(vec2 p, float r) { return length(p) - r; }\n";
const valid = `${fn}void main() { fragColor = vec4(1.0); }`;
let id;
const results = [];
let sourceInEditor = "";
async function edit(source) {
  sourceInEditor = source;
  const input = page.locator('.monaco-editor [role="textbox"]').first();
  await input.focus();
  if (browserName === "firefox") {
    await page.evaluate(async source => {
      for (const resource of performance.getEntriesByType("resource").filter(item => /editor\.api-.*\.js/.test(item.name))) {
        const module = await import(resource.name);
        const api = Object.values(module).find(value => value && typeof value.getEditors === "function");
        const editor = api?.getEditors()[0];
        if (!editor) continue;
        editor.executeEdits("clearer-errors-fixture", [{ range: editor.getModel().getFullModelRange(), text: source }]);
        editor.focus();
        return;
      }
      throw new Error("Cannot load the Firefox editor fixture");
    }, source);
  } else {
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.press("ControlOrMeta+Shift+End");
    await page.keyboard.insertText(source);
  }
  await page.keyboard.press("ControlOrMeta+Enter");
}
async function caret(line, column) {
  await page.locator('.monaco-editor [role="textbox"]').first().focus();
  await page.keyboard.press("ControlOrMeta+Home");
  const lines = sourceInEditor.split("\n");
  const offset = lines.slice(0, line - 1).reduce((count, value) => count + value.length + 1, 0) + column - 1;
  for (let i = 0; i < offset; i++) await page.keyboard.press("ArrowRight");
}
async function hoverText(expected) {
  const hover = page.locator(".monaco-hover:visible");
  await hover.waitFor({ state: "visible", timeout: 5000 });
  assert.equal((await hover.innerText()).trim(), expected);
}
async function noHover() {
  await page.waitForFunction(() => ![...document.querySelectorAll(".monaco-hover")].some(element => element.checkVisibility()), undefined, { timeout: 5000 });
}
async function passed(name) {
  results.push({ name });
  console.log(`passed: ${name}`);
}
async function caretScenarios() {
  await page.mouse.move(1200, 900);
  await caret(3, 3);
  await hoverText("should be float");
  assert.ok(await page.locator('.monaco-editor [role="textbox"]').first().evaluate(element => element === document.activeElement));
  await passed("keyboard caret opens a short popup without stealing focus");
  await page.locator("#code-status").hover();
  await page.mouse.move(1200, 900);
  await page.waitForTimeout(700);
  await hoverText("should be float");
  await passed("caret popup persists after mouse leaves the editor");
  await page.locator(".view-line").filter({ hasText: "fragColor" }).first().hover();
  await page.waitForTimeout(700);
  await hoverText("should be float");
  await passed("moving the mouse to unrelated code preserves caret popup");
  await page.mouse.move(1200, 900);
  await caret(4, 35);
  await hoverText("should be float");
  await passed("related argument also opens the short popup");
  await page.keyboard.press("ArrowRight");
  await hoverText("should be float");
  await passed("arrow navigation within a highlighted token keeps the popup");
  await caret(5, 2);
  await noHover();
  await passed("leaving highlighted text closes the caret popup");
  await caret(3, 3);
  await hoverText("should be float");
  await page.keyboard.press("Shift+ArrowRight");
  await noHover();
  await passed("selecting text closes the popup");
  await caret(3, 3);
  await hoverText("should be float");
  await page.keyboard.press("Escape");
  await noHover();
  await page.mouse.move(1100, 800);
  await page.waitForTimeout(400);
  await noHover();
  await page.keyboard.press("ArrowRight");
  await hoverText("should be float");
  await passed("Escape dismisses the popup until the caret moves again");
  await page.locator("#code-more").focus();
  await noHover();
  await caret(3, 3);
  await hoverText("should be float");
  await passed("blur closes the popup and refocusing the token restores it");
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForTimeout(700);
  await hoverText("should be float");
  await passed("recompiling with the caret on the token restores the popup");
  await page.screenshot({ path: `${artifacts}/caret-popup.png` });
  await caret(3, 1);
  await page.keyboard.press("Delete");
  await noHover();
  await passed("editing the declaration clears a stale popup");
}
async function scenario(name, body, expected, prefix = fn, revealLine) {
  await edit(valid);
  await page.locator("#code-status.ok").waitFor();
  await page.waitForFunction(() => !document.querySelector(".clearer-error-token"));
  await edit(`${prefix}void main() {\n${body}\n fragColor = vec4(1.0);\n}`);
  await page.locator("#code-status.error").waitFor();
  await page.waitForTimeout(500);
  if (revealLine) await caret(revealLine, 3);
  const text = await page.locator("#debug-error").innerText();
  if (expected) {
    assert.match(text, expected, name);
    assert.ok(await page.locator(".clearer-error-token").count(), `${name}: missing token box`);
    const paragraph = page.locator("#debug-error > p");
    assert.match(await paragraph.innerText(), /shader:\d+:/, `${name}: original compiler error missing`);
    const style = await page.locator(".clearer-error-token").first().evaluate(el => ({ outline: getComputedStyle(el).outlineStyle, padding: getComputedStyle(el).padding }));
    assert.equal(style.outline, "solid");
    assert.equal(style.padding, "0px");
  } else {
    assert.equal(await page.locator(".clearer-error-token").count(), 0, name);
    assert.equal(await page.locator("#debug-error .clearer-errors").count(), 0, name);
  }
  results.push({ name, text });
  console.log(`passed: ${name}`);
}
try {
  const response = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable clearer errors regression", shader: valid, tweaks: { main: "", baseline: {}, variations: {} }, isDraft: false } });
  assert.ok(response.ok(), await response.text());
  id = (await response.json()).sketch.id;
  await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
  await page.locator("#canvas").waitFor();
  await page.locator(".monaco-editor").waitFor();
  const button = page.locator("#code-editor-button");
  if (await button.isVisible()) await button.click();
  await scenario("original scalar assignment", "vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);", /Change vec2 radius = 0.5; to float radius = 0.5;/);
  await page.screenshot({ path: `${artifacts}/scalar-assignment.png` });
  await page.locator(".clearer-error-token").first().hover();
  await page.locator(".monaco-hover:visible").waitFor({ state: "visible" });
  assert.equal((await page.locator(".monaco-hover:visible").innerText()).trim(), "should be float");
  results.push({ name: "hover shows only the expected type" });
  await page.mouse.move(1000, 900);
  await scenario("vector argument", "vec2 radius = vec2(0.5);\n float d = sdCircle(vec2(0.0), radius);", /Make radius a float\./);
  const instructions = await page.locator("#debug-error .clearer-errors").innerText();
  assert.doesNotMatch(instructions, /call on line|function declaration/);
  assert.match(instructions, /Suggestion: line 3 > Make radius a float\./);
  await caretScenarios();
  await scenario("assignment from two-component vector to float", "float radius = vec2(2.,1.);\n float d = sdCircle(vec2(0.), radius);", /Assign a single float value to radius/);
  assert.equal(await page.locator(".clearer-error-token").first().innerText(), "vec2");
  await caret(3, sourceInEditor.split("\n")[2].indexOf("vec2") + 3);
  await hoverText("should be float");
  await page.mouse.move(1200, 900);
  await page.waitForTimeout(400);
  await hoverText("should be float");
  await page.screenshot({ path: `${artifacts}/assignment.png` });
  await passed("assignment popup persists with the caret on the incompatible source");
  await scenario("assignment from vec3 to vec2", "vec2 position = vec3(1.,2.,3.);", /Assign a vec2 value to position/);
  await scenario("assignment from vec2 to vec3", "vec3 color = vec2(.5);", /Assign a vec3 value to color/);
  await scenario("assignment from scalar to vector", "vec2 position = .5;", /Assign a vec2 value to position/);
  await scenario("assignment after declaration", "float radius;\n radius = vec2(.4);", /Change vec2\(\.4\) to \.4(?:\n|$)/);
  await scenario("assignment from a vector variable", "vec2 position = vec2(0.);\n float radius = position;", /Assign a single float value to radius/);
  assert.equal(await page.locator(".clearer-error-token").first().innerText(), "position");
  await scenario("const initializer receives type guidance", "const float radius = vec2(.4);", /Change vec2\(\.4\) to \.4(?:\n|$)/);
  await scenario("writing to a const variable falls back", "const float radius = .4;\n radius = vec2(.5);", null);
  await scenario("chained assignments fall back", "float a; float b;\n a = b = vec2(.4);", null);
  await scenario("multiple assignments on one line fall back", "float a = vec2(.4), b = vec2(.5);", null);
  await scenario("complex assignment expression falls back", "float radius = vec2(.4) + vec2(.5);", null);
  await scenario("array-element assignment falls back", "float values[2];\n values[0] = vec2(.4);", null);
  await scenario("inline constructor from the reported screenshot", "float radius = 1.;\n float d3 = sdCircle(vec2(0.0), vec2(.4));", /Change vec2\(\.4\) to \.4(?:\n|$)/);
  assert.match(await page.locator("#debug-error .clearer-errors").innerText(), /Change vec2\(\.4\) to \.4$/);
  assert.equal(await page.locator(".clearer-error-token").count(), 1);
  assert.equal(await page.locator(".clearer-error-related").count(), 0);
  await caret(4, sourceInEditor.split("\n")[3].lastIndexOf("vec2") + 3);
  await hoverText("should be float");
  await page.mouse.move(1200, 900);
  await page.waitForTimeout(400);
  await hoverText("should be float");
  await page.screenshot({ path: `${artifacts}/inline-constructor.png` });
  await passed("constructor token supports the persistent caret popup");
  await scenario("multi-component constructor needs a float value", "float d = sdCircle(vec2(0.0), vec2(.4, .5));", /Use a float value instead of vec2\(\.4, \.5\)/);
  await scenario("nested constructor needs a float value", "float d = sdCircle(vec2(0.0), vec2(sin(.4)));", /Use a float value/);
  await scenario("comma-separated local shadow does not blame the global", "float a = 0.0, radius = 0.5;\n float d = sdCircle(vec3(0.0), radius);", /vec3\(0.0\) should be vec2/, fn + "vec2 radius = vec2(0.5);\n");
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /Make radius|radius should/);
  await scenario("comma-separated vector declaration is resolved", "vec2 a = vec2(0.0, 1.0), radius = vec2(0.5);\n float d = sdCircle(a, radius);", /Make radius a float/);
  await scenario("custom local type blocks the outer binding", "Radius radius; radius.value = 0.5;\n float d = sdCircle(vec2(0.0), radius);", null, fn + "vec2 radius = vec2(0.5);\nstruct Radius { float value; };\n");
  await scenario("local array blocks the outer binding", "float a = 0.0, radius[2];\n float d = sdCircle(vec2(0.0), radius);", null, fn + "vec2 radius = vec2(0.5);\n");
  await scenario("loop-local radius does not resolve to the global", "for (float radius = 0.5; radius < 1.0; radius += 0.1) {\n float d = sdCircle(vec3(0.0), radius);\n }", /vec3\(0.0\) should be vec2/, fn + "vec2 radius = vec2(0.5);\n");
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  await scenario("loop-local binding ends with the loop", "for (float radius = 0.5; radius < 1.0; radius += 0.1) {}\n float d = sdCircle(vec2(0.0), radius);", /Make radius a float/, fn + "vec2 radius = vec2(0.5);\n");
  await scenario("single-statement loop resolves its local radius", "for (float radius = 0.5; radius < 1.0; radius += 0.1)\n sdCircle(vec3(0.0), radius);", /vec3\(0.0\) should be vec2/, fn + "vec2 radius = vec2(0.5);\n");
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  await scenario("empty function parameter does not leak", "float d = sdCircle(vec3(0.0), radius);", /vec3\(0.0\) should be vec2/, fn + "float radius = 0.5;\nvoid unused(vec2 radius) {}\n");
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  for (const label of ["case 1:", "default:"]) {
    await scenario(`${label} declaration does not blame an outer radius`, `switch (1) { ${label}\n float radius = .4;\n float d = sdCircle(vec3(0.), radius);\n break; }`, /vec3\(0.\) should be vec2/, fn + "vec2 radius = vec2(.5);\n");
    assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  }
  const conditionPrefix = "float checkCondition(vec2 p, bool radius) { return length(p); }\nvec2 radius = vec2(.5);\n";
  await scenario("while-condition declaration resolves the local bool", "while (bool radius = false) {\n float d = checkCondition(vec3(0.), radius);\n break; }", /vec3\(0.\) should be vec2/, conditionPrefix);
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  await scenario("for-condition declaration resolves the local bool", "for (; bool radius = false;) {\n float d = checkCondition(vec3(0.), radius);\n break; }", /vec3\(0.\) should be vec2/, conditionPrefix);
  assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /radius should|Make radius/);
  await scenario("included overload falls back to compiler diagnostics", "float radius = .4;\n float d = sd_sphere(vec2(0.), radius);", null, '#include "iq.frag"\nfloat sd_sphere(vec3 p, vec2 radius) { return length(p) - radius.x; }\n');
  await scenario("unrelated include preserves local diagnostics", "float d = sdCircle(vec2(0.), vec2(.4));", /Change vec2\(\.4\) to \.4(?:\n|$)/, '#include "iq.frag"\n' + fn);
  for (const qualifier of ["out", "inout"]) {
    const outputPrefix = `float sdOutput(vec2 p, ${qualifier} float r) { r = 0.5; return length(p); }\n`;
    await scenario(`${qualifier} constructor requires a writable variable`, "float d = sdOutput(vec2(0.0), vec2(.4));", /Use a writable float variable/, outputPrefix);
    assert.doesNotMatch(await page.locator("#debug-error .clearer-errors").innerText(), /Change vec2/);
    await caret(3, sourceInEditor.split("\n")[2].lastIndexOf("vec2") + 3);
    await hoverText("needs a writable float variable");
    await scenario(`${qualifier} literal still requires a writable variable`, "float d = sdOutput(vec2(0.0), .4);", /Use a writable float variable/, outputPrefix);
    await scenario(`${qualifier} const variable requires a writable variable`, "const float radius = .4;\n float d = sdOutput(vec2(0.0), radius);", /Use a writable float variable/, outputPrefix);
    await edit(`${outputPrefix}void main() { float radius = .4; float d = sdOutput(vec2(0.0), radius); fragColor = vec4(d); }`);
    await page.locator("#code-status.ok").waitFor();
    assert.equal(await page.locator("#debug-error").isVisible(), false);
    await passed(`${qualifier} writable-variable replacement compiles successfully`);
  }
  await scenario("wrong vector size", "vec3 p = vec3(0.0);\n float d = sdCircle(p, 0.5);", /p should be vec2, but is declared as vec3/);
  await scenario("multiple errors retain separate popup text", "vec2 radius = vec2(0.5);\n vec2 position = vec2(0.0);\n float d = sdCircle(vec2(0.0), radius);\n float other = takePosition(position);", /Make position a vec3\./, fn + "float takePosition(vec3 p) { return p.x; }\n");
  await caret(4, 3);
  await hoverText("should be float");
  await caret(5, 3);
  await hoverText("should be vec3");
  await page.mouse.move(1200, 900);
  await page.waitForTimeout(400);
  await hoverText("should be vec3");
  await passed("caret popup switches between distinct diagnostic messages");
  await scenario("missing argument with nested constructor", "float d = sdCircle(vec2(0.0, 0.0));", /expects 2 arguments, but received 1/);
  await caret(3, 13);
  await hoverText("needs 1 more argument");
  await scenario("extra argument", "float d = sdCircle(vec2(0.0), 0.5, 1.0);", /expects 2 arguments, but received 3/);
  await caret(3, 13);
  await hoverText("1 too many argument");
  await scenario("zero arguments", "float d = sdCircle();", /expects 2 arguments, but received 0/);
  await caret(3, 13);
  await hoverText("needs 2 more arguments");
  await scenario("invalid vector component", "vec2 uv = vec2(0.0);\n float z = uv.z;", /uv is vec2/);
  await caret(4, 15);
  await hoverText("no .z on a vec2");
  await scenario("mixed swizzle naming", "vec2 uv = vec2(0.0);\n vec2 p = uv.xr;", /not a valid component selection/);
  await caret(4, 15);
  await hoverText("wrong swizzle, use xy or rg");
  await scenario("unknown function fallback", "float d = unknownFunction(0.5);", null);
  await scenario("complex expression fallback", "vec2 radius = vec2(0.5);\n float d = sdCircle(vec2(0.0), radius + radius);", null);
  await scenario("overloaded function fallback", "vec3 radius = vec3(0.5);\n float d = sdCircle(vec2(0.0), radius);", null, fn + "float sdCircle(vec2 p, vec2 r) { return 0.0; }\n");
  await scenario("vector function parameter", "float d = helper(vec2(0.5));", /radius should be float/, fn + "float helper(vec2 radius) { return sdCircle(vec2(0.0), radius); }\n");
  await scenario("multiline function signature", "vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);", /sdCircle expects argument 2 \(r\) to be float\./, "float sdCircle(\n in vec2 p,\n const highp float r\n) { return length(p) - r; }\n");
  await scenario("unrelated macro preserves argument count hint", "float d = sdCircle();", /expects 2 arguments, but received 0/, "#define UNUSED_VALUE 1.0\n" + fn);
  const reportedPrefix = "#define SMOOTHNESS 0.006\nfloat smoothEdge(in float distance) { return smoothstep(-SMOOTHNESS, SMOOTHNESS, -distance); }\n" + fn;
  await scenario("reported scalar radius with SMOOTHNESS macro", "vec2 radius = 0.4;\n float d = sdCircle(vec2(0.0), radius);", /Change vec2 radius = 0.4; to float radius = 0.4;/, reportedPrefix);
  await scenario("reported vector radius with SMOOTHNESS macro", "vec2 radius = vec2(2.,1.);\n float d = sdCircle(vec2(0.0), radius);", /radius should be float, but is declared as vec2/, reportedPrefix);
  const longPrefix = Array(125).fill("");
  longPrefix[10] = "float map(vec2 pos);";
  longPrefix[12] = fn.trim();
  longPrefix[20] = "float rounded(vec2 p, vec2 size, float radius) { return length(p) - radius; }";
  longPrefix[50] = "float combine(float a, float b, out float blend) { blend = 0.5; return min(a, b); }";
  longPrefix[111] = "#define SMOOTHNESS 0.006";
  longPrefix[112] = "float smoothEdge(in float distance) { return smoothstep(-SMOOTHNESS, SMOOTHNESS, -distance); }";
  await scenario("reported long shader layout at lines 127 and 128", "vec2 radius = vec2(2.,1.);\n float d3 = sdCircle(vec2(0.0), radius);\n" + "\n".repeat(80), /Suggestion: line 127 > Make radius a float\./, longPrefix.join("\n") + "\n", 127);
  await page.locator(".clearer-error-token").first().click();
  await page.mouse.move(1200, 900);
  await hoverText("should be float");
  await page.screenshot({ path: `${artifacts}/long-shader-caret.png` });
  await passed("clicking a highlighted token in a long shader opens the popup");
  await page.locator(".monaco-editor").hover({ position: { x: 200, y: 200 } });
  await page.mouse.wheel(0, -30);
  await page.waitForTimeout(500);
  await page.mouse.move(1200, 900);
  await hoverText("should be float");
  await passed("scrolling while the caret remains visible preserves the popup");
  await page.keyboard.press("Escape");
  await noHover();
  await page.locator(".monaco-editor").hover({ position: { x: 200, y: 200 } });
  await page.mouse.wheel(0, 15);
  await page.waitForTimeout(500);
  await noHover();
  await passed("scrolling does not reopen an Escape-dismissed popup");
  await page.keyboard.press("ArrowRight");
  await page.mouse.move(1200, 900);
  await hoverText("should be float");
  await page.locator(".monaco-editor").hover({ position: { x: 200, y: 200 } });
  const editorBox = await page.locator(".monaco-editor").boundingBox();
  let scrollSteps = 0;
  for (; scrollSteps < 50; scrollSteps++) {
    const token = page.locator(".clearer-error-token").first();
    const tokenBox = await token.count() ? await token.boundingBox() : null;
    if (!tokenBox || tokenBox.y >= editorBox.y + editorBox.height || tokenBox.y + tokenBox.height <= editorBox.y) break;
    await page.mouse.wheel(0, -1200);
    await page.waitForTimeout(80);
  }
  assert.ok(scrollSteps > 0 && scrollSteps < 50, "the scroll test must move the highlighted token out of view");
  await page.waitForTimeout(500);
  await page.mouse.move(1200, 900);
  await noHover();
  await page.locator(".monaco-editor").hover({ position: { x: 200, y: 200 } });
  let restoreSteps = 0;
  for (; restoreSteps < 80; restoreSteps++) {
    const token = page.locator(".clearer-error-token").first();
    const tokenBox = await token.count() ? await token.boundingBox() : null;
    if (tokenBox && tokenBox.y >= editorBox.y && tokenBox.y + tokenBox.height < editorBox.y + editorBox.height) break;
    await page.mouse.wheel(0, 30);
    await page.waitForTimeout(80);
  }
  assert.ok(restoreSteps < 80, "the scroll test must restore the highlighted token to view");
  await page.waitForTimeout(500);
  await page.mouse.move(1200, 900);
  await hoverText("should be float");
  await passed("scrolling the caret out of view hides the popup and back restores it");
  await page.setViewportSize({ width: 900, height: 800 });
  await scenario("narrow editor token box", "vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);", /Change vec2 radius/);
  await page.screenshot({ path: `${artifacts}/narrow-editor.png` });
  await page.setViewportSize({ width: 1600, height: 1100 });
  await context.route("**/features.json", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), enableClearerErrorsAndHighlighting: false } });
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".monaco-editor").waitFor();
  assert.ok(await page.locator("body").evaluate(el => el.classList.contains("clearer-errors-disabled")));
  await scenario("disabled feature preserves compiler errors", "vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);", null);
  await caret(3, 3);
  await page.waitForTimeout(500);
  await noHover();
  await passed("disabled feature never opens a caret popup");
  assert.match(await page.locator("#debug-error > p").innerText(), /dimension mismatch|cannot convert/);
  await scenario("disabled feature suppresses assignment suggestions", "float radius = vec2(2.,1.);", null);
  await context.unroute("**/features.json");
  await page.reload({ waitUntil: "networkidle" });
  await page.locator(".monaco-editor").waitFor();
  await edit(valid);
  await page.locator("#code-status.ok").waitFor();
  assert.equal(await page.locator(".clearer-error-token").count(), 0);
  assert.equal(await page.locator("#debug-error .clearer-errors").count(), 0);
  assert.equal(await page.locator("#debug-error").isVisible(), false);
  assert.deepEqual(errors, []);
  results.push({ name: "successful compile clears all diagnostics" });
  await writeFile(`${artifacts}/results.json`, JSON.stringify(results, null, 2));
  console.log(`passed ${results.length} live scenarios; no uncaught browser errors`);
} catch (error) {
  await page.screenshot({ path: `${artifacts}/failure.png` }).catch(() => {});
  const state = await page.evaluate(async () => {
    for (const resource of performance.getEntriesByType("resource").filter(item => /editor\.api-.*\.js/.test(item.name))) {
      const module = await import(resource.name);
      const api = Object.values(module).find(value => value && typeof value.getEditors === "function");
      const editor = api?.getEditors()[0];
      if (!editor) continue;
      const position = editor.getPosition();
      return { position, selection: editor.getSelection(), focus: editor.hasTextFocus(), visible: editor.getScrolledVisiblePosition(position), layout: editor.getLayoutInfo(), scroll: editor.getScrollTop(), source: editor.getValue(), keepOpen: editor.getContribution("editor.contrib.contentHover")?.shouldKeepOpenOnEditorMouseMoveOrLeave };
    }
  }).catch(error => ({ error: String(error) }));
  await writeFile(`${artifacts}/failure-state.json`, JSON.stringify(state ?? {}, null, 2));
  await writeFile(`${artifacts}/failure.txt`, String(error));
  throw error;
} finally {
  if (id) {
    await page.close();
    const response = await context.request.delete(`${base.origin}/api/sketches/${id}`);
    assert.ok(response.ok(), `Failed to delete disposable sketch: ${await response.text()}`);
  }
  await browser.close();
}

