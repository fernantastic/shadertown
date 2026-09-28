export type TextureColorSpace = "srgb" | "data";

const colorSuffixes = ["base_color", "basecolor", "diffuse", "diff", "albedo", "colour", "color", "emission", "emissive"];
const dataSuffixes = ["ambient_occlusion", "ambientocclusion", "ao_rough_metallic", "ao_rough_metal", "nor_gl", "nor_dx", "roughness", "metalness", "metallic", "displacement", "disp", "height", "normal", "rough", "metal", "bump", "alpha", "opacity", "mask", "glossiness", "gloss", "specular", "spec", "cavity", "transmission", "thickness", "arm", "ao", "au", "nor"];
const mapSuffixes = [...colorSuffixes, ...dataSuffixes].sort((a, b) => b.length - a.length);
const channelNames: Record<string, string> = {
  base_color: "diffuse", basecolor: "diffuse", diffuse: "diffuse", diff: "diffuse", albedo: "diffuse", colour: "diffuse", color: "diffuse",
  emission: "emission", emissive: "emission",
  ambient_occlusion: "ao", ambientocclusion: "ao", ao: "ao", au: "ao",
  ao_rough_metallic: "arm", ao_rough_metal: "arm", arm: "arm",
  nor_gl: "normal-gl", nor_dx: "normal-dx", normal: "normal", nor: "normal", bump: "normal",
  displacement: "displacement", disp: "displacement", height: "displacement",
  roughness: "roughness", rough: "roughness", glossiness: "roughness", gloss: "roughness",
  metalness: "metalness", metallic: "metalness", metal: "metalness",
  alpha: "alpha", opacity: "alpha", mask: "mask", specular: "specular", spec: "specular", cavity: "cavity", transmission: "transmission", thickness: "thickness",
};

function baseName(value: string): string {
  const path = value.replace(/[?#].*$/, "").split("/").at(-1) ?? value;
  return path.toLowerCase().replace(/\.[^.]+$/, "").replace(/[\s-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
}

function withoutResolution(value: string): string {
  return value.replace(/_(?:\d+k|\d{3,5})(?:_16bit)?$/i, "");
}

function matchingSuffix(value: string, suffixes: string[]): string | undefined {
  return suffixes.find((suffix) => value === suffix || value.endsWith(`_${suffix}`));
}

export function inferTextureColorSpace(value: string, fallback: TextureColorSpace = "srgb"): TextureColorSpace {
  const name = withoutResolution(baseName(value));
  if (matchingSuffix(name, dataSuffixes)) return "data";
  if (matchingSuffix(name, colorSuffixes)) return "srgb";
  return fallback;
}

export function inferTextureItemId(value: string): string {
  let name = withoutResolution(baseName(value));
  const suffix = matchingSuffix(name, mapSuffixes);
  if (suffix) name = name.slice(0, -(suffix.length + (name === suffix ? 0 : 1)));
  return name.replace(/^_|_$/g, "") || baseName(value) || "texture";
}

export function inferTextureChannel(value: string): string {
  const name = withoutResolution(baseName(value));
  const suffix = matchingSuffix(name, mapSuffixes);
  return suffix ? channelNames[suffix] ?? suffix : "texture";
}
