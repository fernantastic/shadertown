import { ScopePermissions } from "@atproto/oauth-scopes";
import { asStringFormat } from "@atproto/lex-schema";
import { restoreStudioGrant, type studioIdentity, workspaceOrigin, type AtprotoAuthEnv } from "./atprotoAuth";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioRef, studioSketch, studioType } from "./studioSchema";

function reply(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
}

type Grant = NonNullable<Awaited<ReturnType<typeof studioIdentity>>>;

function grantOrigins(env: AtprotoAuthEnv, origin: string) {
  return JSON.stringify([origin, ...(env.ATPROTO_ORIGIN_ALIASES?.split(",") ?? [])]);
}

async function discover(env: AtprotoAuthEnv, origin: string, previous: string, page: string) {
  const grant = await env.DB.prepare(`SELECT token_hash AS hash, origin, did, handle FROM atproto_studio_sessions
    WHERE did ${page ? "=" : ">"} ? AND expires_at>unixepoch()+16 AND origin IN (SELECT value FROM json_each(?))
    ORDER BY did, expires_at DESC LIMIT 1`).bind(previous, grantOrigins(env, origin)).first<Grant>();
  if (!grant) return reply(page ? { did: previous } : {});
  try {
    const actor = await restoreStudioGrant(grant, env);
    if (!actor) return reply({ did: grant.did });
    const result = await spaceRequest<{ spaces: { space: string }[]; cursor?: string }>(actor.session, "com.atproto.space.listSpaces", {
      params: { spaceDid: grant.did, spaceType: studioType, limit: "8", ...(page ? { cursor: page } : {}) },
    });
    const added: string[] = [];
    for (const { space } of result.spaces) {
      const ref = studioRef(space);
      if (ref.spaceDid !== grant.did) continue;
      const { policy } = await spaceRequest<{ policy?: { $type: string; publicRead?: boolean; publicWrite?: boolean } }>(
        actor.session, "com.atproto.space.getSpace", { params: { space } });
      if (policy?.$type !== "com.atproto.memberspace.policy" || policy.publicRead || policy.publicWrite) continue;
      const stored = await env.DB.prepare("INSERT OR IGNORE INTO studio_stream_spaces(origin, space, owner) VALUES (?,?,?)")
        .bind(origin, space, grant.did).run();
      if (stored.meta.changes) added.push(space);
    }
    return reply({ did: grant.did, page: result.cursor, added });
  } catch {
    return reply({ did: grant.did, unavailable: true });
  }
}

async function authorize(env: AtprotoAuthEnv, origin: string, space: string, excluded: string[]) {
  const ref = studioRef(space);
  const managed = env.DB.prepare("SELECT owner FROM studio_stream_spaces WHERE origin=? AND space=? AND owner=?")
    .bind(origin, space, ref.spaceDid);
  if (!await managed.first()) return reply({ error: "SpaceNotManaged" });
  const { results } = await env.DB.prepare(`SELECT token_hash AS hash, origin, did, handle FROM atproto_studio_sessions
    WHERE did=? AND expires_at > unixepoch()+15 AND origin IN (SELECT value FROM json_each(?))
    AND token_hash NOT IN (SELECT value FROM json_each(?)) ORDER BY expires_at DESC LIMIT 9`)
    .bind(ref.spaceDid, grantOrigins(env, origin), JSON.stringify(excluded))
    .all<Grant>();
  let error = "NoEligibleGrant";
  for (const grant of results) {
    if (workspaceOrigin(env, grant.origin) !== origin) continue;
    const actor = await restoreStudioGrant(grant, env);
    if (!actor) continue;
    const allows = async () => new ScopePermissions((await actor.session.getTokenInfo()).scope).allowsSpace(ref, { action: "read" });
    if (!await allows()) { error = "InsufficientScope"; continue; }
    try {
      const { token } = await spaceRequest<{ token: string }>(actor.session, "com.atproto.space.getDelegationToken", { params: { space } });
      const attestation = await actor.clientAttestationProvider?.(ref.spaceDid + "#atproto_pds");
      if (!await allows()) continue;
      const lease = crypto.randomUUID();
      const sealed = actor.grantPayload();
      if (!sealed) continue;
      const [, held] = await env.DB.batch([
        env.DB.prepare("DELETE FROM studio_stream_proofs WHERE expires<=unixepoch()"),
        env.DB.prepare(`INSERT INTO studio_stream_proofs SELECT ?, s.token_hash, m.origin, m.space, unixepoch()+15
          FROM atproto_studio_sessions s JOIN studio_stream_spaces m ON m.owner=s.did
          WHERE m.origin=? AND m.space=? AND s.token_hash=? AND s.payload=? AND s.expires_at>unixepoch()+16`)
          .bind(lease, origin, space, grant.hash, sealed),
      ]);
      if (!held.meta.changes) continue;
      return reply({ delegationToken: token, grantID: grant.hash, clientAttestation: attestation, lease });
    } catch (cause) {
      if (!(cause instanceof SpaceRequestError) || cause.code !== "InsufficientScope") throw cause;
      error = "InsufficientScope";
    }
  }
  return reply({ error });
}

type Event = {
  cursor: number; kind: string; did: string; space: string;
  commit?: { collection: string; rkey: string; operation: string; record?: Record<string, unknown> };
  account?: { active: boolean; did: string; status?: string };
  scope?: { operation: string };
};

