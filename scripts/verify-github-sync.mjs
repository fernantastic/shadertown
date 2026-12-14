import assert from "node:assert/strict";
import { chromium } from "playwright";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { onRequest } from "../functions/api/github/[[path]].ts";

// Exercise the real Pages handler, replacing only the GitHub HTTP boundary.
const gists = new Map();
const db = new DatabaseSync(":memory:");
db.exec(readFileSync(new URL("../server/gallery.sql", import.meta.url), "utf8"));
db.exec("INSERT INTO gallery_categories VALUES ('tool', 'Features of this tool', 3)");
const GALLERY = {
  prepare(sql) {
    const statement = db.prepare(sql);
    return { all: () => ({ results: statement.all() }), bind: (...args) => ({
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
async function device(connected = true, remember = connected) {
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
  if (remember) await page.evaluate(() => localStorage.setItem("shadertown:github:owner", "7"));
  return page;
}

try {
  // The previous release stored the numeric owner but not the GitHub login.
  const existing = await device();
  const identity = Promise.withResolvers();
  await existing.route("**/api/github/me", async route => {
    await identity.promise;
    await route.fallback();
  });
  await existing.reload();
  await existing.locator("#header-signin").click();
  await existing.locator("#user-popup").waitFor();
  assert.equal(await existing.locator("#user-username").innerText(), "Anonymous");
  identity.resolve();
  await existing.locator("#user-username", { hasText: "test" }).waitFor();
  assert.equal(await existing.locator("#user-display-name").inputValue(), "test");
  await existing.close();
  const first = await device(true, false);
  const id = await first.evaluate(async () => {
    const api = await import("/src/online.ts");
    const sketch = await api.createSketch({ title: "Sky", shader: "day", tweaks: {} });
    await api.createDemo({ title: "Demo", category: "tool", items: [{ id: "clip", sketchId: sketch.id, duration: 5 }] });
    return sketch.id;
  });
  await first.context().route("**/api/github/connect", route => route.fulfill({
    contentType: "text/html",
    body: `<script>window.opener.postMessage("shadertown:github", location.origin); window.close()</script>`,
  }));
  const dialog = first.getByRole("dialog", { name: "GitHub storage" });
  const action = name => dialog.getByRole("button", { name, exact: true });
  await first.locator("#header-github").click();
  await action("Connect GitHub").click();
  const pending = Promise.withResolvers();
  await first.route("**/api/github/gists?page=*", async route => {
    await pending.promise;
    await route.fulfill({ status: 502, json: { error: "GitHub unavailable" } });
  }, { times: 1 });
  await action("Start syncing").click();
  await dialog.getByRole("heading", { name: "Syncing…" }).waitFor();
  assert.ok(await action("Close").isDisabled());
  await first.keyboard.press("Escape");
  await first.mouse.click(2, 2);
  assert.ok(await dialog.isVisible());
  pending.resolve();
  await dialog.getByText("Sync incomplete").waitFor();
  await action("Retry sync").click();
  await dialog.getByText("Sync complete").waitFor();
  await dialog.getByText(/Future changes will sync automatically/).waitFor();
  await action("Close").click();
  await first.getByText("GitHub ✓", { exact: true }).waitFor();
  await first.locator("#header-signin").click();
  await first.locator("#user-popup").waitFor();
  assert.equal(await first.locator("#user-username").innerText(), "test");
  assert.equal(await first.locator("#user-display-name").inputValue(), "test");
  await first.locator("#user-display-name").fill("Artist");
  await first.locator('#user-form button[type="submit"]').click();
  await first.locator("#header-signin-name", { hasText: "Artist" }).waitFor();
  await first.reload();
  await first.locator("#header-signin-name", { hasText: "Artist" }).waitFor();
  await first.locator("#header-signin").click();
  await first.locator("#user-popup").waitFor();
  assert.equal(await first.locator("#user-username").innerText(), "test");
  assert.equal(await first.locator("#user-display-name").inputValue(), "Artist");
  await first.locator("#user-close").click();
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
  const demo = await first.evaluate(async () => (await (await import("/src/online.ts")).listDemos())[0].id);
  await first.locator('#library-tabs [data-list="demos"]').click();
  await first.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = first.locator("dialog.sketch-settings-popup");
  const confirm = first.locator("#unsaved-changes-popup");
  const guest = await device(false);
  const makeLink = async () => {
    await settings.getByText("MAKE PUBLIC LINK", { exact: true }).click();
    await confirm.getByRole("button", { name: "Make public link", exact: true }).click();
    await settings.getByText("REMOVE PUBLIC LINK").waitFor();
    return db.prepare("SELECT id FROM shared_links").get().id;
  };
  const readLink = id => guest.evaluate(async id => {
    const api = await import("/src/online.ts");
    const demo = await api.loadDemo(id);
    return (await api.loadSketch(demo.items[0].sketchId)).shader;
  }, id);
  const link = await makeLink();
  assert.equal(await readLink(link), "night");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 0);
  await guest.locator('#library-tabs [data-list="demos-class"]').click();
  await guest.getByText("No demos here yet.").waitFor();
  await settings.getByText("PUBLISH TO GALLERY").click();
  await confirm.getByText("Cancel").click();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 0);
  await settings.getByText("PUBLISH TO GALLERY").click();
  await confirm.getByRole("button", { name: "Publish", exact: true }).click();
  await settings.getByText("Published to gallery.").waitFor();
  await guest.locator('#library-tabs [data-list="demos-professor"]').click();
  await guest.getByText("No demos here yet.").waitFor();
  db.exec("INSERT INTO gallery_teacher SELECT id FROM gallery");
  await guest.reload();
  await guest.getByText("Demo", { exact: true }).first().waitFor();
  await guest.locator('#library-tabs [data-list="demos-class"]').click();
  await guest.getByText("Demo", { exact: true }).first().waitFor();
  await guest.locator('[data-library-filter="group"]').click();
  await guest.getByText("Features of this tool", { exact: true }).waitFor();
  assert.equal(await guest.getByText("Unpublish", { exact: true }).count(), 0);
  await second.locator('#library-tabs [data-list="demos-class"]').click();
  await second.getByText("MINE", { exact: true }).waitFor();
  await second.getByText("Unpublish", { exact: true }).waitFor();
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
  await settings.getByText("REMOVE PUBLIC LINK").click();
  await confirm.getByText("Cancel").click();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 1);
  await settings.getByText("REMOVE PUBLIC LINK").click();
  await confirm.getByRole("button", { name: "Remove public link", exact: true }).click();
  await settings.getByText("MAKE PUBLIC LINK", { exact: true }).waitFor();
  await assert.rejects(readLink(link), /Publication not found/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 1);
  const replacement = await makeLink();
  assert.notEqual(replacement, link);
  await settings.getByRole("button", { name: "UNPUBLISH", exact: true }).click();
  await confirm.getByRole("button", { name: "Unpublish", exact: true }).click();
  await settings.getByText("PUBLISH TO GALLERY").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 0);
  assert.equal(await readLink(replacement), "night");
  assert.equal(await read(guest), "night");
  // An imported publication has no corresponding local project. A matching
  // display name or a forged owner header must not confer moderation rights.
  const imported = `gallery-${crypto.randomUUID()}`;
  const summary = JSON.stringify({ id: imported, title: "Imported", category: "tool", savedAt: "2026-01-01",
    note: "", ownerName: "@test", visibility: "class", items: [] });
  db.prepare("INSERT INTO gallery VALUES (?, 8, ?, 'demo', ?, '{}', '2026-01-01')").run(imported, crypto.randomUUID(), summary);
  const remove = owner => second.evaluate(async ({ imported, owner }) => {
    const response = await fetch(`/api/github/gallery?id=${imported}`, { method: "DELETE", headers: { "X-GitHub-Owner": owner } });
    return response.status;
  }, { imported, owner });
  assert.equal(await remove("8"), 409);
  assert.equal(await remove("7"), 404);
  db.exec("INSERT INTO gallery_users VALUES (7, 'test', 'admin')");
  await second.reload();
  await second.locator("#header-signin").click();
  await second.getByText("Gallery administrator").waitFor();
  await second.locator("#user-close").click();
  await second.getByText("Imported", { exact: true }).waitFor();
  assert.equal(await second.getByText("MINE", { exact: true }).count(), 0);
  await second.getByRole("button", { name: "Unpublish", exact: true }).click();
  await second.locator("#unsaved-changes-save").click();
  await second.getByText("No demos here yet.").waitFor();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM gallery").get().n, 0);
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
