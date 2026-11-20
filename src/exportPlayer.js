async function renderPlayer(host, config, shaderUrl) {
  host.innerHTML = playerMarkup;
  host.querySelector("#timecontrols-panel").hidden = (host.getAttribute("show-controls") ?? host.getAttribute("showcontrols")) === "false";
  const canvas = host.querySelector("#canvas"), gl = canvas.getContext("webgl2");
  const interaction = createInteraction(canvas, KEY_CODES);
  const { aspect, saved, textures } = config;
  const audioRuntime = createAudioRuntime(createAudioWindow(), () => {
  }, restofusAudioReader.AudioReader);
  const loaded = new Map();
  async function read(path) {
    if (!loaded.has(path)) loaded.set(path, fetch(path).then((response) => {
      if (!response.ok) throw new Error("Unable to load shader: " + path);
      return response.text();
    }));
    return loaded.get(path);
  }
  const includesUrl = new URL("includes/", shaderUrl);
  async function expand(source, depth = 0) {
    if (depth > 16) throw new Error("Shader includes exceed maximum depth");
    let result = [];
    for (const line of source.split("\n")) {
      const match = line.match(/^[\t ]*#\s*include\s+["<]([^">]+)[">]/);
      if (!match) {
        result.push(line);
        continue;
      }
      const name = match[1];
      result.push(await expand(await read(new URL(name.split("/").map(encodeURIComponent).join("/"), includesUrl).href), depth + 1));
    }
    return result.join("\n");
  }
  const root = await read(shaderUrl.href);
  const shader = await expand(/^[\t ]*#\s*include\s+["<]common\.frag[">]/m.test(root) ? root : '#include "common.frag"\n' + root);
  const stage = host.querySelector("#viewer-stage");
  if (host.getAttribute("show-tweaks") !== "false") createExportPanel(config, () => resize(), host);
  const vertex = "#version 300 es\nin vec2 p;\nout vec2 vUV;\nvoid main(){vUV=p*0.5+0.5;gl_Position=vec4(p,0.,1.);}";
  function decodeHdr(buffer2) {
    const bytes = new Uint8Array(buffer2);
    let cursor = 0;
    function line() {
      let value = "";
      while (cursor < bytes.length) {
        const byte = bytes[cursor++];
        if (byte === 10) break;
        if (byte !== 13) value += String.fromCharCode(byte);
      }
      return value;
    }
    if (!line().startsWith("#?")) throw new Error("Invalid HDR texture");
    let header;
    do {
      header = line();
    } while (header && cursor < bytes.length);
    const size = line().match(/^([+-])Y ([0-9]+) ([+-])X ([0-9]+)$/);
    if (!size) throw new Error("Unsupported HDR dimensions");
    const width = Number(size[4]), height = Number(size[2]), data = new Uint16Array(width * height * 4), scanline = new Uint8Array(width * 4), bits = new DataView(new ArrayBuffer(4));
    function half(value) {
      bits.setFloat32(0, value);
      const n = bits.getUint32(0), e = (n >>> 23 & 255) - 112, m = n & 8388607;
      if (e >= 31) return 31744;
      if (e <= 0) return e < -10 ? 0 : (m | 8388608) >>> 14 - e;
      return e << 10 | m >>> 13;
    }
    function take() {
      if (cursor >= bytes.length) throw new Error("Truncated HDR texture");
      return bytes[cursor++];
    }
    for (let y = 0; y < height; y++) {
      if (width >= 8 && width <= 32767 && bytes[cursor] === 2 && bytes[cursor + 1] === 2 && (bytes[cursor + 2] & 128) === 0) {
        take();
        take();
        if ((take() << 8 | take()) !== width) throw new Error("Invalid HDR scanline");
        for (let channel = 0; channel < 4; channel++) {
          let x = 0;
          while (x < width) {
            const count = take();
            if (!count) throw new Error("Invalid HDR run");
            const repeat = count > 128, length = repeat ? count - 128 : count;
            if (x + length > width) throw new Error("Invalid HDR run");
            if (repeat) {
              const value = take();
              for (let i = 0; i < length; i++) scanline[x++ * 4 + channel] = value;
            } else {
              for (let i = 0; i < length; i++) scanline[x++ * 4 + channel] = take();
            }
          }
        }
      } else {
        for (let i = 0; i < scanline.length; i++) scanline[i] = take();
      }
      for (let x = 0; x < width; x++) {
        const from = x * 4, to = ((size[1] === "-" ? height - 1 - y : y) * width + (size[3] === "+" ? x : width - 1 - x)) * 4, scale = scanline[from + 3] ? Math.pow(2, scanline[from + 3] - 136) : 0;
        for (let c = 0; c < 3; c++) data[to + c] = half(scanline[from + c] * scale);
        data[to + 3] = 15360;
      }
    }
    return { width, height, data };
  }
  function compile(type, source) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, shader));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const gifs = [], videos = [], locations = new Map(), types = new Map();
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const u = gl.getActiveUniform(program, i);
    types.set(u.name.replace(/\[0\]$/, ""), u.type);
  }
  function locate(name) {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
    return locations.get(name);
  }
  function setUniform(name, value) {
    const location = locate(name);
    if (!location) return;
    if (Array.isArray(value)) {
      if (value.length === 2) gl.uniform2fv(location, value);
      else if (value.length === 3) gl.uniform3fv(location, value);
      else if (value.length === 4) gl.uniform4fv(location, value);
      else if (value.length === 1) gl.uniform1fv(location, value);
    } else if (typeof value === "number" || typeof value === "boolean") {
      if ([gl.INT, gl.BOOL, gl.SAMPLER_2D, gl.SAMPLER_CUBE].includes(types.get(name))) gl.uniform1i(location, Number(value));
      else gl.uniform1f(location, Number(value));
    }
  }
  const playback = createExportPlayback(config, { audioRuntime, setupTimeControls: configureTimeControls, setupKioskIdle, setupMasterVolume: configureMasterVolume, normalizeSketchPlayback, sketchPlaybackFade, usesCombinedAudio: locate("u_audio_all") !== null }, gl, setUniform, host);
  const bindings = [];
  const presentProgram = gl.createProgram();
  gl.attachShader(presentProgram, compile(gl.VERTEX_SHADER, vertex));
  gl.attachShader(presentProgram, compile(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;in vec2 vUV;uniform sampler2D image;uniform float fade;out vec4 fragColor;void main(){fragColor=vec4(texture(image,vUV).rgb*fade,1.0);}"));
  gl.linkProgram(presentProgram);
  const presentTexture = gl.createTexture(), presentFbo = gl.createFramebuffer();
  let presentWidth = 0, presentHeight = 0;
  function target() {
    if (!playback.settings.fadeInOut) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return;
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, presentTexture);
    if (presentWidth !== canvas.width || presentHeight !== canvas.height) {
      presentWidth = canvas.width;
      presentHeight = canvas.height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, presentWidth, presentHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, presentFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, presentTexture, 0);
  }
  function present() {
    if (!playback.settings.fadeInOut) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(presentProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, presentTexture);
    gl.uniform1i(gl.getUniformLocation(presentProgram, "image"), 0);
    gl.uniform1f(gl.getUniformLocation(presentProgram, "fade"), playback.fade());
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.useProgram(program);
  }
  let mouse = [0, 0], drag = [0, 0], scroll = [0, 0], zoomTowardsMouse = [0, 0, 1], down = 0, last = [0, 0];
  function scrollBy(dx, dy, x, y) {
    const oldScale = zoomTowardsMouse[2];
    scroll[0] += dx * -12e-4;
    scroll[1] += dy * -12e-4;
    const newScale = Math.exp(-scroll[1]), r = canvas.getBoundingClientRect(), shortSide = Math.max(1, Math.min(r.width, r.height)), cursor = [(x - r.left - r.width * 0.5) / shortSide, (r.height * 0.5 - (y - r.top)) / shortSide];
    zoomTowardsMouse[0] += (cursor[0] - drag[0]) * (oldScale - newScale);
    zoomTowardsMouse[1] += (cursor[1] - drag[1]) * (oldScale - newScale);
    zoomTowardsMouse[2] = newScale;
  }
  canvas.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary) return;
    down = 1;
    last = [e.clientX, e.clientY];
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointerup", () => down = 0);
  canvas.addEventListener("pointermove", (e) => {
    if (!e.isPrimary) return;
    const r = canvas.getBoundingClientRect(), shortSide = Math.max(1, Math.min(r.width, r.height));
    mouse = [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
    if (down) {
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      drag[0] += dx / shortSide;
      drag[1] -= dy / shortSide;
      if (e.pointerType === "touch") scrollBy(last[0] - e.clientX, last[1] - e.clientY, e.clientX, e.clientY);
      last = [e.clientX, e.clientY];
    }
  });
  canvas.addEventListener("wheel", (e) => {
    const r = canvas.getBoundingClientRect(), lineHeight = parseFloat(getComputedStyle(canvas).lineHeight) || 16, scale = e.deltaMode === 1 ? lineHeight : e.deltaMode === 2 ? r.height : 1;
    scrollBy(e.deltaX * scale, e.deltaY * scale, e.clientX, e.clientY);
    e.preventDefault();
  }, { passive: false });
  canvas.addEventListener("touchmove", (e) => e.preventDefault(), { passive: false });
  function resize() {
    const size = sketchFrameSize(stage.clientWidth, stage.clientHeight, aspect, devicePixelRatio || 1);
    canvas.width = size.width;
    canvas.height = size.height;
  }
  addEventListener("resize", resize);
  resize();
  function frame(now) {
    gl.useProgram(program);
    const time = playback.tick(now);
    for (const { animation, unit, texture, colorSpace } of gifs) {
      if (animation.update(time)) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, animation.frame);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
    }
    for (const { image, unit, texture, colorSpace } of videos) {
      if (image.readyState >= 1 && !image.seeking) {
        const target2 = Number.isFinite(image.duration) && image.duration > 0 ? time % image.duration : time;
        if (Math.abs(image.currentTime - target2) > (playback.playing ? 0.1 : 0.01)) image.currentTime = target2;
      }
      if (playback.playing && image.paused) void image.play().catch(() => {
      });
      else if (!playback.playing && !image.paused) image.pause();
      if (image.readyState >= 2) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
    }
    target();
    for (const item of bindings) {
      gl.activeTexture(gl.TEXTURE0 + item.unit);
      gl.bindTexture(gl.TEXTURE_2D, item.texture);
      setUniform(item.name, item.unit);
    }
    for (const item of [...playback.audio.values(), ...playback.combined ? [playback.combined] : []]) {
      gl.activeTexture(gl.TEXTURE0 + item.unit);
      gl.bindTexture(gl.TEXTURE_2D, item.texture);
      setUniform(item.name, item.unit);
    }
    interaction.beginFrame();
    mouse = interaction.position;
    down = interaction.mouse.some((button) => button.pressed) ? 1 : 0;
    for (const [name, value] of interaction.frame) setUniform(name, value);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const resolution = [canvas.width, canvas.height];
    setUniform("u_time", time);
    setUniform("u_duration", config.duration ?? 120);
    setUniform("u_resolution", resolution);
    setUniform("u_mouse", mouse);
    setUniform("u_mouseButton", down);
    setUniform("u_drag", drag);
    setUniform("u_scroll", scroll);
    setUniform("u_zoom_towards_mouse", zoomTowardsMouse);
    setUniform("u_aspect", canvas.width / canvas.height);
    setUniform("u_pixelScale", 1);
    for (const name in saved) setUniform(name, saved[name]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    present();
    requestAnimationFrame(frame);
  }
  Promise.allSettled(Object.entries(textures).map(async ([name, entry], unit) => {
    if (entry.audio) {
      playback.addAudio(name, entry, unit);
      return;
    }
    const texture = gl.createTexture();
    bindings.push({ name, unit, texture });
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    setUniform(name, unit);
    const source = entry.url;
    let image, hdr, animation;
    if (/\.gif(?:[?#]|$)/i.test(source)) {
      const response = await fetch(source);
      if (!response.ok) throw new Error("Unable to load texture: " + source);
      animation = createExportGif(await response.arrayBuffer(), restofusGifCodec);
      animation.update(playback.time);
      image = animation.frame;
    } else if (entry.hdr || /\.hdr(?:[?#]|$)/i.test(source)) {
      const response = await fetch(source);
      if (!response.ok) throw new Error("Unable to load texture: " + source);
      hdr = decodeHdr(await response.arrayBuffer());
    } else {
      const video = /\.(mp4|webm|ogv|mov)(?:[?#]|$)/i.test(source);
      image = video ? document.createElement("video") : new Image();
      if (/^https?:/i.test(source)) image.crossOrigin = "anonymous";
      if (video) {
        image.muted = true;
        image.loop = true;
        image.playsInline = true;
      }
      await new Promise((resolve, reject) => {
        if (video) image.onloadeddata = resolve;
        else image.onload = resolve;
        image.onerror = () => reject(new Error("Unable to load texture: " + source));
        image.src = source;
      });
      if (video) await image.play();
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (image) {
      gl.texImage2D(gl.TEXTURE_2D, 0, entry.colorSpace === "srgb" ? gl.SRGB8_ALPHA8 : gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, hdr.width, hdr.height, 0, gl.RGBA, gl.HALF_FLOAT, hdr.data);
      gl.getExtension("EXT_color_buffer_float");
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (animation) gifs.push({ animation, unit, texture, colorSpace: entry.colorSpace });
    if (image instanceof HTMLVideoElement) videos.push({ image, unit, texture, colorSpace: entry.colorSpace });
    setUniform(name, unit);
  })).then((results) => {
    for (const result of results) if (result.status === "rejected") console.warn("Texture unavailable; continuing to render the sketch.", result.reason);
  });
  requestAnimationFrame(frame);
}
function startShaderPlayer(settings) {
  const archiveRoot = new URL("../", document.currentScript.src);
  const sketches = new Map(Object.entries(settings).map(([path, config]) => [new URL(path, archiveRoot).href, config]));
  customElements.define("shader-player", class extends HTMLElement {
    connectedCallback() {
      if (this.loading) return;
      this.loading = this.load().catch((error) => console.error(error));
    }
    async load() {
      const src = this.getAttribute("src");
      if (!src) throw new Error("The shader-player element requires a src attribute.");
      const shaderUrl = new URL(src, this.baseURI);
      const settings2 = sketches.get(shaderUrl.href);
      if (!settings2) throw new Error("Unable to find player settings: " + shaderUrl.href);
      const config = structuredClone(settings2);
      for (const entry of Object.values(config.textures)) {
        if (!entry.url || entry.url === "microphone") continue;
        entry.url = new URL(entry.url, shaderUrl).href;
        if (entry.audio) entry.audio.source = entry.url;
      }
      await renderPlayer(this, config, shaderUrl);
    }
  });
}
