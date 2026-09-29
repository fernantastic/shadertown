import shaderlibraryManifest from "../assets/shaderlibrary-assets.json";
import localManifest from "../../projects/restofus/assets/local-assets.json";
import noWebcamUrl from "../assets/nowebcam.jpg?url";
import { managedTextureVariants, textureAssetUrl, textureVariantUrl } from "./textureVariants";

export interface Variant { w: number; path: string }
export interface TextureAsset { pack: string; w: number; h: number; depth: 8 | 16; alpha: boolean; colorSpace: "srgb" | "data"; tiling: boolean; master: boolean; sha256: string; variants: Record<string, Variant[]> }
export interface TexturePack { title: string; keyspace?: string; author: string; url: string; license: string; tags: string[]; requiresNotice?: string }
interface TextureManifest { baseUrl: string; packs: Record<string, TexturePack>; assets: Record<string, TextureAsset> }

const manifests = [shaderlibraryManifest, localManifest] as TextureManifest[];
const assets = new Map<string, { asset: TextureAsset; baseUrl: string }>();
const depotPacks: Record<string, TexturePack> = {};
for (const manifest of manifests) for (const [key, asset] of Object.entries(manifest.assets)) if (!assets.has(key)) assets.set(key, { asset, baseUrl: manifest.baseUrl });

