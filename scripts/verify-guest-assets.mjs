import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.BASE_URL ?? "http://127.0.0.1:8799";
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    if (response.status() !== 304 && /^\/(icons\/|api\/assets\/|api\/library$)/.test(path)
      && (!response.ok() || response.headers()["content-type"]?.startsWith("text/html"))) {
      errors.push(`${response.status()} ${path}`);
    }
  });
  await page.goto("/icons");
  await page.locator(".icon-card").first().waitFor();
  const icons = await page.locator(".icon-card span[data-icon]").evaluateAll(nodes =>
    [...new Set(nodes.map(node => getComputedStyle(node).maskImage.match(/^url\("(.+)"\)$/)?.[1]))]);
  assert.ok(icons.length >= 332 && !icons.includes(undefined), "Missing icon mask rules");

  // A missing file can return the SPA's index with HTTP 200. Decode the
  // actual images, including lazy thumbnails below the picker viewport.
  async function checkImages(urls) {
    const failed = await page.evaluate(async urls => {
      const failures = [];
      const queue = [...urls];
      await Promise.all(Array.from({ length: 6 }, async () => {
        while (queue.length) {
          const image = new Image();
          image.src = queue.pop();
          try { await image.decode(); } catch { failures.push(image.src); }
        }
      }));
      return failures;
    }, urls);
    assert.deepEqual(failed, []);
  }
  await checkImages(icons);
  console.log(`Decoded ${icons.length} icon masks`);

  await page.goto("/");
  const catalog = page.waitForResponse(response => new URL(response.url()).pathname === "/api/library");
  await page.locator("#browse-new").click();
  const { textures, packs } = await (await catalog).json();
  assert.ok(textures.length && packs.length, "Empty texture library");
  await page.locator('.monaco-editor [role="textbox"]').first().focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText("uniform sampler2D u_tex0;\nvoid main() { fragColor = texture(u_tex0, gl_FragCoord.xy / u_resolution); }");
  await page.locator(".texture_preview .ui_button").first().click();
  const images = page.locator(".texture_library img[data-texture-key]");
  await images.first().waitFor({ state: "attached" });
  const entries = await images.evaluateAll(nodes => nodes.map(node => [node.dataset.textureKey, node.src]));
  const byKey = new Map(entries);
  for (const texture of textures) {
    const preview = byKey.get(texture.key);
    assert.ok(preview, `Missing ${texture.key}`);
    assert.equal(new URL(preview).origin, new URL(baseURL).origin);
    if (texture.size > 2_000_000 && !texture.variants.preview) {
      assert.notEqual(preview, new URL(texture.previewUrl, baseURL).href, `Oversized preview for ${texture.key}`);
    }
  }
  const sample = textures.find(texture => texture.storage === "managed" && texture.format === "png" && texture.variants["2048"]);
  assert.ok(sample, "Missing full-resolution managed PNG");
  const choice = page.locator(`img[data-texture-key="${sample.key}"]`);
  await choice.scrollIntoViewIfNeeded();
  await choice.evaluate(image => image.decode());
  const [full] = await Promise.all([
    page.waitForResponse(response => Object.entries(sample.variants).some(([size, path]) =>
      size !== "preview" && response.url() === new URL(path, baseURL).href)),
    choice.click(),
  ]);
  assert.equal(full.headers()["content-type"], "image/png");
  assert.equal(await full.finished(), null);
  await page.locator("#code-save-sketch").click();
  await page.waitForURL(/\/sketch\//);
  await page.locator('#code-save-sketch[title="No changes to save"]').waitFor();
  await page.reload();
  await page.locator(`[data-texture-selector-uniform="u_tex0"][alt="${sample.key}"]`).waitFor();
  await page.waitForFunction(() => {
    const gl = document.querySelector("#canvas")?.getContext("webgl2");
    if (!gl) return false;
    const pixels = new Uint8Array(16 * 4);
    gl.readPixels(gl.drawingBufferWidth / 2, gl.drawingBufferHeight / 2, 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    // The fallback texture is solid yellow. Noise should have multiple distinct values.
    return new Set(pixels.filter((_, i) => i % 4 === 0)).size > 2;
  });
  console.log(`Selected and restored ${sample.key} after reload`);
  await checkImages([...byKey.values()]);
  console.log(`Decoded ${byKey.size} picker previews from ${packs.length} packs`);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
