import * as THREE from 'three/webgpu';
import { THREEJS_PASS_EXTENSION } from '../threejspass';
import {
  uniform, mix, pmremTexture, reference,
  hue, saturation,
  normalWorld,
  positionWorld, positionWorldDirection, reflectVector,
} from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export { THREE };
void THREEJS_PASS_EXTENSION;


export interface EnvSettings {
  /** Blend factor between the two HDR cubemaps (0 = first only, 1 = second only). */
  mix: number;
  /** Blend from the mixed cubemaps toward the mesh normal (0 = cubemaps, 1 = normals). */
  procedural: number;
  /** Overall environment intensity multiplier. */
  intensity: number;
  /** Hue rotation in [0, 1] (applied post-intensity). */
  hue: number;
  /** Saturation in [0, 1] (applied post-hue). 1 = keep, 0 = greyscale. */
  saturation: number;
}

const DEFAULT_SETTINGS: EnvSettings = {
  mix: 0,
  procedural: 0,
  intensity: 1,
  hue: 0,
  saturation: 1,
};


/**
 * ThreeWebGPU — standalone WebGPU Three.js experiment environment.
 *
 * Manages a dedicated `WebGPURenderer` (fully separate from the project's
 * WebGL-based ShaderCanvas pipeline) and a TSL node-graph environment system:
 *
 *   - Two HDR cubemaps with a height‑driven blend (`mix`)
 *   - A procedural fallback that blends toward the surface normal
 *   - Post‑effect hue / saturation / intensity adjustments
 *
 * Add your own meshes to `.scene`, then call `.render()` each frame.
 * Settings are exposed as a `PresetSource` via `registerPresetSource()`.
 *
 * @example
 * ```ts
 * const env = new ThreeWebGPU(ctx, container);
 * env.setHdrTextures(hdrUrl1, hdrUrl2);
 * env.scene.add(myMesh);
 * // In update():
 * env.controls.update();
 * env.render();
 * ```
 */
export class ThreeWebGPU {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly domElement: HTMLCanvasElement;

  readonly settings: EnvSettings = { ...DEFAULT_SETTINGS };

  // TSL reference uniforms (mirror properties on `settings`)
  private _mixNode = reference('mix', 'float', this.settings);
  private _proceduralNode = reference('procedural', 'float', this.settings);
  private _intensityNode = reference('intensity', 'float', this.settings);
  private _hueNode = reference('hue', 'float', this.settings);
  private _saturationNode = reference('saturation', 'float', this.settings);

  // Rotation matrices for the two cubemaps (set via .setEnvRotation())
  private readonly _rot1 = uniform(new THREE.Matrix4());
  private readonly _rot2 = uniform(new THREE.Matrix4());

  // Blur control for the background pass (0 = sharp, >0 = blurred)
  private readonly _blurNode = uniform(0);

  // Saved textures so we can update environmentNode on re-load
  private _hdrUrl1: string | null = null;
  private _hdrUrl2: string | null = null;

  private _container: HTMLElement;
  private _onResize: (() => void) | null = null;

  /** Whether the environment node system has been initialised. */
  private _envBuilt = false;


  /** Resolves once `renderer.init()` has completed. */
  readonly ready: Promise<void>;
  private _ready = false;

