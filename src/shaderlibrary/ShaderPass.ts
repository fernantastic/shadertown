// â”€â”€â”€ RenderTexture â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/** A pass is just a texture. It is one of two kinds: */
export type RenderTextureKind =
  /** RGBA8 colour, linearly filtered. Used for anything that is plain colour. */
  | "color"
  /** RGBA8 linear data (e.g. depth packed with extra channels), sampled NEAREST
   *  so values are read back exactly. */
  | "data";

/**
 * RenderTexture â€” the single primitive every pass is built from: one GPU
 * texture plus the framebuffer that renders into it. The `kind` decides the
 * filtering/mipmap policy; the size is whatever you ask for, so any pass can be
 * downsampled simply by allocating it smaller. This is true regardless of what
 * the pass represents (main colour, second-pass output, geo, â€¦).
 */
export class RenderTexture {
  texture: WebGLTexture | null = null;
  fbo: WebGLFramebuffer | null = null;
  width = 0;
  height = 0;

  /** Human-readable name for this pass (e.g. "Main (Color)"). Set by the owner;
   *  surfaced in the dev panel's debug-view selector and pass config folders. */
  label = "";

  /** Sampler uniform this pass is bound to in the shader (e.g. "u_pass_1"). */
  uniformName = "";

  /**
   * Whether this pass keeps a mip chain (so it can be blurred via textureLod).
   * Off by default â€” toggle it and the next ensureSize() reallocates. Changing
   * it forces a reallocation because the storage level count and min filter
   * both depend on it.
   */
  mipmaps = false;
  /** The mipmaps value the current texture was actually allocated with. */
  private _allocMipmaps = false;

  /**
   * Allocate as RGBA16F rather than RGBA8, so the pass can carry values outside
   * [0,1] and fine gradations inside it. Off by default â€” 8-bit is half the
   * bandwidth and enough for anything that is already display-referred.
   *
   * Turn it on when a pass is an *intermediate* rather than a picture: linear
   * HDR colour a later pass tonemaps, or a channel packing something that isn't
   * colour at all (depth, velocity, a coverage radius). Those are exactly the
   * cases 8-bit destroys â€” a depth encoded as 0.003 lands below one 8-bit step
   * and quantises to nothing.
   *
   * Requires EXT_color_buffer_float to be renderable; without it this silently
   * falls back to RGBA8 (see `hdrSupported`).
   */
  hdr = false;
  /** The hdr value the current texture was actually allocated with. */
  private _allocHdr = false;

  /** Whether RGBA16F render targets are available on this context. Queried
   *  once per context â€” the extension only has to be *enabled*, not held. */
  private static _hdrSupported: WeakMap<WebGL2RenderingContext, boolean> =
    new WeakMap();
  static hdrSupported(gl: WebGL2RenderingContext): boolean {
    let ok = RenderTexture._hdrSupported.get(gl);
    if (ok === undefined) {
      ok = gl.getExtension("EXT_color_buffer_float") !== null;
      RenderTexture._hdrSupported.set(gl, ok);
      if (!ok) {
        console.warn(
          "[RenderTexture] EXT_color_buffer_float unavailable â€” HDR passes fall back to RGBA8.",
        );
      }
    }
    return ok;
  }

  constructor(
    private gl: WebGL2RenderingContext,
    readonly kind: RenderTextureKind,
  ) {}

  /** (Re)allocate at the given size, but only when size, mipmaps or hdr changed. */
  ensureSize(w: number, h: number): void {
    const hdr = this.hdr && RenderTexture.hdrSupported(this.gl);
    if (
      this.texture &&
      this.width === w &&
      this.height === h &&
      this._allocMipmaps === this.mipmaps &&
      this._allocHdr === hdr
    )
      return;
    const gl = this.gl;
    this.dispose();
    this.width = w;
    this.height = h;
    this._allocMipmaps = this.mipmaps;
    this._allocHdr = hdr;

    const filter = this.kind === "color" ? gl.LINEAR : gl.NEAREST;
    const mipFilter =
      this.kind === "color"
        ? gl.LINEAR_MIPMAP_LINEAR
        : gl.NEAREST_MIPMAP_NEAREST;
    const minFilter = this.mipmaps ? mipFilter : filter;
    // Immutable storage with an explicit level count: every mip is allocated
    // and zero-initialised up front, so generateMipmap() never has to lazily
    // initialise level 0 (which triggers a WebGL perf warning).
    const levels = this.mipmaps ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, levels, hdr ? gl.RGBA16F : gl.RGBA8, w, h);
    this.texture = t;

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      t,
      0,
    );
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      console.error(`[RenderTexture] ${this.kind} FBO not complete`);
    }
    this.fbo = fbo;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  /** Regenerate the mip chain (no-op when mipmaps are off). Safe after a draw. */
  generateMipmaps(): void {
    if (!this.texture || !this.mipmaps) return;
    const gl = this.gl;
    // Unbind any FBO first: the texture is its own colour attachment, and
    // generating mipmaps into a still-attached texture is a rendering-feedback
    // loop (undefined behaviour â€” it corrupts the level-0 colour sampled later).
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  dispose(): void {
    const gl = this.gl;
    if (this.fbo) {
      gl.deleteFramebuffer(this.fbo);
      this.fbo = null;
    }
    if (this.texture) {
      gl.deleteTexture(this.texture);
      this.texture = null;
    }
    this.width = 0;
    this.height = 0;
  }
}

