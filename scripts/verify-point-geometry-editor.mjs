import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use disposable local data");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json", viewport: { width: 1500, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });
const errors = [];
const checks = [];
let id;
const shader = `void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 v2 = vec2(-0.2, 0.1);
  vec2 target = vec2(0.2, -0.1);
  vec2 direction = vec2(1., 0.);
  //point(v2)
  vec2 start = vec2(-0.3, -0.1); //line target
  vec2 origin = vec2(-0.1, 0.1); //ray direction
  //point(uv.y, 0.1) uv
  //point(-0.1, 0.5) uv
  fragColor = vec4(uv, 0.1, 1.);
}`;

try {
  const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable geometry editor verification", shader, tweaks: { main: "", baseline: { aspect: 1.5 }, variations: {} } } });
  assert(created.ok(), await created.text());
  id = (await created.json()).sketch.id;
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
  if (await page.locator("#code-editor-button").isVisible()) await page.locator("#code-editor-button").click();
  await page.getByRole("button", { name: "Debug", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".point-test").length === 5);
  const rows = page.locator(".point-test");
  async function selected(index) {
    await rows.nth(index).getByRole("button", { name: "Select", exact: true }).click();
    await page.waitForTimeout(150);
    assert.equal(await rows.nth(index).locator(".point-test-error").count(), index === 4 ? 1 : 0, `Select action ${index} failed: ${await rows.nth(index).textContent()}`);
    await page.keyboard.press("ControlOrMeta+c");
    return page.evaluate(() => navigator.clipboard.readText());
  }
  async function pin(index, u, v) {
    await rows.nth(index).getByRole("button", { name: "Pin", exact: true }).click();
    await rows.nth(index).getByRole("button", { name: "Cancel", exact: true }).waitFor();
    await page.waitForTimeout(150);
    const point = await page.evaluate(({ u, v }) => { const { image } = window.__hatchi.canvas.pointPresentation(); return { x: image.left + u * image.width, y: image.top + (1 - v) * image.height }; }, { u, v });
    await page.mouse.click(point.x, point.y);
    await rows.nth(index).getByRole("button", { name: "Unpin", exact: true }).waitFor({timeout: 5000}).catch(async error => {
      console.log(JSON.stringify({index,point,row:await rows.nth(index).textContent(),presentation:await page.evaluate(()=>{const {image,visible}=window.__hatchi.canvas.pointPresentation();return {image:image.toJSON(),visible:visible.toJSON()};})}));
      await page.screenshot({path:"playwright/point-geometry/editor-failure.png"});
      throw error;
    });
  }
  assert((await selected(0)).includes("//point(v2)"), "Select includes the expression pin");
  await rows.nth(0).getByRole("button", { name: "Unpin", exact: true }).click();
  await rows.nth(0).getByRole("button", { name: "Pin", exact: true }).waitFor();
  assert.equal((await selected(0)).trim(), "//point v2", "Unpin preserves a standalone expression");
  checks.push("Select and unpin standalone vec2 expression");
  await pin(0, 0.4, 0.3);
  assert.match(await selected(0), /point\(0\.4\d*, 0\.3\d*\) v2/, "Click pin writes normalized coordinates and preserves the value expression");
  checks.push("Repin expression using normalized screen coordinates");
  await page.locator("#code-auto-input").uncheck();
  for (const index of [1, 2]) {
    assert(await rows.nth(index).getByRole("button", { name: "Pin", exact: true }).isVisible(), "Implicit geometry origins remain pinnable");
    await pin(index, 0.4, 0.3);
    assert((await selected(index)).includes(index === 1 ? "//line(" : "//ray("));
    await rows.nth(index).getByRole("button", { name: "Unpin", exact: true }).click();
    await rows.nth(index).getByRole("button", { name: "Pin", exact: true }).waitFor();
    assert.equal((await selected(index)).trim(), index === 1 ? "//line target" : "//ray direction");
    assert.equal(await rows.nth(index).locator(".point-test-error").count(), 0, "Unpin restores the declaration origin");
  }
  checks.push("Line and ray implicit origins support pin and unpin with auto compile disabled");
  for (const expression of ["vec2(0.1, 0.2)", "undefinedPin", "uv.y, 0.1"]) {
    await selected(3);
    await page.keyboard.insertText(`//point(${expression}) uv`);
    await page.waitForFunction(({ expression }) => {
      const sample = window.__hatchi.canvas.samplePoints(0.5, 0.5, false, "cursor");
      return sample.points?.[3]?.pinExpression === (expression === "uv.y, 0.1" ? "vec2(uv.y, 0.1)" : expression) && (expression === "undefinedPin" ? !!sample.errors?.[3] : !sample.errors?.[3]);
    }, { expression });
    if (expression === "undefinedPin") {
      await rows.nth(3).locator(".point-test-error").waitFor();
      await rows.nth(3).getByRole("button", { name: "Select", exact: true }).click();
      await page.waitForTimeout(150);
      await page.keyboard.insertText("//point(vec2(0.1)) uv");
      await page.waitForFunction(() => !document.querySelectorAll(".point-test")[3].querySelector(".point-test-error"));
    }
  }
  checks.push("GLSL pin edits and error recovery update with auto compile disabled");
  await page.locator("#code-auto-input").check();
  const positions = [];
  for (const v of [0.25, 0.7]) {
    const presentation = await page.evaluate(() => { const { image, visible } = window.__hatchi.canvas.pointPresentation(); return { x: visible.left + visible.width / 2, y: image.top + image.height * 0.5, image: { left: image.left, top: image.top, width: image.width, height: image.height } }; });
    await page.mouse.move(presentation.x, presentation.image.top + (1 - v) * presentation.image.height);
    await page.waitForTimeout(200);
    const overlay = await page.locator(".point-probe-pinned:not([hidden])").filter({ hasText: "uv " }).evaluate((element) => { const dot = element.querySelector(".point-probe-dot").getBoundingClientRect(); return { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 }; });
    positions.push(overlay);
  }
  assert(positions[1].x > positions[0].x + 50, "A uv-dependent pin evaluates at the pointer sample");
  assert(Math.abs(positions[1].y - positions[0].y) < 0.1, "The constant pin component stays fixed");
  checks.push("Cursor-dependent scalar pin expression updates while its constant component stays fixed");
  await page.locator("#code-auto-input").uncheck();
  await selected(4);
  await page.keyboard.insertText("//point(0.2, 0.5) uv");
  await page.waitForFunction(() => !document.querySelectorAll(".point-test")[4].querySelector(".point-test-error"));
  await rows.nth(4).getByRole("button", { name: "Unpin", exact: true }).waitFor();
  assert(await page.locator(".point-probe-pinned:not([hidden])").filter({ hasText: "uv " }).count() >= 2, "Correcting invalid numeric coordinates restores sampling in manual mode");
  checks.push("Invalid literal-coordinate recovery without auto compile");
  await page.locator("#code-auto-input").check();
  await page.getByRole("button", { name: "Values", exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".point-probe-pinned:not([hidden])").length >= 3);
  checks.push("Default feature configuration keeps pins visible in Values");
  await page.setViewportSize({ width: 600, height: 900 });
  await page.waitForFunction(() => [...document.querySelectorAll(".point-probe")].every((element) => element.hidden));
  checks.push("Responsive hidden editor hides annotations");
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.waitForFunction(() => document.querySelectorAll(".point-probe-pinned:not([hidden])").length >= 3);
  checks.push("Annotations return when the editor is visible");
  await mkdir("playwright/point-geometry", { recursive: true });
  await page.screenshot({ path: "playwright/point-geometry/editor.png" });
  assert.deepEqual(errors, [], "No uncaught browser errors");
  await writeFile("playwright/point-geometry/editor-results.json", JSON.stringify({ checks, errors }, null, 2));
  console.log(`Passed ${checks.length} live editor checks: ${checks.join("; ")}`);
} finally {
  if (id) assert((await context.request.delete(`${base.origin}/api/sketches/${id}`)).ok(), "Remove disposable editor sketch");
  await browser.close();
}
