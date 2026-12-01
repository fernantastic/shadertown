import features from "../public/features.json";
import type { Env } from "../functions/api/[[path]]";

export const legacyVideo = features.useLegacyVideoExportAndPlay;

export function enqueueExports(db: D1Database, demo?: string) {
  const priority = demo ? Date.now() : 0;
  return db.prepare(`INSERT INTO showcase_video_exports (demo_id, revision, priority)
    SELECT id, revision, ? FROM showcase_export_candidates WHERE ${demo ? "id = ?" : "1"}
    ON CONFLICT(demo_id) DO UPDATE SET revision = excluded.revision,
      priority = MAX(priority, excluded.priority), error = NULL, reencode = 0, stream_pending = NULL, master_token = NULL, master_expires = NULL
    WHERE showcase_video_exports.revision != excluded.revision`).bind(priority, ...(demo ? [demo] : []));
}

export const exportScope = `JOIN showcase_video_exports job ON job.demo_id = d.id
  JOIN showcase_export_candidates candidate ON candidate.id = d.id AND candidate.revision = job.revision
  WHERE job.leased_revision = job.revision AND job.lease = ? AND job.expires > unixepoch() AND job.paused = 0`;

export async function exportQueue(request: Request, env: Env) {
  if (request.method === "GET") {
    await enqueueExports(env.DB).run();
    const [queue, demos, runner] = await env.DB.batch([
      env.DB.prepare(`SELECT d.id, d.short_id AS shortId, d.title, r.edit_version AS version,
        p.edit_version AS published, j.paused, j.error,
        COALESCE(j.expires > unixepoch(), 0) AS running,
        j.stream_pending IS NOT NULL AND j.master_revision = j.revision AS encoding,
        (j.error IS NULL AND j.published_revision IS j.revision AND j.stream_uid IS NOT NULL AND j.reencode = 0) AS ready,
        (j.error IS NULL AND (j.stream_uid IS NOT NULL OR j.object_key IS NOT NULL)) AS hasVideo
        FROM showcase_video_exports j JOIN showcase_export_candidates c ON c.id = j.demo_id
        JOIN demos d ON d.id = j.demo_id JOIN demo_revisions r ON r.id = j.revision
        LEFT JOIN demo_revisions p ON p.id = j.published_revision
        ORDER BY running DESC, CASE WHEN ready THEN 3 WHEN j.error IS NOT NULL THEN 2 WHEN j.paused THEN 1 ELSE 0 END,
          j.priority DESC, d.id`),
      env.DB.prepare(`SELECT d.id, d.short_id AS shortId, d.title,
        (j.error IS NULL AND (j.stream_uid IS NOT NULL OR j.object_key IS NOT NULL)) AS hasVideo
        FROM showcase_export_candidates c JOIN demos d ON d.id = c.id
        LEFT JOIN showcase_video_exports j ON j.demo_id = d.id
        ORDER BY d.title COLLATE NOCASE, d.id`),
      env.DB.prepare("SELECT last_seen >= unixepoch() - 180 AS active FROM showcase_runner_status WHERE id = 1"),
    ]);
    return Response.json({ queue: queue.results, demos: demos.results, runnerActive: Boolean(runner.results[0]?.active) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const body = await request.json<{ id?: string; ids?: string[]; action?: string }>().catch(() => null);
  const action = body?.action;
  if (action === "reexport-all" || action === "reexport-selected") {
    const all = action === "reexport-all";
    const ids = body?.ids;
    if (!all && (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string"))) {
      return new Response(null, { status: 400 });
    }
    const scope = all ? "" : "AND demo_id IN (SELECT value FROM json_each(?))";
    const [, result] = await env.DB.batch([
      enqueueExports(env.DB),
      env.DB.prepare(`UPDATE showcase_video_exports SET paused = 0, priority = ${all ? "priority" : "MAX(priority, ?)"}, error = NULL,
        reencode = 1, master_revision = NULL, stream_pending = NULL, master_token = NULL, master_expires = NULL
        WHERE EXISTS (SELECT 1 FROM showcase_export_candidates WHERE id = demo_id AND revision = showcase_video_exports.revision)
        ${scope}`).bind(...(all ? [] : [Date.now(), JSON.stringify(ids)])),
    ]);
    return Response.json({ queued: result.meta.changes }, { headers: { "Cache-Control": "no-store" } });
  }
  if (action === "retry-failed" || action === "resume-paused") {
    await env.DB.prepare(`UPDATE showcase_video_exports SET paused = 0,
      stream_pending = CASE WHEN error IS NOT NULL THEN NULL ELSE stream_pending END, error = NULL
      WHERE ${action === "retry-failed" ? "error IS NOT NULL AND paused = 0" : "paused = 1"}`).run();
    return new Response(null, { status: 204 });
  }
  if (typeof body?.id !== "string" || !action || !["pause", "retry", "promote", "reencode"].includes(action)) {
    return new Response(null, { status: 400 });
  }
  await env.DB.prepare(`UPDATE showcase_video_exports SET paused = ?, priority = ?,
    reencode = CASE WHEN ? THEN 1 ELSE reencode END,
    stream_pending = CASE WHEN error IS NOT NULL OR ? THEN NULL ELSE stream_pending END, error = NULL
    WHERE demo_id = ? AND EXISTS (SELECT 1 FROM showcase_export_candidates WHERE id = demo_id)
    AND ((? != 'reencode') OR (published_revision IS revision AND stream_uid IS NOT NULL AND reencode = 0))
    AND ((? != 'pause') OR published_revision IS NOT revision OR stream_uid IS NULL OR reencode = 1)`)
    .bind(action === "pause" ? 1 : 0, Date.now(), action === "reencode" ? 1 : 0,
      action === "reencode" ? 1 : 0, body.id, action, action).run();
  return new Response(null, { status: 204 });
}
