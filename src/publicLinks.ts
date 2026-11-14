export type ShareKind = "sketch" | "demo";

export function sharePath(kind: ShareKind, id: string, token?: string): string {
  return `/${kind}/${encodeURIComponent(id)}${token ? `?public=${encodeURIComponent(token)}` : ""}`;
}
