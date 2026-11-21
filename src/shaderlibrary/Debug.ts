/**
 * Mode detection and dev-mode debugging helpers.
 *
 * Editing is the default: a plain URL gets the code editor, tweaks panel and
 * timeline. `?kiosk` opts out, leaving just the sketch on the canvas — which
 * is what a deployed link or a screen showing the work wants, and it is the
 * mode that skips downloading Monaco.
 *
 * The inverse of this used to be true (`?dev` opted *in*). Editing is what the
 * library is for, so it is what you get without asking; suppressing it is the
 * deliberate act, and the URL now says which one you meant.
 *
 * Also provides a `#debug-error` overlay that surfaces shader compilation
 * errors in the viewport instead of hiding them in the console.
 */

/** True when the URL asks for the sketch alone, with no editing UI. */
export function isKiosk(): boolean {
  return new URLSearchParams(window.location.search).has("kiosk") || document.querySelector("demo-player") !== null;
}

/** True when the editing environment should be built — the default. */
export function isEditing(): boolean {
  return !isKiosk();
}

export function debugToolsEnabled(): boolean {
  return isEditing() && !/^\/demo\/[^/]+\/?$/.test(window.location.pathname);
}

function ensureElement(): HTMLDivElement | null {
  if (!isEditing()) return null;
  let el = document.getElementById("debug-error") as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = "debug-error";
    el.hidden = true;
    el.appendChild(document.createElement("p"));
    document.body.prepend(el);
  }
  return el;
}

/** Display a shader (or other) error in the `#debug-error` bar. */
export function showError(message: string): void {
  const el = ensureElement();
  if (!el) return;
  setClearerErrors([]);
  // Format each error line: accent <strong>file:line:</strong>, remove "ERROR: ",
  // then <br/> + two-space indent before the error text.
  const formatted = message
    .split("\n")
    .map((line) => {
      const match = line.match(
        /^(?:ERROR:\s*)?((?:[\w./-]+|\d+):\d+:)\s*(?:ERROR:\s*)?(.*)/,
      );
      if (match) {
        return `<strong>${match[1]}</strong><br/>  ${match[2]}`;
      }
      return line;
    })
    .join("<br/>");
  const text = el.querySelector("p") ?? el.appendChild(document.createElement("p"));
  text.innerHTML = formatted;
  el.hidden = false;
}

/** Hide and clear the error bar. */
export function clear(): void {
  setClearerErrors([]);
  const el = document.getElementById("debug-error");
  if (el) {
    el.hidden = true;
    const text = el.querySelector("p");
    if (text) text.textContent = "";
  }
}

export function setClearerErrors(messages: string[]): void {
  const el = document.getElementById("debug-error");
  if (!el) return;
  el.querySelector(".clearer-errors")?.remove();
  if (!messages.length) return;
  const instructions = document.createElement("div");
  instructions.className = "clearer-errors";
  for (const message of messages) {
    const paragraph = document.createElement("p");
    paragraph.textContent = message;
    instructions.appendChild(paragraph);
  }
  el.prepend(instructions);
}
