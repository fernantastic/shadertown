import * as THREE from "three";
import { includeFiles, PassMode, type ShaderCanvas } from "../../ShaderCanvas";
import geoInclude from "./shaders/geo.frag?raw";
import { ThreeScene } from "./ThreeScene";
import { attachThreeJSPass, type SceneCubemapConfig, type ShaderPassThree } from "./ThreeJSPass";

export { THREE };
export { ThreeScene } from "./ThreeScene";
export {
  GeoPass,
  ShaderPassThree,
  attachThreeJSPass,
  type SceneCubemapConfig,
  type ShaderPassThreeOptions,
} from "./ThreeJSPass";

/** Marker imported by extensions that require Three.js support. */
export const THREEJS_PASS_EXTENSION = true;

export interface ThreeJSPassHandle {
  three: ThreeScene;
  pass: ShaderPassThree;
  dispose(): void;
}

/** Install all runtime and shader pieces of the optional Three.js pass. */
export function createThreeJSPass(
  canvas: ShaderCanvas,
  mode: PassMode = PassMode.Single,
  options: { cubemap?: SceneCubemapConfig } = {},
): ThreeJSPassHandle {
  includeFiles["./includes/threejspass.frag"] = geoInclude;
  const three = new ThreeScene(canvas.webglContext);
  canvas.setEquirectConverter((url) => three.equirectToCubemap(url));
  const pass = attachThreeJSPass(canvas, mode, three, options);
  return {
    three,
    pass,
    dispose() {
      canvas.clearPass();
      canvas.setEquirectConverter(null);
      three.dispose();
    },
  };
}
