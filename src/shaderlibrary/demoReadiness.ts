export type DemoReadinessState = "loading" | "ready" | "error" | "idle";

export function createDemoReadiness() {
  const element = document.createElement("span");
  const label = document.createElement("span");
  label.className = "demo-readiness";
  label.setAttribute("role", "status");
  const error = document.createElement("button");
  error.type = "button";
  error.className = "demo-readiness";
  error.dataset.state = "error";
  error.textContent = "Error (click for details)";
  error.setAttribute("aria-haspopup", "dialog");
  error.hidden = true;
  element.append(label, error);

  function update(state: DemoReadinessState, text: string): void {
    if (label.dataset.state !== state) label.dataset.state = state;
    if (label.textContent !== text) label.textContent = text;
    const showError = state === "error";
    if (label.hidden !== showError) {
      label.hidden = showError;
      error.hidden = !showError;
    }
  }

  update("loading", "Loading shaders");
  return { element, error, update };
}
