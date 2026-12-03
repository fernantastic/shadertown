import type { SpaceRef } from "@atproto/lex-space";
import type { DemoRecord, SketchPackage } from "../src/online";
import { readDemoFile, writeDemoFile } from "../src/shaderlibrary/demoFile";
import { demoDraft, type DemoDraft } from "../src/shaderlibrary/demoEditing";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioMediaSnapshot } from "./studioMedia";
import { publicationPath, publicSketchSnapshot, publishedToken, publishStudioSnapshot, revokeStudioSnapshot, toPublicationAsset, type PublicationEnv, type PublicationSnapshot } from "./studioPublications";
import { studioDemo, studioDemoRevision, studioRef as refFromCreated, studioSketch } from "./studioSchema";
import { content, encodeTarget, getSketch, jsonBlob, parseTarget, readStudioShader, studioRecordUri, targetFromUri, upload, type Target } from "./studioSketches";
import { createStudio, isMissingRecord, pageThrough, spaceClient, requireStudioAccess, studioWriters, StudioError, type StudioActor } from "./studioSpaces";

type Blob = ReturnType<typeof jsonBlob>;
type DemoHead = {
  $type: typeof studioDemo; title: string; createdAt: string; updatedAt: string; head: string; editVersion: number;
  thumbnail?: Blob; thumbnailType?: string; thumbnailManual?: boolean; deleted?: boolean;
  sourceDemoId?: string; sourceRevisionId?: string;
};
type DemoRevision = {
  $type: typeof studioDemoRevision; demo: string; payload: Blob; action: "create" | "save" | "restore" | "fork" | "save_as"; createdAt: string;
};

const defaultDraft: DemoDraft = {
  title: "Untitled Demo", note: "", category: "", visibility: "private", editableBy: "only_me",
  sectionId: null, className: "", defaultDuration: 10, items: [],
};
const imageTypes = ["image/jpeg", "image/png", "image/webp"];

function validDraft(input: Record<string, unknown>, previous: DemoDraft, ref: SpaceRef): DemoDraft {
  const draft = { ...previous, ...input, visibility: "private" as const, editableBy: "only_me" as const, sectionId: null, className: "" };
  if (typeof draft.title !== "string" || typeof draft.note !== "string" || typeof draft.category !== "string" ||
      !Number.isFinite(draft.defaultDuration) || draft.defaultDuration < .25 || !Array.isArray(draft.items) || draft.items.length > 200) {
    throw new StudioError("Invalid demo timeline");
  }
  const ids = new Set<string>();
  for (const item of draft.items) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id || item.id.length > 128 ||
        ids.has(item.id) || item.duration !== null && (!Number.isFinite(item.duration) || item.duration < .25)) {
      throw new StudioError("Invalid demo clip");
    }
    ids.add(item.id);
    if (item.sketchId !== null) {
      if (typeof item.sketchId !== "string" || parseTarget(item.sketchId).ref.toString() !== ref.toString()) {
        throw new StudioError("Choose shaders from this Space");
      }
    }
  }
  const result = demoDraft(draft);
  if (JSON.stringify(result).length > 500_000) throw new StudioError("Demo timeline is too large", 413);
  try {
    return readDemoFile(writeDemoFile(result));
  } catch (error) {
    throw new StudioError(error instanceof Error ? error.message : "Invalid demo timeline");
  }
}

async function ensureSources(actor: StudioActor, draft: DemoDraft, previous: DemoDraft) {
  const previousIds = new Set(previous.items.map(item => item.sketchId));
  for (const id of new Set(draft.items.map(item => item.sketchId))) {
    if (id && !previousIds.has(id)) await getSketch(actor, parseTarget(id));
  }
}

async function getHead(actor: StudioActor, target: Target) {
  const { body } = await spaceClient(actor, target.ref).getRecord(studioDemo, target.key, { repo: target.repo });
  const value = body.value as unknown as DemoHead;
  if (value?.$type !== studioDemo || value.deleted || typeof value.head !== "string") throw new StudioError("Demo not found", 404);
  return value;
}

