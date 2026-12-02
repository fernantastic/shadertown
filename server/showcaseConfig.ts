import { effectiveRole } from "./userRoles";
import { streamCustomerHost, streamRequest } from "./showcaseStream";
import { legacyVideo } from "./showcaseExports";
import type { AppUser, Env } from "../functions/api/[[path]]";
import { parseShowcasePlaybackSlug } from "../src/publicLinks";
import { defaultShowcaseSettings, validShowcaseDuration, validShowcaseAspect, validShowcaseQuality, showcaseEntryKey, type PublicShowcase, type PublicShowcaseGroup, type PublicShowcaseItem, type ShowcaseCatalogItem, type ShowcaseConfig, type ShowcaseMoment, type ShowcaseQueueEntry } from "../src/showcaseConfig";

interface ConfigRow {
  version: number;
  moments_json: string;
  queue_json: string;
  settings_json: string;
}

const configColumns = "version, moments_json, queue_json, settings_json";

function readConfig(row: ConfigRow): ShowcaseConfig {
  return {
    version: row.version,
    moments: JSON.parse(row.moments_json),
    queue: JSON.parse(row.queue_json),
    settings: { ...defaultShowcaseSettings, ...JSON.parse(row.settings_json) },
  };
}

export const showcasePublisherCondition = `publisher.showcase_public_slug = ? AND (${effectiveRole("publisher")}) = 'admin'`;

export function showcasePlaybackCondition(alias: "k" | "d"): string {
  const kind = alias === "k" ? "sketch" : "demo";
  return `${alias}.deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM showcase_config config, json_each(config.queue_json) entry
    WHERE config.id = 1 AND json_extract(entry.value, '$.kind') = '${kind}'
      AND json_extract(entry.value, '$.id') = ${alias}.id
      AND COALESCE(json_extract(entry.value, '$.skipped'), 0) = 0
  )`;
}

const headers = { "Cache-Control": "private, no-store" };
const videoPrefix = "showcase/";
const videoSuffix = "-1920x1080-10.mp4";

function showcaseVideoKey(shortId: string): string {
  return `${videoPrefix}${shortId}${videoSuffix}`;
}

async function videoKey(env: Env, shortId: string) {
  if (legacyVideo) return showcaseVideoKey(shortId);
  return env.DB.prepare("SELECT object_key FROM showcase_video_exports JOIN demos ON demos.id = demo_id WHERE short_id = ?").bind(shortId).first<string>("object_key");
}

async function showcaseVideoIds(env: Env, includeStream = true): Promise<Set<string>> {
  if (!legacyVideo) {
    const rows = await env.DB.prepare("SELECT short_id FROM demos JOIN showcase_video_exports ON demo_id = demos.id WHERE error IS NULL AND (object_key IS NOT NULL OR (? AND stream_uid IS NOT NULL))")
      .bind(Number(includeStream && Boolean(streamCustomerHost(env)))).all<{ short_id: string }>();
    return new Set(rows.results.map(row => row.short_id));
  }
  const bucket = env.VIDEO_EXPORTS;
  const ids = new Set<string>();
  if (!bucket) return ids;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: videoPrefix, delimiter: "/", cursor });
    for (const { key, size } of page.objects) {
      if (size > 0 && key.endsWith(videoSuffix)) ids.add(key.slice(videoPrefix.length, -videoSuffix.length));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return ids;
}

function fail(error: string, status: number): Response {
  return Response.json({ error }, { status, headers });
}

