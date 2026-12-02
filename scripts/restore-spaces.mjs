import { once } from "node:events";
import { createReadStream, readdirSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { exportLeaseColumns, isWorkspaceTable, workspaceTables } from "../server/workspaceTables.ts";

const source = process.argv[2];
if (!source || process.argv.length !== 3) throw new Error("Usage: node scripts/restore-spaces.mjs export.ndjson > restore.sql");
const directory = mkdtempSync(join(tmpdir(), "shadertown-spaces-"));
const db = new DatabaseSync(join(directory, "verify.sqlite"));
const tables = Object.keys(workspaceTables);
const migrations = new URL("../migrations/", import.meta.url);

async function emit(sql) {
  if (!process.stdout.write(sql + "\n")) await once(process.stdout, "drain");
}

function sqlValue(value) {
  if (value === null) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") {
    // SQLite string literals cannot contain NUL. The UTF-8 bytes round-trip via CAST.
    return value.includes("\0") ? `CAST(X'${Buffer.from(value).toString("hex")}' AS TEXT)` : `'${value.replaceAll("'", "''")}'`;
  }
  if (typeof value === "object" && Object.keys(value).length === 1 && typeof value.base64 === "string") {
    const bytes = Buffer.from(value.base64, "base64");
    if (bytes.toString("base64") === value.base64) return `X'${bytes.toString("hex")}'`;
  }
  throw new Error("Invalid workspace column value");
}

try {
  for (const migration of readdirSync(migrations).filter(file => file.endsWith(".sql")).sort()) {
    db.exec(readFileSync(new URL(migration, migrations), "utf8"));
  }
  const seededTables = tables.filter(table => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
  const aliasTriggers = db.prepare(`SELECT name, sql FROM sqlite_master WHERE type = 'trigger'
    AND name IN ('create_sketch_short_id', 'create_demo_short_id') ORDER BY name`).all();
  const reset = [
    ...seededTables.toReversed().map(table => `DELETE FROM ${table};`),
    ...aliasTriggers.map(({ name }) => `DROP TRIGGER ${name};`),
  ];
  db.exec(reset.join("\n"));
  db.exec("CREATE TABLE staging (table_name TEXT, row_key TEXT, statement TEXT, PRIMARY KEY (table_name, row_key))");
  const stage = db.prepare("INSERT INTO staging VALUES (?, ?, ?)");
  const schema = Object.fromEntries(tables.map(table => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name);
    return [table, columns.filter(column => table !== "showcase_video_exports" || !exportLeaseColumns.includes(column))];
  }));

  let header;
  let completed = false;
  let count = 0;
  let lineNumber = 0;
  db.exec("BEGIN");
  for await (const line of createInterface({ input: createReadStream(source), crlfDelay: Infinity })) {
    lineNumber += 1;
    const value = JSON.parse(line);
    if (!header) {
      if (value?.format !== "shadertown-space-v1" || typeof value.space !== "string" || typeof value.revision !== "string" || typeof value.origin !== "string") {
        throw new Error("Expected a Shadertown workspace export header");
      }
      const origin = new URL(value.origin);
      if (origin.origin !== value.origin || (origin.protocol !== "https:" && !(origin.protocol === "http:" && origin.hostname === "127.0.0.1"))
        || !/^at:space\/did:(plc|web):[^/]+\/dev\.pages\.shadertown\.workspace\/data$/.test(value.space)) {
        throw new Error("Invalid workspace Space URI or app origin");
      }
      header = value;
      continue;
    }
    if (completed) throw new Error("Unexpected data after the export footer");
    if (Object.hasOwn(value, "count")) {
      if (value.count !== count) throw new Error("Workspace export row count does not match");
      completed = true;
      continue;
    }
    const { table, key, row } = value;
    if (!isWorkspaceTable(table) || !row || Array.isArray(row) || typeof row !== "object"
      || key !== JSON.stringify(workspaceTables[table].map(column => row[column]))) {
      throw new Error(`Invalid workspace row at line ${lineNumber}`);
    }
    const columns = schema[table];
    if (Object.keys(row).length !== columns.length || !columns.every(column => Object.hasOwn(row, column))) {
      throw new Error(`Unexpected columns for ${table} at line ${lineNumber}`);
    }
    const values = columns.map(column => sqlValue(row[column]));
    stage.run(table, key, `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${values.join(", ")});`);
    count += 1;
  }
  if (!completed) throw new Error("Incomplete workspace export");
  db.exec("COMMIT");

  const stagedRows = db.prepare("SELECT statement FROM staging WHERE table_name = ? ORDER BY row_key");
  // Validate foreign keys and all constraints before writing the restore file.
  db.exec("BEGIN");
  for (const table of tables) for (const { statement } of stagedRows.iterate(table)) db.exec(statement);
  db.exec("COMMIT");

  await emit("-- Shadertown Space restore for a freshly migrated database.");
  const occupied = ["atproto_workspace_sync", ...tables.filter(table => !seededTables.includes(table))]
    .map(table => `EXISTS (SELECT 1 FROM ${table})`).join(" OR ");
  await emit("CREATE TABLE shadertown_restore_guard (empty INTEGER NOT NULL CHECK (empty = 1));");
  await emit(`INSERT INTO shadertown_restore_guard VALUES (CASE WHEN ${occupied} THEN 0 ELSE 1 END);`);
  await emit("DROP TABLE shadertown_restore_guard;");
  for (const statement of reset) await emit(statement);
  for (const table of tables) for (const { statement } of stagedRows.iterate(table)) await emit(statement);
  for (const { sql } of aliasTriggers) await emit(sql + ";");
  await emit(`INSERT INTO atproto_workspace_sync (id, space, origin) VALUES (1, ${sqlValue(header.space)}, ${sqlValue(header.origin)});`);
} finally {
  db.close();
  rmSync(directory, { recursive: true, force: true });
}
