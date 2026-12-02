import { enqueueExports, exportScope, legacyVideo } from "./showcaseExports";
import { validMutedAudioUniforms, validSketchAudioOverrides } from "../src/shaderlibrary/demoAudioClip";
import type { AppUser, Env } from "../functions/api/[[path]]";
import { createPublicLink, revokePublicLink } from "./publicLinks";
import { demoVideoResponse, showcasePlaybackCondition, showcasePublisherCondition } from "./showcaseConfig";
import { parseShowcasePlaybackSlug, sharePath } from "../src/publicLinks";
import { allowedDemoSketches, demoSketchCondition } from "./demoSketches";
import { DEMO_DEFAULT_DURATION, DEMO_DEFAULT_ASPECT, DEMO_DEFAULT_FADE_IN, DEMO_DEFAULT_FADE_OUT } from "../src/shaderlibrary/demoDefaults";

interface DemoRow {
  thumbnail_manual: number;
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
  audio_json: string | null;
  extra_audio_json: string;
  public_slug: string | null;
  edit_version: number;
  render_json: string | null;
  source_demo_id: string | null;
  source_revision_id: string | null;
  created_at: string;
  updated_at: string;
}

function canEditDemo(row: DemoRow, user: AppUser): boolean {
  return row.owner_id === user.id || (user.role !== "visitor" && row.editable_by === "everyone");
}

function canManageDemo(row: DemoRow, user: AppUser): boolean {
  return row.owner_id === user.id || user.role === "admin";
}

function canReadDemo(row: DemoRow, user: AppUser): boolean {
  return canManageDemo(row, user) || row.visibility === "professor"
    || (row.visibility === "class" && (!row.section_id || row.section_id === user.sectionId))
    || (row.visibility === "private" && row.editable_by === "everyone" && (!row.section_id || row.section_id === user.sectionId));
}

function summary(row: DemoRow, user: AppUser) {
  return {
    id: row.id, shortId: row.short_id, title: row.title, note: row.note, category: row.category,
    visibility: row.visibility, editableBy: row.editable_by, className: row.class,
    sectionId: row.section_id, sectionName: row.section_name, ownerName: row.owner_name,
    owned: row.owner_id === user.id,
    editable: canEditDemo(row, user),
    manageable: canManageDemo(row, user),
    hasPublicLink: !!row.public_slug,
    publicLink: row.public_slug && canManageDemo(row, user) ? sharePath("demo", row.short_id, row.public_slug) : null,
    editVersion: row.edit_version ?? 0,
    render: row.render_json ? JSON.parse(row.render_json) : { aspect: null, downsample: null, fixedResolution: null },
    sourceDemoId: row.source_demo_id,
    sourceRevisionId: row.source_revision_id,
    historical: false,
    fadeInDuration: row.fade_in_duration ?? 0, fadeOutDuration: row.fade_out_duration ?? 0,
    defaultDuration: row.default_duration, items: JSON.parse(row.items_json),
    audio: row.audio_json ? JSON.parse(row.audio_json) : null,
    extraAudio: JSON.parse(row.extra_audio_json ?? "[null,null]"),
    createdAt: row.created_at, updatedAt: row.updated_at, savedAt: row.updated_at,
    thumbnailManual: !!row.thumbnail_manual,
    thumbnailUrl: `/api/demos/${row.short_id}/thumbnail?v=${encodeURIComponent(row.updated_at)}`,
  };
}

export async function demoThumbnail(env: Env, id: string): Promise<Response> {
  const image = await env.DB.prepare("SELECT thumbnail, thumbnail_type FROM demos WHERE id = ? AND deleted_at IS NULL").bind(id).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
  if (!image?.thumbnail) return new Response(null, { status: 404 });
  return new Response(Array.isArray(image.thumbnail) ? Uint8Array.from(image.thumbnail) : image.thumbnail, { headers: { "Content-Type": image.thumbnail_type ?? "image/jpeg", "Cache-Control": "private, no-store" } });
}

