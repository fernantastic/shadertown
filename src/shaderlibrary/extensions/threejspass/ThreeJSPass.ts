import * as THREE from "three";
import { ShaderPass } from "../../ShaderPass";
import { PassMode, type ShaderCanvas, type PassSetting, type PassKey } from "../../ShaderCanvas";
import { ThreeScene } from "./ThreeScene";
import threeCommon from "./shaders/three_common.frag?raw";
import depthVert from "./shaders/depth.vert?raw";
import depthFrag from "./shaders/depth.frag?raw";
import pointsVert from "./shaders/points.vert?raw";
import pointsFrag from "./shaders/points.frag?raw";
import pointsDepthFrag from "./shaders/points_depth.frag?raw";
import particlesCommon from "./shaders/particles_common.frag?raw";
import particlesFragOnly from "./shaders/particles_frag_only.frag?raw";
import normalVert from "./shaders/normal.vert?raw";
import normalFrag from "./shaders/normal.frag?raw";
// â”€â”€â”€ GeoPass â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * GeoPass â€” a single texture fed by the offscreen Three renderer (colour, depth
 * or normals). Like the other passes it is just a texture, exposed to the shader
 * by `uniformName` and shown in the dev panel by `label`.
 *
 * It owns a THREE.WebGLRenderTarget; Three renders straight into it and we expose
 * the target's GL texture to the shader with zero copy (the renderer shares
 * ShaderCanvas's context). Render targets are bottom-left origin like the
 * raymarch FBO, so geo and u_pass_1 line up under the same uv with no flip.
 */
export class GeoPass {
  texture: WebGLTexture | null = null;
  readonly target: THREE.WebGLRenderTarget;

  constructor(
    private three: ThreeScene,
    readonly label: string,
    readonly uniformName: string,
    /** "color" â†’ LINEAR filtering; "data" â†’ NEAREST (depth/normals). */
    readonly kind: "color" | "data",
    private register: (name: string, tex: WebGLTexture | null) => void,
  ) {
    const filter = kind === "color" ? THREE.LinearFilter : THREE.NearestFilter;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      format: THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      minFilter: filter,
      magFilter: filter,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.target.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.target.texture.wrapT = THREE.ClampToEdgeWrapping;
    // Note: Three renders into render targets in its linear working colour space
    // (it ignores texture.colorSpace for the output encoding). Our raw GLSL
    // samples these textures directly, so geo values are linear â€” including
    // colour, which the previous canvas path left sRGB-encoded for built-in
    // materials. This is consistent with the (already linear) scene cubemap.

    // Force the GL texture to exist now so the pass is registered (and visible
    // to the dev panel) before the first renderGeo().
    this.three.renderer.initRenderTarget(this.target);
    this.publish();
  }

  /** Resize the render target (a no-op when unchanged). */
  setSize(w: number, h: number): void {
    this.target.setSize(w, h);
  }

  /** Expose the render target's current GL texture to the shader (zero-copy).
   *  Call after rendering into the target â€” its handle can change on resize. */
  publish(): void {
    const props = this.three.renderer.properties.get(this.target.texture) as {
      __webglTexture?: WebGLTexture;
    };
    this.texture = props?.__webglTexture ?? null;
    this.register(this.uniformName, this.texture);
  }

  /** Re-register after a shader reload cleared the canvas's texture bindings. */
  reattach(): void {
    if (this.texture) this.register(this.uniformName, this.texture);
  }

  dispose(): void {
    this.register(this.uniformName, null);
    this.target.dispose();
    this.texture = null;
  }
}

/** Create and attach the optional Three.js geo pass to a canvas. */
export function attachThreeJSPass(
  canvas: ShaderCanvas,
  mode: PassMode,
  three: ThreeScene,
  options: ShaderPassThreeOptions = {},
): ShaderPassThree {
  const pass = new ShaderPassThree(
    canvas.webglContext,
    three,
    (name, texture) => canvas.setTextureGL(name, texture),
    {
      ...options,
      setTextureGLCube: (name, texture) => canvas.setTextureGLCube(name, texture),
    },
  );
  canvas.attachPass(pass, mode, Boolean(options.cubemap));
  return pass;
}

