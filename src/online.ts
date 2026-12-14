import site from "../site.config.json" with { type: "json" };
import type { PublicShowcase, ShowcaseCatalogItem, ShowcaseConfig } from "./showcaseConfig";

import * as Guest from "./guestLibrary";

export type SketchList = "my" | "class" | "professor" | "rooms";

export interface MultiuserRoomSummary {
  id: string;
}

export interface OnlineUser {
  guest?: boolean;
  githubLogin?: string;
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
  if (!response.ok) throw new Error(data.error ?? response.statusText);
  return data;
}

let session: Promise<OnlineUser> | undefined;

export function me(): Promise<OnlineUser> {
  return session ??= resolveUser();
}

async function resolveUser(): Promise<OnlineUser> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("/api/auth/me", { signal: controller.signal });
    if (response.status === 401) return Guest.profile();
    return (await responseJson<{ user: OnlineUser }>(response)).user ?? Guest.profile();
  } catch {
    return Guest.profile();
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function login(username: string, password: string): Promise<OnlineUser> {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const user = (await responseJson<{ user: OnlineUser }>(response)).user;
  session = Promise.resolve(user);
  return user;
}

export async function logout(): Promise<void> {
  await responseJson(await fetch("/api/auth/logout", { method: "POST" }));
  session = undefined;
}

export async function refreshGuestProfile(displayName?: string): Promise<OnlineUser> {
  const user = await me();
  if (user.guest) {
    Object.assign(user, Guest.profile(displayName));
    window.dispatchEvent(new CustomEvent("shadertown:profile", { detail: user }));
  }
  return user;
}

export async function updateProfile(displayName: string): Promise<OnlineUser> {
  if ((await me()).guest) return refreshGuestProfile(displayName);
  const response = await fetch("/api/auth/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ displayName }),
  });
  return (await responseJson<{ user: OnlineUser }>(response)).user;
}

export async function listSketches(list: SketchList, options?: RequestInit): Promise<SketchSummary[]> {
  if (list === "rooms") return listRooms();
  if ((await me()).guest) {
    if (list === "class" || list === "professor") return (await (await import("./githubSync")).galleryList("sketch", list === "professor")) as SketchSummary[];
    return list === "my" ? (await Guest.projects()).filter(Guest.isSketch) : [];
  }
  const response = await fetch(`/api/sketches?list=${encodeURIComponent(list)}`, options);
  return (await responseJson<{ sketches: SketchSummary[] }>(response)).sketches;
}

export async function listRooms(): Promise<SketchSummary[]> {
  if ((await me()).guest) return [];
  const response = await fetch("/api/rooms");
  return (await responseJson<{ rooms: SketchSummary[] }>(response)).rooms;
}

export async function deleteRoom(roomId: string): Promise<void> {
  await responseJson(await fetch(`/api/rooms/${encodeURIComponent(roomId)}`, { method: "DELETE" }));
}

export async function loadSketch(id: string, revisionId?: string, options?: RequestInit): Promise<SketchPackage> {
  if (id.startsWith("gallery-")) {
    const project = await (await import("./githubSync")).galleryProject(id);
    if (!Guest.isSketch(project)) throw new Error("Expected a sketch.");
    return project;
  }
  if ((await me()).guest) {
    const project = await Guest.load(id, revisionId);
    if (!Guest.isSketch(project)) throw new Error("Expected a sketch.");
    return project;
  }
  const query = revisionId ? `?revision=${encodeURIComponent(revisionId)}` : "";
  const response = await fetch(`/api/sketches/${encodeURIComponent(id)}${query}`, options);
  return (await responseJson<{ sketch: SketchPackage }>(response)).sketch;
}

export async function loadPublicSketch(slug: string, options?: RequestInit): Promise<SketchPackage> {
  const response = await fetch(`/api/public/${encodeURIComponent(slug)}`, options);
  return (await responseJson<{ sketch: SketchPackage }>(response)).sketch;
}

export async function createPublicLink(id: string, kind: import("./publicLinks").ShareKind = "sketch"): Promise<string> {
  if ((await me()).guest) return (await import("./githubSync")).shareSnapshot(id, "links");
  const response = await fetch(`/api/${kind === "demo" ? "demos" : "sketches"}/${encodeURIComponent(id)}/public-link`, { method: "POST" });
  return (await responseJson<{ publicLink: string }>(response)).publicLink;
}

export async function revokePublicLink(id: string, kind: import("./publicLinks").ShareKind = "sketch"): Promise<void> {
  if ((await me()).guest) {
    await (await import("./githubSync")).shareSnapshot(id, "links", true);
    return;
  }
  await responseJson(await fetch(`/api/${kind === "demo" ? "demos" : "sketches"}/${encodeURIComponent(id)}/public-link`, { method: "DELETE" }));
}

