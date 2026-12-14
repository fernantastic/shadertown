import assert from "node:assert/strict";
import { chromium } from "playwright";

// Run against Vite, with the account API explicitly signed out.
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL, args: ["--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage({ baseURL: process.env.BASE_URL ?? "http://localhost:5173" });
  const writes = [];
  await page.route("**/api/**", route => {
    const request = route.request();
    if (request.method() !== "GET" && !request.url().endsWith("/client-log")) writes.push(request.url());
    return route.fulfill({ status: 401, json: {} });
  });
  await page.goto("/");
  await page.getByText("Anonymous", { exact: true }).first().waitFor();
  await page.locator("#browse-new").click();
  await page.locator("#code-save-sketch").click();
  await page.waitForURL(/\/sketch\//);
  await page.locator('#code-save-sketch[title="No changes to save"]').waitFor();
  await page.reload();
  await page.locator("#code-save-sketch").waitFor();
  const ids = await page.evaluate(async () => {
    const api = await import("/src/online.ts");
    const [sketch] = await api.listSketches("my");
    const first = (await api.loadSketch(sketch.id)).shader;
    await api.updateSketch(sketch.id, { title: "Test shader" });
    await api.saveRevision(sketch.id, { shader: "second", action: "save", kind: "manual" });
    const demo = await api.createDemo({ title: "Test demo", items: [{ id: "clip", sketchId: sketch.id, duration: 5 }] });
    await api.updateDemo(demo.id, { title: "Edited demo" }, demo.editVersion);
    return { first, sketch: sketch.id, revision: sketch.savedRevisionId, demo: demo.id, username: (await api.me()).username };
  });
  await page.goto("/browse?list=my");
  await page.getByText("Test shader", { exact: true }).first().waitFor();
  await page.locator('#library-tabs [data-list="demos"]').click();
  await page.getByText("Edited demo", { exact: true }).first().waitFor();
  const result = await page.evaluate(async ids => {
    const api = await import("/src/online.ts");
    const demo = await api.loadDemo(ids.demo);
    const sketch = await api.loadSketch(demo.items[0].sketchId);
    const old = await api.loadSketch(sketch.id, ids.revision);
    const stale = await api.updateDemo(ids.demo, { title: "Stale" }, 1).then(() => false, () => true);
    await api.deleteDemo(ids.demo);
    await api.deleteSketch(ids.sketch);
    return [(await api.me()).username, sketch.shader, old.shader, stale, await api.listDemos(), await api.listSketches("my")];
  }, ids);
  assert.match(ids.first, /void main/);
  assert.deepEqual(result, [ids.username, "second", ids.first, true, [], []]);
  assert.deepEqual(writes, []);
} finally {
  await browser.close();
}
