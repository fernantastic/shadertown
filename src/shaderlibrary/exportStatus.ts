export function showExportResult(status: HTMLElement, warnings: string[]): void {
  status.textContent = "ZIP file ready";
  if (!warnings.length) return;
  const list = document.createElement("ul");
  for (const warning of warnings) {
    const item = document.createElement("li");
    item.textContent = warning;
    list.appendChild(item);
  }
  status.appendChild(list);
}
