import type { SpaceRef } from "@atproto/lex-space";
import { spaceIncludeFilename, spaceIncludePrefix, referencedSpaceIncludes } from "../src/spaceIncludes";
import { spaceRequest } from "./atprotoSpaces";
import { studioMediaCollection } from "./studioSchema";
import { isMissingRecord, pageThrough, requireStudioAccess, spaceClient, studioWriters, StudioError, type StudioActor } from "./studioSpaces";
import { studioProfile } from "./studioClassroom";

type IncludeRecord = { $type: typeof studioMediaCollection; shaderInclude: true; name: string; source: string };

function isInclude(value: unknown): value is IncludeRecord {
  const file = value as Partial<IncludeRecord> | null;
  return !!file && file.$type === studioMediaCollection && file.shaderInclude === true &&
    typeof file.name === "string" && spaceIncludeFilename.test(file.name) && typeof file.source === "string";
}

async function includes(actor: StudioActor, ref: SpaceRef) {
  const writers = await pageThrough(async cursor => {
    const page = await studioWriters(actor, ref, cursor ?? null);
    return { items: page.writers, cursor: page.cursor };
  });
  const repos = [...new Set([ref.spaceDid, ...[actor.did, ...writers].sort()])];
  const client = spaceClient(actor, ref);
  const files = new Map<string, { name: string; source: string; editable: boolean; cid: string }>();
  for (const repo of repos) {
    const records = await pageThrough(async cursor => {
      try {
        const { body } = await client.listRecords({ repo: repo as SpaceRef["spaceDid"], collection: studioMediaCollection, limit: 50, cursor: cursor ?? undefined });
        return { items: body.records, cursor: body.cursor };
      } catch (error) {
        if (isMissingRecord(error)) return { items: [] };
        throw error;
      }
    });
    for (const { rkey, cid, value } of records) {
      if (!isInclude(value) || rkey !== `include.${value.name}` || files.has(value.name)) continue;
      files.set(value.name, { name: value.name, source: value.source, editable: repo === actor.did, cid });
    }
  }
  return [...files.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function studioIncludes(actor: StudioActor, ref: SpaceRef, method: string, input: Record<string, unknown>) {
  await requireStudioAccess(actor, ref);
  const profile = await studioProfile(actor, ref);
  if (method === "GET") return { files: await includes(actor, ref), writable: profile.role !== "visitor" };
  if (profile.role === "visitor") throw new StudioError("Editor access is required", 403);
  const name = input.name;
  if (typeof name !== "string" || !spaceIncludeFilename.test(name)) throw new StudioError("Use a filename with letters, numbers, underscores, or hyphens");
  if (method !== "DELETE" && (typeof input.source !== "string" || new TextEncoder().encode(input.source).length > 65_536)) {
    throw new StudioError("Shader files must fit within 64 KB", 413);
  }
  const rkey = `include.${name}`;
  if (method === "POST") {
    if ((await includes(actor, ref)).some(file => file.name === name)) throw new StudioError("A shader file with that name already exists", 409);
  } else {
    const { body } = await spaceClient(actor, ref).getRecord(studioMediaCollection, rkey, { repo: actor.did });
    if (!isInclude(body.value)) throw new StudioError("Shader file not found", 404);
    if (input.cid !== body.cid) throw new StudioError("This shader file changed. Reopen it before trying again.", 409);
  }
  const operation = method === "POST" ? "create" : method === "PATCH" ? "update" : "delete";
  const record = { $type: studioMediaCollection, shaderInclude: true, name, source: input.source };
  const result = await spaceRequest<{ results?: Array<{ cid?: string }> }>(actor.session, "com.atproto.space.applyWrites", { json: {
    space: ref.toString(), repo: actor.did, writes: [{
      $type: `com.atproto.space.applyWrites#${operation}`, collection: studioMediaCollection, rkey,
      ...(operation === "delete" ? {} : { value: record }),
    }],
  } });
  if (operation === "delete") return {};
  const cid = result.results?.[0]?.cid;
  if (cid) return { file: { name, source: input.source, editable: true, cid } };
  const { body } = await spaceClient(actor, ref).getRecord(studioMediaCollection, rkey, { repo: actor.did });
  if (!isInclude(body.value) || body.value.source !== input.source) throw new StudioError("This shader file changed. Reopen it before trying again.", 409);
  return { file: { name, source: input.source, editable: true, cid: body.cid } };
}

export async function publicationIncludes(actor: StudioActor, ref: SpaceRef, shader: string): Promise<Record<string, string> | undefined> {
  const pending = referencedSpaceIncludes(shader);
  if (!pending.length) return undefined;
  const available = new Map((await includes(actor, ref)).map(file => [spaceIncludePrefix + file.name, file.source]));
  const resolved: Record<string, string> = {};
  for (const name of pending) {
    const source = available.get(name);
    if (source === undefined || name in resolved) continue;
    resolved[name] = source;
    pending.push(...referencedSpaceIncludes(source));
  }
  return resolved;
}
