import site from "../site.config.json" with { type: "json" };
import { JoseKey } from "@atproto/jwk-jose";
import { AtprotoDohHandleResolver, OAuthClient, buildAtprotoLoopbackClientMetadata, type AtprotoDid, type Fetch, type InternalStateData, type Jwk, type OAuthClientMetadataInput, type OAuthSession, type Session, type SessionStore } from "@atproto/oauth-client";

import { ensureMembershipSpace, hasWorkspaceGrant, membershipManagementScope, membershipScope, membershipSpace, verifyMembership, workspaceBlobScope, workspaceScope } from "./atprotoSpaces";
import { ScopePermissions } from "@atproto/oauth-scopes";
import { fromBase64, importSpacesKey, sealSpacesData, toBase64, unsealSpacesData } from "./spacesCrypto";

const metadataPath = "/api/auth/atproto/client-metadata.json";
const jwksPath = "/api/auth/atproto/jwks.json";
const callbackPath = "/api/auth/atproto/callback";
const stateTtl = 600;
const identityScope = "atproto";
const blueskyEntryway = "https://bsky.social";
const flowHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export interface AtprotoAuthEnv {
  DB: D1Database;
  ATPROTO_ORIGIN?: string;
  ATPROTO_PRIVATE_JWK?: string;
  ATPROTO_ADMIN_DID?: string;
  ATPROTO_APPROVED_DIDS?: string;
  ATPROTO_MEMBERSHIP_DID?: string;
  ATPROTO_MEMBERSHIP_REQUIRED?: string;
  ATPROTO_STORAGE_KEY?: string;
}

export function approvedAtprotoDids(env: AtprotoAuthEnv): string[] {
  return (env.ATPROTO_APPROVED_DIDS ?? "").split(/[,\s]+/).filter(Boolean);
}

export function isApprovedAtprotoDid(env: AtprotoAuthEnv, did: string): boolean {
  return did === env.ATPROTO_ADMIN_DID || approvedAtprotoDids(env).includes(did);
}

export function requiredMembershipSpace(env: AtprotoAuthEnv) {
  return env.ATPROTO_MEMBERSHIP_REQUIRED === "false" ? null : membershipSpace(env.ATPROTO_MEMBERSHIP_DID);
}

type StoredState = Omit<InternalStateData, "dpopKey"> & { dpopJwk: Jwk };
type LoginIdentity = { did: AtprotoDid; handle: string };
type LoginState = { identity: LoginIdentity | null; destination: string; workspace?: boolean };
type StoredSession = Omit<Session, "dpopKey"> & { dpopJwk: Jwk };
type WorkspaceGrant = { session: OAuthSession; origin: string; sealed: string };
type Login = LoginIdentity & { membership: string | null; workspace: WorkspaceGrant | null };

function loginScopes(env: AtprotoAuthEnv, workspace: boolean) {
  const authority = workspace ? env.ATPROTO_MEMBERSHIP_DID : requiredMembershipSpace(env)?.spaceDid;
  const scopes = [identityScope, membershipScope(authority)];
  if (workspace) {
    scopes.push(workspaceScope(), workspaceBlobScope);
    if (env.ATPROTO_MEMBERSHIP_DID && env.ATPROTO_MEMBERSHIP_DID === env.ATPROTO_ADMIN_DID) {
      scopes.push(membershipManagementScope());
    }
  }
  return scopes.filter(Boolean).join(" ");
}

function workspaceEnabled(env: AtprotoAuthEnv): boolean {
  return Boolean(env.ATPROTO_STORAGE_KEY && env.ATPROTO_ADMIN_DID);
}

function workspaceSessionLabel(origin: string, did: string) {
  return `shadertown-oauth-session:${origin}:${did}`;
}

async function encodeSession(env: AtprotoAuthEnv, origin: string, did: string, session: Session): Promise<string> {
  const { dpopKey, ...data } = session;
  if (!dpopKey.privateJwk || !env.ATPROTO_STORAGE_KEY) throw new Error("Missing OAuth proof key or Spaces storage key");
  const payload: StoredSession = { ...data, dpopJwk: dpopKey.privateJwk };
  const key = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
  return toBase64(new Uint8Array(await sealSpacesData(key, workspaceSessionLabel(origin, did), JSON.stringify(payload))));
}

