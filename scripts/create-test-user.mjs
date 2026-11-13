import { randomBytes, webcrypto } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const remote = process.argv.includes("--remote");
const username = process.env.TEST_USERNAME ?? "e2e-test";
const password = process.env.TEST_PASSWORD ?? `e2e-${randomBytes(18).toString("base64url")}`;
const salt = randomBytes(16).toString("hex");
const key = await webcrypto.subtle.importKey("raw", Buffer.from(password), "PBKDF2", false, ["deriveBits"]);
const bits = await webcrypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Buffer.from(salt, "hex"), iterations: 100000 }, key, 256);
const hash = Buffer.from(bits).toString("hex");
const id = "user-e2e-test";
const sql = `INSERT INTO users (id, username, display_name, password_salt, password_hash, role, section_id, created_at) VALUES ('${id}', '${username}', 'E2E Test', '${salt}', '${hash}', 'admin', NULL, '${new Date().toISOString()}') ON CONFLICT(username) DO UPDATE SET password_salt=excluded.password_salt, password_hash=excluded.password_hash, role='admin'`;
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const result = spawnSync(process.execPath, [wrangler, "d1", "execute", "restofus-f26", remote ? "--remote" : "--local", ...(!remote && localPersistence ? ["--persist-to", localPersistence] : []), "--command", sql], { stdio: "inherit" });
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(JSON.stringify({ username, password }));
