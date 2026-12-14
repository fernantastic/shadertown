import { gallery } from "../../../server/gallery.ts";

interface Env {
  GALLERY?: D1Database;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
}

const session = "__Host-shadertown-github";
const refreshSession = "__Host-shadertown-github-refresh";
const challenge = "__Host-shadertown-github-state";
const filename = /^shadertown-([a-f0-9-]{36})\.json$/;
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function cookie(name: string, value: string, seconds: number) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}

function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers });
}

async function exchange(params: URLSearchParams) {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST", redirect: "manual", headers: { Accept: "application/json" }, body: params,
  });
  if (!response.ok) return null;
  const grant = await response.json() as {
    access_token?: string; scope?: string; expires_in?: number;
    refresh_token?: string; refresh_token_expires_in?: number;
  };
  if (!grant.access_token || grant.scope !== "gist") return null;
  const result = new Headers(headers);
  // Expire the access cookie slightly early so the next request can renew it.
  const lifetime = grant.expires_in ? Math.max(1, grant.expires_in - 60) : 30 * 86400;
  result.append("Set-Cookie", cookie(session, grant.access_token, lifetime));
  result.append("Set-Cookie", cookie(refreshSession, grant.refresh_token ?? "", grant.refresh_token_expires_in ?? 0));
  return result;
}

interface Gist {
  id: string;
  public: boolean;
  owner: { id: number };
  files: Record<string, { content?: string; truncated?: boolean }>;
  history: { version: string }[];
}

function projectFile(gist: Gist, owner: number) {
  const files = Object.keys(gist.files);
  if (gist.public || gist.owner.id !== owner || files.length !== 1) return;
  return filename.exec(files[0]);
}