// â”€â”€â”€ ShaderPassThree â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * ShaderPassThree â€” extends ShaderPass with three additional textures fed by
 * an offscreen Three.js scene (used as a "geo pass").
 *
 * Every frame call `renderGeo()` to render the Three.js scene into the geo
 * passes' render targets (colour â†’ `u_pass_geo_color`, packed linear depth â†’
 * `u_pass_geo_depth`, normals â†’ `u_pass_geo_normals`) and, optionally, the scene
 * cubemap (`u_pass_geo_cube` / `u_pass_geo_cube_depth`).
 *
 * Because the Three renderer shares ShaderCanvas's GL context, the targets'
 * textures are sampled zero-copy â€” no readback or upload. Depth is packed into
 * RGBA for precision when compositing against the raymarch pass.
 *
 * The geo textures are registered with the ShaderCanvas (by uniformName) via the
 * `setTextureGL` callback.
 */
export interface SceneCubemapConfig {
  size: number;
  near: number;
  far: number;
  /**
   * Egg/object center used for cubemap capture this frame.
   * Returning the same mutable Vector3 each frame is recommended.
   */
  getCenter: () => THREE.Vector3;
}

export interface ShaderPassThreeOptions {
  /**
   * Callback used to register samplerCube uniforms on ShaderCanvas.
   * Required only when using cubemap capture.
   */
  setTextureGLCube?: (name: string, tex: WebGLTexture | null) => void;
  /**
   * Optional cubemap capture config. If omitted, no cubemap is rendered.
   */
  cubemap?: SceneCubemapConfig;
}

export class ShaderPassThree extends ShaderPass {
  readonly three: ThreeScene;
  readonly debugTextureNames = {
    4: "u_pass_geo_color",
    5: "u_pass_geo_depth",
    6: "u_pass_geo_normals",
  } as const;
  readonly debugCubeTextureNames = {
    7: "u_pass_geo_cube",
    8: "u_pass_geo_cube_depth",
  } as const;

  /** The three Three-fed passes (colour / packed depth / normals). */
  private geoColor!: GeoPass;
  private geoDepth!: GeoPass;
  private geoNormals!: GeoPass;

  /** Depth override material for mesh geometry. */
  private depthMaterial: THREE.ShaderMaterial;
  /** Depth material for point sprites (respects size + alpha map). */
  private pointsDepthMaterial: THREE.ShaderMaterial;
  /** Alpha threshold used by point-sprite depth writes. */
  private pointsDepthAlphaClip = 0.2;
  /** Normal override material. */
  private normalMaterial: THREE.ShaderMaterial;
  private sceneCubemap: SceneCubemapConfig | null = null;
  private readonly setTextureGLCube?: (
    name: string,
    tex: WebGLTexture | null,
  ) => void;

  /** Cache of per-vertex-shader depth materials for custom points shaders. */
  private _customDepthMaterials: Map<string, THREE.ShaderMaterial> | null =
    null;

  /**
   * Cache of per-vertex-shader depth materials for meshes with custom vertex
   * displacement (e.g. fur shells/fins). Keyed by vertex shader source.
   */
  private _customMeshDepthMaterials: Map<string, THREE.ShaderMaterial> | null =
    null;

  /**
   * THREE.Texture handles that wrap the first-pass FBO colour/data attachments
   * so they can be sampled inside Three.js point materials (e.g. to place splat
   * particles onto the raymarched terrain using its packed depth). Because the
   * Three.js renderer shares ShaderCanvas's GL context, this is a zero-copy view
   * of the same GPU textures â€” refresh it each frame via syncFirstPassTextures().
   */
  private _firstPassColor: THREE.Texture | null = null;
  private _firstPassData: THREE.Texture | null = null;

