import { studioImageTypes, studioMediaCollection } from "./studioSchema";
import { content, encodeTarget, jsonBlob, parseTarget, upload, type Target } from "./studioSketches";
import { pageThrough, spaceClient, requireStudioAccess, studioWriters, StudioError, type StudioActor } from "./studioSpaces";
import { spaceRequest } from "./atprotoSpaces";
import { toPublicationAsset } from "./studioPublications";
import type { SpaceRef } from "@atproto/lex-space";

const types = [...studioImageTypes, "audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4", "audio/webm", "audio/flac"];
type MediaRecord = {
  $type: typeof studioMediaCollection; name: string; type: string; blob: Awaited<ReturnType<typeof upload>>; createdAt: string;
};

function row(value: unknown): MediaRecord | undefined {
  const media = value as Partial<MediaRecord> | undefined;
  if (media?.$type === studioMediaCollection && typeof media.name === "string" && typeof media.type === "string" && types.includes(media.type) && media.blob) {
    return media as MediaRecord;
  }
}

export function studioMediaUrl(id: string) { return `/api/spaces/media/${encodeURIComponent(id)}`; }

async function getMedia(actor: StudioActor, target: Target) {
  const client = spaceClient(actor, target.ref);
  const { body } = await client.getRecord(studioMediaCollection, target.key, { repo: target.repo });
  const media = row(body.value);
  if (!media) throw new StudioError("Media not found", 404);
  return media;
}

export async function uploadStudioMedia(actor: StudioActor, ref: SpaceRef, input: Record<string, unknown>) {
  await requireStudioAccess(actor, ref);
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  const type = typeof input.type === "string" ? input.type.toLowerCase() : "";
  const data = typeof input.data === "string" ? input.data : "";
  if (!name || !types.includes(type) || !data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new StudioError("Choose an image or audio file");
  if (data.length > 10_700_000) throw new StudioError("Media must fit within 8 MB", 413);
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  if (bytes.length > 8_000_000) throw new StudioError("Media must fit within 8 MB", 413);
  const media: MediaRecord = { $type: studioMediaCollection, name, type, blob: jsonBlob(await upload(actor, bytes, studioImageTypes.includes(type) ? type : undefined)), createdAt: new Date().toISOString() };
  const key = crypto.randomUUID();
  await spaceRequest(actor.session, "com.atproto.space.createRecord", { json: {
    space: ref.toString(), repo: actor.did, collection: studioMediaCollection, rkey: key, record: media,
  } });
  const id = encodeTarget({ ref, repo: actor.did, key });
  return { id, name, type, url: studioMediaUrl(id) };
}

export async function listStudioMedia(actor: StudioActor, ref: SpaceRef) {
  await requireStudioAccess(actor, ref);
  const writers = await pageThrough(async cursor => {
    const page = await studioWriters(actor, ref, cursor ?? null);
    return { items: page.writers, cursor: page.cursor };
  });
  const client = spaceClient(actor, ref);
  const media = [];
  for (const repo of new Set([ref.spaceDid, actor.did, ...writers])) {
    const records = await pageThrough(async cursor => {
      try {
        const { body } = await client.listRecords({ repo: repo as Target["repo"], collection: studioMediaCollection, limit: 50, cursor });
        return { items: body.records, cursor: body.cursor };
      } catch (error) {
        if (error instanceof Error && "error" in error && ["RecordNotFound", "RepoNotFound"].includes(String(error.error))) return { items: [] };
        throw error;
      }
    });
    for (const { rkey, value } of records) {
      const record = row(value);
      if (!record) continue;
      const id = encodeTarget({ ref, repo: repo as Target["repo"], key: rkey });
      media.push({ id, owned: repo === actor.did, name: record.name, type: record.type, url: studioMediaUrl(id) });
    }
  }
  return { media };
}

export async function serveStudioMedia(request: Request, actor: StudioActor, id: string) {
  const target = parseTarget(id);
  await requireStudioAccess(actor, target.ref);
  const media = await getMedia(actor, target);
  if (request.method === "DELETE") {
    if (actor.did !== target.repo) throw new StudioError("Only the media author can remove it", 403);
    await spaceRequest(actor.session, "com.atproto.space.deleteRecord", { json: {
      space: target.ref.toString(), repo: actor.did, collection: studioMediaCollection, rkey: target.key,
    } });
    return new Response(null, { status: 204 });
  }
  const bytes = await content(actor, target, media.blob);
  return new Response(new Uint8Array(bytes), { headers: {
    "Content-Type": media.type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
  } });
}

// Capture private assets under the release token. Public catalog and remote URLs keep their normal resolution.
export function studioMediaSnapshot(actor: StudioActor, origin: string, token: string) {
  const assets: Array<{ type: string; base64: string }> = [];
  const paths = new Map<string, string>();
  let total = 0;
  async function capture<T>(input: T): Promise<T> {
    async function visit(value: unknown): Promise<unknown> {
      if (typeof value === "string" && (value.startsWith("/api/spaces/media/") || value.startsWith(origin + "/api/spaces/media/"))) {
        const url = new URL(value, origin);
        const id = decodeURIComponent(url.pathname.slice("/api/spaces/media/".length));
        const prior = paths.get(id);
        if (prior) return prior;
        const target = parseTarget(id);
        if (target.repo !== actor.did) throw new StudioError("Only upload authors can publish their private media", 403);
        await requireStudioAccess(actor, target.ref);
        const media = await getMedia(actor, target);
        const bytes = new Uint8Array(await content(actor, target, media.blob));
        total += bytes.byteLength;
        if (total > 24_000_000) throw new StudioError("Published Space media exceeds 24 MB", 413);
        const path = `${origin}/api/publication-assets/${token}/${assets.length}`;
        assets.push(toPublicationAsset(bytes, media.type));
        paths.set(id, path);
        return path;
      }
      if (Array.isArray(value)) {
        const output = [];
        for (const child of value) output.push(await visit(child));
        return output;
      }
      if (value && typeof value === "object") {
        const output: Array<[string, unknown]> = [];
        for (const [key, child] of Object.entries(value)) output.push([key, await visit(child)]);
        return Object.fromEntries(output);
      }
      return value;
    }
    return await visit(input) as T;
  }
  return { assets, capture };
}
