import { studioIncludes } from "./studioIncludes";
import { classroomCatalog, saveClassroomCatalog, studioProfile, updateStudioProfile } from "./studioClassroom";
import { studioShowcaseRoute } from "./studioShowcase";
import { invalidateStudioRoomAccess, openStudioRoom, type RoomEnv } from "./studioRooms";
import { createStudioDemo, handleStudioDemo, listStudioDemos } from "./studioDemos";
import { listStudioMedia, serveStudioMedia, uploadStudioMedia } from "./studioMedia";
import { asStringFormat } from "@atproto/lex-schema";
import { addPublicationLinks, type PublicationEnv } from "./studioPublications";
import type { AtprotoAuthEnv } from "./atprotoAuth";
import { restoreStudioSession, studioIdentity } from "./atprotoAuth";
import { studioGroups } from "./studioGroups";
import { SpaceRequestError } from "./atprotoSpaces";
import { addSharedSketchHeads, createStudioSketch, handleStudioSketch, listClassroomSketches, listStudioSketches } from "./studioSketches";
import { asStudioRef, createStudio, deleteStudio, handleStudioMembers, isMissingRecord, joinStudio, registerStudio, renameStudio, listStudios, studioDetails, studioWriters, StudioError } from "./studioSpaces";

export function studioUser(identity: { did: string; handle: string }, env: AtprotoAuthEnv) {
  return {
    username: identity.handle, displayName: identity.handle, role: identity.did === (env.ATPROTO_STUDIO_ADMIN_DID ?? env.ATPROTO_ADMIN_DID) ? "admin" : "student",
    sectionId: null, sectionName: null, className: "", studio: true, did: identity.did,
  };
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function studioRoute(request: Request, env: AtprotoAuthEnv & PublicationEnv & RoomEnv, parts: string[], sketchId?: string): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  try {
    if (method !== "GET" && request.headers.get("Origin") !== url.origin) return json({ error: "Forbidden" }, 403);
    if (!sketchId && parts.join("/") === "session" && method === "GET" && !url.searchParams.has("space")) {
      const identity = await studioIdentity(request, env);
      return identity ? json({ user: studioUser(identity, env) }) : json({ error: "Sign in with AT Protocol" }, 401);
    }
    const actor = await restoreStudioSession(request, env);
    if (!actor) return json({ error: "Sign in with AT Protocol" }, 401);
    return await studioActorRoute(request, actor, env, parts, sketchId);
  } catch (error) {
    if (error instanceof StudioError) return json({ error: error.message }, error.status);
    if (isMissingRecord(error)) return json({ error: "Record not found" }, 404);
    const code = error instanceof SpaceRequestError ? error.code : error instanceof Error && "error" in error ? error.error : undefined;
    if (code === "SpaceNotFound" || code === "SpaceDeleted") return json({ error: "Record not found" }, 404);
    const upstream = error instanceof Error && "response" in error && error.response instanceof Response ? error.response : error;
    const status = upstream && typeof upstream === "object" && "status" in upstream ? Number(upstream.status) : 0;
    if (status === 401 || status === 403 || ["AccountNotAuthorized", "AppNotAuthorized", "NotAuthorized", "InsufficientScope"].includes(String(code))) return json({ error: "Your AT Protocol account needs access to this Space" }, 403);
    if (status === 429) return json({ error: "Your PDS is rate-limiting requests. Try again shortly." }, 429);
    if (error instanceof SyntaxError || error instanceof TypeError) return json({ error: "Invalid Spaces request" }, 400);
    return json({ error: "Could not complete the Spaces request. Check that your PDS supports Spaces and try again." }, 502);
  }
}

