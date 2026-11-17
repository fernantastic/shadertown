interface ValueControlOptions {
  read?(): number;
  showValue?: boolean;
  mixed?(): boolean;
  begin?(): void;
  end?(): void;
}

const refreshValueControls = new WeakMap<HTMLInputElement, () => void>();

export function updateValueControls(root: Element): void {
  for (const input of root.querySelectorAll("input")) refreshValueControls.get(input)?.();
}

export function createValueControl(input: HTMLInputElement, labelText: string, iconName: string, unitText: string, options: ValueControlOptions = {}): HTMLDivElement {
  const column = document.createElement("div");
  column.className = "value-control-column";
  const label = document.createElement("label");
  label.textContent = labelText;
  input.id ||= `value-${crypto.randomUUID()}`;
  label.htmlFor = input.id;
  const control = document.createElement("div");
  control.className = "value-control";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "value-control-button";
  button.setAttribute("aria-label", `Edit ${labelText.toLowerCase()}`);
  button.disabled = input.disabled;
  const icon = document.createElement("span");
  icon.className = options.showValue ? "value-control-number" : "value-control-icon";
  if (!options.showValue) icon.dataset.icon = iconName;
  icon.setAttribute("aria-hidden", "true");
  button.append(icon);
  const update = () => {
    button.disabled = input.disabled;
    if (options.showValue) {
      const value = options.read?.() ?? input.valueAsNumber;
      icon.textContent = !options.mixed?.() && Number.isFinite(value) ? String(Number(value.toFixed(2))) : "-";
    }
  };
  refreshValueControls.set(input, update);
  input.addEventListener("input", update);
  input.addEventListener("change", update);
  update();
  let dragged = false;
  button.onpointerdown = event => {
    if (event.button !== 0 || input.disabled) return;
    event.preventDefault();
    button.focus();
    options.begin?.();
    const startX = event.clientX;
    const minimum = input.min === "" ? -Infinity : Number(input.min);
    const maximum = input.max === "" ? Infinity : Number(input.max);
    const current = options.read?.() ?? input.valueAsNumber;
    const startValue = Number.isFinite(current) ? current : Math.max(0, minimum);
    dragged = false;
    button.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      const delta = moveEvent.clientX - startX;
      if (!dragged && Math.abs(delta) < 3) return;
      dragged = true;
      input.value = String(Math.round(Math.max(minimum, Math.min(maximum, startValue + delta * 0.01)) * 1000) / 1000);
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const end = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== event.pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      options.end?.();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  button.onclick = () => {
    if (dragged) { dragged = false; return; }
    input.focus();
    input.select();
  };
  const valueRow = document.createElement("div");
  valueRow.className = "value-control-value";
  const unit = document.createElement("span");
  unit.textContent = unitText;
  const format = () => { if (input.value !== "" && Number.isFinite(input.valueAsNumber)) input.value = String(Number(input.valueAsNumber.toFixed(3))); };
  input.addEventListener("blur", format);
  format();
  valueRow.append(input);
  if (unitText) valueRow.append(unit);
  control.append(button, valueRow);
  column.append(label, control);
  return column;
}
