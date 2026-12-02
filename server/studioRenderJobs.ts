import type { Env } from "../functions/api/[[path]]";
import { serveMp4 } from "./showcaseConfig";
import { legacyVideo } from "./showcaseExports";
import { streamCustomerHost } from "./showcaseStream";

type StudioRenderJob = { item_token: string; demo_id: string; revision: string; aspect: string | null; quality: number | null };
const headers = { "Cache-Control": "no-store" };
const validLease = (value: string) => /^[a-f0-9-]{36}$/.test(value);
export const studioMasterKey = (lease: string) => `studio-showcase/${lease}.mp4`;

export async function activeStudioRender(env: Env, lease: string) {
  if (!validLease(lease)) return null;
  return env.DB.prepare(`SELECT item_token, demo_id, revision, aspect, quality FROM studio_showcase_jobs
    WHERE lease = ? AND expires > unixepoch() AND object_key IS NULL AND paused = 0`).bind(lease).first<StudioRenderJob>();
}

export async function studioRenderAction(request: Request, env: Env, action: string): Promise<Response | null> {
  if (request.method !== "POST" || !env.VIDEO_EXPORTS || !env.SHOWCASE_RUNNER_TOKEN ||
      request.headers.get("Authorization") !== `Bearer ${env.SHOWCASE_RUNNER_TOKEN}`) return null;
  const legacyRunner = !legacyVideo && Boolean(streamCustomerHost(env));
  if (action === "claim") {
    await env.DB.prepare(`INSERT INTO studio_showcase_runner_state (id, last_seen) VALUES (1, unixepoch())
      ON CONFLICT(id) DO UPDATE SET last_seen=excluded.last_seen`).run();
    const lease = crypto.randomUUID();
    const job = await env.DB.prepare(`UPDATE studio_showcase_jobs SET lease = ?, expires = unixepoch() + 120
      WHERE item_token = (SELECT item_token FROM studio_showcase_jobs WHERE object_key IS NULL AND error IS NULL AND paused = 0
        AND (expires IS NULL OR expires <= unixepoch())
        AND (SELECT COUNT(*) FROM studio_showcase_jobs WHERE expires > unixepoch()) < 2
        ORDER BY priority DESC, item_token LIMIT 1)
      RETURNING demo_id, revision, lease, aspect, quality`).bind(lease).first();
    return job || !legacyRunner ? Response.json({ job }, { headers }) : null;
  }
  if (action === "stream" && !legacyRunner) {
    const status = await env.DB.prepare(`SELECT COUNT(CASE WHEN error IS NULL THEN 1 END) AS pending,
      COUNT(CASE WHEN error IS NOT NULL THEN 1 END) AS failed FROM studio_showcase_jobs
      WHERE object_key IS NULL AND paused = 0`).first<{ pending: number; failed: number }>();
    return Response.json(status, { headers });
  }
  if (action !== "heartbeat" && action !== "finish") return null;
  const input = await request.clone().json<{ lease?: string; release?: boolean; error?: string }>().catch(() => null);
  const lease = input?.lease;
  if (!lease || !await activeStudioRender(env, lease)) return null;
  if (action === "heartbeat") {
    const result = await env.DB.prepare("UPDATE studio_showcase_jobs SET expires = unixepoch() + 120 WHERE lease = ? AND expires > unixepoch() AND paused = 0")
      .bind(lease).run();
    return new Response(null, { status: result.meta.changes ? 204 : 409, headers });
  }
  if (input.release || typeof input.error === "string") {
    await env.DB.prepare("UPDATE studio_showcase_jobs SET lease = NULL, expires = NULL, error = ? WHERE lease = ? AND expires > unixepoch() AND paused = 0")
      .bind(input.release ? null : input.error!.replaceAll(lease, "[job]").slice(0, 500), lease).run();
    return new Response(null, { status: 204, headers });
  }
  const key = studioMasterKey(lease);
  if (!(await env.VIDEO_EXPORTS.head(key))?.size) return Response.json({ error: "Uploaded master is missing" }, { status: 409, headers });
  const result = await env.DB.prepare("UPDATE studio_showcase_jobs SET lease = NULL, expires = NULL, object_key = ? WHERE lease = ? AND expires > unixepoch() AND paused = 0")
    .bind(key, lease).run();
  if (!result.meta.changes) await env.VIDEO_EXPORTS.delete(key).catch(() => {});
  return new Response(null, { status: result.meta.changes ? 204 : 409, headers });
}

export async function studioShowcaseVideo(request: Request, env: Env, token: string) {
  const key = env.VIDEO_EXPORTS && await env.DB.prepare(`
    SELECT j.object_key FROM studio_showcase_jobs j JOIN studio_publications p ON p.token=j.publication_token
    WHERE j.item_token=? AND p.kind='showcase'`).bind(token).first<string>("object_key");
  if (!key || !env.VIDEO_EXPORTS) return new Response(null, { status: 404, headers });
  return serveMp4(request, env.VIDEO_EXPORTS, key);
}

export async function studioShowcaseVideoLink(request: Request, env: Env, token: string) {
  const key = env.VIDEO_EXPORTS && await env.DB.prepare(`
    SELECT j.object_key FROM studio_showcase_jobs j JOIN studio_publications p ON p.token=j.publication_token
    WHERE j.item_token=? AND p.kind='showcase'`).bind(token).first<string>("object_key");
  const url = key ? new URL(`/api/public-showcase/video/${encodeURIComponent(token)}`, request.url).href : null;
  return Response.json({ url, masterUrl: url }, { headers });
}

export async function studioVideoReady(env: Env, token: string) {
  const { results } = await env.DB.prepare(`
    SELECT item_token FROM studio_showcase_jobs WHERE publication_token=? AND object_key IS NOT NULL`).bind(token).all<{ item_token: string }>();
  return new Set(results.map(row => row.item_token));
}
