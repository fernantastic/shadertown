import { asStringFormat } from "@atproto/lex-schema";
import { ScopePermissions } from "@atproto/oauth-scopes";
import type { SpaceRef } from "@atproto/lex-space";
import { studioBuiltInGroups, type StudioGroup } from "../src/studioGroups";
import { SpaceRequestError, spaceRequest } from "./atprotoSpaces";
import { studioGroup, studioGroupEntry, studioSketch } from "./studioSchema";
import { encodeTarget, getSketch, parseTarget } from "./studioSketches";
import { isMissingRecord, pageThrough, spaceClient, requireStudioAccess, StudioError, type StudioActor } from "./studioSpaces";

type GroupRecord = { $type: typeof studioGroup; title: string; position: number };
const customKey = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const builtIn = (id: string) => studioBuiltInGroups.some(group => group.id === id);

function parseShaderUri(ref: SpaceRef, uri: unknown) {
  const prefix = ref.toString() + "/";
  if (typeof uri !== "string" || !uri.startsWith(prefix)) return;
  const [repo, collection, key, extra] = uri.slice(prefix.length).split("/");
  if (collection !== studioSketch || !key || extra !== undefined) return;
  try {
    return { ref, repo: asStringFormat(repo, "did"), key: asStringFormat(key, "record-key") };
  } catch { return; }
}

async function records(actor: StudioActor, ref: SpaceRef, collection: typeof studioGroup | typeof studioGroupEntry) {
  const client = spaceClient(actor, ref);
  return pageThrough(async cursor => {
    try {
      const { body } = await client.listRecords({ repo: ref.spaceDid, collection, limit: 50, cursor });
      return { items: body.records, cursor: body.cursor };
    } catch (error) {
      if (!cursor && isMissingRecord(error)) return { items: [] };
      throw error;
    }
  });
}

async function customGroups(actor: StudioActor, ref: SpaceRef) {
  return (await records(actor, ref, studioGroup)).flatMap(({ rkey, value }) => {
    const row = value as Partial<GroupRecord> | undefined;
    return customKey.test(rkey) && row?.$type === studioGroup && typeof row.title === "string" &&
      typeof row.position === "number" && Number.isSafeInteger(row.position) && row.position >= 0
      ? [{ id: rkey, record: row as GroupRecord }] : [];
  }).sort((a, b) => a.record.position - b.record.position || a.id.localeCompare(b.id));
}

async function listGroups(actor: StudioActor, ref: SpaceRef) {
  const [custom, entries] = await Promise.all([customGroups(actor, ref), records(actor, ref, studioGroupEntry)]);
  const groups = new Map<string, StudioGroup>();
  for (const group of studioBuiltInGroups) groups.set(group.id, { ...group, builtIn: true, sketches: [] });
  for (const { id, record } of custom) groups.set(id, { id, title: record.title, builtIn: false, sketches: [] });
  const seen = new Map<string, Set<string>>();
  for (const { value } of entries) {
    if (value?.$type !== studioGroupEntry || typeof value.group !== "string") continue;
    const group = groups.get(value.group);
    const target = parseShaderUri(ref, value.shader);
    if (!group || !target) continue;
    const id = encodeTarget(target);
    const ids = seen.get(group.id) ?? new Set<string>();
    seen.set(group.id, ids);
    if (!ids.has(id)) group.sketches.push(id);
    ids.add(id);
  }
  return { groups: Array.from(groups.values()) };
}

function groupTitle(value: unknown) {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title || title.length > 80) throw new StudioError("Enter a Group name up to 80 characters");
  return title;
}