export async function handlePublicDemo(request: Request, env: Env, parts: string[], resources: {
  sketch(id: string, thumbnailUrl: string, lastCompiled: boolean, before?: string): Promise<Response>;
  thumbnail(id: string): Promise<Response>;
}): Promise<Response> {
  const fail = () => Response.json({ error: "Demo not found" }, { status: 404, headers: { "Cache-Control": "private, no-store" } });
  if (request.method !== "GET") return Response.json({ error: "Method not allowed" }, { status: 405 });
  if (!parts[0]) return fail();
  const showcase = parseShowcasePlaybackSlug(parts[0]);
  const render = !legacyVideo && parts[0].startsWith("render.");
  const row = showcase
    ? await env.DB.prepare(`
      ${demoQuery} JOIN users publisher ON ${showcasePublisherCondition}
      WHERE d.short_id = ? AND ${showcasePlaybackCondition("d")}
    `).bind(showcase[1], env.ATPROTO_ADMIN_DID ?? null, showcase[2]).first<DemoRow>()
    : render
      ? await env.DB.prepare(`${demoQuery} ${exportScope}`).bind(parts[0].slice(7)).first<DemoRow>()
      : await env.DB.prepare(`${demoQuery} WHERE d.public_slug = ? AND d.deleted_at IS NULL`).bind(parts[0]).first<DemoRow>();
  if (!row) return fail();
  const prefix = `/api/public-demos/${encodeURIComponent(parts[0])}`;
  if (parts.length === 1) {
    const viewer: AppUser = { id: "", username: "", displayName: "Guest", role: "student", sectionId: null, sectionName: null, className: "" };
    return Response.json({ demo: { ...summary(row, viewer), editable: false, manageable: false, owned: false, publicLink: null, thumbnailUrl: `${prefix}/thumbnail` } }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (parts.length === 2 && parts[1] === "video" && !showcase && !parts[0].startsWith("render.")) {
    return await demoVideoResponse(env, row.id, row.short_id, request);
  }
  if (parts.length === 2 && parts[1] === "thumbnail") return demoThumbnail(env, row.id);
  if (parts[1] !== "sketches" || !parts[2] || ![3, 4].includes(parts.length)) return fail();
  const items = JSON.parse(row.items_json) as Array<{ sketchId: string | null }>;
  if (!items.some(item => item.sketchId === parts[2])) return fail();
  const accessible = await env.DB.prepare(`
    SELECT 1 FROM sketches k JOIN demos d ON d.id = ?
    WHERE k.id = ? AND k.deleted_at IS NULL AND d.deleted_at IS NULL
      ${render ? "" : `AND ${demoSketchCondition("d.owner_id")}`}
  `).bind(row.id, parts[2]).first();
  if (parts.length === 3) {
    const params = new URL(request.url).searchParams;
    const lastCompiled = params.has("lastCompiled");
    const response = accessible
      ? await resources.sketch(parts[2], `${prefix}/sketches/${encodeURIComponent(parts[2])}/thumbnail`, lastCompiled, params.get("revision") ?? undefined)
      : fail();
    if (render && !lastCompiled && response.status === 404) {
      return Response.json({ sketch: null }, { headers: { "Cache-Control": "private, no-store" } });
    }
    return response;
  }
  if (accessible && parts[3] === "thumbnail") return resources.thumbnail(parts[2]);
  return fail();
}

const demoQuery = "SELECT d.*, u.display_name AS owner_name, s.name AS section_name FROM demos d JOIN users u ON u.id = d.owner_id LEFT JOIN sections s ON s.id = d.section_id";

function revisionStatement(env: Env, id: string, version: number, action: string, userId: string) {
  return env.DB.prepare("INSERT OR IGNORE INTO demo_revisions (id, demo_id, edit_version, data_json, action, created_by, created_at) SELECT ?, id, edit_version, json_object('title',title,'note',note,'category',category,'defaultDuration',default_duration,'fadeInDuration',fade_in_duration,'fadeOutDuration',fade_out_duration,'items',json(items_json),'audio',json(audio_json),'extraAudio',json(extra_audio_json),'render',json(render_json)), ?, ?, updated_at FROM demos WHERE id = ? AND edit_version = ?")
    .bind(crypto.randomUUID(), action, userId, id, version);
}

export async function handleDemos(request: Request, env: Env, user: AppUser, parts: string[], initialAction?: "fork" | "save_as", createSketch?: (request: Request) => Promise<Response>): Promise<Response> {
  const fail = (error: string, status = 400) => Response.json({ error }, { status });
  if (!parts.length && request.method === "GET") {
    const where = user.role === "admin" ? "1 = 1" : "d.owner_id = ? OR d.visibility = 'professor' OR (d.visibility = 'class' AND (d.section_id IS NULL OR d.section_id = ?))";
    const rows = await env.DB.prepare(`${demoQuery} WHERE d.deleted_at IS NULL AND (${where}) ORDER BY d.updated_at DESC`).bind(...(user.role === "admin" ? [] : [user.id, user.sectionId])).all<DemoRow>();
    return Response.json({ demos: rows.results.map(row => summary(row, user)) });
  }
  const creating = !parts.length && request.method === "POST";
  const creationBody = creating ? await request.json<Record<string, unknown>>() : null;
  const now = new Date().toISOString();
  const row: DemoRow | null = creating ? {
    id: crypto.randomUUID(), short_id: "", owner_id: user.id, section_id: user.sectionId,
    section_name: user.sectionName, owner_name: user.displayName, class: user.className,
    title: "Untitled Demo", note: "", category: "", visibility: "private", editable_by: "only_me",
    default_duration: DEMO_DEFAULT_DURATION, fade_in_duration: DEMO_DEFAULT_FADE_IN,
    fade_out_duration: DEMO_DEFAULT_FADE_OUT, items_json: "[]", audio_json: null,
    extra_audio_json: "[null,null]", public_slug: null, edit_version: 0, thumbnail_manual: 0,
    render_json: JSON.stringify({ aspect: DEMO_DEFAULT_ASPECT, downsample: null, fixedResolution: null }),
    source_demo_id: null, source_revision_id: null, created_at: now, updated_at: now,
  } : await env.DB.prepare(`${demoQuery} WHERE d.deleted_at IS NULL AND (d.id = ? OR d.short_id = ?)`).bind(parts[0], parts[0]).first<DemoRow>();
  if (!row || !canReadDemo(row, user)) return fail("Demo not found", 404);
  if (parts.length === 2 && parts[1] === "video" && (request.method === "GET" || request.method === "HEAD")) {
    const accessible = user.role === "admin" || user.id === row.owner_id || row.visibility === "professor" ||
      (row.visibility === "class" && (!row.section_id || row.section_id === user.sectionId));
    if (!accessible) return fail("Demo not found", 404);
    return await demoVideoResponse(env, row.id, row.short_id, request, true);
  }
  if (parts.length === 2 && parts[1] === "revisions") {
    if (request.method !== "GET") return fail("Method not allowed", 405);
    const revisions = await env.DB.prepare("SELECT r.id, r.action, r.created_at AS createdAt, COALESCE(u.display_name, 'Unknown') AS createdByName, r.edit_version = ? AS saved FROM demo_revisions r LEFT JOIN users u ON u.id = r.created_by WHERE r.demo_id = ? ORDER BY r.edit_version DESC").bind(row.edit_version, row.id).all();
    return Response.json({ revisions: revisions.results });
  }
  if (parts.length === 2 && parts[1] === "copy") {
    if (request.method !== "POST") return fail("Method not allowed", 405);
    const body = await request.json<Record<string, unknown>>();
    if (body.action !== "fork" && body.action !== "save_as") return fail("Invalid copy action");
    if (body.revisionId !== undefined && typeof body.revisionId !== "string") return fail("Invalid source revision");
    const sourceRevision = await env.DB.prepare("SELECT id FROM demo_revisions WHERE demo_id = ? AND edit_version = ?").bind(row.id, row.edit_version).first<{ id: string }>();
    let source = summary(row, user);
    if (body.revisionId) {
      const revision = await env.DB.prepare("SELECT data_json FROM demo_revisions WHERE id = ? AND demo_id = ?").bind(body.revisionId, row.id).first<{ data_json: string }>();
      if (!revision) return fail("Revision not found", 404);
      source = { ...source, extraAudio: [null, null], ...JSON.parse(revision.data_json) };
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const draft = body.draft && typeof body.draft === "object" ? body.draft as Record<string, unknown> : source;
    const forkIds: string[] = [];
    let copied = false;
    try {
      let items = draft.items;
      if (body.action === "save_as" && row.owner_id !== user.id && Array.isArray(items)) {
        const forks = new Map<string, string>();
        for (const item of items) {
          if (!item || typeof item !== "object" || typeof item.sketchId !== "string" || forks.has(item.sketchId)) continue;
          const sketch = await env.DB.prepare("SELECT k.id, k.owner_id, k.title, k.note, k.category, k.saved_revision_id, r.shader_frag, r.tweaks_json FROM sketches k JOIN sketch_revisions r ON r.id = k.saved_revision_id AND r.sketch_id = k.id WHERE k.id = ?")
            .bind(item.sketchId).first<{ id: string; owner_id: string; title: string; note: string; category: string; saved_revision_id: string; shader_frag: string; tweaks_json: string }>();
          if (!sketch) return fail("Source shader not found", 404);
          if (sketch.owner_id === user.id) continue;
          if (!createSketch) return fail("Shader copying is unavailable", 500);
          const forkId = crypto.randomUUID();
          forkIds.push(forkId);
          const response = await createSketch(new Request(request.url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: forkId, title: sketch.title, note: sketch.note, category: sketch.category, shader: sketch.shader_frag, tweaks: sketch.tweaks_json, action: "fork", sourceSketchId: sketch.id, sourceRevisionId: sketch.saved_revision_id, visibility: "private", editableBy: "only_me", isDraft: false }),
          }));
          if (!response.ok) return response;
          await env.DB.prepare("UPDATE sketches SET thumbnail = (SELECT thumbnail FROM sketches WHERE id = ?), thumbnail_type = (SELECT thumbnail_type FROM sketches WHERE id = ?) WHERE id = ?")
            .bind(sketch.id, sketch.id, forkId).run();
          forks.set(sketch.id, forkId);
        }
        items = items.map(item => item && typeof item === "object" && forks.has(item.sketchId) ? { ...item, sketchId: forks.get(item.sketchId) } : item);
      }
      await env.DB.prepare("INSERT INTO demos (id, owner_id, section_id, class, title, source_demo_id, source_revision_id, thumbnail, thumbnail_type, thumbnail_manual, created_at, updated_at) SELECT ?, ?, ?, ?, ?, ?, ?, thumbnail, thumbnail_type, thumbnail_manual, ?, ? FROM demos WHERE id = ?")
        .bind(id, user.id, user.sectionId, user.className, source.title, body.action === "fork" ? row.id : null, body.action === "fork" ? body.revisionId ?? sourceRevision?.id ?? null : null, now, now, row.id).run();
      const response = await handleDemos(new Request(request.url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...draft, items, visibility: "private", editableBy: "only_me", sectionId: user.sectionId, className: user.className, title: body.action === "save_as" ? `${String(draft.title ?? source.title).slice(0, 113).trimEnd()} (Copy)` : draft.title ?? source.title, baseVersion: 0 }) }), env, user, [id], body.action);
      if (!response.ok) return response;
      copied = true;
      return new Response(response.body, { status: 201, headers: response.headers });
    } finally {
      if (!copied) await env.DB.batch([
        env.DB.prepare("DELETE FROM demos WHERE id = ?").bind(id),
        ...forkIds.map(forkId => env.DB.prepare("DELETE FROM sketches WHERE id = ? AND owner_id = ?").bind(forkId, user.id)),
      ]);
    }
  }
  if (parts.length === 2 && parts[1] === "public-link") {
    if (!canManageDemo(row, user)) return fail("Forbidden", 403);
    if (request.method === "POST") {
      const sketchIds = [...new Set((JSON.parse(row.items_json) as Array<{ sketchId: string | null }>).flatMap(item => item.sketchId ? [item.sketchId] : []))];
      const allowed = await allowedDemoSketches(env.DB, row.owner_id, sketchIds);
      if (sketchIds.some(id => !allowed.has(id))) return fail("This demo contains shaders that its owner is not allowed to use. Replace them before sharing.", 403);
      const publicLink = await createPublicLink(env.DB, "demo", row.id, row.short_id);
      return publicLink ? Response.json({ publicLink }) : fail("Demo not found", 404);
    }
    if (request.method === "DELETE") { await revokePublicLink(env.DB, "demo", row.id); return Response.json({ ok: true }); }
    return fail("Method not allowed", 405);
  }
  if (parts.length === 2 && parts[1] === "thumbnail") {
    if (request.method === "GET") {
      return demoThumbnail(env, row.id);
    }
    if (request.method === "PUT") {
      if (!canEditDemo(row, user)) return fail("Forbidden", 403);
      const mime = request.headers.get("content-type") ?? "";
      if (!["image/jpeg", "image/png", "image/webp"].includes(mime)) return fail("Invalid thumbnail");
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > 1000000) return fail("Thumbnail too large", 413);
      const manual = request.headers.get("X-Thumbnail-Manual") !== "false";
      await env.DB.prepare("UPDATE demos SET thumbnail = ?, thumbnail_type = ?, thumbnail_manual = ?, updated_at = ? WHERE id = ? AND (? = 1 OR thumbnail_manual = 0)").bind(bytes, mime, manual ? 1 : 0, new Date().toISOString(), row.id, manual ? 1 : 0).run();
      return Response.json({ ok: true });
    }
  }
  if (!creating && parts.length !== 1) return fail("Not found", 404);
  if (request.method === "GET") {
    const revisionId = new URL(request.url).searchParams.get("revision");
    if (!revisionId) return Response.json({ demo: summary(row, user) });
    const revision = await env.DB.prepare("SELECT data_json FROM demo_revisions WHERE id = ? AND demo_id = ?").bind(revisionId, row.id).first<{ data_json: string }>();
    if (!revision) return fail("Revision not found", 404);
    return Response.json({ demo: { ...summary(row, user), extraAudio: [null, null], ...JSON.parse(revision.data_json), historical: true, revisionId, editable: false, canRestore: canEditDemo(row, user) } });
  }
  if (request.method === "DELETE") {
    if (!canManageDemo(row, user)) return fail("Forbidden", 403);
    await env.DB.prepare("UPDATE demos SET deleted_at = COALESCE(deleted_at, ?), public_slug = NULL WHERE id = ?").bind(new Date().toISOString(), row.id).run();
    return Response.json({ ok: true });
  }
  if (!creating && request.method !== "PATCH") return fail("Method not allowed", 405);
  if (!canEditDemo(row, user)) return fail("Forbidden", 403);
  const body = creationBody ?? await request.json<Record<string, unknown>>();
  if (body.restoreRevisionId) {
    const revision = await env.DB.prepare("SELECT data_json FROM demo_revisions WHERE id = ? AND demo_id = ?").bind(body.restoreRevisionId, row.id).first<{ data_json: string }>();
    if (!revision) return fail("Revision not found", 404);
    Object.assign(body, { extraAudio: [null, null] }, JSON.parse(revision.data_json));
  }
  if (!creating && (!Number.isSafeInteger(body.baseVersion) || body.baseVersion !== (row.edit_version ?? 0))) return fail("This demo changed or this tab is running an older version of the app. Your changes are still unsaved. Reload to review the saved version before trying again.", 409);
  if (row.owner_id !== user.id && user.role === "student" && [
    ["visibility", row.visibility], ["editableBy", row.editable_by], ["sectionId", row.section_id], ["className", row.class],
  ].some(([key, value]) => body[key as string] !== undefined && body[key as string] !== value)) return fail("Only the owner or an admin can change demo permissions", 403);
  const duration = body.defaultDuration ?? row.default_duration;
  const render = body.render === undefined ? row.render_json ? JSON.parse(row.render_json) : null : body.render;
  if (render !== null) {
    if (!render || typeof render !== "object" || Array.isArray(render)) return fail("Invalid render settings");
    const settings = render as Record<string, unknown>;
    if (settings.aspect !== null && (typeof settings.aspect !== "number" || !Number.isFinite(settings.aspect) || settings.aspect < 0.1 || settings.aspect > 10)) return fail("Invalid aspect ratio");
    if (settings.downsample !== null && (typeof settings.downsample !== "number" || !Number.isFinite(settings.downsample) || settings.downsample < 0.1 || settings.downsample > 1)) return fail("Invalid custom resolution");
    if (settings.fixedResolution !== null && ![256, 512, 1024].includes(settings.fixedResolution as number)) return fail("Invalid fixed resolution");
  }
  const audio = body.audio === undefined ? row.audio_json ? JSON.parse(row.audio_json) : null : body.audio;
  const extraAudio = body.extraAudio === undefined ? JSON.parse(row.extra_audio_json ?? "[null,null]") : body.extraAudio;
  if (!Array.isArray(extraAudio) || extraAudio.length !== 2) return fail("Invalid demo audio tracks");
  for (const track of [audio, ...extraAudio]) {
    if (track === null) continue;
    if (!track || typeof track !== "object" || Array.isArray(track)) return fail("Invalid demo audio");
    const settings = track as Record<string, unknown>;
    if ([settings.startTime, settings.sourceOffset, settings.fadeInDuration, settings.fadeOutDuration].some(value => value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) || (settings.duration !== undefined && settings.duration !== null && (typeof settings.duration !== "number" || !Number.isFinite(settings.duration) || settings.duration < 0.25)) || (settings.fadeInOut !== undefined && typeof settings.fadeInOut !== "boolean")) return fail("Invalid demo audio clip settings");
    if ((settings.muted !== undefined && typeof settings.muted !== "boolean") || typeof settings.source !== "string" || settings.source.length > 4096 || typeof settings.loop !== "boolean" || typeof settings.volume !== "number" || !Number.isFinite(settings.volume) || settings.volume < 0 || settings.volume > 1 || typeof settings.bpm !== "number" || !Number.isFinite(settings.bpm) || settings.bpm < 1 || settings.bpm > 1000 || typeof settings.bpm_samples_delay !== "number" || !Number.isSafeInteger(settings.bpm_samples_delay) || settings.bpm_samples_delay < 0) return fail("Invalid demo audio settings");
  }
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
    if (item.downsample != null && (typeof item.downsample !== "number" || !Number.isFinite(item.downsample) || item.downsample < 0.1 || item.downsample > 1)) return fail("Invalid clip quality");
    if (item.maxResolution !== undefined && ![null, 600, 1024, 1280, 1920, 2160].includes(item.maxResolution)) return fail("Invalid clip maximum resolution");
    if (item.mutedAudioUniforms !== undefined && !validMutedAudioUniforms(item.mutedAudioUniforms)) return fail("Invalid muted sketch audio uniforms");
    if (item.audioOverrides !== undefined && !validSketchAudioOverrides(item.audioOverrides)) return fail("Invalid sketch audio settings");
    if (item.uniforms !== undefined) {
      if (!item.uniforms || typeof item.uniforms !== "object" || Array.isArray(item.uniforms) || Object.keys(item.uniforms).length > 512) return fail("Invalid demo uniforms");
      for (const [key, value] of Object.entries(item.uniforms)) {
        if (!key || key.length > 512 || ["__proto__", "constructor", "prototype"].includes(key)) return fail("Invalid demo uniform key");
        if (!(typeof value === "boolean" || (typeof value === "string" && value.length <= 4096) || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(v => typeof v === "number" && Number.isFinite(v))))) return fail("Invalid demo uniform value");
      }
    }
    if (item.keyframes !== undefined) {
      if (!item.keyframes || typeof item.keyframes !== "object" || Array.isArray(item.keyframes) || Object.keys(item.keyframes).length > 512) return fail("Invalid demo keyframes");
      for (const [key, frames] of Object.entries(item.keyframes)) {
        if (!key || key.length > 512 || ["__proto__", "constructor", "prototype"].includes(key) || !Array.isArray(frames) || frames.length > 10000) return fail("Invalid demo keyframes");
        const frameIds = new Set<string>();
        const times = new Set<number>();
        for (const frame of frames) {
          if (!frame || typeof frame.id !== "string" || !frame.id || frame.id.length > 128 || frameIds.has(frame.id) || typeof frame.time !== "number" || !Number.isFinite(frame.time) || frame.time < 0 || times.has(frame.time) || !["linear", "linear-with-easing", "hold", "ease-in", "ease-out", "ease-in-out"].includes(frame.interpolation)) return fail("Invalid demo keyframe");
          const value = frame.value;
          if (!(typeof value === "boolean" || (typeof value === "string" && value.length <= 4096) || (typeof value === "number" && Number.isFinite(value)) || (Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(v => typeof v === "number" && Number.isFinite(v))))) return fail("Invalid demo uniform value");
          frameIds.add(frame.id);
          times.add(frame.time);
        }
      }
    }
    ids.add(item.id);
  }
  const sketchIds = [...new Set(items.flatMap(item => item.sketchId ? [item.sketchId as string] : []))];
  for (const userId of new Set([user.id, row.owner_id])) {
    const allowed = await allowedDemoSketches(env.DB, userId, sketchIds);
    if (sketchIds.some(id => !allowed.has(id))) return fail("Demos can only use your own shaders, Teacher's Shaders, or Class Showcase shaders from the same section as both you and the demo owner.", 403);
  }
  const visibility = body.visibility ?? row.visibility;
  const editableBy = body.editableBy ?? row.editable_by;
  if (!["private", "class", "professor"].includes(String(visibility)) || !["only_me", "everyone"].includes(String(editableBy))) return fail("Invalid permissions");
  if (visibility === "professor" && row.visibility !== "professor" && user.role === "student") return fail("Only an admin can publish to Teacher's Demos", 403);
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
  if (user.role === "visitor" && visibility !== "private" && (
    visibility !== row.visibility || editableBy !== row.editable_by
  )) return fail("Forbidden", 403);
  const category = String(body.category ?? row.category).trim().slice(0, 120);
  if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return fail("Category not found");
  const statement = env.DB.prepare("UPDATE demos SET title = ?, note = ?, category = ?, visibility = ?, editable_by = ?, section_id = ?, class = ?, default_duration = ?, items_json = ?, fade_in_duration = ?, fade_out_duration = ?, updated_at = ?, audio_json = ?, render_json = ?, extra_audio_json = ?, edit_version = edit_version + 1 WHERE id = ? AND edit_version = ?")
    .bind(String(body.title ?? row.title).trim().slice(0, 120) || "Untitled Demo", String(body.note ?? row.note).slice(0, 4000), category, visibility, editableBy, sectionId, className, duration, JSON.stringify(items.map(item => ({ ...(item.downsample != null ? { downsample: item.downsample, ...(item.maxResolution !== undefined ? { maxResolution: item.maxResolution } : {}) } : {}), id: item.id, sketchId: item.sketchId, duration: item.duration, ...(item.fadeInDuration > 0 ? { fadeInDuration: item.fadeInDuration } : {}), ...(item.fadeOutDuration > 0 ? { fadeOutDuration: item.fadeOutDuration } : {}), ...(item.uniforms ? { uniforms: item.uniforms } : {}), ...(item.audioOverrides ? { audioOverrides: item.audioOverrides } : {}), ...(item.mutedAudioUniforms?.length ? { mutedAudioUniforms: item.mutedAudioUniforms } : {}), ...(item.keyframes ? { keyframes: item.keyframes } : {}) }))), fadeIn, fadeOut, new Date().toISOString(), audio === null ? null : JSON.stringify(audio), render === null ? null : JSON.stringify(render), JSON.stringify(extraAudio), row.id, row.edit_version ?? 0);
  const statements = [
    statement,
    revisionStatement(env, row.id, (row.edit_version ?? 0) + 1, creating ? "create" : initialAction ?? (body.restoreRevisionId ? "restore" : "save"), user.id),
  ];
  if (!legacyVideo) statements.push(enqueueExports(env.DB, row.id));
  if (creating) statements.unshift(env.DB.prepare("INSERT INTO demos (id, owner_id, section_id, class, title, created_at, updated_at, default_duration, fade_in_duration, fade_out_duration, render_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, user.id, user.sectionId, user.className, row.title, now, now, DEMO_DEFAULT_DURATION, DEMO_DEFAULT_FADE_IN, DEMO_DEFAULT_FADE_OUT, row.render_json));
  const results = await env.DB.batch(statements);
  const result = results[creating ? 1 : 0];
  if (!result.meta.changes) return fail("This demo changed while saving. Your changes are still unsaved. Reload to review the saved version.", 409);
  const updated = await env.DB.prepare(`${demoQuery} WHERE d.id = ?`).bind(row.id).first<DemoRow>();
  return Response.json({ demo: summary(updated!, user) }, { status: creating ? 201 : 200 });
}
