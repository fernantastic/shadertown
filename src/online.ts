import { registerSpaceIncludes, spaceIncludePrefix, type SpaceInclude } from "./spaceIncludes";
import { resolveStudio, selectedStudio, studioApi, studioFetch, studioFromSketch, studioQuery, StudioRequestError, type Studio } from "./shaderlibrary/studioNavigation";
import site from "../site.config.json" with { type: "json" };
import type { PublicShowcase, ShowcaseCatalogItem, ShowcaseConfig } from "./showcaseConfig";

export type SketchList = "my" | "class" | "professor" | "rooms";

export interface MultiuserRoomSummary {
  id: string;
}

export interface OnlineUser {
  studio?: boolean;
  spaceOwner?: boolean;
  did?: string;
  username: string;
  displayName: string;
  role: "student" | "admin" | "visitor";
  sectionId: string | null;
  sectionName: string | null;
  className: string;
}

export interface CategoryRecord {
  id: string;
  name: string;
}

export interface LibraryTexture {
  id: string;
  key: string;
  category: string;
  name: string;
  size: number;
  uploaded: string;
  previewUrl: string;
  variants: Record<string, string>;
  format: "webp" | "jpg" | "png" | "avif" | "hdr";
  packId: string;
  colorSpace: "srgb" | "data";
  tiling: boolean;
  source: string;
  storage: "managed" | "legacy";
  itemId?: string;
  channel?: string;
}

export interface LibraryPack {
  id: string;
  keyspace: string;
  title: string;
  author: string;
  url: string;
  license: string;
  tags: string[];
  requiresNotice?: string;
}

export interface SketchSummary {
  id: string;
  shortId?: string;
  title: string;
  visibility: "private" | "class" | "professor";
  className: string;
  editableBy: "only_me" | "everyone";
  purpose: "party" | null;
  owned: boolean;
  isDraft: boolean;
  ownerName: string;
  sectionId: string | null;
  sectionName: string | null;
  sourceSketchId: string | null;
  sourceSketchTitle: string | null;
  sourceSketchType: "online" | "bundled" | null;
  provenance?: SketchProvenance[];
  savedRevisionId: string;
  savedAt: string;
  createdAt: string;
  updatedAt: string;
  note: string;
  category: string;
  editable: boolean;
  manageable: boolean;
  publicLink: string | null;
  hasPublicLink: boolean;
  room: MultiuserRoomSummary | null;
  thumbnailUrl: string;
}

export interface SketchPackage extends SketchSummary {
  includes?: Record<string, string>;
  shader: string;
  tweaks: Record<string, unknown>;
  revisionId: string;
  revisionKind: "create" | "autosave" | "manual";
  revisionCreatedAt: string;
  historical: boolean;
  provenance: SketchProvenance[];
}

export interface SketchProvenance {
  ancestorId: string;
  sourceDid?: string;
  sourceRevisionId?: string;
  depth: number;
  sourceType: "online" | "bundled";
  title: string;
  ownerName: string;
  sourceCreatedAt: string | null;
  forkedAt: string;
}

export interface SketchRevision {
  id: string;
  kind: "create" | "autosave" | "manual";
  action: "create" | "save" | "autosave" | "restore" | "fork" | "save_as" | "collaboration_snapshot";
  sourceRevisionId: string | null;
  trigger: "compile" | "tweak_change" | "periodic" | "collaboration_periodic" | null;
  createdAt: string;
  createdByName: string;
  compiled: boolean;
  saved: boolean;
  thumbnailUrl: string;
}

async function responseJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? (response.statusText || `HTTP ${response.status}`));
  return data;
}

let nativeSpace = "";

export type ClassroomContext = {
  user: OnlineUser; studio: Studio; categories: CategoryRecord[]; sections: SectionRecord[]; classes: string[];
};

const classroomRequests = new Map<string, Promise<ClassroomContext>>();

export async function classroomContext(space: string): Promise<ClassroomContext> {
  let request = classroomRequests.get(space);
  if (!request) {
    request = studioApi<ClassroomContext>(`/session?${studioQuery(space)}`).finally(() => classroomRequests.delete(space));
    classroomRequests.set(space, request);
  }
  const context = await request;
  nativeSpace = space;
  return context;
}

