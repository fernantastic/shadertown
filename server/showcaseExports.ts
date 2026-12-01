import features from "../public/features.json";
import type { Env } from "../functions/api/[[path]]";

export const legacyVideo = features.useLegacyVideoExportAndPlay;

export function enqueueExports(db: D1Database, demo?: string) {
  const priority = demo ? Date.now() : 0;
  return db.prepare(`INSERT INTO showcase_video_exports (demo_id, revision, priority)
    SELECT id, revision, ? FROM showcase_export_candidates WHERE ${demo ? "id = ?" : "1"}
    ON CONFLICT(demo_id) DO UPDATE SET revision = excluded.revision,
      priority = MAX(priority, excluded.priority), error = NULL, stream_pending = NULL, master_token = NULL, master_expires = NULL
    WHERE showcase_video_exports.revision != excluded.revision`).bind(priority, ...(demo ? [demo] : []));
}

export const exportScope = `JOIN showcase_video_exports job ON job.demo_id = d.id
  JOIN showcase_export_candidates candidate ON candidate.id = d.id AND candidate.revision = job.revision
  WHERE job.leased_revision = job.revision AND job.lease = ? AND job.expires > unixepoch() AND job.paused = 0`;

export async function exportQueue(request: Request, env: Env) {
  if (request.method === "GET") {
    const rows = await env.DB.prepare(`SELECT d.id, d.title, r.edit_version AS version,
      p.edit_version AS published, j.paused, j.error, j.expires > unixepoch() AS running, j.stream_pending IS NOT NULL AND j.master_revision = j.revision AS encoding
      FROM showcase_video_exports j JOIN showcase_export_candidates c ON c.id = j.demo_id
      JOIN demos d ON d.id = j.demo_id JOIN demo_revisions r ON r.id = j.revision
      LEFT JOIN demo_revisions p ON p.id = j.published_revision
      ORDER BY running DESC, j.priority DESC, d.id`).all();
    return Response.json(rows.results, { headers: { "Cache-Control": "no-store" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  const { id, action } = await request.json<{ id: string; action: string }>();
  if (typeof id !== "string" || !["pause", "retry"].includes(action)) return new Response(null, { status: 400 });
  await env.DB.prepare("UPDATE showcase_video_exports SET paused = ?, priority = ?, stream_pending = CASE WHEN error IS NOT NULL THEN NULL ELSE stream_pending END, error = NULL WHERE demo_id = ?")
    .bind(action === "pause" ? 1 : 0, Date.now(), id).run();
  return new Response(null, { status: 204 });
}
