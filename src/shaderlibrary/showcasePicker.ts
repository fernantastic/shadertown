import { studioSketchPrefix } from "../studioIds";
import pickerHtml from "../page/showcase-picker.html?raw";
import { showcaseEntryKey, type ShowcaseCatalogItem } from "../showcaseConfig";
import { closePopupOnBackdrop } from "./popup";
import { createSelectionRow } from "./selectionTable";

export function isShowcaseCandidate(item: ShowcaseCatalogItem): boolean {
  return (item.id.startsWith(studioSketchPrefix) ? item.owned || item.visibility !== "private" : item.visibility !== "private") && item.editableBy !== "everyone";
}

export async function openShowcasePicker(loadItems: () => Promise<ShowcaseCatalogItem[]>, addItems: (items: ShowcaseCatalogItem[]) => void): Promise<void> {
  if (document.getElementById("showcase-picker")) return;
  const template = document.createElement("template");
  template.innerHTML = pickerHtml;
  const dialog = template.content.querySelector("dialog")!;
  const filter = dialog.querySelector<HTMLSelectElement>("#showcase-picker-filter")!;
  const kind = dialog.querySelector<HTMLSelectElement>("#showcase-picker-kind")!;
  const sort = dialog.querySelector<HTMLSelectElement>("#showcase-picker-sort")!;
  const selectAll = dialog.querySelector<HTMLInputElement>("#showcase-picker-select-all")!;
  const add = dialog.querySelector<HTMLButtonElement>("#showcase-picker-add")!;
  const body = dialog.querySelector<HTMLTableSectionElement>("#showcase-picker-rows")!;
  let items: ShowcaseCatalogItem[] = [];
  const selected = new Set<string>();
  const visible = new Map<string, HTMLInputElement>();

  function filteredItems(): ShowcaseCatalogItem[] {
    let filtered = items.filter(item => {
      const categoryMatches = filter.value === "all-inclusive"
        || (filter.value === "all" ? isShowcaseCandidate(item) : filter.value === "my" ? item.owned : item.visibility === filter.value);
      return categoryMatches && (kind.value === "all" || item.kind === kind.value);
    });
    if (sort.value === "date") filtered = [...filtered].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (sort.value === "user") filtered = [...filtered].sort((a, b) => a.ownerName.localeCompare(b.ownerName) || a.title.localeCompare(b.title));
    return filtered;
  }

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
    const shownItems = filteredItems();
    for (const item of shownItems) {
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
  kind.onchange = render;
  sort.onchange = render;
  add.onclick = () => {
    addItems(filteredItems().filter(item => selected.has(showcaseEntryKey(item))));
    dialog.close();
  };
  dialog.querySelector<HTMLButtonElement>("#showcase-picker-close")!.onclick = () => dialog.close();
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  closePopupOnBackdrop(dialog);
  render();
  document.body.append(dialog);
  body.setAttribute("aria-busy", "true");
  dialog.showModal();
  try {
    items = await loadItems();
    if (dialog.open) render();
  } catch (cause) {
    if (!dialog.open) return;
    const message = body.insertRow().insertCell();
    message.colSpan = 6;
    message.setAttribute("role", "status");
    message.textContent = cause instanceof Error ? cause.message : String(cause);
    filter.disabled = kind.disabled = sort.disabled = true;
  } finally {
    body.removeAttribute("aria-busy");
  }
}
