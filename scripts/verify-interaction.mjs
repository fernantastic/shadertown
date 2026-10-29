import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:3002";
if (!["127.0.0.1", "localhost"].includes(new URL(baseUrl).hostname)) throw new Error("This test requires a local database and server");
const setup = spawnSync(process.execPath, ["scripts/create-test-user.mjs"], { encoding: "utf8" });
assert.equal(setup.status, 0, setup.stderr);
const credentials = JSON.parse(setup.stdout.trim().split(/\r?\n/).at(-1));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, hasTouch: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(String(error)));
page.on("console", message => { if (message.type() === "error" && !/404|ERR_NAME_NOT_RESOLVED/.test(message.text())) errors.push(message.text()); });
let id;
const ids = [];
page.on("dialog", dialog => dialog.accept());
const shader = `void main() {
    KeyboardAction key = u_keyboard[KEY_A];
    MouseAction button = u_mouseButtons[MOUSE_LEFT];
    fragColor = vec4(key.pressed, button.pressed, min(key.timeSincePressed, 1.0), 1.0);
}`;
try {
  await page.goto(`${baseUrl}/login?return=%2Fbrowse`);
  await page.locator("#account-username").fill(credentials.username);
  await page.locator("#account-password").fill(credentials.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/browse", { timeout: 10000 }).catch(async error => { console.log(await page.locator("body").innerText()); throw error; });
  errors.length = 0;
  id = await page.evaluate(async shader => {
    const response = await fetch("/api/sketches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Interaction regression", shader, tweaks: { main: "", baseline: {}, variations: {} } }) });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).sketch.id;
  }, shader);
  ids.push(id);
  await page.goto(`${baseUrl}/sketch/${id}?gl-debug`);
  await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady);
  await page.waitForTimeout(300);
  console.log("loaded", await page.evaluate(() => ({ error: document.querySelector("#debug-error")?.textContent, uniforms: window.__hatchi.canvas.interaction.frame.length })));
  const read = (name = "u_keyboard[0]") => page.evaluate(name => {
    const canvas = window.__hatchi.canvas;
    const values = new Map(canvas.interaction.frame);
    return Object.fromEntries(["pressed", "timeSincePressed", "timeSinceReleased", "pressedThisFrame", "releasedThisFrame", "cancelled", "pressPosition", "releasePosition"].map(field => [field, values.get(`${name}.${field}`)]));
  }, name);
  await page.keyboard.down("a");
  await page.waitForTimeout(150);
  let state = await read();
  assert.equal(state.pressed[0], 1);
  assert(state.timeSincePressed[0] >= 0.1);
  assert.equal(await page.evaluate(() => { const c = window.__hatchi.canvas; return c.webglContext.getUniform(c.program, c.webglContext.getUniformLocation(c.program, "u_keyboard[0].pressed")); }), 1);
  const timeSincePressed = state.timeSincePressed[0];
  await page.keyboard.down("a");
  await page.waitForTimeout(80);
  assert((await read()).timeSincePressed[0] > timeSincePressed);
  await page.keyboard.up("a");
  await page.waitForTimeout(80);
  state = await read();
  assert.equal(state.pressed[0], 0);
  const releasedDuration = state.timeSincePressed[0];
  await page.waitForTimeout(80);
  assert((await read()).timeSincePressed[0] > releasedDuration);
  assert((await read()).timeSinceReleased[0] > 0);
  console.log("keyboard pressed, repeat, release, timeSincePressed and GPU upload passed");
  await page.evaluate(() => {
    const c = window.__hatchi.canvas;
    const original = c.drawWithProgram.bind(c);
    window.inputSamples = [];
    c.drawWithProgram = (...args) => { original(...args); const values = new Map(c.interaction.frame); window.inputSamples.push(Object.fromEntries(["pressed", "pressedThisFrame", "releasedThisFrame"].map(field => [field, values.get(`u_keyboard[0].${field}`)[0]]))); };
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA" }));
  });
  await page.waitForTimeout(150);
  const samples = await page.evaluate(() => window.inputSamples);
  assert(samples.some(s => s.pressedThisFrame === 1 && s.releasedThisFrame === 1 && s.pressed === 0));
  assert.equal(samples.at(-1).pressedThisFrame, 0);
  assert.equal(samples.at(-1).releasedThisFrame, 0);
  console.log("between-frame tap pulses passed");
  await page.keyboard.down("a");
  await page.keyboard.down("b");
  await page.waitForTimeout(60);
  assert.equal((await read()).pressed[0], 1);
  assert.equal((await read("u_keyboard[1]")).pressed[0], 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForTimeout(80);
  assert.equal((await read()).pressed[0], 0);
  assert.equal((await read()).releasedThisFrame[0], 0);
  await page.keyboard.up("a");
  await page.keyboard.up("b");
  console.log("simultaneous keys and focus cancellation passed");
  const canvas = page.locator("#canvas");
  const rect = await canvas.boundingBox();
  const point = { x: rect.x + rect.width * 0.4, y: rect.y + rect.height * 0.4 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down({ button: "left" });
  await page.waitForTimeout(120);
  state = await read("u_mouseButtons[0]");
  assert.equal(state.pressed[0], 1);
  assert(state.timeSincePressed[0] > 0.07);
  assert(Math.abs(state.pressPosition[0] - 0.4) < 0.02);
  await page.mouse.down({ button: "right" });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[2]")).pressed[0], 1);
  await page.mouse.up({ button: "left" });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[0]")).pressed[0], 0);
  assert.equal((await read("u_mouseButtons[2]")).pressed[0], 1);
  await page.mouse.up({ button: "right" });
  await page.mouse.click(point.x, point.y);
  console.log("mouse positions, timeSincePressed and chorded buttons passed");
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForTimeout(80);
  state = await read("u_mouseButtons[0]");
  assert.equal(state.pressed[0], 0);
  assert(state.timeSincePressed[0] > 0);
  assert(Math.abs(state.releasePosition[0] - 0.4) < 0.02);
  console.log("touch tap maps to left mouse passed");
  await page.locator(".monaco-editor textarea").first().focus();
  await page.keyboard.down("ShiftLeft");
  await page.waitForTimeout(60);
  assert.equal((await read("u_keyboard[51]")).pressed[0], 1);
  await page.keyboard.up("ShiftLeft");
  await page.keyboard.down("Space");
  await page.waitForTimeout(60);
  assert.equal((await read("u_keyboard[36]")).pressed[0], 1);
  await page.keyboard.up("Space");
  await page.keyboard.press("Backspace");
  console.log("keyboard remains active while typing in Monaco passed");
  await canvas.click({ position: { x: rect.width * 0.4, y: rect.height * 0.4 } });
  await page.mouse.down({ button: "middle" });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[1]")).pressed[0], 1);
  await page.mouse.move(2, 2);
  await page.mouse.up({ button: "middle" });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[1]")).pressed[0], 0);
  console.log("middle button release outside canvas passed");
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.evaluate(() => {
    const canvas = document.querySelector("#canvas");
    canvas.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, pointerType: "mouse", bubbles: true }));
    const c = window.__hatchi.canvas;
    c.render();
    const states = new Map(c.interaction.frame);
    window.cancelSample = Object.fromEntries(["pressed", "releasedThisFrame", "cancelled"].map(field => [field, states.get(`u_mouseButtons[0].${field}`)[0]]));
  });
  assert.deepEqual(await page.evaluate(() => window.cancelSample), { pressed: 0, releasedThisFrame: 0, cancelled: 1 });
  await page.mouse.up();
  console.log("pointer cancellation does not release passed");
  const cdp = await context.newCDPSession(page);
  const touch = (id, x, y) => ({ id, x, y, radiusX: 1, radiusY: 1, force: 1 });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch(10, point.x, point.y)] });
  await page.waitForTimeout(60);
  const firstPosition = (await read("u_mouseButtons[0]")).pressPosition;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch(10, point.x, point.y), touch(11, point.x + 25, point.y + 25)] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [touch(11, point.x + 25, point.y + 25)] });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[0]")).pressed[0], 1);
  assert.deepEqual((await read("u_mouseButtons[0]")).pressPosition, firstPosition);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(60);
  assert.equal((await read("u_mouseButtons[0]")).pressed[0], 0);
  console.log("secondary touch does not overwrite or release primary passed");
  const renderShader = `vec4 inputColor(vec2 uv) { return vec4(u_keyboard[KEY_A].pressed, u_mouseButtons[MOUSE_LEFT].pressed, u_keyboard[KEY_A].pressedThisFrame, 1.0); }
void main() { fragColor = inputColor(vec2(0.0)); }`;
  await page.evaluate(source => window.__hatchi.canvas.loadShader(source), renderShader);
  await page.waitForFunction(() => window.__hatchi.canvas.isShaderReady);
  await page.keyboard.down("a");
  await page.waitForTimeout(60);
  const previews = await page.evaluate(source => {
    const c = window.__hatchi.canvas;
    const debug = c.renderDebugFunction("inputColor", 2, 2);
    const graph = c.renderGraphSource(source, 2, 2, { minX: 0, minY: 0, maxX: 1, maxY: 1 }, [1, 1], []);
    const unchanged = c.renderGraphSource(source, 2, 2, { minX: 0, minY: 0, maxX: 1, maxY: 1 }, [1, 1], []);
    return { debug: debug ? [...debug.slice(0, 4)] : null, graph: graph.pixels ? [...graph.pixels.slice(0, 4)] : graph.error, unchanged: unchanged.unchanged };
  }, renderShader);
  assert.equal(previews.debug[0], 255);
  assert.equal(previews.graph[0], 255);
  assert.equal(previews.unchanged, true);
  await page.keyboard.up("a");
  await page.waitForTimeout(60);
  const releasedGraph = await page.evaluate(source => {
    const c = window.__hatchi.canvas;
    const result = c.renderGraphSource(source, 2, 2, { minX: 0, minY: 0, maxX: 1, maxY: 1 }, [1, 1], []);
    return result.pixels ? [...result.pixels.slice(0, 4)] : result.error;
  }, renderShader);
  assert.equal(releasedGraph[0], 0);
  console.log("debug preview and graph uniforms/cache invalidation passed");
  await page.evaluate(source => {
    const c = window.__hatchi.canvas;
    c.loadShaderChain([{ name: "a", source }, { name: "b", source }]);
  }, renderShader);
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    window.chainSamples = [];
    const c = window.__hatchi.canvas;
    const original = c.drawWithProgram.bind(c);
    c.drawWithProgram = (...args) => {
      original(...args);
      const gl = c.webglContext;
      const location = gl.getUniformLocation(args[0], "u_keyboard[0].pressedThisFrame");
      window.chainSamples.push(location ? gl.getUniform(args[0], location) : null);
    };
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA" }));
    c.render();
    window.pulsePasses = window.chainSamples.slice();
  });
  assert.deepEqual(await page.evaluate(() => window.pulsePasses), [1, 1]);
  console.log("shader chain shares pulses across passes passed");
  await page.evaluate(source => window.__hatchi.canvas.loadShader(source), shader);
  await page.waitForFunction(() => window.__hatchi.canvas.isShaderReady);
  const assets = await readdir("dist/assets");
  const builtExport = assets.find(name => /^exportHtml-.*\.js$/.test(name));
  const sourceExport = await page.request.get(`${baseUrl}/src/exportHtml.ts`);
  const modulePath = sourceExport.ok() && (sourceExport.headers()["content-type"] ?? "").includes("javascript") ? "/src/exportHtml.ts" : "/assets/" + builtExport;
  const html = await page.evaluate(async ({ modulePath, shader }) => {
    const module = await import(modulePath);
    const exporter = module.sketchExportHtml ?? Object.values(module).find(value => typeof value === "function" && value.length === 4);
    return exporter("Input export", shader, {}, null);
  }, { modulePath, shader });
  const exported = await context.newPage();
  const exportErrors = [];
  exported.on("pageerror", error => exportErrors.push(String(error)));
  await exported.setContent(html);
  await exported.waitForTimeout(100);
  await exported.keyboard.down("a");
  await exported.waitForTimeout(120);
  const exportKey = await exported.evaluate(() => gl.getUniform(program, gl.getUniformLocation(program, "u_keyboard[0].pressed")));
  assert.equal(exportKey, 1);
  await exported.keyboard.up("a");
  await exported.touchscreen.tap(200, 200);
  await exported.waitForTimeout(60);
  assert.equal(await exported.evaluate(() => interaction.mouse[0].pressed), 0);
  assert((await exported.evaluate(() => interaction.mouse[0].timeSincePressed)) > 0);
  assert.deepEqual(exportErrors, []);
  await exported.close();
  console.log("standalone HTML export keyboard and touch passed");
  const probeShader = `void main() {
    fragColor = vec4(u_keyboard[KEY_A].pressed);
    ${"//point"} vec2(u_keyboard[KEY_A].pressed, u_mouseButtons[MOUSE_LEFT].pressed)
}`;
  await page.evaluate(source => window.__hatchi.canvas.loadShader(source), probeShader);
  await page.waitForFunction(() => window.__hatchi.canvas.isShaderReady);
  await page.keyboard.down("a");
  await page.waitForTimeout(60);
  const probe = await page.evaluate(async () => {
    const c = window.__hatchi.canvas;
    for (let i = 0; i < 60; i++) {
      const sample = c.samplePoints(0.5, 0.5, true, "interaction-test");
      if (sample.error) throw new Error(sample.error);
      if (sample.pixels) {
        const result = [...new Float32Array(sample.pixels.buffer).slice(0, 2)];
        c.releasePointSample("interaction-test");
        return result;
      }
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error("Point probe did not complete");
  });
  assert.deepEqual(probe, [1, 0]);
  await page.keyboard.up("a");
  console.log("point probes receive interaction uniforms passed");
  const twoPassShader = `void main() {
    fragColor = vec4(u_keyboard[KEY_A].pressedThisFrame, u_mouseButtons[MOUSE_LEFT].pressed, 0.0, 1.0);
    #ifdef USE_SECOND_PASS
    fragData = vec4(0.0);
    #endif
}
#ifdef USE_SECOND_PASS
void main_pass_two() {
    vec4 first = texture(u_pass_1, gl_FragCoord.xy / u_resolution);
    fragColor = vec4(first.r, u_keyboard[KEY_A].pressedThisFrame, first.g, 1.0);
}
#endif`;
  const twoPassId = await page.evaluate(async shader => {
    const response = await fetch("/api/sketches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Two-pass input regression", shader, tweaks: { main: "", baseline: { twoPass: true }, variations: {} } }) });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).sketch.id;
  }, twoPassShader);
  ids.push(twoPassId);
  await page.goto(`${baseUrl}/sketch/${twoPassId}?gl-debug`);
  await page.waitForFunction(() => window.__hatchi?.canvas.isShaderReady && window.__hatchi.canvas.hasSecondPass);
  await page.locator("#canvas").click();
  await page.mouse.down();
  await page.waitForTimeout(60);
  const twoPassPixel = await page.evaluate(() => {
    const c = window.__hatchi.canvas;
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "KeyA" }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "KeyA" }));
    c.render();
    const gl = c.webglContext;
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(gl.drawingBufferWidth / 2), Math.floor(gl.drawingBufferHeight / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  });
  assert.deepEqual(twoPassPixel, [255, 255, 255, 255]);
  await page.mouse.up();
  console.log("two-pass renderer receives identical pulses passed");
  await page.getByText("Debug", { exact: true }).first().click();
  await page.locator(".gui_root").getByText("\u25b8 u_keyboard", { exact: true }).click();
  await page.locator(".gui_root").getByText("\u25b8 u_mouseButtons", { exact: true }).click();
  await page.locator('label[aria-label="Collapse u_keyboard"]').waitFor();
  await page.locator('label[aria-label="Collapse u_mouseButtons"]').waitFor();
  assert(await page.getByText("(pressed, timeSincePressed, timeSinceReleased, pressedThisFrame, releasedThisFrame)", { exact: true }).isVisible());
  assert(await page.getByText("(pressed, timeSincePressed, timeSinceReleased, pressedThisFrame, releasedThisFrame, cancelled)", { exact: true }).isVisible());
  await page.keyboard.down("a");
  await page.waitForTimeout(100);
  assert(await page.locator(".gui_root").getByText("\u25be u_keyboard", { exact: true }).isVisible());
  assert(await page.locator(".gui_root").getByText("\u25be u_mouseButtons", { exact: true }).isVisible());
  assert(await page.locator(".gui_root").getByText("KEY_A", { exact: true }).last().isVisible());
  await mkdir("playwright/interaction", { recursive: true });
  await page.screenshot({ path: "playwright/interaction/debug.png", fullPage: true });
  await page.keyboard.up("a");
  console.log("Debug panel shows named keyboard and mouse state passed");
  console.log("errors", errors);
  assert.deepEqual(errors, []);
} finally {
  for (const sketchId of ids) await page.evaluate(async id => { await fetch(`/api/sketches/${id}`, { method: "DELETE" }); }, sketchId).catch(() => {});
  await browser.close();
}
