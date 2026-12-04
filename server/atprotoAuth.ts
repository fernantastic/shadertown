import { SimpleStoreMemory } from "@atproto-labs/simple-store-memory";
import { clientAttestationProviderForOAuthClient, type SpaceClient } from "@atproto/lex-space";
import site from "../site.config.json" with { type: "json" };
import { JoseKey } from "@atproto/jwk-jose";
import { AtprotoDohHandleResolver, AuthMethodUnsatisfiableError, OAuthClient, OAuthSession, buildAtprotoLoopbackClientMetadata, type AtprotoDid, type Fetch, type InternalStateData, type Jwk, type OAuthClientMetadataInput, type OAuthServerAgent, type Session, type SessionStore, type RuntimeLock, type TokenSet } from "@atproto/oauth-client";

import { ensureMembershipSpace, hasWorkspaceGrant, membershipManagementScope, membershipScope, membershipSpace, verifyMembership, workspaceBlobScope, workspaceScope } from "./atprotoSpaces";
import { ScopePermissions } from "@atproto/oauth-scopes";
import { nativeGrantIncludesStudio, studioSchema, studioScopes } from "./studioSchema";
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
  ATPROTO_ORIGIN_ALIASES?: string;
  ATPROTO_PRIVATE_JWK?: string;
  ATPROTO_ADMIN_DID?: string;
  ATPROTO_STUDIO_ADMIN_DID?: string;
  ATPROTO_MEMBERSHIP_DID?: string;
  ATPROTO_MEMBERSHIP_REQUIRED?: string;
  ATPROTO_STORAGE_KEY?: string;
  JETSTREAM_BRIDGE_TOKEN?: string;
}

export function isLegacyAdministrator(env: AtprotoAuthEnv, did: string): boolean {
  return did === env.ATPROTO_ADMIN_DID;
}

export function requiredMembershipSpace(env: AtprotoAuthEnv) {
  return env.ATPROTO_MEMBERSHIP_REQUIRED === "false" ? null : membershipSpace(env.ATPROTO_MEMBERSHIP_DID);
}

type StoredState = Omit<InternalStateData, "dpopKey"> & { dpopJwk: Jwk };
type LoginIdentity = { did: AtprotoDid; handle: string };
type LoginState = { identity: LoginIdentity | null; destination: string; workspace?: boolean; studio?: boolean };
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

