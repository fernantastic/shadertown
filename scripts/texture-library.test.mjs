import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { managedTextureVariants, textureAssetUrl, textureVariantUrl } from "../src/shaderlibrary/utils/textureVariants.ts";
import { inferTextureChannel, inferTextureColorSpace, inferTextureItemId } from "../src/shaderlibrary/utils/textureMetadata.ts";

for (const format of ["webp", "jpg", "png"]) {
  test(`uploaded ${format} texture resolves to a shader source`, () => {
    const url = `/api/assets/textures/custom/added@4096.${format}`;
    assert.equal(textureVariantUrl({ [format]: [{ w: 2048, path: url }] }), url);
  });
}

test("HDR variants take precedence over tone-mapped previews", () => {
  const variants = {
    hdr: [{ w: 2048, path: "/library/hdr/courtyard_2k.hdr" }],
    webp: [{ w: 512, path: "/library/hdr/courtyard_preview.webp" }],
  };
  assert.equal(textureVariantUrl(variants), variants.hdr[0].path);
});

test("managed HDR catalog entries retain their named HDR variant", () => {
  const variants = managedTextureVariants("hdr", {
    preview: "/api/assets/library/hdr/citrus@preview.webp",
    hdr: "/api/assets/library/hdr/citrus@hdr.hdr",
  });
  assert.equal(textureVariantUrl(variants), "/api/assets/library/hdr/citrus@hdr.hdr");
});

test("managed legacy texture URLs remain absolute", () => {
  const url = "https://cdn.example.com/textures/brick.webp";
  assert.equal(textureAssetUrl("", url), url);
});

test("managed depot paths remain same-origin", () => {
  assert.equal(textureAssetUrl("", "/api/assets/library/brick.webp"), "/api/assets/library/brick.webp");
});

test("every legacy texture keeps a resolvable migrated source", () => {
  const manifest = JSON.parse(readFileSync(new URL("../src/shaderlibrary/assets/shaderlibrary-assets.json", import.meta.url), "utf8"));
  const formats = ["hdr", "avif", "webp", "jpg", "png"];
  for (const [key, asset] of Object.entries(manifest.assets)) {
    const format = formats.find((candidate) => asset.variants[candidate]?.length);
    assert.ok(format, `${key} has a supported variant`);
    const selected = [...asset.variants[format]].sort((a, b) => a.w - b.w);
    const migrated = managedTextureVariants(format, Object.fromEntries(selected.map((variant) => [String(variant.w), `${manifest.baseUrl.replace(/\/$/, "")}/${variant.path.replace(/^\//, "")}`])));
    const resolved = textureVariantUrl(migrated);
    assert.ok(resolved, `${key} resolves after migration`);
    assert.equal(textureAssetUrl("", resolved), resolved);
  }
});

test("uploaded texture resolution honors the requested shader width", () => {
  const variants = {
    webp: [
      { w: 2048, path: "/api/assets/textures/custom/added@2048.webp" },
      { w: 4096, path: "/api/assets/textures/custom/added@4096.webp" },
    ],
  };
  assert.equal(textureVariantUrl(variants, 3000), variants.webp[1].path);
});

test("Poly Haven color maps use sRGB", () => {
  for (const name of ["blue_floor_tiles_01_diff_2k.png", "fabric_base_color.png", "sign_emission_4k.exr"]) {
    assert.equal(inferTextureColorSpace(name), "srgb");
  }
});

test("PBR data maps use linear data color space", () => {
  for (const name of ["blue_floor_tiles_01_ao_2k.png", "blue_floor_tiles_01_arm_2k.png", "blue_floor_tiles_01_nor_gl_2k.png", "blue_floor_tiles_01_rough_2k.png", "blue_floor_tiles_01_disp_2k.png", "material_metalness.png", "material_alpha.png"]) {
    assert.equal(inferTextureColorSpace(name), "data");
  }
});

test("unknown maps retain the selected fallback color space", () => {
  assert.equal(inferTextureColorSpace("custom_lookup.png", "data"), "data");
  assert.equal(inferTextureColorSpace("custom_photo.png", "srgb"), "srgb");
});

test("PBR maps from one material infer the same item ID", () => {
  for (const name of ["blue_floor_tiles_01_diff_2k.png", "blue_floor_tiles_01_ao_2k.png", "blue_floor_tiles_01_arm_2k.png", "blue_floor_tiles_01_nor_gl_2k.png", "blue_floor_tiles_01_disp_2k.png"]) {
    assert.equal(inferTextureItemId(name), "blue_floor_tiles_01");
  }
});

test("Poly Haven suffixes infer distinct material channels", () => {
  const channels = {
    "blue_floor_tiles_01_diff_2k.png": "diffuse",
    "blue_floor_tiles_01_nor_gl_2k.png": "normal-gl",
    "blue_floor_tiles_01_nor_dx_2k.png": "normal-dx",
    "blue_floor_tiles_01_disp_2k.png": "displacement",
    "blue_floor_tiles_01_ao_2k.png": "ao",
    "blue_floor_tiles_01_arm_2k.png": "arm",
    "blue_floor_tiles_01_ao_rough_metal_2k.png": "arm",
    "blue_floor_tiles_01_rough_2k.png": "roughness",
    "blue_floor_tiles_01_metal_2k.png": "metalness",
  };
  for (const [name, channel] of Object.entries(channels)) assert.equal(inferTextureChannel(name), channel);
});

test("common non-Poly-Haven suffixes remain supported", () => {
  const channels = {
    "material_albedo.png": "diffuse",
    "material_basecolor.png": "diffuse",
    "material_emissive.png": "emission",
    "material_normal.png": "normal",
    "material_height.png": "displacement",
    "material_ambient_occlusion.png": "ao",
    "material_metalness.png": "metalness",
    "material_opacity.png": "alpha",
    "material_specular.png": "specular",
    "material_cavity.png": "cavity",
    "material_transmission.png": "transmission",
    "material_thickness.png": "thickness",
  };
  for (const [name, channel] of Object.entries(channels)) assert.equal(inferTextureChannel(name), channel);
});
