import { studioSketchPrefix } from "../studioIds";

export type Studio = { uri: string; title: string; owned: boolean };

export async function studioApi<T>(path = "", method = "GET", data?: object): Promise<T> {
  const response = await fetch(`/api/spaces${path}`, {
    method,
    ...(data ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? response.statusText);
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
