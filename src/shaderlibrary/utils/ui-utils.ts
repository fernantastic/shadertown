// tweakpane import removed - legacy support deleted
type FolderApi = any;
type TabPageApi = any;
type ButtonApi = any;

/**
 * Arranges the given buttons inline in a single row within the folder.
 * The buttons' tp-row elements are moved into a flex container so they
 * appear side by side instead of stacked vertically.
 */
export function inlineButtons(
  _folder: FolderApi | TabPageApi,
  buttons: ButtonApi[],
): void {
  if (buttons.length < 2) return;

  const rows = buttons.map((b) => b.element);

  // Create a flex container that will hold the button rows
  const container = document.createElement("div");
  container.style.display = "flex";
  container.style.gap = "1px";
  container.style.padding = "1px";

  // Find the parent element (the rack inside the folder's shadow DOM)
  const firstRow = rows[0];
  const parent = firstRow.parentElement;
  if (!parent) return;

  // Insert the empty container in place of the first row, then move all
  // rows into it. Doing insertBefore first avoids the issue where
  // nextSibling (another row) has already been moved out of parent.
  parent.insertBefore(container, firstRow);

  // Move the rows into the container (this removes them from the rack)
  for (const row of rows) {
    container.appendChild(row);
  }

  // Make each tp-row share space equally inside the flex container
  for (const row of rows) {
    row.style.flex = "1";
    row.style.minWidth = "0";
  }
}
