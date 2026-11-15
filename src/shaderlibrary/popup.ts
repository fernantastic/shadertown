export function closePopupOnBackdrop(dialog: HTMLDialogElement): void {
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}

export function confirmPopup(title: string, message: string, confirmLabel: string): Promise<boolean> {
  const dialog = document.getElementById("unsaved-changes-popup") as HTMLDialogElement;
  if (dialog.open) return Promise.resolve(false);
  const heading = dialog.querySelector("h2")!;
  const description = dialog.querySelector("p")!;
  const keep = document.getElementById("unsaved-changes-keep") as HTMLButtonElement;
  const confirm = document.getElementById("unsaved-changes-save") as HTMLButtonElement;
  const discard = document.getElementById("unsaved-changes-discard") as HTMLButtonElement;
  const status = document.getElementById("unsaved-changes-status")!;
  const originalTitle = heading.textContent;
  const originalMessage = description.textContent;
  const originalStatusHidden = status.hidden;
  const buttons = [keep, confirm, discard].map(button => ({ button, text: button.textContent, hidden: button.hidden, disabled: button.disabled, onclick: button.onclick }));
  heading.textContent = title;
  description.textContent = message;
  status.hidden = true;
  keep.textContent = "Cancel";
  confirm.textContent = confirmLabel;
  for (const button of [keep, confirm]) { button.hidden = false; button.disabled = false; }
  discard.hidden = true;
  dialog.returnValue = "";
  keep.onclick = () => dialog.close("cancel");
  confirm.onclick = () => dialog.close("confirm");
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "confirm";
      heading.textContent = originalTitle;
      description.textContent = originalMessage;
      status.hidden = originalStatusHidden;
      for (const { button, text, hidden, disabled, onclick } of buttons) {
        button.textContent = text;
        button.hidden = hidden;
        button.disabled = disabled;
        button.onclick = onclick;
      }
      resolve(confirmed);
    }, { once: true });
    dialog.showModal();
  });
}
