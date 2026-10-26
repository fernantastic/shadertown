import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3002");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Use the local D1 backend only");
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/clearer-errors-local.json", viewport: { width: 1600, height: 1100 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const artifacts = "playwright/clearer-errors";
await mkdir(artifacts, { recursive: true });
const fn = "float sdCircle(vec2 p, float r) { return length(p) - r; }\n";
const valid = `${fn}void main() { fragColor = vec4(1.0); }`;
let id;
const results = [];
async function edit(source) {
  const input = page.locator('.monaco-editor [role="textbox"]').first();
  await input.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(source);
  await page.keyboard.press("ControlOrMeta+Enter");
}
async function scenario(name, body, expected, prefix = fn) {
  await edit(valid);
  await page.locator("#code-status.ok").waitFor();
  await page.waitForFunction(() => !document.querySelector(".clearer-error-token"));
  await edit(`${prefix}void main() {\n${body}\n fragColor = vec4(1.0);\n}`);
  await page.locator("#code-status.error").waitFor();
  await page.waitForTimeout(500);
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
  assert.match(await page.locator(".monaco-hover:visible").innerText(), /Suggestion: line 3/);
  assert.match(await page.locator(".monaco-hover:visible").innerText(), /dimension mismatch/);
  results.push({ name: "hover shows instructions and original compiler errors" });
  await page.mouse.move(1000, 900);
  await scenario("vector argument", "vec2 radius = vec2(0.5);\n float d = sdCircle(vec2(0.0), radius);", /Pass a float value/);
  await scenario("wrong vector size", "vec3 p = vec3(0.0);\n float d = sdCircle(p, 0.5);", /p should be vec2, but is declared as vec3/);
  await scenario("missing argument with nested constructor", "float d = sdCircle(vec2(0.0, 0.0));", /expects 2 arguments, but received 1/);
  await scenario("extra argument", "float d = sdCircle(vec2(0.0), 0.5, 1.0);", /expects 2 arguments, but received 3/);
  await scenario("zero arguments", "float d = sdCircle();", /expects 2 arguments, but received 0/);
  await scenario("invalid vector component", "vec2 uv = vec2(0.0);\n float z = uv.z;", /uv is vec2/);
  await scenario("mixed swizzle naming", "vec2 uv = vec2(0.0);\n vec2 p = uv.xr;", /not a valid component selection/);
  await scenario("unknown function fallback", "float d = unknownFunction(0.5);", null);
  await scenario("complex expression fallback", "vec2 radius = vec2(0.5);\n float d = sdCircle(vec2(0.0), radius + radius);", null);
  await scenario("overloaded function fallback", "vec3 radius = vec3(0.5);\n float d = sdCircle(vec2(0.0), radius);", null, fn + "float sdCircle(vec2 p, vec2 r) { return 0.0; }\n");
  await scenario("vector function parameter", "float d = helper(vec2(0.5));", /radius should be float/, fn + "float helper(vec2 radius) { return sdCircle(vec2(0.0), radius); }\n");
  await scenario("multiline function signature", "vec2 radius = 0.5;\n float d = sdCircle(vec2(0.0), radius);", /function declaration on line 1/, "float sdCircle(\n in vec2 p,\n const highp float r\n) { return length(p) - r; }\n");
  await scenario("macro fallback", "float d = sdCircle();", null, "#define UNUSED_VALUE 1.0\n" + fn);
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
  assert.match(await page.locator("#debug-error > p").innerText(), /dimension mismatch|cannot convert/);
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
} finally {
  if (id) {
    await page.close();
    const response = await context.request.delete(`${base.origin}/api/sketches/${id}`);
    assert.ok(response.ok(), `Failed to delete disposable sketch: ${await response.text()}`);
  }
  await browser.close();
}