async function getRevision(actor: StudioActor, target: Target, key: string) {
  if (!/^[\w.:-]{1,512}$/.test(key)) throw new StudioError("Revision not found", 404);
  const { body } = await spaceClient(actor, target.ref).getRecord(studioDemoRevision, key, { repo: target.repo });
  const value = body.value as unknown as DemoRevision;
  if (value?.$type !== studioDemoRevision || value.demo !== target.key) throw new StudioError("Demo revision not found", 404);
  return value;
}

async function getDraft(actor: StudioActor, target: Target, revision: DemoRevision): Promise<DemoDraft> {
  const bytes = await content(actor, target, revision.payload);
  const stored = JSON.parse(new TextDecoder().decode(bytes)) as DemoDraft;
  for (const item of stored.items ?? []) {
    if (item.sketchId?.startsWith("at:space/")) item.sketchId = encodeTarget(targetFromUri(target.ref, item.sketchId, studioSketch));
  }
  return validDraft(stored, defaultDraft, target.ref);
}

async function authorName(actor: StudioActor, repo: Target["repo"]) {
  if (actor.did === repo) return actor.handle;
  const identity = await actor.resolveIdentity(repo, AbortSignal.timeout(1500)).catch(() => null);
  return identity?.handle && identity.handle !== "handle.invalid" ? identity.handle : repo;
}

async function demoDto(actor: StudioActor, target: Target, head: DemoHead, draft: DemoDraft, revisionId = head.head, ownerName?: string): Promise<DemoRecord> {
  const id = encodeTarget(target);
  const owned = actor.did === target.repo;
  return { ...draft, id, ownerName: ownerName ?? await authorName(actor, target.repo), owned, editable: owned, manageable: owned,
    sectionName: null, historical: revisionId !== head.head, canRestore: owned && revisionId !== head.head,
    revisionId, editVersion: head.editVersion, createdAt: head.createdAt, updatedAt: head.updatedAt, savedAt: head.updatedAt,
    thumbnailUrl: head.thumbnail ? `/api/demos/${encodeURIComponent(id)}/thumbnail?v=${encodeURIComponent(head.updatedAt)}` : "",
    thumbnailManual: head.thumbnailManual, sourceDemoId: head.sourceDemoId?.startsWith("at:space/")
      ? encodeTarget(targetFromUri(target.ref, head.sourceDemoId, studioDemo)) : head.sourceDemoId, sourceRevisionId: head.sourceRevisionId,
  };
}

async function save(actor: StudioActor, target: Target, draft: DemoDraft, action: DemoRevision["action"], previous?: DemoHead, source?: { id: string; revision: string }) {
  const editVersion = (previous?.editVersion ?? 0) + 1;
  const key = `${target.key}.${editVersion}`;
  const now = new Date().toISOString();
  const head: DemoHead = {
    ...previous, $type: studioDemo, head: key, editVersion, title: draft.title,
    createdAt: previous?.createdAt ?? now, updatedAt: now,
    ...(source ? { sourceDemoId: studioRecordUri(parseTarget(source.id), studioDemo), sourceRevisionId: source.revision } : {}),
  };
  if (head.thumbnail) head.thumbnail = jsonBlob(head.thumbnail);
  const stored = { ...draft, items: draft.items.map(item => ({
    ...item, sketchId: item.sketchId ? studioRecordUri(parseTarget(item.sketchId), studioSketch) : null,
  })) };
  const revision: DemoRevision = {
    $type: studioDemoRevision, demo: target.key, payload: jsonBlob(await upload(actor, new TextEncoder().encode(JSON.stringify(stored)))),
    action, createdAt: now,
  };
  try {
    await spaceRequest(actor.session, "com.atproto.space.applyWrites", { json: {
      space: target.ref.toString(), repo: actor.did, writes: [
        { $type: "com.atproto.space.applyWrites#create", collection: studioDemoRevision, rkey: key, value: revision },
        { $type: previous ? "com.atproto.space.applyWrites#update" : "com.atproto.space.applyWrites#create", collection: studioDemo, rkey: target.key, value: head },
      ],
    } });
  } catch (error) {
    if (error instanceof SpaceRequestError && error.code === "RecordAlreadyExists") throw new StudioError("Demo changed. Reopen it before saving again.", 409);
    throw error;
  }
  return demoDto(actor, target, head, draft);
}