export async function checkShowcaseVideo(env: Env, user: AppUser, shortId: string): Promise<Response> {
  if (user.role !== "admin") return fail("Forbidden", 403);
  if (!env.VIDEO_EXPORTS) return fail("Video export storage is unavailable", 503);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(shortId)) return fail("Invalid demo ID", 400);

  if (!legacyVideo) {
    const exported = await env.DB.prepare(`SELECT j.error, j.stream_uid FROM showcase_video_exports j
      JOIN demos d ON d.id = j.demo_id WHERE d.short_id = ?`).bind(shortId).first<{ error: string | null; stream_uid: string | null }>();
    if (exported && exported.error !== null) return Response.json({ status: "invalid" }, { headers });
    if (exported?.stream_uid && streamCustomerHost(env)) return Response.json({ status: "ready" }, { headers });
  }
  const key = await videoKey(env, shortId);
  if (!key) return Response.json({ status: "missing" }, { headers });
  const object = await env.VIDEO_EXPORTS.head(key);
  if (!object) return Response.json({ status: "missing" }, { headers });
  if (object.size < 16) return Response.json({ status: "invalid" }, { headers });
  const video = await env.VIDEO_EXPORTS.get(key, { range: { offset: 0, length: 16 }, onlyIf: { etagMatches: object.etag } });
  if (!video || !("body" in video)) return fail("Video changed during the check", 409);
  const bytes = new Uint8Array(await video.arrayBuffer());
  const boxSize = bytes.length === 16 ? new DataView(bytes.buffer).getUint32(0) : 0;
  const valid = boxSize >= 16 && boxSize <= object.size && String.fromCharCode(...bytes.subarray(4, 8)) === "ftyp";
  return Response.json({ status: valid ? "ready" : "invalid" }, { headers });
}

async function showcaseVideoDemo(env: Env, slug: string) {
  const link = parseShowcasePlaybackSlug(slug);
  if (!link) return null;
  return env.DB.prepare(`
    SELECT d.id, d.short_id, video.error,
      CASE WHEN video.stream_uid IS NOT NULL AND video.master_revision = video.published_revision
        THEN video.master_key END AS published_master_key
    FROM demos d
    JOIN users publisher ON ${showcasePublisherCondition}
    JOIN showcase_config config ON config.id = 1
    LEFT JOIN showcase_video_exports video ON video.demo_id = d.id
    WHERE d.short_id = ? AND ${showcasePlaybackCondition("d")}
      AND (video.stream_uid IS NOT NULL OR json_type(config.settings_json, '$.playDemoVideo') = 'true')
  `).bind(link[1], env.ATPROTO_ADMIN_DID ?? null, link[2]).first<{ id: string; short_id: string; published_master_key: string | null; error: string | null }>();
}

export async function serveShowcaseStream(env: Env, slug: string): Promise<Response> {
  if (!streamCustomerHost(env)) return fail("Showcase video unavailable", 404);
  const demo = await showcaseVideoDemo(env, slug);
  if (!demo) return fail("Showcase video unavailable", 404);
  return demoVideoResponse(env, demo.id, demo.short_id);
}

export async function demoVideoResponse(env: Env, id: string, shortId: string, request?: Request, includeMaster = false): Promise<Response> {
  const mode = request && new URL(request.url).searchParams;
  const exported = legacyVideo && request ? null : await env.DB.prepare("SELECT stream_uid, master_key, error FROM showcase_video_exports WHERE demo_id = ?")
    .bind(id).first<{ stream_uid: string | null; master_key: string | null; error: string | null }>();
  if (exported && exported.error !== null) return fail("Video export failed", 409);
  const master = includeMaster ? exported?.master_key : null;
  if (request && mode?.has("master")) {
    return master && env.VIDEO_EXPORTS ? serveMp4(request, env.VIDEO_EXPORTS, master) : fail("Video unavailable", 404);
  }
  if (mode && mode.has("file")) {
    const key = await videoKey(env, shortId);
    return key && env.VIDEO_EXPORTS ? serveMp4(request, env.VIDEO_EXPORTS, key) : fail("Video unavailable", 404);
  }
  let url: URL | null = null;
  let masterUrl: URL | null = null;
  if (request && master && env.VIDEO_EXPORTS && (await env.VIDEO_EXPORTS.head(master))?.size) {
    masterUrl = new URL(request.url);
    masterUrl.search = "?master";
  }
  const uid = exported?.stream_uid;
  const host = streamCustomerHost(env);
  if (uid && host) {
    const signed = await streamRequest<{ token: string }>(env, uid + "/token", "POST").catch(error => {
      if (!masterUrl) throw error;
      return null;
    });
    if (signed) {
      url = new URL("/" + encodeURIComponent(signed.token) + "/iframe", "https://" + host);
      url.searchParams.set("controls", request ? "true" : "false");
      if (request) url.searchParams.set("autoplay", "true");
    }
  } else if (request && env.VIDEO_EXPORTS) {
    const key = await videoKey(env, shortId);
    if (key && (await env.VIDEO_EXPORTS.head(key))?.size) {
      url = new URL(request.url);
      url.search = "?file";
    }
  }
  if (mode && mode.has("open")) return url ? new Response(null, { status: 302, headers: { ...headers, Location: url.href } }) : fail("Video unavailable", 404);
  return Response.json({ url: url?.href ?? null, masterUrl: masterUrl?.href ?? null }, { headers });
}

