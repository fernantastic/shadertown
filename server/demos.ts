import type { AppUser, Env } from "../functions/api/[[path]]";

interface DemoRow {
  id: string;
  short_id: string;
  owner_id: string;
  section_id: string | null;
  section_name: string | null;
  owner_name: string;
  class: string;
  title: string;
  note: string;
  category: string;
  visibility: "private" | "class" | "professor";
  editable_by: "only_me" | "everyone";
  default_duration: number;
  fade_in_duration: number;
  fade_out_duration: number;
  items_json: string;
  created_at: string;
  updated_at: string;
}

function summary(row: DemoRow, user: AppUser) {
  return {
    id: row.id, shortId: row.short_id, title: row.title, note: row.note, category: row.category,
    visibility: row.visibility, editableBy: row.editable_by, className: row.class,
    sectionId: row.section_id, sectionName: row.section_name, ownerName: row.owner_name,
    owned: row.owner_id === user.id,
    editable: row.owner_id === user.id || row.editable_by === "everyone",
    manageable: row.owner_id === user.id || user.role === "admin",
    fadeInDuration: row.fade_in_duration ?? 0, fadeOutDuration: row.fade_out_duration ?? 0,
    defaultDuration: row.default_duration, items: JSON.parse(row.items_json),
    createdAt: row.created_at, updatedAt: row.updated_at, savedAt: row.updated_at,
    thumbnailUrl: `/api/demos/${row.short_id}/thumbnail?v=${encodeURIComponent(row.updated_at)}`,
  };
}