  constructor(
    gl: WebGL2RenderingContext,
    three: ThreeScene,
    setTextureGL: (name: string, tex: WebGLTexture | null) => void,
    options: ShaderPassThreeOptions = {},
  ) {
    super(gl); // base FBO pass (standard twoâ€‘pass)

    this.three = three;
    this.setTextureGLCube = options.setTextureGLCube;

    // Depth override
    this.depthMaterial = new THREE.ShaderMaterial({
      vertexShader: depthVert,
      fragmentShader: threeCommon + depthFrag,
      uniforms: {
        u_far_clip: { value: 10.0 },
      },
    });

    // Point-sprite depth material (size + alpha-tested sprite footprint)
    this.pointsDepthMaterial = new THREE.ShaderMaterial({
      vertexShader: pointsVert,
      fragmentShader: threeCommon + pointsDepthFrag,
      uniforms: {
        u_far_clip: { value: 10.0 },
        u_size: { value: 1.0 },
        u_viewport_height: { value: 1.0 },
        u_distance_shrink: { value: 1.0 },
        u_map: { value: null },
        u_use_map: { value: 0.0 },
        u_alpha_clip: { value: 0.2 },
        u_pixel_scale: { value: 1.0 },
      },
      depthTest: true,
      depthWrite: true,
      transparent: false,
      blending: THREE.NoBlending,
    });

    // Normal override
    this.normalMaterial = new THREE.ShaderMaterial({
      vertexShader: normalVert,
      fragmentShader: normalFrag,
    });

    // Create the geo passes and register them with ShaderCanvas by uniformName.
    // Each owns a Three render target that we sample zero-copy.
    this.geoColor = new GeoPass(
      three,
      "Geo (Color)",
      "u_pass_geo_color",
      "color",
      setTextureGL,
    );
    this.geoDepth = new GeoPass(
      three,
      "Geo (Depth)",
      "u_pass_geo_depth",
      "data",
      setTextureGL,
    );
    this.geoNormals = new GeoPass(
      three,
      "Geo (Normals)",
      "u_pass_geo_normals",
      "data",
      setTextureGL,
    );

    const cubemapConfig = options.cubemap;
    if (cubemapConfig && this.setTextureGLCube) {
      this.sceneCubemap = cubemapConfig;
      this.three.enableSceneCubemap(
        cubemapConfig.size,
        cubemapConfig.near,
        cubemapConfig.far,
      );
    }
  }

  // â”€â”€ Public API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Re-register the geo textures after a shader reload cleared the bindings. */
  override reattachTextures(): void {
    this.geoColor.reattach();
    this.geoDepth.reattach();
    this.geoNormals.reattach();
  }

  /** The geo passes and their pass keys/labels, for the dev panel. */
  get geoPasses(): { key: PassKey; label: string }[] {
    return [
      { key: "geoColor", label: this.geoColor.label },
      { key: "geoDepth", label: this.geoDepth.label },
      { key: "geoNormals", label: this.geoNormals.label },
    ];
  }

  /**
   * THREE.Texture views of the first-pass FBO colour + data attachments,
   * suitable for use as point-material uniforms. The same handles are returned
   * on every call; bind them once and keep them refreshed with
   * syncFirstPassTextures() each frame before renderGeo().
   */
  getFirstPassTextures(): { color: THREE.Texture; data: THREE.Texture } {
    if (!this._firstPassColor) {
      this._firstPassColor = this._wrapExternalTexture();
      this._firstPassData = this._wrapExternalTexture();
    }
    return { color: this._firstPassColor, data: this._firstPassData! };
  }

  /**
   * Point the wrapped first-pass texture handles at the current FBO
   * attachments. Call once per frame before renderGeo() so point materials read
   * the latest first-pass colour/depth. Note: in the standard loop the FBO holds
   * the *previous* frame's first pass (it is re-rendered after update()), which
   * is fine for slow-moving cameras.
   */
  syncFirstPassTextures(): void {
    if (!this._firstPassColor) return;
    this._bindRawTexture(this._firstPassColor, this.colorAttachment);
    this._bindRawTexture(this._firstPassData!, this.dataAttachment);
  }

  private _wrapExternalTexture(): THREE.Texture {
    const t = new THREE.Texture();
    t.minFilter = THREE.NearestFilter;
    t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    return t;
  }

  /** Make a THREE.Texture handle bind a raw, externally-owned WebGLTexture. */
  private _bindRawTexture(t: THREE.Texture, raw: WebGLTexture | null): void {
    if (!raw) return;
    const props = this.three.renderer.properties.get(t) as {
      __webglTexture?: WebGLTexture;
      __webglInit?: boolean;
    };
    props.__webglTexture = raw;
    props.__webglInit = true;
  }