export const categories: Record<string, string[]> = {};
export const textureGroups: Array<{ category: string; keys: string[] }> = [];
export const DEFAULT_TEXTURE_KEY = "default/yellow.png";
export const WEBCAM_TEXTURE_KEY = "webcam";
export const UPLOAD_TEXTURE_KEY = "upload";
export const NO_WEBCAM_URL = noWebcamUrl;
export const DEFAULT_SKYBOX_KEY = "hdr/courtyard.png";
export const allKeys: string[] = [DEFAULT_TEXTURE_KEY];
const previewOverrides = new Map<string, string>();
const textureUrlFailures = new Map<string, string>();
const textureUrlRefreshes = new Map<string, number>();
const recentTextureUrlsStorageKey = "restofus:recent-texture-urls";
const recentTextureUrlsLimit = 25;
let recentTextureUrls: string[] = [];
try {
  const stored = JSON.parse(localStorage.getItem(recentTextureUrlsStorageKey) ?? "[]");
  if (Array.isArray(stored)) recentTextureUrls = stored.filter((url): url is string => typeof url === "string" && /^https?:\/\//i.test(url)).slice(0, recentTextureUrlsLimit);
} catch { }

export function getRecentTextureUrls(): readonly string[] {
  return recentTextureUrls;
}

export function rememberRecentTextureUrl(url: string): void {
  if (!/^https?:\/\//i.test(url)) return;
  recentTextureUrls = [url, ...recentTextureUrls.filter((recent) => recent !== url)].slice(0, recentTextureUrlsLimit);
  try { localStorage.setItem(recentTextureUrlsStorageKey, JSON.stringify(recentTextureUrls)); } catch { }
}

export function forgetRecentTextureUrl(url: string): void {
  recentTextureUrls = recentTextureUrls.filter((recent) => recent !== url);
  try { localStorage.setItem(recentTextureUrlsStorageKey, JSON.stringify(recentTextureUrls)); } catch { }
}
const assetPreviewUrls = new Map<string, string>();
const storedCategoryByKey = new Map<string, string>();
let depotTexturesLoaded = false;

export async function loadDepotTextures(): Promise<void> {
  if (depotTexturesLoaded) return;
  depotTexturesLoaded = true;
  try {
    const response = await fetch("/api/library");
    if (!response.ok) throw new Error(`Library request failed: ${response.status}`);
    const data = await response.json() as {
      packs?: Array<TexturePack & { id: string; keyspace: string }>;
      textures?: Array<{ key: string; category: string; variants: Record<string, string>; format: "webp" | "jpg" | "png" | "avif" | "hdr"; packId: string; colorSpace: "srgb" | "data"; tiling: boolean }>;
    };
    for (const pack of data.packs ?? []) depotPacks[pack.id] = pack;
    for (const texture of data.textures ?? []) {
      if (!texture.key) continue;
      storedCategoryByKey.set(texture.key, texture.category);
      const existing = assets.has(texture.key);
      assets.set(texture.key, {
        baseUrl: "",
        asset: {
          pack: texture.packId,
          w: 0,
          h: 0,
          depth: texture.format === "hdr" ? 16 : 8,
          alpha: true,
          colorSpace: texture.colorSpace,
          tiling: texture.tiling,
          master: false,
          sha256: "",
          variants: managedTextureVariants(texture.format, texture.variants),
        },
      });
      if (texture.variants.preview) assetPreviewUrls.set(texture.key, texture.variants.preview);
      if (!existing) {
        (categories[texture.category] ??= []).push(texture.key);
        allKeys.push(texture.key);
      }
    }
    for (const list of Object.values(categories)) list.sort((a, b) => a.localeCompare(b));
    rebuildTextureGroups();
  } catch {
    depotTexturesLoaded = false;
  }
}

export function requestTextureUrlRefresh(uniformName: string): void {
  textureUrlRefreshes.set(uniformName, (textureUrlRefreshes.get(uniformName) ?? 0) + 1);
}

export function getTextureUrlRefresh(uniformName: string): number {
  return textureUrlRefreshes.get(uniformName) ?? 0;
}

export function setTextureUrlFailure(uniformName: string, url?: string): void {
  if (url) textureUrlFailures.set(uniformName, url);
  else textureUrlFailures.delete(uniformName);
}

export function getTextureUrlFailure(uniformName: string): string | undefined {
  return textureUrlFailures.get(uniformName);
}
for (const key of assets.keys()) allKeys.push(key);

export function getTextureCategory(key: string): string {
  const entry = assets.get(key);
  if (!entry) return key.split("/")[0];
  const pack = depotPacks[entry.asset.pack] ?? manifests.find((manifest) => manifest.assets[key])?.packs[entry.asset.pack];
  return pack?.keyspace ?? storedCategoryByKey.get(key) ?? key.split("/")[0];
}

function rebuildTextureGroups(): void {
  for (const category of Object.keys(categories)) delete categories[category];
  textureGroups.splice(0, textureGroups.length);
  const groups = new Map<string, { category: string; keys: string[] }>();
  for (const key of assets.keys()) {
    const category = getTextureCategory(key);
    const group = groups.get(category) ?? { category, keys: [] };
    group.keys.push(key);
    groups.set(category, group);
  }
  for (const group of groups.values()) {
    group.keys.sort((a, b) => a.localeCompare(b));
    categories[group.category] = group.keys;
    textureGroups.push(group);
  }
}

rebuildTextureGroups();

export function setTexturePreviewOverride(uniformName: string, key?: string): void {
  if (key) previewOverrides.set(uniformName, key);
  else previewOverrides.delete(uniformName);
}

export function getTexturePreviewOverride(uniformName: string): string | undefined {
  return previewOverrides.get(uniformName);
}

export function getAsset(key: string): TextureAsset | undefined { return assets.get(key)?.asset; }
export function getPack(key: string): TexturePack | undefined { const entry = assets.get(key); return entry && (depotPacks[entry.asset.pack] ?? manifests.find((m) => m.assets[key])?.packs[entry.asset.pack]); }
export function previewUrl(key: string): string {
  if (/^(https?:|data:|blob:)/i.test(key)) return key;
  if (key === UPLOAD_TEXTURE_KEY) return urlByKey[DEFAULT_TEXTURE_KEY];
  if (key === WEBCAM_TEXTURE_KEY) return NO_WEBCAM_URL;
  const candidate = candidates(key)[0];
  if (assetPreviewUrls.has(candidate)) return assetPreviewUrls.get(candidate)!;
  if (urlByKey[candidate]) return urlByKey[candidate];
  const entry = assets.get(candidate);
  if (!entry) return urlByKey[DEFAULT_TEXTURE_KEY];
  for (const format of ["avif", "webp", "png"]) {
    const variant = [...(entry.asset.variants[format] ?? [])].sort((a, b) => a.w - b.w).at(-1);
    if (variant) return textureAssetUrl(entry.baseUrl, variant.path);
  }
  return urlByKey[DEFAULT_TEXTURE_KEY];
}
export function notices(): string[] {
  return [...new Set(
    manifests.flatMap((m) => Object.values(m.packs)
      .map((p) => p.requiresNotice)
      .filter((n): n is string => Boolean(n))),
  )];
}

const urlByKey: Record<string, string> = { [DEFAULT_TEXTURE_KEY]: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4/58BAAT/Af9dfQKHAAAAAElFTkSuQmCC" };
const loaderByKey: Record<string, () => Promise<string>> = {};
function candidates(key: string): string[] { const normalized = key.replace(/\.(webp|avif|jpe?g)$/i, ".png"); return [normalized, normalized.endsWith(".png") ? normalized : `${normalized}.png`]; }
export async function splatSpriteUrl(key: string, minWidth = Infinity): Promise<string> { if (/^(https?:|data:|blob:)/i.test(key)) return key; if (key === UPLOAD_TEXTURE_KEY) return urlByKey[DEFAULT_TEXTURE_KEY]; if (key === WEBCAM_TEXTURE_KEY) return NO_WEBCAM_URL; for (const candidate of candidates(key)) { if (urlByKey[candidate]) return urlByKey[candidate]; const entry = assets.get(candidate); if (entry) { const path = textureVariantUrl(entry.asset.variants, minWidth); if (path) return textureAssetUrl(entry.baseUrl, path); } if (loaderByKey[candidate]) return loaderByKey[candidate](); } return urlByKey[DEFAULT_TEXTURE_KEY]; }
export async function resolvePrecise(key: string): Promise<string | null> { const entry = assets.get(candidates(key)[0]); const png = entry?.asset.variants.png; if (!entry || !png?.length) return splatSpriteUrl(key); return textureAssetUrl(entry.baseUrl, [...png].sort((a, b) => b.w - a.w)[0].path); }
