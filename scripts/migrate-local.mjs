import { pbkdf2Sync, randomBytes, randomUUID } from "node:crypto";
import { site } from "./site-config.mjs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const remote = process.argv.includes("--remote");
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const target = remote ? ["--remote"] : ["--local", ...(localPersistence ? ["--persist-to", localPersistence] : [])];

function runWrangler(args) {
  const result = spawnSync(process.execPath, [wrangler, ...args], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

runWrangler(["d1", "migrations", "apply", site.databaseName, ...target]);

if (!remote) {
  const accounts = [
    { username: "demo-admin", displayName: "Demo Admin", role: "admin", section: "NULL" },
    { username: "demo-student", displayName: "Demo Student", role: "student", section: "'section-1'" },
  ];
  const createdAt = new Date().toISOString();
  const values = accounts.map(({ username, displayName, role, section }) => {
    const salt = randomBytes(16);
    const hash = pbkdf2Sync(`${username}-password`, salt, 100000, 32, "sha256");
    return `('${randomUUID()}', '${username}', '${displayName}', '${salt.toString("hex")}', '${hash.toString("hex")}', '${role}', ${section}, '${createdAt}')`;
  });
  const sql = `INSERT INTO users (id, username, display_name, password_salt, password_hash, role, section_id, created_at)
    VALUES ${values.join(", ")} ON CONFLICT(username) DO NOTHING;`;
  runWrangler(["d1", "execute", site.databaseName, ...target, "--command", sql]);
}
