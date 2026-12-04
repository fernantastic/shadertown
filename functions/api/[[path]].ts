import { studioJetstream } from "../../server/studioJetstream";
import { activeStudioRender, studioMasterKey, studioRenderAction, studioShowcaseVideo, studioShowcaseVideoLink, studioVideoReady } from "../../server/studioRenderJobs";
import { isStudioPublication, serveStudioPublication, serveStudioPublicationAsset, studioSnapshot } from "../../server/studioPublications";
import site from "../../site.config.json" with { type: "json" };
import { atprotoOAuthMetadata, clearStudioSession, finishAtprotoLogin, hasStudioCookie, studioIdentity, isLegacyAdministrator, requiredMembershipSpace, startAtprotoLogin, workspaceOrigin, type AtprotoAuthEnv } from "../../server/atprotoAuth";
import { studioRoute, studioUser } from "../../server/studioRoutes";
import { studioSketchPrefix } from "../../src/studioIds";
import { connectWorkspace, exportWorkspacePage, syncWorkspace, workspaceStatus } from "../../server/workspaceSync";
import { manageWorkspaceMembers } from "../../server/workspaceMembership";
import { handleShowcaseRunner, showcaseMasterKey } from "../../server/showcaseRunner";
import { parseShowcasePlaybackSlug } from "../../src/publicLinks";
import { exportQueue, exportScope, legacyVideo } from "../../server/showcaseExports";
import { checkShowcaseVideo, serveShowcaseMaster, serveShowcaseStream, handleShowcaseConfig, loadPublicShowcase, serveShowcaseVideo, showcasePlaybackCondition, showcasePublisherCondition } from "../../server/showcaseConfig";
import { effectiveRole } from "../../server/userRoles";
import { proxyAudioSource } from "../../server/audioSource";
import { demoSketchCondition, demoSketchWhere } from "../../server/demoSketches";
import { handleDemos, handlePublicDemo, demoThumbnail } from "../../server/demos";
import { createPublicLink as createSharedPublicLink, publicLinkToken, revokePublicLink as revokeSharedPublicLink } from "../../server/publicLinks";
import legacyLibraryManifest from "../../src/shaderlibrary/assets/shaderlibrary-assets.json";
import { inferTextureChannel, inferTextureItemId } from "../../src/shaderlibrary/utils/textureMetadata";

export interface Env extends AtprotoAuthEnv {
  ROOMS: DurableObjectNamespace;
  TEXTURES: R2Bucket;
  VIDEO_EXPORTS?: R2Bucket;
  STREAM_API_TOKEN?: string;
  STREAM_ACCOUNT_ID?: string;
  STREAM_CUSTOMER_HOST?: string;
  SHOWCASE_RUNNER_TOKEN?: string;
  ATPROTO_WORKSPACE_SYNC_TOKEN?: string;
}

export interface AppUser {
  id: string;
  username: string;
  displayName: string;
  role: "student" | "admin" | "visitor";
  sectionId: string | null;
  sectionName: string | null;
  className: string;
}

interface SketchRow {
  id: string;
  short_id: string;
  owner_id: string;
  section_id: string | null;
  title: string;
  visibility: "private" | "class" | "professor";
  editable_by: "only_me" | "everyone";
  is_draft: number;
  class: string;
  current_revision_id: string;
  saved_revision_id: string;
  saved_at: string;
  source_sketch_id: string | null;
  public_slug: string | null;
  source_title?: string | null;
  source_type?: "online" | "bundled" | null;
  created_at: string;
  updated_at: string;
  note: string;
  category: string;
  owner_name?: string;
  section_name?: string | null;
  room_id?: string | null;
  room_archived_at?: string | null;
  purpose: "party" | null;
}

interface ProvenanceRow {
  ancestor_id: string;
  depth: number;
  source_type: "online" | "bundled";
  title: string;
  owner_name: string;
  source_created_at: string | null;
  forked_at: string;
}

const encoder = new TextEncoder();
const sessionCookie = `${site.slug}_session`;

function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(data, { status, headers });
}

function error(message: string, status = 400, headers?: HeadersInit): Response {
  return json({ error: message }, status, headers);
}

const texturePrefix = "library/";
const texturePacksKey = "library-packs.json";
const textureIndexKey = "library-index.json";

interface LibraryPack {
  id: string;
  keyspace: string;
  title: string;
  author: string;
  url: string;
  license: string;
  tags: string[];
  requiresNotice?: string;
}

interface LibraryTexture {
  id: string;
  key: string;
  category: string;
  name: string;
  size: number;
  uploaded: string;
  previewUrl: string;
  variants: Record<string, string>;
  variantSizes: Record<string, number>;
  format: "webp" | "jpg" | "png" | "avif" | "hdr";
  packId: string;
  colorSpace: "srgb" | "data";
  tiling: boolean;
  source: string;
  storage: "managed" | "legacy";
  itemId?: string;
  channel?: string;
}

interface LibraryIndex {
  version: 1;
  revision: string;
  generated: string;
  textures: LibraryTexture[];
  packs: LibraryPack[];
}

interface LegacyLibraryManifest {
  baseUrl: string;
  packs: Record<string, Omit<LibraryPack, "id">>;
  assets: Record<string, {
    pack: string;
    colorSpace: "srgb" | "data";
    tiling: boolean;
    variants: Record<string, Array<{ w: number; path: string }>>;
  }>;
}

function textureName(value: string): string {
  return value.toLowerCase().trim().replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100);
}

function textureCategory(value: string): string {
  return textureName(value).slice(0, 50);
}

async function legacyLibraryPacks(env: Env): Promise<Record<string, LibraryPack>> {
  const object = await env.TEXTURES.get(texturePacksKey);
  if (!object) return {};
  return object.json<Record<string, LibraryPack>>().catch(() => ({}));
}

async function readLibraryIndex(env: Env): Promise<{ index: LibraryIndex; etag: string } | null> {
  const object = await env.TEXTURES.get(textureIndexKey);
  if (!object) return null;
  try {
    const index = await object.json<LibraryIndex>();
    if (index.version !== 1 || !Array.isArray(index.textures) || !Array.isArray(index.packs)) return null;
    for (const texture of index.textures) {
      texture.storage ??= "managed";
      texture.itemId ??= inferTextureItemId(texture.name);
      texture.channel ??= inferTextureChannel(texture.name);
    }
    return { index, etag: object.etag };
  } catch {
    return null;
  }
}

async function scanLibraryIndex(env: Env, existingPacks?: LibraryPack[]): Promise<LibraryIndex> {
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.TEXTURES.list({ prefix: texturePrefix, cursor, include: ["customMetadata"] });
    objects.push(...page.objects.filter((object) => /\.(webp|jpe?g|png|hdr)$/i.test(object.key)));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const grouped = new Map<string, { category: string; name: string; size: number; uploaded: Date; variants: Record<string, string>; variantSizes: Record<string, number>; format: "webp" | "jpg" | "png" | "hdr"; packId: string; colorSpace: "srgb" | "data"; tiling: boolean; source: string; itemId: string; channel: string }>();
  for (const object of objects) {
    const relative = object.key.slice(texturePrefix.length);
    const slash = relative.indexOf("/");
    if (slash < 1) continue;
    const category = relative.slice(0, slash);
    const filename = relative.slice(slash + 1);
    const match = filename.match(/^(.*)@(preview|2048|4096|hdr)\.(webp|jpe?g|png|hdr)$/i);
    const name = match?.[1] ?? filename.replace(/\.(webp|jpe?g|png|hdr)$/i, "");
    const variant = match?.[2]?.toLowerCase() ?? "2048";
    const matchedFormat = match?.[3]?.toLowerCase().replace("jpeg", "jpg");
    const format: "webp" | "jpg" | "png" | "hdr" = matchedFormat === "jpg" || matchedFormat === "png" || matchedFormat === "hdr" ? matchedFormat : "webp";
    const id = `${category}/${name}`;
    const metadata = object.customMetadata ?? {};
    const texture = grouped.get(id) ?? { category, name, size: 0, uploaded: object.uploaded, variants: {}, variantSizes: {}, format, packId: metadata.packId ?? "", colorSpace: metadata.colorSpace === "data" ? "data" : "srgb", tiling: metadata.tiling === "true", source: metadata.source ?? "", itemId: metadata.itemId ?? inferTextureItemId(name), channel: metadata.channel ?? inferTextureChannel(name) };
    texture.size += object.size;
    if (object.uploaded > texture.uploaded) {
      texture.uploaded = object.uploaded;
      texture.format = format;
    }
    texture.variants[variant] = `/api/assets/${object.key}?v=${object.uploaded.getTime()}`;
    texture.variantSizes[variant] = object.size;
    grouped.set(id, texture);
  }
  const textures = [...grouped.entries()].map(([id, texture]) => ({
    id,
    key: `${id}.png`,
    category: texture.category,
    name: texture.name,
    size: texture.size,
    uploaded: texture.uploaded.toISOString(),
    previewUrl: texture.variants.preview ?? texture.variants["2048"] ?? texture.variants["4096"] ?? texture.variants.hdr,
    variants: texture.variants,
    variantSizes: texture.variantSizes,
    format: texture.format,
    packId: texture.packId,
    colorSpace: texture.colorSpace,
    tiling: texture.tiling,
    source: texture.source,
    storage: "managed" as const,
    itemId: texture.itemId,
    channel: texture.channel,
  }));
  textures.sort((a, b) => a.key.localeCompare(b.key));
  const now = new Date().toISOString();
  const packs = existingPacks ?? Object.values(await legacyLibraryPacks(env));
  return { version: 1, revision: crypto.randomUUID(), generated: now, textures, packs: [...packs].sort((a, b) => a.title.localeCompare(b.title)) };
}

async function writeLibraryIndex(env: Env, index: LibraryIndex, etag?: string): Promise<boolean> {
  index.revision = crypto.randomUUID();
  index.generated = new Date().toISOString();
  const result = await env.TEXTURES.put(textureIndexKey, JSON.stringify(index), {
    httpMetadata: { contentType: "application/json", cacheControl: "public, max-age=60, stale-while-revalidate=300" },
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
  });
  return result !== null;
}

async function updateLibraryIndex(env: Env, update: (index: LibraryIndex) => void): Promise<LibraryIndex> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const stored = await readLibraryIndex(env);
    const index = structuredClone(stored?.index ?? await scanLibraryIndex(env));
    update(index);
    index.textures.sort((a, b) => a.key.localeCompare(b.key));
    index.packs.sort((a, b) => a.title.localeCompare(b.title));
    const etag = stored?.etag ?? (await env.TEXTURES.head(textureIndexKey))?.etag;
    if (await writeLibraryIndex(env, index, etag)) return index;
  }
  throw new Error("Library index changed concurrently");
}

async function libraryPacks(env: Env): Promise<Record<string, LibraryPack>> {
  const stored = await readLibraryIndex(env);
  const packs = stored?.index.packs ?? Object.values(await legacyLibraryPacks(env));
  return Object.fromEntries(packs.map((pack) => [pack.id, pack]));
}

