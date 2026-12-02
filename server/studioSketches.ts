import { asStringFormat } from "@atproto/lex-schema";
import type { SpaceRef } from "@atproto/lex-space";
import type { SketchPackage, SketchRevision, SketchSummary } from "../src/online";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioRevision, studioSketch, studioType } from "./studioSchema";
import { asStudioRef, createStudio, handleStudioMembers, isMissingRecord, pageThrough, spaceClient, studioDetails, StudioError, type Did, type StudioActor } from "./studioSpaces";

import { studioSketchPrefix } from "../src/studioIds";
type Target = { ref: SpaceRef; repo: Did; key: string };
type BlobRef = { $type: "blob"; ref: { $link: string } | { toString(): string }; size: number; mimeType: string };
type Sketch = {
  $type: typeof studioSketch; title: string; note: string; createdAt: string; updatedAt: string;
  head: string; savedHead?: string; savedAt?: string; thumbnail?: BlobRef; thumbnailType?: string; deleted?: boolean;
};
type Revision = {
  $type: typeof studioRevision; sketch: string; kind: SketchRevision["kind"]; action: SketchRevision["action"];
  createdAt: string; payload: BlobRef; sourceRevisionId?: string; compiled?: boolean;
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

function blobCid(blob: BlobRef) {
  const ref = blob?.ref;
  if (!ref) throw new StudioError("Missing sketch content", 404);
  return asStringFormat("$link" in ref ? ref.$link : String(ref), "cid");
}

async function upload(actor: StudioActor, bytes: Uint8Array<ArrayBuffer>) {
  const { blob } = await spaceRequest<{ blob: BlobRef }>(actor.session, "com.atproto.repo.uploadBlob", { binary: bytes.buffer });
  return blob;
}

async function content(actor: StudioActor, target: Target, blob: BlobRef) {
  const { body } = await spaceClient(actor, target.ref).getBlob({ repo: target.repo, cid: blobCid(blob) });
  return body;
}

function jsonBlob(blob: BlobRef): BlobRef {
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

function summary(actor: StudioActor, target: Target, sketch: Sketch): SketchSummary {
  const id = encodeTarget(target);
  const own = actor.did === target.repo;
  return {
    id, title: sketch.title, visibility: "private", editableBy: "only_me", className: "",
    purpose: null, owned: own, isDraft: false, ownerName: own ? actor.handle : target.repo,
    sectionId: null, sectionName: null, sourceSketchId: null, sourceSketchTitle: null, sourceSketchType: null,
    savedRevisionId: sketch.savedHead ?? sketch.head, savedAt: sketch.savedAt ?? sketch.updatedAt, createdAt: sketch.createdAt, updatedAt: sketch.updatedAt,
    note: sketch.note, category: "", editable: own, manageable: own, publicLink: null, hasPublicLink: false, room: null,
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
  await applySketch(actor, target, "create", sketch, { $type: studioRevision, sketch: target.key, kind: "create", action, createdAt: now, payload });
  return { sketch: summary(actor, target, sketch) };
}

export async function listStudioSketches(actor: StudioActor, ref: SpaceRef, repo: Did, cursor: string | null) {
  if (ref.spaceDid !== actor.did && repo === actor.did) await studioDetails(actor, ref);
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

export async function handleStudioSketch(request: Request, actor: StudioActor, id: string, parts: string[]) {
  const target = parseTarget(id);
  if (target.ref.spaceDid !== actor.did && target.repo === actor.did) await studioDetails(actor, target.ref);
  const sketch = await getSketch(actor, target);
  const url = new URL(request.url);
  const [route, subroute] = parts;
  if (request.method === "GET") {
    if (route === "thumbnail") {
      const type = sketch.thumbnailType;
      if (!sketch.thumbnail || !type || !["image/png", "image/jpeg", "image/webp"].includes(type)) throw new StudioError("Thumbnail not found", 404);
      const blob = await content(actor, target, sketch.thumbnail);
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
          saved: stored.kind !== "autosave", compiled: stored.compiled === true, thumbnailUrl: "",
        };
        return [revision];
      });
      revisions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { revisions };
    }
    if (route && !(route === "revisions" && subroute && parts.length === 2)) throw new StudioError("Not found", 404);
    const savedHead = sketch.savedHead ?? sketch.head;
    const revisionId = subroute ?? url.searchParams.get("revision") ?? savedHead;
    const revision = await getRevision(actor, target, revisionId);
    const payload = await content(actor, target, revision.payload);
    const saved: SketchPackage = {
      ...summary(actor, target, sketch), ...packageFields(JSON.parse(new TextDecoder().decode(payload))),
      revisionId, revisionKind: revision.kind, revisionCreatedAt: revision.createdAt,
      historical: revisionId !== savedHead, provenance: [],
    };
    return { sketch: saved };
  }

  if (target.repo !== actor.did) throw new StudioError("Only the sketch author can edit it. Use Save As to make a copy.", 403);
  const now = new Date().toISOString();
  if (request.method === "DELETE" && !route) {
    await applySketch(actor, target, "update", { ...sketch, deleted: true, updatedAt: now });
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
    const match = typeof input.canonicalDataUrl === "string" && /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(input.canonicalDataUrl);
    if (!match) return { ok: true };
    if (match[2].length > 1_340_000) throw new StudioError("Thumbnail is too large", 413);
    const bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
    const thumbnail = await upload(actor, bytes);
    await applySketch(actor, target, "update", { ...sketch, thumbnail, thumbnailType: match[1] });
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
