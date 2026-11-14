import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { chromium, firefox, webkit, request } from "playwright";

const base = new URL(process.env.BASE_URL ?? "http://127.0.0.1:3002").origin;
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(new URL(base).hostname));
const output = process.env.DEMO_WAVEFORM_OUTPUT ?? "playwright/.auth/demo-waveforms";
await mkdir(output, { recursive: true });
const credentials = JSON.parse((await readFile(process.env.TEST_CREDENTIALS ?? "playwright/.auth/demo-local-user.json", "utf8")).replace(/^\uFEFF/, ""));
const admin = await request.newContext({ baseURL: base });
const demos = [], checks = [], failures = [], errors = [], cleanupErrors = [], unsupported = [];
async function json(path, method = "GET", data, status = 200) {
  const response = await admin.fetch(path, { method, data });
  const body = await response.json(); assert.equal(response.status(), status, JSON.stringify(body)); return body;
}
await json("/api/auth/login", "POST", credentials);
const check = (name, value = true) => { assert.ok(value, name); checks.push(name); console.log(`PASS ${name}`); };
function wav(seconds, stereo = false) {
  const rate = 8000, channels = stereo ? 2 : 1, frames = seconds * rate;
  const body = Buffer.alloc(44 + frames * channels * 2);
  body.write("RIFF"); body.writeUInt32LE(body.length - 8, 4); body.write("WAVEfmt ", 8); body.writeUInt32LE(16, 16); body.writeUInt16LE(1, 20); body.writeUInt16LE(channels, 22); body.writeUInt32LE(rate, 24); body.writeUInt32LE(rate * channels * 2, 28); body.writeUInt16LE(channels * 2, 32); body.writeUInt16LE(16, 34); body.write("data", 36); body.writeUInt32LE(body.length - 44, 40);
  for (let frame = 0; frame < frames; frame++) for (let channel = 0; channel < channels; channel++) {
    const amplitude = frame < frames / 2 ? 0.2 : 0.8;
    body.writeInt16LE(Math.round(32767 * amplitude * Math.sin(frame * Math.PI / 8) * (channel ? -1 : 1)), 44 + (frame * channels + channel) * 2);
  }
  return body;
}
const samples = { stereo: wav(2, true), mono: wav(4), short: wav(0.5), slow: wav(180, true) };
try {
  for (const engine of (process.env.DEMO_TEST_BROWSERS ?? "chromium,firefox,webkit").split(",")) {
    const browser = await ({ chromium, firefox, webkit })[engine].launch();
    const context = await browser.newContext({ baseURL: base, storageState: await admin.storageState(), viewport: { width: 1440, height: 1000 } });
    let releaseSlow = () => {}, analysisRequests = 0;
    const slowGate = new Promise(resolve => { releaseSlow = resolve; });
    try {
      await context.addInitScript(() => {
        localStorage.setItem("demo_panel_height", "440");
        window.waveformDecodes = 0;
        window.waveformMicrophones = 0;
        window.waveformTicks = 0;
        setInterval(() => window.waveformTicks++, 10);
        window.waveformMedia = [];
        if (window.AudioContext) {
          const decode = AudioContext.prototype.decodeAudioData;
          AudioContext.prototype.decodeAudioData = function (...args) { window.waveformDecodes++; return decode.apply(this, args); };
        }
        const NativeAudio = window.Audio;
        window.Audio = function (...args) { const media = new NativeAudio(...args); window.waveformMedia.push(media); return media; };
        window.Audio.prototype = NativeAudio.prototype;
        if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { window.waveformMicrophones++; throw new Error("Microphone should not be requested"); };
      });
      await context.route("**/waveform-test-*.wav", async route => {
        const name = new URL(route.request().url()).pathname.match(/waveform-test-(\w+)\.wav/)[1];
        if (route.request().resourceType() === "fetch") {
          analysisRequests++;
          if (name === "slow") await slowGate;
        }
        if (name === "missing") return route.fulfill({ status: 404, body: "Missing" }).catch(() => {});
        const data = samples[name];
        const range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
        const start = range ? Number(range[1]) : 0, end = range?.[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
        await route.fulfill({ status: range ? 206 : 200, contentType: "audio/wav", headers: { "Accept-Ranges": "bytes", ...(range ? { "Content-Range": `bytes ${start}-${end}/${data.length}` } : {}) }, body: data.subarray(start, end + 1) }).catch(() => {});
      });
      const page = await context.newPage();
      page.on("pageerror", error => errors.push({ engine, error: error.stack || error.message }));
      page.on("dialog", dialog => dialog.accept());
      const audio = (name, loop) => ({ source: `${base}/waveform-test-${name}.wav`, loop, volume: 0.5, bpm: 120, bpm_samples_delay: 0 });
      const { demo } = await json("/api/demos", "POST", { title: `Waveform ${engine} ${randomUUID().slice(0, 8)}` }, 201); demos.push(demo.id);
      const baseline = (await json(`/api/demos/${demo.id}`, "PATCH", { items: [{ id: randomUUID(), sketchId: null, duration: 12 }], audio: audio("stereo", true), extraAudio: [audio("mono", false), null], fadeInDuration: 0, fadeOutDuration: 0 })).demo;
      const ready = async () => { await page.locator(".demo-status").filter({ hasText: "Buffered" }).waitFor(); await page.locator("#loading-overlay").waitFor({ state: "hidden" }); };
      await page.goto(`/demo/${demo.shortId}`); await ready();
      const path = index => page.locator(`.demo-audio-row[data-audio-index="${index}"] .demo-audio-waveform`);
      if (!await page.evaluate(() => !!window.AudioContext)) {
        unsupported.push({ engine, reason: "This browser runtime has no Web Audio API" });
        check(`${engine}: unsupported audio decoding leaves empty tracks without crashing`, await page.locator(".demo-audio-waveform").count() === 3 && !await path(0).getAttribute("d"));
        await page.getByRole("button", { name: "Play demo", exact: true }).click();
        await page.waitForFunction(() => parseFloat(document.querySelector("#demo-panel .tl-time").textContent) > 0.1);
        await page.getByRole("button", { name: "Pause demo", exact: true }).click();
        check(`${engine}: demo playback remains usable without Web Audio`, await page.locator("#demo-save").isDisabled());
        await page.screenshot({ path: `${output}/${engine}-unsupported.png` });
        continue;
      }
      await page.waitForFunction(() => [0, 1].every(index => document.querySelector(`.demo-audio-row[data-audio-index="${index}"] path`)?.getAttribute("d")?.length));
      check(`${engine}: all three default tracks draw one waveform each for file sources`, await page.locator(".demo-audio-waveform").count() === 3 && !await path(2).getAttribute("d"));
      const shape = await path(0).evaluate(element => ({ bars: [...element.getAttribute("d").matchAll(/v([\d.]+)/g)].map(match => Number(match[1])), height: Number(element.parentElement.querySelector("rect").getAttribute("height")) }));
      check(`${engine}: opposite-phase stereo stays visible with one amplitude envelope`, Math.abs(shape.bars[0] / shape.height - 0.18) < 0.03 && Math.abs(Math.max(...shape.bars) / shape.height - 0.72) < 0.04);
      const extent = index => path(index).evaluate(element => Math.max(...[...element.getAttribute("d").matchAll(/M([\d.]+),/g)].map(match => Number(match[1]))));
      const pps = () => page.locator(".demo-timeline").evaluate(element => Number(element.dataset.pixelsPerSecond));
      check(`${engine}: looped audio fills the timeline while non-looped audio ends at its duration`, await extent(0) > await pps() * 11 && await extent(1) < await pps() * 4);
      check(`${engine}: analysis leaves audio silent and the saved demo clean`, await page.locator("#demo-save").isDisabled() && await page.evaluate(() => window.waveformMedia.every(media => media.paused)));
      const firstRequests = analysisRequests, decodes = await page.evaluate(() => window.waveformDecodes);
      await page.screenshot({ path: `${output}/${engine}-tracks.png` });
      const lane = page.locator(".demo-timeline-scroll");
      const bounds = await page.locator(".demo-ruler-scroll").boundingBox(); await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 10); await page.mouse.wheel(0, -600);
      await page.waitForFunction(() => document.querySelector(".demo-timeline-scroll").scrollWidth > document.querySelector(".demo-timeline-scroll").clientWidth * 1.1);
      await lane.evaluate(element => { element.scrollLeft = 6 * Number(element.querySelector("svg").dataset.pixelsPerSecond); });
      await page.waitForFunction(() => !document.querySelector('.demo-audio-row[data-audio-index="1"] path').getAttribute("d"));
      const visible = await path(0).evaluate(element => ({ bars: [...element.getAttribute("d").matchAll(/M([\d.]+),/g)].map(match => Number(match[1])), left: element.closest(".demo-timeline-scroll").scrollLeft, width: element.closest(".demo-timeline-scroll").clientWidth }));
      check(`${engine}: zoom and horizontal scrolling draw only the visible waveform section`, visible.bars.length <= visible.width / 2 + 2 && Math.min(...visible.bars) >= visible.left - 2 && Math.max(...visible.bars) <= visible.left + visible.width);
      check(`${engine}: zoom and scrolling reuse audio buffers and cached peaks`, analysisRequests === firstRequests && await page.evaluate(() => window.waveformDecodes) === decodes);
      await page.getByRole("button", { name: "Zoom All", exact: true }).click();
      await page.getByRole("button", { name: "Demo audio", exact: true }).click();
      const selector = page.locator("#code-sketch-view .shared-audio-control");
      await selector.locator('[data-audio-setting="loop"] input').uncheck();
      await page.waitForFunction(() => {
        const path = document.querySelector('.demo-audio-row[data-audio-index="0"] path');
        return Math.max(...[...path.getAttribute("d").matchAll(/M([\d.]+),/g)].map(match => Number(match[1]))) < Number(document.querySelector(".demo-timeline").dataset.pixelsPerSecond) * 2;
      });
      check(`${engine}: changing loop updates the waveform without decoding again`, analysisRequests === firstRequests);
      const choose = async name => { await selector.getByRole("textbox", { name: "Audio URL", exact: true }).fill(`${base}/waveform-test-${name}.wav`); await selector.getByRole("textbox", { name: "Audio URL", exact: true }).press("Enter"); };
      await choose("slow");
      await page.waitForFunction(() => !document.querySelector('.demo-audio-row[data-audio-index="0"] path').getAttribute("d"));
      await page.getByRole("button", { name: "Play demo", exact: true }).click();
      await page.waitForFunction(() => parseFloat(document.querySelector("#demo-panel .tl-time").textContent) > 0.1);
      await page.getByRole("button", { name: "Pause demo", exact: true }).click();
      check(`${engine}: playback and other waveforms remain usable during async audio loading`, !!await path(1).getAttribute("d"));
      await choose("short");
      await page.waitForFunction(() => !!document.querySelector('.demo-audio-row[data-audio-index="0"] path').getAttribute("d"));
      releaseSlow();
      await page.waitForTimeout(100);
      check(`${engine}: replacing a loading source cannot restore its stale waveform`, await extent(0) < await pps() * 0.5);
      await choose("missing");
      await page.waitForFunction(() => !document.querySelector('.demo-audio-row[data-audio-index="0"] path').getAttribute("d"));
      check(`${engine}: failed audio clears its waveform without hiding other tracks`, !!await path(1).getAttribute("d"));
      await selector.getByRole("button", { name: "Microphone", exact: true }).click();
      check(`${engine}: microphone tracks stay blank without requesting permission`, !await path(0).getAttribute("d") && await page.evaluate(() => window.waveformMicrophones) === 0);
      await page.getByRole("button", { name: "+ Add audio 3", exact: true }).click();
      await selector.getByRole("button", { name: "URL", exact: true }).click(); await choose("stereo");
      await page.waitForFunction(() => !!document.querySelector('.demo-audio-row[data-audio-index="2"] path').getAttribute("d"));
      await page.getByRole("button", { name: "Remove audio", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('.demo-audio-row[data-audio-index="2"] path').getAttribute("d"));
      await page.locator(".demo-timeline-scroll").focus(); await page.keyboard.press("Control+z");
      await page.waitForFunction(() => !!document.querySelector('.demo-audio-row[data-audio-index="2"] path').getAttribute("d"));
      check(`${engine}: the third audio track updates on remove and undo`, !!await path(2).getAttribute("d"));
      const beforeRefresh = await page.evaluate(() => window.waveformDecodes);
      await selector.getByRole("button", { name: "refresh", exact: true }).click();
      await page.waitForFunction(count => window.waveformDecodes > count && !!document.querySelector('.demo-audio-row[data-audio-index="2"] path').getAttribute("d"), beforeRefresh);
      check(`${engine}: refreshing an audio source rebuilds its waveform`, await page.evaluate(() => window.waveformDecodes) > beforeRefresh);
      const beforeLong = await page.evaluate(() => window.waveformTicks);
      await choose("slow");
      await page.getByRole("button", { name: "Demo audio 2", exact: true }).click();
      await page.waitForFunction(() => {
        const row = document.querySelector('.demo-audio-row[data-audio-index="2"]');
        const path = row.querySelector("path").getAttribute("d");
        return path && Math.max(...[...path.matchAll(/v([\d.]+)/g)].map(match => Number(match[1]))) < Number(row.querySelector("rect").getAttribute("height")) * 0.25;
      });
      check(`${engine}: long stereo audio buffers while the UI remains interactive`, await page.evaluate(() => window.waveformTicks) > beforeLong && await page.getByRole("heading", { name: "Demo audio 2", exact: true }).isVisible());
      const saveResponse = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith(`/api/demos/${demo.id}`));
      await page.locator("#demo-save").click(); assert.equal((await saveResponse).status(), 200);
      await page.locator(".demo-status").filter({ hasText: "Demo saved" }).waitFor();
      const saved = (await json(`/api/demos/${demo.id}`)).demo;
      check(`${engine}: waveforms never enter saved data or change clip keyframes`, !JSON.stringify(saved).includes('"levels"') && JSON.stringify(saved.items) === JSON.stringify(baseline.items) && saved.extraAudio[1].source.endsWith("slow.wav"));
      await page.reload(); await ready();
      await page.waitForFunction(() => [1, 2].every(index => document.querySelector(`.demo-audio-row[data-audio-index="${index}"] path`)?.getAttribute("d")?.length));
      check(`${engine}: saved tracks rebuild waveforms after reload and remain clean`, await page.locator("#demo-save").isDisabled());
      await page.screenshot({ path: `${output}/${engine}-reloaded.png` });
    } catch (error) {
      failures.push({ engine, error: error.stack }); console.error(error.stack);
      for (const page of context.pages()) await page.screenshot({ path: `${output}/${engine}-failure.png` }).catch(() => {});
    } finally { releaseSlow(); await context.close(); await browser.close(); }
  }
} finally {
  for (const id of demos) { const response = await admin.delete(`/api/demos/${id}`); if (response.status() !== 200) cleanupErrors.push({ id, status: response.status() }); }
  await admin.dispose();
  await writeFile(`${output}/report.json`, JSON.stringify({ base, checks, failures, errors, cleanupErrors, unsupported }, null, 2));
}
console.log(`${checks.length} checks; ${failures.length} failures; ${errors.length} browser errors; ${cleanupErrors.length} cleanup errors`);
if (failures.length || errors.length || cleanupErrors.length) process.exitCode = 1;
