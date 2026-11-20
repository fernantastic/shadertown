export function createExportPlayback(config: any, dependencies: any, gl: WebGL2RenderingContext, uniform: (name: string, value: any) => void, host: HTMLElement) {
  const { audioRuntime, setupTimeControls, setupMasterVolume, setupKioskIdle, normalizeSketchPlayback, sketchPlaybackFade, usesCombinedAudio } = dependencies;
  const settings = normalizeSketchPlayback(config.playback ?? { duration: config.duration });
  const transport = new audioRuntime.AudioTransport();
  let time = 0;
  let playing = !config.audioCount;
  let start = performance.now();
  const audio = new Map<string, any>();
  const combinedSource = usesCombinedAudio ? new audioRuntime.CombinedAudioTexture() : null;
  const combinedUnit = Object.keys(config.textures ?? {}).length;
  const combinedTexture = combinedSource ? gl.createTexture() : null;
  if (combinedSource && combinedTexture) {
    gl.activeTexture(gl.TEXTURE0 + combinedUnit);
    gl.bindTexture(gl.TEXTURE_2D, combinedTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 2, 0, gl.RGBA, gl.FLOAT, combinedSource.update([], 0, false));
  }
  const combined = combinedTexture ? { name: "u_audio_all", texture: combinedTexture, unit: combinedUnit } : null;
  let sync = () => {};
  const viewport = host.querySelector<HTMLElement>("#viewport-column")!;
  const fullscreen = () => document.fullscreenElement === viewport;
  setupKioskIdle();
  setupMasterVolume(host.querySelector<HTMLButtonElement>("#timecontrols-mute")!, audioRuntime);
  const seek = (value: number) => {
    time = Math.max(0, Math.min(settings.duration, value));
    start = performance.now() - time * 1000;
    transport.seek(time);
    for (const entry of audio.values()) entry.source.update(time, playing);
    sync();
  };
  const addAudio = (name: string, entry: any, unit: number) => {
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const value = audioRuntime.audioSettings(entry.audio);
    const url = value.source && value.source !== "microphone" ? new URL(value.source, document.baseURI).href : value.source;
    const source = new audioRuntime.AudioTextureSource(name, url, 0, value, transport);
    source.setPlaybackGain(sketchPlaybackFade(time, settings));
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 512, 2, 0, gl.RGBA, gl.FLOAT, source.update(time, playing));
    const item = { name, texture, unit, source, settings: value };
    audio.set(name, item);
    uniform(name, unit);
    if (value.source && value.source !== "microphone") void source.start();
    return item;
  };
  sync = setupTimeControls({
    audioKey: () => config.audioCount ? "audio" : null,
    time: () => time,
    duration: () => settings.duration,
    playing: () => playing,
    status: () => transport.status,
    seek,
    togglePlaying: () => {
      playing = !playing;
      start = performance.now() - time * 1000;
      transport.tick(time, playing, settings.duration);
      for (const item of audio.values()) {
        item.source.update(time, playing);
        if (playing) void item.source.start();
      }
      sync();
    },
    fullscreen,
    toggleFullscreen: () => {
      const result = fullscreen() ? document.exitFullscreen() : viewport.requestFullscreen();
      void result.catch(() => {});
    },
    canFullscreen: () => typeof viewport.requestFullscreen === "function" && document.fullscreenEnabled,
  }, audioRuntime.resumeAudioSources, host);
  sync();
  window.addEventListener("pagehide", () => { for (const item of audio.values()) item.source.dispose(); }, { once: true });
  return {
    audio,
    combined,
    settings,
    addAudio(name: string, entry: any, unit: number) { addAudio(name, entry, unit); },
    tick(now: number) {
      if (playing) {
        time = (now - start) / 1000;
        if (time >= settings.duration) { time %= settings.duration; start = now - time * 1000; }
      }
      const audioTime = transport.tick(time, playing, settings.duration);
      if (audioTime !== null) {
        time = audioTime;
        start = now - time * 1000;
      }
      for (const item of audio.values()) {
        item.source.setPlaybackGain(sketchPlaybackFade(time, settings));
        gl.activeTexture(gl.TEXTURE0 + item.unit);
        gl.bindTexture(gl.TEXTURE_2D, item.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 2, gl.RGBA, gl.FLOAT, item.source.update(time, playing));
        uniform(item.name, item.unit);
      }
      if (combinedSource && combinedTexture) {
        gl.activeTexture(gl.TEXTURE0 + combinedUnit);
        gl.bindTexture(gl.TEXTURE_2D, combinedTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 512, 2, gl.RGBA, gl.FLOAT, combinedSource.update([...audio.values()].map(item => item.source), time, playing));
        uniform("u_audio_all", combinedUnit);
      }
      sync();
      return time;
    },
    fade: () => sketchPlaybackFade(time, settings),
    get time() { return time; },
    get playing() { return playing; },
  };
}
