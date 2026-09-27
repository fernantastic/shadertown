export interface ManagerPack {
  id: string;
  keyspace: string;
  title: string;
  author: string;
  url: string;
  license: string;
  tags: string[];
  requiresNotice?: string;
}

export interface ManagerVariant {
  w: number;
  path: string;
}

export interface ManagerAsset {
  pack: string;
  w: number;
  h: number;
  depth: number;
  alpha: boolean;
  colorSpace: "srgb" | "data";
  tiling: boolean;
  master: boolean;
  sha256: string;
  variants: Record<string, ManagerVariant[]>;
}

export interface ManagerManifest {
  id: string;
  baseUrl: string;
  public: boolean;
  generated: string;
  packs: Record<string, Omit<ManagerPack, "id">>;
  assets: Record<string, ManagerAsset>;
}

export interface DepotTexture {
  id: string;
  key: string;
  category: string;
  name: string;
  size: number;
  uploaded: string;
  previewUrl: string;
  variants: Record<string, string>;
  format: "webp" | "jpg" | "png";
  packId: string;
  colorSpace: "srgb" | "data";
  tiling: boolean;
}

export interface ManagerEntry {
  key: string;
  name: string;
  category: string;
  packId: string;
  origin: "bundled" | "r2";
  preview: string;
  size: number;
  uploaded: string;
  texture?: DepotTexture;
  asset?: ManagerAsset;
}

export function librarySlug(value: string, limit = 100): string {
  return value.toLowerCase().trim().replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, limit);
}

export function manifestPacks(manifest: ManagerManifest): Map<string, ManagerPack> {
  return new Map(Object.entries(manifest.packs).map(([id, pack]) => [id, { id, ...pack }]));
}

export function mergePacks(bundled: Map<string, ManagerPack>, depot: Map<string, ManagerPack>): Map<string, ManagerPack> {
  return new Map([...bundled, ...depot]);
}

export function bundledEntries(manifest: ManagerManifest): ManagerEntry[] {
  return Object.entries(manifest.assets).map(([key, asset]) => {
    const variants = Object.values(asset.variants).flat();
    const preview = variants.find((variant) => variant.w <= 512) ?? variants[0];
    return {
      key,
      name: key.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? key,
      category: key.split("/")[0],
      packId: asset.pack,
      origin: "bundled",
      preview: preview ? `${manifest.baseUrl}/${preview.path}` : "",
      size: 0,
      uploaded: "",
      asset,
    };
  });
}

export function mergeEntries(manifest: ManagerManifest, textures: DepotTexture[]): ManagerEntry[] {
  const merged = new Map(bundledEntries(manifest).map((entry) => [entry.key, entry]));
  for (const texture of textures) {
    merged.set(texture.key, {
      key: texture.key,
      name: texture.name,
      category: texture.category,
      packId: texture.packId,
      origin: "r2",
      preview: texture.previewUrl,
      size: texture.size,
      uploaded: texture.uploaded,
      texture,
    });
  }
  return [...merged.values()];
}

export function filterAndSortEntries(entries: ManagerEntry[], packs: Map<string, ManagerPack>, options: { packId?: string; origin?: "all" | "bundled" | "r2"; query?: string; sort?: "name" | "newest" | "size" }): ManagerEntry[] {
  const query = options.query?.toLowerCase().trim() ?? "";
  const origin = options.origin ?? "all";
  const filtered = entries.filter((entry) =>
    (!options.packId || entry.packId === options.packId)
    && (origin === "all" || entry.origin === origin)
    && (!query || `${entry.key} ${entry.name} ${packs.get(entry.packId)?.title ?? ""}`.toLowerCase().includes(query))
  );
  const sort = options.sort ?? "name";
  filtered.sort(sort === "newest" ? (a, b) => b.uploaded.localeCompare(a.uploaded) : sort === "size" ? (a, b) => b.size - a.size : (a, b) => a.key.localeCompare(b.key));
  return filtered;
}

export function buildExportManifest(manifest: ManagerManifest, depotPacks: Map<string, ManagerPack>, textures: DepotTexture[], generated: string): ManagerManifest {
  const packs = structuredClone(manifest.packs);
  for (const [id, pack] of depotPacks) {
    const { id: omitted, ...rest } = pack;
    void omitted;
    packs[id] = rest;
  }
  const assets: Record<string, ManagerAsset> = Object.fromEntries(Object.entries(manifest.assets).map(([key, asset]) => [key, {
    ...structuredClone(asset),
    variants: Object.fromEntries(Object.entries(asset.variants).map(([format, variants]) => [format, variants.map((variant) => ({ ...variant, path: `v1/${variant.path}` }))])),
  }]));
  for (const texture of textures) {
    const variants = Object.entries(texture.variants)
      .filter(([name]) => name !== "preview")
      .map(([name, path]) => ({ w: Number(name), path: new URL(path, "https://manager.invalid").pathname.replace(/^\/api\/assets\//, "") }));
    assets[texture.key] = { pack: texture.packId, w: 0, h: 0, depth: 8, alpha: true, colorSpace: texture.colorSpace, tiling: texture.tiling, master: false, sha256: "", variants: { [texture.format]: variants } };
  }
  return { ...manifest, baseUrl: "/api/assets", generated, packs, assets };
}