export async function serveShowcaseMaster(request: Request, env: Env, token: string): Promise<Response> {
  if (legacyVideo || !env.VIDEO_EXPORTS || !/^[a-f0-9-]{36}$/.test(token)) return fail("Video unavailable", 404);
  const key = await env.DB.prepare(`SELECT master_key FROM showcase_video_exports JOIN demos ON demos.id = demo_id
    WHERE demos.deleted_at IS NULL AND master_token = ? AND master_expires > unixepoch() AND master_revision = revision`).bind(token).first<string>("master_key");
  return key ? serveMp4(request, env.VIDEO_EXPORTS, key) : fail("Video unavailable", 404);
}

export async function serveShowcaseVideo(request: Request, env: Env, slug: string): Promise<Response> {
  const bucket = env.VIDEO_EXPORTS;
  const demo = await showcaseVideoDemo(env, slug);
  if (!demo || !bucket) return fail("Showcase video unavailable", 404);
  if (demo.error !== null) return fail("Video export failed", 409);

  if (demo.published_master_key) {
    const response = await serveMp4(request, bucket, demo.published_master_key);
    if (response.status !== 404) return response;
  }
  const key = await videoKey(env, demo.short_id);
  if (!key) return fail("Showcase video unavailable", 404);
  return serveMp4(request, bucket, key);
}

export async function serveMp4(request: Request, bucket: R2Bucket, key: string): Promise<Response> {
  const object = await bucket.head(key);
  if (!object?.size) return fail("Showcase video unavailable", 404);
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "video/mp4");
  responseHeaders.set("Accept-Ranges", "bytes");
  responseHeaders.set("ETag", object.httpEtag);
  let offset = 0;
  let length = object.size;
  let status = 200;
  const rangeHeader = request.headers.get("Range");
  const ifRange = request.headers.get("If-Range");
  const range = request.method === "GET" && (!ifRange || ifRange === object.httpEtag)
    ? /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader ?? "") : null;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, object.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(object.size - 1, Number(range[2])) : object.size - 1;
    if (start > end || (!range[1] && Number(range[2]) === 0)) {
      responseHeaders.set("Content-Range", `bytes */${object.size}`);
      return new Response(null, { status: 416, headers: responseHeaders });
    }
    offset = start;
    length = end - start + 1;
    status = 206;
    responseHeaders.set("Content-Range", `bytes ${start}-${end}/${object.size}`);
  }
  responseHeaders.set("Content-Length", String(length));
  if (request.method === "HEAD") return new Response(null, { headers: responseHeaders });
  const video = await bucket.get(key, {
    onlyIf: { etagMatches: object.etag },
    range: status === 206 ? { offset, length } : undefined,
  });
  if (!video || !("body" in video)) return fail("Showcase video unavailable", 404);
  return new Response(video.body, { status, headers: responseHeaders });
}

export function validMoment(value: unknown): value is ShowcaseMoment {
  if (!value || typeof value !== "object") return false;
  const moment = value as Partial<ShowcaseMoment>;
  return typeof moment.id === "string" && moment.id.length > 0 && moment.id.length <= 128
    && typeof moment.title === "string" && moment.title.trim().length > 0 && moment.title.length <= 120
    && (moment.label === undefined || typeof moment.label === "string" && moment.label.length <= 120)
    && typeof moment.description === "string" && moment.description.length <= 4000
    && (moment.minimumPieces === undefined || Number.isSafeInteger(moment.minimumPieces) && moment.minimumPieces >= 0);
}

