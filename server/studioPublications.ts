import { isNativeShareToken, sharePath } from "../src/publicLinks";
import type { DemoRecord, SketchPackage } from "../src/online";

export type PublicationKind = "sketch" | "demo" | "showcase";
export type PublicationSnapshot = {
  title: string;
  sketch?: SketchPackage;
  demo?: DemoRecord;
  sources?: Record<string, SketchPackage>;
  thumbnail?: { type: string; base64: string };
  assets?: Array<{ type: string; base64: string }>;
  showcase?: import("../src/showcaseConfig").PublicShowcase;
  children?: Array<{ kind: "sketch" | "demo"; subject: string; snapshot: PublicationSnapshot }>;
};

export interface PublicationEnv {
  DB: D1Database;
  TEXTURES: R2Bucket;
  VIDEO_EXPORTS?: R2Bucket;
}

export const publicationHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
};

const prefix = "studio-publications/";
export const isStudioPublication = isNativeShareToken;

export function studioPublicationToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return "space." + Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function publishedToken(env: PublicationEnv, kind: PublicationKind, id: string) {
  return env.DB.prepare("SELECT token FROM studio_publications WHERE kind = ? AND subject = ?")
    .bind(kind, id).first<string>("token");
}

export async function addPublicationLinks(
  env: PublicationEnv, kind: "sketch" | "demo", did: string,
  items: Array<{ id: string; owned: boolean; publicLink?: string | null; hasPublicLink?: boolean }>,
) {
  if (!items.length) return;
  const { results } = await env.DB.prepare(`SELECT subject, token, owner_did FROM studio_publications
    WHERE kind = ? AND subject IN (SELECT value FROM json_each(?))`)
    .bind(kind, JSON.stringify(items.map(item => item.id))).all<{ subject: string; token: string; owner_did: string }>();
  const tokens = new Map(results.map(row => [row.subject, row]));
  for (const item of items) {
    const publication = tokens.get(item.id);
    if (!publication) continue;
    if (item.owned && publication.owner_did === did) item.publicLink = publicationPath(kind, item.id, publication.token);
    item.hasPublicLink = true;
  }
}

export function publicationPath(kind: PublicationKind, id: string, token: string) {
  return kind === "showcase" ? `/showcase?public=${encodeURIComponent(token)}` : sharePath(kind, id, token);
}

export async function publishStudioSnapshot(
  env: PublicationEnv, kind: PublicationKind, subject: string, did: string,
  build: (token: string) => Promise<PublicationSnapshot>,
) {
  const existing = await publishedToken(env, kind, subject);
  if (existing) return existing;
  const token = studioPublicationToken();
  const { children = [], ...snapshot } = await build(token);
  const object = prefix + token;
  const keys = [object, ...children.map((_, index) => `${object}.${index}`)];
  const options = { httpMetadata: { contentType: "application/json" } };
  const clean = () => env.TEXTURES.delete(keys).catch(() => {});
  try {
    for (const [index, child] of children.entries()) {
      await env.TEXTURES.put(keys[index + 1], JSON.stringify(child), options);
    }
    await env.TEXTURES.put(object, JSON.stringify(snapshot), options);
  } catch (error) {
    await clean();
    throw error;
  }
  try {
    const result = await env.DB.prepare(`INSERT INTO studio_publications (token, kind, subject, owner_did, title, created_at)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(kind, subject) DO NOTHING`)
      .bind(token, kind, subject, did, snapshot.title, new Date().toISOString()).run();
    if (result.meta.changes) return token;
  } catch (error) {
    await clean();
    throw error;
  }
  await clean();
  const winner = await publishedToken(env, kind, subject);
  if (!winner) throw new Error("Publication changed. Try again.");
  return winner;
}

