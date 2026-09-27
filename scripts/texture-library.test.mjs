import assert from "node:assert/strict";
import test from "node:test";
import { textureVariantUrl } from "../src/shaderlibrary/utils/textureVariants.ts";

for (const format of ["webp", "jpg", "png"]) {
  test(`uploaded ${format} texture resolves to a shader source`, () => {
    const url = `/api/assets/textures/custom/added@4096.${format}`;
    assert.equal(textureVariantUrl({ [format]: [{ w: 2048, path: url }] }), url);
  });
}

test("uploaded texture resolution honors the requested shader width", () => {
  const variants = {
    webp: [
      { w: 2048, path: "/api/assets/textures/custom/added@2048.webp" },
      { w: 4096, path: "/api/assets/textures/custom/added@4096.webp" },
    ],
  };
  assert.equal(textureVariantUrl(variants, 3000), variants.webp[1].path);
});
