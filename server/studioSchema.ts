import { l } from "@atproto/lex-schema";
import { SpaceRef, type SpaceRefString } from "@atproto/lex-space";
import { ScopePermissions, SpacePermission } from "@atproto/oauth-scopes";
import { workspaceBlobScope, workspaceBlobType } from "./atprotoSpaces";

export const studioType = "dev.pages.shadertown.studio";
export const studioInfo = "dev.pages.shadertown.studio.info";
export const studioSketch = "dev.pages.shadertown.studio.sketch";
export const studioRevision = "dev.pages.shadertown.studio.revision";
export const studioGroup = "dev.pages.shadertown.studio.group";
export const studioGroupEntry = "dev.pages.shadertown.studio.groupEntry";
export const studioDemo = "dev.pages.shadertown.studio.demo";
export const studioDemoRevision = "dev.pages.shadertown.studio.demoRevision";
export const studioShowcaseConfig = "dev.pages.shadertown.studio.showcase";
export const studioPartyPresence = "dev.pages.shadertown.studio.partyPresence";
export const studioPartyCheckpoint = "dev.pages.shadertown.studio.partyCheckpoint";
export const studioMediaCollection = "dev.pages.shadertown.studio.media";
export const studioAccountType = "dev.pages.shadertown.account";
export const studioLink = "dev.pages.shadertown.account.link";

export const studioCoverTypes = ["image/jpeg", "image/png", "image/webp"];
export const studioImageTypes = [...studioCoverTypes, "image/gif"];

const studioCollections = [studioInfo, studioSketch, studioRevision] as const;
const contributorCollections = [...studioCollections, studioMediaCollection, studioDemo, studioDemoRevision, studioPartyPresence, studioPartyCheckpoint] as const;
const groupCollections = [studioGroup, studioGroupEntry, studioShowcaseConfig] as const;
export const studioSchema = l.space("any", studioType, [...contributorCollections, ...groupCollections].map(collection => l.record("any", collection, l.lexMap())));

export function studioScopes(): string[] {
  return [
    new SpacePermission("*", studioType, "*", contributorCollections, ["read", "create", "update", "delete"], undefined).toString(),
    new SpacePermission("self", studioType, "*", studioCollections, ["read_self"], ["create", "update", "delete"]).toString(),
    new SpacePermission("self", studioType, "*", groupCollections, ["create", "update", "delete"], undefined).toString(),
    new SpacePermission("self", studioAccountType, "self", [studioLink], ["read_self", "create", "update", "delete"], ["create"]).toString(),
    workspaceBlobScope,
    ...studioImageTypes.map(type => `blob:${type}`),
  ];
}

export function studioRef(value: string) {
  const ref = SpaceRef.parse(value);
  if (ref.spaceType !== studioType) throw new TypeError("Enter a Shadertown Space link");
  return ref;
}

export function nativeGrantIncludesStudio(scope: string, did: SpaceRef["spaceDid"]): boolean {
  const permissions = new ScopePermissions(scope);
  const own = studioRef(`at:space/${did}/${studioType}/private`);
  const account = `at:space/${did}/${studioAccountType}/self` satisfies SpaceRefString;
  return permissions.allowsSpace(own, { manage: "create" })
    && permissions.allowsSpace(own, { manage: "update" })
    && permissions.allowsSpace({ authority: "*", spaceType: studioType, skey: "*" }, { action: "read" })
    && (["create", "update", "delete"] as const).every(action =>
      studioCollections.every(collection => permissions.allowsSpace(own, { action, collection }))
      && permissions.allowsSpace(account, { action, collection: studioLink }))
    && permissions.allowsSpace(account, { action: "read_self" })
    && permissions.allowsSpace(account, { manage: "create" })
    && permissions.allowsBlob({ mime: workspaceBlobType })
    && studioImageTypes.every(mime => permissions.allowsBlob({ mime }));
}