// â”€â”€â”€ ShaderPass â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

/**
 * ShaderPass â€” the standard two-pass pipeline expressed as a few RenderTextures:
 *
 *   colour  (u_pass_1)       â€” RGBA colour written by the first pass.
 *   data    (u_pass_1_data)  â€” linear depth/data written by the first pass.
 *   screen                   â€” the second pass output, downsampled then blitted.
 *
 * Colour and data are independent textures and may be downsampled separately.
 * When their sizes match, the first pass fills both in a single MRT draw (data
 * rides along as attachment 1 on the colour FBO); when they differ the data
 * texture gets its own FBO and the first pass is drawn a second time.
 *
 * Create one and attach it with `canvas.attachPass(...)`.
 */
export class ShaderPass {
  protected gl: WebGL2RenderingContext;

  /** The three passes, each just a single RenderTexture. */
  private readonly color: RenderTexture;
  private readonly data: RenderTexture;
  private screen: RenderTexture;
  private feedback: RenderTexture | null = null;
  private feedbackEnabled = false;

  /**
   * The first-pass FBO. Colour is attachment 0; when colour and data are the
   * same size, data is attachment 1 here too (single MRT draw fills both).
   */
  private firstPassFbo: WebGLFramebuffer | null = null;
  /** Separate data FBO, used only when colour and data sizes differ. */
  private dataFbo: WebGLFramebuffer | null = null;
  /** True when colour + data share the first-pass FBO (equal sizes â‡’ one draw). */
  private _combined = true;

  /** Texture unit reservations (remain fixed for the life of the pass). */
  private colorUnit: number;
  private dataUnit: number;
  private feedbackUnit: number;

  constructor(gl: WebGL2RenderingContext, colorUnit = 10, dataUnit = 11) {
    this.gl = gl;
    this.colorUnit = colorUnit;
    this.dataUnit = dataUnit;
    this.feedbackUnit = dataUnit + 1;
    this.color = new RenderTexture(gl, "color");
    this.data = new RenderTexture(gl, "data");
    this.screen = new RenderTexture(gl, "color");
    // Fixed shader-contract uniform names for the first/second pass samplers.
    this.color.uniformName = "u_pass_1";
    this.data.uniformName = "u_pass_1_data";
  }

  setTextureUnits(color: number, data: number, feedback: number): void {
    this.colorUnit = color;
    this.dataUnit = data;
    this.feedbackUnit = feedback;
  }

  /** Re-register externally-bound textures after a shader reload. Base no-op. */
  reattachTextures(): void {}

  /** Label the three pass textures (colour / data / second-pass output). */
  setLabels(color: string, data: string, screen: string): void {
    this.color.label = color;
    this.data.label = data;
    this.screen.label = screen;
  }

  /** Pass labels, for the dev panel. */
  get colorLabel(): string {
    return this.color.label;
  }
  get dataLabel(): string {
    return this.data.label;
  }
  get screenLabel(): string {
    return this.screen.label;
  }

  /** Recreate the FBOs only when a requested size differs from the current one. */
  ensureSize(
    colorW: number,
    colorH: number,
    dataW: number = colorW,
    dataH: number = colorH,
  ): void {
    if (
      this.color.texture &&
      this.color.width === colorW &&
      this.color.height === colorH &&
      this.data.width === dataW &&
      this.data.height === dataH
    )
      return;
    this.resize(colorW, colorH, dataW, dataH);
  }

  /** True when colour and data share a single FBO (sizes equal). */
  get combined(): boolean {
    return this._combined;
  }

  /** Texture from the colour pass (u_pass_1). Exposed for debug views. */
  get colorAttachment(): WebGLTexture | null {
    return this.color.texture;
  }
  /** Texture from the data pass (u_pass_1_data). Exposed for debug views. */
  get dataAttachment(): WebGLTexture | null {
    return this.data.texture;
  }

