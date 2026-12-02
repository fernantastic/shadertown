import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { localPersistence } from "../local-dev-settings.mjs";
import { site } from "../site-config.mjs";

const did = "did:web:e2e.invalid";
const handle = "e2e.invalid";
const maxAge = 3600;

export function localOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password) {
    throw new Error("Use an http://127.0.0.1 origin backed by local D1");
  }
  return url.origin;
}

export function createLocalAtprotoSession() {
  const id = randomUUID();
  const token = randomBytes(32).toString("hex");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const now = new Date();
  const expires = Math.floor(now.getTime() / 1000) + maxAge;
  const sql = `
    INSERT INTO users (id, username, display_name, role, created_at, atproto_did, atproto_handle)
    VALUES ('${id}', '${id}', 'E2E Test', 'student', '${now.toISOString()}', '${did}', '${handle}')
    ON CONFLICT(atproto_did) DO UPDATE SET atproto_handle = excluded.atproto_handle, role = 'student', role_override = NULL;
    INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
    SELECT '${tokenHash}', id, '${new Date(expires * 1000).toISOString()}', '${now.toISOString()}'
    FROM users WHERE atproto_did = '${did}';
  `;
  const wrangler = fileURLToPath(new URL("../../node_modules/wrangler/bin/wrangler.js", import.meta.url));
  const result = spawnSync(process.execPath, [
    wrangler, "d1", "execute", site.databaseName, "--local",
    ...(localPersistence ? ["--persist-to", localPersistence] : []),
    "--command", sql,
  ], { cwd: fileURLToPath(new URL("../..", import.meta.url)), stdio: ["ignore", "ignore", "inherit"] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Could not create the AT Protocol fixture in local D1");
  return { did, handle, token, expires };
}

export async function useLocalAtprotoSession(context, baseUrl, fixture) {
  const origin = localOrigin(baseUrl);
  const name = `${site.slug}_session`;
  const response = await context.request.get(`${origin}/api/auth/me`, {
    headers: { Cookie: `${name}=${fixture.token}` },
    maxRedirects: 0,
  });
  const user = response.ok() ? (await response.json()).user : null;
  if (user?.username !== fixture.handle || user.role !== "admin") {
    throw new Error(`Fixture sign-in failed. Check local D1 persistence and set ATPROTO_ADMIN_DID=${did} in local .dev.vars`);
  }
  await context.addCookies([{
    name, value: fixture.token, url: `${origin}/`, httpOnly: true, sameSite: "Lax", expires: fixture.expires,
  }]);
}
