export interface TextureVariantUrl {
  w: number;
  path: string;
}

export function textureVariantUrl(
  variants: Record<string, TextureVariantUrl[]>,
  minWidth = Infinity,
): string | undefined {
  for (const format of ["avif", "webp", "jpg", "png"]) {
    const available = [...(variants[format] ?? [])].sort((a, b) => a.w - b.w);
    const selected = available.find((variant) => variant.w >= minWidth) ?? available.at(-1);
    if (selected) return selected.path;
  }
}
