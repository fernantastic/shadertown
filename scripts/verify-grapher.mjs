import { createHash } from "node:crypto";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:3002";
const username = process.env.TEST_USERNAME;
const password = process.env.TEST_PASSWORD;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

const hash = async (locator) => createHash("sha256").update(await locator.screenshot()).digest("hex");
const graphPixels = async (locator) => locator.evaluate(async (element) => {
  const image = new Image();
  image.src = element.toDataURL();
  await image.decode();
  const copy = document.createElement("canvas");
  copy.width = element.width;
  copy.height = element.height;
  const context = copy.getContext("2d");
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, copy.width, copy.height).data;
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const high = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]);
    const low = Math.min(pixels[index], pixels[index + 1], pixels[index + 2]);
    if (high - low > 20) count++;
  }
  return count;
});
const expect = (condition, message) => {
  if (!condition) throw new Error(message);
};
const setSource = (source) => page.evaluate((value) => window.graphPanel.setSource(value), source);
const setup = async () => {
  await page.goto(`${baseUrl}/src/page/edit.html`, { waitUntil: "networkidle" });
  await page.addStyleTag({ url: `${baseUrl}/src/page/css/style.css` });
  await page.addStyleTag({ content: ".gui_root :not(.html *), .gui_root :not(.html *)::before, .gui_root :not(.html *)::after { display: block; }" });
  await page.evaluate(async () => {
    const panel = document.querySelector("#dev-panel");
    panel.classList.add("gui_root");
    panel.classList.add("visible");
    panel.style.width = "360px";
    panel.style.height = "900px";
    panel.style.position = "relative";
    const { GraphPanel } = await import("/src/shaderlibrary/editor/GraphPanel.ts");
    window.graphPanel = new GraphPanel(document.querySelector("#function-graph"));
  });
  await page.locator("#function-graph .function-graph-canvas").waitFor({ state: "visible" });
};