  constructor(container?: HTMLElement) {
    this._container = container ?? document.body;

    // ── Camera ──
    const initialDistance = 2;
    this.camera = new THREE.PerspectiveCamera(
      45, window.innerWidth / window.innerHeight, 0.25, 20,
    );
    this.camera.position.set(
      -1.8 * initialDistance,
       0.6 * initialDistance,
       2.7 * initialDistance,
    );

    // ── Scene ──
    this.scene = new THREE.Scene();

    // ── Default lights (override or remove in your experiment) ──
    const ambient = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(ambient);
    const directional = new THREE.DirectionalLight(0xffffff, 1.2);
    directional.position.set(5, 10, 7);
    this.scene.add(directional);
    const backLight = new THREE.DirectionalLight(0x4488ff, 0.4);
    backLight.position.set(-3, 0, -5);
    this.scene.add(backLight);

    // ── Renderer ──
    this.renderer = new THREE.WebGPURenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    // Match the output color space to the working space so the internal
    // outputColorTransform shader becomes a pass-through, avoiding WGSL
    // compilation issues on some browser/GPU combos.
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.domElement = this.renderer.domElement;
    this._container.appendChild(this.domElement);

    // ── Controls ──
    this.controls = new OrbitControls(this.camera, this.domElement);
    this.controls.minDistance = 2;
    this.controls.maxDistance = 10;

    // ── Resize ──
    const onResize = (): void => {
      this.camera.aspect = window.innerWidth / window.innerHeight;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);
    this._onResize = onResize;

    // ── Async WebGPU backend init ──
    // Kick off immediately so the device is ready ASAP. `render()` gracefully
    // skips frames until the promise resolves. If init fails (e.g. no WebGPU
    // support, or shader compilation errors), log a warning so the user knows.
    this.ready = this.renderer.init()
      .then(() => {
        this._ready = true;
      })
      .catch((err: unknown) => {
        console.warn('[ThreeWebGPU] WebGPU renderer init failed:', err);
      });
  }


  /**
   * Load two equirectangular HDR textures and build the environment node graph.
   * After calling this, the scene's `.environmentNode` and `.backgroundNode`
   * are wired to the TSL node graph that blends, rotates and tints the cubemaps.
   */
  async setHdrTextures(url1: string, url2: string): Promise<void> {
    this._hdrUrl1 = url1;
    this._hdrUrl2 = url2;

    const [tex1, tex2] = await Promise.all([
      this._loadHdrEquirect(url1),
      this._loadHdrEquirect(url2),
    ]);

    this._buildEnvironment(tex1, tex2);
  }

  /**
   * Rotate each cubemap independently by an angle (in radians) around the Y axis.
   */
  setEnvRotation(rotY1: number, rotY2: number): void {
    this._rot1.value.makeRotationY(rotY1);
    this._rot2.value.makeRotationY(rotY2);
  }

  /**
   * Set background blur (0 = sharp, larger values = more blur).
   */
  set backgroundBlur(v: number) { this._blurNode.value = v; }
  get backgroundBlur(): number { return this._blurNode.value; }


  /**
   * Render the scene through the WebGPU renderer. Call every frame.
   * Silently skips frames until the WebGPU backend is initialised (see
   * {@link ready}).
   */
  render(): void {
    if (!this._ready) return;
    this.renderer.render(this.scene, this.camera);
  }


  /** Release all GPU resources. Call on teardown. */
  dispose(): void {
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
      this._onResize = null;
    }
    this.controls.dispose();
    this.renderer.dispose();
  }


  private _loadHdrEquirect(url: string): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(url, resolve, undefined, reject);
    });
  }

  private _buildEnvironment(
    tex1: THREE.Texture,
    tex2: THREE.Texture,
  ): void {
    // Apply sRGB colour space to match the original authored intent.
    tex1.colorSpace = THREE.SRGBColorSpace;
    tex2.colorSpace = THREE.SRGBColorSpace;

    // Rotated UVs for each cubemap
    const uv1 = reflectVector.xyz.mul(this._rot1);
    const uv2 = reflectVector.xyz.mul(this._rot2);

    // Blend between the two cubemaps driven by world Y (+ mix slider offset)
    const mixCubeMaps = mix(
      pmremTexture(tex1, uv1),
      pmremTexture(tex2, uv2),
      positionWorld.y.add(this._mixNode).clamp(),
    );

    // Procedural fallback blends the mixed cubemaps toward the surface normal
    const proceduralEnv = mix(mixCubeMaps, normalWorld, this._proceduralNode);

    // Post‑processing chain: intensity → hue → saturation
    const intensityFilter = this._intensityNode.mul(proceduralEnv);
    const hueFilter = hue(intensityFilter, this._hueNode);
    const envFinal = saturation(hueFilter, this._saturationNode);

    // these are TSL node objects, not plain textures.
    this.scene.environmentNode = envFinal;
    this.scene.environmentNode = proceduralEnv;
    this.scene.backgroundNode = pmremTexture(tex1, positionWorldDirection).context({ getTextureLevel: () => this._blurNode });

    this._envBuilt = true;
  }
}
