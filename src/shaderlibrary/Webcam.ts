export class Webcam {
  private uniforms = new Set<string>();
  private texture: WebGLTexture | null = null;
  private textureUnit: number | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private request: Promise<void> | null = null;
  private unavailable = false;
  private frameReady = false;
  private generation = 0;

  constructor(
    private gl: WebGL2RenderingContext,
    private reserveTextureUnit: () => number,
  ) {}

  activate(uniformName: string): void {
    this.uniforms.add(uniformName);
    this.start();
  }

  deactivate(uniformName: string): void {
    this.uniforms.delete(uniformName);
    if (this.uniforms.size === 0) this.release(true);
  }

  reset(): void {
    this.uniforms.clear();
    if (this.texture) this.textureUnit = this.reserveTextureUnit();
  }

  update(): void {
    if (this.uniforms.size === 0) {
      this.release(true);
      return;
    }

    const video = this.video;
    if (
      !this.stream ||
      !video ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    ) return;

    this.ensureTexture();
    if (!this.texture) return;
    try {
      this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
      this.gl.texImage2D(
        this.gl.TEXTURE_2D,
        0,
        this.gl.RGBA,
        this.gl.RGBA,
        this.gl.UNSIGNED_BYTE,
        video,
      );
      this.frameReady = true;
    } catch (error) {
      console.warn("[Webcam] Could not upload a camera frame.", error);
      this.unavailable = true;
      this.release(false);
    }
  }

  bind(getLocation: (name: string) => WebGLUniformLocation | null): void {
    if (
      !this.stream ||
      !this.texture ||
      !this.frameReady ||
      this.textureUnit === null
    ) return;

    this.gl.activeTexture(this.gl.TEXTURE0 + this.textureUnit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, this.texture);
    for (const name of this.uniforms) {
      const location = getLocation(name);
      if (location) this.gl.uniform1i(location, this.textureUnit);
    }
  }

  private start(): void {
    if (
      this.stream ||
      this.request ||
      this.unavailable ||
      this.uniforms.size === 0
    ) return;

    const mediaDevices = navigator.mediaDevices;
    if (!mediaDevices?.getUserMedia) {
      this.unavailable = true;
      console.warn(
        "[Webcam] Camera access is unavailable. Use HTTPS or localhost and check browser permissions.",
      );
      return;
    }

    console.info("[Webcam] Requesting camera access.");
    const generation = this.generation;
    const request: Promise<void> = mediaDevices
      .getUserMedia({ video: true, audio: false })
      .then(async (stream) => {
        if (generation !== this.generation || this.uniforms.size === 0) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        const video = document.createElement("video");
        video.autoplay = true;
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        try {
          await video.play();
        } catch (error) {
          video.srcObject = null;
          for (const track of stream.getTracks()) track.stop();
          throw error;
        }

        if (generation !== this.generation || this.uniforms.size === 0) {
          video.pause();
          video.srcObject = null;
          for (const track of stream.getTracks()) track.stop();
          return;
        }

        this.stream = stream;
        this.video = video;
        this.frameReady = false;
        for (const track of stream.getVideoTracks()) {
          track.addEventListener(
            "ended",
            () => {
              if (this.stream === stream) {
                console.warn("[Webcam] Camera stream ended.");
                this.unavailable = true;
                this.release(false);
              }
            },
            { once: true },
          );
        }
        this.ensureTexture();
        console.info("[Webcam] Camera initialized.");
      })
      .catch((error) => {
        if (generation === this.generation) {
          this.unavailable = true;
          console.warn("[Webcam] Camera initialization failed.", error);
        }
      })
      .finally(() => {
        if (this.request === request) this.request = null;
      });

    this.request = request;
  }

  private ensureTexture(): void {
    if (this.texture) return;
    const texture = this.gl.createTexture();
    if (!texture) {
      console.warn("[Webcam] Could not create the WebGL camera texture.");
      return;
    }

    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.texImage2D(
      this.gl.TEXTURE_2D,
      0,
      this.gl.RGBA,
      1,
      1,
      0,
      this.gl.RGBA,
      this.gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 255]),
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_MIN_FILTER,
      this.gl.LINEAR,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_MAG_FILTER,
      this.gl.LINEAR,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_WRAP_S,
      this.gl.CLAMP_TO_EDGE,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_WRAP_T,
      this.gl.CLAMP_TO_EDGE,
    );
    this.texture = texture;
    this.textureUnit = this.reserveTextureUnit();
  }

  private release(resetAvailability: boolean): void {
    if (this.request || this.video || this.stream) this.generation++;
    const video = this.video;
    this.video = null;
    this.frameReady = false;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
    if (resetAvailability) this.unavailable = false;
  }
}
