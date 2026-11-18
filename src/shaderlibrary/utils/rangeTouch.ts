export function setupRangeTouch(root: Document): void {
  let drag: { input: HTMLInputElement; pointerId: number; value: string } | undefined;

  const update = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const input = drag.input;
    if (input.disabled || input.readOnly) return;
    const rect = input.getBoundingClientRect();
    const vertical = input.getAttribute("aria-orientation") === "vertical";
    const size = vertical ? rect.height : rect.width;
    if (size <= 0) return;
    const min = input.min === "" ? 0 : Number(input.min);
    const max = input.max === "" ? 100 : Number(input.max);
    const offset = vertical ? rect.bottom - event.clientY : event.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, offset / size));
    const value = input.value;
    input.value = String(min + (max - min) * (root.defaultView?.getComputedStyle(input).direction === "rtl" ? 1 - ratio : ratio));
    if (input.value !== value) input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  root.addEventListener("pointerdown", event => {
    const input = event.target as HTMLInputElement | null;
    if (drag || event.pointerType !== "touch" || !event.isPrimary || input?.tagName !== "INPUT" || input.type !== "range" || input.disabled || input.readOnly) return;
    drag = { input, pointerId: event.pointerId, value: input.value };
    input.setPointerCapture(event.pointerId);
    event.preventDefault();
    update(event);
  });
  root.addEventListener("pointermove", update);
  const finish = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const { input, pointerId, value } = drag;
    drag = undefined;
    if (input.hasPointerCapture(pointerId)) input.releasePointerCapture(pointerId);
    if (input.value !== value) input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  root.addEventListener("pointerup", finish);
  root.addEventListener("pointercancel", finish);
  root.addEventListener("lostpointercapture", finish);
}
