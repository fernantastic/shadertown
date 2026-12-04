import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import type { SpaceRef } from "@atproto/lex-space";
import type { CategoryRecord, OnlineUser, SectionRecord, SketchSummary } from "../src/online";
import { studioInfo } from "./studioSchema";
import { isMissingRecord, spaceClient, studioDetails, StudioError, type Did, type StudioActor } from "./studioSpaces";

export const defaultStudioSections: SectionRecord[] = [
  { id: "section-1", name: "Section 1" },
  { id: "section-2", name: "Section 2" },
];

type Category = CategoryRecord & { key: string; sortOrder: number };
type Catalog = { version: number; categories: Category[]; classes: string[]; sections: SectionRecord[] };
type Assignment = {
  role: OnlineUser["role"];
  displayName?: string;
  namedAt?: string;
  sectionId: string | null;
  className: string;
  handle?: string;
  createdAt: string;
};

export type ClassroomMetadata = {
  categoryKey?: string;
  visibility?: SketchSummary["visibility"];
  editableBy?: SketchSummary["editableBy"];
  sectionId?: string;
  className?: string;
};

const catalogs = new WeakMap<StudioActor, Map<string, Promise<Catalog>>>();
const profiles = new WeakMap<StudioActor, Map<string, Promise<OnlineUser>>>();

function cached<T>(cache: WeakMap<StudioActor, Map<string, Promise<T>>>, actor: StudioActor, key: string, load: () => Promise<T>) {
  let records = cache.get(actor);
  if (!records) cache.set(actor, records = new Map());
  let pending = records.get(key);
  if (!pending) {
    pending = load();
    records.set(key, pending);
  }
  return pending;
}

function clean(value: unknown, limit: number) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

async function classroomRecord<T>(actor: StudioActor, ref: SpaceRef, repo: Did, key: string) {
  try {
    const { body } = await spaceClient(actor, ref).getRecord(studioInfo, key, { repo });
    return body.value as unknown as T;
  } catch (error) {
    if (isMissingRecord(error)) return undefined;
    throw error;
  }
}

async function memberKey(did: Did) {
  return "member." + Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(did))),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