export async function handleDemos(request: Request, env: Env, user: AppUser, parts: string[]): Promise<Response> {
  const fail = (error: string, status = 400) => Response.json({ error }, { status });
  const query = `SELECT d.*, u.display_name AS owner_name, s.name AS section_name FROM demos d JOIN users u ON u.id = d.owner_id LEFT JOIN sections s ON s.id = d.section_id`;
  if (!parts.length && request.method === "GET") {
    const rows = await env.DB.prepare(`${query} ORDER BY d.updated_at DESC`).all<DemoRow>();
    return Response.json({ demos: rows.results.map(row => summary(row, user)) });
  }
  if (!parts.length && request.method === "POST") {
    const body = await request.json<Record<string, unknown>>();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.prepare("INSERT INTO demos (id, owner_id, section_id, class, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, user.id, user.sectionId, user.className, String(body.title ?? "Untitled Demo").trim().slice(0, 120) || "Untitled Demo", now, now).run();
    const row = await env.DB.prepare(`${query} WHERE d.id = ?`).bind(id).first<DemoRow>();
    return Response.json({ demo: summary(row!, user) }, { status: 201 });
  }
  const row = await env.DB.prepare(`${query} WHERE d.id = ? OR d.short_id = ?`).bind(parts[0], parts[0]).first<DemoRow>();
  if (!row) return fail("Demo not found", 404);
  if (parts.length === 2 && parts[1] === "thumbnail") {
    if (request.method === "GET") {
      const image = await env.DB.prepare("SELECT thumbnail, thumbnail_type FROM demos WHERE id = ?").bind(row.id).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
      if (!image?.thumbnail) return new Response(null, { status: 404 });
      return new Response(Array.isArray(image.thumbnail) ? Uint8Array.from(image.thumbnail) : image.thumbnail, { headers: { "Content-Type": image.thumbnail_type ?? "image/jpeg" } });
    }
    if (request.method === "PUT") {
      if (row.owner_id !== user.id && row.editable_by !== "everyone") return fail("Forbidden", 403);
      const mime = request.headers.get("content-type") ?? "";
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) return fail("Invalid thumbnail");
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > 1000000) return fail("Thumbnail too large", 413);
      await env.DB.prepare("UPDATE demos SET thumbnail = ?, thumbnail_type = ?, updated_at = ? WHERE id = ?").bind(bytes, mime, new Date().toISOString(), row.id).run();
      return Response.json({ ok: true });
    }
  }
  if (parts.length !== 1) return fail("Not found", 404);
  if (request.method === "GET") return Response.json({ demo: summary(row, user) });
  if (request.method === "DELETE") {
    if (row.owner_id !== user.id && user.role !== "admin") return fail("Forbidden", 403);
    await env.DB.prepare("DELETE FROM demos WHERE id = ?").bind(row.id).run();
    return Response.json({ ok: true });
  }
  if (request.method !== "PATCH") return fail("Method not allowed", 405);
  if (row.owner_id !== user.id && row.editable_by !== "everyone") return fail("Forbidden", 403);
  const body = await request.json<Record<string, unknown>>();
  const duration = body.defaultDuration ?? row.default_duration;
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0.25) return fail("Invalid default duration");
  const fadeIn = body.fadeInDuration === undefined ? row.fade_in_duration ?? 0 : body.fadeInDuration;
  const fadeOut = body.fadeOutDuration === undefined ? row.fade_out_duration ?? 0 : body.fadeOutDuration;
  if ([fadeIn, fadeOut].some(value => typeof value !== "number" || !Number.isFinite(value) || value < 0)) return fail("Invalid demo fade duration");
  const items = body.items ?? JSON.parse(row.items_json);
  if (!Array.isArray(items) || items.length > 10000) return fail("Invalid demo items");
  const ids = new Set<string>();
  for (const item of items) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || item.id.length > 128 || ids.has(item.id) || (item.sketchId !== null && (typeof item.sketchId !== "string" || !item.sketchId || item.sketchId.length > 128)) || (item.duration !== null && (typeof item.duration !== "number" || !Number.isFinite(item.duration) || item.duration < 0.25))) return fail("Invalid demo item");
    if ([item.fadeInDuration, item.fadeOutDuration].some(value => value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0))) return fail("Invalid sketch fade duration");
    if (item.keyframes !== undefined) {
      if (!item.keyframes || typeof item.keyframes !== "object" || Array.isArray(item.keyframes) || Object.keys(item.keyframes).length > 512) return fail("Invalid demo keyframes");
      for (const [key, frames] of Object.entries(item.keyframes)) {
        if (!key || key.length > 512 || ["__proto__", "constructor", "prototype"].includes(key) || !Array.isArray(frames) || frames.length > 10000) return fail("Invalid demo keyframes");
        const frameIds = new Set<string>();
        const times = new Set<number>();
        for (const frame of frames) {
          if (!frame || typeof frame.id !== "string" || !frame.id || frame.id.length > 128 || frameIds.has(frame.id) || typeof frame.time !== "number" || !Number.isFinite(frame.time) || frame.time < 0 || times.has(frame.time) || !["linear", "hold", "ease-in", "ease-out", "ease-in-out"].includes(frame.interpolation)) return fail("Invalid demo keyframe");
          const value = frame.value;
          if (!(typeof value === "boolean" || (typeof value === "string" && value.length <= 4096) || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(v => typeof v === "number" && Number.isFinite(v))))) return fail("Invalid demo uniform value");
          frameIds.add(frame.id);
          times.add(frame.time);
        }
      }
    }
    ids.add(item.id);
  }
  const visibility = body.visibility ?? row.visibility;
  const editableBy = body.editableBy ?? row.editable_by;
  if (!["private", "class", "professor"].includes(String(visibility)) || !["only_me", "everyone"].includes(String(editableBy))) return fail("Invalid permissions");
  if (visibility === "professor" && row.visibility !== "professor" && user.role !== "admin") return fail("Only an admin can publish to Teacher's Demos", 403);
  let sectionId = row.section_id;
  let className = row.class;
  if (user.role === "admin") {
    if (body.sectionId !== undefined) {
      sectionId = body.sectionId === null ? null : String(body.sectionId);
      if (sectionId && !await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first()) return fail("Section not found");
    }
    if (body.className !== undefined) {
      className = String(body.className).slice(0, 80);
      if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return fail("Class not found");
    }
  }
  if (visibility === "class" && !sectionId) return fail("This demo is not assigned to a section");
  const category = String(body.category ?? row.category).trim().slice(0, 120);
  if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return fail("Category not found");
  await env.DB.prepare("UPDATE demos SET title = ?, note = ?, category = ?, visibility = ?, editable_by = ?, section_id = ?, class = ?, default_duration = ?, items_json = ?, fade_in_duration = ?, fade_out_duration = ?, updated_at = ? WHERE id = ?")
    .bind(String(body.title ?? row.title).trim().slice(0, 120) || "Untitled Demo", String(body.note ?? row.note).slice(0, 4000), category, visibility, editableBy, sectionId, className, duration, JSON.stringify(items.map(item => ({ id: item.id, sketchId: item.sketchId, duration: item.duration, ...(item.fadeInDuration > 0 ? { fadeInDuration: item.fadeInDuration } : {}), ...(item.fadeOutDuration > 0 ? { fadeOutDuration: item.fadeOutDuration } : {}), ...(item.keyframes ? { keyframes: item.keyframes } : {}) }))), fadeIn, fadeOut, new Date().toISOString(), row.id).run();
  const updated = await env.DB.prepare(`${query} WHERE d.id = ?`).bind(row.id).first<DemoRow>();
  return Response.json({ demo: summary(updated!, user) });
}
