import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const [outputPath, packsPath] = process.argv.slice(2);
if (!outputPath || !packsPath) throw new Error("Provide index and packs output paths");

const manifest = JSON.parse(await readFile(new URL("../src/shaderlibrary/assets/shaderlibrary-assets.json", import.meta.url), "utf8"));
const assetUrl = (path) => `${manifest.baseUrl.replace(/\/$/, "")}/${path.replace(/^\//, "")}`;
const previewFormats = ["webp", "avif", "jpg", "png"];
const textureFormats = ["hdr", "avif", "webp", "jpg", "png"];
const packs = Object.fromEntries(Object.entries(manifest.packs).map(([id, pack]) => [id, { id, ...pack }]));
const textures = Object.entries(manifest.assets).flatMap(([key, asset]) => {
  const format = textureFormats.find((candidate) => asset.variants[candidate]?.length);
  if (!format) return [];
  const selected = [...asset.variants[format]].sort((a, b) => a.w - b.w);
  const preview = previewFormats.flatMap((candidate) => asset.variants[candidate] ?? []).sort((a, b) => a.w - b.w)[0] ?? selected[0];
  const id = key.replace(/\.[^.]+$/, "");
  const slash = id.indexOf("/");
  return [{
    id,
    key,
    category: slash > 0 ? id.slice(0, slash) : "textures",
    name: slash > 0 ? id.slice(slash + 1) : id,
    size: 0,
    uploaded: "",
    previewUrl: assetUrl(preview.path),
    variants: Object.fromEntries(selected.map((variant) => [String(variant.w), assetUrl(variant.path)])),
    variantSizes: {},
    format,
    packId: asset.pack,
    colorSpace: asset.colorSpace,
    tiling: asset.tiling,
    source: "",
    storage: "legacy",
  }];
});
const generated = new Date().toISOString();
const index = { version: 1, revision: randomUUID(), generated, textures, packs: Object.values(packs).sort((a, b) => a.title.localeCompare(b.title)) };
await writeFile(outputPath, `${JSON.stringify(index, null, 2)}\n`);
await writeFile(packsPath, `${JSON.stringify(packs, null, 2)}\n`);
console.log(JSON.stringify({ revision: index.revision, textures: textures.length, packs: index.packs.length }));
