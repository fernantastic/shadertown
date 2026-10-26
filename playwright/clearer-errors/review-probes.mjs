import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8794");
if (!["localhost", "127.0.0.1"].includes(base.hostname)) throw new Error("Use local D1 only");
const browser = await chromium.launch();
const context = await browser.newContext({ storageState: "playwright/.auth/clearer-errors-local.json", viewport: { width: 1600, height: 1100 } });
const page = await context.newPage();
const uncaught = [];
page.on("pageerror", error => uncaught.push(error.message));
const folder = "playwright/clearer-errors/review-probes";
await mkdir(folder, { recursive: true });
const circle = "float sdCircle(vec2 p, float r) { return length(p) - r; }\n";
const valid = "void main() { fragColor = vec4(1.0); }";
const records = [];
let id;
async function source(code, expected = "error") {
  await page.locator('.monaco-editor [role="textbox"]').first().focus();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.press("ControlOrMeta+Shift+End");
  await page.keyboard.insertText(code);
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.locator(`#code-status.${expected}`).waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
}
async function record(name, code, expected = "error") {
  await source(valid, "ok");
  await source(code, expected);
  const compiler = await page.locator("#debug-error > p").innerText();
  const instructions = await page.locator("#debug-error .clearer-errors").count() ? await page.locator("#debug-error .clearer-errors").innerText() : "";
  const item = { name, code, compiler, instructions };
  records.push(item);
  await page.screenshot({ path: `${folder}/${name}.png` });
  console.log(JSON.stringify(item));
  return item;
}
try {
  const response = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable clearer errors review probes", shader: valid, tweaks: { main: "", baseline: {}, variations: {} }, isDraft: false } });
  assert.ok(response.ok(), await response.text());
  id = (await response.json()).sketch.id;
  await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
  await page.locator(".monaco-editor").waitFor();
  const button = page.locator("#code-editor-button");
  if (await button.isVisible()) await button.click();
  const loop = circle + "vec2 radius = vec2(0.5);\nvoid main() {\n for (float radius = 0.5; radius < 1.0; radius += 0.1) {\n  float d = sdCircle(vec3(0.0), radius);\n }\n fragColor = vec4(1.0);\n}";
  const first = await record("loop-shadow", loop);
  assert.doesNotMatch(first.instructions, /radius should|Make radius/);
  assert.match(first.instructions, /vec3\(0.0\) should be vec2/);
  await record("loop-control", loop.replace("sdCircle(vec3(0.0), radius)", "sdCircle(vec2(0.0), radius)"), "ok");
  const empty = circle + "float radius = 0.5;\nvoid unused(vec2 radius) {}\nvoid main() {\n float d = sdCircle(vec3(0.0), radius);\n fragColor = vec4(1.0);\n}";
  const second = await record("empty-function-parameter", empty);
  assert.doesNotMatch(second.instructions, /radius should|Make radius/);
  assert.match(second.instructions, /vec3\(0.0\) should be vec2/);
  await record("empty-function-control", empty.replace("sdCircle(vec3(0.0), radius)", "sdCircle(vec2(0.0), radius)"), "ok");
  for (const qualifier of ["out", "inout"]) {
    const output = `float sdOutput(vec2 p, ${qualifier} float r) { r = 0.5; return length(p); }\nvoid main() {\n float d = sdOutput(vec2(0.0), vec2(.4));\n fragColor = vec4(1.0);\n}`;
    const diagnostic = await record(`${qualifier}-argument`, output);
    assert.match(diagnostic.instructions, /Use a writable float variable/);
    assert.doesNotMatch(diagnostic.instructions, /Change vec2/);
    const changed = await record(`${qualifier}-suggested-replacement`, output.replace("vec2(.4)", ".4"));
    assert.match(changed.compiler, /out|l-value|lvalue|constant|modifiable|assign/i);
    assert.match(changed.instructions, /Use a writable float variable/);
    await record(`${qualifier}-writable-variable-control`, output.replace("float d =", "float radius = .4;\n float d =").replace("vec2(.4)", "radius"), "ok");
  }
  const expectUnfixed = process.env.EXPECT_UNFIXED === "1";
  const checkReview = (text, pattern) => expectUnfixed ? assert.match(text, pattern) : assert.doesNotMatch(text, pattern);
  const caseSource = circle + "vec2 radius = vec2(.5);\nvoid main() {\n switch (1) { case 1:\n float radius = .4;\n float d = sdCircle(vec3(0.), radius);\n break; }\n fragColor = vec4(1.);\n}";
  const caseResult = await record("case-label-shadow", caseSource);
  checkReview(caseResult.instructions, /radius should be float, but is declared as vec2/);
  await record("case-label-control", caseSource.replace("sdCircle(vec3(0.), radius)", "sdCircle(vec2(0.), radius)"), "ok");
  const conditionSource = "float checkCondition(vec2 p, bool radius) { return length(p); }\nvec2 radius = vec2(.5);\nvoid main() {\n while (bool radius = false) {\n float d = checkCondition(vec3(0.), radius);\n break; }\n fragColor = vec4(1.);\n}";
  const conditionResult = await record("condition-declaration-shadow", conditionSource);
  checkReview(conditionResult.instructions, /radius should be bool, but is declared as vec2/);
  await record("condition-declaration-control", conditionSource.replace("checkCondition(vec3(0.), radius)", "checkCondition(vec2(0.), radius)"), "ok");
  const includeSource = '#include "iq.frag"\nfloat sd_sphere(vec3 p, vec2 radius) { return length(p) - radius.x; }\nvoid main() {\n float radius = .4;\n float d = sd_sphere(vec2(0.), radius);\n fragColor = vec4(d);\n}';
  const includeResult = await record("included-overload", includeSource);
  checkReview(includeResult.instructions, /radius should be vec2, but is declared as float/);
  await record("included-overload-control", includeSource.replace("sd_sphere(vec2(0.), radius)", "sd_sphere(vec3(0.), radius)"), "ok");
  assert.deepEqual(uncaught, []);
  await writeFile(`${folder}/results.json`, JSON.stringify({ records, uncaught }, null, 2));
  console.log("All 3 review regressions are fixed; successful control cases still compile.");
} finally {
  if (id) {
    await page.close();
    const response = await context.request.delete(`${base.origin}/api/sketches/${id}`);
    assert.ok(response.ok(), `Disposable sketch cleanup failed: ${response.status()}`);
  }
  await browser.close();
}
