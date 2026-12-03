import { buildSpaceCredentialProvider, SpaceRef } from "@atproto/lex-space";
import type { OAuthSession } from "@atproto/oauth-client";
import { ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";

export const membershipType = "dev.pages.shadertown.membership";
const membershipCollection = "dev.pages.shadertown.membership.marker";
export const workspaceType = "dev.pages.shadertown.workspace";
export const workspaceCollection = "dev.pages.shadertown.workspace.row";
export const membershipKey = "members";
export const workspaceKey = "data";

export function membershipSpace(authority: string | undefined) {
  return authority ? SpaceRef.parse(`at:space/${authority}/${membershipType}/${membershipKey}`) : null;
}

export function membershipScope(authority: string | undefined): string | undefined {
  const space = membershipSpace(authority);
  return space ? new SpacePermission(space.spaceDid, membershipType, membershipKey, [membershipCollection], ["read"], undefined).toString() : undefined;
}

export function membershipManagementScope() {
  return new SpacePermission("self", membershipType, membershipKey, [membershipCollection], ["read_self"], ["create", "update"]).toString();
}

export function workspaceScope() {
  return new SpacePermission("self", workspaceType, workspaceKey, [workspaceCollection], ["read_self", "create", "update", "delete"], ["create"]).toString();
}

export const workspaceBlobType = "application/octet-stream";
export const workspaceBlobScope = `blob:${workspaceBlobType}`;

export function hasWorkspaceGrant(permissions: ScopePermissions, did: OAuthSession["did"]) {
  const space = workspaceRef(did);
  return permissions.allowsBlob({ mime: workspaceBlobType })
    && permissions.allowsSpace(space, { manage: "create" })
    && permissions.allowsSpace(space, { action: "read_self" })
    && (["create", "update", "delete"] as const).every(action =>
      permissions.allowsSpace(space, { action, collection: workspaceCollection }));
}

function workspaceRef(did: OAuthSession["did"]) {
  return `at:space/${did}/${workspaceType}/${workspaceKey}` as const;
}

export class SpaceRequestError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(`AT Protocol Spaces request failed (${status}, ${code})`);
  }
}

export async function spaceRequest<T>(
  session: Pick<OAuthSession, "fetchHandler">,
  nsid: string,
  request: { params?: Record<string, string>; json?: unknown; binary?: ArrayBuffer; contentType?: string },
): Promise<T> {
  const params = request.params ? `?${new URLSearchParams(request.params)}` : "";
  const init: RequestInit = request.binary
    ? { method: "POST", headers: { "Content-Type": request.contentType ?? workspaceBlobType }, body: request.binary }
    : request.json === undefined
      ? { method: "GET" }
      : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request.json) };
  const response = await session.fetchHandler(`/xrpc/${nsid}${params}`, { ...init, redirect: "manual" });
  if (!response.ok) {
    const body = await response.json<{ error?: string }>().catch(() => null);
    const code = body?.error && /^\w{1,80}$/.test(body.error) ? body.error : "RequestFailed";
    throw new SpaceRequestError(code, response.status);
  }
  const body = await response.text();
  return body ? JSON.parse(body) as T : undefined as T;
}

export async function verifyMembership(
  session: OAuthSession,
  space: SpaceRef,
  fetch: typeof globalThis.fetch,
): Promise<void> {
  // A membership invitation need not have created a repo in the Space.
  // The authority checks membership when it issues a credential.
  const credentials = buildSpaceCredentialProvider({
    fetch,
    async delegationTokenProvider() {
      const { token } = await spaceRequest<{ token: string }>(session, "com.atproto.space.getDelegationToken", {
        params: { space: space.toString() },
      });
      return token;
    },
  });
  await credentials(space);
}

async function ensureSpace(session: OAuthSession, spaceType: string, skey: string, policy: string) {
  try {
    await spaceRequest(session, "com.atproto.space.createSpace", {
      json: { spaceType, skey, policy: { $type: policy } },
    });
  } catch (error) {
    if (!(error instanceof SpaceRequestError) || error.code !== "SpaceAlreadyExists") throw error;
  }
}

export async function ensureMembershipSpace(session: OAuthSession) {
  const space = membershipSpace(session.did)!.toString();
  const policyType = "com.atproto.memberspace.policy";
  await ensureSpace(session, membershipType, membershipKey, policyType);
  const config = await spaceRequest<{ space: string; policy: { $type: string; publicRead?: boolean; publicWrite?: boolean } }>(
    session, "com.atproto.space.getSpace", { params: { space } },
  );
  if (config.space !== space || config.policy?.$type !== policyType || config.policy.publicRead || config.policy.publicWrite) {
    throw new Error("Shadertown sign-in requires a private member Space");
  }
}

export async function openWorkspace(session: OAuthSession, create = false) {
  const space = workspaceRef(session.did);
  if (create) await ensureSpace(session, workspaceType, workspaceKey, "com.atproto.personalspace.policy");
  const config = await spaceRequest<{ space: string; policy: { $type: string } }>(session, "com.atproto.space.getSpace", {
    params: { space },
  });
  if (config.space !== space || config.policy?.$type !== "com.atproto.personalspace.policy") {
    throw new Error("Shadertown workspace requires a personal Space");
  }
  return { space, repo: session.did };
}
