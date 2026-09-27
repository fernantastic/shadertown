import assert from "node:assert/strict";
import test from "node:test";
import { buildExportManifest, bundledEntries, filterAndSortEntries, librarySlug, manifestPacks, mergeEntries, mergePacks } from "../src/shaderlibrary/libraryManagerModel.ts";

const manifest = {
  id: "test-library",
  baseUrl: "/api/assets/v1",
  public: true,
  generated: "2026-01-01T00:00:00.000Z",
  packs: {
    stone: { keyspace: "surfaces", title: "Stone Pack", author: "A", url: "", license: "CC0", tags: ["rock"] },
    light: { keyspace: "hdr", title: "Light Pack", author: "B", url: "", license: "CC0", tags: ["sky"] },
  },
  assets: {
    "surfaces/granite.png": { pack: "stone", w: 1024, h: 1024, depth: 8, alpha: false, colorSpace: "srgb", tiling: true, master: true, sha256: "one", variants: { webp: [{ w: 1024, path: "webp/stone/granite.webp" }, { w: 256, path: "webp/stone/granite@256.webp" }] } },
    "hdr/studio.png": { pack: "light", w: 2048, h: 1024, depth: 8, alpha: false, colorSpace: "data", tiling: false, master: true, sha256: "two", variants: { webp: [{ w: 1024, path: "webp/light/studio.webp" }] } },
  },
};

const depotPack = { id: "fabric", keyspace: "cloth", title: "Fabric Pack", author: "C", url: "", license: "CC0", tags: ["textile"] };
const replacementPack = { id: "stone", keyspace: "surfaces", title: "Updated Stone", author: "A", url: "", license: "CC0", tags: ["rock"] };
const depotTextures = [
  { id: "surfaces/granite", key: "surfaces/granite.png", category: "surfaces", name: "granite", size: 900, uploaded: "2026-03-02T00:00:00.000Z", previewUrl: "/api/assets/library/surfaces/granite@preview.webp", variants: { preview: "/api/assets/library/surfaces/granite@preview.webp?v=1", "2048": "/api/assets/library/surfaces/granite@2048.webp?v=1", "4096": "/api/assets/library/surfaces/granite@4096.webp?v=1" }, format: "webp", packId: "stone", colorSpace: "srgb", tiling: true },
  { id: "cloth/linen", key: "cloth/linen.png", category: "cloth", name: "linen", size: 1200, uploaded: "2026-03-03T00:00:00.000Z", previewUrl: "/api/assets/library/cloth/linen@preview.png", variants: { preview: "/api/assets/library/cloth/linen@preview.png", "2048": "/api/assets/library/cloth/linen@2048.png" }, format: "png", packId: "fabric", colorSpace: "data", tiling: false },
];

test("normalizes pack IDs and texture names consistently", () => {
  assert.equal(librarySlug("  My Texture.JPG  "), "my-texture");
  assert.equal(librarySlug("Noise (Blue) #2"), "noise-blue-2");
  assert.equal(librarySlug("***"), "");
});

test("builds bundled cards using the small preview variant", () => {
  const entries = bundledEntries(manifest);
  assert.equal(entries.length, 2);
  assert.deepEqual({ key: entries[0].key, name: entries[0].name, category: entries[0].category, packId: entries[0].packId, origin: entries[0].origin, preview: entries[0].preview }, { key: "surfaces/granite.png", name: "granite", category: "surfaces", packId: "stone", origin: "bundled", preview: "/api/assets/v1/webp/stone/granite@256.webp" });
});

test("R2 textures override matching bundled assets and add new assets", () => {
  const entries = mergeEntries(manifest, depotTextures);
  assert.equal(entries.length, 3);
  const granite = entries.find((entry) => entry.key === "surfaces/granite.png");
  assert.equal(granite.origin, "r2");
  assert.equal(granite.size, 900);
  assert.equal(entries.find((entry) => entry.key === "cloth/linen.png").origin, "r2");
});

test("R2 pack metadata overrides bundled metadata without losing other packs", () => {
  const packs = mergePacks(manifestPacks(manifest), new Map([[replacementPack.id, replacementPack], [depotPack.id, depotPack]]));
  assert.equal(packs.size, 3);
  assert.equal(packs.get("stone").title, "Updated Stone");
  assert.equal(packs.get("light").title, "Light Pack");
});

test("filters across pack titles, origins, and selected packs", () => {
  const entries = mergeEntries(manifest, depotTextures);
  const packs = mergePacks(manifestPacks(manifest), new Map([[depotPack.id, depotPack]]));
  assert.deepEqual(filterAndSortEntries(entries, packs, { query: "fabric" }).map((entry) => entry.key), ["cloth/linen.png"]);
  assert.deepEqual(filterAndSortEntries(entries, packs, { origin: "bundled" }).map((entry) => entry.key), ["hdr/studio.png"]);
  assert.deepEqual(filterAndSortEntries(entries, packs, { packId: "stone" }).map((entry) => entry.key), ["surfaces/granite.png"]);
});

test("sorts texture results by name, newest upload, and size", () => {
  const entries = mergeEntries(manifest, depotTextures);
  const packs = manifestPacks(manifest);
  assert.deepEqual(filterAndSortEntries(entries, packs, { sort: "name" }).map((entry) => entry.key), ["cloth/linen.png", "hdr/studio.png", "surfaces/granite.png"]);
  assert.equal(filterAndSortEntries(entries, packs, { sort: "newest" })[0].key, "cloth/linen.png");
  assert.equal(filterAndSortEntries(entries, packs, { sort: "size" })[0].key, "cloth/linen.png");
});

test("exports one merged manifest with valid bundled and R2 paths", () => {
  const generated = "2026-04-01T00:00:00.000Z";
  const originalPath = manifest.assets["surfaces/granite.png"].variants.webp[0].path;
  const output = buildExportManifest(manifest, new Map([[depotPack.id, depotPack]]), depotTextures, generated);
  assert.equal(output.baseUrl, "/api/assets");
  assert.equal(output.generated, generated);
  assert.equal(output.packs.fabric.title, "Fabric Pack");
  assert.equal(output.assets["hdr/studio.png"].variants.webp[0].path, "v1/webp/light/studio.webp");
  assert.deepEqual(output.assets["surfaces/granite.png"].variants.webp.map((variant) => variant.path), ["library/surfaces/granite@2048.webp", "library/surfaces/granite@4096.webp"]);
  assert.equal(output.assets["cloth/linen.png"].variants.png[0].w, 2048);
  assert.equal(manifest.assets["surfaces/granite.png"].variants.webp[0].path, originalPath);
});