export async function selectedClassroom(did: string, requested?: string | null): Promise<ClassroomContext | null> {
  if (requested) return classroomContext(requested);
  const saved = selectedStudio(did);
  if (saved) {
    try {
      return await classroomContext(saved);
    } catch (error) {
      if (!(error instanceof StudioRequestError) || ![400, 403, 404].includes(error.status)) throw error;
    }
  }
  const { spaces } = await studioApi<{ spaces: Studio[] }>();
  const selected = resolveStudio(spaces.filter(space => space.uri !== saved), did);
  return selected ? classroomContext(selected.uri) : null;
}

export async function me(resolveClassroom = true): Promise<OnlineUser | null> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("/api/auth/me", { signal: controller.signal });
    if (response.status === 401) return null;
    const { user } = await responseJson<{ user: OnlineUser }>(response);
    if (!resolveClassroom || !user.studio || !user.did) return user;
    const id = location.pathname.match(/^\/(?:sketch|demo)\/([^/]+)/)?.[1];
    const space = (id ? studioFromSketch(decodeURIComponent(id)) : "") ||
      new URLSearchParams(location.search).get("space") || selectedStudio(user.did);
    if (!space) return user;
    return (await classroomContext(space).catch(() => null))?.user ?? user;
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function startAtprotoLogin(account: { handle: string } | { provider: "bluesky" }, destination: string, studio = false): Promise<string> {
  const response = await fetch("/api/auth/atproto/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...account, destination, studio }),
  });
  return (await responseJson<{ url: string }>(response)).url;
}

export async function logout(): Promise<void> {
  await responseJson(await fetch("/api/auth/logout", { method: "POST" }));
}

