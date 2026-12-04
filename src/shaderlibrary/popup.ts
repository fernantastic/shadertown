export function closePopupOnBackdrop(dialog: HTMLDialogElement, close = () => dialog.close()): void {
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) close();
  });
}

export function showDetailsPopup(title: string, messages: string[]): Promise<void> {
  const dialog = document.createElement("dialog");
  dialog.className = "popup";
  dialog.setAttribute("aria-label", title);
  const header = document.createElement("div");
  header.className = "popup-header";
  const heading = document.createElement("h2");
  heading.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "Close";
  close.onclick = () => dialog.close();
  header.append(heading, close);
  const details = document.createElement("ul");
  for (const message of messages) {
    const detail = document.createElement("li");
    detail.textContent = message;
    details.append(detail);
  }
  dialog.append(header, details);
  closePopupOnBackdrop(dialog);
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve();
    }, { once: true });
    dialog.showModal();
  });
}

export function confirmPopup(title: string, message: string, confirmLabel: string, details: readonly string[] = []): Promise<boolean> {
  let dialog = document.getElementById("unsaved-changes-popup") as HTMLDialogElement | null;
  const temporary = !dialog;
  if (!dialog) {
    dialog = document.createElement("dialog");
    dialog.id = "unsaved-changes-popup";
    dialog.className = "popup";
    dialog.setAttribute("aria-labelledby", "unsaved-changes-title");
    const heading = document.createElement("h2");
    heading.id = "unsaved-changes-title";
    const description = document.createElement("p");
    const status = document.createElement("p");
    status.id = "unsaved-changes-status";
    status.hidden = true;
    const actions = document.createElement("div");
    actions.className = "popup-actions";
    for (const name of ["keep", "save", "discard"]) {
      const button = document.createElement("button");
      button.id = `unsaved-changes-${name}`;
      button.type = "button";
      if (name === "save") button.className = "button-accent";
      actions.append(button);
    }
    dialog.append(heading, description, status, actions);
    document.body.append(dialog);
  }
  const popup = dialog;
  if (popup.open) return Promise.resolve(false);
  const heading = popup.querySelector("h2")!;
  const description = popup.querySelector("p")!;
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
  const list = document.createElement("ul");
  for (const detail of details) {
    const item = document.createElement("li");
    item.textContent = detail;
    list.append(item);
  }
  if (details.length) description.after(list);
  status.hidden = true;
  keep.textContent = "Cancel";
  confirm.textContent = confirmLabel;
  for (const button of [keep, confirm]) { button.hidden = false; button.disabled = false; }
  discard.hidden = true;
  popup.returnValue = "";
  keep.onclick = () => popup.close("cancel");
  confirm.onclick = () => popup.close("confirm");
  return new Promise(resolve => {
    popup.addEventListener("close", () => {
      const confirmed = popup.returnValue === "confirm";
      heading.textContent = originalTitle;
      description.textContent = originalMessage;
      list.remove();
      status.hidden = originalStatusHidden;
      for (const { button, text, hidden, disabled, onclick } of buttons) {
        button.textContent = text;
        button.hidden = hidden;
        button.disabled = disabled;
        button.onclick = onclick;
      }
      if (temporary) popup.remove();
      resolve(confirmed);
    }, { once: true });
    popup.showModal();
  });
}


export function confirmUnsavedChanges(options: {
  kind: "shader" | "demo";
  save?: () => Promise<boolean>;
  saveError: () => string | null;
  onDiscard?: () => void;
  unsavableMessage?: string;
  message?: string;
}): Promise<boolean> {
  const dialog = document.querySelector<HTMLDialogElement>("#unsaved-changes-popup")!;
  if (dialog.open) return Promise.resolve(false);
  const keep = dialog.querySelector<HTMLButtonElement>("#unsaved-changes-keep")!;
  const save = dialog.querySelector<HTMLButtonElement>("#unsaved-changes-save")!;
  const discard = dialog.querySelector<HTMLButtonElement>("#unsaved-changes-discard")!;
  const status = dialog.querySelector<HTMLElement>("#unsaved-changes-status")!;
  const buttons = [keep, save, discard];

  dialog.querySelector("h2")!.textContent = `Unsaved ${options.kind} changes`;
  dialog.querySelector("p")!.textContent = options.message ?? `You have unsaved ${options.kind} changes. If you leave this page, those changes will be lost.`;
  save.hidden = !options.save;
  status.textContent = options.save ? "" : options.unsavableMessage ?? "";
  status.hidden = !status.textContent;
  dialog.returnValue = "";

  return new Promise(resolve => {
    const onCancel = (event: Event) => {
      if (save.disabled) event.preventDefault();
    };
    keep.onclick = () => dialog.close();
    discard.onclick = () => {
      options.onDiscard?.();
      dialog.close("leave");
    };
    save.onclick = async () => {
      for (const button of buttons) button.disabled = true;
      status.hidden = false;
      status.textContent = "Saving?";
      try {
        if (await options.save?.()) {
          dialog.close("leave");
          return;
        }
        status.textContent = options.saveError() || "Save failed. Your changes have not been discarded.";
      } catch (cause) {
        status.textContent = `Save failed: ${cause instanceof Error ? cause.message : String(cause)}`;
      } finally {
        for (const button of buttons) button.disabled = false;
      }
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", () => {
      dialog.removeEventListener("cancel", onCancel);
      for (const button of buttons) button.onclick = null;
      resolve(dialog.returnValue === "leave");
    }, { once: true });
    dialog.showModal();
  });
}
