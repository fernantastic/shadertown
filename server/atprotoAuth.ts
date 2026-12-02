import site from "../site.config.json" with { type: "json" };
import { JoseKey } from "@atproto/jwk-jose";
import { AtprotoDohHandleResolver, OAuthClient, buildAtprotoLoopbackClientMetadata, type AtprotoDid, type Fetch, type InternalStateData, type Jwk, type OAuthClientMetadataInput } from "@atproto/oauth-client";

const metadataPath = "/api/auth/atproto/client-metadata.json";
const jwksPath = "/api/auth/atproto/jwks.json";
const callbackPath = "/api/auth/atproto/callback";
const stateTtl = 600;
const scope = "atproto";
const blueskyEntryway = "https://bsky.social";
const flowHeaders = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

export interface AtprotoAuthEnv {
  DB: D1Database;
  ATPROTO_ORIGIN?: string;
  ATPROTO_PRIVATE_JWK?: string;
  ATPROTO_ADMIN_DID?: string;
  ATPROTO_APPROVED_DIDS?: string;
}

export function isApprovedAtprotoDid(env: AtprotoAuthEnv, did: string): boolean {
  return did === env.ATPROTO_ADMIN_DID || (env.ATPROTO_APPROVED_DIDS ?? "").split(/[,\s]+/).includes(did);
}

type StoredState = Omit<InternalStateData, "dpopKey"> & { dpopJwk: Jwk };
type LoginIdentity = { did: AtprotoDid; handle: string };
type LoginState = { identity: LoginIdentity | null; destination: string };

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

async function clientConfig(request: Request, env: AtprotoAuthEnv) {
  const url = new URL(request.url);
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
    grant_types: ["authorization_code"],
    scope,
    application_type: "web",
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${origin}${jwksPath}`,
  };
  return { origin, metadata, key };
}

const oauthFetch: Fetch = async (input, init) => {
  const noRedirect = init?.redirect === "error";
  const request = new Request(input, noRedirect ? { ...init, redirect: "manual" } : init);
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("Invalid atproto endpoint");
  const rejectRedirect = noRedirect || request.method !== "GET";
  const response = await fetch(request, {
    redirect: rejectRedirect ? "manual" : request.redirect,
    signal: AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]),
  });
  if (rejectRedirect && [301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    throw new Error("Unexpected atproto endpoint redirect");
  }
  if (!response.body) return response;
  let size = 0;
  const boundedBody = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > 256 * 1024) throw new Error("Atproto response exceeds size limit");
      controller.enqueue(chunk);
    },
  }));
  return new Response(boundedBody, response);
};

type ClientConfig = NonNullable<Awaited<ReturnType<typeof clientConfig>>>;

function makeClient(config: ClientConfig, db: D1Database, browserToken: string, onState?: (state: string) => void) {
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
    sessionStore: {
      async get() { return undefined; },
      async set() {},
      async del() {},
    },
  });
}

export async function atprotoOAuthMetadata(request: Request, env: AtprotoAuthEnv, keys: boolean): Promise<Response> {
  const config = await clientConfig(request, env);
  if (!config?.key) return new Response(null, { status: 404 });
  return Response.json(keys ? { keys: [config.key.publicJwk] } : config.metadata, { headers: { "Cache-Control": "public, max-age=300" } });
}

export async function startAtprotoLogin(request: Request, env: AtprotoAuthEnv): Promise<Response> {
  let state = "";
  try {
    const config = await clientConfig(request, env);
    if (!config) return Response.json({ error: "Atproto sign-in is unavailable" }, { status: 503, headers: flowHeaders });
    const body = await request.json<{ handle?: unknown; provider?: unknown; destination?: unknown }>();
    const bluesky = body?.provider === "bluesky";
    const handle = typeof body?.handle === "string" ? body.handle.trim().replace(/^@/, "").toLowerCase() : "";
    if (!bluesky && (handle.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(handle))) {
      return Response.json({ error: "Enter an atproto handle" }, { status: 400, headers: flowHeaders });
    }
    const browserToken = crypto.randomUUID();
    const client = makeClient(config, env.DB, browserToken, (value) => { state = value; });
    const resolved = bluesky ? null : await client.identityResolver.resolve(handle);
    const identity = resolved ? { did: resolved.did, handle } : null;
    const appState: LoginState = { identity, destination: safeDestination(body.destination) };
    const authorization = await client.authorize(identity?.did ?? blueskyEntryway, { scope, state: JSON.stringify(appState) });
    if (authorization.protocol !== "https:" || authorization.username || authorization.password) throw new Error("Invalid authorization endpoint");
    return Response.json({ url: authorization.href }, {
      headers: { ...flowHeaders, "Set-Cookie": flowCookie(state, browserToken, config.origin, stateTtl) },
    });
  } catch {
    if (state) await env.DB.prepare("DELETE FROM atproto_oauth_states WHERE state = ?").bind(state).run();
    return Response.json({ error: "Could not start atproto sign-in. Check your handle and try again." }, { status: 400, headers: flowHeaders });
  }
}

export async function finishAtprotoLogin(request: Request, env: AtprotoAuthEnv, createSession: (login: LoginIdentity) => Promise<string>): Promise<Response> {
  const headers = new Headers(flowHeaders);
  try {
    const config = await clientConfig(request, env);
    const params = new URL(request.url).searchParams;
    const state = params.get("state") ?? "";
    if (!config || !/^[\w-]{22}$/.test(state)) throw new Error("Invalid OAuth state");
    const browserToken = readFlowCookie(request, state);
    if (!browserToken) throw new Error("Missing OAuth cookie");
    headers.append("Set-Cookie", flowCookie(state, "", config.origin, 0));
    const client = makeClient(config, env.DB, browserToken);
    const { session, state: appState } = await client.callback(params);
    const login = JSON.parse(appState ?? "null") as LoginState | null;
    if (!login || (login.identity !== null && session.did !== login.identity.did)) throw new Error("Atproto identity mismatch");
    if (!isApprovedAtprotoDid(env, session.did)) {
      headers.set("Location", "/login?atproto=failed");
      return new Response(null, { status: 303, headers });
    }
    const identity = login.identity ?? await client.identityResolver.resolve(session.did);
    const handle = identity.handle === "handle.invalid" ? identity.did : identity.handle;
    headers.append("Set-Cookie", await createSession({ did: identity.did, handle }));
    headers.set("Location", login.destination);
  } catch {
    headers.set("Location", "/login?atproto=failed");
  }
  return new Response(null, { status: 303, headers });
}
