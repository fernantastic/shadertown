import { configureMasterVolume } from "./shaderlibrary/masterVolume";
import type { SketchRenderSession } from "./shaderlibrary/sketchRenderSession";
import { configureTimeControls, setupKioskIdle } from "./shaderlibrary/timeControls";
import * as audio from "./shaderlibrary/utils/audioTextures";

export function createExportPlayback(config: { audioCount: number }, session: SketchRenderSession, host: HTMLElement) {
  const renderer = session.canvas;
  const duration = renderer.playbackSettings.duration;
  let time = 0;
  let playing = !config.audioCount;
  let start = performance.now();
  const viewport = host.querySelector<HTMLElement>("#viewport-column")!;
  const fullscreen = () => document.fullscreenElement === viewport;
  setupKioskIdle();
  configureMasterVolume(host.querySelector<HTMLButtonElement>("#timecontrols-mute")!, audio);

  const sync = configureTimeControls({
    audioKey: () => config.audioCount ? "audio" : null,
    time: () => time,
    duration: () => duration,
    playing: () => playing,
    status: () => renderer.audioPlaybackStatus,
    seek: value => {
      time = Math.max(0, Math.min(duration, value));
      start = performance.now() - time * 1000;
      renderer.time = time;
      if (playing) renderer.seekAudioPlayback(time);
      else void session.seek(time).catch(console.warn);
      sync();
    },
    togglePlaying: () => {
      playing = !playing;
      start = performance.now() - time * 1000;
      renderer.time = time;
      if (playing) renderer.resumeUrlMedia(duration);
      else renderer.pauseUrlMedia();
      sync();
    },
    fullscreen,
    toggleFullscreen: () => {
      const result = fullscreen() ? document.exitFullscreen() : viewport.requestFullscreen();
      void result.catch(() => {});
    },
    canFullscreen: () => typeof viewport.requestFullscreen === "function" && document.fullscreenEnabled,
  }, audio.resumeAudioSources, host);
  sync();

  return {
    tick(now: number) {
      if (playing) {
        time = (now - start) / 1000;
        if (time >= duration) {
          time %= duration;
          start = now - time * 1000;
        }
      }
      const audioTime = renderer.audioPlaybackTime(time, playing, duration);
      if (audioTime !== null) {
        time = audioTime;
        start = now - time * 1000;
      }
      sync();
      return time;
    },
  };
}
