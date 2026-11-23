import { sharePath, type ShareKind } from "../src/publicLinks";

export function publicLinkToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createPublicLink(db: D1Database, kind: ShareKind, id: string, shortId: string): Promise<string> {
  const table = kind === "demo" ? "demos" : "sketches";
  const candidate = publicLinkToken();
  await db.prepare(`UPDATE ${table} SET public_slug = COALESCE(public_slug, ?), updated_at = ? WHERE id = ?`)
    .bind(candidate, new Date().toISOString(), id).run();
  const row = await db.prepare(`SELECT public_slug FROM ${table} WHERE id = ?`).bind(id).first<{ public_slug: string }>();
  if (!row?.public_slug) throw new Error("Could not create public link");
  return sharePath(kind, shortId, row.public_slug);
}

export async function revokePublicLink(db: D1Database, kind: ShareKind, id: string): Promise<void> {
  const table = kind === "demo" ? "demos" : "sketches";
  await db.prepare(`UPDATE ${table} SET public_slug = NULL, updated_at = ? WHERE id = ?`).bind(new Date().toISOString(), id).run();
}