function validEntry(value: unknown): value is ShowcaseQueueEntry {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ShowcaseQueueEntry>;
  return (entry.kind === "moment" || entry.kind === "sketch" || entry.kind === "demo")
    && typeof entry.id === "string" && entry.id.length > 0 && entry.id.length <= 128
    && (entry.skipped === undefined || (entry.kind !== "moment" && typeof entry.skipped === "boolean"))
    && (entry.aspect === undefined || (entry.kind !== "moment" && validShowcaseAspect(entry.aspect)))
    && (entry.quality === undefined || (entry.kind !== "moment" && validShowcaseQuality(entry.quality)));
}

export async function loadPublicShowcase(env: Env, token: string): Promise<Response> {
  const row = await env.DB.prepare(`
    SELECT ${configColumns} FROM showcase_config config
    JOIN users publisher ON ${showcasePublisherCondition} WHERE config.id = 1
  `).bind(token, env.ATPROTO_ADMIN_DID ?? null).first<ConfigRow>();
  if (!row) return fail("Showcase link unavailable", 404);

  const { results } = await env.DB.prepare(`
    WITH items(kind, id, shortId, title, ownerName, ownerUsername, sectionId, sectionName, note, thumbnailUrl, hasStreamVideo, savedAt) AS (
      SELECT 'sketch', k.id, k.short_id, k.title, u.display_name, COALESCE(u.atproto_handle, u.username), u.section_id, s.name, k.note, '/api/public/' || 'showcase.' || ? || '.' || k.short_id || '/thumbnail', 0, k.saved_at
      FROM sketches k JOIN users u ON u.id = k.owner_id LEFT JOIN sections s ON s.id = u.section_id
      WHERE ${showcasePlaybackCondition("k")}
      UNION ALL
      SELECT 'demo', d.id, d.short_id, d.title, u.display_name, COALESCE(u.atproto_handle, u.username), u.section_id, s.name, d.note, '/api/public-demos/' || 'showcase.' || ? || '.' || d.short_id || '/thumbnail', video.error IS NULL AND video.stream_uid IS NOT NULL, d.updated_at
      FROM demos d JOIN users u ON u.id = d.owner_id LEFT JOIN sections s ON s.id = u.section_id
      LEFT JOIN showcase_video_exports video ON video.demo_id = d.id
      WHERE ${showcasePlaybackCondition("d")}
    )
    SELECT kind, id, shortId, title, ownerName, ownerUsername, sectionId, sectionName, note, thumbnailUrl, hasStreamVideo FROM items
    WHERE EXISTS (SELECT 1 FROM users publisher WHERE ${showcasePublisherCondition})
    ORDER BY savedAt DESC, kind, id
  `).bind(token, token, token, env.ATPROTO_ADMIN_DID ?? null).all<Omit<PublicShowcaseItem, "hasStreamVideo"> & { hasStreamVideo: number }>();

  const config = readConfig(row);
  const videos = config.settings.playDemoVideo
    ? await showcaseVideoIds(env, false).catch(() => new Set<string>()) : new Set<string>();
  const streamAvailable = Boolean(streamCustomerHost(env));
  const moments = new Map(config.moments.map(moment => [moment.id, moment]));
  const items = new Map(results.map(item => [showcaseEntryKey(item), item]));
  let current: PublicShowcaseGroup = { moment: null, items: [] };
  const groups = [current];
  for (const entry of config.queue) {
    if (entry.kind === "moment") {
      const moment = moments.get(entry.id);
      if (!moment) continue;
      current = { moment, items: [] };
      groups.push(current);
    } else if (!entry.skipped) {
      const item = items.get(showcaseEntryKey(entry));
      if (item) current.items.push({
        ...item,
        aspect: entry.aspect,
        quality: entry.quality,
        hasStreamVideo: streamAvailable && Boolean(item.hasStreamVideo),
        hasVideo: item.kind === "demo" && videos.has(item.shortId),
      });
    }
  }
  const payload: PublicShowcase = { settings: config.settings, groups: groups.filter(group => group.items.length) };
  return Response.json(payload, { headers });
}

