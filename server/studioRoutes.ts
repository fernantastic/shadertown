import { asStringFormat } from "@atproto/lex-schema";
import type { AtprotoAuthEnv } from "./atprotoAuth";
import { restoreStudioSession, studioIdentity } from "./atprotoAuth";
import { studioGroups } from "./studioGroups";
import { SpaceRequestError } from "./atprotoSpaces";
import { createStudioSketch, handleStudioSketch, importLegacySketch, legacySketches, listStudioSketches } from "./studioSketches";
import { asStudioRef, createStudio, handleStudioMembers, isMissingRecord, joinStudio, listStudios, studioDetails, studioWriters, StudioError } from "./studioSpaces";

export function studioUser(identity: { did: string; handle: string }, env: AtprotoAuthEnv) {
  return {
    username: identity.handle, displayName: identity.handle, role: identity.did === (env.ATPROTO_STUDIO_ADMIN_DID ?? env.ATPROTO_ADMIN_DID) ? "admin" : "student",
    sectionId: null, sectionName: null, className: "", studio: true, did: identity.did,
  };
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function studioRoute(request: Request, env: AtprotoAuthEnv, parts: string[], sketchId?: string): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method;
  try {
    if (method !== "GET" && request.headers.get("Origin") !== url.origin) return json({ error: "Forbidden" }, 403);
    if (!sketchId && parts.join("/") === "session" && method === "GET") {
      const identity = await studioIdentity(request, env);
      return identity ? json({ user: studioUser(identity, env) }) : json({ error: "Sign in with AT Protocol" }, 401);
    }
    const actor = await restoreStudioSession(request, env);
    if (!actor) return json({ error: "Sign in with AT Protocol" }, 401);
    if (sketchId) {
      const result = await handleStudioSketch(request, actor, sketchId, parts);
      return result instanceof Response ? result : json(result);
    }
    const action = parts.join("/");
    const input = method === "GET" ? {} : await request.json<Record<string, unknown>>();
    if (!action && method === "GET") return json({ spaces: await listStudios(actor) });
    if (!action && method === "POST") return json(await createStudio(actor, input.title, typeof input.key === "string" ? asStringFormat(input.key, "record-key") : undefined), 201);
    if (action === "import" && method === "GET") return json(await legacySketches(env.DB, actor.did));
    if (action === "import" && method === "POST") return json(await importLegacySketch(env.DB, actor, input));
    if (action === "sketches" && method === "POST") return json(await createStudioSketch(actor, input), 201);
    const ref = asStudioRef(url.searchParams.get("space") ?? input.space);
    if (action === "join" && method === "POST") return json(await joinStudio(actor, ref));
    if (action === "info" && method === "GET") return json(await studioDetails(actor, ref));
    if (action === "groups") return json(await studioGroups(actor, ref, method, input));
    if (action === "members") return json(await handleStudioMembers(actor, ref, method, input, url.searchParams.get("cursor")));
    if (action === "writers" && method === "GET") return json(await studioWriters(actor, ref, url.searchParams.get("cursor")));
    if (action === "sketches" && method === "GET") {
      const repo = asStringFormat(url.searchParams.get("repo") ?? actor.did, "did");
      return json(await listStudioSketches(actor, ref, repo, url.searchParams.get("cursor")));
    }
    return json({ error: "Not found" }, 404);
  } catch (error) {
    if (error instanceof StudioError) return json({ error: error.message }, error.status);
    if (isMissingRecord(error)) return json({ error: "Record not found" }, 404);
    const status = error instanceof SpaceRequestError ? error.status : Number(error && typeof error === "object" && "status" in error ? error.status : 0);
    if (status === 401 || status === 403) return json({ error: "Your AT Protocol account needs access to this Space" }, 403);
    if (status === 429) return json({ error: "Your PDS is rate-limiting requests. Try again shortly." }, 429);
    if (error instanceof SyntaxError || error instanceof TypeError) return json({ error: "Invalid Spaces request" }, 400);
    return json({ error: "Could not complete the Spaces request. Check that your PDS supports Spaces and try again." }, 502);
  }
}