async function saveLibraryPack(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const id = textureName(String(body.id ?? ""));
  const keyspace = textureCategory(String(body.keyspace ?? ""));
  const title = String(body.title ?? "").trim().slice(0, 160);
  if (!id || id !== body.id || !keyspace || !title) return error("Pack ID, keyspace, and title are required");
  const pack: LibraryPack = {
    id,
    keyspace,
    title,
    author: String(body.author ?? "").trim().slice(0, 200),
    url: String(body.url ?? "").trim().slice(0, 500),
    license: String(body.license ?? "").trim().slice(0, 100),
    tags: Array.isArray(body.tags) ? body.tags.map(String).map((tag) => tag.trim()).filter(Boolean).slice(0, 30) : [],
  };
  const notice = String(body.requiresNotice ?? "").trim().slice(0, 2000);
  if (notice) pack.requiresNotice = notice;
  const packs = await libraryPacks(env);
  packs[id] = pack;
  await env.TEXTURES.put(texturePacksKey, JSON.stringify(packs), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
  await updateLibraryIndex(env, (index) => {
    index.packs = [...index.packs.filter((entry) => entry.id !== id), pack];
  });
  return json({ pack });
}

async function deleteLibraryPack(env: Env, user: AppUser, id: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const packs = await libraryPacks(env);
  if (!packs[id]) return error("Pack not found", 404);
  const library = await listLibrary(env);
  const data = await library.json() as { textures: Array<{ packId: string }> };
  if (data.textures.some((texture) => texture.packId === id)) return error("Delete or move the pack's textures first", 409);
  delete packs[id];
  await env.TEXTURES.put(texturePacksKey, JSON.stringify(packs), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
  await updateLibraryIndex(env, (index) => {
    index.packs = index.packs.filter((pack) => pack.id !== id);
  });
  return json({ ok: true });
}

async function listLibrary(env: Env): Promise<Response> {
  const index = (await readLibraryIndex(env))?.index ?? await scanLibraryIndex(env);
  return json({ textures: index.textures, packs: index.packs, revision: index.revision, generated: index.generated }, 200, { "Cache-Control": "no-cache" });
}

async function rebuildLibraryIndex(env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const stored = await readLibraryIndex(env);
  const rebuilt = await scanLibraryIndex(env, stored?.index.packs);
  const legacyTextures = stored?.index.textures.filter((texture) => texture.storage === "legacy") ?? [];
  rebuilt.textures = [...legacyTextures, ...rebuilt.textures.filter((texture) => !legacyTextures.some((legacy) => legacy.key === texture.key))];
  const etag = stored?.etag ?? (await env.TEXTURES.head(textureIndexKey))?.etag;
  const written = await writeLibraryIndex(env, rebuilt, etag);
  if (!written) return error("Library changed while rebuilding; try again", 409);
  return json({ ok: true, textures: rebuilt.textures.length, packs: rebuilt.packs.length, revision: rebuilt.revision });
}

function legacyTextureEntries(): LibraryTexture[] {
  const manifest = legacyLibraryManifest as LegacyLibraryManifest;
  const assetUrl = (path: string) => `${manifest.baseUrl.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
  const previewFormats = ["webp", "avif", "jpg", "png"];
  const textureFormats = ["hdr", "avif", "webp", "jpg", "png"] as const;
  return Object.entries(manifest.assets).flatMap(([key, asset]) => {
    const format = textureFormats.find((candidate) => asset.variants[candidate]?.length);
    if (!format) return [];
    const selected = [...asset.variants[format]].sort((a, b) => a.w - b.w);
    const preview = previewFormats.flatMap((candidate) => asset.variants[candidate] ?? []).sort((a, b) => a.w - b.w)[0] ?? selected[0];
    const variants = Object.fromEntries(selected.map((variant) => [String(variant.w), assetUrl(variant.path)]));
    const id = key.replace(/\.[^.]+$/, "");
    const slash = id.indexOf("/");
    return [{
      id,
      key,
      category: slash > 0 ? id.slice(0, slash) : "textures",
      name: slash > 0 ? id.slice(slash + 1) : id,
      size: 0,
      uploaded: "",
      previewUrl: assetUrl(preview.path),
      variants,
      variantSizes: {},
      format,
      packId: asset.pack,
      colorSpace: asset.colorSpace,
      tiling: asset.tiling,
      source: "",
      storage: "legacy",
      itemId: inferTextureItemId(id),
      channel: inferTextureChannel(id),
    }];
  });
}

async function migrateLegacyLibrary(env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const manifest = legacyLibraryManifest as LegacyLibraryManifest;
  const legacyPacks = Object.entries(manifest.packs).map(([id, pack]) => ({ id, ...pack }));
  const legacyTextures = legacyTextureEntries();
  const index = await updateLibraryIndex(env, (current) => {
    const managedKeys = new Set(current.textures.filter((texture) => texture.storage === "managed").map((texture) => texture.key));
    current.textures = [...current.textures.filter((texture) => texture.storage === "managed"), ...legacyTextures.filter((texture) => !managedKeys.has(texture.key))];
    const currentPacks = new Map(current.packs.map((pack) => [pack.id, pack]));
    for (const pack of legacyPacks) if (!currentPacks.has(pack.id)) currentPacks.set(pack.id, pack);
    current.packs = [...currentPacks.values()];
  });
  await env.TEXTURES.put(texturePacksKey, JSON.stringify(Object.fromEntries(index.packs.map((pack) => [pack.id, pack]))), { httpMetadata: { contentType: "application/json", cacheControl: "no-store" } });
  return json({ ok: true, textures: legacyTextures.length, packs: legacyPacks.length, revision: index.revision });
}

async function uploadLibraryTexture(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const url = new URL(request.url);
  const category = textureCategory(url.searchParams.get("category") ?? "");
  const name = textureName(url.searchParams.get("name") ?? "");
  const variant = url.searchParams.get("variant") ?? "";
  const format = url.searchParams.get("format") ?? "";
  const contentTypes: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", png: "image/png", hdr: "image/vnd.radiance" };
  if (!category || !name || !/^(preview|2048|4096|hdr)$/.test(variant) || !contentTypes[format]) return error("Category, name, variant, and format are required");
  if (request.headers.get("content-type")?.split(";", 1)[0] !== contentTypes[format]) return error("Image content type does not match its format", 415);
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 50 * 1024 * 1024) return error("Texture exceeds the 50 MB limit", 413);
  const body = await request.arrayBuffer();
  if (!body.byteLength || body.byteLength > 50 * 1024 * 1024) return error("Texture exceeds the 50 MB limit", 413);
  const objectKey = `${texturePrefix}${category}/${name}@${variant}.${format}`;
  let metadata: { packId?: string; itemId?: string; channel?: string; colorSpace?: string; tiling?: boolean; source?: string } = {};
  try {
    metadata = JSON.parse(decodeURIComponent(request.headers.get("x-texture-metadata") ?? ""));
  } catch {
    return error("Invalid texture metadata");
  }
  const packId = textureName(metadata.packId ?? "");
  const itemId = textureName(metadata.itemId ?? name);
  const channel = textureName(metadata.channel ?? inferTextureChannel(name));
  const packs = await libraryPacks(env);
  if (!packId || !packs[packId]) return error("Pack metadata must be saved before uploading");
  const uploaded = await env.TEXTURES.put(objectKey, body, {
    httpMetadata: { contentType: contentTypes[format], cacheControl: "public, max-age=31536000" },
    customMetadata: {
      width: (url.searchParams.get("width") ?? "").slice(0, 8),
      height: (url.searchParams.get("height") ?? "").slice(0, 8),
      packId,
      colorSpace: metadata.colorSpace === "data" ? "data" : "srgb",
      tiling: metadata.tiling ? "true" : "false",
      source: String(metadata.source ?? "").slice(0, 500),
      storage: "managed",
      itemId,
      channel,
    },
  });
  if (!uploaded) return error("Texture upload conflicted; try again", 409);
  const textureId = `${category}/${name}`;
  await updateLibraryIndex(env, (index) => {
    const existing = index.textures.find((texture) => texture.id === textureId);
    const variants = { ...(existing?.variants ?? {}), [variant]: `/api/assets/${objectKey}?v=${uploaded.uploaded.getTime()}` };
    const variantSizes = { ...(existing?.variantSizes ?? {}), [variant]: uploaded.size };
    const texture: LibraryTexture = {
      id: textureId,
      key: `${textureId}.png`,
      category,
      name,
      size: Object.values(variantSizes).reduce((sum, size) => sum + size, 0),
      uploaded: uploaded.uploaded.toISOString(),
      previewUrl: variants.preview ?? variants["2048"] ?? variants["4096"] ?? variants.hdr,
      variants,
      variantSizes,
      format: format as LibraryTexture["format"],
      packId,
      colorSpace: metadata.colorSpace === "data" ? "data" : "srgb",
      tiling: Boolean(metadata.tiling),
      source: String(metadata.source ?? "").slice(0, 500),
      storage: "managed",
      itemId,
      channel,
    };
    index.textures = [...index.textures.filter((entry) => entry.id !== textureId), texture];
  });
  await env.TEXTURES.delete([
    ...["webp", "jpg", "jpeg", "png", "hdr"].filter((extension) => extension !== format).map((extension) => `${texturePrefix}${category}/${name}@${variant}.${extension}`),
    ...["webp", "jpg", "jpeg", "png", "hdr"].map((extension) => `${texturePrefix}${category}/${name}.${extension}`),
  ]);
  return json({ ok: true }, 201);
}

async function deleteLibraryTexture(env: Env, user: AppUser, textureId: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const slash = textureId.indexOf("/");
  const category = textureCategory(textureId.slice(0, slash));
  const name = textureName(textureId.slice(slash + 1));
  if (slash < 1 || `${category}/${name}` !== textureId) return error("Invalid texture key");
  await updateLibraryIndex(env, (index) => {
    index.textures = index.textures.filter((texture) => texture.id !== textureId);
  });
  await env.TEXTURES.delete(["preview", "2048", "4096", "hdr"].flatMap((variant) => ["webp", "jpg", "jpeg", "png", "hdr"].map((extension) => `${texturePrefix}${textureId}@${variant}.${extension}`)).concat(["webp", "jpg", "jpeg", "png", "hdr"].map((extension) => `${texturePrefix}${textureId}.${extension}`)));
  return json({ ok: true });
}

async function updateLibraryTextureMetadata(request: Request, env: Env, user: AppUser, textureId: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const slash = textureId.indexOf("/");
  const category = textureCategory(textureId.slice(0, slash));
  const name = textureName(textureId.slice(slash + 1));
  if (slash < 1 || `${category}/${name}` !== textureId) return error("Invalid texture key");
  const body = await requestBody(request);
  if (body.colorSpace !== "srgb" && body.colorSpace !== "data") return error("Invalid color space");
  const listed = await env.TEXTURES.list({ prefix: `${texturePrefix}${textureId}@` });
  if (!listed.objects.length) return error("Texture not found", 404);
  for (const entry of listed.objects) {
    const object = await env.TEXTURES.get(entry.key);
    if (!object) continue;
    await env.TEXTURES.put(entry.key, await object.arrayBuffer(), {
      httpMetadata: object.httpMetadata,
      customMetadata: {
        ...object.customMetadata,
        colorSpace: body.colorSpace,
      },
    });
  }
  await updateLibraryIndex(env, (index) => {
    const texture = index.textures.find((entry) => entry.id === textureId);
    if (texture) texture.colorSpace = body.colorSpace;
  });
  return json({ ok: true });
}

function allowedRemoteMediaUrl(candidate: URL): boolean {
  const host = candidate.hostname.toLowerCase().replace(/\.$/, "");
  if (!/^https?:$/.test(candidate.protocol) || candidate.username || candidate.password) return false;
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".test")) return false;
  if (host.includes(":")) return false;
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return true;
  const octets = parts.map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return false;
  const [a, b] = octets;
  return a !== 0 && a !== 10 && a !== 127 && a < 224
    && !(a === 100 && b >= 64 && b <= 127)
    && !(a === 169 && b === 254)
    && !(a === 172 && b >= 16 && b <= 31)
    && !(a === 192 && b === 0)
    && !(a === 192 && b === 168)
    && !(a === 198 && (b === 18 || b === 19));
}

async function canProxySharedMedia(env: Env, url: URL, source: string, audioOnly = true): Promise<boolean> {
  const demo = url.searchParams.get("demo");
  const sketch = url.searchParams.get("sketch");
  if (!source || source.length > 4096 || Boolean(demo) === Boolean(sketch)) return false;
  const render = demo?.startsWith("render.") ? await activeStudioRender(env, demo.slice(7)) : null;
  const token = render?.item_token ?? demo ?? sketch;
  if (isStudioPublication(token)) {
    const snapshot = await studioSnapshot(env, token, demo ? "demo" : "sketch");
    if (!snapshot) return false;
    const contains = (value: unknown): boolean => value === source || Boolean(value && typeof value === "object" && Object.values(value).some(contains));
    return contains(snapshot.sketch?.tweaks) || contains(snapshot.demo?.audio) || contains(snapshot.demo?.extraAudio) ||
      contains(snapshot.demo?.items) || Object.values(snapshot.sources ?? {}).some(item => contains(item.tweaks));
  }
  const sketchReference = `EXISTS (SELECT 1 FROM json_tree(r.tweaks_json) WHERE type = 'text' AND atom = ?
    ${audioOnly ? "AND (key GLOB 'u_audio_*' OR key GLOB '* / u_audio_*' OR (key = 'source' AND path GLOB '*u_audio_*'))" : ""})`;
  if (sketch) {
    const showcase = parseShowcasePlaybackSlug(sketch);
    if (showcase) {
      return Boolean(await env.DB.prepare(`
        SELECT 1 FROM sketches k
        JOIN users publisher ON ${showcasePublisherCondition}
        JOIN sketch_revisions r ON r.id = k.saved_revision_id
        WHERE k.short_id = ? AND ${showcasePlaybackCondition("k")}
          AND ${sketchReference}
      `).bind(showcase[1], env.ATPROTO_ADMIN_DID ?? null, showcase[2], source).first());
    }
    return Boolean(await env.DB.prepare(`
      SELECT 1 FROM sketches k JOIN sketch_revisions r ON r.id = k.saved_revision_id
      WHERE k.public_slug = ? AND k.deleted_at IS NULL AND ${sketchReference}
    `).bind(sketch, source).first());
  }
  const showcaseDemo = demo ? parseShowcasePlaybackSlug(demo) : null;
  const renderLease = !legacyVideo && demo?.startsWith("render.") ? demo.slice(7) : null;
  const demoScope = showcaseDemo
    ? `JOIN users publisher ON ${showcasePublisherCondition} WHERE d.short_id = ? AND ${showcasePlaybackCondition("d")}`
    : renderLease !== null ? exportScope : "WHERE d.public_slug = ? AND d.deleted_at IS NULL";
  const demoReference = audioOnly
    ? `EXISTS (SELECT 1 FROM json_tree(json_array(json(d.audio_json), json(d.extra_audio_json)))
               WHERE key = 'source' AND type = 'text' AND atom = ?)`
    : `EXISTS (SELECT 1 FROM json_tree(json_array(json(d.audio_json), json(d.extra_audio_json), json(d.items_json)))
               WHERE type = 'text' AND atom = ?)`;
  return Boolean(await env.DB.prepare(`
    SELECT 1 FROM demos d ${demoScope} AND (
      ${demoReference}
      OR EXISTS (
        SELECT 1 FROM json_each(d.items_json) item
        JOIN sketches k ON k.id = json_extract(item.value, '$.sketchId')
        WHERE k.deleted_at IS NULL
          ${renderLease !== null ? "" : `AND ${demoSketchCondition("d.owner_id")}`}
          AND (
            ${audioOnly ? `EXISTS (SELECT 1 FROM json_tree(item.value, '$.audioOverrides')
                                    WHERE key = 'source' AND type = 'text' AND atom = ?) OR` : ""}
            EXISTS (
              SELECT 1 FROM sketch_revisions r WHERE r.sketch_id = k.id
              AND (r.id = k.saved_revision_id ${renderLease !== null ? "OR (r.compiled = 1 AND r.kind != 'autosave')" : ""})
              AND ${sketchReference}
            )
          )
      )
    )
  `).bind(
    ...(showcaseDemo ? [showcaseDemo[1], env.ATPROTO_ADMIN_DID ?? null, showcaseDemo[2]] : [renderLease ?? demo]),
    source, ...(audioOnly ? [source] : []), source,
  ).first());
}

function mediaType(bytes: Uint8Array): string | null {
  const magic = String.fromCharCode(...bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && magic.slice(1).startsWith("PNG\r\n\x1a\n")) return "image/png";
  if (/^GIF8[79]a/.test(magic)) return "image/gif";
  if (magic.startsWith("RIFF") && magic.slice(8, 12) === "WEBP") return "image/webp";
  if (/^ftypavi[fs]/.test(magic.slice(4))) return "image/avif";
  if (magic.slice(4, 8) === "ftyp") return "video/mp4";
  if (magic.startsWith("\x1a\x45\xdf\xa3")) return "video/webm";
  if (magic.startsWith("OggS")) return "video/ogg";
  if (magic.startsWith("#?RADIANCE") || magic.startsWith("#?RGBE")) return "image/vnd.radiance";
  return null;
}

function proxyTextureSource(request: Request, db: D1Database, actor: string, imageOnly = false): Promise<Response> {
  return withMediaTransfer(request, db, actor, 30_000, (signal, release) => fetchTextureSource(request, imageOnly, signal, release));
}

async function withMediaTransfer(
  request: Request,
  db: D1Database,
  actor: string,
  timeout: number,
  fetchSource: (signal: AbortSignal, release: () => Promise<void>) => Promise<Response>,
  audio = false,
): Promise<Response> {
  const now = Date.now();
  const lease = crypto.randomUUID();
  const [, acquired] = await db.batch([
    db.prepare("DELETE FROM media_transfers WHERE expires_at <= ?").bind(now),
    db.prepare(`INSERT INTO media_transfers (id, actor, expires_at)
      SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM media_transfers WHERE actor = ?) < 4
      ${audio ? "AND (SELECT COUNT(*) FROM media_transfers WHERE actor GLOB 'audio:*') < 32" : ""}`)
      .bind(lease, actor, now + timeout, actor),
  ]);
  if (!acquired.meta.changes) return error("Too many concurrent media transfers", 429, { "Retry-After": "1" });
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await db.prepare("DELETE FROM media_transfers WHERE id = ?").bind(lease).run();
  };
  const remaining = now + timeout - Date.now();
  if (remaining <= 0) {
    await release();
    return error("Media transfer timed out or was canceled", 408);
  }
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(remaining)]);
  try {
    signal.throwIfAborted();
    const response = await fetchSource(signal, release);
    if (!response.ok || !response.body) await release();
    return response;
  } catch (cause) {
    await release();
    if (signal.aborted) return error("Media transfer timed out or was canceled", 408);
    throw cause;
  }
}

async function fetchTextureSource(request: Request, imageOnly: boolean, signal: AbortSignal, release: () => Promise<void>): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const source = params.get("url") ?? "";
  const exporting = !imageOnly && params.get("export") === "1";
  const limit = (exporting ? 128 : 20) * 1024 * 1024;
  if (source.length > 4096) return error("URL is too long");
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return error("Invalid URL");
  }
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (!allowedRemoteMediaUrl(url)) return error("URL is not allowed");
    const upstream = await fetch(url, { method: request.method, redirect: "manual", signal });
    if (upstream.status >= 300 && upstream.status < 400) {
      await upstream.body?.cancel();
      const location = upstream.headers.get("location");
      if (!location) return error("Invalid redirect", 422);
      url = new URL(location, url);
      continue;
    }
    if (!upstream.ok || Number(upstream.headers.get("Content-Length")) > limit) {
      await upstream.body?.cancel();
      return upstream.ok ? error("Source media exceeds the size limit", 413) : error("Source unavailable", 422);
    }
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    if (exporting) headers.set("Content-Disposition", "attachment");
    if (request.method === "HEAD") {
      const type = upstream.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase() ?? "";
      headers.set("Content-Type", /^(image\/(jpeg|png|gif|webp|avif|vnd\.radiance)|video\/(mp4|webm|ogg))$/.test(type) ? type : "application/octet-stream");
      return new Response(null, { headers });
    }
    const reader = upstream.body?.getReader();
    if (!reader) return error("Source returned no media", 422);
    const prefix = new Uint8Array(16);
    const initial: Uint8Array[] = [];
    let size = 0;
    while (size < prefix.length) {
      const { done, value } = await reader.read();
      if (done) break;
      prefix.set(value.subarray(0, prefix.length - size), size);
      initial.push(value);
      size += value.byteLength;
    }
    const type = mediaType(prefix.subarray(0, size));
    if (size > limit || !type || (imageOnly && !type.startsWith("image/"))) {
      await reader.cancel();
      return size > limit ? error("Source media exceeds the size limit", 413) : error("Unsupported media", 415);
    }
    headers.set("Content-Type", type);
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of initial) controller.enqueue(chunk);
      },
      async pull(controller) {
        let result;
        try {
          signal.throwIfAborted();
          result = await reader.read();
        } catch (cause) {
          await release();
          throw cause;
        }
        const { done, value } = result;
        if (done) {
          controller.close();
          await release();
          return;
        }
        size += value.byteLength;
        if (size > limit) {
          controller.error(new Error("Source media exceeds the size limit"));
          await reader.cancel().finally(release);
          return;
        }
        controller.enqueue(value);
      },
      cancel(reason) { return reader.cancel(reason).finally(release); },
    }), { headers });
  }
  return error("Source has too many redirects", 422);
}

function hex(bytes: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(value: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function consumeLoginBucket(
  env: Env,
  key: string,
  limit: number,
  now: Date,
): Promise<number | null> {
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - 10 * 60_000).toISOString();
  const blockedUntil = new Date(now.getTime() + 15 * 60_000).toISOString();
  const row = await env.DB.prepare(
    `INSERT INTO login_rate_limits (bucket_key, attempts, window_started, blocked_until, updated_at)
     VALUES (?, 1, ?, NULL, ?)
     ON CONFLICT(bucket_key) DO UPDATE SET
       attempts = CASE WHEN login_rate_limits.window_started <= ? THEN 1 ELSE login_rate_limits.attempts + 1 END,
       window_started = CASE WHEN login_rate_limits.window_started <= ? THEN excluded.window_started ELSE login_rate_limits.window_started END,
       blocked_until = CASE
         WHEN login_rate_limits.blocked_until > excluded.updated_at THEN login_rate_limits.blocked_until
         WHEN (CASE WHEN login_rate_limits.window_started <= ? THEN 1 ELSE login_rate_limits.attempts + 1 END) > ? THEN ?
         ELSE NULL
       END,
       updated_at = excluded.updated_at
     RETURNING blocked_until`,
  ).bind(key, nowIso, nowIso, windowStart, windowStart, windowStart, limit, blockedUntil).first<{ blocked_until: string | null }>();
  if (!row?.blocked_until) return null;
  return Math.max(1, Math.ceil((new Date(row.blocked_until).getTime() - now.getTime()) / 1000));
}

function cookieValue(request: Request, name: string): string | null {
  const cookies = request.headers.get("Cookie") ?? "";
  for (const part of cookies.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}

function authCookie(token: string, request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${sessionCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function currentUser(request: Request, env: Env): Promise<AppUser | null> {
  const token = cookieValue(request, sessionCookie);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.atproto_did, COALESCE(u.atproto_handle, u.username) AS username, u.display_name, ${effectiveRole("u")} AS role, x.membership_space, u.section_id, u.class, s.name AS section_name
     FROM sessions x
     JOIN users u ON u.id = x.user_id
     LEFT JOIN sections s ON s.id = u.section_id
     WHERE x.token_hash = ? AND x.expires_at > ? AND u.atproto_did IS NOT NULL`,
  ).bind(env.ATPROTO_ADMIN_DID ?? null, await sha256(token), new Date().toISOString()).first<Record<string, string | null>>();
  if (!row?.atproto_did) return null;
  const membership = requiredMembershipSpace(env);
  if (membership ? row.membership_space !== membership.toString() : !isLegacyAdministrator(env, row.atproto_did)) return null;
  return {
    id: String(row.id),
    username: String(row.username),
    displayName: String(row.display_name),
    role: row.role as AppUser["role"],
    sectionId: row.section_id,
    sectionName: row.section_name,
    className: String(row.class ?? ""),
  };
}