export async function handleShowcaseConfig(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return fail("Forbidden", 403);
  if (request.method === "GET") {
    const config = await env.DB.prepare(`SELECT ${configColumns} FROM showcase_config WHERE id = 1`).first<ConfigRow>();
    if (!config) return fail("Showcase configuration unavailable", 503);
    const { results: catalog } = await env.DB.prepare(`
      WITH catalog(kind, id, shortId, title, ownerName, category, thumbnailUrl, savedAt, sourceSketchTitle, ownerId, visibility, editableBy, sectionId, sectionName, playbackDuration) AS (
        SELECT 'sketch', k.id, k.short_id, k.title, u.display_name, k.category,
               '/api/sketches/' || k.id || '/thumbnail', COALESCE(k.saved_at, k.created_at), p.title, k.owner_id, k.visibility, k.editable_by, u.section_id, s.name, NULL
        FROM sketches k
        JOIN users u ON u.id = k.owner_id
        LEFT JOIN sections s ON s.id = u.section_id
        LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
        WHERE k.deleted_at IS NULL
        UNION ALL
        SELECT 'demo', d.id, d.short_id, d.title, u.display_name, d.category,
               '/api/demos/' || d.id || '/thumbnail', d.updated_at, NULL, d.owner_id, d.visibility, d.editable_by, u.section_id, s.name,
               MAX(5, (SELECT COALESCE(SUM(COALESCE(json_extract(item.value, '$.duration'), d.default_duration)), 0) FROM json_each(d.items_json) item))
        FROM demos d JOIN users u ON u.id = d.owner_id LEFT JOIN sections s ON s.id = u.section_id WHERE d.deleted_at IS NULL
      )
      SELECT kind, id, shortId, title, ownerName, savedAt AS updatedAt, sectionId, sectionName, playbackDuration, category, thumbnailUrl, sourceSketchTitle, visibility, editableBy,
             ownerId = ? AS owned
      FROM catalog
      ORDER BY savedAt DESC, kind, id
    `).bind(user.id).all<Omit<ShowcaseCatalogItem, "owned"> & { owned: number }>();
    const videos = await showcaseVideoIds(env).catch(() => new Set<string>());
    return Response.json({
      ...readConfig(config), catalog: catalog.map(item => ({
        ...item, owned: Boolean(item.owned), hasVideo: item.kind === "demo" && videos.has(item.shortId ?? item.id),
      })),
    }, { headers });
  }
  if (request.method !== "PUT") return fail("Method not allowed", 405);
  const body = await request.json<Partial<ShowcaseConfig>>().catch(() => null);
  if (!body || !Number.isSafeInteger(body.version) || !Array.isArray(body.moments) || !body.moments.every(validMoment)
    || !Array.isArray(body.queue) || !body.queue.every(validEntry)) return fail("Invalid showcase configuration", 400);
  const settings = body.settings;
  if (!validShowcaseDuration(settings?.itemDuration) || !validShowcaseDuration(settings?.momentDuration)) {
    return fail("Invalid showcase durations", 400);
  }
  if (settings.playDemoVideo !== undefined && typeof settings.playDemoVideo !== "boolean") return fail("Invalid showcase video setting", 400);
  const savedSettings = { itemDuration: settings.itemDuration, momentDuration: settings.momentDuration, playDemoVideo: settings.playDemoVideo === true };
  const ids = new Set(body.moments.map(moment => moment.id));
  const keys = new Set(body.queue.map(showcaseEntryKey));
  if (ids.size !== body.moments.length || keys.size !== body.queue.length
    || body.queue.some(entry => entry.kind === "moment" && !ids.has(entry.id))) return fail("Invalid showcase queue", 400);
  const moments = body.moments.map(({ id, title, label, description, minimumPieces }) =>
    ({ id, title: title.trim(), label: label?.trim() ?? "", description, minimumPieces: minimumPieces ?? 0 }));
  const queue = body.queue.map(({ kind, id, skipped, aspect, quality }) =>
    kind === "moment" ? { kind, id } : { kind, id, skipped: skipped === true, aspect, quality });
  const saved = await env.DB.prepare(`
    UPDATE showcase_config SET version = version + 1, moments_json = ?, queue_json = ?, settings_json = ?
    WHERE id = 1 AND version = ? RETURNING version
  `).bind(JSON.stringify(moments), JSON.stringify(queue), JSON.stringify(savedSettings), body.version).first<{ version: number }>();
  if (!saved) return fail("The showcase was changed by another editor. Reopen the editor to load the latest version.", 409);
  return Response.json(saved, { headers });
}
