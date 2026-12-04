import { publicationIncludes } from "./studioIncludes";
import { classroomCatalog, classroomFields, editClassroomFields, studioProfile, classroomListed, type ClassroomMetadata } from "./studioClassroom";
import { acknowledgedStudioWrite, canEditStudioRoom, checkpointStudioRoom, roomObject, type RoomEnv } from "./studioRooms";
import { studioMediaSnapshot } from "./studioMedia";
import { publicationPath, publicSketchSnapshot, publishedToken, publishStudioSnapshot, revokeStudioSnapshot, toPublicationAsset, type PublicationEnv } from "./studioPublications";
import { asStringFormat } from "@atproto/lex-schema";
import type { SpaceRef } from "@atproto/lex-space";
import type { SketchPackage, SketchRevision, SketchSummary } from "../src/online";
import { ScopePermissions } from "@atproto/oauth-scopes";
import { spaceRequest } from "./atprotoSpaces";
import { studioCoverTypes as imageTypes, studioRevision, studioSketch } from "./studioSchema";
import { asStudioRef, createStudio, isMissingRecord, pageThrough, spaceClient, studioDetails, studioWriters, requireStudioAccess, StudioError, type Did, type StudioActor } from "./studioSpaces";

import { studioSketchPrefix } from "../src/studioIds";
export type Target = { ref: SpaceRef; repo: Did; key: string };
type BlobRef = { $type: "blob"; ref: { $link: string } | { toString(): string }; size: number; mimeType: string };
type Sketch = ClassroomMetadata & {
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

export async function upload(actor: StudioActor, bytes: Uint8Array<ArrayBuffer>, contentType?: string) {
  if (contentType) {
    const { scope } = await actor.session.getTokenInfo();
    if (!new ScopePermissions(scope).allowsBlob({ mime: contentType })) {
      throw new StudioError("Sign in again to grant image upload permission.", 403);
    }
  }
  const { blob } = await spaceRequest<{ blob: BlobRef }>(actor.session, "com.atproto.repo.uploadBlob", { binary: bytes.buffer, contentType });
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

export async function summary(actor: StudioActor, target: Target, sketch: Sketch): Promise<SketchSummary> {
  const [catalog, author] = await Promise.all([classroomCatalog(actor, target.ref), studioProfile(actor, target.ref, target.repo)]);
  const fields = classroomFields(catalog, sketch);
  const id = encodeTarget(target);
  const own = actor.did === target.repo;
  const party = sketch.party && target.repo === target.ref.spaceDid;
  return {
    id, title: sketch.title, ...fields, visibility: party && !sketch.visibility ? "professor" : fields.visibility,
    editableBy: party ? "everyone" : fields.editableBy,
    purpose: party ? "party" : null, owned: own, isDraft: false, ownerName: author.displayName,
    provenance: sketch.provenance, sourceSketchId: sketch.provenance?.[0]?.ancestorId ?? null,
    sourceSketchTitle: sketch.provenance?.[0]?.title ?? null, sourceSketchType: sketch.provenance?.[0]?.sourceType ?? null,
    savedRevisionId: sketch.savedHead ?? sketch.head, savedAt: sketch.savedAt ?? sketch.updatedAt, createdAt: sketch.createdAt, updatedAt: sketch.updatedAt,
    note: sketch.note, editable: own, manageable: own, publicLink: null, hasPublicLink: false, room: party ? { id } : null,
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

type SharedRevision = { revision_id: string; author_did: Did; saved_at: string };

async function sharedRevision(db: D1Database | undefined, target: Target, key?: string, since?: string) {
  if (!db) return null;
  const id = encodeTarget(target);
  return key
    ? db.prepare("SELECT revision_id, author_did, saved_at FROM studio_shared_revisions WHERE sketch_id = ? AND revision_id = ?")
      .bind(id, key).first<SharedRevision>()
    : db.prepare("SELECT revision_id, author_did, saved_at FROM studio_shared_revisions WHERE sketch_id = ? AND saved_at >= ? ORDER BY rowid DESC LIMIT 1")
      .bind(id, since ?? "").first<SharedRevision>();
}

export async function addSharedSketchHeads(db: D1Database, sketches: SketchSummary[]) {
  if (!sketches.length) return;
  const { results } = await db.prepare(`SELECT sketch_id, revision_id, saved_at FROM (
    SELECT sketch_id, revision_id, saved_at, ROW_NUMBER() OVER (PARTITION BY sketch_id ORDER BY rowid DESC) AS position
    FROM studio_shared_revisions WHERE sketch_id IN (SELECT value FROM json_each(?))
  ) WHERE position = 1`).bind(JSON.stringify(sketches.map(sketch => sketch.id)))
    .all<{ sketch_id: string; revision_id: string; saved_at: string }>();
  const revisions = new Map(results.map(revision => [revision.sketch_id, revision]));
  for (const sketch of sketches) {
    const revision = revisions.get(sketch.id);
    if (revision && revision.saved_at >= sketch.savedAt) {
      sketch.savedAt = revision.saved_at;
      sketch.savedRevisionId = revision.revision_id;
      if (revision.saved_at > sketch.updatedAt) sketch.updatedAt = revision.saved_at;
    }
  }
}

async function revisionContent(actor: StudioActor, target: Target, key: string, db?: D1Database) {
  const shared = await sharedRevision(db, target, key);
  const repo = shared ? { ...target, repo: shared.author_did } : target;
  return { repo, revision: await getRevision(actor, repo, key) };
}

async function sharedSave(
  actor: StudioActor, target: Target, sketch: Sketch, input: Record<string, unknown>, env: PublicationEnv,
) {
  const user = await studioProfile(actor, target.ref);
  if (sketch.party || sketch.editableBy !== "everyone" || user.role === "visitor") {
    throw new StudioError("Only the shader author can edit it. Use Save As to make a copy.", 403);
  }
  const timestamp = sketch.savedAt ?? sketch.updatedAt;
  const previous = await sharedRevision(env.DB, target, undefined, timestamp);
  const base = previous?.revision_id ?? sketch.savedHead ?? sketch.head;
  if (input.kind === "autosave" && input.action === "autosave") return { id: base, unchanged: true };
  if (input.kind !== "manual" || input.action !== "save") throw new StudioError("Invalid shared revision");
  if (input.baseRevisionId !== base) throw new StudioError("The shader changed. Reopen it before saving again.", 409);
  const payload = jsonBlob(await upload(actor, new TextEncoder().encode(JSON.stringify(packageFields(input)))));
  const revisionId = crypto.randomUUID();
  const now = new Date(Math.max(Date.now(), Date.parse(previous?.saved_at ?? timestamp) + 1)).toISOString();
  const revision: Revision = { $type: studioRevision, sketch: target.key, kind: "manual", action: "save", createdAt: now, payload,
    sourceRevisionId: base, compiled: input.trigger === "compile" };
  await spaceRequest(actor.session, "com.atproto.space.createRecord", { json: {
    space: target.ref.toString(), repo: actor.did, collection: studioRevision, rkey: revisionId, record: revision,
  } });
  if (!await acknowledgedStudioWrite(actor, target.ref)) {
    throw new StudioError("The Space has not accepted this revision. Try saving again.", 409);
  }
  // Recheck author permissions and the head after the native write. Only revisions
  // accepted by the app are candidates for the shared head.
  const current = await getSketch(actor, target);
  if (current.editableBy !== "everyone" || current.party || (current.savedHead ?? current.head) !== (sketch.savedHead ?? sketch.head)) {
    throw new StudioError("The shader changed. Reopen it before saving again.", 409);
  }
  const result = await env.DB.prepare(`INSERT INTO studio_shared_revisions (sketch_id, revision_id, author_did, saved_at, base_revision_id)
    SELECT ?, ?, ?, ?, ? WHERE COALESCE((SELECT revision_id FROM studio_shared_revisions
      WHERE sketch_id = ? AND saved_at >= ? ORDER BY rowid DESC LIMIT 1), ?) = ?`)
    .bind(encodeTarget(target), revisionId, actor.did, now, base, encodeTarget(target), timestamp, sketch.savedHead ?? sketch.head, base).run();
  if (!result.meta.changes) throw new StudioError("The shader changed. Reopen it before saving again.", 409);
  return { id: revisionId, unchanged: false };
}

function sketchWrites(target: Target, write: "create" | "update", sketch: Sketch, revision?: Revision) {
  const operations = [{ $type: `com.atproto.space.applyWrites#${write}`, collection: studioSketch as string, rkey: target.key,
    value: { ...sketch, ...(sketch.thumbnail ? { thumbnail: jsonBlob(sketch.thumbnail) } : {}) } as unknown }];
  if (revision) operations.unshift({ $type: "com.atproto.space.applyWrites#create", collection: studioRevision, rkey: sketch.head,
    value: { ...revision, payload: jsonBlob(revision.payload) } });
  return operations;
}

async function applySketch(actor: StudioActor, target: Target, write: "create" | "update", sketch: Sketch, revision?: Revision) {
  await spaceRequest(actor.session, "com.atproto.space.applyWrites", {
    json: { space: target.ref.toString(), repo: actor.did, writes: sketchWrites(target, write, sketch, revision) },
  });
}

export async function createStudioSketch(actor: StudioActor, input: Record<string, unknown>, db?: D1Database) {
  const ref = input.space ? asStudioRef(input.space) : asStudioRef((await createStudio(actor, "My Space", "private")).uri);
  await requireStudioAccess(actor, ref);
  const { target, sketch, writes } = await prepareStudioSketch(actor, ref, input, db);
  await spaceRequest(actor.session, "com.atproto.space.applyWrites", {
    json: { space: ref.toString(), repo: actor.did, writes },
  });
  return { sketch: await summary(actor, target, sketch) };
}

export async function prepareStudioSketch(
  actor: StudioActor, ref: SpaceRef, input: Record<string, unknown>, db?: D1Database, copyCover = false,
) {
  const fields = packageFields(input);
  const title = text(input.title, 120, "") || "Untitled Shader";
  const target = { ref, repo: actor.did, key: input.id ? keyValue(input.id) : crypto.randomUUID() };
  const now = new Date().toISOString();
  const head = crypto.randomUUID();
  const payload = await upload(actor, new TextEncoder().encode(JSON.stringify(fields)));
  const [catalog, author] = await Promise.all([classroomCatalog(actor, ref), studioProfile(actor, ref)]);
  if (author.role === "visitor") throw new StudioError("Editor access is required", 403);
  const fieldsToSave = editClassroomFields(catalog, author, input);
  const sketch: Sketch = { ...fieldsToSave, $type: studioSketch, title, note: text(input.note, 4000, ""), head, createdAt: now, updatedAt: now };
  const action = input.action === "fork" || input.action === "save_as" ? input.action : "create";
  if (input.purpose === "party") {
    if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can start a Party Shader", 403);
    sketch.party = true;
  }
  let sourceRevisionId: string | undefined;
  if (action === "fork" && typeof input.sourceSketchId === "string" && input.sourceSketchId.startsWith(studioSketchPrefix)) {
    const source = parseTarget(input.sourceSketchId);
    const original = await getSketch(actor, source);
    if (input.sourceRevisionId) {
      sourceRevisionId = keyValue(input.sourceRevisionId);
      await revisionContent(actor, source, sourceRevisionId, db);
    }
    // A copy in another Space must not disclose a private source identifier or name.
    if (source.ref.toString() === ref.toString()) {
      const author = await studioProfile(actor, source.ref, source.repo);
      if (copyCover && original.thumbnail && original.thumbnailType && imageTypes.includes(original.thumbnailType)) {
        sketch.thumbnail = source.repo === actor.did ? original.thumbnail
          : await upload(actor, new Uint8Array(await content(actor, source, original.thumbnail)), original.thumbnailType);
        sketch.thumbnailType = original.thumbnailType;
      }
      sketch.provenance = [{ ancestorId: encodeTarget(source), depth: 0, sourceType: "online", title: original.title,
        ownerName: author.displayName, sourceDid: source.repo, sourceRevisionId: sourceRevisionId ?? original.savedHead ?? original.head,
        sourceCreatedAt: original.createdAt, forkedAt: now },
        ...(original.provenance ?? []).map(ancestor => ({ ...ancestor, depth: ancestor.depth + 1 }))];
    } else sourceRevisionId = undefined;
  } else if (action === "fork" && input.sourceType === "bundled" && typeof input.sourceSketchId === "string") {
    sketch.provenance = [{ ancestorId: text(input.sourceSketchId, 120, ""), depth: 0, sourceType: "bundled",
      title: text(input.sourceTitle, 120, "Shader"), ownerName: text(input.sourceOwnerName, 253, ""),
      sourceCreatedAt: text(input.sourceCreatedAt, 40, "") || null, forkedAt: now }];
  }
  const revision: Revision = { $type: studioRevision, sketch: target.key, kind: "create", action, createdAt: now, payload,
    ...(sourceRevisionId ? { sourceRevisionId } : {}) };
  return { target, sketch, writes: sketchWrites(target, "create", sketch, revision) };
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
    return { sketches: await Promise.all(sketches), cursor: body.cursor };
  } catch (error) {
    if (isMissingRecord(error)) return { sketches: [] };
    throw error;
  }
}

export async function listClassroomSketches(actor: StudioActor, ref: SpaceRef, list: string) {
  const [studio, user] = await Promise.all([studioDetails(actor, ref), studioProfile(actor, ref)]);
  if (!["my", "class", "professor", "rooms"].includes(list)) throw new StudioError("Unknown shader list");
  const writers = list === "my" || list === "rooms" ? [] : await pageThrough(async cursor => {
    const page = await studioWriters(actor, ref, cursor ?? null);
    return { items: page.writers, cursor: page.cursor };
  });
  const repos = list === "my" ? [actor.did] : list === "rooms" ? [ref.spaceDid] : [...new Set([actor.did, ref.spaceDid, ...writers])] as Did[];
  const items: SketchSummary[] = [];
  let direct = repos;
  if (actor.stream && list !== "my" && list !== "rooms") {
    const { db, origin } = actor.stream;
    const space = ref.toString();
    const eligible = JSON.stringify(repos);
    const [ready, accounts, records] = await db.batch<Record<string, string | number>>([
      db.prepare("SELECT 1 FROM studio_stream_spaces WHERE origin=? AND space=? AND ready_until>unixepoch()").bind(origin, space),
      db.prepare("SELECT did, active FROM studio_stream_account WHERE origin=? AND did IN (SELECT value FROM json_each(?))").bind(origin, eligible),
      db.prepare(`SELECT did, rkey, record FROM studio_stream_sketches WHERE origin=? AND space=? AND did!=?
        AND did IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM studio_stream_spaces WHERE origin=? AND space=? AND ready_until>unixepoch())
        LIMIT 1001`).bind(origin, space, actor.did, eligible, origin, space),
    ]);
    if (ready.results.length && records.results.length <= 1000) {
      await spaceClient(actor, ref).authorize();
      const writers = new Set<string>(repos);
      const lifecycle = new Map(accounts.results.map(row => [String(row.did), Number(row.active)]));
      direct = repos.filter(did => lifecycle.get(did) === 1 || did === actor.did && !lifecycle.has(did));
      const rows = records.results.filter(row => writers.has(String(row.did)) && !lifecycle.has(String(row.did)));
      for (let i = 0; i < rows.length; i += 12) {
        items.push(...await Promise.all(rows.slice(i, i + 12).map(row =>
          summary(actor, { ref, repo: row.did as Did, key: String(row.rkey) }, JSON.parse(String(row.record)) as Sketch))));
      }
    }
  }
  for (let i = 0; i < direct.length; i += 6) {
    const batch = await Promise.all(direct.slice(i, i + 6).map(repo => pageThrough(async cursor => {
      const page = await listStudioSketches(actor, ref, repo, cursor ?? null, studio);
      return { items: page.sketches, cursor: page.cursor };
    })));
    items.push(...batch.flat());
  }
  return items.filter(item => {
    if (list === "rooms") return item.purpose === "party" && partyListed(user, item);
    return item.purpose !== "party" && classroomListed(user, item, list as "my" | "class" | "professor");
  }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export async function requirePartySection(actor: StudioActor, target: Target, sketch: Sketch) {
  const member = await studioProfile(actor, target.ref);
  if (member.role !== "admin" && sketch.sectionId && sketch.sectionId !== member.sectionId) {
    throw new StudioError("This Party Shader is for another section", 403);
  }
}

function partyListed(user: import("../src/online").OnlineUser, item: SketchSummary) {
  return item.owned || user.role === "admin" || item.visibility !== "private" &&
    (!item.sectionId || item.sectionId === user.sectionId);
}


export async function readStudioShader(actor: StudioActor, target: Target, sketch: Sketch, requested?: string | null, lastCompiled = false, db?: D1Database): Promise<SketchPackage> {
  const shared = await sharedRevision(db, target, undefined, sketch.savedAt ?? sketch.updatedAt);
  const savedHead = shared?.revision_id ?? sketch.savedHead ?? sketch.head;
  let revisionId = requested ?? savedHead;
  let { revision, repo } = await revisionContent(actor, target, revisionId, db);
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
    repo = target;
  }
  const payload = await content(actor, repo, revision.payload);
  return {
    ...await summary(actor, target, sketch), ...packageFields(JSON.parse(new TextDecoder().decode(payload))),
    savedRevisionId: savedHead, savedAt: shared?.saved_at ?? sketch.savedAt ?? sketch.updatedAt,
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

export async function snapshotStudioShader(actor: StudioActor, id: string, origin: string, token: string, db?: D1Database) {
  const target = parseTarget(id);
  const sketch = await getSketch(actor, target);
  const pack = await readStudioShader(actor, target, sketch, undefined, false, db);
  const thumbnail = await studioShaderThumbnail(actor, target, sketch, true);
  const media = studioMediaSnapshot(actor, origin, token);
  pack.includes = await publicationIncludes(actor, target.ref, pack.shader);
  const exported = publicSketchSnapshot(pack, thumbnail ? `/api/public/${token}/thumbnail` : "");
  exported.tweaks = await media.capture(exported.tweaks);
  return { title: pack.title, sketch: exported, thumbnail, assets: media.assets };
}

export async function handleStudioSketch(request: Request, actor: StudioActor, id: string, parts: string[], env: PublicationEnv & RoomEnv) {
  const target = parseTarget(id);
  await requireStudioAccess(actor, target.ref);
  const sketch = await getSketch(actor, target);
  if (target.repo !== target.ref.spaceDid) sketch.party = false;
  if (sketch.party) await requirePartySection(actor, target, sketch);
  const url = new URL(request.url);
  const [route, subroute, tail] = parts;
  if (route === "public-link" && parts.length === 1 && (request.method === "POST" || request.method === "DELETE")) {
    if (target.repo !== actor.did) throw new StudioError("Only the shader author can publish it", 403);
    if (request.method === "DELETE") {
      await revokeStudioSnapshot(env, "sketch", id, actor.did);
      return { ok: true };
    }
    const token = await publishStudioSnapshot(env, "sketch", id, actor.did, token => snapshotStudioShader(actor, id, url.origin, token, env.DB));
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
      const author = await studioProfile(actor, target.ref, target.repo);
      const revisions = records.flatMap(({ value, rkey }) => {
        const stored = value as unknown as Revision | undefined;
        if (stored?.$type !== studioRevision || stored.sketch !== target.key) return [];
        const revision: SketchRevision = {
          id: rkey, kind: stored.kind, action: stored.action, createdAt: stored.createdAt,
          sourceRevisionId: stored.sourceRevisionId ?? null, trigger: null, createdByName: author.displayName,
          saved: stored.kind !== "autosave", compiled: stored.compiled === true,
          thumbnailUrl: stored.thumbnail ? `/api/sketches/${id}/revisions/${encodeURIComponent(rkey)}/thumbnail` : "",
        };
        return [revision];
      });
      const { results } = await env.DB.prepare("SELECT revision_id, author_did, saved_at FROM studio_shared_revisions WHERE sketch_id = ?")
        .bind(id).all<SharedRevision>();
      revisions.push(...await Promise.all(results.map(async row => {
        const { revision } = await revisionContent(actor, target, row.revision_id, env.DB);
        const author = await studioProfile(actor, target.ref, row.author_did);
        return { id: row.revision_id, kind: revision.kind, action: revision.action, createdAt: row.saved_at,
          sourceRevisionId: revision.sourceRevisionId ?? null, trigger: null, createdByName: author.displayName,
          saved: true, compiled: revision.compiled === true, thumbnailUrl: "" } satisfies SketchRevision;
      })));
      revisions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { revisions };
    }
    if (route && !(route === "revisions" && subroute && parts.length === 2)) throw new StudioError("Not found", 404);
    const saved = await readStudioShader(actor, target, sketch, subroute ?? url.searchParams.get("revision"), url.searchParams.has("lastCompiled"), env.DB);
    if (sketch.party && !saved.historical) saved.editable = await canEditStudioRoom(actor, target);
    else if (!saved.owned && !saved.historical && sketch.editableBy === "everyone") {
      saved.editable = (await studioProfile(actor, target.ref)).role !== "visitor";
    }
    const token = await publishedToken(env, "sketch", id);
    if (token) {
      if (saved.owned) saved.publicLink = publicationPath("sketch", id, token);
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

  if (target.repo !== actor.did) {
    if (request.method === "POST" && route === "revisions" && !subroute) {
      return sharedSave(actor, target, sketch, await request.json<Record<string, unknown>>(), env);
    }
    throw new StudioError("Only the sketch author can change its settings.", 403);
  }
  const now = new Date().toISOString();
  if (request.method === "DELETE" && !route) {
    await revokeStudioSnapshot(env, "sketch", id, actor.did);
    await applySketch(actor, target, "update", { ...sketch, deleted: true, updatedAt: now });
    await env.DB.prepare("DELETE FROM studio_shared_revisions WHERE sketch_id = ?").bind(id).run();
    if (sketch.party) {
      await env.DB.prepare("DELETE FROM studio_room_access WHERE room_id = ?").bind(id).run();
      await (await roomObject(env, id)).fetch("https://room.internal/close", { method: "POST" });
    }
    return { ok: true };
  }
  const input = await request.json<Record<string, unknown>>();
  if (request.method === "PATCH" && !route) {
    const [catalog, author] = await Promise.all([classroomCatalog(actor, target.ref), studioProfile(actor, target.ref)]);
    const fields = editClassroomFields(catalog, author, input, sketch);
    const updated = { ...sketch, savedAt: sketch.savedAt ?? sketch.updatedAt, ...fields, title: text(input.title, 120, sketch.title) || sketch.title, note: text(input.note, 4000, sketch.note), updatedAt: now };
    await applySketch(actor, target, "update", updated);
    if (sketch.party && fields.sectionId !== (sketch.sectionId ?? "")) {
      await env.DB.prepare("DELETE FROM studio_room_access WHERE room_id = ?").bind(id).run();
      await (await roomObject(env, id)).fetch("https://room.internal/studio-revalidate", { method: "POST" });
    }
    return { sketch: await summary(actor, target, updated) };
  }
  if (request.method === "POST" && route === "revisions" && !subroute) {
    const source = input.action === "restore" ? keyValue(input.sourceRevisionId) : undefined;
    const kind = input.kind === "autosave" ? "autosave" : "manual";
    if (kind === "autosave" && input.action !== "autosave" || kind === "manual" && input.action !== "restore" && input.action !== "save") {
      throw new StudioError("Invalid shader revision");
    }
    const restored = source ? await revisionContent(actor, target, source, env.DB) : null;
    const base = restored?.revision;
    const payload = restored && restored.repo.repo !== target.repo
      ? await upload(actor, new Uint8Array(await content(actor, restored.repo, restored.revision.payload)))
      : base?.payload ?? await upload(actor, new TextEncoder().encode(JSON.stringify(packageFields(input))));
    const shared = kind === "manual" ? await sharedRevision(env.DB, target, undefined, sketch.savedAt ?? sketch.updatedAt) : null;
    const savedHead = shared?.revision_id ?? sketch.savedHead ?? sketch.head;
    if (kind === "manual" && input.baseRevisionId !== undefined && input.baseRevisionId !== savedHead) {
      throw new StudioError("The shader changed. Reopen it before saving again.", 409);
    }
    const savedAt = kind === "manual" && shared ? new Date(Math.max(Date.now(), Date.parse(shared.saved_at) + 1)).toISOString() : now;
    const revision: Revision = {
      $type: studioRevision, sketch: target.key, kind, action: source ? "restore" : kind === "manual" ? "save" : "autosave",
      createdAt: now, payload, compiled: input.trigger === "compile" || base?.compiled === true,
      ...(source ? { sourceRevisionId: source } : {}),
    };
    const head = crypto.randomUUID();
    const saved = kind === "manual" ? { savedHead: head, savedAt }
      : { savedHead: sketch.savedHead ?? sketch.head, savedAt: sketch.savedAt ?? sketch.updatedAt };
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
      canonical && upload(actor, canonical.bytes, canonical.type),
      historical && upload(actor, historical.bytes, historical.type),
      key && getRevision(actor, target, key),
    ]);
    const writes = [];
    if (canonical && canonicalBlob) {
      writes.push({ collection: studioSketch, rkey: target.key,
        value: { ...sketch, savedAt: sketch.savedAt ?? sketch.updatedAt, thumbnail: jsonBlob(canonicalBlob), thumbnailType: canonical.type, updatedAt: now } });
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
