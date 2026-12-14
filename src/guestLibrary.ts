import type * as Online from "./online";
import { randomUUID } from "./uuid";

const profileKey = "shadertown:guest";
export const ownerKey = "shadertown:github:owner";
const githubProfileKey = (id: string) => `shadertown:github:profile:${id}`;

export function linkGitHub(account: { id: number; login: string }) {
  const id = String(account.id);
  const key = githubProfileKey(id);
  const existing = JSON.parse(localStorage.getItem(key) ?? "{}");
  if (existing.login !== account.login) {
    localStorage.setItem(key, JSON.stringify({ ...existing, login: account.login }));
  }
  localStorage.setItem(ownerKey, id);
}

export function profile(displayName?: string): Online.OnlineUser {
  const stored = JSON.parse(localStorage.getItem(profileKey) ?? "{}");
  const username = stored.username ?? `guest-${randomUUID()}`;
  if (!stored.username) localStorage.setItem(profileKey, JSON.stringify({ username }));
  // Keep the browser ID stable for draft keys; only the visible identity
  // changes. Each GitHub account has its own optional display-name override.
  const owner = localStorage.getItem(ownerKey);
  const key = owner ? githubProfileKey(owner) : profileKey;
  const identity = owner ? JSON.parse(localStorage.getItem(key) ?? "{}") : { ...stored, username };
  if (displayName !== undefined) {
    identity.displayName = displayName.trim();
    localStorage.setItem(key, JSON.stringify(identity));
  }
  const name = identity.displayName || identity.login || "Anonymous";
  return { username, githubLogin: identity.login, displayName: name, guest: true, role: "student", sectionId: null, sectionName: null, className: "" };
}

export type Project = Online.SketchPackage | Online.DemoRecord;
type Revision = { projectId: string; snapshot: Project; info: Online.SketchRevision };
let connection: Promise<IDBDatabase> | undefined;

function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("shadertown-guest", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "id" });
      request.result.createObjectStore("history", { keyPath: "info.id" }).createIndex("project", "projectId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Keep the read, version check, snapshot and current project in one transaction
// so concurrent tabs cannot silently discard a demo edit or orphan a revision.
async function transaction<T>(mode: IDBTransactionMode, work: (projects: IDBObjectStore, history: IDBObjectStore) => Promise<T>) {
  const tx = (await database()).transaction(["projects", "history"], mode);
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Local storage transaction aborted"));
  });
  try {
    const result = await work(tx.objectStore("projects"), tx.objectStore("history"));
    await done;
    if (mode === "readwrite") window.dispatchEvent(new Event("shadertown:local-change"));
    return result;
  } catch (error) {
    try { tx.abort(); } catch { /* already finished */ }
    await done.catch(() => {});
    throw error;
  }
}

