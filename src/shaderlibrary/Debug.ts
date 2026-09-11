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
  return new URLSearchParams(window.location.search).has("kiosk");
}

/** True when the editing environment should be built — the default. */
export function isEditing(): boolean {
  return !isKiosk();
}

function ensureElement(): HTMLDivElement | null {
  if (!isEditing()) return null;
  let el = document.getElementById("debug-error") as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = "debug-error";
    Object.assign(el.style, {
      position: "fixed",
      top: "0",
      left: "0",
      right: "0",
      zIndex: "9999",
      background: "rgba(0,0,0,0.88)",
      color: "#ff6b6b",
      fontFamily: "monospace",
      fontSize: "13px",
      lineHeight: "1.5",
      padding: "12px 16px",
      whiteSpace: "pre-wrap",
      wordBreak: "break-all",
      maxHeight: "240px",
      overflowY: "auto",
      borderBottom: "2px solid #ff3333",
      display: "none",
    });
    document.body.prepend(el);
  }
  return el;
}

/** Display a shader (or other) error in the `#debug-error` bar. */
export function showError(message: string): void {
  const el = ensureElement();
  if (!el) return;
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
  el.innerHTML = formatted;
  el.style.display = "block";
}

/** Hide and clear the error bar. */
export function clear(): void {
  const el = document.getElementById("debug-error");
  if (el) {
    el.style.display = "none";
    el.textContent = "";
  }
}
