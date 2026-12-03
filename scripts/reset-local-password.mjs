import { site } from "./site-config.mjs";
import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { localPersistence } from "./local-dev-settings.mjs";

const createRemoteAdmin = process.argv.includes("--create-remote-admin");
let username = "admin";
let password = randomBytes(24).toString("base64url");
if (!createRemoteAdmin) {
  const readline = createInterface({ input, output });
  username = (await readline.question("Username: ")).trim();
  password = await readline.question("New password: ", { hideEchoBack: true });
  readline.close();

  if (!username) throw new Error("Username is required");
  if (password.length < 10) throw new Error("Password must be at least 10 characters");
}

const salt = randomBytes(16).toString("hex");
const key = await webcrypto.subtle.importKey("raw", Buffer.from(password), "PBKDF2", false, ["deriveBits"]);
const bits = await webcrypto.subtle.deriveBits(
  { name: "PBKDF2", hash: "SHA-256", salt: Buffer.from(salt, "hex"), iterations: 100000 },
  key,
  256,
);
const hash = Buffer.from(bits).toString("hex");
const escapedUsername = username.replaceAll("'", "''");
const sql = createRemoteAdmin ? `
  INSERT INTO users (id, username, display_name, password_salt, password_hash, role, created_at)
  VALUES ('${randomUUID()}', '${escapedUsername}', 'Administrator', '${salt}', '${hash}', 'admin', '${new Date().toISOString()}');
` : `
  UPDATE users SET password_salt='${salt}', password_hash='${hash}' WHERE username='${escapedUsername}';
  DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username='${escapedUsername}');
`;
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const target = createRemoteAdmin ? ["--remote"] : ["--local", ...(localPersistence ? ["--persist-to", localPersistence] : [])];
const result = spawnSync(process.execPath, [wrangler, "d1", "execute", site.databaseName, ...target, "--command", sql], {
  stdio: "inherit",
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

if (createRemoteAdmin) {
  console.log(`Sign in as ${username} with password ${password}`);
} else {
  console.log(`Local password updated for ${username}.`);
}
