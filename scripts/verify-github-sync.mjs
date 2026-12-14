import assert from "node:assert/strict";
import { chromium } from "playwright";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { onRequest } from "../functions/api/github/[[path]].ts";

// Exercise the real Pages handler, replacing only the GitHub HTTP boundary.
const gists = new Map();
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../server/gallery.sql", import.meta.url), "utf8"));
const GALLERY = {
  prepare(sql) {
    const statement = db.prepare(sql);
    return { bind: (...args) => ({
      first: () => statement.get(...args),
      all: () => ({ results: statement.all(...args) }),
      run: () => ({ meta: statement.run(...args) }),
    }) };
  },
};
const github = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  assert.equal(url.origin, "https://api.github.com");
  assert.equal(init.headers.Authorization, "Bearer fixture");
  if (url.pathname === "/user") return Response.json({ id: 7, login: "test" });
  const [, resource, id] = url.pathname.split("/");
  assert.equal(resource, "gists");
  if (init.method) {
    const body = JSON.parse(init.body);
    const gist = id ? gists.get(id) : { id: String(gists.size + 1), public: body.public, owner: { id: 7 }, history: [] };
    assert.equal(gist.public, false);
    gist.files = body.files;
    gist.history.unshift({ version: String(gist.history.length + 1) });
    gists.set(gist.id, gist);
    return Response.json(gist);
  }
  return Response.json(id ? gists.get(id) : [...gists.values()]);
};

const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL });
async function device(connected = true) {
  const page = await browser.newPage({ baseURL: process.env.BASE_URL ?? "http://localhost:5173" });
  await page.route("**/api/**", async route => {
    const original = route.request();
    if (!original.url().includes("/api/github/")) return route.fulfill({ status: 401, json: {} });
    const request = new Request(original.url(), {
      method: original.method(), headers: { ...original.headers(), cookie: connected ? "__Host-shadertown-github=fixture" : "" },
      body: original.postData(),
    });
    const response = await onRequest({ request, env: { GALLERY } });
    await route.fulfill({ status: response.status, body: await response.text(), headers: Object.fromEntries(response.headers) });
  });
  await page.goto("/browse");
  await page.locator("#header-github").waitFor();
  if (connected) await page.evaluate(() => localStorage.setItem("shadertown:github:owner", "7"));
  return page;
}

try {
  const first = await device();
  const id = await first.evaluate(async () => {
    const api = await import("/src/online.ts");
    const sketch = await api.createSketch({ title: "Sky", shader: "day", tweaks: {} });
    await api.createDemo({ title: "Demo", items: [{ id: "clip", sketchId: sketch.id, duration: 5 }] });
    return sketch.id;
  });
  await first.getByText("GitHub ✓", { exact: true }).waitFor();
  assert.equal(gists.size, 2);
  const second = await device();
  const refresh = page => page.evaluate(async () => (await import("/src/githubSync.ts")).sync("7", true));
  await refresh(second);
  const read = page => page.evaluate(async () => {
    const api = await import("/src/online.ts");
    const [demo] = await api.listDemos();
    return (await api.loadSketch(demo.items[0].sketchId)).shader;
  });
  assert.equal(await read(second), "day");
  await first.evaluate(async id => {
    const api = await import("/src/online.ts");
    await api.saveRevision(id, { shader: "night", kind: "manual", action: "save" });
  }, id);
  await refresh(first);
  await refresh(second);
  assert.equal(await read(second), "night");
  assert.equal(gists.size, 2);
  const demo = await first.evaluate(async () => {
    const api = await import("/src/online.ts");
    const [demo] = await api.listDemos();
    await api.createPublicLink(demo.id, "demo");
    return demo.id;
  });
  const guest = await device(false);
  await guest.locator('#library-tabs [data-list="demos-class"]').click();
  await guest.getByText("Demo", { exact: true }).first().waitFor();
  const result = await guest.evaluate(async id => {
    const api = await import("/src/online.ts");
    const [summary] = await (await import("/src/githubSync.ts")).galleryList("demo");
    const demo = await api.loadDemo(summary.id);
    const sketch = await api.loadSketch(demo.items[0].sketchId);
    await api.createDemo({ items: demo.items, title: "Remix" });
    const denied = await fetch(`/api/github/gallery?id=${id}`, { method: "DELETE", headers: { "X-GitHub-Owner": "7" } });
    return [demo.owned, demo.ownerName, sketch.shader, sketch.editable, denied.status];
  }, demo);
  assert.deepEqual(result, [false, "@test", "night", false, 401]);
  await first.evaluate(async id => (await import("/src/online.ts")).revokePublicLink(id, "demo"), demo);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 0);
  assert.equal(await read(guest), "night");
  await second.locator("#header-github").click();
  await second.getByRole("button", { name: "Disconnect", exact: true }).click();
  assert.equal(await read(second), "night");
  assert.equal(await second.evaluate(() => localStorage.getItem("shadertown:github:owner")), null);
  assert.equal(gists.size, 2);
} finally {
  globalThis.fetch = github;
  db.close();
  await browser.close();
}
