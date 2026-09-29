import { chromium } from "playwright";

const baseUrl = "http://localhost:3001";
const shader = `void main() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    float pulse = (1.0 - step(0.08, u_time)) * smoothstep(0.08, 0.0, length(uv - 0.5));
    fragColor = vec4(pulse, 0.0, 0.0, 1.0);
    #ifdef USE_SECOND_PASS
    fragData = vec4(0.0);
    #endif
}

#ifdef USE_SECOND_PASS
void main_pass_two() {
    vec2 uv = gl_FragCoord.xy / u_resolution;
    #ifdef USE_FRAME_FEEDBACK
    vec3 color = texture(u_previous_frame, uv).rgb * 0.995 + texture(u_pass_1, uv).rgb;
    #else
    vec3 color = vec3(0.0, 0.0, 1.0);
    #endif
    fragColor = vec4(color, 1.0);
}
#endif`;
const tweaks = { main: "", baseline: { twoPass: true, frameFeedback: true }, variations: {} };
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ storageState: "playwright/.auth/state.json", viewport: { width: 1000, height: 700 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => {
  if (message.type() === "error" && !message.text().includes("Async recompile FAILED") && !message.text().includes("Second-pass compile FAILED") && !message.text().includes("404")) errors.push(message.text());
});
let id = "";
try {
  await page.goto(`${baseUrl}/browse`, { waitUntil: "networkidle" });
  const created = await page.evaluate(async ({ shader, tweaks }) => {
    const response = await fetch("/api/sketches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "E2E Frame Feedback", shader, tweaks, isDraft: false }),
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()).sketch;
  }, { shader, tweaks });
  id = created.id;
  await page.goto(`${baseUrl}/sketch/${id}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  const active = await page.evaluate(() => ({
    secondPass: window.__hatchi.canvas.hasSecondPass,
    feedback: window.__hatchi.canvas.frameFeedback,
    passes: window.__hatchi.canvas.getPasses().map((pass) => pass.key),
  }));
  if (!active.secondPass || !active.feedback || active.passes.join(",") !== "main,mainData,second") throw new Error(`Unexpected active mode ${JSON.stringify(active)}`);
  const readCenter = () => page.evaluate(() => {
    const canvas = document.querySelector("#canvas");
    const gl = canvas.getContext("webgl2");
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  });
  const feedbackPixel = await readCenter();
  if (feedbackPixel[0] < 20 || feedbackPixel[2] > 10) throw new Error(`Feedback did not retain the pulse: ${feedbackPixel}`);
  const captureResetPixel = await page.evaluate(() => {
    const canvas = window.__hatchi.canvas;
    canvas.resetFrameFeedback();
    canvas.time = 1;
    canvas.render();
    const element = document.querySelector("#canvas");
    const gl = element.getContext("webgl2");
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(element.width / 2), Math.floor(element.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  });
  if (captureResetPixel[0] > 5 || captureResetPixel[1] > 5 || captureResetPixel[2] > 5) throw new Error(`Capture reset retained feedback history: ${captureResetPixel}`);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(700);
  await page.locator("#code-sketch").click();
  await page.locator("#code-sketch-view details").evaluate((details) => { details.open = true; });
  await page.locator("#code-frame-feedback-enabled").uncheck();
  await page.waitForTimeout(500);
  const disabled = await page.evaluate(() => ({ secondPass: window.__hatchi.canvas.hasSecondPass, feedback: window.__hatchi.canvas.frameFeedback }));
  const disabledPixel = await readCenter();
  if (!disabled.secondPass || disabled.feedback || disabledPixel[2] < 200) throw new Error(`Feedback toggle did not recompile: ${JSON.stringify({ disabled, disabledPixel })}`);
  await page.locator("#code-frame-feedback-enabled").check();
  await page.waitForTimeout(400);
  await page.evaluate((source) => window.__hatchi.canvas.loadShader(source.replace("fragColor = vec4(color, 1.0);", "fragColor = vec4(color, 1.0)")), shader);
  await page.waitForTimeout(300);
  if (!await page.evaluate(() => window.__hatchi.canvas.hasSecondPass)) throw new Error("Second-pass mode was lost after a compile error");
  await page.evaluate((source) => window.__hatchi.canvas.loadShader(source), shader);
  await page.waitForTimeout(500);
  const recovered = await page.evaluate(() => ({ secondPass: window.__hatchi.canvas.hasSecondPass, feedback: window.__hatchi.canvas.frameFeedback, error: document.querySelector("#debug-error")?.textContent ?? "" }));
  if (!recovered.secondPass || !recovered.feedback) throw new Error(`Second pass did not recover: ${JSON.stringify(recovered)}`);
  const resetPixel = await page.evaluate(async (source) => {
    const canvas = window.__hatchi.canvas;
    canvas.time = 0;
    canvas.render();
    canvas.render();
    const black = source.replace("float pulse = (1.0 - step(0.08, u_time)) * smoothstep(0.08, 0.0, length(uv - 0.5));", "float pulse = 0.0;");
    await new Promise((resolve, reject) => canvas.startShaderRecompile(black, resolve, reject));
    canvas.time = 1;
    canvas.render();
    const element = document.querySelector("#canvas");
    const gl = element.getContext("webgl2");
    const pixel = new Uint8Array(4);
    gl.readPixels(Math.floor(element.width / 2), Math.floor(element.height / 2), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return [...pixel];
  }, shader);
  if (resetPixel[0] > 5 || resetPixel[1] > 5 || resetPixel[2] > 5) throw new Error(`Recompile retained feedback history: ${resetPixel}`);
  if (errors.length) throw new Error(`Unexpected browser errors: ${errors.join("\n")}`);
  console.log(JSON.stringify({ id, active, feedbackPixel, captureResetPixel, disabled, disabledPixel, recovered, resetPixel }, null, 2));
} finally {
  if (id) {
    await page.evaluate(async (sketchId) => {
      await fetch(`/api/sketches/${encodeURIComponent(sketchId)}`, { method: "DELETE" });
    }, id).catch(() => {});
  }
  await browser.close();
}
