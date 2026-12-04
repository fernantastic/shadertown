import * as Online from "../online";
import { openExportPopup } from "./exportPopup";
import { confirmPopup } from "./popup";
import { createPublicLinkControls } from "./publicLinkControls";
import { createSelectionRow, selectionRange } from "./selectionTable";

const fields = { category: "Category", className: "Class", visibility: "Show in", editableBy: "Editable by" } as const;
type Field = keyof typeof fields;
type Changes = Partial<Pick<Online.SketchSummary, Field>>;
type ManageRecord = Online.SketchSummary | Online.DemoRecord;
type Row = {
  record: ManageRecord;
  changes: Changes;
  element: HTMLTableRowElement;
  toggle: HTMLInputElement;
  controls: Map<Field, HTMLSelectElement>;
};

export function createBrowseManage(
  records: ManageRecord[],
  kind: "sketch" | "demo",
  categories: Online.CategoryRecord[],
  classes: string[],
  user: Online.OnlineUser,
  onStateChange: () => void,
) {
  const isDemo = kind === "demo";
  const plural = isDemo ? "demos" : "sketches";
  const table = document.createElement("table");
  table.className = "export-table";
  const header = table.createTHead().insertRow();
  const selectAll = document.createElement("input");
  selectAll.type = "checkbox";
  selectAll.setAttribute("aria-label", `Select all ${plural}`);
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
  const classOptions = [["", "No class"], ...classes.map(name => [name, name])];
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
    for (const [field, control] of row.controls) control.value = row.changes[field] ?? row.record[field];
  }

  function stage(id: string, field: Field, value: string) {
    const affected = targets(id);
    if (affected.some(row => {
      if (row.record[field] === value) return false;
      const control = row.controls.get(field)!;
      return control.disabled || !Array.from(control.options).some(option => !option.disabled && option.value === value);
    })) {
      status.textContent = `${fields[field]} can't be changed to this value for every selected ${kind}.`;
      syncFields(rows.get(id)!);
      return;
    }
    for (const row of affected) {
      if (row.record[field] === value) delete row.changes[field];
      else Object.assign(row.changes, { [field]: value });
      syncFields(row);
    }
    status.textContent = "";
    onStateChange();
  }

  async function run(action: () => Promise<void>) {
    if (busy) return;
    busy = true;
    table.inert = true;
    onStateChange();
    try {
      await action();
    } finally {
      busy = false;
      table.inert = false;
      onStateChange();
    }
  }

  function reportFailures(failures: string[]) {
    status.textContent = failures.join(" · ");
  }

  for (const record of records) {
    const id = record.id;
    const { row: element, selected: toggle } = createSelectionRow(body, record.title, record, false, false);
    element.insertCell(1).textContent = isDemo ? "Demo" : "Sketch";
    element.tabIndex = -1;
    const name = document.createElement("a");
    name.href = `/${kind}/${encodeURIComponent(record.shortId ?? id)}`;
    name.textContent = record.title;
    element.insertCell().append(name);
    const row: Row = { record, changes: {}, element, toggle, controls: new Map() };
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
    const visibilityOptions = [["private", isDemo ? "My Demos" : "My Shaders"]];
    const classSection = user.studio ? record.sectionId ?? user.sectionId : user.role === "admin" ? record.sectionId : user.sectionId;
    if (user.role !== "visitor" && (classSection || user.studio && user.role === "admin")) {
      visibilityOptions.push(["class", "Class Showcase"]);
    }
    if (user.role === "admin") visibilityOptions.push(["professor", isDemo ? "Teacher's Demos" : "Teacher's Shaders"]);
    const editableOptions = [["only_me", "Only me"]];
    if ((!isDemo || !user.studio) && (user.role !== "visitor" || record.editableBy === "everyone")) editableOptions.push(["everyone", "Anyone"]);
    const options = { category: categoryOptions, className: classOptions, visibility: visibilityOptions, editableBy: editableOptions };
    for (const field of Object.keys(fields) as Field[]) {
      const control = document.createElement("select");
      control.setAttribute("aria-label", `${fields[field]} for ${record.title}`);
      for (const [value, label] of options[field]) control.add(new Option(label, value));
      if (!options[field].some(([value]) => value === record[field])) {
        const current = new Option(record[field], record[field]);
        current.disabled = true;
        control.add(current);
      }
      const permissionField = field === "visibility" || field === "editableBy";
      control.disabled = !record.manageable || field === "className" && user.role !== "admin" ||
        field === "editableBy" && isDemo && !!user.studio ||
        permissionField && (("purpose" in record && record.purpose === "party") || user.role === "visitor" && record.visibility !== "private");
      control.onchange = () => stage(id, field, control.value);
      row.controls.set(field, control);
      element.insertCell().append(control);
    }
    syncFields(row);
    const linkCell = element.insertCell();
    if (record.manageable) linkCell.append(createPublicLinkControls(record, {
      create: async () => {
        record.publicLink = await Online.createPublicLink(id, kind);
        record.hasPublicLink = true;
        return record.publicLink;
      },
    }, confirmPopup, { kiosk: isDemo, createLabel: "Create", copyLabel: "Copy", copiedLabel: "Copied" }));
    const exportButton = document.createElement("button");
    exportButton.type = "button";
    exportButton.textContent = "Export";
    exportButton.onclick = () => {
      const items = targets(id).map(row => row.record);
      openExportPopup({
        sketches: items.filter(item => "savedRevisionId" in item),
        demos: items.filter(item => "items" in item),
        startImmediately: true,
      });
    };
    element.insertCell().append(exportButton);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.disabled = !record.manageable;
    remove.onclick = () => void run(async () => {
      const affected = targets(id);
      if (affected.some(row => !row.record.manageable)) {
        status.textContent = `Some selected ${plural} can't be deleted.`;
        return;
      }
      if (!await confirmPopup(`Delete ${plural}?`, `Are you sure you want to delete ${affected.length} ${affected.length === 1 ? kind : plural}?`, "Delete")) return;
      const failures: string[] = [];
      for (const target of affected) {
        try {
          await (isDemo ? Online.deleteDemo(target.record.id) : Online.deleteSketch(target.record.id));
          rows.delete(target.record.id);
          selected.delete(target.record.id);
          target.element.remove();
        } catch (cause) {
          failures.push(`${target.record.title}: ${cause instanceof Error ? cause.message : String(cause)}`);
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
  return {
    element: table,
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
      if (!await confirmPopup("Save changes?", `Are you sure you want to update ${affected.length} ${affected.length === 1 ? kind : plural}?`, "Save changes", changedFields.map(field => fields[field]))) return;
      const failures: string[] = [];
      for (const row of affected) {
        try {
          const record = row.record;
          const updated = "items" in record
            ? await Online.updateDemo(record.id, row.changes, record.editVersion ?? 0)
            : await Online.updateSketch(record.id, row.changes);
          if ("items" in record && "items" in updated) {
            record.editVersion = updated.editVersion;
            record.revisionId = updated.revisionId;
          }
          row.record.className = updated.className;
          row.record.category = updated.category;
          row.record.visibility = updated.visibility;
          row.record.editableBy = updated.editableBy;
          row.changes = {};
          syncFields(row);
        } catch (cause) {
          failures.push(`${row.record.title}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      reportFailures(failures);
    }),
  };
}
