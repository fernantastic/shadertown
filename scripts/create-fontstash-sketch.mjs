import { site } from "./site-config.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const baseUrl = new URL(process.env.BASE_URL ?? "http://127.0.0.1:8790");
if (!["127.0.0.1", "localhost"].includes(baseUrl.hostname)) throw new Error("Use an isolated local Pages server");
const output = "examples/fontstash";
const artifacts = "playwright/fontstash";
await mkdir(output, { recursive: true });
await mkdir(artifacts, { recursive: true });
const fonts = await Promise.all(["InterVariable.woff2", "InterVariable-Italic.woff2"].map(async (name) => (await readFile(`src/shaderlibrary/fonts/${name}`)).toString("base64")));
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
const context = await browser.newContext({ storageState: process.env.STORAGE_STATE ?? "playwright/.auth/local-state.json", viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() !== "error") return;
  const location = message.location().url;
  if (message.text().includes("404") && /\/api\/sketches\/[^/]+\/thumbnail(?:\?|$)/.test(location)) return;
  errors.push(`${message.text()} ${location}`);
});

try {
  await page.goto(`${baseUrl.origin}/browse`, { waitUntil: "networkidle" });
  if (new URL(page.url()).pathname.startsWith("/login")) throw new Error("Run scripts/playwright-auth.mjs with the disposable local account first");
  const atlas = await page.evaluate(async ({ fonts, title }) => {
    for (let face = 0; face < fonts.length; face++) {
      const font = new FontFace(`Atlas${face}`, `url(data:font/woff2;base64,${fonts[face]})`);
      document.fonts.add(await font.load());
    }
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 1152;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    const lines = [
      { text: "FONTSTASH / GL ES2", x: 70, y: 72, size: 20, face: 0 },
      { text: title.toUpperCase(), x: 64, y: 220, size: 120, face: 0 },
      { text: "Type in a shader.", x: 67, y: 338, size: 92, face: 1 },
      { text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ", x: 70, y: 446, size: 33, face: 0 },
      { text: "abcdefghijklmnopqrstuvwxyz", x: 70, y: 500, size: 38, face: 1 },
      { text: "0123456789  !? @#$% &*() [] {}", x: 70, y: 558, size: 31, face: 0 },
      { text: "Two fonts. One atlas. Every letter shaded on the GPU.", x: 70, y: 658, size: 23, face: 0 },
    ];
    for (let face = 0; face < 2; face++) {
      ctx.font = `72px Atlas${face}`;
      for (let code = 32; code <= 126; code++) {
        const index = face * 96 + code - 32;
        const x = index % 16 * 80;
        const y = Math.floor(index / 16) * 96;
        const glyph = String.fromCharCode(code);
        const metrics = ctx.measureText(glyph);
        if (metrics.actualBoundingBoxLeft > 8 || metrics.actualBoundingBoxRight > 72 || metrics.actualBoundingBoxAscent > 76 || metrics.actualBoundingBoxDescent > 20) throw new Error(`Glyph exceeds atlas cell: ${glyph}`);
        ctx.fillText(glyph, x + 8, y + 76);
      }
    }
    for (const line of lines) {
      ctx.font = `72px Atlas${line.face}`;
      line.offsets = Array.from(line.text, (_, index) => ctx.measureText(line.text.slice(0, index + 1)).width - ctx.measureText(line.text[index]).width);
    }
    return { url: canvas.toDataURL("image/png"), lines };
  }, { fonts, title: site.title });
  const number = (value) => Number(value).toFixed(4);
  const lineFunctions = atlas.lines.map((line, index) => `float line${index}(vec2 p) {
    const int glyphs[${line.text.length}] = int[](${Array.from(line.text, (char) => char.charCodeAt(0) - 32 + line.face * 96).join(", ")});
    const float offsets[${line.text.length}] = float[](${line.offsets.map(number).join(", ")});
    vec2 local = (p - vec2(${number(line.x)}, ${number(line.y)})) * ${number(72 / line.size)};
    float scale = min(u_resolution.x / 1200.0, u_resolution.y / 720.0);
    float lod = max(0.0, log2(${number(72 / line.size)} / scale));
    if (local.y < -76.0 || local.y > 20.0) return 0.0;
    float coverage = 0.0;
    for (int i = 0; i < ${line.text.length}; i++) {
        coverage = max(coverage, glyphCoverage(glyphs[i], local - vec2(offsets[i], 0.0), lod));
    }
    return coverage;
}`).join("\n\n");
  const shader = `uniform sampler2D u_font_atlas;

float glyphCoverage(int glyph, vec2 p, float lod) {
    vec2 cell = p + vec2(8.0, 76.0);
    if (cell.x < 0.5 || cell.y < 0.5 || cell.x > 79.5 || cell.y > 95.5) return 0.0;
    vec2 origin = vec2(float(glyph % 16) * 80.0, float(glyph / 16) * 96.0);
    vec2 uv = (origin + cell) / vec2(1280.0, 1152.0);
    return textureLod(u_font_atlas, vec2(uv.x, 1.0 - uv.y), lod).a;
}

${lineFunctions}

void main() {
    float scale = min(u_resolution.x / 1200.0, u_resolution.y / 720.0);
    vec2 p = (vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) - 0.5 * (u_resolution - vec2(1200.0, 720.0) * scale)) / scale;
    vec3 background = vec3(0.025, 0.035, 0.055);
    float grid = max(1.0 - step(0.6, mod(p.x, 40.0)), 1.0 - step(0.6, mod(p.y, 40.0)));
    background += 0.012 * grid;
    float coverage = max(max(line0(p), line1(p)), max(line2(p), line3(p)));
    coverage = max(coverage, max(line4(p), max(line5(p), line6(p))));
    vec3 ink = mix(vec3(0.96, 0.72, 0.43), vec3(0.56, 0.84, 0.98), clamp(p.x / 1100.0, 0.0, 1.0));
    fragColor = vec4(mix(background, ink, coverage), 1.0);
}
`;
  const tweaks = { main: "", baseline: { sketch: { Uniforms: { u_font_atlas: atlas.url } }, aspect: 1200 / 720, downsample: 1, fixedResolution: 1200 }, variations: {} };
  const sketch = { title: "Fontstash — type in a shader", note: "Inspired by https://github.com/suikki/fontstash/tree/gl_es2 . Two baked font faces, printable ASCII, proportional spacing and kerning. Glyph alpha coverage is sampled and colored in the fragment shader. This is a browser-native atlas adaptation, not the C fontstash library. Atlas and metrics are baked; changing fonts or text requires regenerating this example.", shader, tweaks, isDraft: false };
  await writeFile(`${output}/shader.frag`, shader);
  await writeFile(`${output}/sketch.json`, `${JSON.stringify(sketch, null, 2)}\n`);
  await writeFile(`${output}/atlas.png`, Buffer.from(atlas.url.split(",")[1], "base64"));
  const created = await context.request.post(`${baseUrl.origin}/api/sketches`, { data: sketch });
  if (!created.ok()) throw new Error(await created.text());
  const { sketch: saved } = await created.json();
  const url = `${baseUrl.origin}/sketch/${saved.id}`;
  await writeFile(`${artifacts}/result.json`, `${JSON.stringify({ id: saved.id, url }, null, 2)}\n`);
  await page.goto(url, { waitUntil: "networkidle" });
  await page.locator("#canvas").waitFor({ state: "visible" });
  await page.waitForFunction(() => window.__hatchi?.canvas);
  await page.waitForFunction(() => window.__hatchi.canvas.additionalTextures?.get("u_font_atlas")?.url?.startsWith("data:image/png"));
  const verify = async (name) => {
    const result = await page.evaluate(async ({ atlas, name }) => {
      const element = document.querySelector("#canvas");
      const renderer = window.__hatchi.canvas;
      renderer.render();
      const gl = element.getContext("webgl2");
      const pixels = new Uint8Array(element.width * element.height * 4);
      gl.readPixels(0, 0, element.width, element.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const reference = document.createElement("canvas");
      reference.width = element.width;
      reference.height = element.height;
      const ctx = reference.getContext("2d");
      const image = new Image();
      image.src = atlas.url;
      await image.decode();
      const scale = Math.min(element.width / 1200, element.height / 720);
      ctx.translate((element.width - 1200 * scale) / 2, (element.height - 720 * scale) / 2);
      ctx.scale(scale, scale);
      for (const line of atlas.lines) {
        const size = line.size / 72;
        for (let i = 0; i < line.text.length; i++) {
          const glyph = line.text.charCodeAt(i) - 32 + line.face * 96;
          ctx.drawImage(image, glyph % 16 * 80, Math.floor(glyph / 16) * 96, 80, 96, line.x + (line.offsets[i] - 8) * size, line.y - 76 * size, 80 * size, 96 * size);
        }
      }
      const expected = ctx.getImageData(0, 0, element.width, element.height).data;
      let intersection = 0;
      let union = 0;
      let expectedInk = 0;
      let renderedInk = 0;
      for (let y = 0; y < element.height; y++) {
        for (let x = 0; x < element.width; x++) {
          const a = (y * element.width + x) * 4;
          const b = ((element.height - 1 - y) * element.width + x) * 4;
          const wanted = expected[a + 3] > 128;
          const actual = pixels[b + 1] > 100;
          if (wanted) expectedInk++;
          if (actual) renderedInk++;
          if (wanted && actual) intersection++;
          if (wanted || actual) union++;
        }
      }
      return { name, width: element.width, height: element.height, expectedInk, renderedInk, overlap: intersection / union, shaderError: document.querySelector("#debug-error")?.textContent ?? "", glError: gl.getError() };
    }, { atlas, name });
    await page.locator("#canvas").screenshot({ path: `${artifacts}/${name}.png` });
    if (result.expectedInk < 1000 || result.overlap < 0.87 || result.glError || result.shaderError.trim()) throw new Error(`Font rendering mismatch: ${JSON.stringify(result)}`);
    return result;
  };
  const checks = [await verify("desktop")];
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__hatchi?.canvas?.additionalTextures?.get("u_font_atlas")?.url?.startsWith("data:image/png"));
  checks.push(await verify("reloaded"));
  await page.setViewportSize({ width: 800, height: 800 });
  await page.waitForTimeout(500);
  checks.push(await verify("compact"));
  if (errors.length) throw new Error(`Browser errors: ${errors.join("\n")}`);
  await writeFile(`${artifacts}/result.json`, `${JSON.stringify({ id: saved.id, url, checks }, null, 2)}\n`);
  console.log(JSON.stringify({ url, checks }, null, 2));
} finally {
  await browser.close();
}