export async function projects() {
  const rows: Project[] = await transaction("readonly", store => read(store.getAll()));
  return rows.map(normalizeSharing).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

// Before unlisted links existed, the local link field held a gallery URL.
// Keep that publication live, but never offer its URL as an unlisted link.
function normalizeSharing(project: Project) {
  if (project.publicLink && /^\/(?:sketch|demo)\/gallery-(?!link-)/.test(project.publicLink)) {
    project.publicLink = null;
    project.hasPublicLink = false;
  }
  return project;
}

export function isSketch(project: Project): project is Online.SketchPackage {
  return "shader" in project;
}

// A local save can complete while a GitHub read is in flight. Compare again
// inside the transaction rather than overwriting work since the sync started.
export function restore(project: Project, expected?: Project) {
  return transaction("readwrite", async (store, history) => {
    const latest = await read(store.get(project.id));
    if (JSON.stringify(latest && normalizeSharing(latest)) !== JSON.stringify(expected)) throw new Error("Local project changed. Sync again.");
    if (!project.revisionId || typeof project.title !== "string" || typeof project.updatedAt !== "string"
      || (isSketch(project) ? typeof project.shader !== "string" : !Array.isArray(project.items))) {
      throw new Error("Invalid Shadertown project in Gist.");
    }
    const previous: Revision | undefined = await read(history.get(project.revisionId));
    if (previous && previous.projectId !== project.id) throw new Error("Conflicting revision ID.");
    store.put(project);
    if (!previous) record(history, project, "restore");
  });
}

async function current(store: IDBObjectStore, id: string): Promise<Project> {
  const project = await read(store.get(id));
  if (!project) throw new Error("Project not found in this browser.");
  return normalizeSharing(project);
}

async function snapshot(history: IDBObjectStore, id: string, revision: string): Promise<Project> {
  const row: Revision = await read(history.get(revision));
  if (row?.projectId !== id) throw new Error("Revision not found.");
  return row.snapshot;
}

export function load(id: string, revision?: string | null) {
  return transaction("readonly", async (store, history) => {
    const latest = await current(store, id);
    if (!revision) return latest;
    return { ...await snapshot(history, id, revision), historical: true, canRestore: true,
      ...(!isSketch(latest) && { editVersion: latest.editVersion }) };
  });
}

export async function revisions(id: string) {
  return transaction("readonly", async (store, history) => {
    const latest = await current(store, id);
    const rows: Revision[] = await read(history.index("project").getAll(id));
    const saved = isSketch(latest) ? latest.savedRevisionId : latest.revisionId;
    return rows.map(({ info }) => ({ ...info, saved: info.id === saved }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  });
}

function record(history: IDBObjectStore, project: Project, action: Online.SketchRevision["action"],
  sourceRevisionId?: string, trigger?: Online.SketchRevision["trigger"]) {
  const info: Online.SketchRevision = {
    id: project.revisionId!, action, sourceRevisionId: sourceRevisionId ?? null, trigger: trigger ?? null,
    kind: isSketch(project) ? project.revisionKind : action === "create" ? "create" : "manual",
    createdAt: project.updatedAt, createdByName: profile().displayName, compiled: trigger === "compile",
    saved: true, thumbnailUrl: project.thumbnailUrl,
  };
  history.add({ projectId: project.id, snapshot: project, info });
}

function metadata(input: Partial<Online.SketchSummary | Online.DemoRecord>) {
  const now = new Date().toISOString();
  return {
    id: input.id ?? randomUUID(), title: input.title ?? "Untitled Demo", note: input.note ?? "",
    category: input.category ?? "", ownerName: profile().displayName, className: "", sectionId: null,
    sectionName: null, visibility: "private" as const, editableBy: "only_me" as const,
    owned: true, editable: true, manageable: true, thumbnailUrl: "", publicLink: null, hasPublicLink: false,
    createdAt: now, updatedAt: now, savedAt: now, revisionId: randomUUID(),
  };
}

function newSketch(input: Parameters<typeof Online.createSketch>[0]) {
  const base = metadata(input);
  const sketch: Online.SketchPackage = {
    ...base, shader: input.shader, tweaks: (input.tweaks ?? {}) as Online.SketchPackage["tweaks"],
    revisionCreatedAt: base.createdAt, revisionKind: "create", savedRevisionId: base.revisionId,
    historical: false, purpose: null, room: null, isDraft: input.isDraft ?? false,
    sourceSketchId: input.sourceSketchId ?? null, sourceSketchTitle: input.sourceTitle ?? null,
    sourceSketchType: input.sourceType ?? null, provenance: input.sourceSketchId ? [{
      ancestorId: input.sourceSketchId, depth: 1, sourceType: input.sourceType ?? "online",
      title: input.sourceTitle ?? "", ownerName: input.sourceOwnerName ?? "",
      sourceCreatedAt: input.sourceCreatedAt ?? null, forkedAt: base.createdAt,
    }] : [],
  };
  return sketch;
}

export function createSketch(input: Parameters<typeof Online.createSketch>[0]) {
  const sketch = newSketch(input);
  return transaction("readwrite", async (store, history) => {
    store.add(sketch);
    record(history, sketch, input.action ?? "create", input.sourceRevisionId);
    return sketch;
  });
}

export function saveRevision(id: string, input: Parameters<typeof Online.saveRevision>[1]) {
  return transaction("readwrite", async (store, history) => {
    const sketch = await current(store, id);
    if (!isSketch(sketch)) throw new Error("Expected a sketch.");
    const source = input.action === "restore" && input.sourceRevisionId
      ? await snapshot(history, id, input.sourceRevisionId) : sketch;
    if (!isSketch(source)) throw new Error("Invalid sketch revision.");
    sketch.shader = input.shader ?? source.shader;
    sketch.tweaks = (input.tweaks ?? source.tweaks) as Online.SketchPackage["tweaks"];
    sketch.revisionKind = input.kind;
    sketch.revisionId = randomUUID();
    sketch.updatedAt = sketch.revisionCreatedAt = new Date().toISOString();
    if (input.kind === "manual") {
      sketch.savedAt = sketch.updatedAt;
      sketch.savedRevisionId = sketch.revisionId;
      sketch.isDraft = false;
    }
    store.put(sketch);
    record(history, sketch, input.action, input.sourceRevisionId, input.trigger);
    return { id: sketch.revisionId, unchanged: false };
  });
}

// A saved remix must still play after the original publication is removed.
// Fetch first, then commit all referenced shaders with the demo atomically.
async function localize(items: Online.DemoItem[] | undefined) {
  const copies = new Map<string, Online.SketchPackage>();
  for (const { sketchId } of items ?? []) {
    if (!sketchId?.startsWith("gallery-") || copies.has(sketchId)) continue;
    const source = await (await import("./githubSync")).galleryProject(sketchId);
    if (!isSketch(source)) throw new Error("Missing gallery shader.");
    copies.set(sketchId, newSketch({
      shader: source.shader, tweaks: source.tweaks, title: source.title,
      sourceSketchId: source.id, sourceOwnerName: source.ownerName, sourceTitle: source.title, sourceType: "online",
    }));
  }
  return (store: IDBObjectStore, history: IDBObjectStore) => {
    for (const copy of copies.values()) {
      store.add(copy);
      record(history, copy, "fork");
    }
    return items?.map(item => ({ ...item, sketchId: copies.get(item.sketchId ?? "")?.id ?? item.sketchId }));
  };
}

export async function createDemo(input: Parameters<typeof Online.createDemo>[0], action: "create" | "fork" | "save_as" = "create", sourceDemoId?: string, sourceRevisionId?: string) {
  const commitItems = await localize(input?.items);
  const demo: Online.DemoRecord = {
    items: [], defaultDuration: 5, ...input, ...metadata(input ?? {}), editVersion: 1,
    sourceDemoId, sourceRevisionId, canRestore: true,
  };
  return transaction("readwrite", async (store, history) => {
    demo.items = commitItems(store, history) ?? [];
    store.add(demo);
    record(history, demo, action, sourceRevisionId);
    return demo;
  });
}

export async function updateDemo(id: string, input: Parameters<typeof Online.updateDemo>[1], version?: number) {
  const commitItems = await localize(input.items);
  return transaction("readwrite", async (store, history) => {
    const demo = await current(store, id);
    if (isSketch(demo)) throw new Error("Expected a demo.");
    if (version !== undefined && version !== demo.editVersion) throw new Error("Demo changed in another tab. Reload before saving.");
    const { restoreRevisionId, ...changes } = input;
    const source = restoreRevisionId ? await snapshot(history, id, restoreRevisionId) : demo;
    if (isSketch(source)) throw new Error("Invalid demo revision.");
    const now = new Date().toISOString();
    const updated: Online.DemoRecord = {
      ...source, ...changes, visibility: "private", editableBy: "only_me", revisionId: randomUUID(),
      items: commitItems(store, history) ?? source.items,
      editVersion: (demo.editVersion ?? 0) + 1, updatedAt: now, savedAt: now,
    };
    store.put(updated);
    record(history, updated, restoreRevisionId ? "restore" : "save", restoreRevisionId);
    return updated;
  });
}

export function updateSketch(id: string, changes: Parameters<typeof Online.updateSketch>[1]) {
  return transaction("readwrite", async store => {
    const sketch = await current(store, id);
    if (!isSketch(sketch)) throw new Error("Expected a sketch.");
    Object.assign(sketch, changes, { visibility: "private", editableBy: "only_me", updatedAt: new Date().toISOString() });
    store.put(sketch);
    return sketch;
  });
}

export function thumbnail(id: string, input: Parameters<typeof Online.saveThumbnail>[1], manual?: boolean) {
  return transaction("readwrite", async (store, history) => {
    const project = await current(store, id);
    if (input.canonicalDataUrl) {
      project.thumbnailUrl = input.canonicalDataUrl;
      if (!isSketch(project)) project.thumbnailManual = manual;
      store.put(project);
    }
    if (input.revisionDataUrl && input.revisionId) {
      const row: Revision = await read(history.get(input.revisionId));
      if (row?.projectId === id) {
        row.info.thumbnailUrl = row.snapshot.thumbnailUrl = input.revisionDataUrl;
        history.put(row);
      }
    }
  });
}

export function remove(id: string) {
  return transaction("readwrite", async (store, history) => {
    const project = await current(store, id);
    if (project.hasPublicLink) throw new Error("Remove the public link before deleting this project.");
    for (const key of await read(history.index("project").getAllKeys(id))) history.delete(key);
    store.delete(id);
  });
}

export function publication(id: string, publicLink: string | null) {
  return transaction("readwrite", async store => {
    const project = await read(store.get(id));
    if (!project) return; // Imported gallery entry with no local copy.
    project.publicLink = publicLink;
    project.hasPublicLink = Boolean(publicLink);
    store.put(project);
  });
}
