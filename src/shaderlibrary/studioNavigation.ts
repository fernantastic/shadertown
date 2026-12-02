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

export function chooseStudio(did: string, studio: Studio) {
  try { localStorage.setItem(`shadertown-space:${did}`, studio.uri); } catch {}
  const button = document.querySelector<HTMLAnchorElement>("#header-space");
  if (button) {
    button.textContent = studio.title;
    button.title = studio.title;
    button.hidden = false;
  }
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
