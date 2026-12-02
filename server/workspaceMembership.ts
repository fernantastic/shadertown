import { restoreWorkspaceSession, workspaceOrigin, type AtprotoAuthEnv } from "./atprotoAuth";
import { membershipSpace, spaceRequest } from "./atprotoSpaces";

function respond(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function manageWorkspaceMembers(request: Request, env: AtprotoAuthEnv, url: URL) {
  const space = membershipSpace(env.ATPROTO_MEMBERSHIP_DID);
  if (!space || space.spaceDid !== env.ATPROTO_ADMIN_DID) {
    return respond({ error: "Manage invitations with the sign-in Space authority" }, 409);
  }
  if (!["GET", "PUT", "DELETE"].includes(request.method)) return respond({ error: "Method not allowed" }, 405);
  let did: string | null = null;
  if (request.method !== "GET") {
    if (request.headers.get("Origin") !== url.origin) return respond({ error: "Forbidden" }, 403);
    const body = await request.json<{ did?: unknown }>();
    if (typeof body.did !== "string" || !/^did:(?:plc|web):[a-zA-Z0-9._:%-]+$/.test(body.did) || body.did.length > 2048) {
      return respond({ error: "Enter an AT Protocol account DID" }, 400);
    }
    did = body.did;
    if (did === space.spaceDid) return respond({ error: "The Space authority already has access" }, 400);
  }

  const origin = workspaceOrigin(env, url.origin);
  const lease = crypto.randomUUID();
  const active = await env.DB.prepare(`UPDATE atproto_workspace_sync SET lease = ?, lease_until = unixepoch() + 120
    WHERE id = 1 AND origin = ? AND lease_until <= unixepoch() RETURNING id`).bind(lease, origin).first();
  if (!active) return respond({ error: "Workspace is unavailable or syncing. Try again shortly." }, 409);
  try {
    const session = await restoreWorkspaceSession(origin, env);
    const target = space.toString();
    if (request.method === "GET") {
      const cursor = url.searchParams.get("cursor");
      const members = await spaceRequest(session, "com.atproto.memberspace.listMembers", {
        params: { space: target, limit: "100", ...(cursor ? { cursor } : {}) },
      });
      return respond(members);
    }
    if (request.method === "PUT") {
      await spaceRequest(session, "com.atproto.memberspace.putMembers", {
        json: { space: target, members: [{ did, read: true, write: false }] },
      });
    } else {
      await spaceRequest(session, "com.atproto.memberspace.removeMembers", { json: { space: target, dids: [did] } });
      await env.DB.prepare("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE atproto_did = ?)")
        .bind(did).run();
    }
    return respond({ ok: true });
  } finally {
    await env.DB.prepare("UPDATE atproto_workspace_sync SET lease = NULL, lease_until = 0 WHERE id = 1 AND lease = ?")
      .bind(lease).run();
  }
}