export async function studioActorRoute(
  request: Request, actor: import("./studioSpaces").StudioActor, env: PublicationEnv & RoomEnv, parts: string[], sketchId?: string,
): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  if (parts[0] === "rooms" && parts[1] === "live" && parts.length === 3 && method === "GET") return await openStudioRoom(request, actor, parts[2], env);
  if (sketchId) {
    const result = await handleStudioSketch(request, actor, sketchId, parts, env);
    return result instanceof Response ? result : json(result);
  }
  if (parts[0] === "demos" && parts.length >= 2) {
    const result = await handleStudioDemo(request, actor, parts[1], parts.slice(2), env);
    return result instanceof Response ? result : json(result);
  }
  if (parts[0] === "media" && parts.length === 2 && (method === "GET" || method === "DELETE")) return serveStudioMedia(request, actor, parts[1]);
  if (parts[0] === "showcase" && parts.length === 2) {
    return json(await studioShowcaseRoute(request, actor, asStudioRef(url.searchParams.get("space")), env, parts[1]));
  }
  const action = parts.join("/");
  const input = method === "GET" ? {} : await request.json<Record<string, unknown>>();
  if (!action && method === "GET") return json({ spaces: await listStudios(actor) });
  if (!action && method === "POST") return json(await createStudio(actor, input.title, typeof input.key === "string" ? asStringFormat(input.key, "record-key") : undefined), 201);
  if (action === "sketches" && method === "POST") return json(await createStudioSketch(actor, input, env.DB), 201);
  if (action === "demos" && method === "POST") return json(await createStudioDemo(actor, input.space ? asStudioRef(input.space) : undefined, input), 201);
  if (action === "import") return json({ error: "Not found" }, 404);
  const ref = asStudioRef(url.searchParams.get("space") ?? input.space);
  if (action === "session" && method === "GET") {
    const studio = await studioDetails(actor, ref);
    const [user, catalog] = await Promise.all([studioProfile(actor, ref), classroomCatalog(actor, ref), registerStudio(actor, ref)]);
    return json({ user, studio, ...catalog });
  }
  if (action === "profile" && method === "PATCH") return json({ user: await updateStudioProfile(actor, ref, input.displayName) });
  if (action === "includes" && ["GET", "POST", "PATCH", "DELETE"].includes(method)) return json(await studioIncludes(actor, ref, method, input));
  if (action === "classroom" && method === "PATCH") return json(await saveClassroomCatalog(actor, ref, input));
  if (action === "browse" && method === "GET") {
    const studio = await studioDetails(actor, ref);
    const page = await listStudioSketches(actor, ref, actor.did, null, studio);
    await Promise.all([addPublicationLinks(env, "sketch", actor.did, page.sketches), addSharedSketchHeads(env.DB, page.sketches)]);
    return json({ studio, ...page });
  }
  if (action === "demos" && method === "GET") {
    const result = await listStudioDemos(actor, ref);
    await addPublicationLinks(env, "demo", actor.did, result.demos);
    return json(result);
  }
  if (action === "join" && method === "POST") return json(await joinStudio(actor, ref));
  if (action === "info" && method === "GET") return json(await studioDetails(actor, ref));
  if (action === "info" && method === "PATCH") return json(await renameStudio(actor, ref, input.title));
  if (action === "info" && method === "DELETE") {
    await deleteStudio(actor, ref);
    await invalidateStudioRoomAccess(env, ref.toString());
    return json({ ok: true });
  }
  if (action === "media" && method === "GET") return json(await listStudioMedia(actor, ref));
  if (action === "media" && method === "POST") return json(await uploadStudioMedia(actor, ref, input), 201);
  if (action === "groups") return json(await studioGroups(actor, ref, method, input));
  if (action === "members") {
    const result = await handleStudioMembers(actor, ref, method, method === "GET" ? { classroom: url.searchParams.has("classroom") } : input, url.searchParams.get("cursor"));
    const changedDid = "did" in result ? result.did : method === "DELETE" ? input.did : undefined;
    if (typeof changedDid === "string") await invalidateStudioRoomAccess(env, ref.toString(), changedDid);
    return json(result);
  }
  if (action === "writers" && method === "GET") return json(await studioWriters(actor, ref, url.searchParams.get("cursor")));
  if (action === "classroom/sketches" && method === "GET") {
    const sketches = await listClassroomSketches(actor, ref, url.searchParams.get("list") ?? "my");
    await Promise.all([addPublicationLinks(env, "sketch", actor.did, sketches), addSharedSketchHeads(env.DB, sketches)]);
    return json({ sketches: sketches.sort((a, b) => b.savedAt.localeCompare(a.savedAt)) });
  }
  if (action === "sketches" && method === "GET") {
    const repo = asStringFormat(url.searchParams.get("repo") ?? actor.did, "did");
    const result = await listStudioSketches(actor, ref, repo, url.searchParams.get("cursor"));
    await Promise.all([addPublicationLinks(env, "sketch", actor.did, result.sketches), addSharedSketchHeads(env.DB, result.sketches)]);
    return json(result);
  }
  return json({ error: "Not found" }, 404);
}