export function classroomCatalog(actor: StudioActor, ref: SpaceRef) {
  return cached(catalogs, actor, ref.toString(), async () => {
    const record = await classroomRecord<Partial<Catalog>>(actor, ref, ref.spaceDid, "classroom");
    return {
      version: record?.version ?? 0,
      categories: [...(record?.categories ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
      classes: record?.classes ?? [],
      sections: record?.sections ?? defaultStudioSections,
    };
  });
}

export async function saveClassroomCatalog(actor: StudioActor, ref: SpaceRef, input: Record<string, unknown>) {
  if (actor.did !== ref.spaceDid) throw new StudioError("Only the Space owner can change classroom settings", 403);
  await studioDetails(actor, ref);
  const old = await classroomCatalog(actor, ref);
  const catalog = { ...old, version: old.version + 1 };
  if (input.categories !== undefined) {
    if (!Array.isArray(input.categories) || input.categories.length > 100) throw new StudioError("Invalid categories");
    const seen = new Set<string>();
    const keys = new Set<string>();
    catalog.categories = input.categories.map((row, sortOrder) => {
      const id = clean(row?.id, 120), name = clean(row?.name, 120);
      const originalId = clean(row?.originalId, 120);
      const previous = originalId && old.categories.find(category => category.id === originalId);
      if (originalId && !previous) throw new StudioError("Categories changed. Reload them before saving.", 409);
      const key = previous ? previous.key : crypto.randomUUID();
      if (!id || !name || seen.has(id) || keys.has(key)) throw new StudioError("Each category needs a unique ID and a display name");
      seen.add(id);
      keys.add(key);
      return { id, name, key, sortOrder };
    });
  }
  if (input.classes !== undefined) {
    if (!Array.isArray(input.classes) || input.classes.length > 100) throw new StudioError("Invalid classes");
    catalog.classes = [...new Set(input.classes.map(name => clean(name, 80)).filter(Boolean))];
  }
  const value = { $type: studioInfo, ...catalog };
  try {
    await spaceRequest(actor.session, "com.atproto.space.applyWrites", { json: {
      space: ref.toString(), repo: actor.did, writes: [
        { $type: "com.atproto.space.applyWrites#create", collection: studioInfo, rkey: `classroom.${catalog.version}`, value },
        { $type: old.version ? "com.atproto.space.applyWrites#update" : "com.atproto.space.applyWrites#create",
          collection: studioInfo, rkey: "classroom", value },
      ],
    } });
  } catch (error) {
    if (error instanceof SpaceRequestError && error.code === "RecordAlreadyExists") {
      throw new StudioError("Classroom settings changed. Reload them before saving.", 409);
    }
    throw error;
  }
  catalogs.get(actor)?.delete(ref.toString());
  return catalog;
}

export async function readStudioAssignment(actor: StudioActor, ref: SpaceRef, did: Did) {
  return classroomRecord<Assignment>(actor, ref, ref.spaceDid, await memberKey(did));
}

export async function saveStudioAssignment(
  actor: StudioActor, ref: SpaceRef, did: Did, handle: string | undefined, write: boolean, input: Record<string, unknown>,
  setMembership?: () => Promise<unknown>,
) {
  if (actor.did !== ref.spaceDid) throw new StudioError("Only the Space owner can assign classroom roles", 403);
  const [old, catalog] = await Promise.all([readStudioAssignment(actor, ref, did), classroomCatalog(actor, ref)]);
  const role = did === ref.spaceDid ? "admin" : input.classroomRole ?? (write ? old?.role === "admin" ? "admin" : "student" : "visitor");
  if (role !== "admin" && role !== "student" && role !== "visitor") throw new StudioError("Choose a classroom role");
  const sectionId = input.sectionId === undefined ? old?.sectionId ?? null : clean(input.sectionId, 120) || null;
  const className = input.className === undefined
    ? catalog.classes.find(name => name === old?.className) ?? "" : clean(input.className, 80);
  if (sectionId && !catalog.sections.some(section => section.id === sectionId)) throw new StudioError("Section not found");
  if (className && !catalog.classes.includes(className)) throw new StudioError("Class not found");
  const now = new Date().toISOString();
  const assignment: Assignment = {
    createdAt: old?.createdAt ?? now, role, sectionId, className,
    ...(handle || old?.handle ? { handle: handle ?? old?.handle } : {}),
    ...(input.displayName !== undefined
      ? { displayName: clean(input.displayName, 120), namedAt: now }
      : old?.namedAt ? { displayName: old.displayName ?? "", namedAt: old.namedAt } : {}),
  };
  await setMembership?.();
  await spaceClient(actor, ref).putRecord({ $type: studioInfo, ...assignment }, await memberKey(did));
  profiles.get(actor)?.delete(ref.toString() + "|" + did);
}

export async function removeStudioAssignment(actor: StudioActor, ref: SpaceRef, did: Did) {
  try {
    await spaceClient(actor, ref).deleteRecord(studioInfo, await memberKey(did));
  } catch (error) {
    if (!isMissingRecord(error)) throw error;
  }
}

export function studioProfile(actor: StudioActor, ref: SpaceRef, did = actor.did) {
  const owned = did === ref.spaceDid;
  return cached(profiles, actor, ref.toString() + "|" + did, async (): Promise<OnlineUser> => {
    const [catalog, assignment, profile, identity] = await Promise.all([
      classroomCatalog(actor, ref), readStudioAssignment(actor, ref, did),
      classroomRecord<{ displayName?: string; namedAt?: string }>(actor, ref, did, "profile"),
      did === actor.did ? actor : actor.resolveIdentity(did, AbortSignal.timeout(2000)).catch(() => null),
    ]);
    const username = identity?.handle && identity.handle !== "handle.invalid" ? identity.handle : assignment?.handle ?? did;
    const section = catalog.sections.find(section => section.id === assignment?.sectionId);
    const displayName = (profile?.namedAt ?? "") > (assignment?.namedAt ?? "") ? profile?.displayName : assignment?.displayName;
    return {
      did, username, displayName: clean(displayName, 120) || username, studio: true, spaceOwner: owned,
      role: owned ? "admin" : assignment?.role ?? "student", sectionId: section?.id ?? null,
      sectionName: section?.name ?? null, className: catalog.classes.includes(assignment?.className ?? "") ? assignment!.className : "",
    };
  });
}

export async function updateStudioProfile(actor: StudioActor, ref: SpaceRef, value: unknown) {
  await studioDetails(actor, ref);
  const displayName = clean(value, 120);
  if (!displayName) throw new StudioError("Enter a display name");
  await spaceClient(actor, ref).putRecord({ $type: studioInfo, displayName, namedAt: new Date().toISOString() }, "profile");
  profiles.get(actor)?.delete(ref.toString() + "|" + actor.did);
  return studioProfile(actor, ref);
}

export function classroomFields(catalog: Catalog, item: ClassroomMetadata) {
  return {
    category: catalog.categories.find(category => category.key === item.categoryKey)?.id ?? "",
    sectionId: item.sectionId ?? null,
    sectionName: catalog.sections.find(section => section.id === item.sectionId)?.name ?? null,
    className: catalog.classes.includes(item.className ?? "") ? item.className! : "",
    visibility: item.visibility === "class" || item.visibility === "professor" ? item.visibility : "private" as const,
    editableBy: item.editableBy === "everyone" ? "everyone" as const : "only_me" as const,
  };
}

export function editClassroomFields(
  catalog: Catalog, user: OnlineUser, input: Record<string, unknown>, previous?: ClassroomMetadata, demo = false,
): Required<ClassroomMetadata> {
  const category = input.category === undefined ? undefined : clean(input.category, 120);
  const categoryKey = category === undefined ? previous?.categoryKey ?? "" : catalog.categories.find(item => item.id === category)?.key ?? "";
  if (category && !categoryKey) throw new StudioError("Category not found");
  const visibility = input.visibility ?? previous?.visibility ?? "private";
  if (visibility !== "private" && visibility !== "class" && visibility !== "professor") throw new StudioError("Invalid sharing option");
  if (input.visibility !== undefined && (visibility === "professor" && user.role !== "admin" || visibility !== "private" && user.role === "visitor")) {
    throw new StudioError("This sharing option is unavailable for your classroom role", 403);
  }
  const sectionId = user.role === "admin" && input.sectionId !== undefined
    ? clean(input.sectionId, 120) : previous?.sectionId ?? user.sectionId ?? "";
  const className = user.role === "admin" && input.className !== undefined
    ? clean(input.className, 80) : previous?.className ?? user.className;
  if (input.sectionId && sectionId && !catalog.sections.some(section => section.id === sectionId)) throw new StudioError("Section not found");
  if (input.className && className && !catalog.classes.includes(className)) throw new StudioError("Class not found");
  if (visibility === "class" && !sectionId && user.role !== "admin") throw new StudioError("Select a section before sharing to Class Showcase");
  const editableBy = demo ? "only_me" : input.editableBy ?? previous?.editableBy ?? "only_me";
  if (editableBy !== "only_me" && editableBy !== "everyone") throw new StudioError("Invalid editor selection");
  return { categoryKey, visibility, sectionId, className, editableBy };
}

export function classroomListed(user: OnlineUser, item: Pick<SketchSummary, "owned" | "sectionId" | "visibility">, list: "my" | "class" | "professor") {
  if (list === "my") return item.owned;
  if (list === "professor") return item.visibility === "professor";
  return item.visibility === "class" && (user.role === "admin" || item.sectionId === null || item.sectionId === user.sectionId);
}
