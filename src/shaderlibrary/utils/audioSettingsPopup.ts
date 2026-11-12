import { closePopupOnBackdrop } from "../popup";
import { audioSampleRate, audioSettings, type AudioSettings } from "./audioTextures";

export function createAudioSettingsPopup(
  audioSettings: (value: unknown) => AudioSettings,
  audioSampleRate: (uniformName: string) => number | null,
  closePopupOnBackdrop: (dialog: HTMLDialogElement) => void,
) {
  function openAudioSettingsPopup(
    uniformName: string,
    read: () => AudioSettings,
    change: (settings: AudioSettings) => void,
  ): void {
    const dialog = document.createElement("dialog");
    dialog.className = "popup sketch-settings-popup";
    dialog.dataset.audioSettingsUniform = uniformName;
    const heading = document.createElement("h2");
    heading.id = "audio-settings-title";
    heading.textContent = "Audio settings";
    dialog.setAttribute("aria-labelledby", heading.id);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "CLOSE";
    const actions = document.createElement("div");
    actions.className = "popup-header-actions";
    actions.append(close);
    const header = document.createElement("div");
    header.className = "popup-header";
    header.append(heading, actions);
    const form = document.createElement("form");
    const content = document.createElement("div");
    content.className = "popup-content";
    const settings = document.createElement("div");
    settings.className = "popup-settings";
    const name = document.createElement("strong");
    name.textContent = uniformName;
    settings.append(name);
    const row = (caption: string, key: string, input: HTMLInputElement) => {
      const label = document.createElement("label");
      label.className = "code-sketch-row";
      label.dataset.audioSetting = key;
      const text = document.createElement("span");
      text.className = "code-sketch-label";
      text.textContent = caption;
      label.append(text, input);
      settings.append(label);
    };
    const initial = read();
    const bpm = document.createElement("input");
    bpm.className = "code-sketch-input";
    bpm.type = "number";
    bpm.min = "1";
    bpm.max = "1000";
    bpm.step = "0.1";
    bpm.value = String(initial.bpm);
    row("BPM", "bpm", bpm);
    const delay = document.createElement("input");
    delay.className = "code-sketch-input";
    delay.type = "number";
    delay.min = "0";
    delay.max = String(Number.MAX_SAFE_INTEGER);
    delay.step = "1";
    delay.value = String(initial.bpm_samples_delay);
    row("First beat delay", "delay", delay);
    const seconds = document.createElement("small");
    const updateSeconds = () => {
      const rate = audioSampleRate(uniformName);
      seconds.textContent = rate ? `Delay in samples. ${(read().bpm_samples_delay / rate).toFixed(3)} s at ${rate.toLocaleString()} Hz` : "Delay in samples. Seconds shown after enabling audio.";
    };
    updateSeconds();
    settings.append(seconds);
    const loop = document.createElement("input");
    loop.type = "checkbox";
    loop.checked = initial.loop;
    loop.disabled = initial.source === "microphone";
    row("Loop", "loop", loop);
    if (loop.disabled) {
      const notice = document.createElement("small");
      notice.textContent = "Microphone input stays live and cannot loop.";
      settings.append(notice);
    }
    const commit = () => {
      change(audioSettings({
        ...read(),
        bpm: Number.isFinite(bpm.valueAsNumber) ? bpm.valueAsNumber : read().bpm,
        bpm_samples_delay: Number.isFinite(delay.valueAsNumber) ? delay.valueAsNumber : read().bpm_samples_delay,
        loop: loop.checked,
      }));
      updateSeconds();
    };
    bpm.addEventListener("input", commit);
    delay.addEventListener("input", commit);
    loop.addEventListener("change", commit);
    for (const input of [bpm, delay]) input.addEventListener("change", () => {
      commit();
      bpm.value = String(read().bpm);
      delay.value = String(read().bpm_samples_delay);
    });
    form.addEventListener("submit", event => event.preventDefault());
    content.append(settings);
    form.append(content);
    dialog.append(header, form);
    document.body.append(dialog);
    closePopupOnBackdrop(dialog);
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
  }
  return openAudioSettingsPopup;
}

export const openAudioSettingsPopup = createAudioSettingsPopup(audioSettings, audioSampleRate, closePopupOnBackdrop);
