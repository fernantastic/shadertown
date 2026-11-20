const playerUrl = new URL(document.currentScript.src);
const renderModule = new URL("./render-session.js", playerUrl);
renderModule.search = playerUrl.search;

async function renderPlayer(host, config, shaderUrl) {
  const { createRenderSession, createExportPlayback } = await import(renderModule.href);
  host.innerHTML = playerMarkup;
  host.querySelector("#timecontrols-panel").hidden = (host.getAttribute("show-controls") ?? host.getAttribute("showcontrols")) === "false";
  const canvas = host.querySelector("#canvas");
  const stage = host.querySelector("#viewer-stage");
  const session = await createRenderSession(canvas, config, shaderUrl);
  const renderer = session.canvas;
  const playback = createExportPlayback(config, session, host);
  const observer = new ResizeObserver(resize);
  observer.observe(stage);
  if (host.getAttribute("show-tweaks") !== "false") createExportPanel(config, resize, host);

  let drag = [0, 0], scroll = [0, 0], zoomTowardsMouse = [0, 0, 1], down = 0, last = [0, 0];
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
    renderer.setCaptureSize(sketchFrameSize(stage.clientWidth, stage.clientHeight, config.aspect, devicePixelRatio || 1));
  }
  resize();
  let pendingFrame;
  function frame(now) {
    const time = playback.tick(now);
    [renderer.mouseX, renderer.mouseY] = renderer.interaction.position;
    renderer.mouseButton = renderer.interaction.mouse.some(button => button.pressed) ? 1 : 0;
    [renderer.dragX, renderer.dragY] = drag;
    [renderer.scrollX, renderer.scrollY] = scroll;
    [renderer.zoomTowardsMouseX, renderer.zoomTowardsMouseY, renderer.zoomTowardsMouseScale] = zoomTowardsMouse;
    for (const [name, value] of Object.entries(config.saved)) {
      if (typeof value === "number" || typeof value === "boolean") renderer.setUniform(name, Number(value));
      else if (Array.isArray(value) && value.every(item => typeof item === "number")) renderer.setUniform(name, ...value);
    }
    session.renderAt(time);
    pendingFrame = requestAnimationFrame(frame);
  }
  pendingFrame = requestAnimationFrame(frame);
  window.addEventListener("pagehide", event => {
    if (event.persisted) return;
    cancelAnimationFrame(pendingFrame);
    observer.disconnect();
    session.dispose();
  });
}

function startShaderPlayer() {
  customElements.define("shader-player", class extends HTMLElement {
    connectedCallback() {
      if (this.loading) return;
      this.loading = this.load().catch((error) => console.error(error));
    }
    async load() {
      const src = this.getAttribute("src");
      if (!src) throw new Error("The shader-player element requires a src attribute.");
      const shaderUrl = new URL(src, this.baseURI);
      const tweaksUrl = new URL("tweaks.json", shaderUrl);
      const response = await fetch(tweaksUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("Unable to load player settings: " + tweaksUrl.href);
      const { exportPlayer: config } = await response.json();
      if (!config) throw new Error("Missing exportPlayer settings: " + tweaksUrl.href);
      for (const entry of Object.values(config.textures)) {
        if (!entry.url || entry.url === "microphone") continue;
        const url = new URL(entry.url, shaderUrl);
        if (playerUrl.search && url.origin === playerUrl.origin) url.search = playerUrl.search;
        entry.url = url.href;
        if (entry.audio) entry.audio.source = entry.url;
      }
      await renderPlayer(this, config, shaderUrl);
    }
  });
}