export async function loadShowcaseConfig(): Promise<ShowcaseConfig & { catalog: ShowcaseCatalogItem[] }> {
  return responseJson(await fetch("/api/admin/showcase/config"));
}

export async function checkShowcaseVideo(shortId: string): Promise<{ status: "ready" | "missing" | "invalid" }> {
  return responseJson(await fetch(`/api/admin/showcase/video-check?demo=${encodeURIComponent(shortId)}`));
}

export async function saveShowcaseConfig(config: ShowcaseConfig): Promise<{ version: number }> {
  return responseJson(await fetch("/api/admin/showcase/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(config),
  }));
}

const showcaseLinkEndpoint = "/api/admin/showcase/public-link";

export async function showcasePublicLink(): Promise<string | null> {
  return (await responseJson<{ publicLink: string | null }>(await fetch(showcaseLinkEndpoint))).publicLink;
}

export async function createShowcasePublicLink(): Promise<string> {
  const { publicLink } = await responseJson<{ publicLink: string | null }>(await fetch(showcaseLinkEndpoint, { method: "POST" }));
  if (!publicLink) throw new Error("Could not create public link");
  return publicLink;
}

export async function revokeShowcasePublicLink(): Promise<void> {
  await responseJson(await fetch(showcaseLinkEndpoint, { method: "DELETE" }));
}

export async function loadPublicShowcase(token: string): Promise<PublicShowcase> {
  const response = await fetch(`/api/public-showcase?public=${encodeURIComponent(token)}`);
  return responseJson(response);
}

export async function createSketch(input: {
  id?: string;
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
  if ((await me()).guest) return Guest.createSketch(input);
  const response = await fetch("/api/sketches", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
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
    trigger?: "compile" | "tweak_change" | "periodic" | "collaboration_periodic";
  },
): Promise<{ id: string; unchanged: boolean }> {
  if ((await me()).guest) return Guest.saveRevision(id, input);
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
  if ((await me()).guest) return Guest.updateSketch(id, input);
  const response = await fetch(`/api/sketches/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return (await responseJson<{ sketch: SketchSummary }>(response)).sketch;
}

export async function deleteSketch(id: string): Promise<void> {
  if ((await me()).guest) return Guest.remove(id);
  await responseJson(await fetch(`/api/sketches/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function saveThumbnail(
  id: string,
  input: { canonicalDataUrl?: string; revisionDataUrl?: string; revisionId?: string },
): Promise<void> {
  if ((await me()).guest) return Guest.thumbnail(id, input);
  await responseJson(await fetch(`/api/sketches/${encodeURIComponent(id)}/thumbnail`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function listRevisions(id: string): Promise<SketchRevision[]> {
  if ((await me()).guest) return Guest.revisions(id);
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
  section_id: string | null;
  section_name: string | null;
  class: string;
  created_at: string;
}

export async function sections(): Promise<SectionRecord[]> {
  if ((await me()).guest) return [];
  const response = await fetch("/api/sections");
  return (await responseJson<{ sections: SectionRecord[] }>(response)).sections;
}

export async function categories(): Promise<CategoryRecord[]> {
  if ((await me()).guest) {
    // An unavailable gallery must not block opening a local project.
    return fetch("/api/github/categories").then(responseJson<CategoryRecord[]>).catch(() => []);
  }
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
  if ((await me()).guest) return [];
  return (await responseJson<{ classes: string[] }>(await fetch("/api/classes"))).classes;
}

export async function updateClassOrder(classes: string[]): Promise<string[]> {
  return (await responseJson<{ classes: string[] }>(await fetch("/api/admin/classes", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ classes }),
  }))).classes;
}

export async function updateCategoryOrder(categories: Array<{ id: string; originalId: string; name: string }>): Promise<CategoryRecord[]> {
  return (await responseJson<{ categories: CategoryRecord[] }>(await fetch("/api/admin/categories", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ categories }),
  }))).categories;
}