function safeDestination(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048 || !/^\/(?![\\/])/.test(value) || /[\\\u0000-\u001f\u007f]/.test(value)) return "/browse";
  const url = new URL(value, `https://${site.slug}.invalid`);
  return url.pathname.startsWith("//") || url.pathname === "/login" || url.pathname === "/login/" || url.pathname.startsWith("/api/")
    ? "/browse"
    : `${url.pathname}${url.search}${url.hash}`;
}

function flowCookie(state: string, token: string, origin: string, maxAge: number): string {
  const secure = origin.startsWith("https:") ? "; Secure" : "";
  return `${site.slug}_atproto_${state}=${token}; Path=${callbackPath}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

function readFlowCookie(request: Request, state: string): string | undefined {
  const name = `${site.slug}_atproto_${state}=`;
  return request.headers.get("Cookie")?.split(/;\s*/).find(cookie => cookie.startsWith(name))?.slice(name.length);
}

async function clientConfig(url: URL, env: AtprotoAuthEnv) {
  const scope = loginScopes(env, workspaceEnabled(env));
  if (url.protocol === "http:" && url.hostname === "127.0.0.1") {
    const redirect = `http://127.0.0.1${url.port ? `:${url.port}` : ""}${callbackPath}` as const;
    return { origin: url.origin, metadata: buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [redirect] }) };
  }
  if (url.protocol !== "https:" || url.port || env.ATPROTO_ORIGIN !== url.origin || !env.ATPROTO_PRIVATE_JWK) return null;
  const origin = `https://${url.hostname}` as const;
  const key = await JoseKey.fromJWK(env.ATPROTO_PRIVATE_JWK);
  if (!key.isPrivate || !key.kid || !key.algorithms.includes("ES256")) throw new Error("Invalid atproto OAuth client key");
  const metadata: OAuthClientMetadataInput = {
    client_id: `${origin}${metadataPath}`,
    client_name: site.title,
    client_uri: origin,
    redirect_uris: [`${origin}${callbackPath}`],
    response_types: ["code"],
    grant_types: workspaceEnabled(env) ? ["authorization_code", "refresh_token"] : ["authorization_code"],
    scope,
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${origin}${jwksPath}`,
  };
  return { origin, metadata, key };
}

const oauthFetch: typeof globalThis.fetch & Fetch = async (input, init) => {
  const noRedirect = init?.redirect === "error";
  const request = new Request(input, noRedirect ? { ...init, redirect: "manual" } : init);
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid atproto endpoint");
  const rejectRedirect = noRedirect || request.method !== "GET" || request.headers.has("Authorization");
  const response = await fetch(request, {
    redirect: rejectRedirect ? "manual" : request.redirect,
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
  });
  if (rejectRedirect && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    throw new Error("Unexpected atproto endpoint redirect");
  }
  if (!response.body) return response;
  const limit = url.pathname === "/xrpc/com.atproto.space.getBlob" ? 16 * 1024 * 1024 : 256 * 1024;
  let size = 0;
  const boundedBody = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > limit) throw new Error("Atproto response exceeds size limit");
      controller.enqueue(chunk);
    },
  }));
  return new Response(boundedBody, response);
};

type ClientConfig = NonNullable<Awaited<ReturnType<typeof clientConfig>>>;

function makeClient(
  config: ClientConfig,
  db: D1Database,
  sessionStore: SessionStore,
  browserToken = "",
  onState?: (state: string) => void,
) {
  const { metadata, origin } = config;
  return new OAuthClient({
    clientMetadata: metadata,
    keyset: config.key ? [config.key] : undefined,
    responseMode: "query",
    fetch: oauthFetch,
    handleResolver: new AtprotoDohHandleResolver({ dohEndpoint: "https://cloudflare-dns.com/dns-query", fetch: oauthFetch }),
    runtimeImplementation: {
      createKey: (algs) => JoseKey.generate(algs),
      getRandomValues: (length) => crypto.getRandomValues(new Uint8Array(length)),
      digest: async (bytes, algorithm) => new Uint8Array(await crypto.subtle.digest(algorithm.name.replace("sha", "SHA-"), bytes)),
    },
    stateStore: {
      async set(state, { dpopKey, ...data }) {
        if (!dpopKey.privateJwk) throw new Error("Missing OAuth proof key");
        const payload: StoredState = { ...data, dpopJwk: dpopKey.privateJwk };
        const now = Date.now();
        await db.batch([
          db.prepare("DELETE FROM atproto_oauth_states WHERE expires_at <= ?").bind(now),
          db.prepare("INSERT INTO atproto_oauth_states (state, origin, browser_token, payload, expires_at) VALUES (?, ?, ?, ?, ?)")
            .bind(state, origin, browserToken, JSON.stringify(payload), now + stateTtl * 1000),
        ]);
        onState?.(state);
      },
      async get(state) {
        const row = await db.prepare("DELETE FROM atproto_oauth_states WHERE state = ? AND origin = ? AND browser_token = ? AND expires_at > ? RETURNING payload")
          .bind(state, origin, browserToken, Date.now()).first<{ payload: string }>();
        if (!row) return undefined;
        const { dpopJwk, ...data } = JSON.parse(row.payload) as StoredState;
        return { ...data, dpopKey: await JoseKey.fromJWK(dpopJwk) };
      },
      async del() {},
    },
    sessionStore,
  });
}

export async function atprotoOAuthMetadata(request: Request, env: AtprotoAuthEnv, keys: boolean): Promise<Response> {
  const config = await clientConfig(new URL(request.url), env);
  if (!config?.key) return new Response(null, { status: 404 });
  return Response.json(keys ? { keys: [config.key.publicJwk] } : config.metadata, { headers: { "Cache-Control": "public, max-age=300" } });
}

export async function startAtprotoLogin(request: Request, env: AtprotoAuthEnv): Promise<Response> {
  let state = "";
  try {
    const config = await clientConfig(new URL(request.url), env);
    if (!config) return Response.json({ error: "Atproto sign-in is unavailable" }, { status: 503, headers: flowHeaders });
    const body = await request.json<{ handle?: unknown; provider?: unknown; destination?: unknown }>();
    const bluesky = body?.provider === "bluesky";
    const handle = typeof body?.handle === "string" ? body.handle.trim().replace(/^@/, "").toLowerCase() : "";
    if (!bluesky && (handle.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(handle))) {
      return Response.json({ error: "Enter an atproto handle" }, { status: 400, headers: flowHeaders });
    }
    const browserToken = crypto.randomUUID();
    const client = makeClient(config, env.DB, memorySessionStore(), browserToken, (value) => { state = value; });
    const resolved = bluesky ? null : await client.identityResolver.resolve(handle);
    const identity = resolved ? { did: resolved.did, handle } : null;
    const workspace = workspaceEnabled(env) && identity?.did === env.ATPROTO_ADMIN_DID;
    const appState: LoginState = { identity, workspace, destination: safeDestination(body.destination) };
    const authorization = await client.authorize(identity?.did ?? blueskyEntryway, {
      scope: loginScopes(env, workspace),
      state: JSON.stringify(appState),
    });
    if (authorization.protocol !== "https:" || authorization.username || authorization.password) throw new Error("Invalid authorization endpoint");
    return Response.json({ url: authorization.href }, {
      headers: { ...flowHeaders, "Set-Cookie": flowCookie(state, browserToken, config.origin, stateTtl) },
    });
  } catch {
    if (state) await env.DB.prepare("DELETE FROM atproto_oauth_states WHERE state = ?").bind(state).run();
    return Response.json({ error: "Could not start atproto sign-in. Check your handle and try again." }, { status: 400, headers: flowHeaders });
  }
}

export async function finishAtprotoLogin(request: Request, env: AtprotoAuthEnv, createSession: (login: Login) => Promise<string>): Promise<Response> {
  const headers = new Headers(flowHeaders);
  try {
    const config = await clientConfig(new URL(request.url), env);
    const params = new URL(request.url).searchParams;
    const state = params.get("state") ?? "";
    if (!config || !/^[\w-]{22}$/.test(state)) throw new Error("Invalid OAuth state");
    const browserToken = readFlowCookie(request, state);
    if (!browserToken) throw new Error("Missing OAuth cookie");
    headers.append("Set-Cookie", flowCookie(state, "", config.origin, 0));
    const store = memorySessionStore();
    const client = makeClient(config, env.DB, store, browserToken);
    const { session, state: appState } = await client.callback(params);
    const login = JSON.parse(appState ?? "null") as LoginState | null;
    if (!login || (login.identity !== null && session.did !== login.identity.did)) throw new Error("Atproto identity mismatch");
    const membership = login.workspace ? membershipSpace(env.ATPROTO_MEMBERSHIP_DID) : requiredMembershipSpace(env);
    let workspace: WorkspaceGrant | null = null;
    if (login.workspace && workspaceEnabled(env) && session.did === env.ATPROTO_ADMIN_DID) {
      const grant = await store.get(session.did);
      const permissions = new ScopePermissions(grant?.tokenSet.scope);
      if (!grant?.tokenSet.refresh_token || !hasWorkspaceGrant(permissions, session.did)) {
        throw new Error("Shadertown workspace permissions were not granted");
      }
      if (membership?.spaceDid === session.did) {
        if (!permissions.allowsSpace(membership, { manage: "create" })
          || !permissions.allowsSpace(membership, { manage: "update" })) {
          throw new Error("Shadertown sign-in Space management permissions were not granted");
        }
        await ensureMembershipSpace(session);
      }
      const sealed = await encodeSession(env, config.origin, session.did, grant);
      workspace = { session, origin: config.origin, sealed };
    }
    if (membership) {
      await verifyMembership(session, membership, oauthFetch);
    } else if (!isApprovedAtprotoDid(env, session.did)) {
      throw new Error("AT Protocol account is not approved");
    }
    const identity = login.identity ?? await client.identityResolver.resolve(session.did);
    const handle = identity.handle === "handle.invalid" ? identity.did : identity.handle;
    headers.append("Set-Cookie", await createSession({ did: identity.did, handle, membership: membership?.toString() ?? null, workspace }));
    headers.set("Location", login.destination);
  } catch {
    headers.set("Location", "/login?atproto=failed");
  }
  return new Response(null, { status: 303, headers });
}

function memorySessionStore(): SessionStore {
  const sessions = new Map<string, Session>();
  return {
    async get(did) { return sessions.get(did); },
    async set(did, session) { sessions.set(did, session); },
    async del(did) { sessions.delete(did); },
  };
}

export async function restoreWorkspaceSession(origin: string, env: AtprotoAuthEnv): Promise<OAuthSession> {
  const did = env.ATPROTO_ADMIN_DID;
  if (!did || !env.ATPROTO_STORAGE_KEY) throw new Error("AT Protocol Workspace is not configured");
  const config = await clientConfig(new URL(origin), env);
  if (!config) throw new Error("AT Protocol OAuth origin is not configured");
  const key = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
  let previous: string | undefined;
  const store: SessionStore = {
    async get(subject) {
      if (subject !== did) return undefined;
      const row = await env.DB.prepare("SELECT payload FROM atproto_workspace_session WHERE origin = ? AND did = ?")
        .bind(origin, did).first<{ payload: string }>();
      if (!row) return undefined;
      previous = row.payload;
      const plaintext = await unsealSpacesData(key, workspaceSessionLabel(origin, did), fromBase64(row.payload).buffer);
      const { dpopJwk, ...data } = JSON.parse(plaintext) as StoredSession;
      return { ...data, dpopKey: await JoseKey.fromJWK(dpopJwk) };
    },
    async set(subject, session) {
      if (subject !== did || !previous) throw new Error("Workspace OAuth session changed");
      const payload = await encodeSession(env, origin, did, session);
      const result = await env.DB.prepare("UPDATE atproto_workspace_session SET payload = ? WHERE origin = ? AND did = ? AND payload = ?")
        .bind(payload, origin, did, previous).run();
      if (!result.meta.changes) throw new Error("Workspace OAuth session changed");
      previous = payload;
    },
    async del(subject) {
      if (subject !== did || !previous) return;
      await env.DB.prepare("DELETE FROM atproto_workspace_session WHERE origin = ? AND did = ? AND payload = ?")
        .bind(origin, did, previous).run();
    },
  };
  return makeClient(config, env.DB, store).restore(did);
}
