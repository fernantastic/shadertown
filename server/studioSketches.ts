import { canEditStudioRoom, checkpointStudioRoom, roomObject, type RoomEnv } from "./studioRooms";
import { studioMediaSnapshot } from "./studioMedia";
import { publicationPath, publicSketchSnapshot, publishedToken, publishStudioSnapshot, revokeStudioSnapshot, toPublicationAsset, type PublicationEnv } from "./studioPublications";
import { asStringFormat } from "@atproto/lex-schema";
import type { SpaceRef } from "@atproto/lex-space";
import type { SketchPackage, SketchRevision, SketchSummary } from "../src/online";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioRevision, studioSketch, studioType } from "./studioSchema";
import { asStudioRef, createStudio, handleStudioMembers, isMissingRecord, pageThrough, spaceClient, studioDetails, StudioError, type Did, type StudioActor } from "./studioSpaces";

import { studioSketchPrefix } from "../src/studioIds";
export type Target = { ref: SpaceRef; repo: Did; key: string };
type BlobRef = { $type: "blob"; ref: { $link: string } | { toString(): string }; size: number; mimeType: string };
type Sketch = {
  $type: typeof studioSketch; title: string; note: string; createdAt: string; updatedAt: string;
  head: string; savedHead?: string; savedAt?: string; thumbnail?: BlobRef; thumbnailType?: string; deleted?: boolean; party?: boolean; partyVersion?: string; provenance?: SketchPackage["provenance"];
};
type Revision = {
  $type: typeof studioRevision; sketch: string; kind: SketchRevision["kind"]; action: SketchRevision["action"];
  createdAt: string; payload: BlobRef; sourceRevisionId?: string; compiled?: boolean; thumbnail?: BlobRef; thumbnailType?: string;
};

function keyValue(value: unknown): string {
  if (typeof value !== "string") throw new StudioError("Invalid record key");
  return asStringFormat(value, "record-key");
}

