export function createToggleControl(input: HTMLInputElement, labelText: string, iconName: string): HTMLDivElement {
  const column = document.createElement("div");
  column.className = "toggle-control-column";
  const label = document.createElement("label");
  label.textContent = labelText;
  const control = document.createElement("div");
  control.className = "toggle-control";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "toggle-control-button";
  button.id = `toggle-${crypto.randomUUID()}`;
  button.setAttribute("aria-label", labelText);
  label.htmlFor = button.id;
  const icon = document.createElement("span");
  icon.className = "toggle-control-icon";
  icon.dataset.icon = iconName;
  icon.setAttribute("aria-hidden", "true");
  button.append(icon);
  const valueRow = document.createElement("div");
  valueRow.className = "toggle-control-value";
  const update = () => {
    button.setAttribute("aria-pressed", String(input.checked));
    valueRow.textContent = input.checked ? "On" : "Off";
    button.disabled = input.disabled;
    control.classList.toggle("is-off", !input.checked);
  };
  button.onclick = () => {
    if (input.disabled) return;
    input.checked = !input.checked;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    update();
  };
  input.addEventListener("change", update);
  input.closest(".popup-settings")?.addEventListener("audio-settings-update", update);
  input.closest("label")!.hidden = true;
  control.append(button, valueRow);
  column.append(label, control);
  update();
  return column;
}
