export interface TextureVariantUrl {
  w: number;
  path: string;
}

export function textureAssetUrl(base: string, path: string): string {
  if (/^(https?:|data:|blob:)/i.test(path)) return path;
  return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
}

export function managedTextureVariants(format: "webp" | "jpg" | "png" | "avif" | "hdr", variants: Record<string, string>): Record<string, TextureVariantUrl[]> {
  return { [format]: Object.entries(variants)
    .filter(([name]) => name !== "preview" && (Number.isFinite(Number(name)) || name === format))
    .map(([name, path]) => ({ w: Number.isFinite(Number(name)) ? Number(name) : Number.MAX_SAFE_INTEGER, path })) };
}

export function textureVariantUrl(
  variants: Record<string, TextureVariantUrl[]>,
  minWidth = Infinity,
): string | undefined {
  for (const format of ["hdr", "avif", "webp", "jpg", "png"]) {
    const available = [...(variants[format] ?? [])].sort((a, b) => a.w - b.w);
    const selected = available.find((variant) => variant.w >= minWidth) ?? available.at(-1);
    if (selected) return selected.path;
  }
}
