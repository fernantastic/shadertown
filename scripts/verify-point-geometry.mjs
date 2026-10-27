import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use a local server and disposable local data");
const output = process.env.POINT_REPORT_DIR ?? "playwright/point-geometry";
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const reports = [];
const browserErrors = [];
const near = (actual, expected, message, tolerance = 0.00002) => assert(Math.abs(actual - expected) < tolerance, `${message}: expected ${expected}, received ${actual}`);

const shader = `vec2 offsetPoint(vec2 value) { return value * 0.5 + vec2(0.1, -0.1); }
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  vec2 v2 = vec2(-0.2, 0.1);
  float n = 0.1;
  float distance = 0.12;
  //point uv
  //point(0.4, 0.2) uv
  //point(v2) uv
  //point(vec2(0.1, -0.2) * 2.) uv
  //point(uv - .5) uv
  //point(uv.y, 0.3) uv
  //point(0.3, n * 2.) uv
  //point(offsetPoint(vec2(0.2, 0.4))) uv
  //point(vec2(0.5, 0.3)) uv
  //point(0.5, 0.3) uv
  //point(v2)
  //point-circle(v2) distance, p
  //point-circle(uv.y, 0.3) distance, p
  //point-circle(0.3, n * 2.) distance, p
  vec2 start = vec2(-0.3, -0.2); //line v2
  //line(v2) vec2(0.2, -0.1), offsetPoint(vec2(0.2, 0.4))
  //line(v2) vec2(-0.1), vec2(0.), vec2(0.1), vec2(0.2), vec2(0.3), vec2(0.4), vec2(0.5)
  vec2 origin = vec2(-0.1, 0.1); //ray vec2(1., 0.)
  //ray(v2) vec2(0., 1.)
  //ray(v2) vec2(-1., -2.)
  //ray(v2) vec2(0.)
  //line(0.4, 0.2) vec2(0.2, 0.1)
  //ray(0.4, 0.2) vec2(1., 1.)
  /* //line unknown */
  fragColor = vec4(uv, 0.2, 1.);
}`;

async function sample(page, x = 0.61, y = 0.37, key = "geometry-check") {
  return page.evaluate(async ({ x, y, key }) => {
    const canvas = window.__hatchi.canvas;
    canvas.releasePointSample(key);
    let result = canvas.samplePoints(x, y, true, key);
    for (let attempt = 0; attempt < 120 && !result.error; attempt++) {
      if (result.pixels && canvas._pointSamplers.every((sampler) => !sampler.labels.length || sampler.error || sampler.targets.get(key)?.ready)) break;
      await new Promise(requestAnimationFrame);
      result = canvas.samplePoints(x, y, false, key);
    }
    const data = result.pixels;
    const floats = data && new Float32Array(data.buffer, data.byteOffset, data.length);
    const points = result.labels.map((label, index) => {
      const metadata = result.labels.length * 16 + index * 8;
      const positions = [];
      for (let vertex = 0; data && vertex < 8; vertex++) {
        const offset = result.labels.length * 32 + index * 64 + vertex * 8;
        if (!data[offset + 2]) break;
        positions.push([floats[offset], floats[offset + 1]]);
      }
      return { label, reference: result.points[index], error: result.errors?.[index], reached: data?.[metadata + 2], circle: data?.[metadata + 3], value: floats ? Array.from(floats.slice(index * 8, index * 8 + 4)) : [], positions };
    });
    canvas.releasePointSample(key);
    if (canvas._glErrorReported || canvas._gl.getError() !== canvas._gl.NO_ERROR) throw new Error("Unexpected WebGL error while sampling geometry");
    const { image, visible } = canvas.pointPresentation();
    const rect = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });
    return { error: result.error, points, size: canvas.passPixelSize("main"), image: rect(image), visible: rect(visible) };
  }, { x, y, key });
}

