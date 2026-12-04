import { studioProfile } from "./studioClassroom";
import { ScopePermissions } from "@atproto/oauth-scopes";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioPartyCheckpoint, studioPartyPresence, studioSketch } from "./studioSchema";
import { content, encodeTarget, getSketch, jsonBlob, parseTarget, readStudioShader, requirePartySection, studioRecordUri, upload, type Target } from "./studioSketches";
import { isMissingRecord, pageThrough, spaceClient, studioDetails, studioWriters, StudioError, type StudioActor } from "./studioSpaces";

export type RoomEnv = { DB: D1Database; ROOMS: DurableObjectNamespace };
const accessSeconds = 120;

async function roomKey(id: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function roomObject(env: RoomEnv, id: string) {
  return env.ROOMS.get(env.ROOMS.idFromName("studio:" + await roomKey(id)));
}

export async function canEditStudioRoom(actor: StudioActor, target: Target) {
  if (actor.did === target.ref.spaceDid) return true;
  if ((await studioProfile(actor, target.ref)).role === "visitor") return false;
  const { scope } = await actor.session.getTokenInfo();
  const permissions = new ScopePermissions(scope);
  if (!permissions.allowsSpace(target.ref, { collection: studioPartyPresence, action: "create" })) return false;
  try {
    await spaceRequest(actor.session, "com.atproto.space.putRecord", { json: {
      space: target.ref.toString(), repo: actor.did, collection: studioPartyPresence, rkey: await roomKey(encodeTarget(target)),
      record: { $type: studioPartyPresence, room: studioRecordUri(target, studioSketch), createdAt: new Date().toISOString(), nonce: crypto.randomUUID() },
    } });
    return await acknowledgedStudioWrite(actor, target.ref);
  } catch (error) {
    if (error instanceof SpaceRequestError && (error.status === 401 || error.status === 403 || error.code === "NotAuthorized")) return false;
    throw error;
  }
}

export async function acknowledgedStudioWrite(actor: StudioActor, ref: Target["ref"]) {
  // A PDS can accept a local write before the Space authority checks it.
  // Wait for that authority to acknowledge this or a later commit.
  const client = spaceClient(actor, ref);
  let revision: string | undefined;
  for (const delay of [0, 250, 600, 1200, 2400]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (!revision) {
      try {
        const { commit } = await spaceRequest<{ commit: { rev: string } }>(actor.session, "com.atproto.space.getLatestCommit", {
          params: { space: ref.toString(), repo: actor.did },
        });
        revision = commit.rev;
      } catch (error) {
        if (!isMissingRecord(error)) throw error;
        continue;
      }
    }
    const expectedRevision = revision;
    const writers = await pageThrough(async cursor => {
      const { body } = await client.listWriters({ limit: 100, cursor });
      return { items: body.repos, cursor: body.cursor };
    });
    if (writers.some(writer => writer.$type === "com.atproto.space.defs#repoWrite" &&
        "repo" in writer && writer.repo === actor.did && writer.repoRev >= expectedRevision)) return true;
  }
  return false;
}

export async function invalidateStudioRoomAccess(env: RoomEnv, space: string, did?: string) {
  const query = did === undefined
    ? env.DB.prepare("DELETE FROM studio_room_access WHERE space_uri = ? RETURNING room_id").bind(space)
    : env.DB.prepare("DELETE FROM studio_room_access WHERE space_uri = ? AND did = ? RETURNING room_id").bind(space, did);
  const { results } = await query.all<{ room_id: string }>();
  await Promise.allSettled([...new Set(results.map(row => row.room_id))].map(async id => {
    await (await roomObject(env, id)).fetch("https://room.internal/studio-revalidate", { method: "POST" });
  }));
}

async function checkpoints(actor: StudioActor, target: Target, id: string) {
  const key = await roomKey(id);
  const writers = await pageThrough(async cursor => {
    const page = await studioWriters(actor, target.ref, cursor ?? null);
    return { items: page.writers, cursor: page.cursor };
  });
  const client = spaceClient(actor, target.ref);
  const found: string[] = [];
  let total = 0;
  for (const repo of new Set([target.repo, ...writers]) as Set<Target["repo"]>) {
    try {
      const { body } = await client.getRecord(studioPartyCheckpoint, key, { repo });
      const value = body.value as unknown as { room?: string; state?: Parameters<typeof content>[2] };
      if (value.room !== studioRecordUri(target, studioSketch) || !value.state || value.state.size > 2_000_000) continue;
      const bytes = await content(actor, { ...target, repo }, value.state);
      total += bytes.byteLength;
      if (total > 8_000_000) throw new StudioError("The room has too many checkpoints to restore", 413);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      found.push(btoa(binary));
    } catch (error) {
      if (!isMissingRecord(error)) throw error;
    }
  }
  return found;
}

export async function openStudioRoom(request: Request, actor: StudioActor, id: string, env: RoomEnv) {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") throw new StudioError("Expected WebSocket", 426);
  if (request.headers.get("Origin") !== new URL(request.url).origin) throw new StudioError("Forbidden", 403);
  const target = parseTarget(id);
  await studioDetails(actor, target.ref);
  const sketch = await getSketch(actor, target);
  if (!sketch.party || target.repo !== target.ref.spaceDid) throw new StudioError("Party Shader not found", 404);
  await requirePartySection(actor, target, sketch);
  const writable = await canEditStudioRoom(actor, target);
  const object = await roomObject(env, id);
  const exists = await object.fetch("https://room.internal/studio-ready");
  if (exists.status !== 204) {
    const [shader, states] = await Promise.all([readStudioShader(actor, target, sketch), checkpoints(actor, target, id)]);
    const response = await object.fetch("https://room.internal/studio-initialize", {
      method: "POST", body: JSON.stringify({ id, shader: shader.shader, tweaks: shader.tweaks, title: shader.title, note: shader.note, category: shader.category, className: shader.className, sectionId: shader.sectionId, visibility: shader.visibility, states }),
    });
    if (!response.ok) throw new StudioError("Could not initialize Party Shader", 503);
  }
  await env.DB.prepare(`INSERT INTO studio_room_access (room_id, session_hash, space_uri, did, expires_at, writable)
    VALUES (?, ?, ?, ?, unixepoch() + ?, ?)
    ON CONFLICT(room_id, session_hash) DO UPDATE SET expires_at = excluded.expires_at, writable = excluded.writable`)
    .bind(id, actor.hash, target.ref.toString(), actor.did, accessSeconds, Number(writable)).run();
  const headers = new Headers(request.headers);
  for (const sensitive of ["Cookie", "Authorization"]) headers.delete(sensitive);
  headers.set("x-room-id", id);
  headers.set("x-room-session", actor.hash);
  headers.set("x-room-user-id", actor.did);
  headers.set("x-room-user-name", encodeURIComponent((await studioProfile(actor, target.ref)).displayName));
  headers.set("x-room-user-name-encoded", "1");
  return object.fetch(new Request(request, { headers }));
}

export async function checkpointStudioRoom(actor: StudioActor, target: Target, env: RoomEnv, previous?: string) {
  const id = encodeTarget(target);
  await studioDetails(actor, target.ref);
  if (!await canEditStudioRoom(actor, target)) throw new StudioError("Editor access is required", 403);
  const object = await roomObject(env, id);
  const response = await object.fetch("https://room.internal/studio-state");
  if (!response.ok) throw new StudioError(response.status === 413 ? "Party Shader checkpoint is too large" : "Join the Party Shader before saving", response.status === 413 ? 413 : 409);
  const state = await response.json<{ shader: string; tweaks: string; ydoc: string; version: number }>();
  const checkpoint = await roomKey(id);
  if (state.ydoc.length > 2_670_000) throw new StudioError("Party Shader checkpoint is too large", 413);
  const bytes = Uint8Array.from(atob(state.ydoc), char => char.charCodeAt(0));
  const signature = await roomKey(state.ydoc);
  if (actor.did !== target.repo || previous !== signature) {
    await spaceRequest(actor.session, "com.atproto.space.putRecord", { json: {
      space: target.ref.toString(), repo: actor.did, collection: studioPartyCheckpoint, rkey: checkpoint,
      record: { $type: studioPartyCheckpoint, room: studioRecordUri(target, studioSketch), state: jsonBlob(await upload(actor, bytes)), createdAt: new Date().toISOString() },
    } });
  }
  return { shader: state.shader, tweaks: JSON.parse(state.tweaks) as unknown, signature };
}