export async function listStudioDemos(actor: StudioActor, ref: SpaceRef) {
  await requireStudioAccess(actor, ref);
  const writers = await pageThrough(async cursor => {
    const page = await studioWriters(actor, ref, cursor ?? null);
    return { items: page.writers, cursor: page.cursor };
  });
  const client = spaceClient(actor, ref);
  const demos: DemoRecord[] = [];
  for (const repo of new Set([actor.did, ref.spaceDid, ...writers]) as Set<Target["repo"]>) {
    const records = await pageThrough(async cursor => {
      try {
        const { body } = await client.listRecords({ repo, collection: studioDemo, limit: 50, cursor });
        return { items: body.records, cursor: body.cursor };
      } catch (error) {
        if (isMissingRecord(error)) return { items: [] };
        throw error;
      }
    });
    const heads = records.flatMap(({ rkey, value }) => {
      const row = value as unknown as DemoHead | undefined;
      return row?.$type === studioDemo && !row.deleted && typeof row.head === "string" ? [{ rkey, row }] : [];
    });
    if (!heads.length) continue;
    const name = await authorName(actor, repo);
    for (let i = 0; i < heads.length; i += 4) {
      demos.push(...await Promise.all(heads.slice(i, i + 4).map(async ({ rkey, row }) => {
        const target = { ref, repo, key: rkey };
        const revision = await getRevision(actor, target, row.head);
        return demoDto(actor, target, row, await getDraft(actor, target, revision), row.head, name);
      })));
    }
  }
  return { demos: demos.sort((a, b) => b.savedAt.localeCompare(a.savedAt)) };
}

export async function createStudioDemo(actor: StudioActor, ref: SpaceRef | undefined, input: Record<string, unknown>) {
  ref ??= refFromCreated((await createStudio(actor, "My Space", "private")).uri);
  await requireStudioAccess(actor, ref);
  const draft = validDraft(input, defaultDraft, ref);
  await ensureSources(actor, draft, defaultDraft);
  return { demo: await save(actor, { ref, repo: actor.did, key: crypto.randomUUID() }, draft, "create") };
}


export async function snapshotStudioDemo(actor: StudioActor, id: string, origin: string, token: string): Promise<PublicationSnapshot> {
  const target = parseTarget(id);
  const head = await getHead(actor, target);
  const draft = await getDraft(actor, target, await getRevision(actor, target, head.head));
  const media = studioMediaSnapshot(actor, origin, token);
  const demo = await media.capture(await demoDto(actor, target, head, draft));
  demo.owned = demo.editable = demo.manageable = demo.canRestore = false;
  demo.publicLink = demo.sourceDemoId = demo.sourceRevisionId = null;
  const thumbnail = head.thumbnail && head.thumbnailType && imageTypes.includes(head.thumbnailType)
    ? toPublicationAsset(await content(actor, target, head.thumbnail), head.thumbnailType) : undefined;
  demo.thumbnailUrl = thumbnail ? `/api/public-demos/${token}/thumbnail` : "";
  const sources: Record<string, SketchPackage> = Object.create(null);
  for (const sourceId of new Set(draft.items.map(item => item.sketchId))) {
    if (!sourceId) continue;
    const source = parseTarget(sourceId);
    if (source.repo !== actor.did) throw new StudioError("Save your own copy of each shader before publishing this demo", 403);
    const shader = await readStudioShader(actor, source, await getSketch(actor, source));
    const safe = publicSketchSnapshot(shader);
    safe.tweaks = await media.capture(safe.tweaks);
    sources[sourceId] = safe;
  }
  return { title: demo.title, demo, thumbnail, sources, assets: media.assets };
}