export async function createUser(input: {
  username: string;
  displayName: string;
  password: string;
  role: "student" | "admin" | "visitor";
  sectionId: string | null;
  className?: string;
}): Promise<void> {
  await responseJson(await fetch("/api/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function updateStudent(id: string, input: {
  username: string;
  displayName: string;
  password?: string;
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

export async function listDemos(options?: RequestInit): Promise<DemoRecord[]> {
  if ((await me()).guest) return (await Guest.projects()).filter((project): project is DemoRecord => !Guest.isSketch(project));
  return (await responseJson<{ demos: DemoRecord[] }>(await fetch("/api/demos", options))).demos;
}

export async function loadDemo(id: string, token?: string | null, revisionId?: string | null, options?: RequestInit): Promise<DemoRecord> {
  if (!token && id.startsWith("gallery-")) {
    const project = await (await import("./githubSync")).galleryProject(id);
    if (Guest.isSketch(project)) throw new Error("Expected a demo.");
    return project;
  }
  if (!token && (await me()).guest) {
    const project = await Guest.load(id, revisionId);
    if (Guest.isSketch(project)) throw new Error("Expected a demo.");
    return project;
  }
  const path = token ? `/api/public-demos/${encodeURIComponent(token)}` : `/api/demos/${encodeURIComponent(id)}${revisionId ? `?revision=${encodeURIComponent(revisionId)}` : ""}`;
  return (await responseJson<{ demo: DemoRecord }>(await fetch(path, options))).demo;
}

export async function loadDemoSketch(token: string, id: string): Promise<SketchPackage | null> {
  return (await responseJson<{ sketch: SketchPackage | null }>(await fetch(`/api/public-demos/${encodeURIComponent(token)}/sketches/${encodeURIComponent(id)}`))).sketch;
}

export async function loadLastCompiledDemoSketch(id: string, token: string | null, signal: AbortSignal, before?: string): Promise<SketchPackage> {
  if (!token && (await me()).guest) {
    const history = await Guest.revisions(id);
    const previous = history.slice(before ? history.findIndex(row => row.id === before) + 1 : 0).find(row => row.compiled);
    if (!previous) throw new Error("No earlier compiled revision.");
    return loadSketch(id, previous.id);
  }
  const sketchId = encodeURIComponent(id);
  const path = token ? `/api/public-demos/${encodeURIComponent(token)}/sketches/${sketchId}` : `/api/sketches/${sketchId}`;
  const params = new URLSearchParams({ lastCompiled: "1" });
  if (before) params.set("revision", before);
  return (await responseJson<{ sketch: SketchPackage }>(await fetch(`${path}?${params}`, { signal }))).sketch;
}

export async function createDemo(input: Partial<import("./shaderlibrary/demoEditing").DemoDraft> = {}): Promise<DemoRecord> {
  if ((await me()).guest) return Guest.createDemo(input);
  return (await responseJson<{ demo: DemoRecord }>(await fetch("/api/demos", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: "Untitled Demo", ...input }),
  }))).demo;
}

export async function updateDemo(id: string, input: Partial<Pick<DemoRecord, "extraAudio" | "render" | "audio" | "title" | "note" | "category" | "visibility" | "editableBy" | "sectionId" | "className" | "defaultDuration" | "fadeInDuration" | "fadeOutDuration" | "items">> & { restoreRevisionId?: string }, baseVersion?: number): Promise<DemoRecord> {
  if ((await me()).guest) return Guest.updateDemo(id, input, baseVersion);
  return (await responseJson<{ demo: DemoRecord }>(await fetch(`/api/demos/${encodeURIComponent(id)}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, ...(baseVersion === undefined ? {} : { baseVersion }) }),
  }))).demo;
}

export async function deleteDemo(id: string): Promise<void> {
  if ((await me()).guest) return Guest.remove(id);
  await responseJson(await fetch(`/api/demos/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function listDemoRevisions(id: string): Promise<Array<{ id: string; action: SketchRevision["action"]; createdAt: string; createdByName: string; saved: boolean }>> {
  if ((await me()).guest) return Guest.revisions(id);
  return (await responseJson<{ revisions: Awaited<ReturnType<typeof listDemoRevisions>> }>(await fetch(`/api/demos/${encodeURIComponent(id)}/revisions`))).revisions;
}

export async function copyDemo(id: string, action: "fork" | "save_as", draft: import("./shaderlibrary/demoEditing").DemoDraft, revisionId?: string): Promise<DemoRecord> {
  if ((await me()).guest) return Guest.createDemo(draft, action, id, revisionId);
  return (await responseJson<{ demo: DemoRecord }>(await fetch(`/api/demos/${encodeURIComponent(id)}/copy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, draft, revisionId }) }))).demo;
}

export async function uploadDemoThumbnail(id: string, blob: Blob, manual = true): Promise<void> {
  if ((await me()).guest) {
    const canonicalDataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return Guest.thumbnail(id, { canonicalDataUrl }, manual);
  }
  await responseJson(await fetch(`/api/demos/${encodeURIComponent(id)}/thumbnail`, { method: "PUT", headers: { "Content-Type": blob.type, "X-Thumbnail-Manual": String(manual) }, body: blob }));
}

export async function listSelectableSketches(scope: "my" | "class" | "professor" = "class"): Promise<SketchSummary[]> {
  if ((await me()).guest) return listSketches(scope);
  return (await responseJson<{ sketches: SketchSummary[] }>(await fetch(`/api/sketches?list=available&scope=${scope}`))).sketches;
}
