import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import ts from "typescript";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
assert(["127.0.0.1", "localhost"].includes(base.hostname), "Use disposable local data");
const output = process.env.POINT_REPORT_DIR ?? "playwright/drawing-loops";
await mkdir(output, { recursive: true });
const moduleURL = (source) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const parserURL = moduleURL(ts.transpileModule(await readFile("src/shaderlibrary/editor/PointMarkers.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText);
const { pointMarkers, pointComment } = await import(parserURL);
const scrubberURL = moduleURL(ts.transpileModule(await readFile("src/shaderlibrary/editor/scrubber.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace('"./PointMarkers"', JSON.stringify(parserURL)));
const { literalAt, vectorAt } = await import(scrubberURL);
for (const name of ["point", "circle", "line", "ray"]) {
  const text = `//${name}(vec2(-0.37, 0.2), vec2(0.3))`;
  const literal = literalAt(text, 1, text.indexOf("0.37") + 2);
  assert.equal(literal.value, -0.37, `${name}: signed argument scrubs`);
  assert.equal(literal.promotable, false, `${name}: annotation values stay literal`);
  assert.equal(vectorAt(text, 1, text.indexOf("vec2") + 2).promotable, false);
}
assert.equal(literalAt("//point-circle 0.37", 1, 18), null, "Removed annotation is not scrubbable");
assert.equal(literalAt("// prose //ray 0.37", 1, 17), null, "Ordinary comments remain ignored");
for (const text of ["//line(ro, pp)", "//ray(ro, normalize(rd + vec2(0.1, 0.2)))", "//line(pp)", "//ray(rd)", "//line(, pp, ro)", "//line (ro, pp)"]) {
  const [marker] = pointMarkers(text);
  assert(!marker.error, `${text}: ${marker.error}`);
  const moved = pointMarkers(pointComment(marker, [0.4, 0.3]))[0];
  assert(!moved.error && moved.pinExpression, `${text}: click pin remains valid`);
  const unpinned = pointMarkers(pointComment(marker, null))[0];
  assert(!unpinned.error && !unpinned.pinExpression, `${text}: unpin preserves all endpoint arguments`);
  assert.deepEqual(unpinned.vertices.slice(1), marker.vertices.slice(1));
}
for (const text of ["//line(ro) pp", "//ray(ro, rd, pp)", "//line()", "//ray(ro,)", "//line(ro, pp", "//line(ro, p1, p2, p3, p4, p5, p6, p7, p8)"]) assert(pointMarkers(text)[0].error, `${text}: reports a parser error`);

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const errors = [];
const reports = [];
const near = (actual, expected, name, tolerance = 0.002) => assert(Math.abs(actual - expected) < tolerance, `${name}: expected ${expected}, got ${actual}`);
const shader = (iterations, mode = "normal") => `float sdCircle(vec2 p, float radius) { return length(p) - radius; }
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  float tt = 0.0;
  vec2 ro = p;
  vec2 rd = normalize(p);
  //point(ro)
  //ray(ro, rd)
  for (int i = 0; i < ${iterations}; i++) {
    ${mode === "break" ? "if (i == 3) break;" : mode === "continue" ? "if (i % 2 == 1) continue;" : ""}
    tt += 1. / 5.;
    vec2 pp = ro + rd * tt; float d = sdCircle(p, 0.5);
    //line(ro, pp)
    //circle(pp) d
    //point(pp)
  }
  fragColor = vec4(0.05, 0.05, 0.05, 1.);
}`;

async function capture(page, executions, history = executions) {
  return page.evaluate(async ({ executions, history }) => {
    const c = window.__hatchi.canvas;
    const key = "loop-verification";
    c.releasePointSample(key);
    let sample;
    for (let attempt = 0; attempt < 180; attempt++) {
      sample = c.samplePoints(0.63, 0.41, true, key);
      if (sample.error) throw new Error(sample.error);
      if (sample.errors?.some(Boolean)) throw new Error(sample.errors.filter(Boolean).join("\n"));
      const settled = c._pointSamplers.every((sampler) => {
        if (!sampler.labels.length) return true;
        const target = sampler.targets.get(key);
        if (!target?.ready) return false;
        let count = 1;
        for (let index = 0; index < sampler.labels.length; index++) count = Math.max(count, target.result[sampler.labels.length * 16 + index * 8 + 2]);
        return (target.instances?.length ?? 0) === (count > 1 ? Math.min(count, 64) : 0);
      });
      if (settled && sample.pixels && sample.pixels[sample.labels.length * 16 + 2 * 8 + 2] === executions && (history <= 1 || sample.instances?.length === Math.min(history, 64))) break;
      await new Promise(requestAnimationFrame);
    }
    const decode = (sample) => {
      if (!sample.pixels) throw new Error("No sample data");
      const pixels = sample.pixels;
      const f = new Float32Array(pixels.buffer, pixels.byteOffset, pixels.length);
      return sample.labels.map((label, index) => {
        const metadata = sample.labels.length * 16 + index * 8;
        const positions = [];
        for (let vertex = 0; vertex < 8; vertex++) {
          const offset = sample.labels.length * 32 + index * 64 + vertex * 8;
          if (!pixels[offset + 2]) break;
          positions.push([f[offset], f[offset + 1]]);
        }
        return { label, reached: pixels[metadata + 2], value: Array.from(f.slice(index * 8, index * 8 + 4)), positions, circle: pixels[metadata + 3] };
      });
    };
    const result = { primary: decode(sample), instances: sample.instances?.map(decode), size: c.passPixelSize("main"), glError: c._glErrorReported || c._gl.getError() !== c._gl.NO_ERROR };
    c.releasePointSample(key);
    return result;
  }, { executions, history });
}

try {
  for (const dpr of [1, 2]) {
    const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/point-circle-local.json", viewport: { width: 1440, height: 1000 }, deviceScaleFactor: dpr });
    let id;
    try {
      const created = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable drawing loop verification", shader: shader(5), tweaks: { main: "", baseline: { aspect: 1.5, downsample: 1 }, variations: {} } } });
      assert(created.ok(), await created.text());
      id = (await created.json()).sketch.id;
      const page = await context.newPage();
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(`${base.origin}/sketch/${id}`, { waitUntil: "networkidle" });
      if (await page.locator("#code-editor-button").isVisible()) await page.locator("#code-editor-button").click();
      await page.getByRole("button", { name: "Debug", exact: true }).click();
      const point = await page.evaluate(() => { const { image } = window.__hatchi.canvas.pointPresentation(); return [image.left + image.width * 0.63, image.top + image.height * 0.59]; });
      await page.mouse.move(...point);
      for (const [iterations, mode, executions] of [[5, "normal", 5], [2, "normal", 2], [0, "normal", 0], [7, "normal", 7], [9, "break", 3], [6, "continue", 3], [70, "normal", 70], [5, "normal", 5]]) {
        await page.evaluate((source) => window.__hatchi.canvas.loadShader(source), shader(iterations, mode));
        await page.waitForFunction(() => window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
        const result = await capture(page, executions);
        assert(!result.glError, "No WebGL errors");
        assert.equal(result.primary.length, 5, "One debug row per annotation");
        assert.deepEqual(result.primary.map((point) => point.reached), [1, 1, executions, executions, executions]);
        const ro = result.primary[0].value;
        const length = Math.hypot(ro[0], ro[1]);
        const rd = [ro[0] / length, ro[1] / length];
        const position = ([x, y]) => [x, y];
        if (executions > 1) {
          assert.equal(result.instances.length, Math.min(executions, 64));
          for (const [iteration, instance] of result.instances.entries()) {
            assert.deepEqual(instance.map((point) => point.reached), [iteration === 0 ? 1 : 0, iteration === 0 ? 1 : 0, 1, 1, 1]);
            const pp = [ro[0] + rd[0] * 0.2 * (iteration + 1), ro[1] + rd[1] * 0.2 * (iteration + 1)];
            for (const index of [2, 3, 4]) {
              const actual = instance[index].positions[index === 2 ? 1 : 0];
              position(pp).forEach((value, axis) => near(actual[axis], value, `Iteration ${iteration}, annotation ${index}`, executions > 64 ? 0.08 : 0.004));
            }
            assert.equal(instance[3].circle, 1, "Each circle retains radius metadata");
            near(instance[3].value[0], length - 0.5, "Circle reads the loop-local d");
          }
        }
        await page.waitForFunction((count) => document.querySelectorAll(".point-probe-pinned:not([hidden])").length === 2 + count * 3, Math.min(executions, 64), { timeout: 15000 });
        assert.equal(await page.locator(".point-test").count(), 5);
        assert.equal(await page.locator(".point-test-error").count(), 0);
        if (iterations === 5 && mode === "normal") await page.screenshot({ path: `${output}/dpr-${dpr}-raymarch.png` });
        reports.push({ dpr, iterations, mode, executions, captured: result.instances?.length ?? 0 });
      }
      await page.mouse.move(5, 5);
      assert.equal(await page.locator(".point-probe-pinned:not([hidden])").count(), 17, "Explicit origins stay visible when the cursor leaves");
      const dynamic = `uniform float rou_test_steps;\n${shader(5).replace("i < 5", "i < int(rou_test_steps)")}`;
      await page.evaluate((source) => window.__hatchi.canvas.loadShader(source), dynamic);
      await page.waitForFunction(() => window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
      for (const executions of [5, 2, 0, 7, 1, 5]) {
        await page.evaluate((steps) => window.__hatchi.canvas.pendingUniforms.set("rou_test_steps", [steps]), executions);
        const result = await capture(page, executions);
        assert.equal(result.primary[2].reached, executions);
        await page.waitForFunction((count) => document.querySelectorAll(".point-probe-pinned:not([hidden])").length === 2 + count * 3, executions);
        reports.push({ dpr, mode: "uniform-change", executions });
      }
      for (const nested of [true, false]) {
        const body = nested ? "for (int i = 0; i < 2; i++) for (int j = 0; j < 3; j++) drawStep(vec2(float(i) * 0.1, float(j) * 0.1));" : "drawStep(vec2(0.1, 0.2)); drawStep(vec2(0.2, 0.3));";
        const source = `void drawStep(vec2 pp) {
          //line(vec2(0.), pp)
          //circle(pp) 0.15
          //point(pp)
          //ray(pp, vec2(0.3, 0.2))
        }
        void main() {
          vec2 ro = vec2(0.);
          //point(ro)
          //ray(ro, vec2(1., 0.))
          ${body}
          fragColor = vec4(0.1);
        }`;
        await page.evaluate((source) => window.__hatchi.canvas.loadShader(source), source);
        await page.waitForFunction(() => window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
        const executions = nested ? 6 : 2;
        const result = await capture(page, executions);
        assert.deepEqual(result.primary.map((point) => point.reached), [executions, executions, executions, executions, 1, 1]);
        for (const [iteration, instance] of result.instances.entries()) {
          const expected = nested ? [Math.floor(iteration / 3) * 0.1, (iteration % 3) * 0.1] : iteration ? [0.2, 0.3] : [0.1, 0.2];
          expected.forEach((value, axis) => near(instance[2].value[axis], value, "Repeated helper captures its own local arguments"));
        }
        await page.waitForFunction((count) => document.querySelectorAll(".point-probe-pinned:not([hidden])").length === 2 + count * 4, executions);
        reports.push({ dpr, mode: nested ? "nested-loop" : "repeated-helper", executions });
      }
      const firstPass = `void main() {
        //point(vec2(0.1))
        for (int i = 0; i < 3; i++) {
          //point(vec2(float(i) * 0.1))
        }
        fragColor = vec4(0.1);
        #ifdef USE_SECOND_PASS
        fragData = vec4(0.);
        #endif
      }`;
      const secondPass = `void main() {
        for (int i = 0; i < 2; i++) {
          //circle(vec2(float(i) * 0.1)) 0.1
        }
        fragColor = vec4(0.2);
      }`;
      const verifyPasses = async (target, mode) => {
        const result = await capture(target, 2, 3);
        assert.deepEqual(result.primary.map((point) => point.reached), [1, 3, 2]);
        assert.deepEqual(result.instances.map((instance) => instance.map((point) => point.reached)), [[1, 1, 1], [0, 1, 1], [0, 1, 0]], "Static annotations appear once and loop history combines across passes");
        assert(!result.glError);
        reports.push({ dpr, mode, executions: 3 });
      };
      await page.evaluate(({ firstPass, secondPass }) => window.__hatchi.canvas.loadShaderChain([{ name: "buffer", source: firstPass }, { name: "image", source: secondPass }]), { firstPass, secondPass });
      await verifyPasses(page, "chain");
      const fixture = await context.request.post(`${base.origin}/api/sketches`, { data: { title: "Disposable two-pass loop verification", shader: `${firstPass}\n#ifdef USE_SECOND_PASS\n${secondPass.replace("void main()", "void main_pass_two()")}\n#endif`, tweaks: { main: "", baseline: { twoPass: true }, variations: {} } } });
      assert(fixture.ok(), await fixture.text());
      const secondId = (await fixture.json()).sketch.id;
      const secondPage = await context.newPage();
      secondPage.on("pageerror", (error) => errors.push(error.message));
      try {
        await secondPage.goto(`${base.origin}/sketch/${secondId}`, { waitUntil: "networkidle" });
        await secondPage.waitForFunction(() => window.__hatchi?.canvas.hasSecondPass && window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
        await verifyPasses(secondPage, "two-pass");
      } finally {
        await secondPage.close();
        assert((await context.request.delete(`${base.origin}/api/sketches/${secondId}`, { maxRetries: 2 })).ok(), "Remove disposable two-pass loop fixture");
      }
      await page.evaluate(() => window.__hatchi.canvas.loadShader(`void main() {
        vec2 pp = vec2(0.2, 0.1);
        //point pp
        //circle 0.1
        //line(pp)
        //ray(normalize(pp))
        fragColor = vec4(0.1);
      }`));
      await page.waitForFunction(() => window.__hatchi.canvas.program && !window.__hatchi.canvas.pendingRecompile);
      await page.evaluate(() => document.querySelector("#canvas").addEventListener("pointermove", (event) => { window.testDrawingPointer = [event.clientX, event.clientY]; }));
      for (const [u, v] of [[0.3, 0.6], [0.7, 0.4]]) {
        const target = await page.evaluate(({ u, v }) => { const { visible } = window.__hatchi.canvas.pointPresentation(); return [visible.left + u * visible.width, visible.top + v * visible.height]; }, { u, v });
        await page.mouse.move(...target);
        await page.waitForFunction(() => {
          const elements = [...document.querySelectorAll(".point-probe:not([hidden])")];
          return elements.length === 3 && elements.every((element) => {
            const shape = element.querySelector("polyline, ellipse");
            const rect = shape?.ownerSVGElement.getBoundingClientRect();
            const dot = element.querySelector(".point-probe-dot").getBoundingClientRect();
            const origin = shape ? shape.localName === "polyline" ? [rect.left + shape.points.getItem(0).x, rect.top + shape.points.getItem(0).y] : [rect.left + shape.cx.baseVal.value, rect.top + shape.cy.baseVal.value] : [dot.left + dot.width / 2, dot.top + dot.height / 2];
            return origin.every((value, axis) => Math.abs(value - window.testDrawingPointer[axis]) < 0.1);
          });
        });
        const state = await page.locator(".point-probe:not([hidden])").evaluateAll((elements) => ({ pointer: window.testDrawingPointer, origins: elements.map((element) => {
          const shape = element.querySelector("polyline, ellipse");
          const rect = shape?.ownerSVGElement.getBoundingClientRect();
          if (shape) return shape.localName === "polyline" ? [rect.left + shape.points.getItem(0).x, rect.top + shape.points.getItem(0).y] : [rect.left + shape.cx.baseVal.value, rect.top + shape.cy.baseVal.value];
          const dot = element.querySelector(".point-probe-dot").getBoundingClientRect();
          return [dot.left + dot.width / 2, dot.top + dot.height / 2];
        }) }));
        for (const origin of state.origins) origin.forEach((value, axis) => near(value, state.pointer[axis], "Every unpinned drawing starts at the actual pointer", 0.1));
      }
      await page.mouse.move(5, 5);
      await page.waitForFunction(() => !document.querySelector(".point-probe:not([hidden])"));
      reports.push({ dpr, mode: "cursor-defaults", executions: 1 });
      console.log(`Passed DPR ${dpr}: five-step raymarch, shrinking and growing loops, zero iterations, break, continue, and bounded history`);
    } finally {
      if (id) assert((await context.request.delete(`${base.origin}/api/sketches/${id}`, { maxRetries: 2 })).ok(), "Remove disposable loop sketch");
      await context.close();
    }
  }
  assert.deepEqual(errors, [], "No uncaught browser errors");
  await writeFile(`${output}/results.json`, JSON.stringify({ reports, errors }, null, 2));
  console.log(`Passed ${reports.length} live loop scenarios plus shared parser, pin editing, and number-scrubbing checks`);
} finally {
  await browser.close();
}
