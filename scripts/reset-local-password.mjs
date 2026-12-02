import { site } from "./site-config.mjs";
import { randomBytes, webcrypto } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const readline = createInterface({ input, output });
const username = (await readline.question("Username: ")).trim();
const password = await readline.question("New password: ", { hideEchoBack: true });
readline.close();

if (!username) throw new Error("Username is required");
if (password.length < 10) throw new Error("Password must be at least 10 characters");

const salt = randomBytes(16).toString("hex");
const key = await webcrypto.subtle.importKey("raw", Buffer.from(password), "PBKDF2", false, ["deriveBits"]);
const bits = await webcrypto.subtle.deriveBits(
  { name: "PBKDF2", hash: "SHA-256", salt: Buffer.from(salt, "hex"), iterations: 100000 },
  key,
  256,
);
const hash = Buffer.from(bits).toString("hex");
const sql = `UPDATE users SET password_salt='${salt}', password_hash='${hash}' WHERE username='${username.replaceAll("'", "''")}'`;
const wrangler = fileURLToPath(new URL("../node_modules/wrangler/bin/wrangler.js", import.meta.url));
const result = spawnSync(process.execPath, [wrangler, "d1", "execute", site.databaseName, "--local", "--command", sql], {
  stdio: "inherit",
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

console.log(`Local password updated for ${username}.`);