  // â”€â”€ Public API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Create (or recreate) the pass textures + first-pass FBO(s) at given sizes. */
  resize(
    colorW: number,
    colorH: number,
    dataW: number = colorW,
    dataH: number = colorH,
  ): void {
    const gl = this.gl;
    this._combined = colorW === dataW && colorH === dataH;

    this.color.ensureSize(colorW, colorH);
    this.data.ensureSize(dataW, dataH);

    // Rebuild the first-pass FBO over the (possibly recreated) textures: colour
    // at attachment 0, and data at attachment 1 when sizes match so one MRT draw
    // fills both.
    if (this.firstPassFbo) gl.deleteFramebuffer(this.firstPassFbo);
    this.firstPassFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.firstPassFbo);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.color.texture,
      0,
    );
    if (this._combined) {
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT1,
        gl.TEXTURE_2D,
        this.data.texture,
        0,
      );
    }
    this._checkComplete("first-pass FBO");

    // Separate data FBO (only when sizes differ): the data texture is bound at
    // attachment 1 so the shader's `fragData` (layout location 1) lands in it.
    if (this.dataFbo) {
      gl.deleteFramebuffer(this.dataFbo);
      this.dataFbo = null;
    }
    if (!this._combined) {
      this.dataFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.dataFbo);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT1,
        gl.TEXTURE_2D,
        this.data.texture,
        0,
      );
      this._checkComplete("data FBO");
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  private _checkComplete(label: string): void {
    const gl = this.gl;
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      console.error(`[ShaderPass] ${label} not complete`, status.toString(16));
    }
  }

  /** Bind the colour render target + its draw buffers (call before the colour draw). */
  bindColorFBO(): void {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.firstPassFbo);
    gl.drawBuffers(
      this._combined
        ? [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]
        : [gl.COLOR_ATTACHMENT0],
    );
  }

  /** Bind the separate data render target + its draw buffers (combined â†’ no-op). */
  bindDataFBO(): void {
    if (this._combined || !this.dataFbo) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.dataFbo);
    // fragData is at layout location 1, so map only attachment 1.
    gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
  }

  /** Colour target pixel size. */
  get colorSize(): { width: number; height: number } {
    return { width: this.color.width, height: this.color.height };
  }
  /** Data target pixel size. */
  get dataSize(): { width: number; height: number } {
    return { width: this.data.width, height: this.data.height };
  }

  /** Toggle mip chains for the first-pass colour + data textures (off by default).
   *  Takes effect on the next ensureSize()/resize(). */
  setMipmaps(color: boolean, data: boolean): void {
    this.color.mipmaps = color;
    this.data.mipmaps = data;
  }

  /** Toggle the mip chain for the second-pass (screen) texture. */
  setScreenMipmaps(value: boolean): void {
    this.screen.mipmaps = value;
    if (this.feedback) this.feedback.mipmaps = value;
  }

  setFeedbackEnabled(value: boolean): void {
    if (value === this.feedbackEnabled) return;
    this.feedbackEnabled = value;
    this.feedback?.dispose();
    this.feedback = value ? new RenderTexture(this.gl, "color") : null;
  }

  resetFeedback(): void {
    if (!this.feedbackEnabled) return;
    this.screen.dispose();
    this.feedback?.dispose();
  }

  /** Generate mipmaps for the colour + data textures (no-ops when off). */
  generateMipmaps(): void {
    this.color.generateMipmaps();
    this.data.generateMipmaps();
  }

  /** Create or recreate the screen target at the given pixel size. */
  ensureScreenSize(w: number, h: number): void {
    this.screen.ensureSize(w, h);
    this.feedback?.ensureSize(w, h);
  }

  /** Bind the screen FBO as the current render target. */
  bindScreenFBO(): void {
    const target = this.feedbackEnabled ? this.feedback : this.screen;
    if (!target?.fbo) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  }

  swapFeedback(): void {
    if (!this.feedbackEnabled || !this.feedback) return;
    [this.screen, this.feedback] = [this.feedback, this.screen];
  }

  /** Texture from the screen target (second-pass output). Used to present it. */
  get screenAttachment(): WebGLTexture | null {
    return this.screen.texture;
  }

  /**
   * Bind the colour + data passes as sampler uniforms (by their uniformName) in
   * the current program. Call from within a draw call (program already active).
   */
  bindUniforms(previousFrame = false): void {
    const gl = this.gl;
    const prog = gl.getParameter(gl.CURRENT_PROGRAM);
    const bind = (rt: RenderTexture, unit: number) => {
      if (!rt.texture) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, rt.texture);
      const loc = gl.getUniformLocation(prog, rt.uniformName);
      if (loc) gl.uniform1i(loc, unit);
    };
    bind(this.color, this.colorUnit);
    bind(this.data, this.dataUnit);
    if (this.feedbackEnabled) {
      const previous = previousFrame ? this.feedback : this.screen;
      if (previous) {
        previous.uniformName = "u_previous_frame";
        bind(previous, this.feedbackUnit);
      }
    }
  }

  /** Release all GPU resources held by this pass. */
  dispose(): void {
    const gl = this.gl;
    if (this.firstPassFbo) {
      gl.deleteFramebuffer(this.firstPassFbo);
      this.firstPassFbo = null;
    }
    if (this.dataFbo) {
      gl.deleteFramebuffer(this.dataFbo);
      this.dataFbo = null;
    }
    this.color.dispose();
    this.data.dispose();
    this.screen.dispose();
    this.feedback?.dispose();
  }
}
