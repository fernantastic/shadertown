import { streamRequest } from "./showcaseStream";

export async function advanceStream(env) {
  const { results } = await env.DB.prepare(`SELECT j.demo_id, j.revision, j.master_key, j.stream_pending
    FROM showcase_video_exports j
    JOIN showcase_export_candidates c ON c.id = j.demo_id AND c.revision = j.revision
    WHERE j.paused = 0 AND j.error IS NULL AND j.master_revision = j.revision
      AND (j.published_revision IS NOT j.revision OR j.stream_uid IS NULL OR j.reencode = 1)
    ORDER BY j.priority DESC, j.demo_id LIMIT 10`).all();
  for (const job of results) {
    try {
      if (!job.stream_pending) {
        const token = crypto.randomUUID();
        const claimed = await env.DB.prepare(`UPDATE showcase_video_exports
          SET master_token = ?, master_expires = unixepoch() + 3600
          WHERE demo_id = ? AND revision = ? AND paused = 0 AND stream_pending IS NULL
            AND (master_token IS NULL OR master_expires < unixepoch())`)
          .bind(token, job.demo_id, job.revision).run();
        if (!claimed.meta.changes) continue;
        if (!(await env.VIDEO_EXPORTS.head(job.master_key))?.size) {
          await env.DB.prepare(`UPDATE showcase_video_exports
            SET master_revision = NULL, master_key = NULL, master_token = NULL, master_expires = NULL
            WHERE demo_id = ? AND revision = ? AND master_token = ?`)
            .bind(job.demo_id, job.revision, token).run();
          continue;
        }
        const url = new URL("/api/showcase-master/" + token, env.APP_ORIGIN);
        const video = await streamRequest(env, "copy", "POST", {
          url: url.href,
          requireSignedURLs: true,
          meta: { demoId: job.demo_id, revision: job.revision },
        });
        await env.DB.prepare(`UPDATE showcase_video_exports SET stream_pending = ?
          WHERE demo_id = ? AND revision = ? AND master_token = ?`)
          .bind(video.uid, job.demo_id, job.revision, token).run();
        continue;
      }
      const video = await streamRequest(env, job.stream_pending);
      if (video.status?.state === "error") throw new Error(video.status.errorReasonText || "Cloudflare Stream could not encode the video");
      if (!video.readyToStream || video.status?.state !== "ready") continue;
      if (video.status.pctComplete && Number(video.status.pctComplete) < 100) continue;
      await env.DB.prepare(`UPDATE showcase_video_exports
        SET stream_uid = stream_pending, published_revision = revision, reencode = 0, stream_pending = NULL,
          master_token = NULL, master_expires = NULL
        WHERE demo_id = ? AND revision = ? AND paused = 0 AND stream_pending = ?
          AND EXISTS (SELECT 1 FROM showcase_export_candidates WHERE id = demo_id AND revision = ?)`)
        .bind(job.demo_id, job.revision, job.stream_pending, job.revision).run();
    } catch (error) {
      await env.DB.prepare(`UPDATE showcase_video_exports SET error = ?, master_token = NULL, master_expires = NULL
        WHERE demo_id = ? AND revision = ? AND stream_pending IS ?`)
        .bind(String(error.message).slice(0, 500), job.demo_id, job.revision, job.stream_pending).run();
    }
  }
}