  /** Set alpha clip used when point sprites write to geo depth. */
  setPointsDepthAlphaClip(alphaClip: number): void {
    this.pointsDepthAlphaClip = Math.max(0.0, Math.min(1.0, alphaClip));
  }

  /**
   * Helper to create a point material that is compatible with the geo pass.
   * It uses the project's custom points shaders and supports resolution-independent
   * clipping.
   */
  createPointsMaterial(
    options: {
      size?: number;
      color?: THREE.Color;
      map?: THREE.Texture;
      transparent?: boolean;
      blending?: THREE.Blending;
      depthWrite?: boolean;
      depthTest?: boolean;
      alphaClip?: number;
      opacity?: number;
      /** Custom vertex shader source. If omitted the default points.vert is used. */
      vertexShader?: string;
      /**
       * Custom fragment shader source. If omitted the default points.frag
       * is used. `three_common.frag` (packDepthToRGBA) and
       * `particles_frag_only.frag` (getPointAlpha / getPointCoverage) are always
       * prepended, so the source can call those helpers directly.
       */
      fragmentShader?: string;
      /**
       * Extra uniforms shared between the color and depth passes.
       * The same wrapper objects are used in both materials, so updating
       * `material.uniforms[name].value` automatically reaches the depth pass.
       */
      extraUniforms?: Record<string, { value: any }>;
    } = {},
  ): THREE.ShaderMaterial {
    const extraUniforms = options.extraUniforms ?? {};

    // Build uniforms, merging extras in with shared wrapper objects
    const uniforms: Record<string, { value: any }> = {
      u_size: { value: options.size ?? 1.0 },
      u_viewport_height: { value: 1.0 },
      u_far_clip: { value: 10.0 },
      u_map: { value: options.map ?? null },
      u_use_map: { value: options.map ? 1.0 : 0.0 },
      u_alpha_clip: { value: options.alphaClip ?? this.pointsDepthAlphaClip },
      u_pixel_scale: { value: 1.0 },
      u_color: { value: options.color ?? new THREE.Color(0xffffff) },
      u_opacity: { value: options.opacity ?? 1.0 },
    };

    // Merge extra uniforms (they are the same wrapper objects used for depth)
    for (const key in extraUniforms) {
      uniforms[key] = extraUniforms[key];
    }

    const mat = new THREE.ShaderMaterial({
      vertexShader: options.vertexShader ?? pointsVert,
      fragmentShader:
        threeCommon +
        particlesCommon +
        particlesFragOnly +
        (options.fragmentShader ?? pointsFrag),
      uniforms,
      transparent: options.transparent ?? true,
      blending: options.blending ?? THREE.NormalBlending,
      depthWrite: options.depthWrite ?? true,
      depthTest: options.depthTest ?? true,
    });

    // When a custom vertex shader is used, wire up the depth material too
    if (options.vertexShader) {
      mat.userData.customVertexShader = options.vertexShader;
      this._getOrCreateCustomDepthMaterial(options.vertexShader, extraUniforms);
    }

    return mat;
  }

