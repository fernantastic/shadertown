export type ShareKind = "sketch" | "demo";

export function sharePath(kind: ShareKind, id: string, token?: string): string {
  return `/${kind}/${encodeURIComponent(id)}${token ? `?public=${encodeURIComponent(token)}` : ""}`;
}

export function showcasePlaybackSlug(token: string, shortId: string): string {
  return `showcase.${token}.${shortId}`;
}

export function isShowcasePlaybackSlug(slug: string | null): boolean {
  return slug?.startsWith("showcase.") ?? false;
}

export function usesBlackWebcamTexture(slug: string | null): boolean {
  return isShowcasePlaybackSlug(slug) || (slug?.startsWith("render.") ?? false);
}

export function parseShowcasePlaybackSlug(slug: string): RegExpMatchArray | null {
  return slug.match(/^showcase\.([0-9a-f]{64})\.([a-zA-Z0-9_-]+)$/);
}
