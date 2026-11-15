import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { chromium, request } from "playwright";

if (process.argv.includes("--help")) {
  console.log("Run against local D1 only. Start the local backend and frontend, create a disposable user with scripts/create-test-user.mjs, then run pnpm test:demo.");
  console.log("BASE_URL defaults to http://localhost:3002. Tests use that frontend and its real API proxy; configure DEV_API_TARGET when starting Vite if a different backend is needed.");
  console.log("Set TEST_USERNAME and TEST_PASSWORD, or TEST_CREDENTIALS to a JSON file (default playwright/.auth/demo-local-user.json). The account must be a local admin.");
  console.log("DEMO_TEST_SCENARIOS can restrict a diagnostic run to comma-separated scenario names; unset it for the full suite.");
  console.log("Optional: CHROME_PATH, HEADED=1, DEMO_TEST_OUTPUT (default playwright/.auth/demo-regression). Screenshots and a JSON report are written there.");
  process.exit(0);
}

const base = new URL(process.env.BASE_URL ?? "http://localhost:3002").origin;
assert.ok(!process.env.DEMO_API_URL, "DEMO_API_URL is no longer supported: the demo suite must exercise the frontend's real API proxy. Set DEV_API_TARGET when starting Vite instead.");
const apiBase = base;
for (const url of [base, apiBase]) {
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname), "Demo regression may only mutate a local D1 server");
}
const credentials = process.env.TEST_USERNAME && process.env.TEST_PASSWORD
  ? { username: process.env.TEST_USERNAME, password: process.env.TEST_PASSWORD }
  : JSON.parse((await readFile(process.env.TEST_CREDENTIALS ?? "playwright/.auth/demo-local-user.json", "utf8")).replace(/^\uFEFF/, ""));
const output = process.env.DEMO_TEST_OUTPUT ?? "playwright/.auth/demo-regression";
await mkdir(output, { recursive: true });
const executablePath = [process.env.CHROME_PATH, chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"].find(path => path && existsSync(path));
const browser = await chromium.launch({ executablePath, headless: process.env.HEADED !== "1", ignoreDefaultArgs: ["--hide-scrollbars"], args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const api = await request.newContext({ baseURL: apiBase });
const contexts = [];
const fixtures = { demos: new Set(), sketches: new Set(), users: new Set() };
const checks = [];
const failures = [];
const errors = [];
const sourceWrites = [];
const cleanupErrors = [];
const runId = randomUUID().slice(0, 8);
let page;
let context;
let uniformSketch;
let blueSketch;
let clockSketch;
const button = name => page.getByRole("button", { name, exact: true });
const check = (name, condition = true) => {
  assert.ok(condition, name);
  checks.push(name);
  console.log(`PASS ${name}`);
};
const near = (a, b, epsilon = 0.025) => Math.abs(a - b) <= epsilon;
const time = () => page.locator("#demo-panel .tl-time").evaluate(element => parseFloat(element.textContent));
const item = (sketchId, duration = 4) => ({ id: randomUUID(), sketchId, duration });

async function json(path, method = "GET", data, status = 200, client = api) {
  if (method === "PATCH" && /^\/api\/demos\/[^/]+$/.test(path) && data && data.baseVersion === undefined) {
    const current = await client.get(new URL(path, apiBase).href);
    if (current.ok()) data = { ...data, baseVersion: (await current.json()).demo.editVersion };
  }
  const response = await client.fetch(new URL(path, apiBase).href, { method, data });
  const body = await response.json();
  assert.equal(response.status(), status, `${method} ${path}: ${JSON.stringify(body)}`);
  return body;
}

async function eventually(read, predicate, description) {
  const end = Date.now() + 10000;
  let value;
  do {
    value = await read();
    if (predicate(value)) return value;
    await page.waitForTimeout(50);
  } while (Date.now() < end);
  assert.fail(`${description}: ${JSON.stringify(value)}`);
}

async function settle() {
  await page.waitForFunction(() => !document.querySelector("#demo-panel")?.hasAttribute("aria-busy"));
  await page.evaluate(async () => {
    for (let i = 0; i < 4; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  });
}

async function session(user = credentials) {
  const next = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  contexts.push(next);
  next.on("page", p => {
    p.on("pageerror", error => errors.push({ url: p.url(), error: error.stack }));
    p.on("request", r => {
      if (new URL(r.url()).pathname.startsWith("/api/sketches/") && !["GET", "HEAD"].includes(r.method())) sourceWrites.push(r.url());
    });
  });
  await next.addInitScript(() => {
    window.demoCompileCount = 0;
    const compile = WebGL2RenderingContext.prototype.compileShader;
    WebGL2RenderingContext.prototype.compileShader = function (...args) {
      window.demoCompileCount++;
      return compile.apply(this, args);
    };
  });
  const login = await next.newPage();
  await login.goto(`${base}/login?return=%2Fbrowse`);
  await login.locator("#account-username").fill(user.username);
  await login.locator("#account-password").fill(user.password);
  await login.getByRole("button", { name: "Sign in", exact: true }).click();
  await login.waitForURL("**/browse");
  await login.close();
  return next;
}

async function trackFixture(collection, id) {
  assert.ok(id, "Created fixture must have an ID");
  fixtures[collection].add(id);
  await writeFile(`${output}/fixtures.json`, JSON.stringify({ runId, apiBase, fixtures: Object.fromEntries(Object.entries(fixtures).map(([name, ids]) => [name, [...ids]])) }, null, 2));
}

async function makeSketch(name, shader, tweaks = { baseline: {} }) {
  const { sketch } = await json("/api/sketches", "POST", { title: `Demo test ${name} ${runId}`, shader, tweaks, isDraft: false }, 201);
  await trackFixture("sketches", sketch.id);
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ8AAAAASUVORK5CYII=", "base64");
  const thumbnail = await api.put(`/api/sketches/${sketch.id}/thumbnail`, { data: { dataUrl: `data:image/png;base64,${image.toString("base64")}` } });
  assert.equal(thumbnail.status(), 200);
  return sketch;
}

async function makeDemo(name, items = []) {
  const { demo } = await json("/api/demos", "POST", { title: `Demo test ${name} ${runId}` }, 201);
  await trackFixture("demos", demo.id);
  if (items.length) await json(`/api/demos/${demo.id}`, "PATCH", { items });
  return demo;
}

async function openDemo(demo) {
  await page.goto(`${base}/demo/${typeof demo === "string" ? demo : demo.id}`);
  await page.locator(".demo-status").filter({ hasText: /Buffered|Could not load textures/ }).waitFor();
  await page.locator("#loading-overlay").waitFor({ state: "hidden" });
  await settle();
}

async function save(demo) {
  assert.ok(await page.locator("#demo-save").isEnabled(), "Save requires an unsaved demo change");
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname.startsWith("/api/demos/")),
    page.locator("#demo-save").click(),
  ]);
  assert.equal(response.status(), 200);
  const submitted = response.request().postDataJSON();
  const returned = (await response.json()).demo;
  assert.deepEqual(returned.items, submitted.items, "Save response must preserve every submitted clip and keyframe");
  await page.locator(".demo-status").filter({ hasText: "Demo saved" }).waitFor();
  const stored = (await json(`/api/demos/${demo.id}`)).demo;
  assert.deepEqual(stored.items, submitted.items, "Reloading through the frontend API must preserve every submitted clip and keyframe");
  return stored;
}

async function seek(value) {
  await page.locator("#timecontrols-seek").fill(String(value));
  await eventually(time, t => near(t, value, 0.02), "Timeline seek");
  await settle();
}

async function selectSketch(index) {
  await page.locator(".demo-clip").nth(index).focus();
  await page.keyboard.press("Enter");
  await page.locator(".demo-assign").first().waitFor();
  await settle();
}

async function assign(sketch) {
  const picker = page.frameLocator(".demo-picker iframe");
  await picker.locator(`a[href="/sketch/${sketch.shortId ?? sketch.id}"] .library-card-title`).click();
  await page.locator(".demo-picker").waitFor({ state: "detached" });
  await eventually(() => page.locator(".demo-assign").getAttribute("title"), title => title === sketch.title, "Assigned sketch title");
  await settle();
}

async function addSketch(sketch) {
  await button("+ Add sketch").click();
  await assign(sketch);
}

async function edit(name, value) {
  await page.getByLabel(name, { exact: true }).fill(String(value));
  await page.locator(".demo-status").filter({ hasText: "Keyframe recorded" }).waitFor();
  await settle();
}

async function expectValue(name, value) {
  await eventually(() => page.getByLabel(name, { exact: true }).inputValue(), actual => near(Number(actual), value), `${name} uniform`);
}

async function waitColor(expected) {
  await page.waitForFunction(expected => {
    const canvas = document.querySelector("#canvas");
    const gl = canvas.getContext("webgl2");
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return expected.every((value, i) => Math.abs(pixel[i] - value) < 10);
  }, expected);
}

async function screenshot(name) {
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true });
}

