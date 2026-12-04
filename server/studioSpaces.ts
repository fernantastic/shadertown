import { readStudioAssignment, removeStudioAssignment, saveStudioAssignment, studioProfile } from "./studioClassroom";
import { SpaceClient, type SpaceRef } from "@atproto/lex-space";
import type { OAuthSession } from "@atproto/oauth-client";
import { ScopePermissions } from "@atproto/oauth-scopes";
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
  const uri = ref.toString();
  let client = actor.clients.get(uri);
  if (!client) {
    client = SpaceClient.openSpace(studioSchema, ref, { agent: actor.session, fetch: actor.fetch, clientAttestationProvider: actor.clientAttestationProvider });
    actor.clients.set(uri, client);
  }
  return client;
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

async function requirePrivatePolicy(actor: StudioActor, ref: SpaceRef) {
  const { policy } = await spaceRequest<{ policy?: { $type?: string; publicRead?: boolean; publicWrite?: boolean } }>(
    actor.session, "com.atproto.space.getSpace", { params: { space: ref.toString() } },
  );
  if (policy?.$type !== "com.atproto.memberspace.policy" || policy.publicRead || policy.publicWrite) {
    throw new StudioError("This Space requires a private member policy", 409);
  }
}

export async function requireStudioAccess(actor: StudioActor, ref: SpaceRef) {
  if (ref.spaceDid === actor.did) await requirePrivatePolicy(actor, ref);
  else await studioDetails(actor, ref);
}

export async function studioDetails(actor: StudioActor, ref: SpaceRef) {
  const client = spaceClient(actor, ref);
  const own = ref.spaceDid === actor.did;
  if (own) await requirePrivatePolicy(actor, ref);
  try {
    const { body } = await client.getRecord(studioInfo, "self", { repo: ref.spaceDid });
    return { uri: ref.toString(), title: trimmed(body.value.title, 120, "Untitled Space"), owned: own };
  } catch (error) {
    if (own && isMissingRecord(error)) return { uri: ref.toString(), title: "Untitled Space", owned: true };
    throw error;
  }
}