export async function onRequest({ request, env }: { request: Request; env: Env }) {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/github/".length);
  const cookies = new Map((request.headers.get("Cookie") ?? "").split(/;\s*/).map(pair => {
    const [key, value] = pair.split("=");
    return [key, value] as const;
  }));
  const { GITHUB_CLIENT_ID: client, GITHUB_CLIENT_SECRET: secret } = env;
  const callback = `${url.origin}/api/github/callback`;
  const method = request.method;
  const shareRoute = path === "gallery" || path === "links";
  if (shareRoute && method === "GET") return gallery(request, env.GALLERY);
  if (path === "categories" && method === "GET") {
    if (!env.GALLERY) return Response.json([]);
    const categories = await env.GALLERY.prepare("SELECT id, name FROM gallery_categories ORDER BY position").all();
    return Response.json(categories.results);
  }
  if (method !== "GET" && request.headers.get("Origin") !== url.origin) return error("Invalid origin", 403);
  if (path === "disconnect" && method === "POST") {
    const result = new Headers(headers);
    for (const name of [session, refreshSession, challenge]) result.append("Set-Cookie", cookie(name, "", 0));
    return new Response(null, { status: 204, headers: result });
  }
  if (path === "refresh" && method === "POST") {
    const refresh = cookies.get(refreshSession);
    if (!client || !secret || !refresh) return error("Reconnect GitHub to continue.", 401);
    const result = await exchange(new URLSearchParams({
      client_id: client, client_secret: secret, grant_type: "refresh_token", refresh_token: refresh,
    }));
    if (!result) return error("Reconnect GitHub to continue.", 401);
    return new Response(null, { status: 204, headers: result });
  }
  if (path === "connect" && method === "GET") {
    if (!client || !secret) return new Response("GitHub storage is not configured on this site yet.", { status: 503, headers });
    const state = crypto.randomUUID();
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const codeChallenge = btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const params = new URLSearchParams({ client_id: client, redirect_uri: callback, scope: "gist", state,
      code_challenge_method: "S256", code_challenge: codeChallenge });
    return new Response(null, { status: 302, headers: { ...headers,
      Location: `https://github.com/login/oauth/authorize?${params}`,
      "Set-Cookie": cookie(challenge, `${state}.${verifier}`, 600),
    } });
  }
  if (path === "callback" && method === "GET") {
    const [state, verifier] = (cookies.get(challenge) ?? "").split(".");
    const code = url.searchParams.get("code");
    if (!state || !verifier || state !== url.searchParams.get("state") || !code || !client || !secret) {
      return error("GitHub authorization was cancelled or expired. Please try again.", 400);
    }
    const result = await exchange(new URLSearchParams({
      client_id: client, client_secret: secret, code, redirect_uri: callback, code_verifier: verifier,
    }));
    if (!result) return error("GitHub did not grant Gist access.", 403);
    result.append("Set-Cookie", cookie(challenge, "", 0));
    result.set("Content-Type", "text/html; charset=utf-8");
    return new Response(`Connected. You may close this window.<script>
      if (window.opener) { window.opener.postMessage("shadertown:github", location.origin); window.close(); }
      else location.replace("/browse");
    </script>`, { headers: result });
  }

  const token = cookies.get(session);
  if (!token) return error("Connect GitHub to continue.", 401);
  async function github<T>(endpoint: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`https://api.github.com${endpoint}`, {
      ...init, redirect: "manual", headers: { Authorization: `Bearer ${token}`, "User-Agent": "Shadertown",
        Accept: "application/vnd.github+json", "Content-Type": "application/json" },
    });
    if (!response.ok) throw error(`GitHub request failed (${response.status}).`, response.status < 400 ? 502 : response.status);
    return await response.json() as T;
  }
  try {
    const user = await github<{ id: number; login: string }>("/user");
    if (path === "me" && method === "GET") return Response.json({ id: user.id, login: user.login }, { headers });
    if (request.headers.get("X-GitHub-Owner") !== String(user.id)) return error("GitHub account changed.", 409);
    if (path === "gallery-access" && method === "GET") {
      if (!env.GALLERY) return error("The public gallery is not configured.", 503);
      const account = await env.GALLERY.prepare("SELECT role FROM gallery_users WHERE github_id = ?")
        .bind(user.id).first<{ role: string }>();
      const owned = await env.GALLERY.prepare("SELECT id, local_id FROM gallery WHERE owner = ?").bind(user.id).all<{ id: string; local_id: string }>();
      return Response.json({ admin: account?.role === "admin", owned: owned.results.map(row => row.id),
        published: owned.results.map(row => row.local_id) }, { headers });
    }
    if (shareRoute) return await gallery(request, env.GALLERY, user);
    if (path === "gists" && method === "GET") {
      const page = Number(url.searchParams.get("page") ?? 1);
      if (!Number.isSafeInteger(page) || page < 1) return error("Invalid page", 400);
      const gists = await github<Gist[]>(`/gists?per_page=100&page=${page}`);
      const entries = gists.flatMap(gist => {
        const file = projectFile(gist, user.id);
        return file ? [{ gist: gist.id, id: file[1] }] : [];
      });
      return Response.json({ entries, more: gists.length === 100 }, { headers });
    }
    const id = /^gists\/([0-9a-f]{1,64})$/.exec(path)?.[1];
    let existing: Gist | undefined;
    if (id) {
      existing = await github<Gist>(`/gists/${id}`);
      const file = projectFile(existing, user.id);
      if (!file) return error("Not a Shadertown secret Gist.", 404);
      const data = existing.files[file[0]];
      if (data.truncated || !data.content) return error("Cannot read the complete Gist.", 413);
      if (method === "GET") return Response.json({ content: data.content, version: existing.history[0].version }, { headers });
    }
    if ((path === "gists" && method === "POST") || (id && method === "PATCH")) {
      const { content, version } = await request.json() as { content: string; version?: string };
      if (typeof content !== "string" || new TextEncoder().encode(content).length > 950000) return error("Project exceeds the Gist sync size limit.", 413);
      const project = JSON.parse(content);
      const name = `shadertown-${project.id}.json`;
      if (!filename.test(name)) return error("Invalid project ID.", 400);
      if (existing && (!existing.files[name] || version !== existing.history[0].version)) return error("Gist changed. Sync again.", 409);
      const saved = await github<Gist>(id ? `/gists/${id}` : "/gists", {
        method, body: JSON.stringify({ ...(!id && { public: false, description: "Shadertown project" }), files: { [name]: { content } } }),
      });
      return Response.json({ gist: saved.id, version: saved.history[0].version }, { headers });
    }
    return error("Not found", 404);
  } catch (cause) {
    if (cause instanceof Response) return cause;
    return error("Could not sync with GitHub.", 502);
  }
}