export async function updateProfile(displayName: string): Promise<OnlineUser> {
  if (nativeSpace) return (await studioApi<{ user: OnlineUser }>(`/profile?${studioQuery(nativeSpace)}`, "PATCH", { displayName })).user;
  const response = await fetch("/api/auth/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
  return (await responseJson<{ user: OnlineUser }>(response)).user;
}

export async function listSketches(list: SketchList, options?: RequestInit): Promise<SketchSummary[]> {
  if (nativeSpace) return (await studioApi<{ sketches: SketchSummary[] }>(
    `/classroom/sketches?${studioQuery(nativeSpace, { list })}`)).sketches;
  if (list === "rooms") return listRooms();
  const response = await fetch(`/api/sketches?list=${encodeURIComponent(list)}`, options);
  return (await responseJson<{ sketches: SketchSummary[] }>(response)).sketches;
}

export async function listRooms(): Promise<SketchSummary[]> {
  if (nativeSpace) return listSketches("rooms");
  const response = await fetch("/api/rooms");
  return (await responseJson<{ rooms: SketchSummary[] }>(response)).rooms;
}

export async function deleteRoom(roomId: string): Promise<void> {
  if (studioFromSketch(roomId)) return deleteSketch(roomId);
  await responseJson(await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" }));
}

const spaceIncludeRequests = new Map<string, Promise<Record<string, string>>>();

export function loadSpaceIncludes(space: string): Promise<Record<string, string>> {
  let request = spaceIncludeRequests.get(space);
  if (!request) {
    request = studioApi<{ files: SpaceInclude[] }>(`/includes?${studioQuery(space)}`)
      .then(({ files }) => Object.fromEntries(files.map(file => [spaceIncludePrefix + file.name, file.source])))
      .finally(() => spaceIncludeRequests.delete(space));
    spaceIncludeRequests.set(space, request);
  }
  return request;
}

function prepareSketchIncludes(sketch: SketchPackage, includes = sketch.includes): SketchPackage {
  if (includes) {
    sketch.includes = includes;
    registerSpaceIncludes(sketch.id, includes);
  }
  return sketch;
}

export async function loadSketch(id: string, revisionId?: string, options?: RequestInit): Promise<SketchPackage> {
  const query = revisionId ? `?revision=${encodeURIComponent(revisionId)}` : "";
  const space = studioFromSketch(id);
  const read = space ? studioFetch : fetch;
  const [response, includes] = await Promise.all([
    read(`/api/sketches/${encodeURIComponent(id)}${query}`, options),
    space ? loadSpaceIncludes(space) : undefined,
  ]);
  return prepareSketchIncludes((await responseJson<{ sketch: SketchPackage }>(response)).sketch, includes);
}

export async function loadPublicSketch(slug: string, options?: RequestInit): Promise<SketchPackage> {
  const response = await fetch(`/api/public/${encodeURIComponent(slug)}`, options);
  return prepareSketchIncludes((await responseJson<{ sketch: SketchPackage }>(response)).sketch);
}

export async function createPublicLink(id: string, kind: import("./publicLinks").ShareKind = "sketch"): Promise<string> {
  const response = await fetch(`/api/${kind === "demo" ? "demos" : "sketches"}/${encodeURIComponent(id)}/public-link`, { method: "POST" });
  return (await responseJson<{ publicLink: string }>(response)).publicLink;
}

export async function revokePublicLink(id: string, kind: import("./publicLinks").ShareKind = "sketch"): Promise<void> {
  await responseJson(await fetch(`/api/${kind === "demo" ? "demos" : "sketches"}/${encodeURIComponent(id)}/public-link`, { method: "DELETE" }));
}

export async function showcaseEndpoint(action: string) {
  const user = await me();
  if (!user?.studio || !user.did) return `/api/admin/showcase/${action}`;
  const space = nativeSpace || new URLSearchParams(location.search).get("space") || selectedStudio(user.did);
  if (!space) throw new Error("Open a Space before configuring its Showcase.");
  return `/api/spaces/showcase/${action}?${new URLSearchParams({ space })}`;
}

export async function loadShowcaseConfig(): Promise<ShowcaseConfig & { catalog: ShowcaseCatalogItem[] }> {
  return responseJson(await fetch(await showcaseEndpoint("config")));
}

export async function checkShowcaseVideo(shortId: string): Promise<{ status: "ready" | "missing" | "invalid" }> {
  const url = new URL(await showcaseEndpoint("video-check"), location.origin);
  url.searchParams.set("demo", shortId);
  return responseJson(await fetch(url));
}

export async function saveShowcaseConfig(config: ShowcaseConfig): Promise<{ version: number }> {
  return responseJson(await fetch(await showcaseEndpoint("config"), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  }));
}

export async function showcasePublicLink(): Promise<string | null> {
  return (await responseJson<{ publicLink: string | null }>(await fetch(await showcaseEndpoint("public-link")))).publicLink;
}

export async function createShowcasePublicLink(): Promise<string> {
  const { publicLink } = await responseJson<{ publicLink: string | null }>(await fetch(await showcaseEndpoint("public-link"), { method: "POST" }));
  if (!publicLink) throw new Error("Could not create public link");
  return publicLink;
}

export async function revokeShowcasePublicLink(): Promise<void> {
  await responseJson(await fetch(await showcaseEndpoint("public-link"), { method: "DELETE" }));
}

export async function loadPublicShowcase(token: string): Promise<PublicShowcase> {
  const response = await fetch(`/api/public-showcase?public=${encodeURIComponent(token)}`);
  return responseJson(response);
}

export async function createSketch(input: {
  id?: string;
  space?: string;
  purpose?: "party";
  title: string;
  shader: string;
  tweaks: unknown;
  sourceSketchId?: string;
  sourceType?: "online" | "bundled";
  sourceTitle?: string;
  sourceOwnerName?: string;
  sourceCreatedAt?: string;
  note?: string;
  category?: string;
  className?: string;
  sectionId?: string | null;
  editableBy?: "only_me" | "everyone";
  visibility?: SketchSummary["visibility"];
  action?: "create" | "fork" | "save_as";
  sourceRevisionId?: string;
  isDraft?: boolean;
}): Promise<SketchSummary> {
  const response = await fetch("/api/sketches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(nativeSpace ? { space: nativeSpace } : {}), ...input }),
  });
  return (await responseJson<{ sketch: SketchSummary }>(response)).sketch;
}