  /**
   * Returns (or creates and caches) a depth material that uses the given
   * vertex shader instead of the default pointsVert. This is used when a
   * point sprite was created with `createPointsMaterial({ vertexShader })`.
   *
   * Every particle system in a sketch typically shares the exact same vertex
   * shader source, so this intentionally reuses one Material (and therefore
   * one compiled GL program) across all of them rather than building a
   * distinct depth material per system. But each system still has its own
   * shader-declared custom uniforms (emitter center, noise params, etc.) via
   * its own wrapper objects â€” since the depth pass draws one point system at
   * a time, immediately-synchronous with this call, it's safe to rebind
   * `extraUniforms` onto the shared material every call (same pattern as the
   * standard depth uniforms, which the caller already re-syncs per point
   * just before drawing it). Skipping the rebind on a cache hit would leave
   * every system after the first drawing its depth/occlusion footprint with
   * the *first* system's emitter/noise values instead of its own.
   */
  private _getOrCreateCustomDepthMaterial(
    vertexShader: string,
    extraUniforms?: Record<string, { value: any }>,
  ): THREE.ShaderMaterial {
    if (!this._customDepthMaterials) {
      this._customDepthMaterials = new Map();
    }

    let mat = this._customDepthMaterials.get(vertexShader);
    if (!mat) {
      // Build standard depth uniforms
      const uniforms: Record<string, { value: any }> = {
        u_far_clip: { value: 10.0 },
        u_size: { value: 1.0 },
        u_viewport_height: { value: 1.0 },
        u_distance_shrink: { value: 1.0 },
        u_map: { value: null },
        u_use_map: { value: 0.0 },
        u_alpha_clip: { value: this.pointsDepthAlphaClip },
        u_pixel_scale: { value: 1.0 },
      };

      mat = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader:
          threeCommon + particlesCommon + particlesFragOnly + pointsDepthFrag,
        uniforms,
        depthTest: true,
        depthWrite: true,
        transparent: false,
        blending: THREE.NoBlending,
      });
      this._customDepthMaterials.set(vertexShader, mat);
    }

    // Rebind this call's custom uniforms (same wrapper objects as the calling
    // system's color material) onto the shared material every time, not just
    // on first creation â€” see note above.
    if (extraUniforms) {
      for (const key in extraUniforms) {
        mat.uniforms[key] = extraUniforms[key];
      }
    }

    return mat;
  }

  /**
   * Returns (or creates and caches) a depth material for meshes whose vertex
   * shader displaces geometry (e.g. fur shell/fin layers). The material uses
   * the given custom vertex shader paired with the standard depth fragment
   * shader that packs linear view-space depth to RGBA.
   *
   * Extra uniforms from the source material (uBrushMatrix, uShellHeight, etc.)
   * are shared via the same wrapper objects so updating the source material's
   * uniforms automatically updates the depth material.
   */
  private _getOrCreateCustomMeshDepthMaterial(
    vertexShader: string,
    fragmentShader?: string,
    extraUniforms?: Record<string, { value: any }>,
  ): THREE.ShaderMaterial {
    if (!this._customMeshDepthMaterials) {
      this._customMeshDepthMaterials = new Map();
    }

    // Use the vertex shader as the cache key (the pairing with a specific
    // fragment shader is the caller's responsibility).
    let mat = this._customMeshDepthMaterials.get(vertexShader);
    if (!mat) {
      const uniforms: Record<string, { value: any }> = {
        u_far_clip: { value: 10.0 },
      };

      // Merge extra uniforms (same wrapper objects as the source material)
      if (extraUniforms) {
        for (const key in extraUniforms) {
          uniforms[key] = extraUniforms[key];
        }
      }

      mat = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader: fragmentShader
          ? threeCommon + fragmentShader
          : threeCommon + depthFrag,
        uniforms,
        depthTest: true,
        depthWrite: true,
        transparent: false,
        blending: THREE.NoBlending,
      });
      this._customMeshDepthMaterials.set(vertexShader, mat);
    }

    return mat;
  }

  /**
   * Render the Three.js colour + depth + normal passes into their render targets
   * (sampled zero-copy by the shader). Call once per frame.
   *
   * Pass the owning ShaderCanvas so each sub-pass (geoColor, geoDepth,
   * geoNormals, cubeColor, cubeDepth) can respect its own enable toggle and
   * downsample. When omitted, every sub-pass renders at the base resolution.
   */
  renderGeo(canvas?: ShaderCanvas): void {
    // withRenderPass guarantees the shared GL context is handed back to
    // ShaderCanvas on the default framebuffer with reset state â€” even if a
    // sub-pass throws â€” so the raw-GL draws that sample the geo textures can't
    // feedback-loop with a still-bound geo FBO. See ThreeScene.withRenderPass.
    this.three.withRenderPass(() => this._renderGeoInner(canvas));
  }

  private _renderGeoInner(canvas?: ShaderCanvas): void {
    const gl = this.gl;

    const DEFAULT: PassSetting = { enabled: true, downsample: 1 };
    const settings = canvas?.passSettings;
    const geoColor = settings?.geoColor ?? DEFAULT;
    const geoDepth = settings?.geoDepth ?? DEFAULT;
    const geoNormals = settings?.geoNormals ?? DEFAULT;

    const base = canvas?.basePixelSize() ?? {
      width: (gl.canvas as HTMLCanvasElement).width,
      height: (gl.canvas as HTMLCanvasElement).height,
    };
    const geoColorDS = canvas
      ? canvas.effectiveDownsample("geoColor")
      : geoColor.downsample;
    const geoDepthDS = canvas
      ? canvas.effectiveDownsample("geoDepth")
      : geoDepth.downsample;
    const geoNormalsDS = canvas
      ? canvas.effectiveDownsample("geoNormals")
      : geoNormals.downsample;
    const sizeFor = (downsample: number) => ({
      w: Math.max(1, Math.floor(base.width * downsample)),
      h: Math.max(1, Math.floor(base.height * downsample)),
    });

    // Collect visible points up front (used by both colour and depth passes).
    const visiblePoints: THREE.Points[] = [];
    this.three.scene.traverse((obj) => {
      if (obj instanceof THREE.Points && obj.visible) visiblePoints.push(obj);
    });

    // â”€â”€ Colour pass (geoColor) â”€â”€
    if (geoColor.enabled) {
      const { w, h } = sizeFor(geoColorDS);
      this.geoColor.setSize(w, h);

      // Sync point colour-material uniforms at this resolution.
      for (const obj of visiblePoints) {
        const srcMat = Array.isArray(obj.material)
          ? obj.material[0]
          : obj.material;
        if (srcMat instanceof THREE.ShaderMaterial) {
          if (srcMat.uniforms.u_viewport_height)
            srcMat.uniforms.u_viewport_height.value = h;
          if (srcMat.uniforms.u_pixel_scale)
            srcMat.uniforms.u_pixel_scale.value = geoColorDS;
          if (srcMat.uniforms.u_far_clip)
            srcMat.uniforms.u_far_clip.value = this.three.camera.far;
          // u_alpha_clip is left as the material set it, so each point system can
          // use its own alpha clip (falls back to the global default otherwise).
        }
      }

      this.three.renderer.resetState();
      this.three.renderer.setRenderTarget(this.geoColor.target);
      this.three.scene.overrideMaterial = null;
      this.three.renderer.render(this.three.scene, this.three.camera);
      this.geoColor.publish();
    }

    // â”€â”€ Normals pass (geoNormals) â€” point sprites excluded (no surface normal). â”€â”€
    if (geoNormals.enabled) {
      const { w, h } = sizeFor(geoNormalsDS);
      this.geoNormals.setSize(w, h);

      const hiddenPoints: THREE.Points[] = [];
      this.three.scene.traverse((obj) => {
        if (obj instanceof THREE.Points && obj.visible) {
          hiddenPoints.push(obj);
          obj.visible = false;
        }
      });
      this.three.renderer.resetState();
      this.three.renderer.setRenderTarget(this.geoNormals.target);
      this.three.scene.overrideMaterial = this.normalMaterial;
      this.three.renderer.render(this.three.scene, this.three.camera);
      this.three.scene.overrideMaterial = null;
      this.geoNormals.publish();
      for (const p of hiddenPoints) p.visible = true;
    }

    // â”€â”€ Depth pass (geoDepth) â”€â”€
    if (geoDepth.enabled) {
      const { w, h } = sizeFor(geoDepthDS);
      this.geoDepth.setSize(w, h);

      // 1) Collect meshes with custom vertex displacement (e.g. fur shells/fins)
      //    and hide them from the override pass so they aren't rendered with the
      //    standard (non-displacing) depth vertex shader.
      const customDepthMeshes: THREE.Mesh[] = [];
      this.three.scene.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh &&
          obj.visible &&
          typeof obj.userData.customDepthVertexShader === "string"
        ) {
          customDepthMeshes.push(obj);
          obj.visible = false;
        }
      });

      // 1) Mesh depth with global override (autoClear clears the target first).
      for (const p of visiblePoints) p.visible = false;

      this.three.renderer.resetState();
      this.three.renderer.setRenderTarget(this.geoDepth.target);
      this.three.scene.overrideMaterial = this.depthMaterial;
      this.depthMaterial.uniforms.u_far_clip.value = this.three.camera.far;
      this.three.renderer.render(this.three.scene, this.three.camera);

      // 1.5) Custom vertex-displaced meshes â€” render with their own vertex
      //      shaders + depth-only fragment shader, compositing over the
      //      override-pass depth (no clear).
      if (customDepthMeshes.length > 0) {
        const meshAutoClear = this.three.renderer.autoClear;
        this.three.renderer.autoClear = false;

        for (const mesh of customDepthMeshes) {
          const srcMat = mesh.material as THREE.ShaderMaterial;

          // Share all uniforms from the source material (uBrushMatrix,
          // uShellHeight, uMaxShellHeight, etc.) so the depth vertex shader
          // sees the same values.
          const extraUniforms: Record<string, { value: any }> = {};
          for (const [key, uniform] of Object.entries(srcMat.uniforms)) {
            extraUniforms[key] = uniform as { value: any };
          }

          const customFragShader = mesh.userData.customDepthFragmentShader as
            | string
            | undefined;
          const depthMat = this._getOrCreateCustomMeshDepthMaterial(
            mesh.userData.customDepthVertexShader as string,
            customFragShader,
            extraUniforms,
          );

          // Update per-mesh uniform references so each shell/fin layer
          // renders depth at its own height (uShellHeight varies per shell).
          for (const [key, uniform] of Object.entries(srcMat.uniforms)) {
            depthMat.uniforms[key] = uniform;
          }
          depthMat.uniforms.u_far_clip.value = this.three.camera.far;

          mesh.visible = true;
          const prevMat = mesh.material;
          mesh.material = depthMat;

          this.three.renderer.resetState();
          this.three.renderer.setRenderTarget(this.geoDepth.target);
          this.three.scene.overrideMaterial = null;
          this.three.renderer.render(this.three.scene, this.three.camera);

          mesh.material = prevMat;
          mesh.visible = false;
        }

        this.three.renderer.autoClear = meshAutoClear;
      }

      // 2) Point-sprite depth composited over mesh depth without clearing.
      const prevAutoClear = this.three.renderer.autoClear;
      this.three.renderer.autoClear = false;

      const hiddenNonPoints: THREE.Object3D[] = [];
      this.three.scene.traverse((obj) => {
        if (obj === this.three.scene) return;
        if (!(obj instanceof THREE.Points) && obj.visible) {
          hiddenNonPoints.push(obj);
          obj.visible = false;
        }
      });

      for (const point of visiblePoints) {
        const srcMat = Array.isArray(point.material)
          ? point.material[0]
          : point.material;

        let size = 1.0;
        let maskTex: THREE.Texture | null = null;
        let extraUniforms: Record<string, { value: any }> | undefined;

        if (srcMat instanceof THREE.PointsMaterial) {
          size = srcMat.size;
          maskTex = srcMat.alphaMap ?? srcMat.map;
        } else if (srcMat instanceof THREE.ShaderMaterial) {
          size = srcMat.uniforms.u_size?.value ?? 1.0;
          maskTex = srcMat.uniforms.u_map?.value ?? null;
          // Extract extra uniforms (all uniforms except the standard ones).
          const standardKeys = new Set([
            "u_size",
            "u_viewport_height",
            "u_far_clip",
            "u_map",
            "u_use_map",
            "u_alpha_clip",
            "u_pixel_scale",
            "u_color",
            "u_opacity",
          ]);
          extraUniforms = {};
          for (const [key, uniform] of Object.entries(srcMat.uniforms)) {
            if (!standardKeys.has(key)) {
              extraUniforms[key] = uniform as { value: any };
            }
          }
        } else {
          continue;
        }

        const depthMat =
          srcMat instanceof THREE.ShaderMaterial &&
          typeof srcMat.userData.customVertexShader === "string"
            ? this._getOrCreateCustomDepthMaterial(
                srcMat.userData.customVertexShader,
                extraUniforms,
              )
            : this.pointsDepthMaterial;

        depthMat.uniforms.u_far_clip.value = this.three.camera.far;
        depthMat.uniforms.u_viewport_height.value = h;
        depthMat.uniforms.u_size.value = size;
        depthMat.uniforms.u_map.value = maskTex;
        depthMat.uniforms.u_use_map.value = maskTex ? 1.0 : 0.0;
        // Match the source material's alpha clip so each point system's depth
        // footprint lines up with its colour footprint.
        depthMat.uniforms.u_alpha_clip.value =
          srcMat instanceof THREE.ShaderMaterial
            ? (srcMat.uniforms.u_alpha_clip?.value ?? this.pointsDepthAlphaClip)
            : this.pointsDepthAlphaClip;
        depthMat.uniforms.u_pixel_scale.value = geoDepthDS;
        depthMat.uniforms.u_distance_shrink.value =
          srcMat instanceof THREE.ShaderMaterial
            ? (srcMat.uniforms.u_distance_shrink?.value ?? 1.0)
            : 1.0;

        point.visible = true;
        const prevMaterial = point.material;
        point.material = depthMat;

        this.three.renderer.resetState();
        // Re-bind the depth target after resetState (no clear â€” autoClear off),
        // so each point composites over the mesh depth already in the target.
        this.three.renderer.setRenderTarget(this.geoDepth.target);
        this.three.scene.overrideMaterial = null;
        this.three.renderer.render(this.three.scene, this.three.camera);

        point.material = prevMaterial;
        point.visible = false;
      }

      // Restore custom-depth mesh visibility (they were hidden before the
      // override pass, so they aren't in hiddenNonPoints).
      for (const mesh of customDepthMeshes) mesh.visible = true;
      for (const obj of hiddenNonPoints) obj.visible = true;
      for (const p of visiblePoints) p.visible = true;

      this.three.renderer.autoClear = prevAutoClear;
      this.three.scene.overrideMaterial = null;
      this.geoDepth.publish();
    }

    this.three.renderer.resetState();

    // â”€â”€ Scene cubemap (cubeColor / cubeDepth) â”€â”€
    if (this.sceneCubemap && this.setTextureGLCube) {
      const cubeColor = settings?.cubeColor ?? DEFAULT;
      const cubeDepth = settings?.cubeDepth ?? DEFAULT;
      const cubeColorDS = canvas
        ? canvas.effectiveDownsample("cubeColor")
        : cubeColor.downsample;
      const cubeDepthDS = canvas
        ? canvas.effectiveDownsample("cubeDepth")
        : cubeDepth.downsample;
      this.three.renderSceneCubemap(
        this.setTextureGLCube,
        this.sceneCubemap.getCenter(),
        {
          renderColor: cubeColor.enabled,
          renderDepth: cubeDepth.enabled,
          downsample: Math.min(cubeColorDS, cubeDepthDS),
        },
      );
    }
    // The default-framebuffer restore that used to live here now runs in
    // renderGeo()'s withRenderPass() finally, so it can't be skipped on an
    // early return or a throw from any sub-pass above.
  }

  dispose(): void {
    // Unregister & delete geo passes
    this.geoColor.dispose();
    this.geoDepth.dispose();
    this.geoNormals.dispose();
    if (this.sceneCubemap && this.setTextureGLCube) {
      this.three.disableSceneCubemap(this.setTextureGLCube);
      this.sceneCubemap = null;
    }
    // Detach the raw FBO textures from the wrapper handles before disposing so
    // Three.js does not delete textures owned by the base ShaderPass.
    for (const t of [this._firstPassColor, this._firstPassData]) {
      if (!t) continue;
      const props = this.three.renderer.properties.get(t) as {
        __webglTexture?: WebGLTexture;
      };
      props.__webglTexture = undefined;
      t.dispose();
    }
    this._firstPassColor = null;
    this._firstPassData = null;

    this.depthMaterial.dispose();
    this.pointsDepthMaterial.dispose();
    this.normalMaterial.dispose();

    // Dispose cached custom depth materials
    if (this._customDepthMaterials) {
      for (const mat of this._customDepthMaterials.values()) {
        mat.dispose();
      }
      this._customDepthMaterials.clear();
      this._customDepthMaterials = null;
    }

    // Dispose cached custom mesh depth materials
    if (this._customMeshDepthMaterials) {
      for (const mat of this._customMeshDepthMaterials.values()) {
        mat.dispose();
      }
      this._customMeshDepthMaterials.clear();
      this._customMeshDepthMaterials = null;
    }

    super.dispose();
  }
}
