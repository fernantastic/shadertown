import { createSketchExporter, encodeExportPath, galleryExportHtml, packageSketchThumbnail, sketchExportHtml } from "../exportHtml";
import { ExportCancelled } from "../exportMedia";
import { exportItemName } from "../exportFilename";
import { demoExportHtml, packageDemo } from "../exportDemo";
import * as Online from "../online";
import { ExportMemoryLimit, ZipArchive } from "../zip";
import { createSelectionRow } from "./selectionTable";
import { guardExportNavigation } from "./exportNavigation";
import { closePopupOnBackdrop } from "./popup";

type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FileSystemFileHandle>;

async function openZipDestination(filename: string): Promise<FileSystemWritableFileStream | undefined> {
  const picker = (window as Window & { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  if (!picker || navigator.userActivation?.isActive === false) return;
  let file: FileSystemFileHandle;
  try {
    file = await picker.call(window, { suggestedName: filename, types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }] });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw new ExportCancelled();
    if (cause instanceof DOMException && cause.name === "SecurityError") return;
    throw cause;
  }
  return file.createWritable();
}

type ExportPack = Pick<Online.SketchPackage, "shader" | "ownerName" | "includes"> & {
  tweaks: unknown;
  note?: string;
  aspect?: number | null;
  thumbnailUrl?: string | null;
};

interface ExportSketch {
  id: string;
  title: string;
  thumbnailUrl?: string | null;
  type?: "demo";
  load?(signal: AbortSignal): Promise<ExportPack>;
  loadDemo?(signal: AbortSignal): Promise<Online.DemoRecord>;
}

function exportFolder(sketch: ExportSketch): string {
  return `${sketch.type === "demo" ? "demos" : "shaders"}/${exportItemName(sketch.title, sketch.id)}`;
}

async function packageExportItem(
  zip: ZipArchive,
  sketch: ExportSketch,
  folder: string,
  addSketch: ReturnType<typeof createSketchExporter>,
  signal: AbortSignal,
  version: string,
  onError: (context: string, cause: unknown) => void,
  onWarning: (context: string, cause: unknown) => void,
  progress?: (downloading: boolean) => void,
) {
  if (sketch.type === "demo") {
    const demo = sketch.loadDemo ? await sketch.loadDemo(signal) : await Online.loadDemo(sketch.id, null, null, { signal });
    const styles = await packageDemo(zip, demo, folder, addSketch, signal, onError, onWarning, version, progress);
    return { thumbnailUrl: demo.thumbnailUrl || sketch.thumbnailUrl, styles };
  }
  const pack: ExportPack = sketch.load ? await sketch.load(signal) : await Online.loadSketch(sketch.id, undefined, { signal });
  await addSketch(sketch.title, pack.shader, pack.tweaks, folder, pack.aspect, pack.ownerName, pack.note, undefined, pack.includes);
  return { thumbnailUrl: pack.thumbnailUrl ?? sketch.thumbnailUrl };
}

function errorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

function yieldToPage(): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, 0));
}

const rowStatus = {
  ready: { label: "", icon: "" },
  exporting: { label: "Exporting", icon: "" },
  downloading: { label: "Downloading assets…", icon: "" },
  done: { label: "Done", icon: "symbol check tick checkmark punctuation correct grade" },
  warning: { label: "Exported with errors", icon: "symbol bang exclamation point punctuation" },
  failed: { label: "Failed", icon: "symbol cross delete remove multiply" },
};

