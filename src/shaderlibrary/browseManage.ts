import * as Online from "../online";
import { openExportPopup } from "./exportPopup";
import { confirmPopup } from "./popup";
import { createPublicLinkControls } from "./publicLinkControls";
import { createSelectionRow, selectionRange } from "./selectionTable";

const fields = { category: "Category", visibility: "Show in", editableBy: "Editable by" } as const;
type Field = keyof typeof fields;
type Changes = Partial<Pick<Online.SketchSummary, Field>>;
type Row = {
  sketch: Online.SketchSummary;
  changes: Changes;
  element: HTMLTableRowElement;
  toggle: HTMLInputElement;
  controls: Map<Field, HTMLSelectElement>;
};

export function createBrowseManage(
  mount: HTMLElement,
  sketches: Online.SketchSummary[],
  categories: Online.CategoryRecord[],
  user: Online.OnlineUser,
  onStateChange: () => void,
) {
  const table = document.createElement("table");
  table.className = "export-table";
  const header = table.createTHead().insertRow();
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  selectAll.setAttribute("aria-label", "Select all sketches");
  for (const label of [selectAll, "Type", "Thumbnail", "Name", ...Object.values(fields), "Public link", "Export", "Delete"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.append(label);
    header.append(cell);
  }
  const body = table.createTBody();
  const rows = new Map<string, Row>();
  const selected = new Set<string>();
  const categoryOptions = [["", ""], ...categories.map(({ id, name }) => [id, name])];
  const status = document.getElementById("library-status")!;
  let anchor: string | undefined;
  let busy = false;

  function dirtyRows() {
    return [...rows.values()].filter(row => Object.keys(row.changes).length);
  }

  function syncSelection() {
    for (const [id, row] of rows) row.toggle.checked = selected.has(id);
    selectAll.disabled = !rows.size;
    selectAll.checked = rows.size > 0 && selected.size === rows.size;
    selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
  }

  function targets(id: string) {
    return selected.has(id) ? [...selected].map(key => rows.get(key)!) : [rows.get(id)!];
  }

  function syncFields(row: Row) {
    for (const [field, control] of row.controls) control.value = row.changes[field] ?? row.sketch[field];
  }

  function stage(id: string, field: Field, value: string) {
    const affected = targets(id);
    if (affected.some(row => {
      if (row.sketch[field] === value) return false;
      const control = row.controls.get(field)!;
      return control.disabled || !Array.from(control.options).some(option => !option.disabled && option.value === value);
    })) {
      status.textContent = `${fields[field]} can't be changed to this value for every selected sketch.`;
      syncFields(rows.get(id)!);
      return;
    }
    for (const row of affected) {
      if (row.sketch[field] === value) delete row.changes[field];
      else Object.assign(row.changes, { [field]: value });
      syncFields(row);
    }
    status.textContent = "";
    onStateChange();
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    mount.inert = true;
    onStateChange();
    try {
      await action();
    } finally {
      busy = false;
      mount.inert = false;
      onStateChange();
    }
  }

  function reportFailures(failures: string[]) {
    status.textContent = failures.join(" · ");
  }

  for (const sketch of sketches) {
    const id = sketch.id;
    const { row: element, selected: toggle } = createSelectionRow(body, sketch.title, sketch, false, false);
    element.insertCell(1).textContent = "Sketch";
    element.tabIndex = -1;
    const name = document.createElement("a");
    name.href = `/sketch/${encodeURIComponent(sketch.shortId ?? id)}`;
    name.textContent = sketch.title;
    element.insertCell().append(name);
    const row: Row = { sketch, changes: {}, element, toggle, controls: new Map() };
    rows.set(id, row);
    element.onmousedown = event => {
      if (event.shiftKey && event.target instanceof Element && !event.target.closest("input, button, select, a")) event.preventDefault();
    };
    element.onclick = event => {
      if (!(event.target instanceof Element) || event.target.closest("input, button, select, a")) return;
      const additive = event.ctrlKey || event.metaKey;
      if (!additive) selected.clear();
      if (additive && !event.shiftKey && selected.has(id)) {
        selected.delete(id);
      } else {
        for (const key of selectionRange([...rows.keys()], id, event.shiftKey ? anchor : undefined)) selected.add(key);
      }
      if (!event.shiftKey || !anchor || !rows.has(anchor)) anchor = id;
      syncSelection();
      element.focus({ preventScroll: true });
    };
    toggle.onclick = event => {
      for (const key of selectionRange([...rows.keys()], id, event.shiftKey ? anchor : undefined)) {
        if (toggle.checked) selected.add(key);
        else selected.delete(key);
      }
      if (!event.shiftKey || !anchor || !rows.has(anchor)) anchor = id;
      syncSelection();
    };
    const visibilityOptions = [["private", "My Shaders"]];
    const classSection = user.studio ? sketch.sectionId ?? user.sectionId : user.role === "admin" ? sketch.sectionId : user.sectionId;
    if (user.role !== "visitor" && (classSection || user.studio && user.role === "admin")) {
      visibilityOptions.push(["class", "Class Showcase"]);
    }
    if (user.role === "admin") visibilityOptions.push(["professor", "Teacher's Shaders"]);
    const editableOptions = [["only_me", "Only me"]];
    if (user.role !== "visitor" || sketch.editableBy === "everyone") editableOptions.push(["everyone", "Anyone"]);
    const options = { category: categoryOptions, visibility: visibilityOptions, editableBy: editableOptions };
    for (const field of Object.keys(fields) as Field[]) {
      const control = document.createElement("select");
      control.setAttribute("aria-label", `${fields[field]} for ${sketch.title}`);
      for (const [value, label] of options[field]) control.add(new Option(label, value));
      if (!options[field].some(([value]) => value === sketch[field])) {
        const current = new Option(sketch[field], sketch[field]);
        current.disabled = true;
        control.add(current);
      }
      control.disabled = !sketch.manageable || field !== "category" &&
        (sketch.purpose === "party" || user.role === "visitor" && sketch.visibility !== "private");
      control.onchange = () => stage(id, field, control.value);
      row.controls.set(field, control);
      element.insertCell().append(control);
    }
    syncFields(row);
    const linkCell = element.insertCell();
    if (sketch.manageable) linkCell.append(createPublicLinkControls(sketch, {
      create: async () => {
        sketch.publicLink = await Online.createPublicLink(id, "sketch");
        sketch.hasPublicLink = true;
        return sketch.publicLink;
      },
    }, confirmPopup, { createLabel: "Create", copyLabel: "Copy", copiedLabel: "Copied" }));
    const exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.textContent = "Export";
    exportButton.onclick = () => openExportPopup({ sketches: targets(id).map(row => row.sketch), startImmediately: true });
    element.insertCell().append(exportButton);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.disabled = !sketch.manageable;
    remove.onclick = () => void run(async () => {
      const affected = targets(id);
      if (affected.some(row => !row.sketch.manageable)) {
        status.textContent = "Some selected sketches can't be deleted.";
        return;
      }
      if (!await confirmPopup("Delete sketches?", `Are you sure you want to delete ${affected.length} ${affected.length === 1 ? "sketch" : "sketches"}?`, "Delete")) return;
      const failures: string[] = [];
      for (const target of affected) {
        try {
          await Online.deleteSketch(target.sketch.id);
          rows.delete(target.sketch.id);
          selected.delete(target.sketch.id);
          target.element.remove();
        } catch (cause) {
          failures.push(`${target.sketch.title}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      syncSelection();
      reportFailures(failures);
    });
    element.insertCell().append(remove);
  }

  selectAll.onchange = () => {
    selected.clear();
    if (selectAll.checked) for (const id of rows.keys()) selected.add(id);
    anchor = undefined;
    syncSelection();
  };
  syncSelection();
  mount.replaceChildren(table);
  return {
    get dirty() { return dirtyRows().length > 0; },
    get busy() { return busy; },
    reset() {
      for (const row of dirtyRows()) {
        row.changes = {};
        syncFields(row);
      }
      status.textContent = "";
      onStateChange();
    },
    save: () => run(async () => {
      const affected = dirtyRows();
      if (!affected.length) return;
      const changedFields = (Object.keys(fields) as Field[]).filter(field => affected.some(row => field in row.changes));
      if (!await confirmPopup("Save changes?", `Are you sure you want to update ${affected.length} ${affected.length === 1 ? "sketch" : "sketches"}?`, "Save changes", changedFields.map(field => fields[field]))) return;
      const failures: string[] = [];
      for (const row of affected) {
        try {
          const updated = await Online.updateSketch(row.sketch.id, row.changes);
          row.sketch.category = updated.category;
          row.sketch.visibility = updated.visibility;
          row.sketch.editableBy = updated.editableBy;
          row.changes = {};
          syncFields(row);
        } catch (cause) {
          failures.push(`${row.sketch.title}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      reportFailures(failures);
    }),
  };
}
