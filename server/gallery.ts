import type { DemoRecord, SketchPackage } from "../src/online";

type Project = SketchPackage | DemoRecord;
type Author = { id: number; login: string };
const uuid = /^[a-f0-9-]{36}$/;

function failure(message: string, status = 400) {
  return Response.json({ error: message }, { status });
}

// Use an allowlist instead of publishing the browser's project record. In
// particular never expose its ownership flags, links, room or revision history.
function publicProject(input: Project, id: string, author: Author, now: string) {
  const thumbnail = typeof input.thumbnailUrl === "string" && /^data:image\/(jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(input.thumbnailUrl)
    ? input.thumbnailUrl : "";
  const common = {
    id, title: String(input.title).slice(0, 120), note: String(input.note ?? "").slice(0, 4000),
    category: String(input.category ?? "").slice(0, 120), thumbnailUrl: thumbnail,
    ownerName: `@${author.login}`, owned: false, manageable: false, editable: false,
    createdAt: now, updatedAt: now, savedAt: now, className: "", sectionId: null, sectionName: null,
    visibility: "class", editableBy: "only_me", publicLink: null, hasPublicLink: false,
  };
  if ("shader" in input) {
    if (typeof input.shader !== "string" || !input.tweaks || typeof input.tweaks !== "object") throw new Error();
    return { ...common, shader: input.shader, tweaks: input.tweaks, historical: false, room: null,
      purpose: null, isDraft: false, sourceSketchId: null, sourceSketchType: null, sourceSketchTitle: null,
      savedRevisionId: id, revisionId: id, revisionCreatedAt: now, revisionKind: "create", provenance: [] };
  }
  if (!Array.isArray(input.items) || !Number.isFinite(input.defaultDuration)) throw new Error();
  return { ...common, items: input.items, defaultDuration: input.defaultDuration, render: input.render,
    audio: input.audio, extraAudio: input.extraAudio, fadeInDuration: input.fadeInDuration, fadeOutDuration: input.fadeOutDuration };
}

export async function gallery(request: Request, db: D1Database | undefined, author?: Author) {
  if (!db) return failure("The public gallery is not configured.", 503);
  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const unlisted = url.pathname.endsWith("/links");
  const table = unlisted ? "shared_links" : "gallery";
  if (request.method === "GET") {
    if (id) {
      const row = await db.prepare(`SELECT content FROM ${table} WHERE id = ?`).bind(id).first<{ content: string }>();
      return row ? new Response(row.content, { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } }) : failure("Publication not found.", 404);
    }
    if (unlisted) return failure("Link ID required.");
    const kind = url.searchParams.get("kind");
    if (kind !== "sketch" && kind !== "demo") return failure("Invalid gallery type.");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return failure("Invalid offset.");
    const filter = url.searchParams.get("teacher") === "1" ? "AND id IN (SELECT publication_id FROM gallery_teacher)" : "";
    const rows = await db.prepare(`SELECT summary FROM gallery WHERE kind = ? ${filter} ORDER BY published_at DESC, id LIMIT 20 OFFSET ?`)
      .bind(kind, offset).all<{ summary: string }>();
    return Response.json(rows.results.map(row => JSON.parse(row.summary)));
  }
  if (!author) return failure("Connect GitHub before publishing.", 401);
  // Public IDs let owners manage imported snapshots even without an IndexedDB
  // copy. Check permission at deletion time, never from client-provided roles.
  if (!unlisted && request.method === "DELETE" && id?.startsWith("gallery-")) {
    const removed = await db.prepare(`DELETE FROM gallery WHERE id = ? AND
      (owner = ? OR EXISTS (SELECT 1 FROM gallery_users WHERE github_id = ? AND role = 'admin'))
      RETURNING owner, local_id`).bind(id, author.id, author.id).first<{ owner: number; local_id: string }>();
    if (!removed) return failure("Publication not found or permission denied.", 404);
    return Response.json({ localId: removed.owner === author.id ? removed.local_id : null });
  }
  if (!id || !uuid.test(id)) return failure("Invalid local project.");
  if (request.method === "DELETE") {
    // Moderation or another device may already have removed this snapshot.
    await db.prepare(`DELETE FROM ${table} WHERE owner = ? AND local_id = ?`).bind(author.id, id).run();
    return Response.json({ removed: true });
  }
  if (request.method !== "PUT") return failure("Unsupported method.", 405);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 950000) return failure("Project is too large to publish.", 413);
  const existing = await db.prepare(`SELECT id FROM ${table} WHERE owner = ? AND local_id = ?`).bind(author.id, id).first<{ id: string }>();
  const publication = existing?.id ?? `${unlisted ? "gallery-link" : "gallery"}-${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  let project, dependencies;
  try {
    const body = JSON.parse(raw) as { project: Project; sketches: SketchPackage[] };
    if (body.project.id !== id) return failure("Project mismatch.");
    project = publicProject(body.project, publication, author, now);
    dependencies = [] as ReturnType<typeof publicProject>[];
    if ("items" in project) {
      const refs = new Map<string, string>();
      for (const item of project.items) {
        if (!item.sketchId) continue;
        const source = item.sketchId;
        if (!refs.has(source)) {
          const sketch = body.sketches.find(sketch => sketch.id === source);
          if (!sketch || typeof sketch.shader !== "string") return failure("Missing demo shader.");
          const key = `${publication}.${refs.size}`;
          refs.set(source, key);
          dependencies.push(publicProject(sketch, key, author, now));
        }
        item.sketchId = refs.get(source)!;
      }
    }
  } catch {
    return failure("Invalid gallery project.");
  }
  const kind = "shader" in project ? "sketch" : "demo";
  const summary = JSON.stringify({ ...project, shader: undefined, tweaks: undefined, items: [], audio: undefined, extraAudio: undefined });
  const content = JSON.stringify({ project, dependencies });
  if (new TextEncoder().encode(content + summary).length > 1800000) return failure("Project is too large to publish.", 413);
  if (unlisted) {
    const link = await db.prepare(`INSERT INTO shared_links(id, owner, local_id, content) VALUES(?, ?, ?, ?)
      ON CONFLICT(owner, local_id) DO UPDATE SET content = excluded.content
      WHERE shared_links.id = excluded.id RETURNING id`).bind(publication, author.id, id, content).first();
    if (!link) return failure("Link changed, please retry.", 409);
    return Response.json({ publicLink: `/${kind}/${publication}` });
  }
  const row = await db.prepare(`INSERT INTO gallery(id, owner, local_id, kind, summary, content, published_at)
    VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner, local_id) DO UPDATE SET
    content = excluded.content, summary = excluded.summary, published_at = excluded.published_at
    WHERE gallery.id = excluded.id RETURNING id`).bind(publication, author.id, id, kind, summary, content, now).first();
  if (!row) return failure("Publication changed, please retry.", 409);
  return Response.json({ publicLink: `/${kind}/${publication}` });
}
