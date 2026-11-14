import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const browser = await chromium.launch({ executablePath, headless: process.env.HEADED !== "1", ignoreDefaultArgs: ["--hide-scrollbars"] });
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
  const response = await client.fetch(path, { method, data });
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
  await page.locator(".demo-assign").waitFor();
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
    check("Expanded track shows one row for each animated uniform", await page.locator(".demo-keyframe-label:not(.demo-fade-label)").count() === 3);
    check("Diamonds are below the sketch clip", await page.locator(".demo-keyframe").first().evaluate(marker => marker.getBoundingClientRect().top >= document.querySelector(".demo-clip-box").getBoundingClientRect().bottom));
    check("Uniform rows stay expanded", await page.locator(".demo-keyframe-label:not(.demo-fade-label)").count() === 3);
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
    check("Keyframe rows are always expanded and Track 1 is a label", await page.locator(".demo-keyframe-label:not(.demo-fade-label)").count() === 1 && await button("Track 1").count() === 0);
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
    check("Panel resize persists without changing clip height", await page.locator("#demo-panel").evaluate(element => element.clientHeight) === height && Number((await measure()).clipHeight) === 108);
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
    const metadataControls = await sidebar.locator("select").all();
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

  await scenario("validation-permissions-and-delete", async () => {
    const demo = await makeDemo("permissions", [item(uniformSketch.id)]);
    const viewer = { username: `demo-${runId}`, password: `Demo-${randomUUID()}` };
    const created = await json("/api/admin/users", "POST", { ...viewer, displayName: `Demo regression ${runId}`, role: "admin", sectionId: null }, 201);
    await trackFixture("users", created.id ?? created.user?.id);
    const viewerApi = await request.newContext({ baseURL: apiBase });
    try {
      await json("/api/auth/login", "POST", viewer, 200, viewerApi);
      await json(`/api/demos/${demo.id}`, "GET", undefined, 200, viewerApi);
      await json(`/api/demos/${demo.id}`, "PATCH", { title: "Must not save" }, 403, viewerApi);
      const viewerContext = await session(viewer);
      const original = page;
      page = await viewerContext.newPage();
      try {
        await openDemo(demo);
        check("Read-only viewers cannot add sketches or save", await button("+ Add sketch").count() === 0 && !await page.locator("#demo-save").isVisible());
        await seek(2);
        await page.getByLabel("u_amount", { exact: true }).fill("0.8");
        await expectValue("u_amount", 0);
        check("Read-only uniform changes do not create keyframes", !(await json(`/api/demos/${demo.id}`)).demo.items[0].keyframes);
      } finally {
        await page.close();
        page = original;
      }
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
    page.once("dialog", dialog => dialog.accept());
    await page.locator("#code-sketch-view").getByRole("button", { name: "Delete demo", exact: true }).click();
    await page.waitForURL("**/browse?list=demos");
    await json(`/api/demos/${demo.id}`, "GET", undefined, 404);
    check("Deleting a demo removes it and returns to Browse");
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
