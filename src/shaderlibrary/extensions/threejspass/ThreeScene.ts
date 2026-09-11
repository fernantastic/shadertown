import * as THREE from "three";

/**
 * ThreeScene — lightweight wrapper around a Three.js scene, camera and
 * renderer used by ShaderPassThree and cubemap geo passes.
 *
 * When constructed with an external WebGL context, Three.js shares that
 * context with ShaderCanvas (zero-copy texture interop).
 */
export class ThreeScene {
  readonly canvas: HTMLCanvasElement;
  readonly camera: THREE.PerspectiveCamera;
  readonly scene: THREE.Scene;
  readonly renderer: THREE.WebGLRenderer;
  private readonly ownsCanvas: boolean;

  /** Far clip — matches the raymarch MAX_DIST (10.0) so depth compares line up. */
  private static readonly FAR_CLIP = 10.0;

  constructor(gl?: WebGL2RenderingContext) {
    // Either share ShaderCanvas's canvas/context (preferred), or fall back to
    // an owned offscreen canvas/context when no external GL is supplied.
    if (gl) {
      this.canvas = gl.canvas as HTMLCanvasElement;
      this.ownsCanvas = false;
    } else {
      this.canvas = document.createElement("canvas");
      Object.assign(this.canvas.style, {
        position: "fixed",
        top: "-9999px",
        left: "-9999px",
        width: "0",
        height: "0",
      });
      document.body.appendChild(this.canvas);
      this.ownsCanvas = true;
    }

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      65.3,
      window.innerWidth / window.innerHeight,
      0.1,
      ThreeScene.FAR_CLIP,
    );
    this.camera.position.set(0, 0.515, -2.424);
    this.camera.lookAt(0, 0.364, 0);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      context: gl,
      alpha: true,
      antialias: true,
    });
    // We only ever render into render targets (geo passes + cubemap), never to
    // the drawing buffer, so don't size the shared canvas — ShaderCanvas owns it.
    if (this.ownsCanvas) {
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      this.renderer.setPixelRatio(window.devicePixelRatio);
    }

    // Default lighting
    const ambient = new THREE.AmbientLight(0xffffff, 0.5);
    this.scene.add(ambient);
    const directional = new THREE.DirectionalLight(0xffffff, 0.8);
    directional.position.set(1, 1, 1);
    this.scene.add(directional);

    this.cubeDepthMaterial = new THREE.ShaderMaterial({
      vertexShader: `
        varying float vDepth;
        uniform float u_far_clip;
        void main() {
          vec4 viewPos = modelViewMatrix * vec4(position, 1.0);
          vDepth = clamp(length(viewPos.xyz) / u_far_clip, 0.0, 1.0);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying float vDepth;

        vec4 packDepthToRGBA(const in float depth) {
          const vec4 bitShift = vec4(
            256.0 * 256.0 * 256.0,
            256.0 * 256.0,
            256.0,
            1.0
          );
          const vec4 bitMask = vec4(
            0.0,
            1.0 / 256.0,
            1.0 / 256.0,
            1.0 / 256.0
          );
          vec4 res = fract(depth * bitShift);
          res -= res.xxyz * bitMask;
          return res;
        }

        void main() {
          gl_FragColor = packDepthToRGBA(vDepth);
        }
      `,
      uniforms: {
        u_far_clip: { value: 10.0 },
      },
    });
  }

  /** Convenience – add an object to the scene. */
  add(obj: THREE.Object3D): void {
    this.scene.add(obj);
  }

  /**
   * Run a block that renders into Three render targets in the shared GL context,
   * and GUARANTEE the context is handed back to ShaderCanvas's raw-GL draws in a
   * clean state — default framebuffer bound, Three's state reset — even if the
   * block throws.
   *
   * This is the single enforced seam between Three and the raw-GL renderer. The
   * subtle, recurring bug it prevents: `renderer.resetState()` only clears
   * Three's *own* cached state, it does NOT issue `gl.bindFramebuffer(null)`, so
   * a render target's FBO stays bound at the GL level. The next raw-GL draw that
   * samples that same texture then trips WebGL's framebuffer-feedback-loop
   * rejection (black frame). `setRenderTarget(null)` is the real unbind — doing
   * it here, in a `finally`, means no call site can forget it.
   */
  withRenderPass<T>(fn: () => T): T {
    try {
      return fn();
    } finally {
      this.renderer.setRenderTarget(null);
      this.renderer.resetState();
    }
  }

  // ── Equirectangular image → cubemap (samplerCube textures, e.g. u_sky1) ──

  /** Cubemap render targets keyed by source URL, so the raw WebGLTextures stay
   *  valid (and deduped) for as long as ShaderCanvas binds them. */
  private _cubeTextures = new Map<string, THREE.WebGLCubeRenderTarget>();

  /**
   * Convert an equirectangular image to a cubemap and return the underlying raw
   * WebGLTexture so ShaderCanvas can bind it as a `samplerCube` in its raw-WebGL2
   * pass. Replaces the hand-rolled converter; lives here because Three.js is
   * lazy-loaded and owns the shared renderer. Results are cached per URL.
   */
  async equirectToCubemap(url: string): Promise<WebGLTexture | null> {
    const rawOf = (rt: THREE.WebGLCubeRenderTarget): WebGLTexture | null => {
      const p = this.renderer.properties.get(rt.texture) as {
        __webglTexture?: WebGLTexture;
      };
      return p?.__webglTexture ?? null;
    };

    const cached = this._cubeTextures.get(url);
    if (cached) return rawOf(cached);

    const equirect = await new Promise<THREE.Texture>((resolve, reject) => {
      const loader = new THREE.TextureLoader();
      // External skyboxes require anonymous CORS
      // request — otherwise the cube map taints the canvas and screenshot and
      // video export start throwing. Three defaults to "anonymous", but state
      // it explicitly: it is load-bearing, not incidental.
      loader.setCrossOrigin("anonymous");
      loader.load(url, resolve, undefined, reject);
    });
    // JPG/PNG skyboxes are authored in sRGB; tagging keeps the cube visually
    // close to the previous raw-copy converter under colour management.
    equirect.colorSpace = THREE.SRGBColorSpace;

    const rt = new THREE.WebGLCubeRenderTarget(1024, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    // withRenderPass restores the default framebuffer afterward (see its doc) —
    // otherwise the cube RT's FBO stays bound and the next raw-GL draw sampling
    // this cube as u_sky1 forms a feedback loop (black frame).
    this.withRenderPass(() => {
      this.renderer.resetState(); // isolate from ShaderCanvas's prior raw-GL draws
      rt.fromEquirectangularTexture(this.renderer, equirect);
    });
    equirect.dispose();
    this._cubeTextures.set(url, rt);

    const tex = rawOf(rt);
    const sharedGl = this.renderer.getContext() as WebGL2RenderingContext;
    return tex && sharedGl.isTexture(tex) ? tex : null;
  }

  /** Remove every object that is not a default light. */
  clear(): void {
    const keep: THREE.Object3D[] = [];
    this.scene.traverse((child) => {
      if (child instanceof THREE.Light) keep.push(child);
    });
    while (this.scene.children.length > 0) {
      this.scene.remove(this.scene.children[0]);
    }
    for (const l of keep) this.scene.add(l);
  }


  private _cubeState: {
    camera: THREE.CubeCamera;
    colorTarget: THREE.WebGLCubeRenderTarget;
    depthTarget: THREE.WebGLCubeRenderTarget;
    /** Configured (full-resolution) face size. */
    baseSize: number;
    /** Current face size after applying the cube downsample. */
    size: number;
    far: number;
  } | null = null;

  /** Packs linear depth into RGBA so samplerCube can read it in the shader. */
  private readonly cubeDepthMaterial: THREE.ShaderMaterial;

  /**
   * Enable cubemap rendering of the Three.js scene. Creates a CubeCamera and
   * two WebGLCubeRenderTargets (color + packed depth). In shared-context mode,
   * both textures are exposed directly to ShaderCanvas as
   * `u_pass_geo_cube` / `u_pass_geo_cube_depth` (no copy).
   *
   * Call once from experiment init().  Each frame, call renderSceneCubemap().
   */
  enableSceneCubemap(size: number, near: number, far: number): void {
    // Recreate if already enabled
    if (this._cubeState) {
      this._cubeState.colorTarget.dispose();
      this._cubeState.depthTarget.dispose();
      this.scene.remove(this._cubeState.camera);
      this._cubeState = null;
    }

    const colorTarget = new THREE.WebGLCubeRenderTarget(size, {
      format: THREE.RGBAFormat,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const depthTarget = new THREE.WebGLCubeRenderTarget(size, {
      format: THREE.RGBAFormat,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });

    const camera = new THREE.CubeCamera(near, far, colorTarget);
    this.scene.add(camera);

    this._cubeState = {
      camera,
      colorTarget,
      depthTarget,
      baseSize: size,
      size,
      far,
    };
  }

  /**
   * Render the scene cubemap for the current frame.
   * Must be called every frame after enableSceneCubemap().
   */
  renderSceneCubemap(
    setTextureGLCube: (name: string, tex: WebGLTexture | null) => void,
    eggCenter: THREE.Vector3,
    options: {
      renderColor?: boolean;
      renderDepth?: boolean;
      /** Multiplier on the configured face size (1 = full). */
      downsample?: number;
    } = {},
  ): void {
    const cs = this._cubeState;
    if (!cs) return;

    const renderColor = options.renderColor !== false;
    const renderDepth = options.renderDepth !== false;

    // Apply cube downsample by recreating the targets when the face size changes.
    const downsample = options.downsample ?? 1;
    const wantSize = Math.max(1, Math.round(cs.baseSize * downsample));
    if (wantSize !== cs.size) {
      cs.colorTarget.dispose();
      cs.depthTarget.dispose();
      cs.colorTarget = new THREE.WebGLCubeRenderTarget(wantSize, {
        format: THREE.RGBAFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      cs.depthTarget = new THREE.WebGLCubeRenderTarget(wantSize, {
        format: THREE.RGBAFormat,
        generateMipmaps: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
      cs.size = wantSize;
    }

    // Position CubeCamera at egg centre
    cs.camera.position.copy(eggCenter);

    // withRenderPass restores the default framebuffer afterward, so the raw-GL
    // draws that sample u_pass_geo_cube(_depth) don't form a feedback loop with
    // the cube target's still-bound FBO (CubeCamera.update leaves it bound).
    this.withRenderPass(() => {
      // Shared context: isolate Three.js state changes from raw WebGL draws.
      this.renderer.resetState();

      // ── Color cubemap ──
      if (renderColor) {
        cs.camera.renderTarget = cs.colorTarget;
        cs.camera.update(this.renderer, this.scene);
      }

      // ── Depth cubemap (packed RGBA) ──
      if (renderDepth) {
        const prevOverride = this.scene.overrideMaterial;
        this.scene.overrideMaterial = this.cubeDepthMaterial;
        this.cubeDepthMaterial.uniforms.u_far_clip.value = cs.far;
        cs.camera.renderTarget = cs.depthTarget;
        cs.camera.update(this.renderer, this.scene);
        this.scene.overrideMaterial = prevOverride;
      }
    });

    const colorProps = this.renderer.properties.get(cs.colorTarget.texture) as {
      __webglTexture?: WebGLTexture;
    };
    const depthProps = this.renderer.properties.get(cs.depthTarget.texture) as {
      __webglTexture?: WebGLTexture;
    };
    const colorTex = colorProps?.__webglTexture ?? null;
    const depthTex = depthProps?.__webglTexture ?? null;

    // Guard: if the renderer is not sharing ShaderCanvas's GL context,
    // don't bind invalid foreign textures.
    const sharedGl = this.renderer.getContext() as WebGL2RenderingContext;
    setTextureGLCube(
      "u_pass_geo_cube",
      colorTex && sharedGl.isTexture(colorTex) ? colorTex : null,
    );
    setTextureGLCube(
      "u_pass_geo_cube_depth",
      depthTex && sharedGl.isTexture(depthTex) ? depthTex : null,
    );
  }

  /**
   * Tear down the cubemap resources. Call from experiment destroy().
   */
  disableSceneCubemap(
    setTextureGLCube: (name: string, tex: WebGLTexture | null) => void,
  ): void {
    const cs = this._cubeState;
    if (!cs) return;
    cs.colorTarget.dispose();
    cs.depthTarget.dispose();
    this.scene.remove(cs.camera);
    setTextureGLCube("u_pass_geo_cube", null);
    setTextureGLCube("u_pass_geo_cube_depth", null);
    this._cubeState = null;
  }

  /** Release all GPU resources and remove the DOM canvas. */
  dispose(): void {
    if (this._cubeState) {
      // Release cubemap resources. Caller should still unregister via
      // disableSceneCubemap() during experiment teardown.
      this._cubeState.colorTarget.dispose();
      this._cubeState.depthTarget.dispose();
      this.scene.remove(this._cubeState.camera);
      this._cubeState = null;
    }
    this.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.cubeDepthMaterial.dispose();
    for (const rt of this._cubeTextures.values()) rt.dispose();
    this._cubeTextures.clear();
    this.renderer.dispose();
    if (this.ownsCanvas) {
      this.canvas.remove();
    }
  }
}
