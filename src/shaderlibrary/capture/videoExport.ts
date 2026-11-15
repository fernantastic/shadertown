import { CROP_MODES, DEFAULT_SETTINGS, VIDEO_FORMATS, canEncode, downloadBlob, loadSettings, saveSettings, type CaptureSettings } from "./capture";

export function openVideoExport(options: {
  id: string;
  title: string;
  length: number;
  record(settings: CaptureSettings, progress: (frame: number, total: number) => void, signal: { cancelled: boolean }): Promise<Blob>;
}): void {
  const settings = loadSettings(options.id, { ...DEFAULT_SETTINGS, crop: "contain", overrideAspect: true });
  settings.length = options.length;
  settings.fullRes = true;
  if (settings.videoFormat === "gif") settings.videoFormat = "mp4";
  settings.overrideAspect = true;
  const dialog = document.createElement("dialog");
  dialog.className = "popup sketch-settings-popup";
  const heading = document.createElement("h2");
  heading.textContent = "Export Video";
  const form = document.createElement("form");
  form.className = "popup-settings";
  const row = (caption: string, control: HTMLElement) => {
    const label = document.createElement("label");
    label.className = "code-sketch-row";
    const text = document.createElement("span");
    text.className = "code-sketch-label";
    text.textContent = caption;
    label.append(text, control);
    form.append(label);
  };
  const number = (caption: string, value: number, min: number, step: number, change: (value: number) => void) => {
    const input = document.createElement("input");
    input.className = "code-sketch-input";
    input.type = "number";
    input.min = String(min);
    input.step = String(step);
    input.required = true;
    input.value = String(value);
    input.oninput = () => { if (input.validity.valid && Number.isFinite(input.valueAsNumber)) change(input.valueAsNumber); };
    row(caption, input);
  };
  const select = (caption: string, value: string, values: Array<{ value: string; label: string }>, change: (value: string) => void) => {
    const control = document.createElement("select");
    control.className = "code-sketch-input";
    control.setAttribute("aria-label", caption);
    for (const entry of values) control.add(new Option(entry.label, entry.value, false, entry.value === value));
    control.onchange = () => change(control.value);
    row(caption, control);
  };
  number("Width", settings.width, 2, 2, value => { settings.width = value; });
  number("Height", settings.height, 2, 2, value => { settings.height = value; });
  select("FPS", String(settings.fps), [24, 25, 30, 50, 60].map(value => ({ value: String(value), label: String(value) })), value => { settings.fps = Number(value); });
  select("Video", settings.videoFormat, VIDEO_FORMATS, value => { settings.videoFormat = value as CaptureSettings["videoFormat"]; });
  select("Framing", settings.crop, CROP_MODES, value => { settings.crop = value as CaptureSettings["crop"]; });
  select("Audio", settings.audioFormat, [{ value: "auto", label: "Auto" }, { value: "aac", label: "AAC" }, { value: "opus", label: "Opus" }], value => { settings.audioFormat = value as CaptureSettings["audioFormat"]; });
  number("Bitrate (Mbps)", settings.bitrate / 1e6, 0, 1, value => { settings.bitrate = value * 1e6; });
  const progress = document.createElement("progress");
  progress.value = 0;
  progress.max = 1;
  const status = document.createElement("output");
  status.setAttribute("role", "status");
  const start = document.createElement("button");
  start.type = "submit";
  start.textContent = "Export Video";
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  let recording: { cancelled: boolean } | null = null;
  const cancel = () => { if (recording) { recording.cancelled = true; close.disabled = true; } else dialog.close(); };
  close.onclick = cancel;
  dialog.oncancel = event => { if (recording) { event.preventDefault(); cancel(); } };
  form.append(progress, status, start, close);
  form.onsubmit = async event => {
    event.preventDefault();
    if (recording || !form.reportValidity()) return;
    const signal = { cancelled: false };
    recording = signal;
    const controls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input, select, button")];
    for (const control of controls) control.disabled = control !== close;
    close.textContent = "Cancel";
    try {
      const support = await canEncode(settings);
      if (!support.ok) throw new Error(support.reason);
      if (signal.cancelled) return;
      saveSettings(options.id, settings);
      const blob = await options.record({ ...settings }, (frame, total) => {
        progress.max = total;
        progress.value = frame;
        status.textContent = `${frame} / ${total}`;
      }, signal);
      if (!signal.cancelled) {
        const name = options.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "demo";
        downloadBlob(blob, `${name}-${settings.width}x${settings.height}.${settings.videoFormat}`, dialog);
        recording = null;
        dialog.close();
      }
    } catch (cause) {
      if (!signal.cancelled) status.textContent = cause instanceof Error ? cause.message : String(cause);
    } finally {
      recording = null;
      for (const control of controls) control.disabled = false;
      close.textContent = "Close";
      if (signal.cancelled) status.textContent = "Export cancelled";
    }
  };
  dialog.append(heading, form);
  dialog.addEventListener("close", () => { if (recording) recording.cancelled = true; dialog.remove(); }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
