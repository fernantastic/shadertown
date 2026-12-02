import { sharePath, type ShareKind } from "../src/publicLinks";

export function publicLinkToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function createPublicLink(db: D1Database, kind: ShareKind, id: string, shortId: string): Promise<string | null> {
  const table = kind === "demo" ? "demos" : "sketches";
  const candidate = publicLinkToken();
  const row = await db.prepare(`UPDATE ${table} SET public_slug = COALESCE(public_slug, ?), updated_at = ?
    WHERE id = ? AND deleted_at IS NULL RETURNING public_slug`)
    .bind(candidate, new Date().toISOString(), id).first<{ public_slug: string }>();
  return row ? sharePath(kind, shortId, row.public_slug) : null;
}

export async function revokePublicLink(db: D1Database, kind: ShareKind, id: string): Promise<void> {
  const table = kind === "demo" ? "demos" : "sketches";
  await db.prepare(`UPDATE ${table} SET public_slug = NULL, updated_at = ? WHERE id = ?`).bind(new Date().toISOString(), id).run();
}