function createSketchRow(sketch: ExportSketch, body: HTMLTableSectionElement) {
  const { row, selected } = createSelectionRow(body, sketch.title, sketch, true);
  row.insertCell().textContent = sketch.title;
  row.insertCell().textContent = sketch.type === "demo" ? "Demo" : "Sketch";
  const status = row.insertCell();
  status.className = "export-row-status";
  const icon = document.createElement("span");
  icon.className = "icon-label";
  icon.setAttribute("aria-hidden", "true");
  const label = document.createTextNode("");
  status.append(icon, label);
  const detail = body.insertRow();
  detail.className = "export-row-detail";
  const detailCell = detail.insertCell();
  detailCell.colSpan = 5;
  const messages = document.createElement("ul");
  detailCell.append(messages);
  let errorCount = 0;
  const setStatus = (state: keyof typeof rowStatus) => {
    status.dataset.state = state;
    const next = rowStatus[state];
    icon.hidden = !next.icon;
    icon.dataset.icon = next.icon;
    label.textContent = state === "failed" && errorCount
      ? `${next.label} (${errorCount} ${errorCount === 1 ? "error" : "errors"})` : next.label;
  };
  const reset = () => {
    setStatus("ready");
    errorCount = 0;
    messages.replaceChildren();
    detail.hidden = true;
    delete detail.dataset.severity;
  };
  reset();
  return {
    sketch,
    selected,
    setStatus,
    reset,
    get errorCount() { return errorCount; },
    markExported() {
      setStatus(errorCount ? "failed" : messages.childElementCount ? "warning" : "done");
    },
    showDetail(message: string, severity: "warning" | "error") {
      const item = document.createElement("li");
      item.textContent = message;
      messages.append(item);
      if (severity === "error") errorCount++;
      if (detail.dataset.severity !== "error") detail.dataset.severity = severity;
      detail.hidden = false;
    },
  };
}

type ExportSelection = { startImmediately?: boolean; single?: ExportSketch; sketches?: Online.SketchSummary[]; demos?: Online.DemoRecord[] };