async function load(page, source) {
  await page.evaluate((source) => window.__hatchi.canvas.loadShader(source), source);
  await page.waitForFunction(() => window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
}

async function checkGeometry(page, name, x = 0.61, y = 0.37) {
  await page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
  const result = await sample(page, x, y);
  assert(!result.error, result.error);
  assert.equal(result.points.length, 23, `${name}: marker count`);
  for (const point of result.points) assert(!point.error, `${name}: ${point.label}: ${point.error}`);
  const { width, height } = result.size;
  const uv = [(Math.min(width - 1, Math.floor(x * width)) + 0.5) / width, (Math.min(height - 1, Math.floor(y * height)) + 0.5) / height];
  const position = ([px, py]) => [0.5 + px * Math.min(width, height) / width, 0.5 + py * Math.min(width, height) / height];
  const expected = [[], [], [[-0.2, 0.1]], [[0.2, -0.4]], [[uv[0] - 0.5, uv[1] - 0.5]], [[uv[1], 0.3]], [[0.3, 0.2]], [[0.2, 0.1]], [[0.5, 0.3]], [], [[-0.2, 0.1]], [[-0.2, 0.1]], [[uv[1], 0.3]], [[0.3, 0.2]], [[-0.3, -0.2], [-0.2, 0.1]], [[-0.2, 0.1], [0.2, -0.1], [0.2, 0.1]], [[-0.2, 0.1], [-0.1, -0.1], [0, 0], [0.1, 0.1], [0.2, 0.2], [0.3, 0.3], [0.4, 0.4], [0.5, 0.5]], [[-0.1, 0.1], [1, 0]], [[-0.2, 0.1], [0, 1]], [[-0.2, 0.1], [-1, -2]], [[-0.2, 0.1], [0, 0]], [[0.4, 0.2], [0.2, 0.1]], [[0.4, 0.2], [1, 1]]];
  expected.forEach((vertices, index) => {
    assert.equal(result.points[index].positions.length, vertices.length, `${name}: position count ${index}`);
    vertices.forEach((vertex, point) => {
      const normalized = (index >= 21 && point === 0) || (index >= 17 && index <= 20 && point === 1) || (index === 22 && point === 1) ? vertex : position(vertex);
      normalized.forEach((value, axis) => near(result.points[index].positions[point][axis], value, `${name}: marker ${index}, vertex ${point}, axis ${axis}`));
    });
  });
  for (const index of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) uv.forEach((value, axis) => near(result.points[index].value[axis], value, `${name}: captured UV ${index}`));
  for (const index of [11, 12, 13]) {
    assert.equal(result.points[index].circle, 1, `${name}: circle metadata`);
    near(result.points[index].value[0], 0.12, `${name}: circle distance`);
  }
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => document.querySelectorAll(".point-probe-pinned:not([hidden])").length >= 10);
  const overlays = await page.locator(".point-probe-pinned:not([hidden])").evaluateAll((elements) => elements.map((element) => {
    const dot = element.querySelector(".point-probe-dot").getBoundingClientRect();
    const svg = element.querySelector("svg").getBoundingClientRect();
    const path = element.querySelector("polyline");
    const circle = element.querySelector("ellipse");
    return { text: element.textContent, x: dot.left + dot.width / 2, y: dot.top + dot.height / 2, path: path?.getAttribute("points").split(" ").map((point) => point.split(",").map(Number)), clip: { left: svg.left, top: svg.top, width: svg.width, height: svg.height }, radius: circle && [Number(circle.getAttribute("rx")), Number(circle.getAttribute("ry"))] };
  }));
  const image = result.image;
  const toScreen = ([px, py]) => [image.left + px * image.width, image.top + (1 - py) * image.height];
  const rays = overlays.filter((overlay) => overlay.path?.length === 2 && overlay.text.startsWith("vec2("));
  assert(rays.length >= 4, `${name}: ray overlays visible`);
  for (const ray of rays) {
    near(ray.path[0][0] + ray.clip.left, ray.x, `${name}: ray begins at dot x`, 0.1);
    near(ray.path[0][1] + ray.clip.top, ray.y, `${name}: ray begins at dot y`, 0.1);
  }
  for (const [value, dx, dy] of [["(1, 0)", 1, 0], ["(0, 1)", 0, -1], ["(-1, -2)", -1, 2], ["(0, 0)", 0, 0], ["(1, 1)", 1, -1]]) {
    const ray = rays.find((overlay) => overlay.text.endsWith(` ${value}`));
    assert(ray, `${name}: ray ${value} visible`);
    const delta = [ray.path[1][0] - ray.path[0][0], ray.path[1][1] - ray.path[0][1]];
    assert.equal(Math.sign(delta[0]), Math.sign(dx), `${name}: forward ray x ${value}`);
    assert.equal(Math.sign(delta[1]), Math.sign(dy), `${name}: forward ray y ${value}`);
    if (dx && dy) near(delta[1] / delta[0], dy / dx, `${name}: ray slope ${value}`);
  }
  for (const overlay of overlays.filter((overlay) => overlay.path)) {
    for (const key of ["left", "top", "width", "height"]) near(overlay.clip[key], result.visible[key], `${name}: geometry clip ${key}`, 0.1);
  }
  const eight = overlays.find((overlay) => overlay.path?.length === 8);
  assert(eight, `${name}: eight-point polyline visible`);
  const first = toScreen(position([-0.2, 0.1]));
  near(eight.path[0][0] + eight.clip.left, first[0], `${name}: polyline x`, 0.1);
  near(eight.path[0][1] + eight.clip.top, first[1], `${name}: polyline y`, 0.1);
  for (const overlay of overlays.filter((overlay) => overlay.radius)) {
    const radius = 0.12 * Math.min(image.width, image.height);
    overlay.radius.forEach((value) => near(value, radius, `${name}: circle radius`, 0.15));
  }
  await page.screenshot({ path: `${output}/${name}.png` });
  reports.push({ name, result, overlays });
  console.log(`Passed ${name}`);
}

