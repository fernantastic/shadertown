import type { ShaderCanvas } from "../ShaderCanvas";
import { allKeys, splatSpriteUrl } from "./textures";

export function parseSampler2DUniforms(source: string): string[] {
  const uniforms: string[] = [];
  const regex = /uniform\s+sampler2D\s+(\w+)\s*;/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    uniforms.push(match[1]);
  }
  return uniforms;
}

export async function loadTexturesForShader(
  canvas: ShaderCanvas,
  fragmentSource: string,
  presetCamera?: Record<string, number[] | string>,
): Promise<void> {
  const uniforms = parseSampler2DUniforms(fragmentSource);
  if (uniforms.length === 0) return;

  for (const uniformName of uniforms) {
    const presetName = presetCamera?.[uniformName];
    if (typeof presetName === "string" && presetName) {
      const url = await splatSpriteUrl(presetName);
      await canvas.setTexture(uniformName, url);
    } else if (allKeys.length > 0) {
      await canvas.setTexture(uniformName, await splatSpriteUrl(allKeys[0]));
    }
  }
}
