import shaderlibraryManifest from "../assets/shaderlibrary-assets.json";
import localManifest from "../../projects/restofus/assets/local-assets.json";
import noWebcamUrl from "../assets/nowebcam.jpg?url";

export interface Variant { w: number; path: string }
export interface TextureAsset { pack: string; w: number; h: number; depth: 8 | 16; alpha: boolean; colorSpace: "srgb" | "data"; tiling: boolean; master: boolean; sha256: string; variants: Record<string, Variant[]> }
export interface TexturePack { title: string; author: string; url: string; license: string; tags: string[]; requiresNotice?: string }
interface TextureManifest { baseUrl: string; packs: Record<string, TexturePack>; assets: Record<string, TextureAsset> }

const manifests = [shaderlibraryManifest, localManifest] as TextureManifest[];
const assets = new Map<string, { asset: TextureAsset; baseUrl: string }>();
for (const manifest of manifests) for (const [key, asset] of Object.entries(manifest.assets)) if (!assets.has(key)) assets.set(key, { asset, baseUrl: manifest.baseUrl });

export const categories: Record<string, string[]> = {};
export const DEFAULT_TEXTURE_KEY = "default/yellow.png";
export const WEBCAM_TEXTURE_KEY = "webcam";
export const NO_WEBCAM_URL = noWebcamUrl;
export const DEFAULT_SKYBOX_KEY = "hdr/courtyard.png";
export const allKeys: string[] = [DEFAULT_TEXTURE_KEY, WEBCAM_TEXTURE_KEY];
const previewOverrides = new Map<string, string>();
categories[WEBCAM_TEXTURE_KEY] = [WEBCAM_TEXTURE_KEY];
for (const key of assets.keys()) { const category = key.split("/")[0]; (categories[category] ??= []).push(key); allKeys.push(key); }
for (const list of Object.values(categories)) list.sort((a, b) => a.localeCompare(b));

export function setTexturePreviewOverride(uniformName: string, key?: string): void {
  if (key) previewOverrides.set(uniformName, key);
  else previewOverrides.delete(uniformName);
}

export function getTexturePreviewOverride(uniformName: string): string | undefined {
  return previewOverrides.get(uniformName);
}

export function getAsset(key: string): TextureAsset | undefined { return assets.get(key)?.asset; }
export function getPack(key: string): TexturePack | undefined { const entry = assets.get(key); return entry && manifests.find((m) => m.assets[key])?.packs[entry.asset.pack]; }
export function previewUrl(key: string): string {
  if (key === WEBCAM_TEXTURE_KEY) return NO_WEBCAM_URL;
  const candidate = candidates(key)[0];
  if (urlByKey[candidate]) return urlByKey[candidate];
  const entry = assets.get(candidate);
  if (!entry) return urlByKey[DEFAULT_TEXTURE_KEY];
  for (const format of ["avif", "webp", "png"]) {
    const variant = [...(entry.asset.variants[format] ?? [])].sort((a, b) => a.w - b.w).at(-1);
    if (variant) return assetUrl(entry.baseUrl, variant.path);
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
function assetUrl(base: string, path: string): string { return `${base.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`; }
export async function splatSpriteUrl(key: string, minWidth = Infinity): Promise<string> { if (key === WEBCAM_TEXTURE_KEY) return NO_WEBCAM_URL; for (const candidate of candidates(key)) { if (urlByKey[candidate]) return urlByKey[candidate]; const entry = assets.get(candidate); if (entry) for (const format of ["avif", "webp", "png"]) { const variants = [...(entry.asset.variants[format] ?? [])].sort((a, b) => a.w - b.w); const selected = variants.find((v) => v.w >= minWidth) ?? variants.at(-1); if (selected) return assetUrl(entry.baseUrl, selected.path); } if (loaderByKey[candidate]) return loaderByKey[candidate](); } return urlByKey[DEFAULT_TEXTURE_KEY]; }
export async function resolvePrecise(key: string): Promise<string | null> { const entry = assets.get(candidates(key)[0]); const png = entry?.asset.variants.png; if (!entry || !png?.length) return splatSpriteUrl(key); return assetUrl(entry.baseUrl, [...png].sort((a, b) => b.w - a.w)[0].path); }