async function studioLinkKey(uri: string) {
  const linkHash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(uri)));
  return Array.from(linkHash, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function saveLink(session: OAuthSession, ref: SpaceRef, title: string) {
  const uri = ref.toString();
  const rkey = await studioLinkKey(uri);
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

export async function registerStudio(actor: StudioActor, ref: SpaceRef) {
  if (actor.stream && actor.did === ref.spaceDid) {
    await actor.stream.db.prepare("INSERT OR IGNORE INTO studio_stream_spaces(origin, space, owner) VALUES (?, ?, ?)")
      .bind(actor.stream.origin, ref.toString(), actor.did).run();
  }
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
  await registerStudio(actor, ref);
  return created;
}

export async function joinStudio(actor: StudioActor, ref: SpaceRef) {
  // The host issues a read credential to an invited DID. The invite URL itself
  // carries no credentials. A read-only guest bookmarks the Space in their PDS.
  const info = await studioDetails(actor, ref);
  await saveLink(actor.session, ref, info.title);
  return info;
}

export async function renameStudio(actor: StudioActor, ref: SpaceRef, input: unknown) {
  if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can rename it", 403);
  const title = trimmed(input, 120);
  if (!title) throw new StudioError("Enter a name for your Space");
  await requirePrivatePolicy(actor, ref);
  const client = spaceClient(actor, ref);
  const record = await client.getRecord(studioInfo, "self", { repo: actor.did })
    .then(({ body }) => body.value)
    .catch(error => {
      if (!isMissingRecord(error)) throw error;
      return { createdAt: new Date().toISOString() };
    });
  if (!("title" in record) || record.title !== title) {
    await client.putRecord({ ...record, $type: studioInfo, title }, "self");
  }
  await saveLink(actor.session, ref, title);
  return { uri: ref.toString(), title, owned: true };
}

export async function deleteStudio(actor: StudioActor, ref: SpaceRef) {
  if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can delete it", 403);
  const { scope } = await actor.session.getTokenInfo();
  if (!new ScopePermissions(scope).allowsSpace(ref, { manage: "delete" })) {
    throw new StudioError("Sign out and log in again to authorize Space deletion", 403);
  }
  const space = ref.toString();
  try {
    await requirePrivatePolicy(actor, ref);
    await spaceRequest(actor.session, "com.atproto.space.deleteSpace", { json: { space } });
  } catch (error) {
    if (!(error instanceof SpaceRequestError) || !["SpaceNotFound", "SpaceDeleted"].includes(error.code)) throw error;
  }
  try {
    await spaceRequest(actor.session, "com.atproto.space.deleteRecord", { json: {
      space: accountSpace(actor.did), repo: actor.did, collection: studioLink, rkey: await studioLinkKey(space),
    } });
  } catch (error) {
    if (!isMissingRecord(error) && !(error instanceof SpaceRequestError && error.code === "SpaceNotFound")) throw error;
  }
}

export async function listStudios(actor: StudioActor) {
  const { session, did } = actor;
  const found = new Map<string, { uri: string; title: string; owned: boolean }>();
  const [stored, listed] = await Promise.all([
    pageThrough(async cursor => {
      const result = await spaceRequest<{ records: { value?: { $type?: string; uri?: string; title?: string } }[]; cursor?: string }>(
        session, "com.atproto.space.listRecords",
        { params: { space: accountSpace(did), repo: did, collection: studioLink, limit: "50", ...(cursor ? { cursor } : {}) } },
      );
      return { items: result.records, cursor: result.cursor };
    }).catch(error => {
      if (isMissingRecord(error) || error instanceof SpaceRequestError && error.code === "SpaceNotFound") return [];
      throw error;
    }),
    pageThrough(async cursor => {
      const result = await spaceRequest<{ spaces: { space: string }[]; cursor?: string }>(session, "com.atproto.space.listSpaces", {
        params: { spaceType: studioType, limit: "50", ...(cursor ? { cursor } : {}) },
      });
      return { items: result.spaces, cursor: result.cursor };
    }),
  ]);
  const listedSpaces = listed.map(({ space }) => asStudioRef(space));
  const listedUris = new Set(listedSpaces.map(ref => ref.toString()));
  for (const { value } of stored) {
    if (value?.$type !== studioLink || !value.uri) continue;
    try {
      const ref = studioRef(value.uri);
      const uri = ref.toString();
      const owned = ref.spaceDid === did;
      if (owned && !listedUris.has(uri)) continue;
      found.set(uri, { uri, title: trimmed(value.title, 120, "Untitled Space"), owned });
    } catch {
      // Ignore invalid records written by another client.
    }
  }
  for (const ref of listedSpaces) {
    const uri = ref.toString();
    if (!found.has(uri)) found.set(uri, { uri, title: ref.skey, owned: ref.spaceDid === did });
  }
  return [...found.values()];
}

type StudioMember = { did: string; read: boolean; write: boolean };

function memberPage(actor: StudioActor, space: string, limit: string, cursor?: string | null) {
  return spaceRequest<{ members: StudioMember[]; cursor?: string }>(actor.session, "com.atproto.memberspace.listMembers", {
    params: { space, limit, ...(cursor ? { cursor } : {}) },
  });
}

function invitedDid(value: unknown, owner: string) {
  const did = trimmed(value, 2048);
  if (!/^did:(plc|web):[a-zA-Z0-9._:%-]+$/.test(did) || did === owner) throw new StudioError("Select an invited account");
  return did;
}

export async function handleStudioMembers(actor: StudioActor, ref: SpaceRef, method: string, input: Record<string, unknown>, cursor: string | null) {
  if (ref.spaceDid !== actor.did) throw new StudioError("Only the Space owner can manage invitations", 403);
  const space = ref.toString();
  if (method === "GET") {
    const page = await memberPage(actor, space, "12", cursor);
    const rows = input.classroom === true && !cursor
      ? [{ did: actor.did, read: true, write: true }, ...page.members.filter(member => member.did !== actor.did)]
      : page.members;
    const members = await Promise.all(rows.map(async member => {
      const did = member.did as Did;
      const [profile, assignment] = await Promise.all([
        studioProfile(actor, ref, did), readStudioAssignment(actor, ref, did),
      ]);
      const role = member.write ? profile.role === "visitor" ? "student" : profile.role : "visitor";
      return { ...member, handle: profile.username === did ? null : profile.username, ...profile, role, createdAt: assignment?.createdAt ?? "" };
    }));
    return { members, cursor: page.cursor };
  }
  if (method === "PUT" || method === "PATCH") {
    const role = input.classroomRole === undefined ? input.role ?? (method === "PUT" ? "editor" : undefined)
      : input.classroomRole === "visitor" ? "viewer" : "editor";
    if (role !== "editor" && role !== "viewer") throw new StudioError("Choose Editor or Viewer");
    let handle: string | undefined;
    let did: Did;
    if (method === "PUT") {
      const identifier = trimmed(input.handle, 2048).replace(/^@/, "");
      if (identifier.startsWith("did:")) {
        did = invitedDid(identifier, actor.did) as Did;
        const identity = await actor.resolveIdentity(did);
        handle = identity.handle === "handle.invalid" ? undefined : identity.handle;
      } else {
        handle = identifier.toLowerCase();
        if (handle.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z][a-z0-9-]*$/.test(handle)) {
          throw new StudioError("Enter an AT Protocol handle or DID");
        }
        did = (await actor.resolveIdentity(handle)).did;
        if (did === actor.did) throw new StudioError("You already own this Space");
      }
    } else {
      if (input.did === actor.did && input.classroomRole !== undefined) {
        await saveStudioAssignment(actor, ref, actor.did, actor.handle, true, input);
        return { did: actor.did, handle: actor.handle, read: true, write: true };
      }
      did = invitedDid(input.did, actor.did) as Did;
      const members = await pageThrough(async next => {
        const page = await memberPage(actor, space, "100", next);
        return { items: page.members, cursor: page.cursor };
      });
      if (!members.some(member => member.did === did)) throw new StudioError("This user no longer has access", 404);
    }
    const member = { did, read: true, write: role === "editor" };
    await saveStudioAssignment(actor, ref, did, handle, member.write, input, () =>
      spaceRequest(actor.session, "com.atproto.memberspace.putMembers", { json: { space, members: [member] } }),
    );
    return { ...member, handle };
  }
  if (method === "DELETE") {
    const did = invitedDid(input.did, actor.did);
    await spaceRequest(actor.session, "com.atproto.memberspace.removeMembers", { json: { space, dids: [did] } });
    await removeStudioAssignment(actor, ref, did as Did);
    return { ok: true };
  }
  throw new StudioError("Method not allowed", 405);
}

export async function studioWriters(actor: StudioActor, ref: SpaceRef, cursor: string | null) {
  const { body } = await spaceClient(actor, ref).listWriters({ limit: 50, cursor: cursor ?? undefined });
  return { writers: body.repos.flatMap(writer => writer.$type === "com.atproto.space.defs#repoWrite" && "repo" in writer && typeof writer.repo === "string" ? [writer.repo] : []), cursor: body.cursor };
}