function publicUser(user: AppUser): Omit<AppUser, "id"> {
  return {
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    sectionId: user.sectionId,
    sectionName: user.sectionName,
    className: user.className,
  };
}

function roomActive(sketch: SketchRow): boolean {
  return !!sketch.room_id && !sketch.room_archived_at;
}

function canRead(user: AppUser, sketch: SketchRow): boolean {
  if (user.id === sketch.owner_id || user.role === "admin") return true;
  if (roomActive(sketch)) return !sketch.section_id || user.sectionId === sketch.section_id;
  if (sketch.is_draft) return false;
  if (sketch.visibility === "class") return user.sectionId !== null && user.sectionId === sketch.section_id;
  return sketch.visibility === "professor";
}

function canEditContent(user: AppUser, sketch: SketchRow): boolean {
  return sketch.owner_id === user.id || (user.role !== "visitor" && sketch.editable_by === "everyone" && canRead(user, sketch));
}

function canManage(user: AppUser, sketch: SketchRow): boolean {
  return user.role === "admin" || sketch.owner_id === user.id;
}

async function sketchById(env: Env, id: string, activeOnly = false): Promise<SketchRow | null> {
  return env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type,
            r.id AS room_id, r.archived_at AS room_archived_at
     FROM sketches k
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN multiuser_rooms r ON r.sketch_id = k.id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE (k.id = ? OR k.short_id = ?) ${activeOnly ? "AND k.deleted_at IS NULL" : ""}`,
  ).bind(id, id).first<SketchRow>();
}

function sketchSummary(user: AppUser, row: SketchRow): Record<string, unknown> {
  return {
    id: row.id,
    shortId: row.short_id,
    title: row.title,
    visibility: row.visibility,
    className: row.class,
    editableBy: row.editable_by,
    purpose: row.purpose,
    owned: row.owner_id === user.id,
    isDraft: row.is_draft === 1,
    ownerName: row.owner_name,
    sectionId: row.section_id,
    sectionName: row.section_name,
    sourceSketchId: row.source_sketch_id,
    sourceSketchTitle: row.source_title ?? null,
    sourceSketchType: row.source_type ?? null,
    savedRevisionId: row.saved_revision_id,
    savedAt: row.saved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    note: row.note,
    category: row.category,
    editable: canEditContent(user, row),
    manageable: canManage(user, row),
    hasPublicLink: !!row.public_slug,
    publicLink: canManage(user, row) && row.public_slug
      ? `/sketch/${encodeURIComponent(row.short_id)}?public=${encodeURIComponent(row.public_slug)}`
      : null,
    room: roomActive(row) ? {
      id: row.room_id,
    } : null,
    thumbnailUrl: `/api/sketches/${row.id}/thumbnail?v=${encodeURIComponent(row.updated_at)}`,
  };
}

async function requestBody(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.includes("application/json")) throw new Error("Expected JSON");
  return request.json<Record<string, unknown>>();
}

function packageFields(body: Record<string, unknown>): { shader: string; tweaks: string } {
  const shader = typeof body.shader === "string" ? body.shader : "";
  const tweaksValue = body.tweaks;
  const tweaks = typeof tweaksValue === "string" ? tweaksValue : JSON.stringify(tweaksValue ?? {});
  if (!shader || shader.length > 500000) throw new Error("Invalid shader.frag");
  if (tweaks.length > 1000000) throw new Error("Invalid tweaks.json");
  JSON.parse(tweaks);
  return { shader, tweaks };
}

async function addRevision(
  env: Env,
  user: AppUser,
  sketch: SketchRow,
  body: Record<string, unknown>,
): Promise<{ id: string; unchanged: boolean }> {
  const current = await env.DB.prepare(
    "SELECT shader_frag, tweaks_json, content_hash FROM sketch_revisions WHERE id = ?",
  ).bind(sketch.current_revision_id).first<Record<string, string>>();
  if (!current) throw new Error("Current revision is missing");
  const kind = body.kind === "manual" ? "manual" : body.kind === "autosave" ? "autosave" : null;
  const action = typeof body.action === "string" ? body.action : kind === "manual" ? "save" : "autosave";
  if (!kind || !((kind === "manual" && ["save", "restore", "collaboration_snapshot"].includes(action)) ||
    (kind === "autosave" && ["autosave", "collaboration_snapshot"].includes(action)))) {
    throw new Error("Invalid revision action");
  }
  const trigger = body.trigger === undefined ? null : String(body.trigger);
  if (trigger && !["compile", "tweak_change", "periodic", "collaboration_periodic"].includes(trigger)) {
    throw new Error("Invalid revision trigger");
  }
  const sourceRevisionId = typeof body.sourceRevisionId === "string" ? body.sourceRevisionId : null;
  if (sourceRevisionId) {
    const source = await env.DB.prepare("SELECT id FROM sketch_revisions WHERE id = ? AND sketch_id = ?")
      .bind(sourceRevisionId, sketch.id).first();
    if (!source) throw new Error("Source revision not found");
  }
  const base = kind === "manual"
    ? await env.DB.prepare("SELECT shader_frag, tweaks_json FROM sketch_revisions WHERE id = ?")
      .bind(sketch.saved_revision_id).first<Record<string, string>>()
    : current;
  if (!base) throw new Error("Saved revision is missing");
  const shader = typeof body.shader === "string" ? body.shader : base.shader_frag;
  const tweaksValue = body.tweaks;
  const tweaks = tweaksValue === undefined
    ? base.tweaks_json
    : typeof tweaksValue === "string"
      ? tweaksValue
      : JSON.stringify(tweaksValue);
  if (!shader || shader.length > 500000) throw new Error("Invalid shader.frag");
  if (tweaks.length > 1000000) throw new Error("Invalid tweaks.json");
  JSON.parse(tweaks);
  const contentHash = await sha256(`${shader}\u0000${tweaks}`);
  if (kind === "autosave" && contentHash === current.content_hash) {
    return { id: sketch.current_revision_id, unchanged: true };
  }
  const revisionId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
       `INSERT INTO sketch_revisions
       (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, trigger, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(revisionId, sketch.id, shader, tweaks, contentHash, kind, action, sourceRevisionId, trigger, user.id, now),
    env.DB.prepare(
      kind === "manual"
        ? "UPDATE sketches SET current_revision_id = ?, saved_revision_id = ?, saved_at = ?, updated_at = ?, is_draft = 0 WHERE id = ?"
        : "UPDATE sketches SET current_revision_id = ?, updated_at = ? WHERE id = ?",
    ).bind(...(kind === "manual" ? [revisionId, revisionId, now, now, sketch.id] : [revisionId, now, sketch.id])),
    ...(kind === "autosave" ? [env.DB.prepare(
      `DELETE FROM sketch_revisions WHERE id IN (
         SELECT id FROM sketch_revisions WHERE sketch_id = ? AND kind = 'autosave'
         ORDER BY created_at DESC LIMIT -1 OFFSET 200
       )`,
    ).bind(sketch.id)] : []),
  ]);
  return { id: revisionId, unchanged: false };
}