export async function revokeStudioSnapshot(env: PublicationEnv, kind: PublicationKind, subject: string, did: string) {
  const videoObjects = kind === "showcase" && env.VIDEO_EXPORTS
    ? (await env.DB.prepare(`SELECT j.object_key FROM studio_showcase_jobs j JOIN studio_publications p ON p.token=j.publication_token
        WHERE p.kind='showcase' AND p.subject=? AND p.owner_did=? AND j.object_key IS NOT NULL`)
        .bind(subject, did).all<{ object_key: string }>()).results.map(row => row.object_key)
    : [];
  const token = await env.DB.prepare("DELETE FROM studio_publications WHERE kind = ? AND subject = ? AND owner_did = ? RETURNING token")
    .bind(kind, subject, did).first<string>("token");
  if (token) {
    if (videoObjects.length) await env.VIDEO_EXPORTS?.delete(videoObjects).catch(() => {});
    const object = await env.TEXTURES.get(prefix + token).catch(() => null);
    const released = await object?.json<PublicationSnapshot>().catch(() => null);
    const children = released?.showcase?.groups.flatMap(group => group.items.map(item => item.publicToken))
      .filter((child): child is string => isStudioPublication(child ?? null) && child!.startsWith(token + ".")) ?? [];
    await env.TEXTURES.delete([prefix + token, ...children.map(child => prefix + child)]).catch(() => {});
  }
}

export async function studioSnapshot(env: PublicationEnv, token: string, kind?: PublicationKind, subject?: string) {
  if (!isStudioPublication(token)) return null;
  const parent = token.split(".", 2).join(".");
  const row = await env.DB.prepare("SELECT kind, subject FROM studio_publications WHERE token = ?")
    .bind(parent).first<{ kind: PublicationKind; subject: string }>();
  if (!row) return null;
  if (parent !== token) {
    if (row.kind !== "showcase") return null;
    const object = await env.TEXTURES.get(prefix + token);
    const child = await object?.json<NonNullable<PublicationSnapshot["children"]>[number]>();
    return child && (!kind || child.kind === kind) && (!subject || child.subject === subject) ? child.snapshot : null;
  }
  if ((kind && row.kind !== kind) || (subject && row.subject !== subject)) return null;
  const object = await env.TEXTURES.get(prefix + token);
  return object?.json<PublicationSnapshot>() ?? null;
}

function assetResponse(asset: { type: string; base64: string } | undefined) {
  if (!asset) return new Response(null, { status: 404, headers: publicationHeaders });
  return new Response(Uint8Array.from(atob(asset.base64), char => char.charCodeAt(0)), {
    headers: { ...publicationHeaders, "Content-Type": asset.type, "X-Content-Type-Options": "nosniff" },
  });
}

export async function serveStudioPublication(env: PublicationEnv, token: string, kind: PublicationKind, path: string[]) {
  const snapshot = await studioSnapshot(env, token, kind);
  const missing = () => Response.json({ error: "Publication not found" }, { status: 404, headers: publicationHeaders });
  if (!snapshot) return missing();
  if (path[0] === "thumbnail" && path.length === 1) return assetResponse(snapshot.thumbnail);
  if (kind === "demo" && path[0] === "sketches" && path.length === 2) {
    const sketch = snapshot.sources && Object.hasOwn(snapshot.sources, path[1]) ? snapshot.sources[path[1]] : null;
    return Response.json({ sketch }, { headers: publicationHeaders });
  }
  if (path.length) return missing();
  if (kind === "showcase") return Response.json(snapshot.showcase, { headers: publicationHeaders });
  return Response.json(kind === "demo" ? { demo: snapshot.demo } : { sketch: snapshot.sketch }, { headers: publicationHeaders });
}

export async function serveStudioPublicationAsset(env: PublicationEnv, token: string, index: string) {
  const snapshot = await studioSnapshot(env, token);
  if (!/^(0|[1-9]\d{0,3})$/.test(index)) return assetResponse(undefined);
  return assetResponse(snapshot?.assets?.[Number(index)]);
}

export function toPublicationAsset(bytes: Uint8Array, type: string) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return { type, base64: btoa(binary) };
}

export function publicSketchSnapshot(sketch: SketchPackage, thumbnailUrl = ""): SketchPackage {
  return {
    ...sketch, thumbnailUrl, owned: false, editable: false, manageable: false, historical: false,
    hasPublicLink: false, publicLink: null, room: null, sourceSketchId: null, sourceSketchTitle: null,
    sourceSketchType: null, provenance: [],
  };
}
