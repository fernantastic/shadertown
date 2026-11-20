import { audioMuted, audioVolume, masterChanges, setAudioMuted, setAudioVolume } from "./utils/audioTextures";

export function setupMasterVolume(button: HTMLButtonElement): void {
  configureMasterVolume(button, { audioMuted, audioVolume, masterChanges, setAudioMuted, setAudioVolume });
}

export function configureMasterVolume(button: HTMLButtonElement, audio: {
  audioMuted: typeof audioMuted;
  audioVolume: typeof audioVolume;
  masterChanges: typeof masterChanges;
  setAudioMuted: typeof setAudioMuted;
  setAudioVolume: typeof setAudioVolume;
}): void {
  const control = document.createElement("span");
  control.className = "master-volume";
  button.replaceWith(control);
  const popup = document.createElement("div");
  popup.className = "master-volume-popup";
  popup.popover = "manual";
  const volume = document.createElement("input");
  volume.type = "range";
  volume.min = "0";
  volume.max = "100";
  volume.setAttribute("aria-label", "Master volume");
  volume.setAttribute("aria-orientation", "vertical");
  popup.append(volume);
  control.append(button, popup);

  const icon = button.querySelector("span")!;
  const sync = () => {
    const muted = audio.audioMuted();
    button.title = muted ? "Unmute audio" : "Mute audio";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(muted));
    icon.dataset.icon = !muted && audio.audioVolume() === 0 ? "symbol audio sound volume music down" : "symbol audio sound volume music";
    volume.value = muted ? "0" : String(Math.round(audio.audioVolume() * 100));
  };
  sync();
  audio.masterChanges.addEventListener("change", sync);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) audio.masterChanges.removeEventListener("change", sync);
  });

  const show = () => popup.showPopover();
  control.addEventListener("pointerenter", show);
  control.addEventListener("focusin", show);
  control.addEventListener("pointerleave", () => {
    if (document.activeElement !== volume) popup.hidePopover();
  });
  control.addEventListener("focusout", event => {
    if (!control.contains(event.relatedTarget as Node) && !control.matches(":hover")) popup.hidePopover();
  });
  control.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !popup.matches(":popover-open")) return;
    event.stopPropagation();
    button.focus();
    popup.hidePopover();
  });
  button.addEventListener("click", () => {
    audio.setAudioMuted(!audio.audioMuted());
    show();
  });
  volume.addEventListener("input", () => audio.setAudioVolume(volume.valueAsNumber / 100));
}
