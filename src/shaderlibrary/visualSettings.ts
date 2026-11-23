export const visualAspectOptions = [
  [21 / 9, "21:9"], [16 / 9, "16:9"], [3 / 2, "3:2"], [4 / 3, "4:3"],
  [1, "1:1"], [4 / 5, "4:5"], [9 / 16, "9:16"],
] as const;

export interface VisualSettings {
  aspect: number | null;
  downsample: number | null;
  fixedResolution: number | null;
}

export interface VisualControls {
  aspect: HTMLSelectElement;
  custom: HTMLInputElement;
  downsample: HTMLInputElement;
  fixed: HTMLInputElement;
  resolution: HTMLSelectElement;
}

export function bindVisualSettings(controls: VisualControls, state: VisualSettings, change: (settings: Partial<VisualSettings>) => void, editable = true, defaultDownsample = 0.7): void {
  controls.aspect.value = state.aspect === null ? "" : String(state.aspect);
  controls.custom.checked = state.downsample !== null;
  controls.downsample.value = String(state.downsample ?? defaultDownsample);
  controls.fixed.checked = state.fixedResolution !== null;
  controls.resolution.value = String(state.fixedResolution ?? 512);
  for (const control of Object.values(controls)) control.disabled = !editable;
  controls.downsample.disabled ||= !controls.custom.checked;
  const resolutionRow = controls.resolution.closest("label");
  if (resolutionRow) resolutionRow.hidden = !controls.fixed.checked;
  controls.aspect.onchange = () => change({ aspect: controls.aspect.value ? Number(controls.aspect.value) : null });
  controls.custom.onchange = () => change({ downsample: controls.custom.checked ? Number(controls.downsample.value) : null });
  controls.downsample.oninput = () => change({ downsample: Number(controls.downsample.value) });
  controls.fixed.onchange = () => change({ fixedResolution: controls.fixed.checked ? Number(controls.resolution.value) : null });
  controls.resolution.onchange = () => change({ fixedResolution: Number(controls.resolution.value) });
}

export function createVisualSettings(state: VisualSettings, change: (settings: Partial<VisualSettings>) => void, editable: boolean, options: { hideFixedResolution?: boolean } = {}): HTMLElement {
  const root = document.createElement("div");
  const row = (text: string, control: HTMLElement) => {
    const label = document.createElement("label");
    label.className = "code-sketch-row";
    const caption = document.createElement("span");
    caption.className = "code-sketch-label";
    caption.textContent = text;
    control.className = "code-sketch-input";
    control.setAttribute("aria-label", text);
    label.append(caption, control);
    root.append(label);
  };
  const select = (options: Array<[string, string]>) => {
    const control = document.createElement("select");
    for (const [value, text] of options) control.add(new Option(text, value));
    return control;
  };
  const aspect = select([["", "none (adapt)"], ...visualAspectOptions.map(([value, label]): [string, string] => [String(value), label])]);
  const custom = document.createElement("input"); custom.type = "checkbox";
  const downsample = document.createElement("input"); downsample.type = "range"; downsample.min = "0.1"; downsample.max = "1"; downsample.step = "0.05";
  const fixed = document.createElement("input"); fixed.type = "checkbox";
  const resolution = select([256, 512, 1024].map(value => [String(value), String(value)]));
  row("Aspect Ratio", aspect);
  row("Custom Resolution", custom);
  row("Resolution scale", downsample);
  if (!options.hideFixedResolution) {
    row("Fixed resolution?", fixed);
    row("Fixed resolution", resolution);
  }
  const controls = { aspect, custom, downsample, fixed, resolution };
  bindVisualSettings(controls, state, changeState, editable);
  function changeState(settings: Partial<VisualSettings>) {
    Object.assign(state, settings);
    bindVisualSettings(controls, state, changeState, editable);
    change(settings);
  }
  return root;
}