function setupExportPopup(dialog: HTMLDialogElement): (selection: ExportSelection) => void {
  const initiate = dialog.querySelector<HTMLButtonElement>("#export-initiate")!;
  const status = dialog.querySelector<HTMLElement>("#export-status")!;
  const progress = dialog.querySelector<HTMLProgressElement>("#export-progress")!;
  const error = dialog.querySelector<HTMLElement>("#export-error")!;
  const body = dialog.querySelector<HTMLTableSectionElement>("#export-shaders")!;
  const selectAll = dialog.querySelector<HTMLInputElement>("#export-select-all")!;
  let rows: ReturnType<typeof createSketchRow>[] = [];
  let loading: AbortController | undefined;
  let active: AbortController | undefined;
  let single: ExportSketch | undefined;
  let startImmediately = false;
  let pendingOpen: ExportSelection | undefined;

  const syncSelection = () => {
    const count = rows.filter(row => row.selected.checked).length;
    selectAll.checked = count > 0 && count === rows.length;
    selectAll.indeterminate = count > 0 && count < rows.length;
    selectAll.disabled = Boolean(active || loading || single || startImmediately) || !rows.length;
    initiate.disabled = Boolean(active || loading) || !count;
    for (const row of rows) row.selected.disabled = Boolean(active || single || startImmediately);
  };
  body.addEventListener("change", syncSelection);
  selectAll.onchange = () => {
    for (const row of rows) row.selected.checked = selectAll.checked;
    syncSelection();
  };
  const close = () => {
    if (active && !active.signal.aborted && !window.confirm("Closing this popup will cancel the export. Continue?")) return;
    active?.abort();
    loading?.abort();
    dialog.close();
  };
  dialog.querySelector<HTMLButtonElement>("#export-close")!.onclick = close;
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    close();
  });
  closePopupOnBackdrop(dialog, close);
  const runExport = async () => {
    const selected = rows.filter(row => row.selected.checked);
    if (active || loading || !selected.length) return;
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const releaseNavigationGuard = guardExportNavigation();
    const cancelOnLeave = () => controller.abort();
    window.addEventListener("pagehide", cancelOnLeave);
    syncSelection();
    progress.hidden = false;
    progress.removeAttribute("value");
    status.hidden = false;
    error.hidden = true;
    for (const row of rows) row.reset();
    let currentRow: (typeof rows)[number] | undefined;
    const prepared: typeof rows = [];
    let destination: FileSystemWritableFileStream | undefined;
    const filename = single ? `${single.title.replace(/[^a-z0-9._-]+/gi, "-") || "sketch"}.zip` : "my-shaders.zip";
    try {
      destination = await openZipDestination(filename);
      signal.throwIfAborted();
      const zip = new ZipArchive(destination, signal);
      const archive = zip.files;
      const version = `?v=${crypto.randomUUID()}`;
      const assetProgress = (downloading: boolean) => currentRow?.setStatus(downloading ? "downloading" : "exporting");
      const addSketch = createSketchExporter(zip, warning => currentRow?.showDetail(warning, "warning"), signal, version, assetProgress);
      const gallery: Parameters<typeof galleryExportHtml>[0] = [];
      let demoStyles: string[] = [];
      progress.max = selected.length;
      progress.value = 0;
      for (const [index, row] of selected.entries()) {
        signal.throwIfAborted();
        currentRow = row;
        const { sketch } = row;
        row.setStatus("exporting");
        status.textContent = `Processing ${index + 1} of ${selected.length}…`;
        const folder = exportFolder(sketch);
        const checkpoint = zip.checkpoint();
        let exported: (typeof gallery)[number] | undefined;
        let thumbnailUrl = sketch.thumbnailUrl;
        try {
          const packaged = await packageExportItem(zip, sketch, folder, addSketch, signal, version,
            (context, cause) => row.showDetail(`${context}: ${errorMessage(cause)}`, "error"),
            (context, cause) => row.showDetail(`${context}: ${errorMessage(cause)}`, "warning"), assetProgress);
          thumbnailUrl = packaged.thumbnailUrl;
          if (packaged.styles) demoStyles = packaged.styles;
          exported = { title: sketch.title, folder, thumbnail: false, type: sketch.type };
          gallery.push(exported);
        } catch (cause) {
          if (signal.aborted || cause instanceof ExportCancelled || cause instanceof ExportMemoryLimit) throw cause;
          await zip.rollback(checkpoint);
          for (const path of Object.keys(archive)) {
            if (path.startsWith(`${folder}/`)) delete archive[path];
          }
          row.showDetail(errorMessage(cause), "error");
          row.setStatus("failed");
        }
        if (exported) {
          try {
            exported.thumbnail = await packageSketchThumbnail(zip, thumbnailUrl, folder, signal, assetProgress);
          } catch (cause) {
            signal.throwIfAborted();
            if (cause instanceof ExportMemoryLimit || cause instanceof ExportCancelled) throw cause;
            row.showDetail(errorMessage(cause), "warning");
          }
          if (!row.errorCount) prepared.push(row);
          row.markExported();
        }
        zip.checkMemory();
        currentRow = undefined;
        progress.value = index + 1;
      }
      signal.throwIfAborted();
      const errors = selected.reduce((count, row) => count + row.errorCount, 0);
      const errorSummary = errors ? ` ${errors} ${errors === 1 ? "error" : "errors"}.` : "";
      if (!gallery.length) {
        status.textContent = `Nothing could be exported.${errorSummary}`;
        return;
      }
      const unit = selected.some(row => row.sketch.type === "demo") ? "items" : "shaders";
      status.textContent = `Creating ZIP file for ${gallery.length} of ${selected.length} ${unit}…`;
      progress.removeAttribute("value");
      await yieldToPage();
      signal.throwIfAborted();
      const first = gallery[0];
      archive["index.html"] = single
        ? first.type === "demo"
          ? demoExportHtml(first.title, `${encodeExportPath(first.folder)}/demo.json`, "", demoStyles, version)
          : sketchExportHtml(first.title, `${encodeExportPath(first.folder)}/shader.frag`, "", version)
        : galleryExportHtml(gallery);
      const blob = await zip.finish();
      destination = undefined;
      if (blob) {
        await yieldToPage();
        signal.throwIfAborted();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      status.textContent = `ZIP file ready. Exported ${gallery.length} of ${selected.length} ${unit}.${errorSummary}`;
    } catch (cause) {
      for (const row of prepared) row.reset();
      if (signal.aborted || cause instanceof ExportCancelled) {
        currentRow?.reset();
        status.textContent = "Export canceled.";
      } else {
        const count = 1 + selected.reduce((total, row) => total + row.errorCount, 0);
        status.textContent = `Export failed. ${count} ${count === 1 ? "error" : "errors"}.`;
        error.textContent = errorMessage(cause);
        error.hidden = false;
      }
    } finally {
      await destination?.abort().catch(() => undefined);
      window.removeEventListener("pagehide", cancelOnLeave);
      releaseNavigationGuard();
      progress.hidden = true;
      active = undefined;
      syncSelection();
      const next = pendingOpen;
      pendingOpen = undefined;
      if (next && dialog.open) loadRows(next);
    }
  };
  initiate.onclick = runExport;
  const loadRows = (selection: ExportSelection) => {
    const { single: target, sketches, demos: spaceDemos } = selection;
    if (active) {
      pendingOpen = selection;
      return;
    }
    loading?.abort();
    single = target;
    startImmediately = selection.startImmediately === true;
    initiate.hidden = Boolean(target || startImmediately);
    body.replaceChildren();
    error.hidden = true;
    if (target) {
      loading = undefined;
      rows = [createSketchRow(target, body)];
      void runExport();
      return;
    }
    if (sketches || spaceDemos) {
      loading = undefined;
      const entries = [
        ...(spaceDemos ?? []).map(demo => ({ ...demo, type: "demo" as const,
          loadDemo: (signal: AbortSignal) => Online.loadDemo(demo.id, null, demo.revisionId, { signal }),
        })),
        ...(sketches ?? []).map(sketch => ({ ...sketch,
          load: (signal: AbortSignal) => Online.loadSketch(sketch.id, sketch.savedRevisionId, { signal }),
        })),
      ];
      rows = entries.map(sketch => {
        const row = createSketchRow(sketch, body);
        row.selected.checked = startImmediately || sketch.owned;
        return row;
      });
      status.textContent = rows.length ? "" : "Nothing to export.";
      status.hidden = Boolean(rows.length);
      syncSelection();
      if (startImmediately) void runExport();
      return;
    }
    const controller = new AbortController();
    loading = controller;
    rows = [];
    status.hidden = false;
    status.textContent = "Loading exports…";
    syncSelection();
    const options = { signal: controller.signal };
    void Promise.allSettled([Online.listDemos(options), Online.listSketches("my", options)]).then(([demos, sketches]) => {
      controller.signal.throwIfAborted();
      const ownedDemos = demos.status === "fulfilled" ? demos.value.filter(demo => demo.owned).map(demo => ({ ...demo, type: "demo" as const })) : [];
      rows = [...ownedDemos, ...(sketches.status === "fulfilled" ? sketches.value : [])].map(sketch => createSketchRow(sketch, body));
      const failures = [
        demos.status === "rejected" ? `Demos: ${errorMessage(demos.reason)}` : "",
        sketches.status === "rejected" ? `Sketches: ${errorMessage(sketches.reason)}` : "",
      ].filter(Boolean);
      if (failures.length) {
        error.textContent = failures.join(" ");
        error.hidden = false;
      }
      status.textContent = rows.length ? "" : "Nothing to export.";
      status.hidden = Boolean(rows.length);
    }).catch(cause => {
      if (controller.signal.aborted) return;
      status.textContent = "Unable to load shaders.";
      error.textContent = errorMessage(cause);
      error.hidden = false;
    }).finally(() => {
      if (loading !== controller) return;
      loading = undefined;
      syncSelection();
    });
  };
  return loadRows;
}

let initializedDialog: HTMLDialogElement | undefined;
let loadSketchRows: ((selection: ExportSelection) => void) | undefined;

export function openExportPopup(selection: ExportSelection = {}): void {
  const dialog = document.querySelector<HTMLDialogElement>("#export-popup")!;
  if (initializedDialog !== dialog) {
    loadSketchRows = setupExportPopup(dialog);
    initializedDialog = dialog;
  }
  if (dialog.open) return;
  dialog.showModal();
  loadSketchRows?.(selection);
}