export async function studioGroups(actor: StudioActor, ref: SpaceRef, method: string, input: Record<string, unknown>) {
  if (method !== "GET" && (method !== "POST" || ref.spaceDid !== actor.did)) {
    throw new StudioError("Only the Space owner can manage Groups", 403);
  }
  await requireStudioAccess(actor, ref);
  if (method === "GET") return listGroups(actor, ref);

  const space = ref.toString();
  const id = typeof input.group === "string" ? input.group : "";
  const action = input.action;
  const collection = action === "assign" || action === "unassign" ? studioGroupEntry : studioGroup;
  const permission = action === "create" ? "create" : action === "remove" || action === "unassign" ? "delete" : action === "assign" ? "create" : "update";
  const { scope } = await actor.session.getTokenInfo();
  if (!new ScopePermissions(scope).allowsSpace(ref, { action: permission, collection })) {
    throw new StudioError("Log out and sign in again to grant Group management access.", 403);
  }
  const custom = await customGroups(actor, ref);
  const index = custom.findIndex(group => group.id === id);
  const current = custom[index];
  const put = (collection: string, rkey: string, record: object) =>
    spaceRequest(actor.session, "com.atproto.space.putRecord", { json: { space, repo: actor.did, collection, rkey, record } });
  const updateGroups = (groups: { id: string; record: GroupRecord }[]) =>
    spaceRequest(actor.session, "com.atproto.space.applyWrites", {
      json: {
        space, repo: actor.did,
        writes: groups.map(group => ({
          $type: "com.atproto.space.applyWrites#update", collection: studioGroup, rkey: group.id, value: group.record,
        })),
      },
    });
  const remove = (collection: string, rkey: string) =>
    spaceRequest(actor.session, "com.atproto.space.deleteRecord", { json: { space, repo: actor.did, collection, rkey } });

  try {
    if (action === "create") {
      if (!customKey.test(id)) throw new StudioError("Invalid Group key");
      if (!current) {
        const record = { $type: studioGroup, title: groupTitle(input.title), position: (custom.at(-1)?.record.position ?? 0) + 1 };
        await spaceRequest(actor.session, "com.atproto.space.createRecord", { json: { space, repo: actor.did, collection: studioGroup, rkey: id, record } })
          .catch(error => {
            if (!(error instanceof SpaceRequestError) || error.code !== "RecordAlreadyExists") throw error;
          });
      }
    } else if (action === "assign" || action === "unassign") {
      if (!current && !builtIn(id)) throw new StudioError("Group not found", 404);
      const target = parseTarget(typeof input.sketch === "string" ? input.sketch : "");
      if (target.ref.toString() !== space) throw new StudioError("Choose a shader from this Space");
      const shader = `${space}/${target.repo}/${studioSketch}/${target.key}`;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${id}\n${shader}`));
      const key = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      if (action === "assign") {
        await getSketch(actor, target);
        await put(studioGroupEntry, key, { $type: studioGroupEntry, group: id, shader });
      } else {
        await remove(studioGroupEntry, key).catch(error => {
          if (!isMissingRecord(error)) throw error;
        });
      }
    } else {
      if (builtIn(id)) throw new StudioError("Built-in Groups have fixed names and positions");
      if (!current) throw new StudioError("Group not found", 404);
      if (action === "rename") {
        await updateGroups([{ id, record: { ...current.record, title: groupTitle(input.title) } }]);
      } else if (action === "remove") {
        // Assignment records are ignored once their Group is gone. Newly created Groups always get new keys.
        await remove(studioGroup, id);
      } else if (action === "move") {
        if (input.direction !== "up" && input.direction !== "down") throw new StudioError("Choose a direction");
        const other = custom[index + (input.direction === "up" ? -1 : 1)];
        if (other) {
          const reordered = custom.slice();
          const otherIndex = reordered.indexOf(other);
          [reordered[index], reordered[otherIndex]] = [other, current];
          await updateGroups(reordered.flatMap((group, rank) => group.record.position === rank + 1 ? [] : [{
            id: group.id, record: { ...group.record, position: rank + 1 },
          }]));
        }
      } else {
        throw new StudioError("Unknown Group action");
      }
    }
  } catch (error) {
    if (error instanceof SpaceRequestError && (error.status === 401 || error.status === 403)) {
      throw new StudioError("Log out and sign in again to grant Group management access.", 403);
    }
    throw error;
  }
  return { ok: true };
}
