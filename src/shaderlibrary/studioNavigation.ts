import type { OnlineUser, SketchSummary } from "../online";
import { studioSketchPrefix } from "../studioIds";

export type Studio = { uri: string; title: string; owned: boolean };

export class StudioRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function studioFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  const request = { ...init, headers };
  const response = await fetch(path, request);
  if ((init?.method ?? "GET") !== "GET" || ![502, 503, 504].includes(response.status) ||
    response.headers.has("Retry-After") || init?.signal?.aborted) return response;
  await response.body?.cancel();
  return fetch(path, request);
}

export async function studioApi<T>(path = "", method = "GET", data?: object): Promise<T> {
  const response = await studioFetch(`/api/spaces${path}`, {
    method,
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const message = typeof result?.error === "string" ? result.error :
      response.ok ? "Invalid Spaces response" : `Spaces request failed (HTTP ${response.status})`;
    throw new StudioRequestError(response.status, message);
  }
  return result as T;
}

export function studioQuery(uri: string, extra: Record<string, string> = {}) {
  return new URLSearchParams({ space: uri, ...extra }).toString();
}

export function selectedStudio(did: string) {
  try { return localStorage.getItem(`shadertown-space:${did}`) ?? ""; } catch { return ""; }
}

export function selectedStudioTitle(did: string, uri = selectedStudio(did)) {
  if (!uri) return "";
  try { return localStorage.getItem(`shadertown-space-title:${did}:${uri}`) ?? ""; } catch { return ""; }
}

export function showStudioTitle(name: string) {
  const title = document.getElementById("header-title");
  if (title) {
    title.textContent = name;
    title.title = name;
  }
  const button = document.getElementById("header-space");
  if (button) button.hidden = false;
}

export function chooseStudio(did: string, studio: Studio) {
  try {
    localStorage.setItem(`shadertown-space:${did}`, studio.uri);
    localStorage.setItem(`shadertown-space-title:${did}:${studio.uri}`, studio.title);
  } catch {}
  showStudioTitle(studio.title);
}

function viewKey(did: string, space: string) {
  return `shadertown-space-recent:${did}:${space}`;
}

export function forgetStudio(did: string, uri: string) {
  try {
    if (selectedStudio(did) === uri) localStorage.removeItem(`shadertown-space:${did}`);
    localStorage.removeItem(`shadertown-space-title:${did}:${uri}`);
    localStorage.removeItem(viewKey(did, uri));
  } catch {}
}

export function recentStudioSketches(did: string, space: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(viewKey(did, space)) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

export function rememberStudioSketch(did: string, space: string, id: string) {
  const recent = recentStudioSketches(did, space);
  try { localStorage.setItem(viewKey(did, space), JSON.stringify([id, ...recent.filter(item => item !== id)].slice(0, 30))); } catch {}
}

export function resolveStudio(spaces: Studio[], did: string, requested?: string | null) {
  return spaces.find(space => space.uri === requested)
    ?? spaces.find(space => space.uri === selectedStudio(did))
    ?? spaces[0];
}

export async function studioPages<T>(load: (cursor: string) => Promise<{ items: T[]; cursor?: string }>) {
  const items: T[] = [];
  const cursors = new Set<string>();
  let cursor = "";
  do {
    const page = await load(cursor);
    items.push(...page.items);
    cursor = page.cursor ?? "";
    if (cursor && cursors.has(cursor)) throw new Error("The PDS returned a repeated page");
    cursors.add(cursor);
  } while (cursor);
  return items;
}

export function studioFromSketch(id: string) {
  if (!id.startsWith(studioSketchPrefix)) return "";
  try {
    const [uri] = JSON.parse(atob(id.slice(studioSketchPrefix.length).replace(/-/g, "+").replace(/_/g, "/")));
    return typeof uri === "string" && uri.startsWith("at:space/") ? uri : "";
  } catch { return ""; }
}

export async function listStudioGallery(space: string, did: string, firstPage?: { sketches: SketchSummary[]; cursor?: string }) {
  const readSketches = (repo: string) => studioPages(async cursor => {
    if (!cursor && repo === did && firstPage) return { items: firstPage.sketches, cursor: firstPage.cursor };
    const result = await studioApi<{ sketches: SketchSummary[]; cursor?: string }>(
      `/sketches?${studioQuery(space, cursor ? { repo, cursor } : { repo })}`
    );
    return { items: result.sketches, cursor: result.cursor };
  });
  const [own, writers] = await Promise.all([
    readSketches(did),
    studioPages(async cursor => {
      const result = await studioApi<{ writers: string[]; cursor?: string }>(
        `/writers?${studioQuery(space, cursor ? { cursor } : {})}`
      );
      return { items: result.writers, cursor: result.cursor };
    }),
  ]);
  const others = [...new Set(writers)].filter(writer => writer !== did);
  for (let i = 0; i < others.length; i += 6) {
    const batch = await Promise.all(others.slice(i, i + 6).map(readSketches));
    for (const items of batch) own.push(...items);
  }
  return own.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

export function applyStudioHeader(user: OnlineUser, studio?: Studio) {
  if (!user.studio) return;
  if (studio && user.did) chooseStudio(user.did, studio);
  const name = document.getElementById("header-signin-name");
  if (name) name.textContent = user.displayName;
  const context = document.getElementById("header-title-class");
  if (context) {
    context.textContent = [user.sectionName, user.className].filter(Boolean).join(" · ");
    context.hidden = !context.textContent;
  }
  const browse = document.querySelector<HTMLAnchorElement>("#header-browse");
  if (browse && studio) browse.href = `/browse?${studioQuery(studio.uri)}`;
  const admin = document.querySelector<HTMLAnchorElement>("#header-admin");
  if (admin) {
    admin.hidden = !user.spaceOwner;
    if (studio) admin.href = `/admin?${studioQuery(studio.uri)}`;
  }
  const showcase = document.querySelector<HTMLAnchorElement>("#header-showcase");
  if (showcase) {
    showcase.hidden = !studio;
    if (studio) showcase.href = `/showcase?${studioQuery(studio.uri)}`;
  }
  const selectSpace = document.getElementById("header-space");
  if (selectSpace) selectSpace.hidden = false;
}
