import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";

export function createSelectionRow(
  body: HTMLTableSectionElement,
  title: string,
  thumbnail: { thumbnailUrl?: string | null } | null,
  checked = false,
  selectOnRowClick = true,
): { row: HTMLTableRowElement; selected: HTMLInputElement } {
  const row = body.insertRow();
  row.className = "export-sketch-row";
  const selected = document.createElement("input");
  selected.type = "checkbox";
  selected.checked = checked;
  selected.setAttribute("aria-label", `Select ${title}`);
  row.insertCell().append(selected);
  row.addEventListener("click", event => {
    if (selectOnRowClick && !selected.disabled && event.target instanceof Element && !event.target.closest("input, button, select, a")) {
      selected.click();
    }
  });
  const media = row.insertCell();
  if (thumbnail) {
    const image = document.createElement("img");
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => { image.src = defaultThumbnailUrl; }, { once: true });
    image.src = thumbnail.thumbnailUrl || defaultThumbnailUrl;
    media.append(image);
  }
  return { row, selected };
}

export function selectionRange(keys: readonly string[], key: string, anchor?: string): string[] {
  const start = anchor === undefined ? -1 : keys.indexOf(anchor);
  const end = keys.indexOf(key);
  return start < 0 || end < 0 ? [key] : keys.slice(Math.min(start, end), Math.max(start, end) + 1);
}