export async function saveRevision(
  id: string,
  input: {
    shader?: string;
    tweaks?: unknown;
    kind: "autosave" | "manual";
    action: "save" | "autosave" | "restore" | "collaboration_snapshot";
    sourceRevisionId?: string;
    baseRevisionId?: string;
    trigger?: "compile" | "tweak_change" | "periodic" | "collaboration_periodic";
  },
): Promise<{ id: string; unchanged: boolean }> {
  const response = await fetch(`/api/sketches/${encodeURIComponent(id)}/revisions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return responseJson(response);
}

export async function updateSketch(
  id: string,
  input: { title?: string; note?: string; category?: string; className?: string; editableBy?: "only_me" | "everyone"; sectionId?: string | null; visibility?: SketchSummary["visibility"] },
): Promise<SketchSummary> {
  const response = await fetch(`/api/sketches/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await responseJson<{ sketch: SketchSummary }>(response)).sketch;
}

export async function deleteSketch(id: string): Promise<void> {
  await responseJson(await fetch(`/api/sketches/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function saveThumbnail(
  id: string,
  input: { canonicalDataUrl?: string; revisionDataUrl?: string; revisionId?: string },
): Promise<void> {
  await responseJson(await fetch(`/api/sketches/${encodeURIComponent(id)}/thumbnail`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function listRevisions(id: string): Promise<SketchRevision[]> {
  const response = await fetch(`/api/sketches/${encodeURIComponent(id)}/revisions`);
  return (await responseJson<{ revisions: SketchRevision[] }>(response)).revisions;
}

export interface SectionRecord {
  id: string;
  name: string;
}

export interface AdminUserRecord {
  id: string;
  username: string;
  display_name: string;
  role: "student" | "admin" | "visitor";
  assigned_role: OnlineUser["role"];
  section_id: string | null;
  section_name: string | null;
  class: string;
  created_at: string;
}

export async function sections(): Promise<SectionRecord[]> {
  if (nativeSpace) return (await classroomContext(nativeSpace)).sections;
  const response = await fetch("/api/sections");
  return (await responseJson<{ sections: SectionRecord[] }>(response)).sections;
}

export async function categories(): Promise<CategoryRecord[]> {
  if (nativeSpace) return (await classroomContext(nativeSpace)).categories;
  return (await responseJson<{ categories: CategoryRecord[] }>(await fetch("/api/categories"))).categories;
}

export async function libraryData(): Promise<{ textures: LibraryTexture[]; packs: LibraryPack[] }> {
  return responseJson(await fetch("/api/library"));
}

export async function saveLibraryPack(pack: LibraryPack): Promise<void> {
  await responseJson(await fetch("/api/admin/library/pack", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(pack),
  }));
}

export async function uploadLibraryTexture(input: { category: string; name: string; itemId: string; channel: string; variant: "preview" | "2048" | "4096" | "hdr"; format: "webp" | "jpg" | "png" | "hdr"; width: number; height: number; blob: Blob; packId: string; colorSpace: "srgb" | "data"; tiling: boolean; source: string }): Promise<void> {
  const query = new URLSearchParams({ category: input.category, name: input.name, variant: input.variant, format: input.format, width: String(input.width), height: String(input.height) });
  const metadata = JSON.stringify({ packId: input.packId, itemId: input.itemId, channel: input.channel, colorSpace: input.colorSpace, tiling: input.tiling, source: input.source });
  const response = await fetch(`/api/admin/library?${query}`, { method: "PUT", headers: { "Content-Type": input.blob.type, "X-Texture-Metadata": encodeURIComponent(metadata) }, body: input.blob });
  await responseJson(response);
}

export async function deleteLibraryTexture(id: string): Promise<void> {
  await responseJson(await fetch(`/api/admin/library/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function updateLibraryTextureColorSpace(id: string, colorSpace: "srgb" | "data"): Promise<void> {
  await responseJson(await fetch(`/api/admin/library/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ colorSpace }),
  }));
}

export async function rebuildLibraryIndex(): Promise<{ textures: number; packs: number; revision: string }> {
  return responseJson(await fetch("/api/admin/library/rebuild", { method: "POST" }));
}

export async function migrateLegacyLibrary(): Promise<{ textures: number; packs: number; revision: string }> {
  return responseJson(await fetch("/api/admin/library/migrate-legacy", { method: "POST" }));
}

export async function adminData(): Promise<{ users: AdminUserRecord[]; sections: SectionRecord[]; categories: Array<{ name: string; description: string }>; classes: string[] }> {
  return responseJson(await fetch("/api/admin/users"));
}

export async function classes(): Promise<string[]> {
  if (nativeSpace) return (await classroomContext(nativeSpace)).classes;
  return (await responseJson<{ classes: string[] }>(await fetch("/api/classes"))).classes;
}

export async function updateClassOrder(classes: string[]): Promise<string[]> {
  if (nativeSpace) return (await studioApi<{ classes: string[] }>(`/classroom?${studioQuery(nativeSpace)}`, "PATCH", { classes })).classes;
  return (await responseJson<{ classes: string[] }>(await fetch("/api/admin/classes", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ classes }),
  }))).classes;
}

export async function updateCategoryOrder(categories: Array<{ id: string; originalId: string; name: string }>): Promise<CategoryRecord[]> {
  if (nativeSpace) return (await studioApi<{ categories: CategoryRecord[] }>(`/classroom?${studioQuery(nativeSpace)}`, "PATCH", { categories })).categories;
  return (await responseJson<{ categories: CategoryRecord[] }>(await fetch("/api/admin/categories", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categories }),
  }))).categories;
}

export async function updateStudent(id: string, input: {
  displayName: string;
  role: "student" | "admin" | "visitor";
  sectionId: string | null;
  className?: string;
}): Promise<void> {
  await responseJson(await fetch(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function deleteStudent(id: string): Promise<void> {
  await responseJson(await fetch(`/api/admin/users/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export function emergencyDraftKey(id: string): string {
  return `${site.slug}_draft_${id}`;
}

export function legacyEmergencyDraftKey(id: string): string {
  return `${site.slug}_emergency_${id}`;
}
export type DemoUniformValue = number | boolean | string | number[];
export type DemoInterpolation = "linear" | "linear-with-easing" | "hold" | "ease-in" | "ease-out" | "ease-in-out";

export interface DemoKeyframe {
  id: string;
  time: number;
  value: DemoUniformValue;
  interpolation: DemoInterpolation;
}

export interface DemoItem {
  mutedAudioUniforms?: string[];
  audioOverrides?: Record<string, import("./shaderlibrary/demoAudioClip").DemoSketchAudioSettings>;
  maxResolution?: number | null;
  downsample?: number | null;
  uniforms?: Record<string, DemoUniformValue>;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  keyframes?: Record<string, DemoKeyframe[]>;
  id: string;
  sketchId: string | null;
  duration: number | null;
}

export interface DemoRecord {
  thumbnailManual?: boolean;
  extraAudio?: Array<import("./shaderlibrary/demoAudioClip").DemoAudioSettings | null>;
  render?: import("./shaderlibrary/visualSettings").VisualSettings | null;
  historical?: boolean;
  revisionId?: string;
  canRestore?: boolean;
  sourceDemoId?: string | null;
  sourceRevisionId?: string | null;
  editVersion?: number;
  publicLink?: string | null;
  hasPublicLink?: boolean;
  audio?: import("./shaderlibrary/demoAudioClip").DemoAudioSettings | null;
  fadeInDuration?: number;
  fadeOutDuration?: number;
  id: string;
  shortId?: string;
  title: string;
  note: string;
  category: string;
  visibility: SketchSummary["visibility"];
  editableBy: SketchSummary["editableBy"];
  className: string;
  sectionId: string | null;
  sectionName: string | null;
  ownerName: string;
  owned: boolean;
  editable: boolean;
  manageable: boolean;
  defaultDuration: number;
  items: DemoItem[];
  createdAt: string;
  updatedAt: string;
  savedAt: string;
  thumbnailUrl: string;
}

export async function listDemos(options?: RequestInit, space?: string): Promise<DemoRecord[]> {
  space ??= nativeSpace;
  const query = space ? `?${new URLSearchParams({ space })}` : "";
  return (await responseJson<{ demos: DemoRecord[] }>(await fetch(`/api/demos${query}`, options))).demos;
}

export async function loadDemo(id: string, token?: string | null, revisionId?: string | null, options?: RequestInit): Promise<DemoRecord> {
  const path = token ? `/api/public-demos/${encodeURIComponent(token)}` : `/api/demos/${encodeURIComponent(id)}${revisionId ? `?revision=${encodeURIComponent(revisionId)}` : ""}`;
  return (await responseJson<{ demo: DemoRecord }>(await fetch(path, options))).demo;
}

export async function loadDemoSketch(token: string, id: string): Promise<SketchPackage | null> {
  const sketch = (await responseJson<{ sketch: SketchPackage | null }>(await fetch(`/api/public-demos/${encodeURIComponent(token)}/sketches/${encodeURIComponent(id)}`))).sketch;
  return sketch ? prepareSketchIncludes(sketch) : null;
}

export async function loadLastCompiledDemoSketch(id: string, token: string | null, signal: AbortSignal, before?: string): Promise<SketchPackage> {
  const sketchId = encodeURIComponent(id);
  const path = token ? `/api/public-demos/${encodeURIComponent(token)}/sketches/${sketchId}` : `/api/sketches/${sketchId}`;
  const params = new URLSearchParams({ lastCompiled: "1" });
  if (before) params.set("revision", before);
  const sketch = (await responseJson<{ sketch: SketchPackage }>(await fetch(`${path}?${params}`, { signal }))).sketch;
  const space = token ? "" : studioFromSketch(id);
  return prepareSketchIncludes(sketch, space ? await loadSpaceIncludes(space) : undefined);
}

export async function createDemo(input: Partial<import("./shaderlibrary/demoEditing").DemoDraft> & { space?: string } = {}): Promise<DemoRecord> {
  return (await responseJson<{ demo: DemoRecord }>(await fetch("/api/demos", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Untitled Demo", ...input }),
  }))).demo;
}

export async function updateDemo(id: string, input: Partial<Pick<DemoRecord, "extraAudio" | "render" | "audio" | "title" | "note" | "category" | "visibility" | "editableBy" | "sectionId" | "className" | "defaultDuration" | "fadeInDuration" | "fadeOutDuration" | "items">> & { restoreRevisionId?: string }, baseVersion?: number): Promise<DemoRecord> {
  return (await responseJson<{ demo: DemoRecord }>(await fetch(`/api/demos/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, ...(baseVersion === undefined ? {} : { baseVersion }) }),
  }))).demo;
}

export async function deleteDemo(id: string): Promise<void> {
  await responseJson(await fetch(`/api/demos/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function listDemoRevisions(id: string): Promise<Array<{ id: string; action: SketchRevision["action"]; createdAt: string; createdByName: string; saved: boolean }>> {
  return (await responseJson<{ revisions: Awaited<ReturnType<typeof listDemoRevisions>> }>(await fetch(`/api/demos/${encodeURIComponent(id)}/revisions`))).revisions;
}

export async function copyDemo(id: string, action: "fork" | "save_as", draft: import("./shaderlibrary/demoEditing").DemoDraft, revisionId?: string): Promise<DemoRecord> {
  return (await responseJson<{ demo: DemoRecord }>(await fetch(`/api/demos/${encodeURIComponent(id)}/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, draft, revisionId }) }))).demo;
}

export async function uploadDemoThumbnail(id: string, blob: Blob, manual = true): Promise<void> {
  await responseJson(await fetch(`/api/demos/${encodeURIComponent(id)}/thumbnail`, { method: "PUT", headers: { "Content-Type": blob.type, "X-Thumbnail-Manual": String(manual) }, body: blob }));
}

export async function listSelectableSketches(scope: "my" | "class" | "professor" = "class"): Promise<SketchSummary[]> {
  if (nativeSpace) return listSketches(scope);
  return (await responseJson<{ sketches: SketchSummary[] }>(await fetch(`/api/sketches?list=available&scope=${scope}`))).sketches;
}
