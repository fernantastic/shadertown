import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chromium } from "playwright";

const exec = promisify(execFile);
const baseUrl = process.env.BASE_URL ?? "http://localhost:5173";
const id = `export-roundtrip-${Date.now()}`;
const tweaks = { baseline: { sketch: { Uniforms: { u_testValue: 0.35 } } } };
const shader = `#include "common.frag"

void main() { fragColor = vec4(0.2, 0.4, 0.8, 1.0); }`;
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 640, height: 335 },
  acceptDownloads: true,
  ...(process.env.STORAGE_STATE ? { storageState: process.env.STORAGE_STATE } : {}),
});
await context.addInitScript(() => { Object.defineProperty(window, "showSaveFilePicker", { value: undefined }); });
const page = await context.newPage();
const temp = await mkdtemp(join(tmpdir(), "shader-export-roundtrip-"));
let server;

try {
  const response = await fetch(`${baseUrl}/api/create-sketch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
  if (!response.ok && response.status !== 409) throw new Error(`create sketch failed: ${response.status}`);
  const save = await fetch(`${baseUrl}/api/save-source`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: `src/projects/restofus/experiments/${id}/shader.frag`, content: shader }) });
  if (!save.ok) throw new Error(`save shader failed: ${save.status}`);
  await page.goto(`${baseUrl}/browse`, { waitUntil: "networkidle" });
  const online = await page.evaluate(async ({ id, shader, tweaks }) => {
    const response = await fetch("/api/sketches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, title: id, shader, tweaks }),
    });
    return { ok: response.ok, status: response.status, body: await response.text() };
  }, { id, shader, tweaks });
  if (!online.ok) throw new Error(`create online sketch failed: ${online.status} ${online.body}`);

  await page.goto(`${baseUrl}/sketch/${id}?kiosk`, { waitUntil: "networkidle" });
  await page.waitForSelector("canvas");
  await page.waitForTimeout(3000);
  await page.addStyleTag({ content: "*{visibility:hidden!important}#canvas{visibility:visible!important}" });
  await page.waitForTimeout(1000);
  await page.locator("#canvas").screenshot({ path: join(temp, "normal.png") });

  const downloadPromise = page.waitForEvent("download");
  await page.goto(`${baseUrl}/browse?list=my`, { waitUntil: "networkidle" });
  await page.waitForSelector("#library-header:not([hidden])");
  await page.getByRole("button", { name: /export all/i }).click();
  await page.getByRole("button", { name: "Initiate Export" }).click();
  const download = await downloadPromise;
  const zipPath = join(temp, "export.zip");
  await download.saveAs(zipPath);
  await exec("powershell", ["-NoProfile", "-Command", `Expand-Archive -Force '${zipPath}' '${temp}\\export'`]);

  server = createServer((request, response) => {
    const file = join(temp, "export", decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    import("node:fs").then(({ createReadStream }) => createReadStream(file).on("error", () => { response.statusCode = 404; response.end(); }).pipe(response));
  }).listen(0);
  const port = server.address().port;
  const exported = await context.newPage();
  await exported.setViewportSize({ width: 640, height: 310 });
  await exported.goto(`http://localhost:${port}/shaders/${id}-${id}/index.html`, { waitUntil: "networkidle" });
  await exported.waitForTimeout(1000);
  await exported.locator("canvas").screenshot({ path: join(temp, "exported.png") });
  const result = await exec("magick", ["compare", "-metric", "AE", join(temp, "normal.png"), join(temp, "exported.png"), "NULL:"]).catch((error) => error);
  const difference = Number((result.stderr || result.stdout).match(/\d+/)?.[0] ?? Infinity);
  if (!Number.isFinite(difference) || difference > 5000) throw new Error(`screenshots differ by ${difference} pixels`);
  console.log(`export roundtrip passed (${difference} differing pixels)`);
} finally {
  server?.close();
  await browser.close();
  await rm(temp, { recursive: true, force: true });
}