try {
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json", viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr, permissions: ["clipboard-read", "clipboard-write"] });
    let id;
    try {
      const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable point geometry verification", shader, tweaks: { main: "", baseline: { sketch: {}, aspect: 1.5, downsample: 1, fixedResolution: 1200 }, variations: {} } } });
      assert(created.ok(), await created.text());
      id = (await created.json()).sketch.id;
      const page = await context.newPage();
      page.on("pageerror", (error) => browserErrors.push(error.message));
      await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
      await page.locator("#canvas").waitFor();
      if (await page.locator("#code-editor-button").isVisible()) await page.locator("#code-editor-button").click();
      await page.getByRole("button", { name: "Debug", exact: true }).click();
      await checkGeometry(page, `dpr-${dpr}-landscape`);
      await checkGeometry(page, `dpr-${dpr}-pixel-parity`, 0.123, 0.786);
      await page.setViewportSize({ width: 1200, height: 850 });
      await checkGeometry(page, `dpr-${dpr}-resized`);
      await page.evaluate(() => { const c = window.__hatchi.canvas; c.fixedPassResolution = null; c.passSettings.main.downsample = 0.5; });
      await checkGeometry(page, `dpr-${dpr}-downsampled`);
      await page.evaluate(() => window.__hatchi.canvas.setCaptureSize({ width: 800, height: 1200 }));
      await checkGeometry(page, `dpr-${dpr}-portrait`);
      for (const [name, crop] of [["contain", { x: 0, y: 200, w: 800, h: 400 }], ["cover", { x: -400, y: 0, w: 1600, h: 800 }], ["offset", { x: 100, y: 150, w: 600, h: 400 }]]) {
        await page.evaluate((crop) => { const c = window.__hatchi.canvas; c.setCaptureSize({ width: 800, height: 800 }); c.setCaptureViewport(crop); }, crop);
        await checkGeometry(page, `dpr-${dpr}-${name}`);
      }
      await page.evaluate(() => { const c = window.__hatchi.canvas; c.setCaptureSize(null); c.setCaptureViewport(null); });
      await load(page, `vec2 localPoint(vec2 p) {
        vec2 local = p * 0.5;
        //point(local) local
        //line(local) p, vec2(0.2)
        return local;
      }
      void main() {
        vec2 uv = gl_FragCoord.xy / u_resolution;
        vec2 p = localPoint(vec2(0.2, -0.4));
        //point(vec2(sin(u_time) * 0.2, 0.1)) u_time
        for (int i = 0; i < 3; i++) {
          vec2 stepPoint = vec2(float(i) * 0.1);
          //point(stepPoint) stepPoint
        }
        fragColor = vec4(uv, 0., 1.);
      }`);
      const animated = await sample(page);
      assert(!animated.error && animated.points.every((point) => !point.error), "Function locals and loop locals compile");
      const normalized = (value, axis) => 0.5 + value * Math.min(animated.size.width, animated.size.height) / (axis ? animated.size.height : animated.size.width);
      [0.1, -0.2].forEach((value, axis) => near(animated.points[0].positions[0][axis], normalized(value, axis), "Function-local pin"));
      near(animated.points[2].positions[0][0], normalized(Math.sin(animated.points[2].value[0]) * 0.2, 0), "Uniform expression evaluated in the same sample", 0.0003);
      animated.points[3].positions[0].forEach((value, axis) => near(value, normalized(0.2, axis), "Loop pin retains final reached iteration"));
      await page.waitForTimeout(150);
      const later = await sample(page);
      assert(later.points[2].value[0] > animated.points[2].value[0], "Animated pins keep updating");
      reports.push({ name: `dpr-${dpr}-functions-loops-animation`, result: animated });
      const secondPassSource = `void main() {
        //point(vec2(-0.2)) vec2(0.1)
        fragColor = vec4(0.1);
        #ifdef USE_SECOND_PASS
        fragData = vec4(0.);
        #endif
      }
      #ifdef USE_SECOND_PASS
      void main_pass_two() {
        //line(vec2(0.1)) vec2(0.2), vec2(0.3)
        //ray(vec2(0.1)) vec2(-1., 2.)
        fragColor = vec4(0.2);
      }
      #endif`;
      const secondFixture = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable two-pass geometry verification", shader: secondPassSource, tweaks: { main: "", baseline: { twoPass: true }, variations: {} } } });
      assert(secondFixture.ok(), await secondFixture.text());
      const secondId = (await secondFixture.json()).sketch.id;
      const secondPage = await context.newPage();
      secondPage.on("pageerror", (error) => browserErrors.push(error.message));
      try {
        await secondPage.goto(`${base.origin}/sketch/${secondId}`, { waitUntil: "networkidle" });
        await secondPage.waitForFunction(() => window.__hatchi?.canvas.program && !window.__hatchi.canvas.pendingRecompile);
        assert(await secondPage.evaluate(() => window.__hatchi.canvas.hasSecondPass), "Fixture uses the actual two-pass pipeline");
        const secondPass = await sample(secondPage);
        assert(!secondPass.error, secondPass.error);
        assert.equal(secondPass.points.length, 3);
        assert.deepEqual(secondPass.points.map((point) => point.positions.length), [1, 3, 2], "Positions merge from both render passes");
        assert(secondPass.points.every((point) => point.reached), "Both render passes reached their markers");
        reports.push({ name: `dpr-${dpr}-two-pass`, result: secondPass });
      } finally {
        await secondPage.close();
        assert((await context.request.delete(`${base.origin}/api/sketches/${secondId}`, { maxRetries: 2 })).ok(), "Remove disposable two-pass sketch");
      }
      await page.evaluate(() => window.__hatchi.canvas.loadShaderChain([
        { name: "buffer", source: "void main() {\n //point(vec2(-0.1)) vec2(0.2)\n fragColor = vec4(0.1);\n}" },
        { name: "image", source: "void main() {\n //line(vec2(0.1)) vec2(0.2), vec2(0.3)\n //ray(vec2(-0.2)) vec2(1., -1.)\n fragColor = vec4(0.2);\n}" },
      ]));
      const chain = await sample(page);
      assert(!chain.error, chain.error);
      assert.deepEqual(chain.points.map((point) => point.positions.length), [1, 3, 2], "Positions concatenate across chained shader passes");
      assert(chain.points.every((point) => point.reached), "Chained passes reach their markers");
      reports.push({ name: `dpr-${dpr}-chain`, result: chain });
      const invalid = `void main() {
        vec2 uv = gl_FragCoord.xy / u_resolution;
        //point(vec2(0.1)) uv
        //point(undefinedName) uv
        //point(0.3) uv
        //line(vec2(0.)) vec2(0.1), vec2(0.2), vec2(0.3), vec2(0.4), vec2(0.5), vec2(0.6), vec2(0.7), vec2(0.8)
        //ray(vec2(0.)) vec2(1.), vec2(2.)
        //line(vec2(0.)) 0.3
        //point(vec2(0.1) uv
        //point(-0.1, 0.5) uv
        if (uv.x < 0.) {
          //point(vec2(0.1)) uv
        }
        //point(vec2(0.2)) uv
        fragColor = vec4(uv, 0., 1.);
      }`;
      await load(page, invalid);
      const errors = await sample(page);
      assert(!errors.error, errors.error);
      for (const index of [1, 2, 3, 4, 5, 6, 7]) assert(errors.points[index].error, `Invalid marker ${index} reports its own error`);
      assert(errors.points[0].reached && errors.points[9].reached, "Valid markers survive invalid expressions");
      assert.equal(errors.points[8].reached, 0, "Unreached expression has no stale value");
      reports.push({ name: `dpr-${dpr}-error-isolation`, result: errors });
      await load(page, shader);
      await checkGeometry(page, `dpr-${dpr}-error-recovery`);
      await load(page, shader.replace("//point(v2) uv", "//point(vec2(0.1, -0.2)) uv"));
      const editedPin = await sample(page);
      const editedPosition = [0.5 + 0.1 * Math.min(editedPin.size.width, editedPin.size.height) / editedPin.size.width, 0.5 - 0.2 * Math.min(editedPin.size.width, editedPin.size.height) / editedPin.size.height];
      editedPosition.forEach((value, axis) => near(editedPin.points[2].positions[0][axis], value, "Changing only the GLSL pin recompiles the capture"));
      reports.push({ name: `dpr-${dpr}-pin-edit`, result: editedPin });
    } finally {
      if (id) {
        const deleted = await context.request.delete(`${base.origin}/api/sketches/${id}`, { maxRetries: 2 });
        assert(deleted.ok(), `Remove disposable sketch ${id}`);
      }
      await context.close();
    }
  }
  assert.deepEqual(browserErrors, [], "No uncaught browser errors");
  await writeFile(`${output}/results.json`, JSON.stringify({ reports, browserErrors }, null, 2));
  console.log(`Passed ${reports.length} live geometry scenarios, nested GLSL, local variables, scalar pairs, legacy coordinates, circles, polylines, rays, resize, DPR, downsampling, and isolated errors`);
} finally {
  await browser.close();
}
