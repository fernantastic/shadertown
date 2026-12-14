import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { onRequestGet } from "../functions/sketch/[id].ts";

const sketchId = "d120d278-045b-4643-a56a-88bab894bce1";
const shortId = "abc12";

async function preview(id, thumbnail = true) {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE sketches (id TEXT PRIMARY KEY, short_id TEXT, title TEXT, thumbnail BLOB,
    deleted_at TEXT, public_slug TEXT, visibility TEXT DEFAULT 'professor', is_draft INTEGER DEFAULT 0)`);
  db.prepare("INSERT INTO sketches(id, short_id, title, thumbnail) VALUES (?, ?, ?, ?)").run(sketchId, shortId, 'A & B "sketch"', thumbnail ? new Uint8Array([1]) : null);
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return { async first() { return db.prepare(sql).get(...values) ?? null; } };
          },
        };
      },
    },
    ASSETS: {
      async fetch() {
        return new Response("<!doctype html><html><head><title>Generic app</title></head><body></body></html>", {
          headers: { "Content-Type": "text/html" },
        });
      },
    },
  };
  try {
    const response = await onRequestGet({ request: new Request(`https://example.com/sketch/${id}`, { headers: { "User-Agent": "Discordbot/2.0" } }), env, params: { id } });
    return { response, html: await response.text() };
  } finally {
    db.close();
  }
}

test("local sketches load the editor without an account database", async () => {
  const response = await onRequestGet({
    request: new Request(`https://example.com/sketch/${sketchId}`),
    env: { ASSETS: { fetch: url => new Response(url.pathname) } },
    params: { id: sketchId },
  });
  assert.equal(await response.text(), "/index.html");
});

for (const id of [sketchId, shortId]) {
  test(`anonymous preview includes sketch metadata and canonical thumbnail for ${id}`, async () => {
    const { response, html } = await preview(id);
    assert.equal(response.status, 200);
    assert.match(html, /<meta property="og:title" content="A &amp; B &quot;sketch&quot;"/);
    assert.ok(html.includes(`<meta property="og:url" content="https://example.com/sketch/${id}"`));
    assert.ok(html.includes(`<meta property="og:image" content="https://example.com/api/previews/${sketchId}/thumbnail"`));
    assert.match(html, /<meta name="twitter:card" content="summary_large_image"/);
  });
}

test("sketch without a thumbnail has metadata and a summary card", async () => {
  const { html } = await preview(sketchId, false);
  assert.match(html, /property="og:title"/);
  assert.match(html, /name="twitter:card" content="summary"/);
  assert.doesNotMatch(html, /property="og:image"/);
});

test("unknown sketch falls back to the app without invented metadata", async () => {
  const { html } = await preview("missing");
  assert.match(html, /<title>Generic app<\/title>/);
  assert.doesNotMatch(html, /property="og:/);
});
