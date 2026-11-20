import { closePopupOnBackdrop } from "../popup";
import { audioSampleRate, audioSettings, type AudioSettings } from "./audioTextures";

export function createAudioSettingsFields(
  uniformName: string,
  read: () => AudioSettings,
  change: (settings: AudioSettings) => void,
  normalize = audioSettings,
  sampleRate = audioSampleRate,
  advancedBeatSettings = false,
  allowChannel = false,
): HTMLElement {
    const settings = document.createElement("div");
    settings.className = "popup-settings";
    const row = (caption: string, key: string, input: HTMLInputElement | HTMLSelectElement, secondInput?: HTMLInputElement) => {
      const label = document.createElement(secondInput ? "div" : "label");
      label.className = "code-sketch-row";
      label.dataset.audioSetting = key;
      const text = document.createElement("span");
      text.className = "code-sketch-label";
      text.textContent = caption;
      label.append(text, input);
      if (secondInput) label.append(secondInput);
      settings.append(label);
    };
    const initial = read();
    if (allowChannel) {
      const channel = document.createElement("select");
      channel.className = "code-sketch-input";
      channel.setAttribute("aria-label", "Channel");
      for (const [index, label] of ["None", "One", "Two", "Three"].entries()) {
        channel.add(new Option(label, String(index)));
      }
      channel.value = String(initial.channel ?? 0);
      channel.addEventListener("change", () => change(normalize({ ...read(), channel: Number(channel.value) })));
      row("Channel", "channel", channel);
    }
    const volume = document.createElement("input");
    volume.className = "code-sketch-input";
    volume.type = "number";
    volume.min = "0";
    volume.max = "1";
    volume.step = "0.01";
    volume.value = String(initial.volume);
    volume.setAttribute("aria-label", "Volume");
    const volumeSlider = document.createElement("input");
    volumeSlider.className = "code-sketch-input";
    volumeSlider.type = "range";
    volumeSlider.min = volume.min;
    volumeSlider.max = volume.max;
    volumeSlider.step = volume.step;
    volumeSlider.value = volume.value;
    volumeSlider.setAttribute("aria-label", "Volume");
    row("Volume", "volume", volumeSlider, volume);
    const commitVolume = (input: HTMLInputElement) => {
      if (!Number.isFinite(input.valueAsNumber)) return;
      change(normalize({ ...read(), volume: input.valueAsNumber }));
      volumeSlider.value = String(read().volume);
      if (input === volumeSlider) volume.value = volumeSlider.value;
    };
    for (const input of [volumeSlider, volume]) {
      input.addEventListener("input", () => commitVolume(input));
      input.addEventListener("change", () => {
        commitVolume(input);
        volume.value = String(read().volume);
      });
    }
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
      const rate = sampleRate(uniformName);
      seconds.textContent = rate ? `Delay in samples. ${(read().bpm_samples_delay / rate).toFixed(3)} s at ${rate.toLocaleString()} Hz` : "Delay in samples. Seconds shown after enabling audio.";
    };
    updateSeconds();
    settings.addEventListener("audio-settings-update", updateSeconds);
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
      change(normalize({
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
    if (advancedBeatSettings) {
      const advanced = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Advanced";
      advanced.append(summary, settings.querySelector('[data-audio-setting="bpm"]')!, settings.querySelector('[data-audio-setting="delay"]')!, seconds);
      settings.append(advanced);
    }
    return settings;
}

export function createAudioSettingsPopup(
  audioSettings: (value: unknown) => AudioSettings,
  audioSampleRate: (uniformName: string) => number | null,
  closePopupOnBackdrop: (dialog: HTMLDialogElement) => void,
) {
  function openAudioSettingsPopup(
    uniformName: string,
    read: () => AudioSettings,
    change: (settings: AudioSettings) => void,
    allowChannel = false,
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
    const settings = createAudioSettingsFields(uniformName, read, change, audioSettings, audioSampleRate, false, allowChannel);
    const name = document.createElement("strong");
    name.textContent = uniformName;
    settings.prepend(name);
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