async function handleAtprotoStart(request: Request, env: Env): Promise<Response> {
  if (request.headers.get("Origin") !== new URL(request.url).origin) return error("Forbidden", 403);
  const address = request.headers.get("CF-Connecting-IP");
  if (address) {
    const retryAfter = await consumeLoginBucket(env, await sha256(`atproto:${address}`), 30, new Date());
    if (retryAfter) return error("Too many login attempts. Try again later.", 429, { "Retry-After": String(retryAfter) });
  }
  return startAtprotoLogin(request, env);
}

async function handleAtprotoCallback(request: Request, env: Env, waitUntil: (promise: Promise<unknown>) => void): Promise<Response> {
  return finishAtprotoLogin(request, env, async ({ did, handle, membership, workspace }) => {
    if (workspace) await connectWorkspace(env, workspace);
    const now = new Date();
    const maxAge = membership ? 3600 : 14 * 86400;
    const expires = new Date(now.getTime() + maxAge * 1000);
    const token = hex(crypto.getRandomValues(new Uint8Array(32)));
    const previous = cookieValue(request, sessionCookie);
    const userId = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (id, username, display_name, role, created_at, atproto_did, atproto_handle)
         VALUES (?, ?, ?, 'student', ?, ?, ?)
         ON CONFLICT(atproto_did) DO UPDATE SET atproto_handle = excluded.atproto_handle
         WHERE users.atproto_handle IS NOT excluded.atproto_handle`,
      ).bind(userId, userId, handle.slice(0, 120), now.toISOString(), did, handle),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?")
        .bind(now.toISOString(), previous ? await sha256(previous) : ""),
      env.DB.prepare("DELETE FROM login_rate_limits WHERE updated_at < ?")
        .bind(new Date(now.getTime() - 86400000).toISOString()),
      env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at, membership_space) SELECT ?, id, ?, ?, ? FROM users WHERE atproto_did = ?")
        .bind(await sha256(token), expires.toISOString(), now.toISOString(), membership, did),
    ]);
    if (workspace) waitUntil(syncWorkspace(env, workspace.origin));
    return authCookie(token, request, maxAge);
  });
}

async function handleLogout(request: Request, env: Env): Promise<Response> {
  const token = cookieValue(request, sessionCookie);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "Set-Cookie": authCookie("", request, 0) });
}

const classShowcaseCondition = "k.visibility = 'class' AND k.editable_by != 'everyone'";
async function uploadVideoExport(request: Request, env: Env, user: AppUser, url: URL): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  if (!env.VIDEO_EXPORTS) return error("Video export storage is unavailable", 503);
  if (request.method === "GET") return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  const filename = url.searchParams.get("filename") ?? "";
  const batch = url.searchParams.get("batch") ?? "";
  const format = /\.(mp4|webm)$/.exec(filename)?.[1];
  if (!format || !/^[a-zA-Z0-9_-]+\.[a-z0-9]+$/.test(filename) || filename.length > 200
    || !/^[a-f0-9-]{36}$/.test(batch)) return error("Invalid video export key");

  const key = `showcase/${user.id}/${batch}/${filename}`;
  return multipartVideo(request, env.VIDEO_EXPORTS, url, key, format);
}

async function multipartVideo(request: Request, bucket: R2Bucket, url: URL, key: string, format: string) {
  const uploadId = url.searchParams.get("uploadId");
  if (!uploadId && request.method === "POST") {
    const upload = await bucket.createMultipartUpload(key, {
      httpMetadata: { contentType: `video/${format}` },
    });
    return json({ uploadId: upload.uploadId }, 201);
  }
  if (!uploadId) return error("Missing upload ID");
  const upload = bucket.resumeMultipartUpload(key, uploadId);
  if (request.method === "DELETE") {
    await upload.abort();
    return new Response(null, { status: 204 });
  }
  if (request.method === "PUT") {
    const partNumber = Number(url.searchParams.get("part"));
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) return error("Invalid part number");
    const length = Number(request.headers.get("content-length"));
    if (!request.body || !Number.isInteger(length) || length < 1 || length > 8 * 1024 * 1024) {
      return error("Invalid upload part size", 413);
    }
    return json(await upload.uploadPart(partNumber, request.body));
  }
  if (request.method === "POST") {
    const parts = await request.json<R2UploadedPart[]>();
    if (!Array.isArray(parts) || !parts.length || parts.length > 10000
      || !parts.every((part, index) => part?.partNumber === index + 1 && typeof part.etag === "string")) {
      return error("Invalid upload parts");
    }
    await upload.complete(parts);
    return json({ key }, 201);
  }
  return error("Method not allowed", 405);
}

const showcaseCacheHeaders = { "Cache-Control": "private, no-store" };

async function manageShowcaseLink(env: Env, user: AppUser, method: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  if (method === "DELETE") {
    await env.DB.prepare("UPDATE users SET showcase_public_slug = NULL WHERE id = ?").bind(user.id).run();
    return json({ ok: true }, 200, showcaseCacheHeaders);
  }
  if (method !== "GET" && method !== "POST") return error("Method not allowed", 405);
  const link = method === "POST"
    ? await env.DB.prepare(
      `UPDATE users SET showcase_public_slug = COALESCE(showcase_public_slug, ?)
       WHERE id = ?
       RETURNING showcase_public_slug AS token`,
    ).bind(publicLinkToken(), user.id).first<{ token: string | null }>()
    : await env.DB.prepare("SELECT showcase_public_slug AS token FROM users WHERE id = ?")
      .bind(user.id).first<{ token: string | null }>();
  return json({ publicLink: link?.token ? `/showcase?public=${link.token}` : null }, 200, showcaseCacheHeaders);
}

async function publicSketchId(env: Env, slug: string): Promise<{ id: string } | null> {
  const showcase = parseShowcasePlaybackSlug(slug);
  if (showcase) {
    return env.DB.prepare(
      `SELECT k.id FROM sketches k JOIN users publisher ON ${showcasePublisherCondition}
       WHERE k.short_id = ? AND ${showcasePlaybackCondition("k")}`,
    ).bind(showcase[1], env.ATPROTO_ADMIN_DID ?? null, showcase[2]).first<{ id: string }>();
  }
  return env.DB.prepare("SELECT id FROM sketches WHERE public_slug = ? AND deleted_at IS NULL").bind(slug).first<{ id: string }>();
}

async function listSketches(request: Request, env: Env, user: AppUser): Promise<Response> {
  const list = new URL(request.url).searchParams.get("list") ?? "my";
  let where = "k.owner_id = ?";
  let args: unknown[] = [user.id];
  // Anyone-editable shaders stay out of the Class Showcase and Teacher's Shaders lists.
  if (list === "class") {
    where = user.role === "admin"
      ? classShowcaseCondition
      : `${classShowcaseCondition} AND k.section_id = ?`;
    args = user.role === "admin" ? [] : [user.sectionId];
  } else if (list === "professor") {
    where = "k.visibility = 'professor' AND k.editable_by != 'everyone'";
    args = [];
  } else if (list === "available") {
    const scope = new URL(request.url).searchParams.get("scope");
    if (scope !== null && !["my", "class", "professor"].includes(scope)) return error("Unknown sketch list");
    where = demoSketchWhere;
    args = [user.id, user.id];
    if (scope === "my") {
      where += " AND k.owner_id = ?";
      args.push(user.id);
    } else if (scope === "class") {
      where += " AND k.visibility = 'class' AND k.editable_by != 'everyone' AND k.section_id = ?";
      args.push(user.sectionId);
    } else if (scope === "professor") {
      where += " AND k.visibility = 'professor' AND k.editable_by != 'everyone'";
    }
  } else if (list === "all") {
    if (user.role !== "admin") return error("Forbidden", 403);
    where = "1 = 1";
    args = [];
  } else if (list !== "my") {
    return error("Unknown sketch list");
  }
  const result = await env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type
     FROM sketches k
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE k.deleted_at IS NULL AND (${where})
     ORDER BY k.saved_at DESC, k.created_at DESC`,
  ).bind(...args).all<SketchRow>();
  return json({ sketches: result.results.map((row) => sketchSummary(user, row)) });
}

async function createSketch(request: Request, env: Env, user: AppUser): Promise<Response> {
  const body = await requestBody(request);
  const { shader, tweaks } = packageFields(body);
  const requestedId = typeof body.id === "string" ? body.id : "";
  const id = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedId)
    ? requestedId
    : crypto.randomUUID();
  const revisionId = crypto.randomUUID();
  const now = new Date().toISOString();
  const title = String(body.title ?? "Untitled Sketch").trim().slice(0, 120) || "Untitled Sketch";
  const contentHash = await sha256(`${shader}\u0000${tweaks}`);
  const action = body.action === "fork" ? "fork" : body.action === "save_as" ? "save_as" : "create";
  const sourceRevisionId = typeof body.sourceRevisionId === "string" ? body.sourceRevisionId : null;
  const sourceSketchId = typeof body.sourceSketchId === "string" ? body.sourceSketchId.slice(0, 128) : null;
  const requestedSourceType = body.sourceType === "bundled" ? "bundled" : "online";
  if (sourceRevisionId && (!sourceSketchId || requestedSourceType !== "online")) return error("Invalid source revision");
  const editableBy = body.editableBy === "everyone" ? "everyone" : "only_me";
  const visibility = body.visibility === "class" || body.visibility === "professor" ? body.visibility : "private";
  const note = body.note === undefined ? "" : String(body.note).slice(0, 4000);
  const category = body.category === undefined ? "" : String(body.category).trim().slice(0, 120);
  if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return error("Category not found");
  let sectionId = user.sectionId;
  let className = user.className;
  if (user.role === "admin") {
    if (body.className !== undefined) {
      className = String(body.className).trim().slice(0, 80);
      if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
    }
    if (body.sectionId !== undefined) {
      sectionId = body.sectionId === null ? null : String(body.sectionId);
      if (sectionId && !await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first()) return error("Section not found");
    }
  }
  if (user.role === "visitor" && (visibility !== "private" || editableBy === "everyone")) return error("Forbidden", 403);
  if (visibility === "professor" && user.role !== "admin") return error("Only an admin can publish to Professor Sketches", 403);
  if (visibility === "class" && !sectionId) return error("This sketch is not assigned to a section");
  let source: SketchRow | null = null;
  let inheritedProvenance: ProvenanceRow[] = [];
  if (sourceSketchId && requestedSourceType === "online") {
    source = await sketchById(env, sourceSketchId);
    if (!source || !canRead(user, source)) return error("Source sketch not found", 404);
    if (sourceRevisionId) {
      const sourceRevision = await env.DB.prepare("SELECT id FROM sketch_revisions WHERE id = ? AND sketch_id = ?")
        .bind(sourceRevisionId, source.id).first();
      if (!sourceRevision) return error("Source revision not found", 404);
    }
    const lineage = await env.DB.prepare(
      `SELECT ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at
       FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
    ).bind(source.id).all<ProvenanceRow>();
    inheritedProvenance = lineage.results;
  }
  const statements = [
    env.DB.prepare(
      `INSERT INTO sketches
       (id, owner_id, section_id, class, title, note, category, visibility, editable_by, is_draft, current_revision_id, saved_revision_id, saved_at, source_sketch_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, user.id, sectionId, className, title, note, category, visibility, editableBy, revisionId, revisionId, now, sourceSketchId, now, now),
    env.DB.prepare(
      `INSERT INTO sketch_revisions
       (id, sketch_id, shader_frag, tweaks_json, content_hash, kind, action, source_revision_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'create', ?, ?, ?, ?)`,
    ).bind(revisionId, id, shader, tweaks, contentHash, action, sourceRevisionId, user.id, now),
  ];
  if (body.isDraft === false) {
    statements.push(env.DB.prepare("UPDATE sketches SET is_draft = 0 WHERE id = ?").bind(id));
  }
  if (sourceSketchId) {
    const bundledTitle = String(body.sourceTitle ?? sourceSketchId).trim().slice(0, 120) || sourceSketchId;
    const bundledOwner = String(body.sourceOwnerName ?? "Bundled sketch").trim().slice(0, 120) || "Bundled sketch";
    const bundledCreatedAt = typeof body.sourceCreatedAt === "string" ? body.sourceCreatedAt.slice(0, 40) : null;
    statements.push(
      env.DB.prepare(
        `INSERT INTO sketch_provenance
         (sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        sourceSketchId,
        source ? "online" : "bundled",
        source?.title ?? bundledTitle,
        source?.owner_name ?? bundledOwner,
        source?.created_at ?? bundledCreatedAt,
        now,
      ),
      ...inheritedProvenance.map((ancestor) => env.DB.prepare(
        `INSERT INTO sketch_provenance
         (sketch_id, ancestor_id, depth, source_type, title, owner_name, source_created_at, forked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        id,
        ancestor.ancestor_id,
        ancestor.depth + 1,
        ancestor.source_type,
        ancestor.title,
        ancestor.owner_name,
        ancestor.source_created_at,
        ancestor.forked_at,
      )),
    );
  }
  if (editableBy === "everyone") {
    statements.push(env.DB.prepare(
      "INSERT INTO multiuser_rooms (id, sketch_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(id, id, user.id, now, now));
  }
  await env.DB.batch(statements);
  const sketch = await sketchById(env, id);
  return json({ sketch: sketchSummary(user, sketch!) }, 201);
}

function demoFallbackRevision(env: Env, sketch: SketchRow, publishedOnly: boolean, before?: string) {
  return env.DB.prepare(
    `SELECT r.id, r.shader_frag, r.tweaks_json, r.kind, r.created_at FROM sketch_revisions r
     WHERE r.sketch_id = ? AND r.id != ? AND r.compiled = 1 ${publishedOnly ? "AND r.kind != 'autosave'" : ""}
     ${before ? `AND EXISTS (
       SELECT 1 FROM sketch_revisions previous WHERE previous.sketch_id = r.sketch_id AND previous.id = ?
         AND (r.created_at, r.rowid) < (previous.created_at, previous.rowid)
     )` : ""}
     ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`,
  ).bind(sketch.id, sketch.saved_revision_id, ...(before ? [before] : [])).first<Record<string, string>>();
}

async function getSketch(env: Env, user: AppUser, id: string, revisionId?: string, lastCompiled = false): Promise<Response> {
  const sketch = await sketchById(env, id);
  if (!sketch || !canRead(user, sketch)) return error("Sketch not found", 404);
  const requestedRevision = revisionId ?? sketch.saved_revision_id;
  const revision = lastCompiled ? await demoFallbackRevision(env, sketch, false, revisionId) : await env.DB.prepare(
    `SELECT id, shader_frag, tweaks_json, kind, created_at
     FROM sketch_revisions WHERE id = ? AND sketch_id = ?`,
  ).bind(requestedRevision, id).first<Record<string, string>>();
  if (!revision) return error("Revision not found", 404);
  const provenance = await env.DB.prepare(
    `SELECT ancestor_id AS ancestorId, depth, source_type AS sourceType, title, owner_name AS ownerName,
            source_created_at AS sourceCreatedAt, forked_at AS forkedAt
     FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
  ).bind(id).all();
  return json({
    sketch: {
      ...sketchSummary(user, sketch),
      provenance: provenance.results,
      shader: revision.shader_frag,
      tweaks: JSON.parse(revision.tweaks_json),
      revisionId: revision.id,
      revisionKind: revision.kind,
      revisionCreatedAt: revision.created_at,
      historical: revision.id !== sketch.saved_revision_id,
    },
  });
}

async function getPublicSketch(env: Env, slug: string): Promise<Response> {
  const publicRow = await publicSketchId(env, slug);
  if (!publicRow) return error("Sketch not found", 404, showcaseCacheHeaders);
  return getReadonlySketch(env, publicRow.id, `/api/public/${encodeURIComponent(slug)}/thumbnail`);
}

async function getReadonlySketch(env: Env, id: string, thumbnailUrl: string, lastCompiled = false, before?: string): Promise<Response> {
  const sketch = await sketchById(env, id, true);
  if (!sketch) return error("Sketch not found", 404, showcaseCacheHeaders);
  const revision = lastCompiled ? await demoFallbackRevision(env, sketch, true, before) : await env.DB.prepare(
    `SELECT id, shader_frag, tweaks_json, kind, created_at
     FROM sketch_revisions WHERE id = ? AND sketch_id = ?`,
  ).bind(sketch.saved_revision_id, sketch.id).first<Record<string, string>>();
  if (!revision) return error("Sketch not found", 404);
  const provenance = await env.DB.prepare(
    `SELECT ancestor_id AS ancestorId, depth, source_type AS sourceType, title, owner_name AS ownerName,
            source_created_at AS sourceCreatedAt, forked_at AS forkedAt
     FROM sketch_provenance WHERE sketch_id = ? ORDER BY depth`,
  ).bind(sketch.id).all();
  const viewer: AppUser = {
    id: "",
    username: "",
    displayName: "Guest",
    role: "student",
    sectionId: null,
    sectionName: null,
    className: "",
  };
  return json({
    sketch: {
      ...sketchSummary(viewer, sketch),
      editable: false,
      manageable: false,
      room: null,
      publicLink: null,
      thumbnailUrl,
      provenance: provenance.results,
      shader: revision.shader_frag,
      tweaks: JSON.parse(revision.tweaks_json),
      revisionId: revision.id,
      revisionKind: revision.kind,
      revisionCreatedAt: revision.created_at,
      historical: revision.id !== sketch.saved_revision_id,
    },
  }, 200, { "Cache-Control": "private, no-store" });
}

async function createPublicLink(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const publicLink = await createSharedPublicLink(env.DB, "sketch", sketch.id, sketch.short_id);
  return publicLink ? json({ publicLink }) : error("Sketch not found", 404);
}

async function revokePublicLink(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  await revokeSharedPublicLink(env.DB, "sketch", sketch.id);
  return json({ ok: true });
}

async function updateSketch(request: Request, env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const body = await requestBody(request);
  if (sketch.purpose === "party" && (body.editableBy !== undefined || body.visibility !== undefined)) {
    return error("Party shader permissions cannot be changed", 403);
  }
  const title = body.title === undefined ? sketch.title : String(body.title).trim().slice(0, 120);
  const note = body.note === undefined ? sketch.note : String(body.note).slice(0, 4000);
  let category = sketch.category;
  let sectionId = sketch.section_id;
  let className = sketch.class;
  let editableBy = sketch.editable_by;
  if (body.editableBy !== undefined) {
    if (body.editableBy !== "only_me" && body.editableBy !== "everyone") return error("Invalid editable by value");
    editableBy = body.editableBy;
  }
  if (body.category !== undefined) {
    category = String(body.category).trim().slice(0, 120);
    if (category && !await env.DB.prepare("SELECT name FROM category_order WHERE name = ?").bind(category).first()) return error("Category not found");
  }
  if (user.role === "admin") {
    if (body.className !== undefined) {
      className = String(body.className).trim().slice(0, 80);
      if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
    }
    if (body.sectionId !== undefined) {
      const candidate = body.sectionId === null ? null : String(body.sectionId);
      if (candidate) {
        const section = await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(candidate).first();
        if (!section) return error("Section not found");
      }
      sectionId = candidate;
    }
  }
  let visibility = sketch.visibility;
  if (body.visibility !== undefined) {
    if (!["private", "class", "professor"].includes(String(body.visibility))) return error("Invalid visibility");
    visibility = String(body.visibility) as SketchRow["visibility"];
    if (visibility === "class" && user.role === "student") sectionId = user.sectionId;
    if (visibility === "professor" && user.role === "student") return error("Only an admin can publish to Professor Sketches", 403);
  }
  if (user.role === "visitor" && (
    (visibility !== "private" && (visibility !== sketch.visibility || editableBy !== sketch.editable_by)) ||
    (editableBy === "everyone" && sketch.editable_by !== "everyone")
  )) return error("Forbidden", 403);
  if (body.visibility !== undefined && visibility === "class" && !sectionId) return error("This sketch is not assigned to a section");
  const now = new Date().toISOString();
  const updates = [env.DB.prepare("UPDATE sketches SET title = ?, note = ?, category = ?, section_id = ?, class = ?, visibility = ?, editable_by = ?, updated_at = ? WHERE id = ?")
    .bind(title || sketch.title, note, category, sectionId, className, visibility, editableBy, now, sketch.id)];
  if (roomActive(sketch)) {
    updates.push(env.DB.prepare("UPDATE multiuser_rooms SET updated_at = ? WHERE id = ?").bind(now, sketch.room_id));
    if (editableBy === "only_me") {
      const room = env.ROOMS.get(env.ROOMS.idFromName(sketch.room_id!));
      await room.fetch(new Request("https://room.internal/snapshot", {
        method: "POST",
        headers: { "x-room-user-id": user.id, "x-room-user-name": user.displayName, "x-snapshot-kind": "manual" },
      }));
      updates.push(env.DB.prepare("UPDATE multiuser_rooms SET archived_at = ? WHERE id = ?").bind(now, sketch.room_id));
    }
  } else if (editableBy === "everyone") {
    const roomId = sketch.room_id ?? sketch.id;
    updates.push(env.DB.prepare(
      `INSERT INTO multiuser_rooms (id, sketch_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(sketch_id) DO UPDATE SET archived_at = NULL, updated_at = excluded.updated_at`,
    ).bind(roomId, sketch.id, sketch.owner_id, now, now));
  }
  await env.DB.batch(updates);
  return json({ sketch: sketchSummary(user, (await sketchById(env, sketch.id))!) });
}

async function saveThumbnail(request: Request, env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  const body = await requestBody(request);
  const canonicalDataUrl = body.canonicalDataUrl ?? body.dataUrl;
  const match = canonicalDataUrl ? String(canonicalDataUrl).match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/) : null;
  const revisionMatch = String(body.revisionDataUrl ?? "").match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
  if (!match && !revisionMatch) return error("Invalid thumbnail");
  const binary = match ? Uint8Array.from(atob(match[2]), (character) => character.charCodeAt(0)) : null;
  if (binary && binary.byteLength > 1000000) return error("Thumbnail is too large", 413);
  const now = new Date().toISOString();
  const updates: D1PreparedStatement[] = [];
  if (binary && match) {
    updates.push(env.DB.prepare("UPDATE sketches SET thumbnail = ?, thumbnail_type = ?, updated_at = ? WHERE id = ?")
      .bind(binary.buffer, match[1], now, sketch.id));
  }
  if (revisionMatch) {
    const revisionBinary = Uint8Array.from(atob(revisionMatch[2]), (character) => character.charCodeAt(0));
    if (revisionBinary.byteLength > 100000) return error("Revision thumbnail is too large", 413);
    const revisionId = typeof body.revisionId === "string" ? body.revisionId : sketch.current_revision_id;
    updates.push(
      env.DB.prepare("UPDATE sketch_revisions SET thumbnail = ?, thumbnail_type = ? WHERE id = ? AND sketch_id = ?")
        .bind(revisionBinary.buffer, revisionMatch[1], revisionId, sketch.id),
    );
  }
  await env.DB.batch(updates);
  return json({ ok: true });
}

async function deleteSketch(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canManage(user, sketch)) return error("Forbidden", 403);
  await env.DB.prepare("UPDATE sketches SET deleted_at = COALESCE(deleted_at, ?), public_slug = NULL WHERE id = ?").bind(new Date().toISOString(), sketch.id).run();
  return json({ ok: true });
}

async function getThumbnail(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  return thumbnailResponse(env, sketch.id);
}

async function thumbnailResponse(env: Env, sketchId: string, noStore = false): Promise<Response> {
  const row = await env.DB.prepare("SELECT thumbnail, thumbnail_type FROM sketches WHERE id = ? AND deleted_at IS NULL")
    .bind(sketchId).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
  if (!row?.thumbnail) return new Response(null, { status: 404 });
  const bytes = Array.isArray(row.thumbnail) ? Uint8Array.from(row.thumbnail) : row.thumbnail;
  return new Response(bytes, {
    headers: {
      "Content-Type": row.thumbnail_type ?? "image/jpeg",
      "Cache-Control": noStore ? "private, no-store" : "private, max-age=300",
    },
  });
}

async function getRevisionThumbnail(env: Env, user: AppUser, sketch: SketchRow, revisionId: string): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  const row = await env.DB.prepare(
    "SELECT thumbnail, thumbnail_type FROM sketch_revisions WHERE id = ? AND sketch_id = ?",
  ).bind(revisionId, sketch.id).first<{ thumbnail: ArrayBuffer | number[] | null; thumbnail_type: string | null }>();
  if (!row?.thumbnail) return getThumbnail(env, user, sketch);
  const bytes = Array.isArray(row.thumbnail) ? Uint8Array.from(row.thumbnail) : row.thumbnail;
  return new Response(bytes, {
    headers: {
      "Content-Type": row.thumbnail_type ?? "image/jpeg",
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function listRevisions(env: Env, user: AppUser, sketch: SketchRow): Promise<Response> {
  if (!canRead(user, sketch)) return error("Sketch not found", 404);
  const result = await env.DB.prepare(
     `SELECT r.id, r.kind, r.action, r.source_revision_id, r.trigger, r.created_at, r.compiled,
             u.display_name AS created_by_name, CASE WHEN r.id = ? THEN 1 ELSE 0 END AS saved
      FROM sketch_revisions r JOIN users u ON u.id = r.created_by
      WHERE r.sketch_id = ? ORDER BY r.created_at DESC`,
  ).bind(sketch.saved_revision_id, sketch.id).all();
  return json({ revisions: result.results.map((row) => ({
    id: row.id,
    kind: row.kind,
    action: row.action ?? (row.kind === "manual" ? "save" : row.kind),
    sourceRevisionId: row.source_revision_id ?? null,
    trigger: row.trigger ?? null,
    createdAt: row.created_at,
    createdByName: row.created_by_name,
    compiled: Boolean(row.compiled),
    saved: Boolean(row.saved),
    thumbnailUrl: `/api/sketches/${sketch.id}/revisions/${row.id}/thumbnail`,
  })) });
}

async function roomSketchById(env: Env, roomId: string): Promise<SketchRow | null> {
  const room = await env.DB.prepare("SELECT sketch_id FROM multiuser_rooms WHERE id = ? AND archived_at IS NULL")
    .bind(roomId).first<{ sketch_id: string }>();
  return room ? sketchById(env, room.sketch_id) : null;
}

async function listRooms(env: Env, user: AppUser): Promise<Response> {
  const result = await env.DB.prepare(
    `SELECT k.*, u.display_name AS owner_name, s.name AS section_name,
            p.title AS source_title, p.source_type,
            r.id AS room_id, r.archived_at AS room_archived_at
     FROM multiuser_rooms r
     JOIN sketches k ON k.id = r.sketch_id
     JOIN users u ON u.id = k.owner_id
     LEFT JOIN sections s ON s.id = k.section_id
     LEFT JOIN sketch_provenance p ON p.sketch_id = k.id AND p.depth = 0
     WHERE r.archived_at IS NULL AND k.deleted_at IS NULL AND k.editable_by = 'everyone'
       AND (k.owner_id = ? OR k.visibility = 'professor')
     ORDER BY r.updated_at DESC`,
  ).bind(user.id).all<SketchRow>();
  return json({ rooms: result.results.map((room) => sketchSummary(user, room)) });
}

async function deleteRoom(env: Env, user: AppUser, roomId: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const room = await env.DB.prepare("SELECT sketch_id FROM multiuser_rooms WHERE id = ?").bind(roomId).first<{ sketch_id: string }>();
  if (!room) return error("Room not found", 404);
  await env.DB.prepare("UPDATE sketches SET deleted_at = COALESCE(deleted_at, ?), public_slug = NULL WHERE id = ?").bind(new Date().toISOString(), room.sketch_id).run();
  return json({ ok: true });
}

async function openRoomSocket(request: Request, env: Env, user: AppUser, roomId: string): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return error("Expected WebSocket", 426);
  const sketch = await roomSketchById(env, roomId);
  if (!sketch || sketch.editable_by !== "everyone" || !canRead(user, sketch)) return error("Room not found", 404);
  const headers = new Headers(request.headers);
  headers.set("x-room-id", roomId);
  headers.set("x-room-session", await sha256(cookieValue(request, sessionCookie)!));
  headers.set("x-room-user-id", user.id);
  headers.set("x-room-user-name", user.displayName);
  const forwarded = new Request(request, { headers });
  const room = env.ROOMS.get(env.ROOMS.idFromName(roomId));
  return room.fetch(forwarded);
}

async function adminData(env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const [users, sections, categories, classes] = await Promise.all([
    env.DB.prepare(
      `SELECT u.id, COALESCE(u.atproto_handle, u.username) AS username, u.display_name, ${effectiveRole("u")} AS role, COALESCE(u.role_override, u.role) AS assigned_role,
              u.section_id, u.class, s.name AS section_name, u.created_at
       FROM users u LEFT JOIN sections s ON s.id = u.section_id
       ORDER BY role, u.display_name`,
    ).bind(env.ATPROTO_ADMIN_DID ?? null).all(),
    env.DB.prepare("SELECT id, name FROM sections ORDER BY name").all(),
    env.DB.prepare("SELECT name, description FROM category_order ORDER BY position").all(),
    env.DB.prepare("SELECT name FROM class_values ORDER BY position").all(),
  ]);
  return json({ users: users.results, sections: sections.results, categories: categories.results, classes: classes.results.map((row) => String((row as { name: string }).name)) });
}

async function classValues(env: Env): Promise<Response> {
  const result = await env.DB.prepare("SELECT name FROM class_values ORDER BY position").all();
  return json({ classes: result.results.map((row) => String((row as { name: string }).name)) });
}

async function updateClassValues(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const classes = Array.isArray(body.classes) ? body.classes.map(String).map((name) => name.trim()).filter(Boolean) : [];
  if (new Set(classes).size !== classes.length) return error("Classes must be unique");
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET class = '' WHERE class NOT IN (SELECT value FROM json_each(?))").bind(JSON.stringify(classes)),
    env.DB.prepare("UPDATE sketches SET class = '' WHERE class NOT IN (SELECT value FROM json_each(?))").bind(JSON.stringify(classes)),
    env.DB.prepare("DELETE FROM class_values"),
    ...classes.map((name, position) => env.DB.prepare("INSERT INTO class_values (name, position) VALUES (?, ?)").bind(name, position)),
  ]);
  return json({ classes });
}

async function categoryOrder(env: Env): Promise<Response> {
  const result = await env.DB.prepare("SELECT name AS id, description AS name FROM category_order ORDER BY position").all();
  return json({ categories: result.results });
}

async function updateCategoryOrder(request: Request, env: Env, user: AppUser): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const body = await requestBody(request);
  const categories = Array.isArray(body.categories) ? body.categories.map((value) => {
    const item = value && typeof value === "object" ? value as Record<string, unknown> : {};
    return {
      id: String(item.id ?? "").trim().slice(0, 120),
      originalId: String(item.originalId ?? "").trim().slice(0, 120),
      name: String(item.name ?? "").trim().slice(0, 120),
    };
  }) : [];
  if (categories.some((category) => !category.id || !category.name)) return error("Category ID and name are required");
  if (new Set(categories.map((category) => category.id)).size !== categories.length) return error("Category IDs must be unique");
  const originalIds = categories.map((category) => category.originalId).filter(Boolean);
  if (new Set(originalIds).size !== originalIds.length) return error("Original category IDs must be unique");
  const previous = await env.DB.prepare("SELECT name FROM category_order").all();
  const previousIds = new Set((previous.results as Array<{ name: string }>).map((row) => row.name));
  if (categories.some((category) => category.originalId && !previousIds.has(category.originalId))) return error("Category changed; reload and try again", 409);
  const next = new Set(categories.map((category) => category.originalId));
  const statements = [];
  for (const row of previous.results as Array<{ name: string }>) {
    if (!next.has(row.name)) statements.push(env.DB.prepare("UPDATE sketches SET category = '' WHERE category = ?").bind(row.name));
  }
  const renames = categories.filter((category) => category.originalId && category.originalId !== category.id).map((category) => ({ ...category, temporaryId: `category-rename-${crypto.randomUUID()}` }));
  for (const category of renames) {
    statements.push(env.DB.prepare("UPDATE sketches SET category = ? WHERE category = ?").bind(category.temporaryId, category.originalId));
  }
  for (const category of renames) {
    statements.push(env.DB.prepare("UPDATE sketches SET category = ? WHERE category = ?").bind(category.id, category.temporaryId));
  }
  statements.push(env.DB.prepare("DELETE FROM category_order"));
  for (const [position, category] of categories.entries()) statements.push(env.DB.prepare("INSERT INTO category_order (name, description, position) VALUES (?, ?, ?)").bind(category.id, category.name, position));
  await env.DB.batch(statements);
  return json({ categories: categories.map((category) => ({ id: category.id, name: category.name })) });
}

async function updateStudent(request: Request, env: Env, user: AppUser, id: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const existing = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<Record<string, string | null>>();
  if (!existing) return error("User not found", 404);
  const body = await requestBody(request);
  const displayName = body.displayName === undefined ? String(existing.display_name) : String(body.displayName).trim().slice(0, 120);
  const existingRole = existing.role_override ?? existing.role;
  const role = body.role === undefined ? existingRole : body.role;
  const sectionId = body.sectionId === undefined ? existing.section_id : body.sectionId === null ? null : String(body.sectionId);
  const className = body.className === undefined ? String(existing.class ?? "") : String(body.className).trim().slice(0, 80);
  if (!displayName) return error("Display name is required");
  if (role !== "admin" && role !== "student" && role !== "visitor") return error("Role is required");
  if (role === "student" && sectionId && !await env.DB.prepare("SELECT id FROM sections WHERE id = ?").bind(sectionId).first()) return error("Section not found");
  if (className && !await env.DB.prepare("SELECT name FROM class_values WHERE name = ?").bind(className).first()) return error("Class not found");
  await env.DB.prepare("UPDATE users SET display_name = ?, role = ?, role_override = ?, section_id = ?, class = ? WHERE id = ?")
    .bind(displayName, role === "admin" ? "admin" : "student", role === "visitor" ? role : null, role === "student" ? sectionId : null, className, id).run();
  if (existingRole === "student" && role !== "visitor" && (role !== existingRole || sectionId !== existing.section_id)) {
    await env.DB.batch([
      env.DB.prepare("UPDATE sketches SET section_id = ?, updated_at = ? WHERE owner_id = ?")
        .bind(role === "student" ? sectionId : null, new Date().toISOString(), id),
      env.DB.prepare("UPDATE demos SET section_id = ?, updated_at = ? WHERE owner_id = ?")
        .bind(role === "student" ? sectionId : null, new Date().toISOString(), id),
    ]);
  }
  return json({ ok: true });
}

async function deleteStudent(env: Env, user: AppUser, id: string): Promise<Response> {
  if (user.role !== "admin") return error("Forbidden", 403);
  const existing = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(id).first();
  if (!existing) return error("User not found", 404);
  const sketches = await env.DB.prepare("SELECT id FROM sketches WHERE owner_id = ? AND purpose IS NULL LIMIT 1").bind(id).first();
  if (sketches) return error("This user owns sketches; delete or transfer them first", 409);
  const demos = await env.DB.prepare("SELECT id FROM demos WHERE owner_id = ? LIMIT 1").bind(id).first();
  if (demos) return error("This user owns demos; delete or transfer them first", 409);
  const party = await env.DB.prepare(
    `SELECT r.id FROM multiuser_rooms r
     JOIN sketches k ON k.id = r.sketch_id
     WHERE k.owner_id = ? AND k.purpose = 'party'`,
  ).bind(id).first<{ id: string }>();
  if (party) {
    const object = env.ROOMS.get(env.ROOMS.idFromName(party.id));
    await object.fetch(new Request("https://room.internal/close", { method: "POST" }));
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(id),
    env.DB.prepare("DELETE FROM sketches WHERE owner_id = ? AND purpose = 'party'").bind(id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(id),
  ]);
  return json({ ok: true });
}

async function updateProfile(request: Request, env: Env, user: AppUser): Promise<Response> {
  const body = await requestBody(request);
  const displayName = String(body.displayName ?? "").trim().slice(0, 120);
  if (!displayName) return error("Display name is required");
  await env.DB.prepare("UPDATE users SET display_name = ? WHERE id = ?").bind(displayName, user.id).run();
  return json({ user: { ...publicUser(user), displayName } });
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const { request, env } = context;
  const url = new URL(request.url);
  if (url.pathname.startsWith("/api/internal/jetstream/")) return studioJetstream(request, env, url.pathname.slice("/api/internal/jetstream/".length));
  if (url.pathname.startsWith("/api/assets/") && request.method === "GET") {
    const path = url.pathname.slice("/api/assets/".length);
    const headers = new Headers({ "Access-Control-Allow-Origin": "*" });
    const object = path.startsWith(texturePrefix) || path.startsWith("v1/") ? await env.TEXTURES.get(path) : null;
    if (!object) return new Response(null, { status: 404, headers });
    object.writeHttpMetadata(headers);
    headers.set("etag", object.httpEtag);
    headers.set("Cache-Control", headers.get("Cache-Control") ?? "public, max-age=86400");
    return new Response(object.body, { headers });
  }
  const parts = url.pathname.split("/").filter(Boolean).slice(1);
  try {
    if (request.method === "POST" && parts.join("/") === "internal/workspace-sync") {
      const token = env.ATPROTO_WORKSPACE_SYNC_TOKEN;
      const authorization = request.headers.get("Authorization");
      if (!token || url.origin !== env.ATPROTO_ORIGIN || !authorization
        || await sha256(authorization) !== await sha256(`Bearer ${token}`)) {
        return error("Forbidden", 403, { "Cache-Control": "no-store" });
      }
      context.waitUntil(syncWorkspace(env, url.origin));
      return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
    }
    if (request.method === "GET" && parts[0] === "public-demos" && parts[1]?.startsWith("render.")) {
      const job = await activeStudioRender(env, parts[1].slice(7));
      if (job) return serveStudioPublication(env, job.item_token, "demo", parts.slice(2));
    }
    if (request.method === "GET" && isStudioPublication(parts[1] ?? null)) {
      if (parts[0] === "public-demos" && parts[2] === "video" && parts.length === 3) return studioShowcaseVideoLink(request, env, parts[1]);
      if (parts[0] === "public" || parts[0] === "public-demos") {
        return serveStudioPublication(env, parts[1], parts[0] === "public" ? "sketch" : "demo", parts.slice(2));
      }
      if (parts[0] === "publication-assets" && parts.length === 3) return serveStudioPublicationAsset(env, parts[1], parts[2]);
    }
    if (parts[0] === "spaces") return await studioRoute(request, env, parts.slice(1));
    if (parts[0] === "sketches" && parts[1]?.startsWith(studioSketchPrefix)) {
      return await studioRoute(request, env, parts.slice(2), parts[1]);
    }
    if (parts[0] === "rooms" && parts[1] === "live" && parts[2]?.startsWith(studioSketchPrefix)) {
      return await studioRoute(request, env, parts);
    }
    if (parts[0] === "demos" && (parts[1]?.startsWith(studioSketchPrefix) || !parts[1] && url.searchParams.has("space"))) {
      return await studioRoute(request, env, parts);
    }
    if (hasStudioCookie(request)) {
      if (request.method === "GET" && parts.join("/") === "auth/me") {
        const studio = await studioIdentity(request, env);
        if (studio) return json({ user: studioUser(studio, env) }, 200, { "Cache-Control": "private, no-store" });
      }
      if (request.method === "POST" && parts.join("/") === "auth/logout") {
        if (request.headers.get("Origin") !== url.origin) return error("Forbidden", 403);
        const result = await handleLogout(request, env);
        result.headers.append("Set-Cookie", await clearStudioSession(request, env));
        return result;
      }
      if (request.method === "POST" && parts.join("/") === "demos") {
        const studio = await studioIdentity(request, env);
        if (studio) return await studioRoute(request, env, parts);
      }
      if (request.method === "POST" && parts.join("/") === "sketches") {
        const studio = await studioIdentity(request, env);
        if (studio) return await studioRoute(request, env, ["sketches"]);
      }
    }
    if (request.method === "GET" && parts.join("/") === "library") return listLibrary(env);
    if (request.method === "POST" && parts.join("/") === "auth/atproto/start") return await handleAtprotoStart(request, env);
    if (request.method === "GET" && parts.join("/") === "auth/atproto/callback") return await handleAtprotoCallback(request, env, promise => context.waitUntil(promise));
    if (request.method === "GET" && parts.join("/") === "auth/atproto/client-metadata.json") return await atprotoOAuthMetadata(request, env, false);
    if (request.method === "GET" && parts.join("/") === "auth/atproto/jwks.json") return await atprotoOAuthMetadata(request, env, true);
    if (request.method === "POST" && parts.join("/") === "auth/logout") return handleLogout(request, env);
    if (request.method === "GET" && parts.join("/") === "public-showcase") {
      const token = url.searchParams.get("public");
      if (isStudioPublication(token)) {
        const snapshot = await studioSnapshot(env, token, "showcase");
        if (!snapshot?.showcase) return error("Showcase not found", 404, showcaseCacheHeaders);
        const ready = await studioVideoReady(env, token);
        for (const group of snapshot.showcase.groups) {
          for (const item of group.items) item.hasVideo = Boolean(item.publicToken && ready.has(item.publicToken));
        }
        return json(snapshot.showcase, 200, showcaseCacheHeaders);
      }
      return await loadPublicShowcase(env, url.searchParams.get("public") ?? "");
    }
    if (request.method === "GET" && parts.join("/") === "public-showcase/link") {
      const studioAdmin = env.ATPROTO_STUDIO_ADMIN_DID ?? env.ATPROTO_ADMIN_DID;
      const native = studioAdmin && await env.DB.prepare("SELECT token FROM studio_publications WHERE owner_did = ? AND kind = 'showcase' ORDER BY created_at DESC LIMIT 1")
        .bind(studioAdmin).first<string>("token");
      if (native) return json({ token: native }, 200, showcaseCacheHeaders);
      const link = env.ATPROTO_ADMIN_DID
        ? await env.DB.prepare("SELECT showcase_public_slug AS token FROM users WHERE atproto_did = ?")
          .bind(env.ATPROTO_ADMIN_DID).first<{ token: string | null }>()
        : null;
      if (!link?.token) return error("Showcase not found", 404, showcaseCacheHeaders);
      return json({ token: link.token }, 200, showcaseCacheHeaders);
    }
    if (request.method === "GET" && parts[0] === "public-showcase" && parts[1] === "stream" && parts.length === 3) {
      if (isStudioPublication(parts[2])) return json({ url: null }, 200, showcaseCacheHeaders);
      return await serveShowcaseStream(env, parts[2]);
    }
    if ((request.method === "GET" || request.method === "HEAD") && parts[0] === "showcase-master" && parts.length === 2) {
      return await serveShowcaseMaster(request, env, parts[1]);
    }
    if ((request.method === "GET" || request.method === "HEAD") && parts[0] === "public-showcase"
      && parts[1] === "video" && parts.length === 3) {
      if (isStudioPublication(parts[2])) return studioShowcaseVideo(request, env, parts[2]);
      return await serveShowcaseVideo(request, env, parts[2]);
    }
    if (request.method === "GET" && parts[0] === "public" && parts[1] && parts.length === 2) return getPublicSketch(env, parts[1]);
    if (request.method === "GET" && parts[0] === "public" && parts[1] && parts[2] === "thumbnail" && parts.length === 3) {
      const publicRow = await publicSketchId(env, parts[1]);
      return publicRow ? thumbnailResponse(env, publicRow.id, true) : error("Sketch not found", 404, showcaseCacheHeaders);
    }
    if (request.method === "GET" && parts[0] === "previews" && parts[1] && parts[2] === "thumbnail" && parts.length === 3) {
      const preview = await env.DB.prepare("SELECT 1 FROM sketches WHERE id = ? AND visibility = 'professor' AND is_draft = 0 AND deleted_at IS NULL").bind(parts[1]).first();
      return preview ? thumbnailResponse(env, parts[1], true) : new Response(null, { status: 404 });
    }
    if (request.method === "GET" && parts[0] === "demo-previews" && parts[1] && parts[2] === "thumbnail" && parts.length === 3) {
      const preview = await env.DB.prepare("SELECT 1 FROM demos WHERE id = ? AND visibility = 'professor' AND deleted_at IS NULL").bind(parts[1]).first();
      return preview ? demoThumbnail(env, parts[1]) : new Response(null, { status: 404 });
    }
    if (parts[0] === "showcase-runner" && parts.length === 2) {
      return await studioRenderAction(request, env, parts[1]) ?? await handleShowcaseRunner(request, env, parts[1]);
    }
    if (!legacyVideo && parts.join("/") === "showcase-render-upload" && env.VIDEO_EXPORTS) {
      const token = request.headers.get("Authorization")?.replace(/^Bearer /, "");
      if (!token) return error("Forbidden", 403);
      const native = await activeStudioRender(env, token);
      if (native) return multipartVideo(request, env.VIDEO_EXPORTS, url, studioMasterKey(token), "mp4");
      const job = await env.DB.prepare(`SELECT d.id, job.revision FROM demos d ${exportScope}`)
        .bind(token).first<{ id: string; revision: string }>();
      if (!job) return error("Export expired", 409);
      return multipartVideo(request, env.VIDEO_EXPORTS, url, showcaseMasterKey(job.id, job.revision, token), "mp4");
    }
    if (parts[0] === "public-demos") return handlePublicDemo(request, env, parts.slice(1), {
      sketch: (id, thumbnailUrl, lastCompiled, before) => getReadonlySketch(env, id, thumbnailUrl, lastCompiled, before),
      thumbnail: id => thumbnailResponse(env, id, true),
    });
    if ((request.method === "GET" || request.method === "HEAD") && parts.join("/") === "audio-source") {
      const source = url.searchParams.get("url");
      const studio = await studioIdentity(request, env);
      const user = studio ? { id: studio.did } : await currentUser(request, env);
      if (!user && (!source || !await canProxySharedMedia(env, url, source))) {
        return error("Authentication required", 401);
      }
      const actor = user ? `user:${user.id}` : `ip:${await sha256(request.headers.get("CF-Connecting-IP") ?? "")}`;
      return withMediaTransfer(request, env.DB, `audio:${actor}`, 60_000, (signal, release) =>
        proxyAudioSource(request, allowedRemoteMediaUrl, signal, release, promise => context.waitUntil(promise)), true);
    }
    if (!legacyVideo && parts.join("/") === "texture-source" && request.method === "GET" && (url.searchParams.get("demo")?.startsWith("render.") || isStudioPublication(url.searchParams.get("demo") ?? url.searchParams.get("sketch")))
      && await canProxySharedMedia(env, url, url.searchParams.get("url") ?? "", false)) return proxyTextureSource(request, env.DB, "render:" + await sha256(url.searchParams.get("demo")!));
    const acceptsStudioIdentity = parts[0] === "texture-source" || parts[0] === "admin" && (parts[1] === "library" || parts.join("/") === "admin/showcase/video-export");
    const identity = acceptsStudioIdentity ? await studioIdentity(request, env) : null;
    const user = identity ? { ...studioUser(identity, env), id: identity.did } as AppUser : await currentUser(request, env);
    if (!user) return error("Authentication required", 401);
    if (identity && !["GET", "HEAD"].includes(request.method) && request.headers.get("Origin") !== url.origin) return error("Forbidden", 403);
    if (parts[0] === "admin" && parts[1] === "spaces" && parts.length <= 3) {
      const authority = await env.DB.prepare("SELECT atproto_did FROM users WHERE id = ?").bind(user.id).first<string>("atproto_did");
      if (!authority || authority !== env.ATPROTO_ADMIN_DID) return error("Forbidden", 403);
      const headers = { "Cache-Control": "no-store" };
      const origin = workspaceOrigin(env, url.origin);
      if (request.method === "GET" && parts.length === 2) {
        return json(await workspaceStatus(env.DB, origin), 200, headers);
      }
      if (request.method === "POST" && parts[2] === "sync") {
        if (request.headers.get("Origin") !== url.origin) return error("Forbidden", 403);
        context.waitUntil(syncWorkspace(env, origin));
        return json({ queued: true }, 202, headers);
      }
      if (parts[2] === "members") return await manageWorkspaceMembers(request, env, url);
      if (request.method === "GET" && parts[2] === "export") {
        return json(await exportWorkspacePage(env, origin, url.searchParams.get("cursor"), url.searchParams.get("revision")), 200, headers);
      }
      return error("Not found", 404, headers);
    }
    if ((request.method === "GET" || request.method === "HEAD") && parts.join("/") === "texture-source") return proxyTextureSource(request, env.DB, user.id);
    if (parts.join("/") === "admin/showcase/video-export") return await uploadVideoExport(request, env, user, url);
    if (!legacyVideo && parts.join("/") === "admin/showcase/exports") return user.role === "admin" ? exportQueue(request, env) : error("Forbidden", 403);
    if (parts.join("/") === "admin/showcase/config") return await handleShowcaseConfig(request, env, user);
    if (request.method === "GET" && parts.join("/") === "admin/showcase/video-check") {
      return await checkShowcaseVideo(env, user, url.searchParams.get("demo") ?? "");
    }
    if (parts.join("/") === "admin/showcase/public-link") return await manageShowcaseLink(env, user, request.method);
    if (request.method === "GET" && parts.join("/") === "auth/me") return json({ user: publicUser(user) });
    if (request.method === "PATCH" && parts.join("/") === "auth/profile") return updateProfile(request, env, user);
    if (request.method === "GET" && parts.join("/") === "sections") {
      const result = await env.DB.prepare("SELECT id, name FROM sections ORDER BY name").all();
      return json({ sections: result.results });
    }
    if (request.method === "GET" && parts.join("/") === "categories") return categoryOrder(env);
    if (request.method === "GET" && parts.join("/") === "classes") return classValues(env);
    if (request.method === "PATCH" && parts.join("/") === "admin/categories") return updateCategoryOrder(request, env, user);
    if (request.method === "PATCH" && parts.join("/") === "admin/classes") return updateClassValues(request, env, user);
    if (request.method === "GET" && parts.join("/") === "admin/library/source") return user.role === "admin" ? proxyTextureSource(request, env.DB, user.id, true) : error("Forbidden", 403);
    if (request.method === "POST" && parts.join("/") === "admin/library/rebuild") return rebuildLibraryIndex(env, user);
    if (request.method === "POST" && parts.join("/") === "admin/library/migrate-legacy") return migrateLegacyLibrary(env, user);
    if (request.method === "PUT" && parts.join("/") === "admin/library/pack") return saveLibraryPack(request, env, user);
    if (request.method === "DELETE" && parts[0] === "admin" && parts[1] === "library" && parts[2] === "pack" && parts.length === 4) return deleteLibraryPack(env, user, decodeURIComponent(parts[3]));
    if (request.method === "PUT" && parts.join("/") === "admin/library") return uploadLibraryTexture(request, env, user);
    if (request.method === "PATCH" && parts[0] === "admin" && parts[1] === "library" && parts.length === 3) return updateLibraryTextureMetadata(request, env, user, decodeURIComponent(parts[2]));
    if (request.method === "DELETE" && parts[0] === "admin" && parts[1] === "library" && parts.length === 3) return deleteLibraryTexture(env, user, decodeURIComponent(parts[2]));
    if (parts[0] === "admin" && parts[1] === "users" && parts.length === 2 && request.method === "GET") return adminData(env, user);
    if (parts[0] === "admin" && parts[1] === "users" && parts[2] && request.method === "PATCH") return updateStudent(request, env, user, parts[2]);
    if (parts[0] === "admin" && parts[1] === "users" && parts[2] && request.method === "DELETE") return deleteStudent(env, user, parts[2]);
    if (parts[0] === "rooms" && parts.length === 1 && request.method === "GET") return listRooms(env, user);
    if (parts[0] === "rooms" && parts[1] === "live" && parts[2] && request.method === "GET") return openRoomSocket(request, env, user, parts[2]);
    if (parts[0] === "rooms" && parts[1] && parts.length === 2 && request.method === "DELETE") return deleteRoom(env, user, parts[1]);
    if (parts[0] === "demos") return await handleDemos(request, env, user, parts.slice(1), undefined, forkRequest => createSketch(forkRequest, env, user));
    if (parts[0] !== "sketches") return error("Not found", 404);
    if (parts.length === 1 && request.method === "GET") return listSketches(request, env, user);
    if (parts.length === 1 && request.method === "POST") return createSketch(request, env, user);
    const sketch = parts[1] ? await sketchById(env, parts[1]) : null;
    if (!sketch) return error("Sketch not found", 404);
    if (parts.length === 2 && request.method === "GET") return getSketch(env, user, sketch.id, url.searchParams.get("revision") ?? undefined, url.searchParams.has("lastCompiled"));
    if (parts.length === 2 && request.method === "PATCH") return updateSketch(request, env, user, sketch);
    if (parts.length === 2 && request.method === "DELETE") return deleteSketch(env, user, sketch);
    if (parts[2] === "public-link" && parts.length === 3 && request.method === "POST") return createPublicLink(env, user, sketch);
    if (parts[2] === "public-link" && parts.length === 3 && request.method === "DELETE") return revokePublicLink(env, user, sketch);
    if (parts[2] === "revisions" && parts.length === 3 && request.method === "GET") return listRevisions(env, user, sketch);
    if (parts[2] === "revisions" && parts.length === 3 && request.method === "POST") {
      if (!canManage(user, sketch)) return error("Forbidden", 403);
      if (roomActive(sketch)) {
        const body = await requestBody(request);
        if (body.kind !== "manual") return error("Collaborative sketches only support manual snapshots", 403);
        const object = env.ROOMS.get(env.ROOMS.idFromName(sketch.room_id!));
        const snapshot = await object.fetch(new Request("https://room.internal/snapshot", {
          method: "POST",
          headers: { "x-room-user-id": user.id, "x-room-user-name": user.displayName, "x-snapshot-kind": "manual" },
        }));
        if (!snapshot.ok) return error("Could not snapshot the collaborative sketch", 503);
        const current = await sketchById(env, sketch.id);
        return json({ id: current?.saved_revision_id ?? sketch.saved_revision_id, unchanged: false });
      }
      return json(await addRevision(env, user, sketch, await requestBody(request)));
    }
    if (parts[2] === "revisions" && parts[3] && parts[4] === "thumbnail" && request.method === "GET") {
      return getRevisionThumbnail(env, user, sketch, parts[3]);
    }
    if (parts[2] === "revisions" && parts[3] && parts.length === 4 && request.method === "GET") {
      return getSketch(env, user, sketch.id, parts[3]);
    }
    if (parts[2] === "thumbnail" && request.method === "GET") return getThumbnail(env, user, sketch);
    if (parts[2] === "thumbnail" && request.method === "PUT") return saveThumbnail(request, env, user, sketch);
    return error("Not found", 404);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return error(message, 400);
  }
};