function fold(db: D1Database, origin: string, event: Event) {
  const { space, did, commit, scope, account } = event;
  if (space) studioRef(space);
  if (event.kind !== "scope" || scope?.operation !== "spaceDeleted") asStringFormat(did, "did");
  if (event.kind === "scope" && scope?.operation === "spaceDeleted" && space) {
    return [db.prepare("DELETE FROM studio_stream_spaces WHERE origin=? AND space=?").bind(origin, space)];
  }
  if (space && (event.kind === "sync" || event.kind === "scope" && scope?.operation === "repoRemoved")) {
    return [db.prepare("DELETE FROM studio_stream_sketches WHERE origin=? AND space=? AND did=?").bind(origin, space, did)];
  }
  if (event.kind === "account" && !space && account?.did === did && typeof account.active === "boolean") {
    const statements = [db.prepare(`INSERT INTO studio_stream_account VALUES (?, ?, ?)
      ON CONFLICT(origin,did) DO UPDATE SET active=excluded.active`).bind(origin, did, Number(account.active))];
    if (!account.active && account.status === "deleted") statements.push(db.prepare("DELETE FROM studio_stream_sketches WHERE origin=? AND did=?").bind(origin, did));
    return statements;
  }
  if (event.kind === "identity") return [];
  if (event.kind !== "commit" || !space || commit?.collection !== studioSketch || !["create", "update", "delete"].includes(commit.operation)) throw new Error("Invalid stream event");
  const key = asStringFormat(commit.rkey, "record-key");
  const record = commit.record;
  if (commit.operation === "delete" || record?.$type !== studioSketch || record.deleted || typeof record.title !== "string"
    || typeof record.head !== "string" || typeof record.updatedAt !== "string" || typeof record.createdAt !== "string"
    || record.savedAt !== undefined && typeof record.savedAt !== "string") {
    return [db.prepare("DELETE FROM studio_stream_sketches WHERE origin=? AND space=? AND did=? AND rkey=?").bind(origin, space, did, key)];
  }
  return [db.prepare(`INSERT INTO studio_stream_sketches SELECT ?,?,?,?,? WHERE EXISTS
    (SELECT 1 FROM studio_stream_spaces WHERE origin=? AND space=?)
    ON CONFLICT(origin,space,did,rkey) DO UPDATE SET record=excluded.record`).bind(origin, space, did, key, JSON.stringify(record), origin, space)];
}

export async function studioJetstream(request: Request, env: AtprotoAuthEnv, action: string) {
  const origin = env.ATPROTO_ORIGIN;
  if (!origin || new URL(request.url).origin !== origin || !env.JETSTREAM_BRIDGE_TOKEN || request.method !== "POST") return reply(null, 403);
  const digest = (s: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [expected, supplied] = await Promise.all([digest("Bearer " + env.JETSTREAM_BRIDGE_TOKEN), digest(request.headers.get("authorization") ?? "")]);
  const subtle = crypto.subtle;
  if (!("timingSafeEqual" in subtle) || typeof subtle.timingSafeEqual !== "function" || !subtle.timingSafeEqual(expected, supplied)) return reply(null, 403);
  const db = env.DB;
  try {
    const body = await request.json<{ did: string; page: string; lease: string; space: string; excluded: string[]; archive: string; after: number; events: Event[]; ready: string[] }>();
    if (action === "discover") return await discover(env, origin, body.did ?? "", body.page ?? "");
    if (action === "catalogue") {
      const { results } = await db.prepare("SELECT space FROM studio_stream_spaces WHERE origin=? ORDER BY space").bind(origin).all<{ space: string }>();
      return reply(results.map(row => row.space));
    }
    if (action === "release") {
      await db.prepare("DELETE FROM studio_stream_proofs WHERE origin=? AND id=?").bind(origin, body.lease).run();
      return reply({});
    }
    if (action === "authorize") return await authorize(env, origin, body.space, body.excluded ?? []);
    if (!body.archive || typeof body.archive !== "string") return reply(null, 400);
    if (action === "checkpoint") {
      await db.prepare("INSERT OR IGNORE INTO studio_stream_checkpoint(origin, archive) VALUES (?,?)").bind(origin, body.archive).run();
      const checkpoint = await db.prepare("SELECT cursor FROM studio_stream_checkpoint WHERE origin=? AND archive=?").bind(origin, body.archive).first();
      return checkpoint ? reply({ ...checkpoint, collection: studioSketch, spaceType: studioType }) : reply(null, 409);
    }
    if (action === "ready") {
      await db.prepare(`UPDATE studio_stream_spaces SET ready_until=CASE WHEN space IN (SELECT value FROM json_each(?)) THEN unixepoch()+45 ELSE 0 END
        WHERE origin=? AND EXISTS (SELECT 1 FROM studio_stream_checkpoint WHERE origin=? AND archive=?)`)
        .bind(JSON.stringify(body.ready), origin, origin, body.archive).run();
      return reply({});
    }
    if (action !== "events" || !Array.isArray(body.events) || !body.events.length || body.events.length > 32) return reply(null, 400);
    let cursor = body.after;
    const statements: D1PreparedStatement[] = [];
    for (const event of body.events) {
      if (!Number.isSafeInteger(event.cursor) || event.cursor <= cursor) return reply(null, 400);
      statements.push(...fold(db, origin, event));
      cursor = event.cursor;
    }
    statements.unshift(db.prepare(`INSERT INTO studio_stream_checkpoint(origin, archive, cursor)
      VALUES (?, ?, CASE WHEN EXISTS (SELECT 1 FROM studio_stream_checkpoint WHERE origin=? AND archive=? AND cursor=?) THEN ? ELSE NULL END)
      ON CONFLICT(origin) DO UPDATE SET cursor=excluded.cursor`)
      .bind(origin, body.archive, origin, body.archive, body.after, cursor));
    await db.batch(statements);
    return reply({});
  } catch {
    return reply({ error: "Unavailable" }, 503);
  }
}
