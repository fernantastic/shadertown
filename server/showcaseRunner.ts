import type { Env } from "../functions/api/[[path]]";
import { advanceStream } from "./advanceShowcaseStream";
import { enqueueExports, legacyVideo } from "./showcaseExports";
import { streamCustomerHost } from "./showcaseStream";

export function showcaseMasterKey(demoId: string, revision: string, lease: string) {
  return `showcase/revisions/${demoId}/${revision}/${lease}.mp4`;
}

export async function handleShowcaseRunner(request: Request, env: Env, action: string) {
  const token = env.SHOWCASE_RUNNER_TOKEN;
  if (legacyVideo || !token || request.headers.get("Authorization") !== `Bearer ${token}`) {
    return new Response(null, { status: 404 });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const bucket = env.VIDEO_EXPORTS;
  if (!bucket || !streamCustomerHost(env)) {
    return Response.json({ error: "Showcase runner storage or Stream is not configured" }, { status: 503 });
  }

  const checkIn = env.DB.prepare(`INSERT INTO showcase_runner_status (id, last_seen) VALUES (1, unixepoch())
    ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen`);

  if (action === "claim") {
    await env.DB.batch([checkIn, enqueueExports(env.DB)]);
    const lease = crypto.randomUUID();
    const job = await env.DB.prepare(`UPDATE showcase_video_exports SET lease = ?, leased_revision = revision, expires = unixepoch() + 120
      WHERE demo_id = (SELECT j.demo_id FROM showcase_video_exports j
        JOIN showcase_export_candidates c ON c.id = j.demo_id AND c.revision = j.revision
        WHERE j.paused = 0 AND j.error IS NULL AND (j.published_revision IS NOT j.revision OR j.stream_uid IS NULL OR j.reencode = 1)
        AND j.master_revision IS NOT j.revision
        AND (j.expires IS NULL OR j.expires <= unixepoch())
        AND (SELECT COUNT(*) FROM showcase_video_exports WHERE expires > unixepoch()) < 2
        ORDER BY j.priority DESC, j.demo_id LIMIT 1)
      RETURNING demo_id, revision, lease`).bind(lease).first();
    return Response.json({ job }, { headers: { "Cache-Control": "no-store" } });
  }

  if (action === "stream") {
    await checkIn.run();
    await advanceStream({ ...env, APP_ORIGIN: new URL(request.url).origin });
    const status = await env.DB.prepare(`SELECT
      COUNT(CASE WHEN j.error IS NULL THEN 1 END) AS pending,
      COUNT(CASE WHEN j.error IS NOT NULL THEN 1 END) AS failed
      FROM showcase_video_exports j
      JOIN showcase_export_candidates c ON c.id = j.demo_id AND c.revision = j.revision
      WHERE j.paused = 0 AND (j.published_revision IS NOT j.revision OR j.stream_uid IS NULL OR j.reencode = 1)`).first();
    return Response.json(status, { headers: { "Cache-Control": "no-store" } });
  }

  if (action !== "heartbeat" && action !== "finish") return new Response(null, { status: 404 });
  const body = await request.json<{ lease?: string; error?: string; release?: boolean }>().catch(() => null);
  const lease = body?.lease;
  if (!body || typeof lease !== "string" || !/^[a-f0-9-]{36}$/.test(lease)) return new Response(null, { status: 400 });
  const activeJob = `lease = ? AND leased_revision = revision AND expires > unixepoch() AND paused = 0
    AND EXISTS (SELECT 1 FROM showcase_export_candidates WHERE id = demo_id AND revision = leased_revision)`;

  if (action === "heartbeat") {
    const [result] = await env.DB.batch([
      env.DB.prepare(`UPDATE showcase_video_exports SET expires = unixepoch() + 120 WHERE ${activeJob}`).bind(lease),
      checkIn,
    ]);
    return new Response(null, { status: result.meta.changes ? 204 : 409 });
  }

  const job = await env.DB.prepare(`SELECT demo_id, leased_revision AS revision, master_key FROM showcase_video_exports WHERE lease = ?`)
    .bind(lease).first<{ demo_id: string; revision: string; master_key: string | null }>();
  if (!job) return new Response(null, { status: 409 });

  if (typeof body.error === "string" || body.release === true) {
    if (typeof body.error === "string") {
      await env.DB.prepare(`UPDATE showcase_video_exports SET error = ? WHERE ${activeJob}`)
        .bind(body.error.replaceAll(lease, "[job]").slice(0, 500), lease).run();
    }
    await env.DB.prepare("UPDATE showcase_video_exports SET lease = NULL, expires = NULL WHERE lease = ?").bind(lease).run();
    return new Response(null, { status: 204 });
  }

  const key = showcaseMasterKey(job.demo_id, job.revision, lease);
  if (!(await bucket.head(key))?.size) return Response.json({ error: "Uploaded master is missing" }, { status: 409 });
  const result = await env.DB.prepare(`UPDATE showcase_video_exports SET master_revision = revision, master_key = ?, lease = NULL, expires = NULL
    WHERE ${activeJob}`).bind(key, lease).run();
  if (!result.meta.changes) {
    await bucket.delete(key);
    await env.DB.prepare("UPDATE showcase_video_exports SET lease = NULL, expires = NULL WHERE lease = ?").bind(lease).run();
    return new Response(null, { status: 409 });
  }
  if (job.master_key && job.master_key !== key) await bucket.delete(job.master_key).catch(() => {});
  return new Response(null, { status: 204 });
}
