import { usesBlackWebcamTexture } from "../publicLinks";

let activeWebcam: Webcam | null = null;

export function askForWebcam(): void {
  void activeWebcam?.ask().catch((error) => {
    console.warn("[Webcam] Could not change camera.", error);
  });
}

export class Webcam {
  private uniforms = new Set<string>();
  private texture: WebGLTexture | null = null;
  private textureUnit: number | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private request: Promise<void> | null = null;
  private readonly blocked = usesBlackWebcamTexture(new URLSearchParams(location.search).get("public"));
  private unavailable = false;
  private frameReady = false;
  private generation = 0;
  private requestedDeviceId: string | undefined;
  private switching = false;

  constructor(
    private gl: WebGL2RenderingContext,
    private reserveTextureUnit: () => number,
  ) {
    activeWebcam = this;
  }

  get ready(): boolean {
    return this.blocked || this.uniforms.size === 0 || this.unavailable || this.frameReady;
  }

  dispose(): void {
    this.uniforms.clear();
    this.release(true);
    if (this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
    if (activeWebcam === this) activeWebcam = null;
  }

  async ask(): Promise<void> {
    if (this.blocked || this.request) return;
    let nextDeviceId: string | undefined;
    if (this.stream && navigator.mediaDevices?.enumerateDevices) {
      const currentDeviceId = this.stream.getVideoTracks()[0]?.getSettings().deviceId;
      const cameras = (await navigator.mediaDevices.enumerateDevices()).filter(
        (device) => device.kind === "videoinput",
      );
      if (cameras.length <= 1) return;
      if (cameras.length > 1) {
        const currentIndex = cameras.findIndex(
          (device) => device.deviceId === currentDeviceId,
        );
        nextDeviceId = cameras[(currentIndex + 1) % cameras.length]?.deviceId;
      }
    }
    const replacingActiveStream = this.stream !== null;
    this.switching = replacingActiveStream;
    this.release(true);
    this.requestedDeviceId = nextDeviceId;
    if (replacingActiveStream) {
      await new Promise((resolve) => window.setTimeout(resolve, 300));
      this.switching = false;
    }
    this.start(true);
  }

  activate(uniformName: string): void {
    activeWebcam = this;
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

    this.syncPreviews();

    const video = this.video;
    if (
      !this.stream ||
      !video ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA
    ) return;

    this.ensureTexture();
    if (!this.texture) return;
    const flipY = this.gl.getParameter(this.gl.UNPACK_FLIP_Y_WEBGL) as boolean;
    try {
      this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, true);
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
    } finally {
      this.gl.pixelStorei(this.gl.UNPACK_FLIP_Y_WEBGL, flipY);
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

  private start(force = false): void {
    if (
      this.blocked ||
      this.stream ||
      this.request ||
      this.switching ||
      this.unavailable ||
      (!force && this.uniforms.size === 0)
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
    const videoConstraints: boolean | MediaTrackConstraints = this.requestedDeviceId
      ? { deviceId: { exact: this.requestedDeviceId } }
      : true;
    const request: Promise<void> = mediaDevices
      .getUserMedia({ video: videoConstraints, audio: false })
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
        this.requestedDeviceId = stream.getVideoTracks()[0]?.getSettings().deviceId;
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
        this.syncPreviews();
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
      this.gl.REPEAT,
    );
    this.gl.texParameteri(
      this.gl.TEXTURE_2D,
      this.gl.TEXTURE_WRAP_T,
      this.gl.REPEAT,
    );
    this.texture = texture;
    this.textureUnit = this.reserveTextureUnit();
  }

  private syncPreviews(): void {
    for (const preview of document.querySelectorAll<HTMLVideoElement>(
      "video[data-webcam-preview]",
    )) {
      if (preview.srcObject === this.stream) continue;
      preview.muted = true;
      preview.playsInline = true;
      preview.srcObject = this.stream;
      if (this.stream) void preview.play().catch(() => {});
      else preview.load();
    }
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
    this.syncPreviews();
    if (resetAvailability) this.unavailable = false;
  }
}