export function encodeTarget({ ref, repo, key }: Target) {
  return studioSketchPrefix + btoa(JSON.stringify([ref.toString(), repo, key])).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function parseTarget(id: string): Target {
  try {
    if (!id.startsWith(studioSketchPrefix) || id.length > 4200 || !/^space~[\w-]+$/.test(id)) throw new TypeError();
    const [uri, repo, key] = JSON.parse(atob(id.slice(studioSketchPrefix.length).replace(/-/g, "+").replace(/_/g, "/")));
    return { ref: asStudioRef(uri), repo: asStringFormat(repo, "did"), key: keyValue(key) };
  } catch {
    throw new StudioError("Sketch not found", 404);
  }
}

export function studioRecordUri(target: Target, collection: string) {
  return `${target.ref}/${target.repo}/${collection}/${target.key}`;
}

export function targetFromUri(ref: SpaceRef, uri: string, collection: string): Target {
  const prefix = ref.toString() + "/";
  if (!uri.startsWith(prefix)) throw new StudioError("Choose an item from this Space");
  const [repo, actualCollection, key, extra] = uri.slice(prefix.length).split("/");
  if (actualCollection !== collection || extra !== undefined) throw new StudioError("Invalid Space record reference");
  return { ref, repo: asStringFormat(repo, "did"), key: keyValue(key) };
}

function blobCid(blob: BlobRef) {
  const ref = blob?.ref;
  if (!ref) throw new StudioError("Missing sketch content", 404);
  return asStringFormat("$link" in ref ? ref.$link : String(ref), "cid");
}

export async function upload(actor: StudioActor, bytes: Uint8Array<ArrayBuffer>) {
  const { blob } = await spaceRequest<{ blob: BlobRef }>(actor.session, "com.atproto.repo.uploadBlob", { binary: bytes.buffer });
  return blob;
}

export async function content(actor: StudioActor, target: Target, blob: BlobRef) {
  const { body } = await spaceClient(actor, target.ref).getBlob({ repo: target.repo, cid: blobCid(blob) });
  return body;
}

export function jsonBlob(blob: BlobRef): BlobRef {
  return { $type: "blob", ref: { $link: blobCid(blob) }, size: blob.size, mimeType: blob.mimeType };
}

function packageFields(input: Record<string, unknown>) {
  if (typeof input.shader !== "string" || !input.shader || input.shader.length > 500_000) throw new StudioError("Invalid shader.frag");
  const tweaks = input.tweaks ?? {};
  if (typeof tweaks !== "object" || tweaks === null || Array.isArray(tweaks) || JSON.stringify(tweaks).length > 1_000_000) {
    throw new StudioError("Invalid tweaks.json");
  }
  return { shader: input.shader, tweaks: tweaks as Record<string, unknown> };
}

function text(value: unknown, limit: number, fallback: string) {
  return typeof value === "string" ? value.trim().slice(0, limit) : fallback;
}

export function summary(actor: StudioActor, target: Target, sketch: Sketch): SketchSummary {
  const id = encodeTarget(target);
  const own = actor.did === target.repo;
  const party = sketch.party && target.repo === target.ref.spaceDid;
  return {
    id, title: sketch.title, visibility: "private", editableBy: party ? "everyone" : "only_me", className: "",
    purpose: party ? "party" : null, owned: own, isDraft: false, ownerName: own ? actor.handle : target.repo,
    sectionId: null, sectionName: null, sourceSketchId: sketch.provenance?.[0]?.ancestorId ?? null,
    sourceSketchTitle: sketch.provenance?.[0]?.title ?? null, sourceSketchType: sketch.provenance?.[0]?.sourceType ?? null,
    savedRevisionId: sketch.savedHead ?? sketch.head, savedAt: sketch.savedAt ?? sketch.updatedAt, createdAt: sketch.createdAt, updatedAt: sketch.updatedAt,
    note: sketch.note, category: "", editable: own, manageable: own, publicLink: null, hasPublicLink: false, room: party ? { id } : null,
    thumbnailUrl: sketch.thumbnail ? `/api/sketches/${id}/thumbnail?v=${encodeURIComponent(sketch.updatedAt)}` : "",
  };
}

export async function getSketch(actor: StudioActor, target: Target): Promise<Sketch> {
  const { body } = await spaceClient(actor, target.ref).getRecord(studioSketch, target.key, { repo: target.repo });
  const value = body.value as unknown as Sketch;
  if (value.$type !== studioSketch || value.deleted || typeof value.title !== "string" || typeof value.head !== "string") {
    throw new StudioError("Sketch not found", 404);
  }
  return value;
}

async function getRevision(actor: StudioActor, target: Target, key: string): Promise<Revision> {
  const { body } = await spaceClient(actor, target.ref).getRecord(studioRevision, keyValue(key), { repo: target.repo });
  const value = body.value as unknown as Revision;
  if (value.$type !== studioRevision || value.sketch !== target.key) throw new StudioError("Revision not found", 404);
  return value;
}

async function applySketch(actor: StudioActor, target: Target, write: "create" | "update", sketch: Sketch, revision?: Revision) {
  const operations = [{ $type: `com.atproto.space.applyWrites#${write}`, collection: studioSketch as string, rkey: target.key, value: { ...sketch, ...(sketch.thumbnail ? { thumbnail: jsonBlob(sketch.thumbnail) } : {}) } as unknown }];
  if (revision) operations.unshift({ $type: "com.atproto.space.applyWrites#create", collection: studioRevision, rkey: sketch.head, value: { ...revision, payload: jsonBlob(revision.payload) } });
  await spaceRequest(actor.session, "com.atproto.space.applyWrites", {
    json: { space: target.ref.toString(), repo: actor.did, writes: operations },
  });
}

export async function createStudioSketch(actor: StudioActor, input: Record<string, unknown>) {
  const fields = packageFields(input);
  const title = text(input.title, 120, "") || "Untitled Shader";
  const ref = input.space ? asStudioRef(input.space) : asStudioRef((await createStudio(actor, "My Space", "private")).uri);
  if (ref.spaceDid !== actor.did) await studioDetails(actor, ref);
  const target = { ref, repo: actor.did, key: input.id ? keyValue(input.id) : crypto.randomUUID() };
  const now = new Date().toISOString();
  const head = crypto.randomUUID();
  const payload = await upload(actor, new TextEncoder().encode(JSON.stringify(fields)));
  const sketch: Sketch = { $type: studioSketch, title, note: text(input.note, 1000, ""), head, createdAt: now, updatedAt: now };
  const action = input.action === "fork" || input.action === "save_as" ? input.action : "create";
  if (input.purpose === "party") {
    if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can start a Party Shader", 403);
    sketch.party = true;
  }
  let sourceRevisionId: string | undefined;
  if (action !== "create" && typeof input.sourceSketchId === "string" && input.sourceSketchId.startsWith(studioSketchPrefix)) {
    const source = parseTarget(input.sourceSketchId);
    const original = await getSketch(actor, source);
    if (input.sourceRevisionId) {
      sourceRevisionId = keyValue(input.sourceRevisionId);
      await getRevision(actor, source, sourceRevisionId);
    }
    // A copy in another Space must not disclose a private source identifier or name.
    if (source.ref.toString() === ref.toString()) {
      const identity = source.repo === actor.did ? actor.handle : (await actor.resolveIdentity(source.repo, AbortSignal.timeout(1500)).catch(() => null))?.handle;
      sketch.provenance = [{ ancestorId: encodeTarget(source), depth: 0, sourceType: "online", title: original.title,
        ownerName: identity && identity !== "handle.invalid" ? identity : source.repo,
        sourceCreatedAt: original.createdAt, forkedAt: now }];
    } else sourceRevisionId = undefined;
  } else if (action !== "create" && input.sourceType === "bundled" && typeof input.sourceSketchId === "string") {
    sketch.provenance = [{ ancestorId: text(input.sourceSketchId, 120, ""), depth: 0, sourceType: "bundled",
      title: text(input.sourceTitle, 120, "Shader"), ownerName: text(input.sourceOwnerName, 253, ""),
      sourceCreatedAt: null, forkedAt: now }];
  }
  await applySketch(actor, target, "create", sketch, { ...(sourceRevisionId ? { sourceRevisionId } : {}), $type: studioRevision, sketch: target.key, kind: "create", action, createdAt: now, payload });
  return { sketch: summary(actor, target, sketch) };
}

export async function listStudioSketches(actor: StudioActor, ref: SpaceRef, repo: Did, cursor: string | null, verified?: Awaited<ReturnType<typeof studioDetails>>) {
  if (ref.spaceDid !== actor.did && repo === actor.did && verified?.uri !== ref.toString()) await studioDetails(actor, ref);
  try {
    const { body } = await spaceClient(actor, ref).listRecords({ repo, collection: studioSketch, limit: 30, cursor: cursor ?? undefined });
    const sketches = body.records.flatMap(({ rkey, value }) => {
      const row = value as unknown as Sketch | undefined;
      return row?.$type === studioSketch && !row.deleted && typeof row.title === "string" && typeof row.head === "string"
        ? [summary(actor, { ref, repo, key: rkey }, row)] : [];
    });
    return { sketches, cursor: body.cursor };
  } catch (error) {
    if (isMissingRecord(error)) return { sketches: [] };
    throw error;
  }
}

const imageTypes = ["image/png", "image/jpeg", "image/webp"];

export async function readStudioShader(actor: StudioActor, target: Target, sketch: Sketch, requested?: string | null, lastCompiled = false): Promise<SketchPackage> {
  const savedHead = sketch.savedHead ?? sketch.head;
  let revisionId = requested ?? savedHead;
  let revision = await getRevision(actor, target, revisionId);
  if (lastCompiled && !revision.compiled) {
    const client = spaceClient(actor, target.ref);
    const records = await pageThrough(async cursor => {
      const { body } = await client.listRecords({ repo: target.repo, collection: studioRevision, limit: 50, cursor });
      return { items: body.records, cursor: body.cursor };
    });
    const before = revision.createdAt;
    const valid = records.flatMap(({ rkey, value }) => {
      const row = value as unknown as Revision | undefined;
      return row?.$type === studioRevision && row.sketch === target.key && row.compiled && row.createdAt <= before ? [{ rkey, row }] : [];
    }).sort((a, b) => b.row.createdAt.localeCompare(a.row.createdAt))[0];
    if (!valid) throw new StudioError("No compiled revision found", 404);
    revisionId = valid.rkey;
    revision = valid.row;
  }
  const payload = await content(actor, target, revision.payload);
  return {
    ...summary(actor, target, sketch), ...packageFields(JSON.parse(new TextDecoder().decode(payload))),
    revisionId, revisionKind: revision.kind, revisionCreatedAt: revision.createdAt,
    historical: revisionId !== savedHead, provenance: sketch.provenance ?? [],
  };
}

export async function studioShaderThumbnail(actor: StudioActor, target: Target, sketch: Sketch, release = false) {
  const revision = release ? await getRevision(actor, target, sketch.savedHead ?? sketch.head) : undefined;
  const useRevision = Boolean(revision?.thumbnail);
  const blob = useRevision ? revision?.thumbnail : sketch.thumbnail;
  const type = useRevision ? revision?.thumbnailType : sketch.thumbnailType;
  return blob && type && imageTypes.includes(type) ? toPublicationAsset(await content(actor, target, blob), type) : undefined;
}

export async function snapshotStudioShader(actor: StudioActor, id: string, origin: string, token: string) {
  const target = parseTarget(id);
  const sketch = await getSketch(actor, target);
  const pack = await readStudioShader(actor, target, sketch);
  const thumbnail = await studioShaderThumbnail(actor, target, sketch, true);
  const media = studioMediaSnapshot(actor, origin, token);
  const exported = publicSketchSnapshot(pack, thumbnail ? `/api/public/${token}/thumbnail` : "");
  exported.tweaks = await media.capture(exported.tweaks);
  return { title: pack.title, sketch: exported, thumbnail, assets: media.assets };
}

export async function handleStudioSketch(request: Request, actor: StudioActor, id: string, parts: string[], env: PublicationEnv & RoomEnv) {
  const target = parseTarget(id);
  if (target.ref.spaceDid !== actor.did && target.repo === actor.did) await studioDetails(actor, target.ref);
  const sketch = await getSketch(actor, target);
  if (target.repo !== target.ref.spaceDid) sketch.party = false;
  const url = new URL(request.url);
  const [route, subroute, tail] = parts;
  if (route === "public-link" && parts.length === 1 && (request.method === "POST" || request.method === "DELETE")) {
    if (target.repo !== actor.did) throw new StudioError("Only the shader author can publish it", 403);
    if (request.method === "DELETE") {
      await revokeStudioSnapshot(env, "sketch", id, actor.did);
      return { ok: true };
    }
    const token = await publishStudioSnapshot(env, "sketch", id, actor.did, token => snapshotStudioShader(actor, id, url.origin, token));
    return { publicLink: publicationPath("sketch", id, token) };
  }
  if (request.method === "GET") {
    if (route === "thumbnail" && parts.length === 1 || route === "revisions" && subroute && tail === "thumbnail" && parts.length === 3) {
      const image = route === "thumbnail" ? sketch : await getRevision(actor, target, subroute);
      const type = image.thumbnailType;
      if (!image.thumbnail || !type || !imageTypes.includes(type)) throw new StudioError("Thumbnail not found", 404);
      const blob = await content(actor, target, image.thumbnail);
      return new Response(new Uint8Array(blob), { headers: { "Content-Type": type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    }
    if (route === "revisions" && !subroute) {
      const client = spaceClient(actor, target.ref);
      const records = await pageThrough(async cursor => {
        const { body } = await client.listRecords({ repo: target.repo, collection: studioRevision, limit: 50, cursor });
        return { items: body.records, cursor: body.cursor };
      });
      const revisions = records.flatMap(({ value, rkey }) => {
        const stored = value as unknown as Revision | undefined;
        if (stored?.$type !== studioRevision || stored.sketch !== target.key) return [];
        const revision: SketchRevision = {
          id: rkey, kind: stored.kind, action: stored.action, createdAt: stored.createdAt,
          sourceRevisionId: stored.sourceRevisionId ?? null, trigger: null, createdByName: summary(actor, target, sketch).ownerName,
          saved: stored.kind !== "autosave", compiled: stored.compiled === true,
          thumbnailUrl: stored.thumbnail ? `/api/sketches/${id}/revisions/${encodeURIComponent(rkey)}/thumbnail` : "",
        };
        return [revision];
      });
      revisions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { revisions };
    }
    if (route && !(route === "revisions" && subroute && parts.length === 2)) throw new StudioError("Not found", 404);
    const saved = await readStudioShader(actor, target, sketch, subroute ?? url.searchParams.get("revision"), url.searchParams.has("lastCompiled"));
    if (sketch.party && !saved.historical) saved.editable = await canEditStudioRoom(actor, target);
    const token = target.repo === actor.did ? await publishedToken(env, "sketch", id) : null;
    if (token) {
      saved.publicLink = publicationPath("sketch", id, token);
      saved.hasPublicLink = true;
    }
    return { sketch: saved };
  }

  if (sketch.party && request.method === "POST" && route === "revisions" && !subroute) {
    const input = await request.json<Record<string, unknown>>();
    if (input.action !== "collaboration_snapshot") throw new StudioError("Save the active Party Shader session");
    const kind = input.kind === "autosave" ? "autosave" : "manual";
    if (kind === "manual" && target.repo !== actor.did) throw new StudioError("Only the author can save the shared shader revision", 403);
    const checkpoint = await checkpointStudioRoom(actor, target, env, sketch.partyVersion);
    if (target.repo !== actor.did || kind === "autosave" && sketch.partyVersion === checkpoint.signature) {
      return { id: sketch.savedHead ?? sketch.head, unchanged: true };
    }
    const now = new Date().toISOString();
    const head = crypto.randomUUID();
    const payload = await upload(actor, new TextEncoder().encode(JSON.stringify(packageFields(checkpoint))));
    await applySketch(actor, target, "update", {
      ...sketch, head, updatedAt: now, partyVersion: checkpoint.signature,
      ...(kind === "manual" ? { savedHead: head, savedAt: now } : { savedHead: sketch.savedHead ?? sketch.head }),
    }, { $type: studioRevision, sketch: target.key, kind, action: "collaboration_snapshot", createdAt: now, payload });
    return { id: head, unchanged: false };
  }

  if (target.repo !== actor.did) throw new StudioError("Only the sketch author can edit it. Use Save As to make a copy.", 403);
  const now = new Date().toISOString();
  if (request.method === "DELETE" && !route) {
    await revokeStudioSnapshot(env, "sketch", id, actor.did);
    await applySketch(actor, target, "update", { ...sketch, deleted: true, updatedAt: now });
    if (sketch.party) {
      await env.DB.prepare("DELETE FROM studio_room_access WHERE room_id = ?").bind(id).run();
      await (await roomObject(env, id)).fetch("https://room.internal/close", { method: "POST" });
    }
    return { ok: true };
  }
  const input = await request.json<Record<string, unknown>>();
  if (request.method === "PATCH" && !route) {
    const updated = { ...sketch, title: text(input.title, 120, sketch.title) || sketch.title, note: text(input.note, 1000, sketch.note), updatedAt: now };
    await applySketch(actor, target, "update", updated);
    return { sketch: summary(actor, target, updated) };
  }
  if (request.method === "POST" && route === "revisions" && !subroute) {
    const source = input.action === "restore" ? keyValue(input.sourceRevisionId) : undefined;
    const kind = input.kind === "autosave" ? "autosave" : "manual";
    if (kind === "autosave" && input.action !== "autosave" || kind === "manual" && input.action !== "restore" && input.action !== "save") {
      throw new StudioError("Invalid shader revision");
    }
    const base = source ? await getRevision(actor, target, source) : null;
    const payload = base?.payload ?? await upload(actor, new TextEncoder().encode(JSON.stringify(packageFields(input))));
    const revision: Revision = {
      $type: studioRevision, sketch: target.key, kind, action: source ? "restore" : kind === "manual" ? "save" : "autosave",
      createdAt: now, payload, compiled: input.trigger === "compile" || base?.compiled === true,
      ...(source ? { sourceRevisionId: source } : {}),
    };
    const head = crypto.randomUUID();
    const saved = kind === "manual" ? { savedHead: head, savedAt: now } : { savedHead: sketch.savedHead ?? sketch.head };
    await applySketch(actor, target, "update", { ...sketch, ...saved, head, updatedAt: now }, revision);
    return { id: head, unchanged: false };
  }
  if (request.method === "PUT" && route === "thumbnail" && !subroute) {
    const decode = (value: unknown, limit: number) => {
      if (value === undefined || value === null || value === "") return;
      const match = typeof value === "string" && /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value);
      if (!match) throw new StudioError("Invalid thumbnail");
      if (match[2].length > Math.ceil(limit / 3) * 4) throw new StudioError("Thumbnail is too large", 413);
      const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
      if (bytes.length > limit) throw new StudioError("Thumbnail is too large", 413);
      return { bytes, type: match[1] };
    };
    const canonical = decode(input.canonicalDataUrl ?? input.dataUrl, 1_000_000);
    const historical = decode(input.revisionDataUrl, 100_000);
    if (!canonical && !historical) throw new StudioError("Invalid thumbnail");
    const key = historical ? (input.revisionId === undefined ? sketch.head : keyValue(input.revisionId)) : undefined;
    const [canonicalBlob, historicalBlob, revision] = await Promise.all([
      canonical && upload(actor, canonical.bytes),
      historical && upload(actor, historical.bytes),
      key && getRevision(actor, target, key),
    ]);
    const writes = [];
    if (canonical && canonicalBlob) {
      writes.push({ collection: studioSketch, rkey: target.key,
        value: { ...sketch, thumbnail: jsonBlob(canonicalBlob), thumbnailType: canonical.type, updatedAt: now } });
    }
    if (key && revision && historical && historicalBlob) {
      writes.push({ collection: studioRevision, rkey: key, value: {
        ...revision, payload: jsonBlob(revision.payload), thumbnail: jsonBlob(historicalBlob), thumbnailType: historical.type,
      } });
    }
    await spaceRequest(actor.session, "com.atproto.space.applyWrites", { json: {
      space: target.ref.toString(), repo: actor.did,
      writes: writes.map(write => ({ $type: "com.atproto.space.applyWrites#update", ...write })),
    } });
    return { ok: true };
  }
  throw new StudioError("Not found", 404);
}

type LegacySketch = {
  id: string; title: string; note: string; created_at: string; updated_at: string;
  saved_revision_id: string | null; current_revision_id: string | null; saved_at: string | null;
  thumbnail: number[] | ArrayBuffer | null; thumbnail_type: string | null;
};

const legacyOwnership = "FROM sketches k JOIN users u ON u.id = k.owner_id WHERE u.atproto_did = ? AND k.deleted_at IS NULL";

export async function legacySketches(db: D1Database, did: string) {
  const { results } = await db.prepare(`SELECT k.id, k.title ${legacyOwnership} ORDER BY k.title, k.id`).bind(did).all();
  return { sketches: results };
}

export async function importLegacySketch(db: D1Database, actor: StudioActor, input: Record<string, unknown>) {
  const id = keyValue(input.id);
  const old = await db.prepare(`SELECT k.* ${legacyOwnership} AND k.id = ?`).bind(actor.did, id).first<LegacySketch>();
  if (!old || !old.current_revision_id) throw new StudioError("No matching legacy sketch", 404);

  const ref = asStudioRef(`at:space/${actor.did}/${studioType}/legacy-import`);
  let membership: { members: unknown[] };
  try {
    membership = await handleStudioMembers(actor, ref, "GET", {}, null) as { members: unknown[] };
  } catch (error) {
    if (!(error instanceof SpaceRequestError) || error.code !== "SpaceNotFound") throw error;
    await createStudio(actor, "Imported Shadertown shaders", "legacy-import");
    membership = await handleStudioMembers(actor, ref, "GET", {}, null) as { members: unknown[] };
  }
  if (membership.members.length) throw new StudioError("Remove invitations to the import Space before copying legacy sketches", 409);
  const target = { ref, repo: actor.did, key: keyValue(`legacy-${old.id}`) };
  const client = spaceClient(actor, ref);
  try {
    await client.getRecord(studioSketch, target.key, { repo: actor.did });
    return { done: true };
  } catch (error) {
    if (!isMissingRecord(error)) throw error;
  }
  const after = input.cursor === undefined ? "" : keyValue(input.cursor);
  const revisions = await db.prepare(`SELECT id, shader_frag, tweaks_json, kind, action, source_revision_id, compiled, created_at
    FROM sketch_revisions WHERE sketch_id = ? AND id > ? ORDER BY id LIMIT 4`).bind(id, after).all<{
      id: string; shader_frag: string; tweaks_json: string; kind: Revision["kind"]; action: Revision["action"] | null;
      source_revision_id: string | null; compiled: number; created_at: string;
    }>();
  for (const oldRevision of revisions.results.slice(0, 3)) {
    const rkey = keyValue(`legacy-${oldRevision.id}`);
    try {
      await client.getRecord(studioRevision, rkey, { repo: actor.did });
      continue;
    } catch (error) {
      if (!isMissingRecord(error)) throw error;
    }
    const fields = packageFields({ shader: oldRevision.shader_frag, tweaks: JSON.parse(oldRevision.tweaks_json) });
    const blob = await upload(actor, new TextEncoder().encode(JSON.stringify(fields)));
    const record = {
      $type: studioRevision, sketch: target.key, kind: oldRevision.kind, createdAt: oldRevision.created_at,
      action: oldRevision.action ?? (oldRevision.kind === "manual" ? "save" : oldRevision.kind),
      compiled: Boolean(oldRevision.compiled), payload: blob,
      ...(oldRevision.source_revision_id ? { sourceRevisionId: `legacy-${oldRevision.source_revision_id}` } : {}),
    };
    await spaceRequest(actor.session, "com.atproto.space.putRecord", {
      json: { space: ref.toString(), repo: actor.did, collection: studioRevision, rkey, record },
    });
  }
  if (revisions.results.length > 3) return { done: false, cursor: revisions.results[2].id };
  const head = keyValue(`legacy-${old.current_revision_id}`);
  const savedHead = keyValue(`legacy-${old.saved_revision_id ?? old.current_revision_id}`);
  await getRevision(actor, target, head);
  if (savedHead !== head) await getRevision(actor, target, savedHead);
  const sketch: Sketch = {
    $type: studioSketch, title: old.title, note: old.note ?? "", head, savedHead,
    createdAt: old.created_at, updatedAt: old.updated_at, savedAt: old.saved_at ?? old.updated_at,
  };
  if (old.thumbnail && old.thumbnail_type && ["image/png", "image/jpeg", "image/webp"].includes(old.thumbnail_type)) {
    sketch.thumbnail = await upload(actor, new Uint8Array(old.thumbnail instanceof ArrayBuffer ? old.thumbnail : Uint8Array.from(old.thumbnail)));
    sketch.thumbnailType = old.thumbnail_type;
  }
  await applySketch(actor, target, "create", sketch);
  return { done: true, space: ref.toString() };
}
