import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { importSpacesKey, sealSpacesData, toBase64, unsealSpacesData } from "../server/spacesCrypto.ts";
import { exportLeaseColumns, workspaceTables } from "../server/workspaceTables.ts";

const directory = new URL("../migrations/", import.meta.url);
const origin = "https://shadertown.pages.dev";
const space = "at:space/did:web:workspace.example/dev.pages.shadertown.workspace/data";
const fixtureTime = "2026-12-01T00:00:00.000Z";

function database() {
  const db = new DatabaseSync(":memory:");
  for (const migration of readdirSync(directory).filter(name => name.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(migration, directory), "utf8"));
  }
  return db;
}

function fixtures(db) {
  db.prepare("INSERT INTO users (id, username, display_name, role, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("author", "user", "Scene's author", "student", fixtureTime);
  db.prepare("INSERT INTO sketches (id, owner_id, title, created_at, updated_at, thumbnail) VALUES (?, ?, ?, ?, ?, ?)")
    .run("draft", "author", "Private draft", fixtureTime, fixtureTime, Uint8Array.of(0, 1, 255));
  db.prepare("INSERT INTO sketch_revisions (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run("rev", "draft", "// GLSL\n", "{}", "hash", "create", "author", fixtureTime);
}

test("workspace journal captures graph changes, cascades and edits during synchronization", () => {
  using db = database();
  fixtures(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM atproto_workspace_outbox").get().count, 0);
  db.prepare("INSERT INTO atproto_workspace_sync (id, space, origin) VALUES (1, ?, ?)").run(space, origin);

  db.exec("UPDATE sketches SET title = 'First edit' WHERE id = 'draft'");
  const older = db.prepare("SELECT version FROM atproto_workspace_outbox WHERE table_name = 'sketches'").get().version;
  db.exec("UPDATE sketches SET title = 'Later edit' WHERE id = 'draft'");
  const staleAcknowledgement = db.prepare("DELETE FROM atproto_workspace_outbox WHERE table_name = 'sketches' AND version = ?").run(older);
  assert.equal(staleAcknowledgement.changes, 0);

  db.exec("UPDATE sections SET id = 'renamed' WHERE id = 'section-1'");
  db.exec("DELETE FROM sketches WHERE id = 'draft'");
  db.exec("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES ('hash', 'author', 'future', 'now')");
  const keys = db.prepare("SELECT table_name || ':' || row_key AS key FROM atproto_workspace_outbox ORDER BY key").all();
  assert.deepEqual(keys.map(row => row.key), [
    'sections:["renamed"]',
    'sections:["section-1"]',
    'sketch_revisions:["rev"]',
    'sketches:["draft"]',
  ]);
});

test("workspace restore rebuilds all app rows and refuses a truncated export", () => {
  using source = database();
  using restored = database();
  fixtures(source);
  const rows = Object.entries(workspaceTables).flatMap(([table, keyColumns]) =>
    source.prepare(`SELECT * FROM ${table}`).all().map(row => {
      if (table === "showcase_video_exports") for (const column of exportLeaseColumns) delete row[column];
      for (const [column, value] of Object.entries(row)) {
        if (value instanceof Uint8Array) row[column] = { base64: toBase64(value) };
      }
      return { table, key: JSON.stringify(keyColumns.map(column => row[column])), row };
    }),
  );
  const data = [{ format: "shadertown-space-v1", space, origin, revision: "revision" }, ...rows].map(row => JSON.stringify(row));
  const folder = mkdtempSync(join(tmpdir(), "shadertown-spaces-test-"));
  const file = join(folder, "workspace.ndjson");
  try {
    const script = fileURLToPath(new URL("restore-spaces.mjs", import.meta.url));
    writeFileSync(file, data.join("\n") + "\n");
    const truncated = spawnSync(process.execPath, ["--experimental-strip-types", script, file], { encoding: "utf8" });
    assert.notEqual(truncated.status, 0);
    assert.equal(truncated.stdout, "");

    writeFileSync(file, [...data, JSON.stringify({ count: rows.length })].join("\n") + "\n");
    const result = spawnSync(process.execPath, ["--experimental-strip-types", script, file], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    restored.exec(result.stdout);
    for (const [table, columns] of Object.entries(workspaceTables)) {
      const query = `SELECT * FROM ${table} ORDER BY ${columns.join(", ")}`;
      assert.deepEqual(restored.prepare(query).all(), source.prepare(query).all());
    }
    assert.equal(restored.prepare("SELECT space FROM atproto_workspace_sync").get().space, space);
    assert.throws(() => restored.exec(result.stdout), /CHECK constraint failed/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("encrypted workspace blobs and OAuth credentials are bound to their destination", async () => {
  const key = await importSpacesKey(toBase64(crypto.getRandomValues(new Uint8Array(32))));
  const secret = "private data";
  const sealed = await sealSpacesData(key, "workspace-row:a", secret);
  assert.equal(await unsealSpacesData(key, "workspace-row:a", sealed), secret);
  await assert.rejects(() => unsealSpacesData(key, "workspace-row:b", sealed));
  assert.notDeepEqual(await sealSpacesData(key, "workspace-row:a", secret), sealed);
});
