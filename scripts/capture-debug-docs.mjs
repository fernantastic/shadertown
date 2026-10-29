import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use a local server and database");
const setup = spawnSync(process.execPath, ["scripts/create-test-user.mjs"], { encoding: "utf8" });
assert.equal(setup.status, 0, setup.stderr);
const credentials = JSON.parse(setup.stdout.trim().split(/\r?\n/).at(-1));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
const ids = [];
page.on("pageerror", error => errors.push(String(error)));
const cases = {
  point: {
    annotations: "//point wave\n    //point uv",
    cursor: [0.64, 0.45],
  },
  circle: {
    annotations: "//circle-and-point(0.82, 0.5) d, p\n    //circle-and-point(0.5, 0.5) d, p",
    cursor: [0.82, 0.5],
  },
  "line-ray": {
    annotations: "vec2 a = vec2(0.2, 0.3);\n    vec2 b = vec2(0.7, 0.6);\n    vec2 c = vec2(0.8, 0.2);\n    //line(a, b, c)\n    //ray(a, normalize(b - a))",
    cursor: [0.5, 0.5],
  },
  graph: {
    annotations: "//graph sin(x * TAU)\n    //graph cos(x * TAU)",
    cursor: [0.5, 0.5],
  },
};
const shader = annotations => `void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    vec2 p = (uv - 0.5) * vec2(u_aspect, 1.0);
    float d = length(p) - 0.2;
    float wave = sin(uv.x * TAU);
    ${annotations}
    vec2 cell = abs(fract(uv * 10.0 - 0.5) - 0.5);
    float grid = 1.0 - smoothstep(0.005, 0.012, min(cell.x, cell.y));
    vec3 color = mix(vec3(0.035, 0.055, 0.08), vec3(0.08, 0.12, 0.16), uv.y);
    color += grid * 0.035;
    color = mix(color, vec3(0.09, 0.24, 0.29), 1.0 - smoothstep(-0.002, 0.002, d));
    float edge = 1.0 - smoothstep(0.001, 0.004, abs(d));
    color = mix(color, vec3(0.25, 0.7, 0.78), edge);
    fragColor = vec4(color, 1.0);
}`;
const output = "public/docs/images/debugging";
await mkdir(output, { recursive: true });
await mkdir("playwright/debug-docs", { recursive: true });
try {
  await page.goto(`${base.origin}/login?return=%2Fbrowse`);
  await page.locator("#account-username").fill(credentials.username);
  await page.locator("#account-password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/browse");
  for (const [name, fixture] of Object.entries(cases)) {
    const id = await page.evaluate(async ({ shader, name }) => {
      const response = await fetch("/api/sketches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: `Debug docs: ${name}`, shader, tweaks: { main: "", baseline: { aspect: 1 }, variations: {} } }) });
      if (!response.ok) throw new Error(await response.text());
      return (await response.json()).sketch.id;
    }, { shader: shader(fixture.annotations), name });
    ids.push(id);
    await page.goto(`${base.origin}/sketch/${id}?gl-debug`);
    await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady);
    await page.getByRole("button", { name: "Debug", exact: true }).click();
    const collapse = page.locator("[data-graph-collapse]");
    if (await collapse.getAttribute("aria-expanded") === (name === "graph" ? "false" : "true")) await collapse.click();
    if (name === "graph") await page.locator('[data-graph-preset="negative-one-one"]').click();
    await page.waitForTimeout(500);
    const bounds = await page.evaluate(() => Object.fromEntries(["#canvas", "#canvas-parent", "#code-panel", "#dev-panel", "#function-graph"].map(selector => {
      const e = document.querySelector(selector);
      const r = e?.getBoundingClientRect();
      return [selector, r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null];
    })));
    const rect = bounds["#canvas"];
    const side = Math.min(rect.width, rect.height);
    const image = { x: rect.x + (rect.width - side) / 2, y: rect.y + (rect.height - side) / 2, width: side, height: side };
    await page.mouse.move(image.x + image.width * fixture.cursor[0], image.y + image.height * (1 - fixture.cursor[1]));
    if (name !== "graph") {
      await page.waitForFunction(() => [...document.querySelectorAll(".point-probe:not([hidden])")].some(element => !/sampling/i.test(element.textContent)));
    }
    await page.waitForTimeout(400);
    if (name === "point") {
      const values = await page.locator(".point-probe:not([hidden])").allTextContents();
      assert(values.some(value => value.includes("wave") && value.includes("uv")));
    }
    if (name === "circle") {
      assert.equal(await page.locator(".point-probe:not([hidden]) ellipse").count(), 2);
      assert.equal(await page.locator(".point-probe:not([hidden]) ellipse.point-probe-negative").count(), 1);
    }
    if (name === "line-ray") assert.equal(await page.locator(".point-probe:not([hidden]) polyline").count(), 2);
    await page.screenshot({ path: `playwright/debug-docs/${name}-full.png` });
    if (name === "graph") await page.locator("#function-graph").screenshot({ path: `${output}/${name}.png` });
    else await page.screenshot({ path: `${output}/${name}.png`, clip: image });
    assert.equal(await page.evaluate(() => window.__hatchi.canvas.webglContext.getError()), 0);
    assert.deepEqual(errors, []);
    console.log(`captured ${name}`);
  }
} finally {
  for (const id of ids) {
    const response = await context.request.delete(`${base.origin}/api/sketches/${id}`);
    assert(response.ok(), `Could not remove disposable sketch ${id}`);
  }
  await browser.close();
}