async function serveTone(url, frequency, seconds = 6, client = context) {
  const rate = 16000, frames = rate * seconds, wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF"); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(frames * 2, 40);
  for (let index = 0; index < frames; index++) wav.writeInt16LE(Math.round(10000 * Math.sin(index * 2 * Math.PI * frequency / rate)), 44 + index * 2);
  await client.route(url, route => {
    const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
    const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), wav.length - 1) : wav.length - 1;
    return route.fulfill({ status: range ? 206 : 200, contentType: "audio/wav", headers: { "Accept-Ranges": "bytes", ...(range ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` } : {}) }, body: wav.subarray(start, end + 1) });
  });
}

async function scenario(name, run) {
  const selected = process.env.DEMO_TEST_SCENARIOS?.split(",");
  if (selected && !selected.includes(name)) return;
  console.log(`\nRUN ${name}`);
  page = await context.newPage();
  page.setDefaultTimeout(15000);
  try {
    await run();
  } catch (error) {
    failures.push({ scenario: name, error: error.stack });
    console.error(`FAIL ${name}: ${error.stack}`);
    await screenshot(`failure-${name}`).catch(() => {});
  } finally {
    await page.close();
  }
}

try {
  await json("/api/auth/login", "POST", credentials);
  const { user } = await json("/api/auth/me");
  assert.equal(user.role, "admin", "Use a disposable local admin from scripts/create-test-user.mjs");
  context = await session();
  uniformSketch = await makeSketch("uniforms", "uniform float u_amount;\nuniform vec2 u_position;\nuniform vec3 u_color;\nvoid main() { fragColor = vec4(u_amount, u_position.x, u_color.b, 1.0); }");
  blueSketch = await makeSketch("blue", "void main() { fragColor = vec4(0.0, 0.0, 1.0, 1.0); }");
  clockSketch = await makeSketch("clock", "void main() { fragColor = vec4(clamp(u_time, 0.0, 1.0), 0.0, 0.0, 1.0); }");

  await scenario("creation-and-sketch-editing", async () => {
    await page.route("**/features.json", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), showDemoFeature: true } });
    });
    await page.goto(`${base}/browse?list=demos`);
    let demo;
    await page.route("**/api/demos", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch({ url: `${apiBase}/api/demos` });
      ({ demo } = await response.json());
      await trackFixture("demos", demo.id);
      await route.fulfill({ response });
    });
    await page.locator("#browse-new-demo").click();
    await page.waitForURL("**/demo/*");
    await page.waitForURL(`**/demo/${demo.shortId}`);
    await page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
    await waitColor([0, 0, 0]);
    check("Browse creates an empty demo using its short URL", await page.locator(".demo-clip").count() === 0);
    await button("Play demo").click();
    check("Empty demo playback is harmless", await button("Play demo").isVisible());
    await addSketch(uniformSketch);
    await addSketch(blueSketch);
    check("Browse picker adds sketches to the timeline", await page.locator(".demo-clip").count() === 2);
    await button("Move left").click();
    let saved = await save(demo);
    check("Reordering persists clip order", saved.items[0].sketchId === blueSketch.id && saved.items[1].sketchId === uniformSketch.id);
    await selectSketch(0);
    const duration = page.locator(".demo-slot input[type=number]:not([data-demo-fade])");
    await duration.fill("0");
    await duration.blur();
    check("UI rejects nonpositive clip duration", !await duration.evaluate(input => input.checkValidity()));
    await duration.fill("2");
    await duration.blur();
    saved = await save(demo);
    check("Clip duration saves", saved.items[0].duration === 2);
    let releaseSave;
    let signalRequest;
    const pendingSave = new Promise(resolve => { releaseSave = resolve; });
    const requestStarted = new Promise(resolve => { signalRequest = resolve; });
    const delayedSave = async route => {
      if (route.request().method() !== "PATCH") return route.fallback();
      signalRequest();
      await pendingSave;
      await route.fallback();
    };
    await page.route(`**/api/demos/${demo.id}`, delayedSave);
    try {
      await duration.fill("2.5");
      await duration.blur();
      await page.locator("#demo-save").click();
      await requestStarted;
      await duration.fill("2.75");
      await duration.blur();
      releaseSave();
      await page.locator(".demo-status").filter({ hasText: "newer changes are unsaved" }).waitFor();
      check("Edits made during a save remain unsaved and editable", await page.locator("#demo-save").isEnabled() && await duration.inputValue() === "2.75");
    } finally {
      releaseSave();
      await page.unroute(`**/api/demos/${demo.id}`, delayedSave);
    }
    await duration.fill("2");
    await duration.blur();
    await save(demo);
    await button("Demo settings").click();
    const sidebar = page.locator("#code-sketch-view");
    await sidebar.getByLabel("name", { exact: true }).fill(`Renamed demo ${runId}`);
    await sidebar.getByLabel("Default duration (seconds)", { exact: true }).fill("3");
    const settingsSave = page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname.startsWith("/api/demos/"));
    await sidebar.getByRole("button", { name: "Save demo settings", exact: true }).click();
    assert.equal((await settingsSave).status(), 200);
    await page.locator(".demo-status").filter({ hasText: "Demo saved" }).waitFor();
    saved = (await json(`/api/demos/${demo.id}`)).demo;
    check("Demo metadata and default duration save", saved.title === `Renamed demo ${runId}` && saved.defaultDuration === 3);
    await selectSketch(1);
    await page.locator(".demo-slot input[type=number]:not([data-demo-fade])").fill("1");
    await page.locator(".demo-slot input[type=number]:not([data-demo-fade])").blur();
    await save(demo);
    await page.locator(".demo-slot input[type=number]:not([data-demo-fade])").fill("");
    await page.locator(".demo-slot input[type=number]:not([data-demo-fade])").blur();
    saved = await save(demo);
    check("Cleared clip duration uses demo default", saved.items[1].duration === null && (await time()) === 2);
    await button("+ Add sketch").click();
    await page.locator(".demo-picker").getByRole("button", { name: "Close", exact: true }).click();
    saved = await save(demo);
    check("Canceling assignment preserves a saved empty clip", saved.items[2].sketchId === null);
    await button("Remove").click();
    saved = await save(demo);
    check("Removing a clip persists", saved.items.length === 2);
    await openDemo(demo);
    check("Saved clips load after reopening", await page.locator(".demo-clip").count() === 2);
    await page.getByRole("button", { name: "Demo settings", exact: true }).click();
    const thumbnail = page.waitForResponse(r => r.request().method() === "PUT" && r.url().includes("/thumbnail"));
    await sidebar.getByRole("button", { name: "Use current frame as thumbnail", exact: true }).click();
    assert.equal((await thumbnail).status(), 200);
    check("Current frame can be saved as the demo thumbnail", (await api.get(`/api/demos/${demo.id}/thumbnail`)).ok());
    await screenshot("sketch-selection");
    await page.goto(`${base}/browse?list=demos`);
    await page.locator(`a[href="/demo/${demo.shortId}"]`).first().waitFor();
    check("Saved demo appears in Browse");
    await page.goto(`${base}/demo/${demo.id}?regression=1#demo`);
    await page.locator("#demo-panel").waitFor();
    check("UUID routes canonicalize without losing query or hash", new URL(page.url()).pathname === `/demo/${demo.shortId}` && new URL(page.url()).search === "?regression=1" && new URL(page.url()).hash === "#demo");
  });

  await scenario("keyframes", async () => {
    const demo = await makeDemo("keyframes", [item(uniformSketch.id), item(uniformSketch.id)]);
    await openDemo(demo);
    await seek(2);
    await edit("u_amount", "1");
    await expectValue("u_amount", 1);
    let saved = await save(demo);
    const key = "Uniforms / u_amount";
    assert.deepEqual(saved.items[0].keyframes[key].map(frame => [frame.time, frame.value]), [[0, 0], [2, 1]]);
    check("Editing creates a keyframe and preserves the original value at zero");
    check("Keyframe inspector excludes sketch controls", await page.locator(".demo-assign, .demo-slot input[type=number]:not([data-demo-fade])").count() === 0 && await button("Delete keyframe").isVisible());
    await edit("u_amount", "0.9");
    await expectValue("u_amount", 0.9);
    await edit("u_amount", "1");
    assert.equal(await page.locator("#demo-save").isDisabled(), true);
    saved = (await json(`/api/demos/${demo.id}`)).demo;
    check("Editing immediately after saving updates the same key", saved.items[0].keyframes[key].length === 2 && saved.items[0].keyframes[key][1].value === 1);
    await seek(1);
    await expectValue("u_amount", 0.5);
    await waitColor([128, 0, 0]);
    check("Scrubbing interpolates both tweak controls and shader output");
    const marker = (uniform, timestamp, index = 0) => page.locator(`.demo-clip-keyframes[data-index="${index}"] .demo-keyframe[data-uniform="Uniforms / ${uniform}"][data-time="${timestamp}"]`);
    await marker("u_amount", 0).click();
    await settle();
    check("Selecting a diamond seeks to its time", await time() === 0);
    for (const [mode, expected] of [["hold", 0], ["ease-in", 0.0625], ["ease-out", 0.4375], ["ease-in-out", 0.125], ["linear", 0.25]]) {
      await page.getByRole("combobox", { name: "Keyframe interpolation", exact: true }).selectOption(mode);
      await settle();
      await seek(0.5);
      await expectValue("u_amount", expected);
      check(`${mode} interpolation evaluates correctly`);
    }
    await seek(2);
    await edit("u_amount", "0.8");
    await edit("u_position.x", "0.6");
    await seek(1);
    await expectValue("u_position.x", 0.3);
    check("Vector components have independent keyframes");
    await edit("u_color", "#0000ff");
    await seek(0.5);
    await waitColor([51, 38, 128]);
    check("Color uniforms interpolate");
    check("Expanded track shows one row for each animated uniform", await page.locator(".demo-keyframe-labels > .demo-keyframe-label").count() === 3);
    check("Diamonds are below the sketch clip", await page.locator(".demo-keyframe").first().evaluate(marker => marker.getBoundingClientRect().top >= document.querySelector(".demo-clip-box").getBoundingClientRect().bottom));
    check("Uniform rows stay expanded", await page.locator(".demo-keyframe-labels > .demo-keyframe-label").count() === 3);
    await page.locator('.demo-clip-keyframes[data-index="0"] .demo-keyframe[data-time="0"]').first().click();
    await page.getByRole("combobox", { name: "Selected keyframe uniform", exact: true }).selectOption({ label: "u_position.x" });
    check("Coincident keyframes allow selecting each uniform", (await page.locator(".demo-slot").textContent()).includes("u_position.x"));
    await seek(5);
    await expectValue("u_amount", 0);
    await edit("u_amount", "0.4");
    saved = await save(demo);
    check("Repeated sketches retain independent clip keyframes", saved.items[0].keyframes[key][1].value === 0.8 && saved.items[1].keyframes[key][1].value === 0.4 && saved.items[1].keyframes[key][1].time === 1);
    await seek(0);
    await button("Play demo").click();
    await eventually(time, t => t > 0.3, "Playback starts");
    await edit("u_amount", "0.3");
    await button("Play demo").waitFor();
    const stopped = await time();
    await page.waitForTimeout(250);
    check("Changing a uniform pauses playback", await time() === stopped);
    saved = await save(demo);
    check("Playback editing records one new keyframe", saved.items[0].keyframes[key].length === 3);
    const beforeReload = structuredClone(saved.items);
    await button("Demo settings").click();
    await page.locator("#code-sketch-view").getByLabel("name", { exact: true }).fill(`Keyframed demo ${runId}`);
    saved = await save(demo);
    assert.deepEqual(saved.items, beforeReload);
    check("Save demo preserves keyframes when it also saves dirty metadata");
    await page.locator("#code-sketch-view").getByLabel("name", { exact: true }).fill(`Keyframed settings ${runId}`);
    const [settingsResponse] = await Promise.all([
      page.waitForResponse(r => r.request().method() === "PATCH" && new URL(r.url()).pathname.startsWith("/api/demos/")),
      page.locator("#code-sketch-view").getByRole("button", { name: "Save demo settings", exact: true }).click(),
    ]);
    assert.equal(settingsResponse.status(), 200);
    assert.deepEqual((await settingsResponse.json()).demo.items, beforeReload);
    assert.deepEqual((await json(`/api/demos/${demo.id}`)).demo.items, beforeReload);
    check("Save demo settings preserves existing keyframes");
    await screenshot("keyframe-selection");
    await openDemo(demo);
    saved = (await json(`/api/demos/${demo.id}`)).demo;
    assert.deepEqual(saved.items, beforeReload);
    await seek(2);
    await expectValue("u_amount", 0.8);
    check("Saving and reopening restore keyframes and their evaluated values");
    await marker("u_amount", 2).click();
    await button("Delete keyframe").click();
    saved = await save(demo);
    check("Deleting a selected keyframe persists", !saved.items[0].keyframes[key].some(frame => frame.time === 2));
    for (const frame of saved.items[0].keyframes[key]) {
      await marker("u_amount", frame.time).click();
      await button("Delete keyframe").click();
      await settle();
    }
    saved = await save(demo);
    check("Deleting the last keyframe removes its uniform channel", !saved.items[0].keyframes[key]);
    await seek(1);
    await expectValue("u_amount", 0);
    check("Removing all keys restores the sketch baseline");
    await selectSketch(0);
    check("Sketch selection excludes keyframe controls", await page.locator(".demo-assign").isVisible() && await page.getByRole("combobox", { name: "Keyframe interpolation" }).count() === 0);
    await page.locator(".demo-assign").click();
    await assign(blueSketch);
    saved = await save(demo);
    check("Replacing a sketch clears its old keyframes", !saved.items[0].keyframes && Boolean(saved.items[1].keyframes));
    assert.deepEqual((await json(`/api/sketches/${uniformSketch.id}`)).sketch.tweaks, { baseline: {} });
    check("Demo authoring never changes the source sketch");
  });

  await scenario("timeline-dragging-and-keyboard", async () => {
    const key = "Uniforms / u_amount";
    const frames = [{ id: randomUUID(), time: 0, value: 0, interpolation: "linear" }, { id: randomUUID(), time: 3, value: 1, interpolation: "linear" }];
    const first = { ...item(uniformSketch.id), keyframes: { [key]: frames } };
    const second = item(blueSketch.id);
    const demo = await makeDemo("dragging", [first, second]);
    await openDemo(demo);
    check("Keyframe rows are always expanded and Track 1 is a label", await page.locator(".demo-keyframe-labels > .demo-keyframe-label").count() === 1 && await button("Track 1").count() === 0);
    const marker = id => page.locator(`.demo-keyframe[data-keyframe-id="${id}"]`);
    const scale = () => page.locator(".demo-timeline").evaluate(svg => Number(svg.dataset.pixelsPerSecond));
    const drag = async (locator, delta, during) => {
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      assert.ok(box);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta, y, { steps: 12 });
      if (during) await during();
      await page.mouse.up();
      await settle();
    };
    await marker(frames[1].id).scrollIntoViewIfNeeded();
    const hit = await marker(frames[1].id).locator(".demo-keyframe-hit").boundingBox();
    await page.mouse.click(hit.x + hit.width / 2, hit.y + 2);
    await eventually(time, value => near(value, 3), "Clicking outside diamond selects keyframe");
    await settle();
    check("Full keyframe hit area selects its diamond", await marker(frames[1].id).getAttribute("aria-pressed") === "true");
    await drag(marker(frames[1].id), -await scale(), async () => {
      check("Keyframe moves visually during drag", near(Number(await marker(frames[1].id).getAttribute("data-time")), 2));
      await screenshot("keyframe-drag-preview");
    });
    let saved = await save(demo);
    check("Dragged keyframe time persists", saved.items[0].keyframes[key][1].time === 2);
    await drag(marker(frames[1].id), await scale(), async () => { await page.keyboard.press("Escape"); });
    check("Escape cancels keyframe drag without dirtying", !await page.locator("#demo-save").isEnabled() && Number(await marker(frames[1].id).getAttribute("data-time")) === 2);
    const edge = () => page.locator('.demo-clip-resize[data-index="0"]');
    await edge().hover();
    check("Duration edge shows hover tooltip", await page.locator(".demo-duration-hint").isVisible());
    await drag(edge(), -3 * await scale(), async () => {
      check("Duration preview reflects resized clip", (await page.locator(".demo-duration-hint").textContent()).includes("1.00"));
      await screenshot("sketch-resize-preview");
    });
    saved = await save(demo);
    check("Shortening retains original out-of-range keyframes", saved.items[0].duration === 1 && saved.items[0].keyframes[key][1].time === 2);
    await openDemo(demo);
    check("Shortened clip hides out-of-range diamond", await marker(frames[1].id).count() === 0);
    await drag(edge(), 3 * await scale());
    saved = await save(demo);
    check("Extending restores preserved diamond", saved.items[0].duration === 4 && await marker(frames[1].id).count() === 1);
    const boxes = await page.locator(".demo-clip-box").all();
    const a = await boxes[0].boundingBox();
    const b = await boxes[1].boundingBox();
    await drag(page.locator(".demo-clip").first(), b.x + b.width / 2 - a.x - a.width / 2, async () => {
      check("Sketch swap highlights target and ghost", await page.locator(".demo-clip.drop-target").count() === 1 && await page.locator(".demo-swap-preview").count() === 1);
      await screenshot("sketch-swap-preview");
    });
    saved = await save(demo);
    check("Swap moves entire sketch with its original keyframes", saved.items[0].id === second.id && saved.items[1].id === first.id && saved.items[1].keyframes[key][1].time === 2);
    await openDemo(demo);
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    check("Right arrow advances one frame", near(await time(), 1 / 60, 0.006));
    await page.keyboard.press("ArrowLeft");
    check("Left arrow retreats one frame", await time() === 0);
    await page.keyboard.press("Shift+ArrowRight");
    check("Shift right advances a quarter second", await time() === 0.25);
    await page.keyboard.press("Shift+ArrowLeft");
    check("Shift left retreats a quarter second", await time() === 0);
    await page.keyboard.press("End");
    check("End seeks demo end", await time() === 8);
    await page.keyboard.press("Home");
    check("Home seeks demo start", await time() === 0);
    check("Timeline navigation stays clean", !await page.locator("#demo-save").isEnabled());
    await screenshot("dragging-saved-reloaded");
  });


  await scenario("selection-snapping-cloning-stretch-and-fades", async () => {
    const key = "Uniforms / u_amount", vector = "Uniforms / u_position.x";
    const frame = (time, value) => ({ id: randomUUID(), time, value, interpolation: "linear" });
    const frames = [frame(1, 0.2), frame(3, 0.8)], positions = [frame(1.5, 0.1), frame(2.5, 0.4), frame(5, 0.6)];
    const clip = { ...item(uniformSketch.id), keyframes: { [key]: frames, [vector]: positions } };
    const demo = await makeDemo("selection", [clip]);
    await openDemo(demo);
    await page.locator("#demo-panel-resize-handle").focus();
    for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowUp");
    const scale = () => page.locator(".demo-timeline").evaluate(svg => Number(svg.dataset.pixelsPerSecond));
    const marker = id => page.locator(`.demo-keyframe[data-keyframe-id="${id}"]`);
    const drag = async (locator, seconds, modifiers = [], during) => {
      await locator.scrollIntoViewIfNeeded();
      const bounds = await locator.boundingBox();
      const delta = seconds * await scale();
      for (const key of modifiers) await page.keyboard.down(key);
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width / 2 + delta, bounds.y + bounds.height / 2, { steps: 8 });
      if (during) await during();
      await page.mouse.up();
      for (const key of modifiers.reverse()) await page.keyboard.up(key);
      await settle();
    };
    await seek(0.5);
    const lanes = await page.locator('.demo-clip-keyframes[data-index="0"] .demo-keyframes-row').all();
    const first = await lanes[0].boundingBox(), last = await lanes[1].boundingBox();
    const svg = await page.locator(".demo-timeline").boundingBox();
    const pps = await scale();
    await page.mouse.move(svg.x + 0.8 * pps, first.y + 1);
    await page.mouse.down();
    await page.mouse.move(svg.x + 1.8 * pps, last.y + last.height - 1, { steps: 8 });
    check("Dragging keyframe rows draws a selection box and leaves the playhead still", await page.locator(".demo-keyframe-selection").count() === 1 && await time() === 0.5);
    await screenshot("keyframe-box-selection");
    await page.mouse.up();
    check("Box selection selects keys across uniforms", await page.locator('.demo-keyframe[aria-pressed="true"]').count() === 2);
    await drag(marker(frames[0].id), 0.5);
    let saved = await save(demo);
    check("Selected keyframes move together with their spacing preserved", saved.items[0].keyframes[key][0].time === 1.5 && saved.items[0].keyframes[vector][0].time === 2);
    await page.keyboard.press("Escape");
    await marker(frames[0].id).click();
    await settle();
    await drag(marker(frames[0].id), 0.98, ["Shift"]);
    saved = await save(demo);
    check("Shift dragging snaps to another uniform's keyframe in the same sketch", saved.items[0].keyframes[key][0].time === 2.5);
    await drag(marker(frames[0].id), -0.5, ["Alt"]);
    saved = await save(demo);
    const clone = saved.items[0].keyframes[key].find(frame => !frames.some(original => original.id === frame.id));
    check("Alt dragging clones a keyframe and preserves its original ID and value", clone?.time === 2 && clone.value === frames[0].value && saved.items[0].keyframes[key].find(frame => frame.id === frames[0].id).time === 2.5);
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Delete");
    saved = await save(demo);
    check("Delete removes only the selected clone", saved.items[0].keyframes[key].length === 2 && !saved.items[0].keyframes[key].some(frame => frame.id === clone.id));
    await page.getByRole("slider", { name: "Timeline zoom", exact: true }).fill("48");
    await drag(page.locator('.demo-clip-resize[data-index="0"]'), 4, ["Shift"], async () => {
      check("Shift resizing previews normalized keyframe times", near(Number(await marker(frames[0].id).getAttribute("data-time")), 5));
    });
    saved = await save(demo);
    check("Shift resizing scales every uniform including hidden keys", saved.items[0].duration === 8 && saved.items[0].keyframes[key][0].time === 5 && saved.items[0].keyframes[vector][2].time === 10);
    check("Demo Fade is above Track 1, has no curve, and owns both white handles", await page.locator(".demo-fade-row polyline").count() === 0 && await page.locator(".demo-fade-row .demo-fade-handle").count() === 2 && await page.locator(".demo-fade-label").evaluate(label => label.getBoundingClientRect().bottom <= document.querySelector(".tl-track-label").getBoundingClientRect().top));
    await drag(page.locator('.demo-fade-handle[data-fade="fadeInDuration"]'), 1);
    await drag(page.locator('.demo-fade-handle[data-fade="fadeOutDuration"]'), -0.5);
    saved = await save(demo);
    check("Fade handles save demo fades without changing sketch fades or keyframes", saved.fadeInDuration === 1 && saved.fadeOutDuration === 0.5 && !saved.items[0].fadeInDuration && saved.items[0].keyframes[vector][2].time === 10);
    await selectSketch(0);
    check("Sketch clips contain only their thumbnail", await page.locator(".demo-clip text").count() === 0);
    check("Click focus does not outline the timeline", await page.locator(".demo-timeline-scroll").evaluate(element => { element.focus(); return getComputedStyle(element).outlineStyle === "none"; }));
    await button("Zoom All").click();
    const area = await page.locator(".demo-timeline-scroll").boundingBox();
    const cursor = area.width * 0.4;
    const before = await page.locator(".demo-timeline-scroll").evaluate((element, cursor) => ({ pps: Number(element.querySelector("svg").dataset.pixelsPerSecond), time: (element.scrollLeft + cursor) / Number(element.querySelector("svg").dataset.pixelsPerSecond) }), cursor);
    const rulerArea = await page.locator(".demo-ruler-scroll").boundingBox();
    await page.mouse.move(area.x + cursor, rulerArea.y + 20);
    await page.mouse.wheel(0, -150);
    const after = await page.locator(".demo-timeline-scroll").evaluate((element, cursor) => ({ pps: Number(element.querySelector("svg").dataset.pixelsPerSecond), time: (element.scrollLeft + cursor) / Number(element.querySelector("svg").dataset.pixelsPerSecond) }), cursor);
    check("Wheel zoom increases scale and anchors the time under the cursor", after.pps > before.pps && near(after.time, before.time, 0.01));
    const side = await page.locator(".demo-selection-details").boundingBox();
    const editButton = await page.locator(".demo-edit-sketch > button").boundingBox();
    check("Edit sketch is centered in both axes and doubled", Math.abs(editButton.x + editButton.width / 2 - side.x - side.width / 2) < 2 && Math.abs(editButton.y + editButton.height / 2 - side.y - side.height / 2) < 3 && await page.locator(".demo-edit-sketch > button").evaluate(button => getComputedStyle(button).transform.startsWith("matrix(2,")));
    check("Edit sketch shows the requested refresh note", await page.getByText("Refresh this page to see any changes.", { exact: true }).isVisible());
    const popupEvent = page.waitForEvent("popup");
    await page.locator(".demo-edit-sketch > button").click();
    const popup = await popupEvent;
    await popup.waitForURL(`**/sketch/${uniformSketch.shortId ?? uniformSketch.id}`);
    await popup.close();
    check("Edit sketch opens the source in another page");
    await screenshot("demo-sidebar-and-fades");
  });

  await scenario("group-clone-selection-shortcuts-and-docs", async () => {
    const frame = (time, value) => ({ id: randomUUID(), time, value, interpolation: "linear" });
    const key = "Uniforms / u_amount", vector = "Uniforms / u_position.x";
    const keys = { [key]: [frame(0, 0), frame(2, 1)], [vector]: [frame(1, 0), frame(3, 1)] };
    const demo = await makeDemo("group clone", [{ ...item(uniformSketch.id), keyframes: keys }]);
    await openDemo(demo);
    await page.locator("#demo-panel-resize-handle").focus();
    for (let index = 0; index < 8; index++) await page.keyboard.press("ArrowUp");
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+a");
    check("Ctrl A selects all visible keyframes without dirtying the demo", await page.locator('.demo-keyframe[aria-pressed="true"]').count() === 4 && !await page.locator("#demo-save").isEnabled());
    const marker = page.locator(`.demo-keyframe[data-keyframe-id="${keys[key][0].id}"]`);
    await marker.scrollIntoViewIfNeeded();
    const box = await marker.boundingBox();
    const scale = await page.locator(".demo-timeline").evaluate(svg => Number(svg.dataset.pixelsPerSecond));
    await page.keyboard.down("Alt");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + scale * 0.25, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up("Alt");
    await settle();
    let saved = await save(demo);
    check("Alt dragging clones the entire selection with independent IDs", Object.values(saved.items[0].keyframes).flat().length === 8 && await page.locator('.demo-keyframe[aria-pressed="true"]').count() === 4 && Object.values(keys).flat().every(original => Object.values(saved.items[0].keyframes).flat().some(frame => frame.id === original.id && frame.time === original.time)));
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Backspace");
    check("Backspace deletes the selected group", await page.locator(".demo-keyframe").count() === 4);
    await page.keyboard.press("Control+z");
    await settle();
    check("Group deletion undoes atomically and restores the saved baseline", await page.locator(".demo-keyframe").count() === 8 && !await page.locator("#demo-save").isEnabled());
    await page.keyboard.press("Escape");
    check("Escape clears keyframe selection", await page.locator('.demo-keyframe[aria-pressed="true"]').count() === 0);
    const docs = await context.newPage();
    await docs.goto(`${base}/docs#demo`);
    await docs.getByRole("heading", { name: "Demo Editor", exact: true }).waitFor();
    check("Demo documentation loads and lists the new shortcuts", await docs.getByText("Clone selection", { exact: true }).isVisible() && await docs.getByText("Undo (up to 200 edits)", { exact: true }).isVisible());
    await docs.screenshot({ path: `${output}/demo-docs.png`, fullPage: true });
    await docs.close();
  });

  await scenario("undo-redo-and-history-limit", async () => {
    const demo = await makeDemo("history", [item(uniformSketch.id)]);
    await openDemo(demo);
    await selectSketch(0);
    const duration = () => page.locator('.demo-slot input[type="number"]:not([data-demo-fade])');
    await duration().fill("6");
    await duration().blur();
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+z");
    await settle();
    await selectSketch(0);
    check("Ctrl Z restores a duration edit and clears its dirty flag", await duration().inputValue() === "4" && !await page.locator("#demo-save").isEnabled());
    await page.keyboard.press("Control+Shift+z");
    await settle();
    await selectSketch(0);
    check("Ctrl Shift Z redoes the duration edit", await duration().inputValue() === "6" && await page.locator("#demo-save").isEnabled());
    await save(demo);
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+z");
    await settle();
    check("Undo remains available after saving", await page.locator("#demo-save").isEnabled());
    await page.keyboard.press("Control+Shift+z");
    await settle();
    check("Redo returns to the saved baseline cleanly", !await page.locator("#demo-save").isEnabled());
    await seek(2);
    await edit("u_amount", "0.8");
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+z");
    await settle();
    check("Uniform recording undoes both the key and generated baseline key", await page.locator(".demo-keyframe").count() === 0 && !await page.locator("#demo-save").isEnabled());
    await page.keyboard.press("Control+Shift+z");
    await settle();
    check("Uniform keyframes redo together", await page.locator(".demo-keyframe").count() === 2);
    await save(demo);
    await openDemo(demo);
    await selectSketch(0);
    await duration().evaluate(input => {
      for (let index = 0; index < 205; index++) {
        input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        input.value = String(2 + index / 100);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
    await page.locator(".demo-timeline-scroll").focus();
    await page.evaluate(() => { for (let index = 0; index < 200; index++) window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true })); });
    await settle();
    await selectSketch(0);
    check("History keeps exactly the most recent 200 undo steps", near(Number(await duration().inputValue()), 2.04, 0.00001));
    await page.keyboard.press("Control+z");
    await settle();
    await selectSketch(0);
    check("Undo beyond the 200-step limit is a no-op", near(Number(await duration().inputValue()), 2.04, 0.00001));
    await duration().fill("9");
    await duration().blur();
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+Shift+z");
    await settle();
    await selectSketch(0);
    check("A new edit after undo clears redo", await duration().inputValue() === "9");
    await save(demo);
    await screenshot("undo-redo-history");
  });
  await scenario("audio-track-and-sketch-audio", async () => {
    const demoTone = `${base}/demo-tone-${runId}.wav`, sketchTone = `${base}/sketch-tone-${runId}.wav`;
    await serveTone(demoTone, 440);
    await serveTone(sketchTone, 880);
    await page.addInitScript(() => {
      window.demoTestMedia = [];
      window.demoTestGains = [];
      window.demoTestStreams = [];
      const NativeAudio = window.Audio;
      window.Audio = function (...args) { const media = new NativeAudio(...args); window.demoTestMedia.push(media); return media; };
      window.Audio.prototype = NativeAudio.prototype;
      const NativeContext = window.AudioContext;
      window.AudioContext = class extends NativeContext {
        createGain() { const gain = super.createGain(); window.demoTestGains.push(gain); return gain; }
      };
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async options => { const stream = await getUserMedia(options); window.demoTestStreams.push(stream); return stream; };
    });
    const sourceAudio = { source: sketchTone, volume: 0.4, bpm: 100, bpm_samples_delay: 100, loop: false };
    const soundSketch = await makeSketch("sound", "uniform sampler2D u_audio_music; uniform float u_amount; void main() { AudioHelper a = read_audio_data(u_audio_music); fragColor = vec4(u_amount, 0.0, a.isActive * 0.00001, 1.0); }", { baseline: { sketch: { Uniforms: { u_audio_music: sourceAudio, u_amount: 1 } } } });
    const demo = await makeDemo("audio", [item(soundSketch.id, 1.2), item(blueSketch.id, 1.2), item(soundSketch.id, 1.2)]);
    await openDemo(demo);
    check("Buffered sketch audio is silent before demo playback", await page.evaluate(() => window.demoTestMedia.length === 1 && window.demoTestMedia.every(media => media.paused)));
    await button("+ Add audio").scrollIntoViewIfNeeded();
    await button("+ Add audio").click();
    let selector = page.locator("#code-sketch-view .shared-audio-control");
    check("Add audio opens the shared selector and inline settings", await selector.count() === 1 && await selector.locator('[data-audio-setting="bpm"] input').isVisible());
    const waveform = await selector.getByRole("img", { name: "Audio waveform", exact: true }).boundingBox();
    check("The shared waveform icon is visible in the sidebar", waveform.width > 0 && waveform.height > 0 && await selector.getByRole("img", { name: "Audio waveform", exact: true }).evaluate(element => getComputedStyle(element).maskImage.includes("audio-waveform.svg")));
    await selector.getByRole("button", { name: "URL", exact: true }).click();
    await selector.getByRole("textbox", { name: "Audio URL", exact: true }).fill(demoTone);
    await selector.getByRole("textbox", { name: "Audio URL", exact: true }).press("Enter");
    selector = page.locator("#code-sketch-view .shared-audio-control");
    await selector.getByRole("spinbutton", { name: "Volume", exact: true }).fill("0.25");
    await selector.locator('[data-audio-setting="bpm"] input').fill("140");
    await selector.locator('[data-audio-setting="delay"] input').fill("800");
    await selector.locator('[data-audio-setting="loop"] input').uncheck();
    let saved = await save(demo);
    check("Audio source, volume, BPM, beat delay and loop save", saved.audio.source === demoTone && saved.audio.volume === 0.25 && saved.audio.bpm === 140 && saved.audio.bpm_samples_delay === 800 && saved.audio.loop === false);
    await page.waitForFunction(() => window.demoTestMedia.length === 2 && window.demoTestMedia.every(media => media.readyState >= 2));
    check("Demo soundtrack also remains silent while paused", await page.evaluate(() => window.demoTestMedia.every(media => media.paused)));
    await seek(0.4);
    await button("Play demo").click();
    await page.waitForFunction(() => window.demoTestMedia.filter(media => !media.paused).length === 2);
    check("Demo playback starts the soundtrack and active sketch audio together");
    await button("Pause demo").click();
    await page.waitForFunction(() => window.demoTestMedia.every(media => media.paused));
    check("Pause stops both audio tracks");
    await seek(1.5);
    await button("Play demo").click();
    await page.waitForFunction(() => window.demoTestMedia.some(media => media.src.includes("demo-tone") && !media.paused));
    check("A silent sketch silences the previous sketch while soundtrack continues", await page.evaluate(() => window.demoTestMedia.filter(media => media.src.includes("sketch-tone")).every(media => media.paused)));
    await button("Pause demo").click();
    await seek(2.6);
    await button("Play demo").click();
    await page.waitForFunction(() => window.demoTestMedia.filter(media => !media.paused).length === 2);
    check("Repeated sketch audio restarts at clip-local time", await page.evaluate(() => window.demoTestMedia.find(media => media.src.includes("sketch-tone")).currentTime < 0.8 && window.demoTestMedia.find(media => media.src.includes("demo-tone")).currentTime > 2.5));
    await page.getByRole("button", { name: "Mute audio", exact: true }).click();
    await page.waitForFunction(() => window.demoTestGains.every(node => node.gain.value < 0.01));
    check("Mute reaches soundtrack and cached sketch audio");
    await page.getByRole("button", { name: "Unmute audio", exact: true }).click();
    await page.waitForFunction(() => window.demoTestMedia.every(media => media.paused));
    check("Reaching demo end stops all audio");
    await page.locator(".demo-audio-row").first().focus();
    await page.keyboard.press("Enter");
    selector = page.locator("#code-sketch-view .shared-audio-control");
    await selector.getByRole("button", { name: "Microphone", exact: true }).click();
    await selector.getByRole("button", { name: "Ask for microphone", exact: true }).click();
    await page.waitForFunction(() => window.demoTestStreams.some(stream => stream.active));
    check("Shared selector supports microphone and disables looping", await selector.locator('[data-audio-setting="loop"] input').isDisabled());
    await selector.getByRole("button", { name: "URL", exact: true }).click();
    await selector.getByRole("textbox", { name: "Audio URL", exact: true }).fill(demoTone);
    await selector.getByRole("textbox", { name: "Audio URL", exact: true }).press("Enter");
    await page.waitForFunction(() => window.demoTestStreams.every(stream => stream.getTracks().every(track => track.readyState === "ended")));
    check("Replacing microphone audio releases the stream");
    check("Returning to the saved audio settings clears dirty state", !await page.locator("#demo-save").isEnabled());
    await openDemo(demo);
    await page.locator(".demo-audio-row").first().focus();
    await page.keyboard.press("Enter");
    check("Reload restores audio settings in the sidebar", await page.locator('[data-audio-setting="bpm"] input').inputValue() === "140" && await page.locator('[data-audio-setting="delay"] input').inputValue() === "800");
    await screenshot("audio-track-sidebar");
    await button("Remove audio").click();
    await page.locator(".demo-timeline-scroll").focus();
    await page.keyboard.press("Control+z");
    await settle();
    check("Removing demo audio is undoable", await page.locator(".demo-audio-clip").count() === 1);
    await page.keyboard.press("Control+Shift+z");
    await settle();
    saved = await save(demo);
    check("Removing audio redoes and persists", saved.audio === null);
    const sourcePage = await context.newPage();
    await sourcePage.goto(`${base}/sketch/${soundSketch.shortId ?? soundSketch.id}`);
    await sourcePage.locator('.shared-audio-selector[data-audio-selector="u_audio_music"]').waitFor();
    check("Sketch uniforms use the same selector component", await sourcePage.locator('.shared-audio-selector .shared-audio-control').count() === 1);
    await sourcePage.getByRole("button", { name: "Audio settings", exact: true }).click();
    await sourcePage.locator("dialog[data-audio-settings-uniform]").waitFor();
    check("Uniform audio popup uses the same volume and BPM fields", await sourcePage.locator('dialog [data-audio-setting="bpm"] input').inputValue() === "100" && await sourcePage.locator('dialog [data-audio-setting="volume"] input[type=number]').inputValue() === "0.4");
    await sourcePage.close();
  });

  await scenario("first-click-demo-start", async () => {
    const tone = `${base}/first-click-${runId}.wav`;
    const demo = await makeDemo("first click", [item(clockSketch.id, 20)]);
    await json(`/api/demos/${demo.id}`, "PATCH", { fadeInDuration: 0, fadeOutDuration: 0, audio: { source: tone, volume: 1, loop: true, bpm: 120, bpm_samples_delay: 0 } });
    const { publicLink } = await json(`/api/demos/${demo.id}/public-link`, "POST");
    for (const [kiosk, delay] of [[true, 0], [true, 100], [false, 0], [false, 100]]) {
      const guest = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      contexts.push(guest);
      await serveTone(tone, 440, 25, guest);
      await guest.addInitScript(() => {
        window.startClickEvents = [];
        window.testContexts = [];
        let interacted = false;
        for (const type of ["pointerdown", "keydown", "touchend"]) document.addEventListener(type, event => { interacted ||= event.isTrusted; }, true);
        const NativeContext = window.AudioContext;
        window.AudioContext = class extends NativeContext {
          constructor(...args) { super(...args); void this.suspend(); window.testContexts.push(this); }
          resume() { return interacted ? super.resume() : Promise.resolve(); }
        };
        for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, event => {
          window.startClickEvents.push({ type, target: event.target.className, startHidden: document.querySelector(".playback-start")?.hidden, contexts: window.testContexts.map(context => context.state) });
        }, true);
      });
      const original = page;
      page = await guest.newPage();
      page.on("pageerror", error => errors.push({ url: page.url(), error: error.stack }));
      try {
        await page.goto(`${base}${publicLink}${kiosk ? "&kiosk" : ""}`);
        await page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor({ state: "attached" });
        await page.locator(".playback-start").waitFor({ timeout: 5000 });
        await page.locator(".playback-start").click({ delay });
        await page.waitForFunction(() => document.querySelector("#timecontrols-play")?.getAttribute("aria-label") === "Pause playback" && Number(document.querySelector("#timecontrols-seek")?.value) > 0.5, null, { timeout: 5000 });
        assert.equal(await page.locator(".playback-start").isVisible(), false);
        if (kiosk) assert.equal(await page.locator("#canvas").evaluate(canvas => getComputedStyle(canvas).backgroundImage), "none");
        check(`One ${delay ? "held" : "fast"} start click starts ${kiosk ? "kiosk" : "normal"} demo playback`);
      } catch (error) {
        console.log(JSON.stringify(await page.evaluate(() => ({ events: window.startClickEvents, play: document.querySelector("#timecontrols-play")?.getAttribute("aria-label"), time: document.querySelector("#timecontrols-seek")?.value, startHidden: document.querySelector(".playback-start")?.hidden, contexts: window.testContexts.map(context => context.state) })), null, 2));
        throw error;
      } finally { await page.close(); page = original; }
    }
  });

  await scenario("sharing-and-public-demo", async () => {
    const demo = await makeDemo("sharing", [item(uniformSketch.id, 1), item(blueSketch.id, 1)]);
    await json(`/api/demos/${demo.id}`, "PATCH", { editableBy: "everyone" });
    await openDemo(demo);
    await button("Demo settings").click();
    const sidebar = page.locator("#code-sketch-view");
    const headings = await sidebar.locator("h3").allTextContents();
    check("Demo settings include the shared Share and Permissions controls", headings.includes("Share") && headings.includes("Permissions") && await button("COPY LINK FOR OTHER STUDENTS").count() === 1 && await button("MAKE PUBLIC LINK").count() === 1);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await button("COPY LINK FOR OTHER STUDENTS").click();
    const classLink = await page.evaluate(() => navigator.clipboard.readText());
    check("Class link points to the demo without a public token", new URL(classLink).pathname === `/demo/${demo.shortId}` && !new URL(classLink).search);
    const created = page.waitForResponse(response => response.url().endsWith(`/api/demos/${demo.id}/public-link`) && response.request().method() === "POST");
    await button("MAKE PUBLIC LINK").click();
    await page.locator("#unsaved-changes-popup").getByRole("button", { name: "Make public link", exact: true }).click();
    const { publicLink } = await (await created).json();
    const token = new URL(publicLink, base).searchParams.get("public");
    check("Public demo link uses the shared short-URL design", publicLink.startsWith(`/demo/${demo.shortId}?public=`) && token.length === 64);
    await button("COPY PUBLIC LINK").click();
    const copiedPublicLink = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal(copiedPublicLink.searchParams.has("kiosk"), true);
    copiedPublicLink.searchParams.delete("kiosk");
    check("Public demo links copy with kiosk mode", copiedPublicLink.toString() === `${base}${publicLink}`);
    check("Creating a public link again preserves the existing token", (await json(`/api/demos/${demo.id}/public-link`, "POST")).publicLink === publicLink);
    await screenshot("demo-sharing-settings");
    const guest = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    contexts.push(guest);
    const guestPage = await guest.newPage();
    guestPage.on("pageerror", error => errors.push({ url: guestPage.url(), error: error.stack }));
    await guestPage.goto(`${base}${publicLink}`);
    await guestPage.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor();
    check("A public demo opens without signing in", !guestPage.url().includes("/login") && await guestPage.locator("#canvas").isVisible());
    check("Public demo stays read-only even when editable by everyone", await guestPage.locator("#demo-save").isDisabled() && await guestPage.locator(".demo-add-sketch-end-button").isDisabled());
    await guestPage.getByRole("button", { name: "Play demo", exact: true }).click();
    await guestPage.getByRole("button", { name: "Pause demo", exact: true }).waitFor();
    await guestPage.getByRole("button", { name: "Pause demo", exact: true }).click();
    check("Anonymous public demo playback works");
    const publicDemo = await json(`/api/public-demos/${token}`, "GET", undefined, 200, guest.request);
    const source = await json(`/api/public-demos/${token}/sketches/${uniformSketch.id}`, "GET", undefined, 200, guest.request);
    check("Public source payloads are read-only and contain the saved shader", !publicDemo.demo.editable && !source.sketch.editable && !source.sketch.manageable && source.sketch.shader.includes("u_amount"));
    const thumbnail = await guest.request.get(new URL(source.sketch.thumbnailUrl, base).href);
    check("Public demo sources expose their thumbnails through the demo token", thumbnail.status() === 200 && thumbnail.headers()["content-type"] === "image/png");
    await json(`/api/public-demos/${token}/sketches/${clockSketch.id}`, "GET", undefined, 404, guest.request);
    await json(`/api/public-demos/${token}`, "PATCH", { title: "Forbidden" }, 405, guest.request);
    await json(`/api/demos/${demo.id}`, "GET", undefined, 401, guest.request);
    check("Public tokens cannot access unrelated sketches or edit demos");
    await guestPage.screenshot({ path: `${output}/public-demo-guest.png`, fullPage: true });
    const revoked = page.waitForResponse(response => response.url().endsWith(`/api/demos/${demo.id}/public-link`) && response.request().method() === "DELETE");
    await button("REMOVE PUBLIC LINK").click();
    await page.locator("#unsaved-changes-popup").getByRole("button", { name: "Remove public link", exact: true }).click();
    assert.equal((await revoked).status(), 200);
    await json(`/api/public-demos/${token}`, "GET", undefined, 404, guest.request);
    await json(`/api/public-demos/${token}/sketches/${uniformSketch.id}`, "GET", undefined, 404, guest.request);
    await guestPage.reload();
    await guestPage.getByRole("alert").filter({ hasText: "Demo not found" }).waitFor();
    check("Revoking a public link removes demo and source access");
    const replacement = await json(`/api/demos/${demo.id}/public-link`, "POST");
    check("Recreating a revoked public link generates a new token", replacement.publicLink !== publicLink);
    const sketchLink = await json(`/api/sketches/${uniformSketch.id}/public-link`, "POST");
    const sketchToken = new URL(sketchLink.publicLink, base).searchParams.get("public");
    const sharedSketch = await json(`/api/public/${sketchToken}`, "GET", undefined, 200, guest.request);
    check("Shared link helpers preserve normal sketch public playback payloads", !sharedSketch.sketch.editable && sharedSketch.sketch.shader === source.sketch.shader && sketchLink.publicLink.startsWith(`/sketch/${uniformSketch.shortId}?public=`));
    await json(`/api/sketches/${uniformSketch.id}/public-link`, "DELETE");
    await json(`/api/public/${sketchToken}`, "GET", undefined, 404, guest.request);
    check("Normal sketch public links remain revocable");
    await guestPage.close();
  });

  await scenario("video-export-and-audio-mix", async () => {
    const musicUrl = `${base}/export-music-${runId}.wav`, sketchUrl = `${base}/export-sketch-${runId}.wav`;
    const secondMusicUrl = `${base}/export-music-2-${runId}.wav`, thirdMusicUrl = `${base}/export-music-3-${runId}.wav`;
    await serveTone(musicUrl, 440);
    await serveTone(sketchUrl, 880);
    await serveTone(secondMusicUrl, 660);
    await serveTone(thirdMusicUrl, 1100);
    const settings = { source: sketchUrl, volume: 0.3, bpm: 120, bpm_samples_delay: 0, loop: true };
    const sketch = await makeSketch("export sound", "uniform sampler2D u_audio_music; uniform float u_amount; void main() { AudioHelper a = read_audio_data(u_audio_music); fragColor = vec4(u_amount, 0.0, a.isActive * 0.00001, 1.0); }", { baseline: { sketch: { Uniforms: { u_audio_music: settings, u_amount: 1 } } } });
    const first = { ...item(sketch.id, 0.5), fadeInDuration: 0.1, fadeOutDuration: 0.1, keyframes: { "Uniforms / u_amount": [{ id: randomUUID(), time: 0, value: 0, interpolation: "linear" }, { id: randomUUID(), time: 0.5, value: 1, interpolation: "linear" }] } };
    const clips = [first, item(blueSketch.id, 0.5), item(sketch.id, 0.5)];
    const demo = await makeDemo("export", clips);
    await json(`/api/demos/${demo.id}`, "PATCH", { audio: { ...settings, source: musicUrl }, extraAudio: [{ ...settings, source: secondMusicUrl, volume: 0.15 }, { ...settings, source: thirdMusicUrl, volume: 0.12 }], fadeInDuration: 0.1, fadeOutDuration: 0.1 });
    await openDemo(demo);
    await seek(0.2);
    let downloads = 0;
    page.on("download", () => downloads++);
    const ffmpeg = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
    const ffprobe = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";
    const run = (program, args) => {
      const result = spawnSync(program, args, { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
      assert.equal(result.status, 0, result.stderr?.toString() || result.error?.message);
      return result.stdout;
    };
    for (const format of ["mp4", "webm"]) {
      await button("Export Video").click();
      const dialog = page.locator("dialog").filter({ has: page.getByRole("heading", { name: "Export Video", exact: true }) });
      await dialog.getByLabel("Width", { exact: true }).fill("160");
      await dialog.getByLabel("Height", { exact: true }).fill("90");
      await dialog.getByLabel("FPS", { exact: true }).selectOption("24");
      await dialog.getByLabel("Video", { exact: true }).selectOption(format);
      await dialog.getByLabel("Bitrate (Mbps)", { exact: true }).fill("1");
      const downloadEvent = page.waitForEvent("download", { timeout: 60000 });
      await dialog.getByRole("button", { name: "Export Video", exact: true }).click();
      const download = await downloadEvent;
      const path = `${output}/demo-export.${format}`;
      await download.saveAs(path);
      await dialog.waitFor({ state: "detached" });
      const metadata = JSON.parse(run(ffprobe, ["-v", "error", "-count_frames", "-show_streams", "-show_format", "-of", "json", path]).toString());
      await writeFile(`${output}/demo-export-${format}-metadata.json`, JSON.stringify(metadata, null, 2));
      const video = metadata.streams.find(stream => stream.codec_type === "video"), audio = metadata.streams.find(stream => stream.codec_type === "audio");
      check(`${format.toUpperCase()} exports a decodable video with correct resolution, duration and frame count`, video.width === 160 && video.height === 90 && Number(video.nb_read_frames) === 36 && near(Number(metadata.format.duration), 1.5, 0.06) && !!audio);
      for (const [seconds, expected] of [[0.25, [128, 0, 0]], [0.75, [0, 0, 255]], [1.25, [255, 0, 0]]]) {
        const rgb = run(ffmpeg, ["-v", "error", "-ss", String(seconds), "-i", path, "-frames:v", "1", "-vf", "crop=2:2:(iw-2)/2:(ih-2)/2,scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]);
        assert.ok(expected.every((value, index) => Math.abs(rgb[index] - value) < 25), `${format} color at ${seconds}: ${[...rgb]}`);
      }
      check(`${format.toUpperCase()} includes interpolated keys, sketch switches and repeated-clip baselines`);
      const pcm = run(ffmpeg, ["-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "pipe:1"]);
      const amplitude = (time, frequency) => {
        const start = Math.floor(time * 48000), count = 4800;
        let real = 0, imaginary = 0;
        for (let index = 0; index < count; index++) {
          const value = pcm.readFloatLE((start + index) * 4), phase = index * 2 * Math.PI * frequency / 48000;
          real += value * Math.cos(phase); imaginary += value * Math.sin(phase);
        }
        return Math.hypot(real, imaginary) * 2 / count;
      };
      const measurements = [0.2, 0.7, 1.2].map(time => ({ time, music: amplitude(time, 440), secondMusic: amplitude(time, 660), thirdMusic: amplitude(time, 1100), sketch: amplitude(time, 880) }));
      await writeFile(`${output}/demo-export-${format}-audio.json`, JSON.stringify(measurements, null, 2));
      check(`${format.toUpperCase()} mixes all three soundtracks continuously and sketch audio only during its clips`, measurements.every(value => value.music > 0.02 && value.secondMusic > 0.015 && value.thirdMusic > 0.01) && measurements[0].sketch > 0.02 && measurements[2].sketch > 0.02 && measurements[1].sketch < 0.005);
      check(`${format.toUpperCase()} applies demo fades to exported audio`, amplitude(0, 440) < measurements[0].music * 0.7 && amplitude(1.4, 440) < measurements[2].music * 0.7);
      run(ffmpeg, ["-v", "error", "-y", "-ss", "0.25", "-i", path, "-frames:v", "1", `${output}/demo-export-${format}-early.png`]);
      run(ffmpeg, ["-v", "error", "-y", "-ss", "0.75", "-i", path, "-frames:v", "1", `${output}/demo-export-${format}-middle.png`]);
      check(`${format.toUpperCase()} export restores paused editor time and leaves the demo clean`, await time() === 0.2 && !await page.locator("#demo-save").isEnabled());
      await screenshot(`video-export-${format}`);
    }
    await button("Export Video").click();
    const dialog = page.locator("dialog").filter({ has: page.getByRole("heading", { name: "Export Video", exact: true }) });
    await dialog.getByLabel("Width", { exact: true }).fill("640");
    await dialog.getByLabel("Height", { exact: true }).fill("360");
    await dialog.getByLabel("FPS", { exact: true }).selectOption("60");
    await dialog.getByRole("button", { name: "Export Video", exact: true }).click();
    await eventually(() => dialog.locator("progress").evaluate(element => ({ value: element.value, max: element.max, status: element.nextElementSibling.textContent })), value => value.value > 1, "Video export advances before cancellation");
    const count = downloads;
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.getByRole("status").filter({ hasText: "Export cancelled" }).waitFor();
    check("Canceling an active video export restores the editor and downloads nothing", downloads === count && await time() === 0.2 && !await page.locator("#demo-save").isEnabled());
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    const stored = (await json(`/api/demos/${demo.id}`)).demo;
    assert.deepEqual(stored.items, clips);
    check("Video export never rewrites demo keyframes or sketch sources");
  });

  await scenario("playback-and-buffering", async () => {
    const demo = await makeDemo("playback", [item(clockSketch.id, 1), item(blueSketch.id, 1), item(clockSketch.id, 1)]);
    await openDemo(demo);
    const resources = [];
    page.on("request", r => { if (/^\/api\/sketches\/[^/]+$/.test(new URL(r.url()).pathname)) resources.push(r.url()); });
    const compiled = await page.evaluate(() => window.demoCompileCount);
    await page.locator("#canvas").click();
    await page.keyboard.press("Space");
    await eventually(time, t => t > 0.2, "Space starts playback");
    await page.keyboard.press("Space");
    await button("Play demo").waitFor();
    const paused = await time();
    await page.waitForTimeout(250);
    check("Space starts and pauses demo playback", await time() === paused);
    await button("Play demo").click();
    await eventually(time, t => t > paused + 0.1, "Resume advances");
    await button("Pause demo").click();
    check("Play resumes from the current time", await time() > paused);
    await page.locator("#timecontrols-restart").click();
    await eventually(time, t => t === 0, "Shared restart");
    await page.locator("#timecontrols-play").click();
    await button("Pause demo").waitFor();
    await page.locator("#timecontrols-play").click();
    await button("Play demo").waitFor();
    check("Sketch transport controls operate the demo timeline");
    await seek(1.5);
    await waitColor([0, 0, 255]);
    check("Seeking across clips selects and renders the correct sketch");
    await button("Restart demo").click();
    await settle();
    await button("Play demo").click();
    await waitColor([0, 0, 255]);
    await page.waitForFunction(() => parseFloat(document.querySelector("#demo-panel .tl-time").textContent) > 2.1);
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#canvas");
      const gl = canvas.getContext("webgl2");
      const value = new Uint8Array(4);
      gl.readPixels(canvas.width / 2, canvas.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, value);
      return value[0] > 20 && value[2] < 10;
    });
    await button("Play demo").waitFor();
    check("Playback switches sketches and stops at total duration", await time() === 3);
    assert.equal(await page.evaluate(() => window.demoCompileCount), compiled, "Buffered playback must not compile shaders");
    assert.deepEqual(resources, [], "Buffered playback must not reload source packages");
    check("Buffered playback compiles no shaders and reloads no sources");
    await waitColor([255, 0, 0]);
    await page.waitForTimeout(250);
    await waitColor([255, 0, 0]);
    check("Final shader clock stays frozen");
    await json(`/api/demos/${demo.id}`, "PATCH", { items: [item("missing-sketch", 0.5), item(blueSketch.id, 0.5)] });
    await openDemo(demo);
    await waitColor([0, 0, 0]);
    await button("Play demo").click();
    await waitColor([0, 0, 255]);
    await button("Play demo").waitFor();
    check("Unavailable sketches render black without blocking later clips");
    check("Demo does not initialize the shader code editor", await page.locator(".monaco-editor, #code-editor-mount").count() === 0);
    await json(`/api/sketches/${clockSketch.id}/revisions`, "POST", { shader: "void main() { fragColor = vec4(0.0, 1.0, 0.0, 1.0); }", tweaks: { baseline: {} }, kind: "manual", action: "save" });
    await json(`/api/demos/${demo.id}`, "PATCH", { items: [item(clockSketch.id, 1)] });
    await openDemo(demo);
    await waitColor([0, 255, 0]);
    check("Reopening loads the latest saved source revision");
  });

  await scenario("textures-and-render-passes", async () => {
    const image = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 2;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#00ff00";
      ctx.fillRect(0, 0, 2, 2);
      return canvas.toDataURL().split(",")[1];
    });
    const textureUrl = `${base}/demo-regression-texture-${runId}.png`;
    let downloads = 0;
    await page.route(textureUrl, route => {
      downloads++;
      return route.fulfill({ contentType: "image/png", body: Buffer.from(image, "base64") });
    });
    const textured = await makeSketch("texture", "uniform sampler2D u_texture1;\nvoid main() { fragColor = texture(u_texture1, vec2(0.5)); }", { baseline: { sketch: { Uniforms: { u_texture1: textureUrl } } } });
    const demo = await makeDemo("textures", [item(textured.id, 0.6), item(blueSketch.id, 0.6), item(textured.id, 0.6)]);
    await openDemo(demo);
    await waitColor([0, 255, 0]);
    const compiled = await page.evaluate(() => window.demoCompileCount);
    const initialDownloads = downloads;
    await button("Play demo").click();
    await waitColor([0, 0, 255]);
    await waitColor([0, 255, 0]);
    await button("Play demo").waitFor();
    check("Texture assets are buffered and reused across repeated clips", initialDownloads > 0 && downloads === initialDownloads && await page.evaluate(() => window.demoCompileCount) === compiled);
    const missingUrl = `${base}/demo-regression-missing-${runId}.png`;
    await page.route(missingUrl, route => route.fulfill({ status: 404, body: "Missing test asset" }));
    const missing = await makeSketch("missing-asset", "uniform sampler2D u_texture1;\nvoid main() { fragColor = texture(u_texture1, vec2(0.5)); }", { baseline: { sketch: { Uniforms: { u_texture1: missingUrl } } } });
    await json(`/api/demos/${demo.id}`, "PATCH", { items: [item(missing.id, 1)] });
    await page.goto(`${base}/demo/${demo.id}`);
    await page.locator(".demo-status").filter({ hasText: "Could not load textures" }).waitFor();
    await button("Play demo").waitFor();
    check("Failed assets stop buffering and report the missing texture");
    const twoPass = await makeSketch("two-pass", "void main() { fragColor = vec4(1.0, 0.0, 0.0, 1.0);\n#ifdef USE_SECOND_PASS\nfragData = vec4(0.0);\n#endif\n}\n#ifdef USE_SECOND_PASS\nvoid main_pass_two() { fragColor = vec4(1.0, 0.0, 1.0, 1.0); }\n#endif", { baseline: { twoPass: true, frameFeedback: true } });
    await json(`/api/demos/${demo.id}`, "PATCH", { items: [item(twoPass.id, 0.6), item(blueSketch.id, 0.6), item(twoPass.id, 0.6)] });
    await openDemo(demo);
    await waitColor([255, 0, 255]);
    await button("Play demo").click();
    await waitColor([0, 0, 255]);
    await waitColor([255, 0, 255]);
    await button("Play demo").waitFor();
    check("Two-pass and feedback targets survive switching sketches");
  });

  await scenario("keyframe-boundaries-and-feature-gate", async () => {
    const key = "Uniforms / u_amount";
    const keyframes = { [key]: [{ id: randomUUID(), time: 0, value: 0.1, interpolation: "linear" }, { id: randomUUID(), time: 4, value: 0.7, interpolation: "linear" }] };
    const demo = await makeDemo("boundaries", [{ ...item(uniformSketch.id), keyframes }, item(uniformSketch.id)]);
    await openDemo(demo);
    await page.locator('.demo-clip-keyframes[data-index="0"] .demo-keyframe[data-time="4"]').click();
    await expectValue("u_amount", 0.7);
    check("A clip-end diamond selects that clip rather than the following one", await time() === 4 && await page.locator(".demo-clip.active").getAttribute("data-index") === "0");
    await edit("u_amount", "0.6");
    await seek(0);
    await edit("u_amount", "0.2");
    const saved = await save(demo);
    assert.deepEqual(saved.items[0].keyframes[key].map(frame => [frame.time, frame.value]), [[0, 0.2], [4, 0.6]]);
    check("Editing clip endpoints updates existing keys without duplicates");
    check("Editing one clip does not add keys to a repeated sketch", !saved.items[1].keyframes);
    await page.route("**/features.json", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), showDemoFeature: false } });
    });
    await page.goto(`${base}/browse?list=demos`);
    await page.locator("#browse-new").waitFor();
    check("Disabled feature hides demo creation and browse entry points", !await page.locator("#browse-new-demo").isVisible() && !await page.locator('#library-tabs [data-list="demos"]').isVisible());
    await openDemo(demo);
    check("Existing demo links remain usable with the browse feature disabled", await page.locator("#demo-panel").isVisible());
  });

  await scenario("layout-and-refresh", async () => {
    const keyframes = { "Uniforms / u_amount": [{ id: randomUUID(), time: 0, value: 0, interpolation: "linear" }, { id: randomUUID(), time: 2, value: 1, interpolation: "linear" }] };
    const demo = await makeDemo("layout", [{ ...item(uniformSketch.id), keyframes }, item(blueSketch.id)]);
    await openDemo(demo);
    check("Inspector is pinned before status inside demo-panel", await page.locator(".demo-slots").evaluate(element => element.parentElement.id === "demo-panel" && element.nextElementSibling.classList.contains("demo-status")));
    check("Header uses three flex groups", await page.locator("#demo-panel .code-header-row").evaluate(element => element.children.length === 3 && getComputedStyle(element.firstElementChild).flexGrow === "1" && getComputedStyle(element.lastElementChild).borderLeftStyle === "solid"));
    await page.locator("#demo-panel-resize-handle").focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp");
    const measure = () => page.locator(".demo-timeline-scroll").evaluate(lane => {
      const svg = lane.querySelector("svg");
      return { width: lane.clientWidth, scrollWidth: lane.scrollWidth, left: lane.scrollLeft, svgHeight: svg.getAttribute("height"), clipHeight: document.querySelector(".demo-clip-box").getAttribute("height") };
    });
    const clipHeightBeforeResize = Number((await measure()).clipHeight);
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      let baseline;
      for (let i = 0; i < 3; i++) {
        await openDemo(demo);
        const geometry = await measure();
        if (baseline) assert.deepEqual(geometry, baseline);
        baseline = geometry;
        assert.equal(geometry.width, geometry.scrollWidth);
        assert.equal(geometry.left, 0);
      }
      check(`${viewport.width}px layout is identical across repeated loads with no fitted overflow`);
      await page.getByRole("slider", { name: "Timeline zoom", exact: true }).fill("200");
      await settle();
      check(`${viewport.width}px zoom creates horizontal scrolling`, (await measure()).scrollWidth > (await measure()).width);
      await page.locator(".demo-timeline-scroll").evaluate(lane => lane.scrollLeft = 100);
      await button("Zoom All").click();
      const fitted = await measure();
      check(`${viewport.width}px fit restores the whole lane at the left edge`, fitted.left === 0 && fitted.width === fitted.scrollWidth && fitted.clipHeight === baseline.clipHeight);
      await page.locator('.demo-keyframe[data-time="2"]').click();
      await expectValue("u_amount", 1);
      await settle();
      await page.locator(".demo-slots").evaluate(element => element.scrollLeft = element.scrollWidth);
      check(`${viewport.width}px keyframe controls stay pinned and reachable`, await button("Delete keyframe").isVisible());
      await page.locator(".demo-content").evaluate(element => element.scrollTop = 0);
      await screenshot(`keyframes-${viewport.width}`);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    const handle = page.locator("#demo-panel-resize-handle");
    await handle.focus();
    await page.keyboard.press("ArrowUp");
    const height = await page.locator("#demo-panel").evaluate(element => element.clientHeight);
    await openDemo(demo);
    check("Panel resize persists without changing clip height", await page.locator("#demo-panel").evaluate(element => element.clientHeight) === height && Number((await measure()).clipHeight) === clipHeightBeforeResize);
  });

  await scenario("dirty-state-and-save-recovery", async () => {
    const demo = await makeDemo("dirty-state", [item(uniformSketch.id), item(blueSketch.id)]);
    await openDemo(demo);
    const guarded = () => page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    const expectClean = async name => {
      await eventually(() => page.locator("#demo-save").isDisabled(), value => value, name);
      check(name, !await guarded() && await page.locator("#code-sketch-view button").filter({ hasText: /^Save demo settings$/ }).isDisabled());
    };
    const expectDirty = async name => {
      await eventually(() => page.locator("#demo-save").isEnabled(), value => value, name);
      check(name, await guarded() && await page.locator("#demo-save").evaluate(element => element.classList.contains("dirty")));
    };
    await expectClean("Loaded demo starts clean across save controls and navigation guard");
    await seek(1);
    await selectSketch(0);
    await button("Zoom All").click();
    await page.locator("#demo-panel-resize-handle").focus();
    await page.keyboard.press("ArrowUp");
    await expectClean("Scrubbing, selection, zoom and panel sizing do not dirty the demo");
    const seconds = page.locator(".demo-slot input[type=number]:not([data-demo-fade])");
    await seconds.fill("3");
    await expectDirty("Clip duration edits immediately mark the demo dirty");
    await seconds.fill("4");
    await expectClean("Restoring clip duration returns the demo to clean");
    await seconds.fill("0");
    await expectDirty("Invalid clip duration is an unsaved draft");
    await page.locator("#demo-save").click();
    await page.locator(".demo-status").filter({ hasText: "Correct the invalid clip duration" }).waitFor();
    await seconds.fill("4");
    await expectClean("Correcting an invalid duration back to its saved value clears dirty state");
    await button("+ Add sketch").click();
    await page.locator(".demo-picker").getByRole("button", { name: "Close", exact: true }).click();
    await expectDirty("Adding a clip marks the demo dirty");
    await button("Remove").click();
    await settle();
    await expectClean("Removing a newly added clip restores clean state");
    await selectSketch(1);
    await button("Move left").click();
    await expectDirty("Reordering clips marks the demo dirty");
    await selectSketch(1);
    await button("Move left").click();
    await expectClean("Restoring clip order returns the demo to clean");
    await selectSketch(0);
    await page.locator(".demo-assign").click();
    await assign(uniformSketch);
    await expectClean("Assigning the same sketch is a clean no-op");
    await button("Demo settings").click();
    const sidebar = page.locator("#code-sketch-view");
    const title = sidebar.getByLabel("name", { exact: true });
    const originalTitle = await title.inputValue();
    await title.fill(`${originalTitle} edited`);
    await expectDirty("Metadata edits mark the demo dirty");
    await title.fill(originalTitle);
    await expectClean("Reverting metadata returns the demo to clean");
    const defaultDuration = sidebar.getByLabel("Default duration (seconds)", { exact: true });
    const originalDuration = await defaultDuration.inputValue();
    await defaultDuration.fill("");
    await expectDirty("Invalid default duration remains an unsaved draft");
    await button("Demo settings").click();
    check("Reopening settings preserves invalid input instead of discarding it", await defaultDuration.inputValue() === "");
    await defaultDuration.fill(originalDuration);
    await expectClean("Restoring default duration clears dirty state");
    const metadataControls = await sidebar.locator(".sketch-metadata-settings select").all();
    const originalMetadataValues = await Promise.all(metadataControls.map(control => control.inputValue()));
    for (const control of metadataControls) {
      if (await control.isDisabled()) continue;
      const options = await control.locator("option").evaluateAll(options => options.filter(option => !option.disabled).map(option => option.value));
      if (options.length < 2) continue;
      const original = await control.inputValue();
      await control.selectOption(options.find(value => value !== original));
      assert.equal(await page.locator("#demo-save").isEnabled(), true);
      await control.selectOption(original);
      for (let i = 0; i < metadataControls.length; i++) if (await metadataControls[i].inputValue() !== originalMetadataValues[i]) await metadataControls[i].selectOption(originalMetadataValues[i]);
      assert.equal(await page.locator("#demo-save").isDisabled(), true);
    }
    check("Permission, category, section and class selectors participate in dirty comparisons");
    await seek(2);
    await edit("u_amount", "1");
    await save(demo);
    await expectClean("Saving keyframes clears all dirty indicators and the navigation guard");
    await edit("u_amount", "0.7");
    await expectDirty("Changing a saved keyframe marks the demo dirty");
    await edit("u_amount", "1");
    await expectClean("Restoring a saved keyframe value returns the demo to clean");
    await page.locator('.demo-keyframe[data-time="0"]').click();
    const interpolation = page.getByRole("combobox", { name: "Keyframe interpolation", exact: true });
    await interpolation.selectOption("hold");
    await expectDirty("Interpolation changes mark the demo dirty");
    await interpolation.selectOption("linear");
    await expectClean("Restoring interpolation returns the demo to clean");
    await seek(2);
    await edit("u_amount", "0.6");
    const failed = route => route.fulfill({ status: 503, json: { error: "Simulated save failure" } });
    await page.route(`**/api/demos/${demo.id}`, failed);
    await page.locator("#demo-save").click();
    await page.locator(".demo-status").filter({ hasText: "Simulated save failure" }).waitFor();
    await expectDirty("Failed saves preserve dirty state and allow retry");
    await expectValue("u_amount", 0.6);
    await page.unroute(`**/api/demos/${demo.id}`, failed);
    const lossy = async route => {
      if (route.request().method() !== "PATCH") return route.fallback();
      const stored = (await json(`/api/demos/${demo.id}`)).demo;
      const submitted = route.request().postDataJSON();
      await route.fulfill({ json: { demo: { ...stored, ...submitted, items: submitted.items.map(({ keyframes, ...clip }) => clip) } } });
    };
    await page.route(`**/api/demos/${demo.id}`, lossy);
    await page.locator("#demo-save").click();
    await page.locator(".demo-status").filter({ hasText: "server did not preserve" }).waitFor();
    await expectDirty("A lossy server response cannot clear unsaved keyframes");
    check("A lossy response leaves keyframe diamonds visible", await page.locator(".demo-keyframe").count() === 2);
    await expectValue("u_amount", 0.6);
    await page.unroute(`**/api/demos/${demo.id}`, lossy);
    await save(demo);
    await expectClean("Retrying on the correct server saves and clears dirty state");
    let release;
    let started;
    const pending = new Promise(resolve => { release = resolve; });
    const received = new Promise(resolve => { started = resolve; });
    const delayed = async route => {
      if (route.request().method() !== "PATCH") return route.fallback();
      started();
      await pending;
      await route.fallback();
    };
    await page.route(`**/api/demos/${demo.id}`, delayed);
    try {
      await button("Demo settings").click();
      await title.fill(`${originalTitle} first`);
      await page.locator("#demo-save").click();
      await received;
      check("Both save controls are disabled while a save is pending", await page.locator("#demo-save").isDisabled() && await sidebar.locator("button").filter({ hasText: /^Save demo settings$/ }).isDisabled());
      await title.fill(`${originalTitle} newer`);
      await edit("u_amount", "0.8");
      release();
      await page.locator(".demo-status").filter({ hasText: "newer changes are unsaved" }).waitFor();
      await expectDirty("Metadata and keyframe edits made during a save remain dirty");
      check("Newer metadata survives a completed older save", await title.inputValue() === `${originalTitle} newer`);
      await expectValue("u_amount", 0.8);
    } finally {
      release();
      await page.unroute(`**/api/demos/${demo.id}`, delayed);
    }
    await save(demo);
    await expectClean("A subsequent save acknowledges the newer complete draft");
    await button("Demo settings").click();
    await title.fill(`${originalTitle} shortcut`);
    const [shortcut] = await Promise.all([
      page.waitForResponse(response => response.request().method() === "PATCH" && new URL(response.url()).pathname.startsWith("/api/demos/")),
      page.keyboard.press("ControlOrMeta+s"),
    ]);
    assert.equal(shortcut.status(), 200);
    await expectClean("The save shortcut uses the same dirty-state lifecycle");
    await screenshot("dirty-state-saved");
  });

  await scenario("fork-on-add-confirmation", async () => {
    const creator = { username: `fork-source-${runId}`, password: `Demo-${randomUUID()}` };
    const created = await json("/api/admin/users", "POST", { ...creator, displayName: `Fork source ${runId}`, role: "admin", sectionId: null }, 201);
    await trackFixture("users", created.id ?? created.user?.id);
    const creatorApi = await request.newContext({ baseURL: apiBase });
    let foreign;
    try {
      await json("/api/auth/login", "POST", creator, 200, creatorApi);
      ({ sketch: foreign } = await json("/api/sketches", "POST", { title: `Foreign shader ${runId}`, shader: "uniform float u_foreign; void main() { fragColor = vec4(u_foreign, 0., 0., 1.); }", tweaks: { baseline: {} }, visibility: "professor", isDraft: false }, 201, creatorApi));
      await trackFixture("sketches", foreign.id);
    } finally { await creatorApi.dispose(); }
    const demo = await makeDemo("fork on add");
    await openDemo(demo);
    await page.locator(".demo-add-sketch-end-button").click();
    const picker = page.frameLocator(".demo-picker iframe");
    await picker.locator('#library-tabs [data-list="professor"]').click();
    const source = picker.locator(`a[href="/sketch/${foreign.shortId}"] .library-card-title`);
    await source.click();
    const confirmation = page.locator("#unsaved-changes-popup");
    await confirmation.getByRole("heading", { name: "Fork sketch", exact: true }).waitFor();
    assert.ok((await confirmation.textContent()).includes("will be forked to your account before being added to the demo"));
    await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await page.locator(".demo-picker").isVisible(), true);
    assert.equal(await page.locator(".demo-clip").count(), 0);
    check("Cancelling a foreign sketch leaves the picker open and demo unchanged");
    await source.click();
    await confirmation.waitFor();
    await page.keyboard.press("Escape");
    await confirmation.waitFor({ state: "hidden" });
    assert.equal(await page.locator(".demo-picker").isVisible(), true);
    check("Escape cancels the fork confirmation without closing the picker");
    await source.click();
    const forked = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/sketches");
    await confirmation.getByRole("button", { name: "Fork and Add", exact: true }).click();
    const response = await forked;
    assert.equal(response.status(), 201);
    const { sketch: fork } = await response.json();
    await trackFixture("sketches", fork.id);
    await page.locator(".demo-picker").waitFor({ state: "detached" });
    await settle();
    const saved = await save(demo);
    assert.equal(saved.items.length, 1);
    assert.equal(saved.items[0].sketchId, fork.id);
    const { sketch: owned } = await json(`/api/sketches/${fork.id}`);
    assert.equal(owned.owned, true);
    assert.equal(owned.visibility, "private");
    assert.equal(owned.sourceSketchId, foreign.id);
    assert.equal(owned.shader, (await json(`/api/sketches/${foreign.id}`)).sketch.shader);
    check("Fork and Add saves an owned private fork and assigns it to the demo");
    await screenshot("fork-on-add-confirmation-result");
    await page.locator(".demo-add-sketch-end-button").click();
    await picker.locator(`a[href="/sketch/${uniformSketch.shortId}"] .library-card-title`).click();
    await page.locator(".demo-picker").waitFor({ state: "detached" });
    assert.equal(await confirmation.isVisible(), false);
    const withOwned = await save(demo);
    assert.equal(withOwned.items[1].sketchId, uniformSketch.id);
    check("Owned sketches add directly without confirmation or a new fork");
    assert.equal(await confirmation.locator("h2").textContent(), "Unsaved shader changes");
    assert.equal(await confirmation.locator("#unsaved-changes-keep").textContent(), "Keep Working");
    check("The shared confirmation restores the original unsaved-changes dialog");
  });

  await scenario("browse-demo-updates", async () => {
    const teacher = await makeDemo("browse teacher", [item(uniformSketch.id)]);
    const short = await makeDemo("browse short", [item(uniformSketch.id)]);
    const shared = await makeDemo("browse class", [item(uniformSketch.id)]);
    for (const demo of [teacher, short, shared]) {
      const response = await api.put(`/api/demos/${demo.id}/thumbnail`, { headers: { "Content-Type": "image/png" }, data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZ8AAAAASUVORK5CYII=", "base64") });
      assert.equal(response.status(), 200);
    }
    const { sections } = await json("/api/sections");
    await json(`/api/demos/${teacher.id}`, "PATCH", { title: `Long demo title that wraps onto two lines ${runId}`, visibility: "professor", note: "A longer demo note that uses the available space across several lines to verify the reserved note area and its larger font size." });
    await json(`/api/demos/${short.id}`, "PATCH", { title: `Short ${runId}`, visibility: "professor", note: "" });
    await json(`/api/demos/${shared.id}`, "PATCH", { visibility: "class", sectionId: sections[0].id });
    const demoCard = demo => page.locator(".library-card-demo").filter({ has: page.locator(`.library-card-title`).filter({ hasText: demo.id === teacher.id ? `Long demo title` : demo.id === short.id ? `Short ${runId}` : `Demo test browse class ${runId}` }) });
    for (const [list, demo] of [["demos", teacher], ["demos-class", shared], ["demos-professor", teacher]]) {
      await page.goto(`${base}/browse?list=${list}`);
      const card = demoCard(demo);
      await card.waitFor();
      assert.equal(await card.getByRole("button", { name: "EDIT", exact: true }).count(), 1);
      assert.equal(await card.getByRole("button", { name: "PLAY", exact: true }).count(), 1);
      assert.equal(await card.locator(".library-card-demo-label").count(), 0);
      check(`${list} cards show EDIT and PLAY without a DEMO badge`);
      if (list !== "demos") {
        for (const target of [".library-card-title", "img"]) {
          await card.locator(target).click();
          const popup = page.locator(".demo-playback-popup");
          await popup.waitFor();
          assert.equal(new URL(page.url()).searchParams.get("demo"), demo.shortId);
          await popup.getByRole("button", { name: "EDIT DEMO", exact: true }).waitFor();
          await popup.getByRole("button", { name: "CLOSE", exact: true }).click();
          await popup.waitFor({ state: "detached" });
          assert.equal(new URL(page.url()).searchParams.has("demo"), false);
          check(`${list} ${target} opens the player and updates the URL`);
        }
      }
    }
    const geometry = await page.locator(".library-card.library-card-demo").evaluateAll(cards => cards.map(card => {
      const title = card.querySelector(".library-card-title");
      const note = card.querySelector(".library-card-note");
      const edit = [...card.querySelectorAll("button")].find(button => button.textContent === "EDIT");
      const style = getComputedStyle(edit);
      return { title: title.getBoundingClientRect().height, note: note.getBoundingClientRect().height, font: getComputedStyle(note).fontSize, family: style.fontFamily, color: style.color, border: style.borderTopColor, height: card.getBoundingClientRect().height, image: card.querySelector("img").getBoundingClientRect().height };
    }));
    assert.equal(geometry.length, 2);
    assert.equal(geometry[0].title, geometry[1].title);
    assert.equal(geometry[0].note, geometry[1].note);
    assert.equal(geometry[0].image, geometry[1].image);
    assert.equal(geometry[0].height, geometry[1].height);
    assert.equal(geometry[0].font, "16px");
    assert.equal(geometry[0].family, "monospace");
    assert.equal(geometry[0].color, "rgb(224, 163, 62)");
    assert.equal(geometry[0].border, geometry[0].color);
    check("Demo cards align titles, four-line notes, thumbnails, and card heights with monospace orange EDIT buttons");
    await screenshot("browse-demo-cards");
    await demoCard(teacher).getByRole("button", { name: "PLAY", exact: true }).click();
    await page.locator(".demo-playback-popup").waitFor();
    const permalink = page.url();
    await page.reload();
    await page.locator(".demo-playback-popup").waitFor();
    assert.equal(page.url(), permalink);
    await page.goBack();
    await page.locator(".demo-playback-popup").waitFor({ state: "detached" });
    await page.goForward();
    await page.locator(".demo-playback-popup").waitFor();
    check("Reload, Back, and Forward restore the demo player from its URL");
    await screenshot("browse-demo-popup");
    await page.locator(".demo-playback-popup").getByRole("button", { name: "CLOSE", exact: true }).click();
    await openDemo(teacher);
    await page.locator(".demo-add-sketch-end-button").click();
    const picker = page.frameLocator(".demo-picker iframe");
    await picker.locator('#library-tabs [data-list="my"].active').waitFor();
    check("Add Sketch opens My Shaders");
    await page.keyboard.press("Escape");
  });

  await scenario("validation-permissions-and-delete", async () => {
    const demo = await makeDemo("permissions", [item(uniformSketch.id), item(uniformSketch.id)]);
    await json(`/api/demos/${demo.id}`, "PATCH", { visibility: "professor" });
    const viewer = { username: `demo-${runId}`, password: `Demo-${randomUUID()}` };
    const created = await json("/api/admin/users", "POST", { ...viewer, displayName: `Demo regression ${runId}`, role: "admin", sectionId: null }, 201);
    await trackFixture("users", created.id ?? created.user?.id);
    const viewerApi = await request.newContext({ baseURL: apiBase });
    try {
      await json("/api/auth/login", "POST", viewer, 200, viewerApi);
      await json(`/api/demos/${demo.id}`, "GET", undefined, 200, viewerApi);
      await json(`/api/demos/${demo.id}`, "PATCH", { title: "Must not save" }, 403, viewerApi);
      const { sketch: ownedSketch } = await json("/api/sketches", "POST", { title: `Owned shader ${runId}`, shader: "void main() { fragColor = vec4(1.); }", tweaks: { baseline: {} }, visibility: "professor", isDraft: false }, 201, viewerApi);
      await trackFixture("sketches", ownedSketch.id);
      const sourceDemo = (await json(`/api/demos/${demo.id}`)).demo;
      const frames = [{ id: randomUUID(), time: 0, value: 0, interpolation: "linear" }, { id: randomUUID(), time: 2, value: 1, interpolation: "linear" }];
      sourceDemo.items[0].keyframes = { "Uniforms / u_amount": frames };
      sourceDemo.items.push(item(ownedSketch.id));
      await json(`/api/demos/${demo.id}`, "PATCH", { items: sourceDemo.items });
      const viewerContext = await session(viewer);
      const original = page;
      page = await viewerContext.newPage();
      try {
        await page.goto(`${base}/browse?list=demos-professor`);
        const card = page.locator(".library-card-demo").filter({ hasText: `Demo test permissions ${runId}` });
        await card.getByRole("button", { name: "EDIT", exact: true }).waitFor();
        await card.locator(".library-card-title").click();
        const popup = page.locator(".demo-playback-popup");
        await popup.getByRole("button", { name: "SHOW IN EDITOR", exact: true }).waitFor();
        await popup.getByRole("button", { name: "CLOSE", exact: true }).click();
        check("Non-owned demo cards and popup expose editor actions");
        await openDemo(demo);
        check("Read-only demos keep timeline and uniform panels visible", await page.locator("#demo-panel").isVisible() && await page.locator("#dev-panel").isVisible());
        check("Read-only demos hide settings", !await button("Demo settings").isVisible() && !await page.locator("#code-sketch").isVisible());
        check("Read-only cover offers Save As", await page.locator(".demo-readonly-notice").isVisible());
        await screenshot("readonly-demo-cover");
        const save = page.locator("#demo-save");
        assert.equal(await save.isDisabled(), true);
        assert.equal(await save.getAttribute("title"), "Viewing in Read-Only. Click Save As to make your own version");
        for (const button of await page.locator(".demo-add").all()) assert.equal(await button.isDisabled(), true);
        await page.locator(".demo-clip").first().click();
        await page.locator(".demo-clip").first().focus();
        await page.keyboard.press("Enter");
        await page.keyboard.press("ControlOrMeta+a");
        await page.locator(".demo-keyframe").first().click();
        await page.locator(".demo-keyframe").first().focus();
        await page.keyboard.press("Enter");
        check("Read-only clips and keyframes stay unselected", await page.locator(".demo-readonly-notice").isVisible());
        await page.locator('.demo-keyframe[data-time="2"]').first().click();
        await eventually(time, value => near(value, 2), "Read-only keyframe seek");
        const reminder = page.locator('[data-tweak-key="Uniforms / u_amount"] .demo-keyframe-reminder');
        await reminder.waitFor();
        assert.equal(await reminder.textContent(), "Keyframe");
        assert.equal(await reminder.isDisabled(), true);
        await reminder.hover();
        assert.equal(await reminder.textContent(), "Keyframe");
        await reminder.dispatchEvent("click");
        assert.equal(await reminder.isVisible(), true);
        check("Read-only keyframes seek and show an inert Keyframe indicator");
        const firstMarker = page.locator('.demo-keyframe[data-time="0"]').first();
        await firstMarker.focus();
        await page.keyboard.press("Enter");
        await eventually(time, value => near(value, 0), "Keyboard keyframe seek");
        await page.locator('.demo-keyframe[data-time="2"]').first().click();
        await eventually(time, value => near(value, 2), "Return to keyframe");
        for (let i = 0; i < 4; i++) await page.keyboard.press("Shift+ArrowLeft");
        await eventually(time, value => near(value, 1), "Seek between keyframes");
        await reminder.waitFor({ state: "hidden" });
        await page.locator('[data-tweak-key="Uniforms / u_amount"] .tweak_keyframe').hover();
        assert.equal(await reminder.isVisible(), false);
        check("Keyboard seeks work and hovering between keyframes shows no Add, Set, or Delete popup");
        await page.locator('.demo-keyframe[data-time="2"]').first().click();
        await eventually(time, value => near(value, 2), "Restore keyframe indicator");
        await page.locator('[data-tweak-key="Uniforms / u_amount"] input').first().fill("0.8");
        for (const button of await page.locator(".tweak_keyframe").all()) assert.equal(await button.isDisabled(), true);
        assert.equal(await reminder.textContent(), "Keyframe");
        await page.keyboard.press("ControlOrMeta+s");
        assert.equal(await page.locator(".demo-playback-popup").count(), 0);
        const originalDemo = (await json(`/api/demos/${demo.id}`)).demo;
        assert.deepEqual(originalDemo.items, sourceDemo.items);
        check("Read-only controls cannot change clips or keyframes");
        const saveAs = page.locator(".demo-readonly-notice").getByRole("button", { name: "Save As", exact: true });
        await saveAs.click();
        const confirmation = page.locator("#unsaved-changes-popup");
        await confirmation.waitFor();
        assert.ok((await confirmation.textContent()).includes("1 sketch will be forked to your account. Continue with Save As?"));
        await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
        assert.equal(new URL(page.url()).pathname, `/demo/${demo.shortId}`);
        assert.equal((await json("/api/sketches?list=my", "GET", undefined, 200, viewerApi)).sketches.length, 1);
        check("Cancel leaves the demo open and creates no shader forks");
        const copied = page.waitForResponse(response => response.request().method() === "POST" && new URL(response.url()).pathname.endsWith("/copy"));
        await saveAs.click();
        await confirmation.getByRole("button", { name: "Save As", exact: true }).click();
        const response = await copied;
        assert.equal(response.status(), 201);
        await page.waitForURL(url => url.pathname.startsWith("/demo/") && ![demo.id, demo.shortId].includes(url.pathname.split("/").pop()));
        const { demo: copy } = await json(`/api/demos/${page.url().split("/").pop()}`, "GET", undefined, 200, viewerApi);
        await trackFixture("demos", copy.id);
        assert.equal(copy.owned, true);
        assert.equal(copy.visibility, "private");
        assert.equal(copy.editableBy, "only_me");
        const forkId = copy.items[0].sketchId;
        await trackFixture("sketches", forkId);
        assert.notEqual(forkId, uniformSketch.id);
        const { sketch: fork } = await json(`/api/sketches/${forkId}`, "GET", undefined, 200, viewerApi);
        assert.equal(fork.owned, true);
        assert.equal(fork.visibility, "private");
        assert.equal(fork.sourceSketchId, uniformSketch.id);
        assert.equal(copy.items[0].duration, 4);
        assert.equal(copy.items[1].sketchId, forkId);
        assert.equal(copy.items[2].sketchId, ownedSketch.id);
        assert.deepEqual(copy.items[0].keyframes, sourceDemo.items[0].keyframes);
        check("Save As forks each distinct foreign shader once, reuses owned shaders, and preserves keyframes");
        const before = (await json("/api/sketches?list=my", "GET", undefined, 200, viewerApi)).sketches.map(sketch => sketch.id).sort();
        await json(`/api/demos/${demo.id}/copy`, "POST", { action: "save_as", draft: { ...sourceDemo, defaultDuration: 0 } }, 400, viewerApi);
        const after = (await json("/api/sketches?list=my", "GET", undefined, 200, viewerApi)).sketches.map(sketch => sketch.id).sort();
        assert.deepEqual(after, before);
        check("An invalid Save As cleans up newly forked shaders");
      } finally {
        await page.close();
        page = original;
      }
      await json(`/api/sketches/${uniformSketch.id}`, "PATCH", { visibility: "professor" });
      await json(`/api/demos/${demo.id}`, "PATCH", { editableBy: "everyone" });
      await json(`/api/demos/${demo.id}`, "PATCH", { note: "Permitted edit" }, 200, viewerApi);
      check("Everyone-editable demos accept permitted non-owner edits");
    } finally {
      await viewerApi.dispose();
    }
    const invalidFrames = [
      { id: "bad", time: -1, value: 1, interpolation: "linear" },
      { id: "bad", time: 1, value: {}, interpolation: "linear" },
      { id: "bad", time: 1, value: 1, interpolation: "invalid" },
    ];
    for (const frame of invalidFrames) await json(`/api/demos/${demo.id}`, "PATCH", { items: [{ ...item(uniformSketch.id), keyframes: { "Uniforms / u_amount": [frame] } }] }, 400);
    for (const data of [{ defaultDuration: 0 }, { items: [item(uniformSketch.id, -1)] }, { visibility: "invalid" }]) await json(`/api/demos/${demo.id}`, "PATCH", data, 400);
    check("API rejects invalid keyframes, durations, and permissions");
    const anonymous = await request.newContext({ baseURL: apiBase });
    await json(`/api/demos/${demo.id}`, "GET", undefined, 401, anonymous);
    await anonymous.dispose();
    check("Demo API requires authentication");
    await openDemo(demo);
    await button("Demo settings").click();
    await page.locator("#code-sketch-view").getByRole("button", { name: "Delete demo", exact: true }).click();
    await page.locator("#unsaved-changes-popup").getByRole("button", { name: "Delete demo", exact: true }).click();
    await page.waitForURL("**/browse?list=demos");
    await json(`/api/demos/${demo.id}`);
    assert.ok(!(await json("/api/demos")).demos.some(entry => entry.id === demo.id));
    check("Deleting a demo hides it from Browse while keeping its URL accessible");
    await json(`/api/sketches/${uniformSketch.id}`, "DELETE");
    await json(`/api/sketches/${uniformSketch.id}`);
    assert.ok(!(await json("/api/sketches?list=my")).sketches.some(entry => entry.id === uniformSketch.id));
    assert.ok(!(await json("/api/sketches?list=available")).sketches.some(entry => entry.id === uniformSketch.id));
    await openDemo(demo);
    await button("Restart demo").click();
    await page.locator('[data-tweak-key="Uniforms / u_amount"]').waitFor();
    await button("Play demo").click();
    await page.waitForFunction(() => {
      const canvas = document.querySelector("#canvas");
      const gl = canvas.getContext("webgl2");
      const pixel = new Uint8Array(4);
      gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return pixel[0] > 20;
    });
    await button("Pause demo").click();
    check("Trashed demos still play trashed sketches with animated shader output");
    await page.goto(`${base}/demo/${randomUUID()}`);
    await page.getByRole("alert").filter({ hasText: "Demo not found" }).waitFor();
    check("Missing demo routes show a readable error");
  });

  check("No browser action writes to source sketches", sourceWrites.length === 0);
  check("No uncaught browser errors", errors.length === 0);
} catch (error) {
  failures.push({ scenario: "setup-or-final-checks", error: error.stack });
  console.error(error);
} finally {
  for (const [collection, path] of [[fixtures.demos, "demos"], [fixtures.sketches, "sketches"], [fixtures.users, "admin/users"]]) {
    for (const id of collection) {
      if (!id) { cleanupErrors.push("Fixture ID was missing"); continue; }
      try {
        const response = await api.delete(`/api/${path}/${encodeURIComponent(id)}`);
        if (path === "admin/users" && response.status() === 409) {
          const { error } = await response.json();
          if (["This user owns sketches; delete or transfer them first", "This user owns demos; delete or transfer them first"].includes(error)) continue;
        }
        if (![200, 404].includes(response.status())) cleanupErrors.push(`DELETE ${path}/${id}: ${response.status()}`);
      } catch (error) {
        cleanupErrors.push(error.message);
      }
    }
  }
  await writeFile(`${output}/report.json`, JSON.stringify({ runId, base, apiBase, checks, failures, errors, sourceWrites, cleanupErrors, fixtures: Object.fromEntries(Object.entries(fixtures).map(([name, ids]) => [name, [...ids]])) }, null, 2));
  await Promise.allSettled(contexts.map(context => context.close()));
  await api.dispose();
  await browser.close();
}
if (failures.length || cleanupErrors.length) {
  console.error(`${failures.length} scenarios failed; ${cleanupErrors.length} cleanup errors. See ${output}/report.json`);
  process.exitCode = 1;
} else {
  console.log(`${checks.length} demo regression checks passed. Screenshots and report: ${output}`);
}
