import { SpaceClient, type SpaceRef } from "@atproto/lex-space";
import type { OAuthSession } from "@atproto/oauth-client";
import { type restoreStudioSession } from "./atprotoAuth";
import { spaceRequest, SpaceRequestError } from "./atprotoSpaces";
import { studioAccountType, studioInfo, studioLink, studioRef, studioSchema, studioType } from "./studioSchema";

export type StudioActor = NonNullable<Awaited<ReturnType<typeof restoreStudioSession>>>;
export type Did = SpaceRef["spaceDid"];

export class StudioError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export function asStudioRef(value: unknown): SpaceRef {
  try {
    if (typeof value !== "string" || value.length > 2300) throw new TypeError();
    return studioRef(value);
  } catch {
    throw new StudioError("Enter a Shadertown Space link");
  }
}

export function spaceClient(actor: StudioActor, ref: SpaceRef) {
  return SpaceClient.openSpace(studioSchema, ref, { agent: actor.session, fetch: actor.fetch });
}

export function isMissingRecord(error: unknown): boolean {
  return error instanceof Object && "error" in error && ["RecordNotFound", "RepoNotFound"].includes(String(error.error))
    || error instanceof SpaceRequestError && ["RecordNotFound", "RepoNotFound"].includes(error.code);
}

export async function pageThrough<T>(
  get: (cursor?: string) => Promise<{ items: T[]; cursor?: string }>,
): Promise<T[]> {
  const values: T[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    const page = await get(cursor);
    values.push(...page.items);
    cursor = page.cursor;
    if (cursor && seen.has(cursor)) throw new StudioError("The PDS returned a repeated cursor", 502);
    if (cursor) seen.add(cursor);
  } while (cursor);
  return values;
}

async function ensurePrivateSpace(session: OAuthSession, type: string, key: string, policy: string) {
  try {
    await spaceRequest(session, "com.atproto.space.createSpace", {
      json: { spaceType: type, skey: key, policy: { $type: policy } },
    });
  } catch (error) {
    if (!(error instanceof SpaceRequestError) || error.code !== "SpaceAlreadyExists") throw error;
  }
}

function accountSpace(did: Did): string {
  return `at:space/${did}/${studioAccountType}/self`;
}

function trimmed(value: unknown, limit: number, fallback = ""): string {
  return typeof value === "string" ? value.trim().slice(0, limit) || fallback : fallback;
}

export async function studioDetails(actor: StudioActor, ref: SpaceRef) {
  const client = spaceClient(actor, ref);
  const own = ref.spaceDid === actor.did;
  if (own) {
    const { policy } = await spaceRequest<{ policy?: { $type?: string; publicRead?: boolean; publicWrite?: boolean } }>(
      actor.session, "com.atproto.space.getSpace", { params: { space: ref.toString() } },
    );
    if (policy?.$type !== "com.atproto.memberspace.policy" || policy.publicRead || policy.publicWrite) {
      throw new StudioError("This Space requires a private member policy", 409);
    }
  }
  try {
    const { body } = await client.getRecord(studioInfo, "self", { repo: ref.spaceDid });
    return { uri: ref.toString(), title: trimmed(body.value.title, 120, "Untitled Space"), owned: own };
  } catch (error) {
    if (own && isMissingRecord(error)) return { uri: ref.toString(), title: "Untitled Space", owned: true };
    throw error;
  }
}

async function saveLink(session: OAuthSession, ref: SpaceRef, title: string) {
  const uri = ref.toString();
  const linkHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uri)));
  const rkey = Array.from(linkHash, byte => byte.toString(16).padStart(2, "0")).join("");
  await ensurePrivateSpace(session, studioAccountType, "self", "com.atproto.personalspace.policy");
  const space = accountSpace(session.did);
  const { policy } = await spaceRequest<{ policy?: { $type?: string } }>(
    session, "com.atproto.space.getSpace", { params: { space } },
  );
  if (policy?.$type !== "com.atproto.personalspace.policy") throw new StudioError("Use a personal Space for saved links", 409);
  await spaceRequest(session, "com.atproto.space.putRecord", {
    json: { space, repo: session.did, collection: studioLink, rkey, record: { $type: studioLink, uri, title } },
  });
}

