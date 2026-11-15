import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const baseUrl = process.env.BASE_URL ?? "http://127.0.0.1:3001";
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch(existsSync(chrome) ? { executablePath: chrome } : {});
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", error => errors.push(error.message));
try {
  await page.goto(`${baseUrl}/audio-library.json`);
  await page.setContent('<link rel="stylesheet" href="/src/page/css/variables.css"><link rel="stylesheet" href="/src/page/css/layout.css"><link rel="stylesheet" href="/src/page/css/components.css">');
  await page.evaluate(async () => {
    const { createAudioSelector } = await import("/src/shaderlibrary/utils/audioSelector.ts");
    const NativeAudio = window.Audio;
    window.audioLibraryPreview = null;
    window.Audio = function (...args) {
      window.audioLibraryPreview = new NativeAudio(...args);
      return window.audioLibraryPreview;
    };
    window.audioLibrarySelections = [];
    for (const [index, options] of [
      { expanded: true },
      { expanded: true, collapsible: false, allowMicrophone: false, inlineSettings: true, hideSummary: true },
      { expanded: true, collapsible: false, allowMicrophone: false, inlineSettings: true, hideSummary: true, defaultSource: "url" },
    ].entries()) {
      let settings = { source: "", bpm: 120, delay: 0, loop: true };
      const selector = createAudioSelector({
        ...options,
        uniformName: `u_audio_library_test_${index}`,
        read: () => settings,
        change: value => { settings = value; window.audioLibrarySelections[index] = value.source; },
      });
      document.body.append(selector.element);
    }
  });
  const pickers = page.locator(".shared-audio-control");
  for (let index = 0; index < 3; index++) {
    const picker = pickers.nth(index);
    await picker.getByRole("button", { name: "Library", exact: true }).click();
    await picker.locator(".audio-library-row").nth(8).waitFor();
    assert.equal(await picker.locator(".audio-library-row").count(), 9);
    assert(await picker.locator(".audio-library").evaluate(element => element.scrollHeight > element.clientHeight));
  }
  const library = await page.evaluate(() => fetch("/audio-library.json").then(response => response.json()));
  const first = pickers.first();
  for (const entry of library.filter(entry => entry.author === "Boycake")) {
    const id = entry.url.split("/d/")[1].split("/")[0];
    const proxy = `${baseUrl}/api/audio-source?id=${id}`;
    const range = await page.request.get(proxy, { headers: { Range: "bytes=1024-2047" } });
    assert.equal(range.status(), 206);
    assert.match(range.headers()["content-range"], /^bytes 1024-2047\//);
    assert.equal((await range.body()).length, 1024);
    const head = await page.request.head(proxy);
    assert.equal(head.status(), 200);
    assert.match(head.headers()["content-type"], /^audio\//);
    const invalidRange = await page.request.get(proxy, { headers: { Range: "bytes=999999999-" } });
    assert.equal(invalidRange.status(), 416);
    await first.getByRole("button", { name: `Play ${entry.name}`, exact: true }).click();
    await page.waitForFunction(() => window.audioLibraryPreview?.currentTime > 0.1 && !window.audioLibraryPreview.paused);
    await page.evaluate(() => { window.audioLibraryPreview.currentTime = 10; });
    await page.waitForFunction(() => window.audioLibraryPreview.currentTime > 10.1 && !window.audioLibraryPreview.seeking);
    await first.getByRole("button", { name: `Pause ${entry.name}`, exact: true }).click();
    assert(await page.evaluate(() => window.audioLibraryPreview.paused));
    const decoded = await page.evaluate(async url => {
      const { AudioReader } = await import("/src/shaderlibrary/utils/audioReader.ts");
      const reader = new AudioReader(url, 48000);
      try {
        await reader.ready;
        const chunks = await reader.chunks(10, 0.1, false);
        return { duration: reader.duration, frames: chunks.reduce((sum, chunk) => sum + chunk.buffer.length, 0), signal: chunks.some(chunk => chunk.buffer.getChannelData(0).some(value => Math.abs(value) > 0.001)) };
      } finally { reader.dispose(); }
    }, entry.url);
    assert(decoded.duration > 10 && decoded.frames > 0 && decoded.signal);
    const row = first.locator(".audio-library-row").filter({ has: page.getByText(entry.name, { exact: true }) });
    await row.getByRole("button", { name: "Select", exact: true }).click();
    assert.equal(await page.evaluate(() => window.audioLibrarySelections[0]), entry.url);
    await first.getByRole("button", { name: "Library", exact: true }).click();
    console.log(`${entry.name}: range, HEAD, invalid range, playback, seeking, pause, decoding, original URL selection passed`);
  }
  assert.equal((await page.request.get(`${baseUrl}/api/audio-source?id=https://example.com`)).status(), 400);
  assert.equal((await page.request.get(`${baseUrl}/api/audio-source`)).status(), 400);
  assert.deepEqual(errors, []);
  console.log("All three Library layouts and Drive audio checks passed without browser errors");
} finally {
  await browser.close();
}
