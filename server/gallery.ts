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
  if (request.method === "GET") {
    if (id) {
      const row = await db.prepare("SELECT content FROM gallery WHERE id = ?").bind(id).first<{ content: string }>();
      return row ? new Response(row.content, { headers: { "Content-Type": "application/json" } }) : failure("Publication not found.", 404);
    }
    const kind = url.searchParams.get("kind");
    if (kind !== "sketch" && kind !== "demo") return failure("Invalid gallery type.");
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return failure("Invalid offset.");
    const rows = await db.prepare("SELECT summary FROM gallery WHERE kind = ? ORDER BY published_at DESC, id LIMIT 20 OFFSET ?")
      .bind(kind, offset).all<{ summary: string }>();
    return Response.json(rows.results.map(row => JSON.parse(row.summary)));
  }
  if (!author) return failure("Connect GitHub before publishing.", 401);
  if (!id || !uuid.test(id)) return failure("Invalid local project.");
  if (request.method === "DELETE") {
    const result = await db.prepare("DELETE FROM gallery WHERE owner = ? AND local_id = ?").bind(author.id, id).run();
    return result.meta.changes ? Response.json({ removed: true }) : failure("Publication not found.", 404);
  }
  if (request.method !== "PUT") return failure("Unsupported method.", 405);
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 950000) return failure("Project is too large to publish.", 413);
  const existing = await db.prepare("SELECT id FROM gallery WHERE owner = ? AND local_id = ?").bind(author.id, id).first<{ id: string }>();
  const publication = existing?.id ?? `gallery-${crypto.randomUUID()}`;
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
  const row = await db.prepare(`INSERT INTO gallery(id, owner, local_id, kind, summary, content, published_at)
    VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(owner, local_id) DO UPDATE SET
    content = excluded.content, summary = excluded.summary, published_at = excluded.published_at
    WHERE gallery.id = excluded.id RETURNING id`).bind(publication, author.id, id, kind, summary, content, now).first();
  if (!row) return failure("Publication changed, please retry.", 409);
  return Response.json({ publicLink: `/${kind}/${publication}` });
}