try {
  await setup();
  const graph = page.locator("#function-graph");
  const canvas = graph.locator(".function-graph-canvas");
  const labelsCanvas = graph.locator(".function-graph-labels");
  const graphStatus = graph.locator(".function-graph-status");
  const controls = graph.locator(".function-graph-controls");
  expect(await canvas.evaluate((element) => !!element.getContext("webgl2")), "graph WebGL 2 context was unavailable");
  expect(await controls.evaluate((element) => getComputedStyle(element).display === "flex"), "GUI panel styles overrode the graph controls row layout");
  const controlButtonTops = await controls.locator("button").evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().top)));
  expect(new Set(controlButtonTops).size === 1, `graph controls did not stay in one row: ${JSON.stringify(controlButtonTops)}`);
  expect(await labelsCanvas.evaluate((element) => getComputedStyle(element).pointerEvents === "none"), "label overlay intercepted pointer input");
  const initialBox = await canvas.boundingBox();
  expect(initialBox && Math.abs(initialBox.width - initialBox.height) < 1, "graph was not square");
  const labelCoverage = await labelsCanvas.evaluate((element) => {
    const context = element.getContext("2d");
    const data = context.getImageData(0, 0, element.width, element.height).data;
    const inset = Math.round(28 * (window.devicePixelRatio || 1));
    const coverage = { top: 0, right: 0, bottom: 0, left: 0, plot: 0 };
    for (let y = 0; y < element.height; y++) {
      for (let x = 0; x < element.width; x++) {
        if (!data[(y * element.width + x) * 4 + 3]) continue;
        if (y < inset) coverage.top++;
        else if (y >= element.height - inset) coverage.bottom++;
        else if (x < inset) coverage.left++;
        else if (x >= element.width - inset) coverage.right++;
        else coverage.plot++;
      }
    }
    return coverage;
  });
  expect(labelCoverage.top > 0 && labelCoverage.bottom > 0 && labelCoverage.left > 0, `edge and axis labels were not drawn in their margins: ${JSON.stringify(labelCoverage)}`);
  expect(labelCoverage.plot > 0, "unit labels were not drawn over the graph axes");
  const pointerTarget = await canvas.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === element;
  });
  expect(pointerTarget, "label overlay blocked graph pointer input");
  const empty = await hash(canvas);

  await setSource("float graph(float x) { return x; }");
  await page.waitForTimeout(100);
  expect(await hash(canvas) === empty, "an unmarked function produced a graph");
  await setSource("//graph\nvec2 graph(float x) { return vec2(x); }");
  await page.waitForTimeout(100);
  expect(await hash(canvas) === empty, "an invalid return type produced a graph");
  expect(await graphStatus.isVisible(), "an invalid graphed function did not show an error");
  await setSource("//graph\nfloat graph(vec2 x) { return x.x; }");
  await page.waitForTimeout(100);
  expect(await hash(canvas) === empty, "an invalid first parameter produced a graph");

  await setSource(`void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    //graph uv.y * PI
    fragColor = vec4(uv, 0.0, 1.0);
  }`);
  await page.waitForTimeout(100);
  const inlineGraph = await hash(canvas);
  expect(inlineGraph !== empty, "a valid inline graph expression was not graphed");
  expect(await graphPixels(canvas) > 0, "a valid inline graph expression drew no graph pixels");
  expect(await graphStatus.isHidden(), "a valid inline graph expression showed an error");
  const fallbackAxes = await page.evaluate(async () => {
    const { graphFunction } = await import("/src/shaderlibrary/editor/GraphPanel.ts");
    return graphFunction("void main() {\n//graph sin(x) + y\n}")?.source ?? "";
  });
  expect(fallbackAxes.includes("float x = graphX;"), "inline x was not mapped to the graph x coordinate");
  expect(fallbackAxes.includes("float y = graphPosition.y;"), "inline y was not mapped to the graph y coordinate");
  await setSource(`void main() {
    //graph sin(x)
    fragColor = vec4(1.0);
  }`);
  await page.waitForTimeout(100);
  expect(await graphPixels(canvas) > 0 && await graphStatus.isHidden(), "//graph sin(x) did not produce a valid graph");
  await setSource(`void main() {
    //graph sin(y)
    fragColor = vec4(1.0);
  }`);
  await page.waitForTimeout(100);
  expect(await graphStatus.isHidden(), "//graph sin(y) did not compile as a valid graph");
  await graph.locator("[data-graph-preset='negative-one-one']").click();
  await page.waitForTimeout(100);
  expect(await graphPixels(canvas) > 0, "//graph sin(y) did not use the graph y coordinate");
  await graph.locator("[data-graph-preset='zero-one']").click();
  const localAxes = await page.evaluate(async () => {
    const { graphFunction } = await import("/src/shaderlibrary/editor/GraphPanel.ts");
    return graphFunction("void main() {\nfloat x = 0.4, y = 0.6;\n//graph sin(x) + y\n}")?.source ?? "";
  });
  expect(!localAxes.includes("float x = graphX;"), "a local float x did not override the graph x coordinate");
  expect(!localAxes.includes("float y = graphPosition.y;"), "a local float y did not override the graph y coordinate");
  await setSource(`void main() {
    float x = 0.4;
    float y = 0.6;
    //graph sin(x) + y
    fragColor = vec4(1.0);
  }`);
  await page.waitForTimeout(100);
  expect(await graphPixels(canvas) > 0 && await graphStatus.isHidden(), "local float x and y overrides did not produce a valid graph");
  await setSource("//graph\nfloat graph(float x) { return sin(x * PI) * saturate(abs(x)); }");
  await page.waitForTimeout(100);
  expect(await graphPixels(canvas) > 0, "common.frag constants and helpers were unavailable to a graphed function");
  expect(await graphStatus.isHidden(), "common.frag produced an error in a graphed function");
  await setSource(`//graph
float rising(float x) { return x; }

//graph
float falling(float x) { return 1.0 - x; }`);
  await page.waitForTimeout(100);
  const layeredFunctions = await hash(canvas);
  expect(layeredFunctions !== inlineGraph, "multiple graphed functions were not layered");
  expect(await graphPixels(canvas) > 0, "multiple graphed functions drew no colored layers");
  expect(await graphStatus.isHidden(), "multiple valid graphed functions showed an error");
  await setSource(`//graph
float falling(float x) { return 1.0 - x; }

//graph
float rising(float x) { return x; }`);
  await page.waitForTimeout(100);
  const reorderedLayers = await hash(canvas);
  expect(reorderedLayers !== layeredFunctions, "reordering graph instructions did not move the queue-position colors with their instructions");
  await setSource(`//graph
float rising(float x) { return x; }

//graph
float falling(float x) { return 1.0 - x; }`);
  await page.waitForTimeout(100);
  expect(await hash(canvas) === layeredFunctions, "graph queue colors changed after restoring the original instruction order");
  await setSource(`void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    //graph uv.x
    float wave = sin(uv.x * PI);
    //graph wave
    fragColor = vec4(uv, wave, 1.0);
  }`);
  await page.waitForTimeout(100);
  const layeredInline = await hash(canvas);
  expect(layeredInline !== inlineGraph && layeredInline !== layeredFunctions, "multiple inline expressions were not layered independently");
  expect(await graphStatus.isHidden(), "multiple valid inline expressions showed an error");
  await setSource(`void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    //graph missingValue.y
    fragColor = vec4(uv, 0.0, 1.0);
  }`);
  await page.waitForTimeout(100);
  expect(await graphPixels(canvas) === 0, "an invalid inline graph expression produced a graph");
  expect(await graphStatus.isVisible(), "an invalid inline graph expression did not show an error");
  expect((await graphStatus.textContent()).includes("missingValue"), "inline graph error did not identify the missing value");

  await setSource("// graph\nfloat graph(float x) { return x; }");
  await page.waitForTimeout(100);
  const linear = await hash(canvas);
  expect(linear !== empty, "a valid marked function was not graphed");
  expect(await graphStatus.isHidden(), "a valid graphed function did not clear the previous error");
  await setSource("//graph\nfloat graph(float x) { if (x > 0.5) { return x * x; } return x; }");
  await page.waitForTimeout(100);
  const nested = await hash(canvas);
  expect(nested !== linear, "nested braces were not parsed correctly");
  await setSource("//graph\nfloat graph(float x, float offset, vec2 unused) { return x * x + offset + unused.x; }");
  await page.waitForTimeout(100);
  const squared = await hash(canvas);
  expect(squared !== empty && squared !== linear, "extra supported parameters were not initialized and graphed");
  await setSource("//graph\nfloat graph(float x, sampler2D textureValue) { return x; }");
  await page.waitForTimeout(100);
  expect(await hash(canvas) === empty, "an unsupported extra parameter produced a graph");

  await setSource("//graph\nfloat graph(float x) { return x * x; }");
  await page.waitForTimeout(100);
  const presetBaseline = await hash(canvas);
  if (process.env.GRAPH_SCREENSHOT) await graph.screenshot({ path: process.env.GRAPH_SCREENSHOT });
  await graph.locator("[data-graph-preset='negative-one-one']").click();
  await page.waitForTimeout(100);
  const negativePreset = await hash(canvas);
  expect(negativePreset !== presetBaseline, "negative-one-to-one preset did not change the graph");
  await graph.locator("[data-graph-preset='zero-one']").click();
  await page.waitForTimeout(100);
  expect(await hash(canvas) === presetBaseline, "zero-to-one preset did not restore the graph range");

  const beforePan = await hash(canvas);
  const box = await canvas.boundingBox();
  expect(!!box, "graph canvas had no layout box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 20);
  await page.mouse.up();
  await page.waitForTimeout(100);
  expect(await hash(canvas) !== beforePan, "dragging did not pan the graph");
  const limitsBeforeWheel = await page.evaluate(() => ({ ...window.graphPanel.limits }));
  await canvas.hover();
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(100);
  const limitsAfterWheel = await page.evaluate(() => ({ ...window.graphPanel.limits }));
  expect(JSON.stringify(limitsAfterWheel) === JSON.stringify(limitsBeforeWheel), "mouse wheel changed the graph range while zoom was disabled");

  const collapse = graph.locator("[data-graph-collapse]");
  await collapse.click();
  expect(await canvas.isHidden(), "collapse did not hide the canvas");
  const collapsedBox = await graph.boundingBox();
  expect(collapsedBox && collapsedBox.height < 60, "collapsed graph was taller than one control row");
  expect(await collapse.getAttribute("aria-expanded") === "false", "collapse accessibility state was incorrect");

  await page.reload();
  await page.addStyleTag({ url: `${baseUrl}/src/page/css/style.css` });
  await page.addStyleTag({ content: ".gui_root :not(.html *), .gui_root :not(.html *)::before, .gui_root :not(.html *)::after { display: block; }" });
  await page.evaluate(async () => {
    const panel = document.querySelector("#dev-panel");
    panel.classList.add("gui_root");
    panel.classList.add("visible");
    panel.style.width = "360px";
    panel.style.height = "900px";
    const { GraphPanel } = await import("/src/shaderlibrary/editor/GraphPanel.ts");
    window.graphPanel = new GraphPanel(document.querySelector("#function-graph"));
  });
  expect(await page.locator("#function-graph .function-graph-canvas").isHidden(), "collapsed state did not persist after reload");
  await page.locator("#function-graph [data-graph-collapse]").click();
  await page.locator("#function-graph .function-graph-canvas").waitFor({ state: "visible" });

  await page.evaluate(() => {
    document.documentElement.style.setProperty("--sidebar-width", "240px");
    document.querySelector("#dev-panel").style.width = "";
  });
  await page.waitForTimeout(150);
  const resizedBox = await page.locator("#function-graph .function-graph-canvas").boundingBox();
  expect(resizedBox && Math.abs(resizedBox.width - resizedBox.height) < 1, "graph stopped being square after panel resizing");
  expect(resizedBox.width < initialBox.width, "graph did not adapt to the panel width");
  expect(errors.length === 0, `uncaught browser errors: ${errors.join(" | ")}`);

  if (username && password) {
    await page.goto(`${baseUrl}/login?return=%2F`, { waitUntil: "networkidle" });
    await page.locator("#account-username").fill(username);
    await page.locator("#account-password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/login"));
    await page.goto(`${baseUrl}/new-shader`);
    await page.locator(".monaco-editor").waitFor({ state: "visible", timeout: 20_000 });
    const editorButton = page.locator("#code-editor-button");
    if (await editorButton.isVisible()) await editorButton.click();
    const editor = page.locator('.monaco-editor [role="textbox"][aria-label="Editor content"]').first();
    const integratedCanvas = page.locator("#function-graph .function-graph-canvas");
    const integratedEmpty = await hash(integratedCanvas);
    await editor.focus();
    await page.keyboard.press("ControlOrMeta+Home");
    await page.keyboard.insertText("//graph\nfloat graph(float x) { return x; }\n");
    await page.waitForTimeout(500);
    expect(await hash(integratedCanvas) !== integratedEmpty, "Monaco source changes did not reach the integrated graph panel");
    await page.keyboard.press("ControlOrMeta+Z");
    await page.waitForTimeout(500);
    expect(errors.length === 0, `uncaught integrated editor errors: ${errors.join(" | ")}`);
  }
  console.log("grapher passed label geometry, pointer routing, empty states, parsing, live source updates, presets, pan, disabled wheel zoom, collapse persistence, accessibility, and responsive layout checks");
} finally {
  await context.close();
  await browser.close();
}
