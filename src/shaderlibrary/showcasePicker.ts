import pickerHtml from "../page/showcase-picker.html?raw";
import { showcaseEntryKey, type ShowcaseCatalogItem } from "../showcaseConfig";
import { closePopupOnBackdrop } from "./popup";
import { createSelectionRow } from "./selectionTable";

export function isShowcaseCandidate(item: ShowcaseCatalogItem): boolean {
  return item.visibility !== "private" && item.editableBy !== "everyone";
}

export function openShowcasePicker(items: ShowcaseCatalogItem[], addItems: (items: ShowcaseCatalogItem[]) => void): void {
  if (document.getElementById("showcase-picker")) return;
  const template = document.createElement("template");
  template.innerHTML = pickerHtml;
  const dialog = template.content.querySelector("dialog")!;
  const filter = dialog.querySelector<HTMLSelectElement>("#showcase-picker-filter")!;
  const selectAll = dialog.querySelector<HTMLInputElement>("#showcase-picker-select-all")!;
  const add = dialog.querySelector<HTMLButtonElement>("#showcase-picker-add")!;
  const body = dialog.querySelector<HTMLTableSectionElement>("#showcase-picker-rows")!;
  const selected = new Set<string>();
  const visible = new Map<string, HTMLInputElement>();

  function sync() {
    const count = [...visible.keys()].filter(key => selected.has(key)).length;
    selectAll.checked = count > 0 && count === visible.size;
    selectAll.indeterminate = count > 0 && count < visible.size;
    selectAll.disabled = !visible.size;
    add.disabled = !selected.size;
  }

  function render() {
    body.replaceChildren();
    visible.clear();
    const category = filter.value;
    for (const item of items) {
      if (category !== "all" && (category === "my" ? !item.owned : item.visibility !== category)) continue;
      const key = showcaseEntryKey(item);
      const { row, selected: toggle } = createSelectionRow(body, item.title, item, selected.has(key));
      row.insertCell().textContent = item.title;
      row.insertCell().textContent = item.ownerName;
      row.insertCell().textContent = item.kind === "demo" ? "Demo" : "Sketch";
      row.insertCell().textContent = item.category;
      visible.set(key, toggle);
      toggle.onchange = () => {
        if (toggle.checked) selected.add(key);
        else selected.delete(key);
        sync();
      };
    }
    sync();
  }

  selectAll.onchange = () => {
    for (const [key, toggle] of visible) {
      toggle.checked = selectAll.checked;
      if (toggle.checked) selected.add(key);
      else selected.delete(key);
    }
    sync();
  };
  filter.onchange = render;
  add.onclick = () => {
    addItems(items.filter(item => selected.has(showcaseEntryKey(item))));
    dialog.close();
  };
  dialog.querySelector<HTMLButtonElement>("#showcase-picker-close")!.onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  closePopupOnBackdrop(dialog);
  render();
  document.body.append(dialog);
  dialog.showModal();
}
