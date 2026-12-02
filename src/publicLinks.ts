export type ShareKind = "sketch" | "demo";

export function sharePath(kind: ShareKind, id: string, token?: string): string {
  return `/${kind}/${encodeURIComponent(id)}${token ? `?public=${encodeURIComponent(token)}` : ""}`;
}

export function showcasePlaybackSlug(token: string, shortId: string): string {
  return `showcase.${token}.${shortId}`;
}

export function isNativeShareToken(slug: string | null): slug is string {
  return typeof slug === "string" && /^space\.[0-9a-f]{64}(?:\.(0|[1-9]\d{0,3}))?$/.test(slug);
}

export function isShowcasePlaybackSlug(slug: string | null): boolean {
  return !!slug && (slug.startsWith("showcase.") || /^space\.[0-9a-f]{64}\.\d{1,4}$/.test(slug));
}

export function usesBlackWebcamTexture(slug: string | null): boolean {
  return isShowcasePlaybackSlug(slug) || (slug?.startsWith("render.") ?? false);
}

export function parseShowcasePlaybackSlug(slug: string): RegExpMatchArray | null {
  return slug.match(/^showcase\.([0-9a-f]{64})\.([a-zA-Z0-9_-]+)$/);
}