export async function handleStudioDemo(request: Request, actor: StudioActor, id: string, parts: string[], env: PublicationEnv) {
  const target = parseTarget(id);
  await requireStudioAccess(actor, target.ref);
  const head = await getHead(actor, target);
  const url = new URL(request.url);
  const [route] = parts;
  const own = actor.did === target.repo;
  if (request.method === "GET") {
    if (route === "thumbnail" && parts.length === 1) {
      if (!head.thumbnail || !head.thumbnailType || !imageTypes.includes(head.thumbnailType)) throw new StudioError("Thumbnail not found", 404);
      return new Response(new Uint8Array(await content(actor, target, head.thumbnail)), { headers: {
        "Content-Type": head.thumbnailType, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
      } });
    }
    if (route === "revisions" && parts.length === 1) {
      const client = spaceClient(actor, target.ref);
      const records = await pageThrough(async cursor => {
        const { body } = await client.listRecords({ repo: target.repo, collection: studioDemoRevision, cursor, limit: 50 });
        return { items: body.records, cursor: body.cursor };
      });
      const name = await authorName(actor, target.repo);
      const revisions = records.flatMap(({ rkey, value }) => {
        const row = value as unknown as DemoRevision;
        return row?.$type === studioDemoRevision && row.demo === target.key
          ? [{ id: rkey, action: row.action, createdAt: row.createdAt, createdByName: name, saved: true }] : [];
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { revisions };
    }
    if (parts.length) throw new StudioError("Not found", 404);
    const key = url.searchParams.get("revision") ?? head.head;
    const demo = await demoDto(actor, target, head, await getDraft(actor, target, await getRevision(actor, target, key)), key);
    const token = own ? await publishedToken(env, "demo", id) : null;
    if (token) {
      demo.publicLink = publicationPath("demo", id, token);
      demo.hasPublicLink = true;
    }
    return { demo };
  }
  if (request.method === "POST" && route === "copy" && parts.length === 1) {
    const input = await request.json<Record<string, unknown>>();
    const revision = typeof input.revisionId === "string" ? input.revisionId : head.head;
    const original = await getDraft(actor, target, await getRevision(actor, target, revision));
    const draft = validDraft(input.draft as Record<string, unknown>, original, target.ref);
    await ensureSources(actor, draft, original);
    return { demo: await save(actor, { ...target, repo: actor.did, key: crypto.randomUUID() }, draft,
      input.action === "fork" ? "fork" : "save_as", undefined, { id, revision }) };
  }
  if (!own) throw new StudioError("Only the demo author can change it", 403);
  if (route === "public-link" && parts.length === 1) {
    if (request.method === "DELETE") {
      await revokeStudioSnapshot(env, "demo", id, actor.did);
      return { ok: true };
    }
    if (request.method === "POST") {
      const token = await publishStudioSnapshot(env, "demo", id, actor.did, token => snapshotStudioDemo(actor, id, url.origin, token));
      return { publicLink: publicationPath("demo", id, token) };
    }
  }
  if (request.method === "PUT" && route === "thumbnail" && parts.length === 1) {
    const type = request.headers.get("Content-Type") ?? "";
    if (!imageTypes.includes(type)) throw new StudioError("Choose an image");
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.length || bytes.length > 1_000_000) throw new StudioError("Thumbnail is too large", 413);
    const manual = request.headers.get("X-Thumbnail-Manual") === "true";
    if (!manual && head.thumbnailManual) return { ok: true };
    const thumbnail = jsonBlob(await upload(actor, bytes));
    await spaceRequest(actor.session, "com.atproto.space.applyWrites", { json: {
      space: target.ref.toString(), repo: actor.did, writes: [
        { $type: "com.atproto.space.applyWrites#update", collection: studioDemo, rkey: target.key,
          value: { ...head, thumbnail, thumbnailType: type, thumbnailManual: manual } },
      ],
    } });
    return { ok: true };
  }
  if (request.method === "DELETE" && !route) {
    await revokeStudioSnapshot(env, "demo", id, actor.did);
    await spaceRequest(actor.session, "com.atproto.space.putRecord", { json: {
      space: target.ref.toString(), repo: actor.did, collection: studioDemo, rkey: target.key,
      record: { ...head, ...(head.thumbnail ? { thumbnail: jsonBlob(head.thumbnail) } : {}), deleted: true },
    } });
    return { ok: true };
  }
  if (request.method === "PATCH" && !route) {
    const input = await request.json<Record<string, unknown>>();
    if (input.baseVersion !== undefined && input.baseVersion !== head.editVersion) throw new StudioError("Demo changed. Reopen it before saving again.", 409);
    const old = await getDraft(actor, target, await getRevision(actor, target, head.head));
    const restore = typeof input.restoreRevisionId === "string";
    const draft = restore ? await getDraft(actor, target, await getRevision(actor, target, input.restoreRevisionId as string))
      : validDraft(input, old, target.ref);
    await ensureSources(actor, draft, old);
    return { demo: await save(actor, target, draft, restore ? "restore" : "save", head) };
  }
  throw new StudioError("Not found", 404);
}