export async function createStudio(actor: StudioActor, input: unknown, key: string = crypto.randomUUID()) {
  const title = trimmed(input, 120);
  if (!title) throw new StudioError("Enter a name for your Space");
  const ref = asStudioRef(`at:space/${actor.did}/${studioType}/${key}`);
  const client = spaceClient(actor, ref);
  await ensurePrivateSpace(actor.session, studioType, key, "com.atproto.memberspace.policy");
  await studioDetails(actor, ref);
  try {
    await client.createRecord({ $type: studioInfo, title, createdAt: new Date().toISOString() }, "self");
  } catch (error) {
    if (!(error instanceof Object && "error" in error && error.error === "RecordAlreadyExists")) throw error;
  }
  const created = await studioDetails(actor, ref);
  await saveLink(actor.session, ref, created.title);
  return created;
}

export async function joinStudio(actor: StudioActor, ref: SpaceRef) {
  // The host issues a read credential to an invited DID. The invite URL itself
  // carries no credentials. A read-only guest bookmarks the Space in their PDS.
  const info = await studioDetails(actor, ref);
  await saveLink(actor.session, ref, info.title);
  return info;
}

export async function listStudios(actor: StudioActor) {
  const { session, did } = actor;
  const found = new Map<string, { uri: string; title: string; owned: boolean }>();
  try {
    const stored = await pageThrough(async cursor => {
      const result = await spaceRequest<{ records: { value?: { $type?: string; uri?: string; title?: string } }[]; cursor?: string }>(
        session, "com.atproto.space.listRecords",
        { params: { space: accountSpace(did), repo: did, collection: studioLink, limit: "50", ...(cursor ? { cursor } : {}) } },
      );
      return { items: result.records, cursor: result.cursor };
    });
    for (const { value } of stored) {
      if (value?.$type !== studioLink || !value.uri) continue;
      try {
        const ref = studioRef(value.uri);
        const uri = ref.toString();
        found.set(uri, { uri, title: trimmed(value.title, 120, "Untitled Space"), owned: ref.spaceDid === did });
      } catch {
        // Ignore invalid records written by another client.
      }
    }
  } catch (error) {
    if (!(isMissingRecord(error) || error instanceof SpaceRequestError && error.code === "SpaceNotFound")) throw error;
  }
  const repos = await pageThrough(async cursor => {
    const result = await spaceRequest<{ spaces: { space: string }[]; cursor?: string }>(session, "com.atproto.space.listSpaces", {
      params: { spaceType: studioType, limit: "50", ...(cursor ? { cursor } : {}) },
    });
    return { items: result.spaces, cursor: result.cursor };
  });
  for (const { space } of repos) {
    const ref = asStudioRef(space);
    const uri = ref.toString();
    if (!found.has(uri)) found.set(uri, { uri, title: ref.skey, owned: ref.spaceDid === did });
  }
  return [...found.values()];
}

export async function handleStudioMembers(actor: StudioActor, ref: SpaceRef, method: string, input: Record<string, unknown>, cursor: string | null) {
  if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can manage invitations", 403);
  await studioDetails(actor, ref);
  const space = ref.toString();
  if (method === "GET") {
    return spaceRequest(actor.session, "com.atproto.memberspace.listMembers", {
      params: { space, limit: "100", ...(cursor ? { cursor } : {}) },
    });
  }
  if (method === "PUT") {
    const handle = trimmed(input.handle, 253).replace(/^@/, "").toLowerCase();
    if (!handle || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z][a-z0-9-]*$/.test(handle)) {
      throw new StudioError("Enter the account’s AT Protocol handle");
    }
    const identity = await actor.resolveHandle(handle);
    if (identity.did === actor.did) throw new StudioError("You already own this Space");
    await spaceRequest(actor.session, "com.atproto.memberspace.putMembers", {
      json: { space, members: [{ did: identity.did, read: true, write: true }] },
    });
    return { handle, did: identity.did };
  }
  if (method === "DELETE") {
    const did = trimmed(input.did, 2048);
    if (!/^did:(plc|web):[a-zA-Z0-9._:%-]+$/.test(did) || did === actor.did) throw new StudioError("Select an invited account");
    await spaceRequest(actor.session, "com.atproto.memberspace.removeMembers", { json: { space, dids: [did] } });
    return { ok: true };
  }
  throw new StudioError("Method not allowed", 405);
}

export async function studioWriters(actor: StudioActor, ref: SpaceRef, cursor: string | null) {
  const { body } = await spaceClient(actor, ref).listWriters({ limit: 50, cursor: cursor ?? undefined });
  return { writers: body.repos.flatMap(writer => writer.$type === "com.atproto.space.defs#repoWrite" && "repo" in writer && typeof writer.repo === "string" ? [writer.repo] : []), cursor: body.cursor };
}