export function workspaceOrigin(env: AtprotoAuthEnv, origin: string): string {
  if (env.ATPROTO_ORIGIN && env.ATPROTO_ORIGIN_ALIASES?.split(",").includes(origin)) return env.ATPROTO_ORIGIN;
  return origin;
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
  const scope = [...new Set([...loginScopes(env, workspaceEnabled(env)).split(" "), ...(env.ATPROTO_STORAGE_KEY ? studioScopes() : [])])].join(" ");
  if (url.protocol === "http:" && url.hostname === "127.0.0.1") {
    const redirect = `http://127.0.0.1${url.port ? `:${url.port}` : ""}${callbackPath}` as const;
    return { origin: url.origin, metadata: buildAtprotoLoopbackClientMetadata({ scope, redirect_uris: [redirect] }) };
  }
  if (url.protocol !== "https:" || url.port || env.ATPROTO_ORIGIN !== workspaceOrigin(env, url.origin) || !env.ATPROTO_PRIVATE_JWK) return null;
  const origin = `https://${url.hostname}` as const;
  const key = await JoseKey.fromJWK(env.ATPROTO_PRIVATE_JWK);
  if (!key.isPrivate || !key.kid || !key.algorithms.includes("ES256")) throw new Error("Invalid atproto OAuth client key");
  const metadata: OAuthClientMetadataInput = {
    client_id: `${origin}${metadataPath}`,
    client_name: site.title,
    client_uri: origin,
    redirect_uris: [`${origin}${callbackPath}`],
    response_types: ["code"],
    grant_types: env.ATPROTO_STORAGE_KEY ? ["authorization_code", "refresh_token"] : ["authorization_code"],
    scope,
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${origin}${jwksPath}`,
  };
  return { origin, metadata, key };
}

export const oauthFetch: typeof globalThis.fetch & Fetch = async (input, init) => {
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

const authorizationServerMetadataCache = new SimpleStoreMemory<string, OAuthSession["serverMetadata"]>({
  max: 32,
  ttl: 60_000,
});

function usableStudioToken(token: TokenSet) {
  return token.expires_at !== undefined && Date.parse(token.expires_at) > Date.now() + 40_000;
}

class StudioOAuthSession extends OAuthSession {
  constructor(
    server: OAuthServerAgent,
    did: AtprotoDid,
    getter: ConstructorParameters<typeof OAuthSession>[2],
    fetch: Fetch,
    private access: TokenSet | undefined,
  ) {
    super(server, did, getter, fetch);
  }

  protected override async getTokenSet(refresh: boolean | "auto") {
    if (refresh !== true && this.access && usableStudioToken(this.access)) return this.access;
    this.access = undefined;
    return super.getTokenSet(refresh);
  }
}

class StudioOAuthClient extends OAuthClient {
  async restoreStudio(did: AtprotoDid, store: SessionStore) {
    const stored = await store.get(did);
    if (!stored || stored.tokenSet.sub !== did || !usableStudioToken(stored.tokenSet)) return this.restore(did);
    const { tokenSet, authMethod, dpopKey } = stored;
    try {
      const server = await this.serverFactory.fromIssuer(tokenSet.iss, authMethod, dpopKey);
      return new StudioOAuthSession(server, did, this.sessionGetter, this.fetch, tokenSet);
    } catch (error) {
      if (!(error instanceof AuthMethodUnsatisfiableError)) throw error;
      return this.restore(did);
    }
  }
}

function makeClient(
  config: ClientConfig,
  db: D1Database,
  sessionStore: SessionStore,
  browserToken = "",
  onState?: (state: string) => void,
  requestLock?: RuntimeLock,
) {
  const { metadata, origin } = config;
  return new StudioOAuthClient({
    clientMetadata: metadata,
    authorizationServerMetadataCache,
    keyset: config.key ? [config.key] : undefined,
    responseMode: "query",
    fetch: oauthFetch,
    handleResolver: new AtprotoDohHandleResolver({ dohEndpoint: "https://cloudflare-dns.com/dns-query", fetch: oauthFetch }),
    runtimeImplementation: {
      requestLock,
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
    const body = await request.json<{ handle?: unknown; provider?: unknown; destination?: unknown; studio?: unknown }>();
    const studio = body?.studio === true;
    if (studio && !env.ATPROTO_STORAGE_KEY) return Response.json({ error: "Spaces sign-in is unavailable" }, { status: 503, headers: flowHeaders });
    const useProvider = body?.provider === "bluesky" || body?.provider === "default";
    const handle = typeof body?.handle === "string" ? body.handle.trim().replace(/^@/, "").toLowerCase() : "";
    if (!useProvider && (handle.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(handle))) {
      return Response.json({ error: "Enter an atproto handle" }, { status: 400, headers: flowHeaders });
    }
    const browserToken = crypto.randomUUID();
    const client = makeClient(config, env.DB, memorySessionStore(), browserToken, (value) => { state = value; });
    const resolved = useProvider ? null : await client.identityResolver.resolve(handle);
    const identity = resolved ? { did: resolved.did, handle } : null;
    const workspace = !studio && workspaceOrigin(env, config.origin) === config.origin
      && workspaceEnabled(env) && identity?.did === env.ATPROTO_ADMIN_DID;
    const destination = safeDestination(body.destination);
    const appState: LoginState = { identity, workspace, studio, destination };
    const authorization = await client.authorize(identity?.did ?? blueskyEntryway, {
      scope: studio ? [identityScope, ...studioScopes()].join(" ") : loginScopes(env, workspace),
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
  let studio = false;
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
    studio = login.studio === true;
    if (studio) {
      const grant = await store.get(session.did);
      if (!grant?.tokenSet.refresh_token || !nativeGrantIncludesStudio(grant.tokenSet.scope, session.did)) {
        throw new Error("Shadertown Spaces permissions were not granted");
      }
      const identity = login.identity ?? await client.identityResolver.resolve(session.did);
      const handle = identity.handle === "handle.invalid" ? identity.did : identity.handle;
      headers.append("Set-Cookie", await createStudioSession(request, env, config.origin, session.did, handle, grant));
      const secure = config.origin.startsWith("https:") ? "; Secure" : "";
      headers.append("Set-Cookie", `${site.slug}_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`);
      headers.set("Location", login.destination);
      return new Response(null, { status: 303, headers });
    }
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
    } else if (!isLegacyAdministrator(env, session.did)) {
      throw new Error("AT Protocol account is not approved");
    }
    const identity = login.identity ?? await client.identityResolver.resolve(session.did);
    const handle = identity.handle === "handle.invalid" ? identity.did : identity.handle;
    headers.append("Set-Cookie", await createSession({ did: identity.did, handle, membership: membership?.toString() ?? null, workspace }));
    if (hasStudioCookie(request)) headers.append("Set-Cookie", await clearStudioSession(request, env));
    headers.set("Location", login.destination);
  } catch {
    headers.set("Location", studio ? "/login?mode=spaces&atproto=failed" : "/login?atproto=failed");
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

const studioSessionCookie = `${site.slug}_spaces_session`;
const studioSessionTtl = 7 * 86400;

function studioCookie(request: Request, token: string, maxAge: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${studioSessionCookie}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export function hasStudioCookie(request: Request) {
  return /^[a-f0-9]{64}$/.test(readStudioCookie(request) ?? "");
}

function readStudioCookie(request: Request) {
  const key = `${studioSessionCookie}=`;
  return request.headers.get("Cookie")?.split(/;\s*/).find(cookie => cookie.startsWith(key))?.slice(key.length);
}

async function studioTokenHash(token: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function afterStudioProof<T>(write: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 16_000;
  for (;;) {
    try { return await write(); } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("studio proof in flight") || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
  }
}

async function createStudioSession(
  request: Request, env: AtprotoAuthEnv, origin: string, did: AtprotoDid, handle: string, grant: Session,
) {
  if (!env.ATPROTO_STORAGE_KEY || !grant.dpopKey.privateJwk) throw new Error("Spaces session storage is unavailable");
  const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
  const hash = await studioTokenHash(token);
  const key = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
  const { dpopKey, ...data } = grant;
  const payload = JSON.stringify({ ...data, dpopJwk: dpopKey.privateJwk });
  const label = `shadertown-studio-session:${origin}:${hash}:${did}`;
  const sealed = toBase64(new Uint8Array(await sealSpacesData(key, label, payload)));
  const previous = readStudioCookie(request);
  const previousHash = previous ? await studioTokenHash(previous) : "";
  await afterStudioProof(() => env.DB.batch([
    env.DB.prepare("DELETE FROM atproto_studio_sessions WHERE expires_at <= unixepoch() OR token_hash = ?")
      .bind(previousHash),
    env.DB.prepare(`INSERT INTO atproto_studio_sessions (token_hash, origin, did, handle, payload, expires_at)
      VALUES (?, ?, ?, ?, ?, unixepoch() + ?)`).bind(hash, origin, did, handle, sealed, studioSessionTtl),
  ]));
  return studioCookie(request, token, studioSessionTtl);
}

export async function studioIdentity(request: Request, env: AtprotoAuthEnv) {
  const token = readStudioCookie(request);
  if (!token || !hasStudioCookie(request) || !env.ATPROTO_STORAGE_KEY) return null;
  const origin = new URL(request.url).origin;
  const hash = await studioTokenHash(token);
  const row = await env.DB.prepare(`SELECT did, handle FROM atproto_studio_sessions
    WHERE token_hash = ? AND origin = ? AND expires_at > unixepoch()`).bind(hash, origin)
    .first<{ did: AtprotoDid; handle: string }>();
  return row ? { ...row, hash, origin } : null;
}

export async function restoreStudioSession(request: Request, env: AtprotoAuthEnv) {
  const identity = await studioIdentity(request, env);
  return identity && restoreStudioGrant(identity, env);
}

export async function restoreStudioGrant(identity: NonNullable<Awaited<ReturnType<typeof studioIdentity>>>, env: AtprotoAuthEnv) {
  if (!env.ATPROTO_STORAGE_KEY) return null;
  const { did, hash, origin } = identity;
  const config = await clientConfig(new URL(origin), env);
  if (!config) return null;
  const key = await importSpacesKey(env.ATPROTO_STORAGE_KEY);
  const label = `shadertown-studio-session:${origin}:${hash}:${did}`;
  const { DB: db } = env;
  let grantPayload: string | undefined;
  const store: SessionStore = {
    async get(subject) {
      if (subject !== did) return undefined;
      const row = await db.prepare(`SELECT payload FROM atproto_studio_sessions
        WHERE token_hash = ? AND expires_at > unixepoch()`).bind(hash).first<{ payload: string }>();
      if (!row) return undefined;
      grantPayload = row.payload;
      const unsealed = await unsealSpacesData(key, label, fromBase64(row.payload).buffer);
      const { dpopJwk, ...data } = JSON.parse(unsealed) as StoredSession;
      return { ...data, dpopKey: await JoseKey.fromJWK(dpopJwk) };
    },
    async set(subject, session) {
      if (subject !== did || !session.dpopKey.privateJwk) throw new Error("Invalid Spaces session");
      const { dpopKey, ...data } = session;
      const payload = JSON.stringify({ ...data, dpopJwk: dpopKey.privateJwk });
      const sealed = toBase64(new Uint8Array(await sealSpacesData(key, label, payload)));
      const result = await afterStudioProof(() => db.prepare("UPDATE atproto_studio_sessions SET payload = ? WHERE token_hash = ?")
        .bind(sealed, hash).run());
      grantPayload = sealed;
      if (!result.meta.changes) throw new Error("Spaces session expired");
    },
    async del(subject) {
      if (subject === did) await afterStudioProof(() => db.prepare("DELETE FROM atproto_studio_sessions WHERE token_hash = ?").bind(hash).run());
    },
  };
  const requestLock: RuntimeLock = async (_name, run) => {
    const lock = crypto.randomUUID();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const acquired = await db.prepare(`UPDATE atproto_studio_sessions
        SET lock_id = ?, lock_until = unixepoch() + 60 WHERE token_hash = ? AND lock_until <= unixepoch()
        RETURNING token_hash`).bind(lock, hash).first();
      if (acquired) {
        try {
          return await run();
        } finally {
          await db.prepare("UPDATE atproto_studio_sessions SET lock_id = NULL, lock_until = 0 WHERE token_hash = ? AND lock_id = ?")
            .bind(hash, lock).run();
        }
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error("The Spaces session is busy. Try again.");
  };
  const client = makeClient(config, db, store, "", undefined, requestLock);
  const session = await client.restoreStudio(did, store);
  const clients = new Map<string, SpaceClient<typeof studioSchema>>();
  return {
    ...identity, session, clients, fetch: oauthFetch, grantPayload: () => grantPayload,
    clientAttestationProvider: config.key ? clientAttestationProviderForOAuthClient(client) : undefined,
    stream: env.JETSTREAM_BRIDGE_TOKEN && env.ATPROTO_ORIGIN ? { db, origin: env.ATPROTO_ORIGIN } : undefined,
    resolveIdentity: (identifier: string, signal?: AbortSignal) => client.identityResolver.resolve(identifier, { signal }),
  };
}

export async function clearStudioSession(request: Request, env: AtprotoAuthEnv) {
  const identity = await studioIdentity(request, env);
  if (identity) await afterStudioProof(() => env.DB.prepare("DELETE FROM atproto_studio_sessions WHERE token_hash = ?").bind(identity.hash).run());
  return studioCookie(request, "", 0);
}
