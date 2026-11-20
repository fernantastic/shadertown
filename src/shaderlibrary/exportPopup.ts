import { createSketchExporter, encodeExportPath, galleryExportHtml, packageSketchThumbnail, sketchExportHtml } from "../exportHtml";
import { ExportCancelled } from "../exportMedia";
import * as Online from "../online";
import { makeZip } from "../zip";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import { guardExportNavigation } from "./exportNavigation";
import { closePopupOnBackdrop } from "./popup";

type ExportPack = Pick<Online.SketchPackage, "shader" | "ownerName"> & {
  tweaks: unknown;
  note?: string;
  aspect?: number | null;
  thumbnailUrl?: string | null;
};

interface ExportSketch {
  id: string;
  title: string;
  thumbnailUrl?: string | null;
  load?(signal: AbortSignal): Promise<ExportPack>;
}

function errorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.length > 500 ? `${message.slice(0, 500)}…` : message;
}

function yieldToPage(): Promise<void> {
  return new Promise(resolve => window.setTimeout(resolve, 0));
}

const rowStatus = {
  ready: { label: "Ready", icon: "" },
  exporting: { label: "Exporting", icon: "" },
  done: { label: "Done", icon: "symbol check tick checkmark punctuation correct grade" },
  warning: { label: "Exported with errors", icon: "symbol bang exclamation point punctuation" },
  failed: { label: "Failed", icon: "symbol cross delete remove multiply" },
};

function createSketchRow(sketch: ExportSketch, body: HTMLTableSectionElement) {
  const row = body.insertRow();
  row.className = "export-sketch-row";
  const selected = document.createElement("input");
  selected.type = "checkbox";
  selected.checked = true;
  selected.setAttribute("aria-label", `Select ${sketch.title}`);
  row.insertCell().append(selected);
  row.addEventListener("click", event => {
    if (event.target !== selected && !selected.disabled) selected.click();
  });
  const image = document.createElement("img");
  image.alt = "";
  image.loading = "lazy";
  image.addEventListener("error", () => { image.src = defaultThumbnailUrl; }, { once: true });
  image.src = sketch.thumbnailUrl || defaultThumbnailUrl;
  row.insertCell().append(image);
  row.insertCell().textContent = sketch.title;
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
  detailCell.colSpan = 4;
  const messages = document.createElement("ul");
  detailCell.append(messages);
  const setStatus = (state: keyof typeof rowStatus) => {
    status.dataset.state = state;
    const next = rowStatus[state];
    icon.hidden = !next.icon;
    icon.dataset.icon = next.icon;
    label.textContent = next.label;
  };
  const reset = () => {
    setStatus("ready");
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
    markExported() {
      setStatus(messages.childElementCount ? "warning" : "done");
    },
    showDetail(message: string, severity: "warning" | "error") {
      const item = document.createElement("li");
      item.textContent = message;
      messages.append(item);
      if (detail.dataset.severity !== "error") detail.dataset.severity = severity;
      detail.hidden = false;
    },
  };
}

function setupExportPopup(dialog: HTMLDialogElement): (single?: ExportSketch) => void {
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
  let reloadWhenIdle = false;

  const syncSelection = () => {
    const count = rows.filter(row => row.selected.checked).length;
    selectAll.checked = count > 0 && count === rows.length;
    selectAll.indeterminate = count > 0 && count < rows.length;
    selectAll.disabled = Boolean(active || loading) || !rows.length;
    initiate.disabled = Boolean(active || loading) || !count;
    for (const row of rows) row.selected.disabled = Boolean(active);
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
    let failed = false;
    try {
      const archive: Record<string, string | Uint8Array> = {};
      const addSketch = createSketchExporter(archive, warning => currentRow?.showDetail(warning, "warning"), signal);
      const gallery: Array<{ title: string; folder: string; thumbnail: boolean }> = [];
      progress.max = selected.length;
      progress.value = 0;
      for (const [index, row] of selected.entries()) {
        signal.throwIfAborted();
        currentRow = row;
        const { sketch } = row;
        row.setStatus("exporting");
        status.textContent = `Processing shader ${index + 1} of ${selected.length}…`;
        const folder = `shaders/${sketch.title.replace(/[^a-z0-9._-]+/gi, "-") || "sketch"}-${sketch.id}`;
        let exported: (typeof gallery)[number] | undefined;
        let thumbnailUrl = sketch.thumbnailUrl;
        try {
          const pack: ExportPack = sketch.load ? await sketch.load(signal) : await Online.loadSketch(sketch.id, undefined, { signal });
          await addSketch(sketch.title, pack.shader, pack.tweaks, folder, pack.aspect, pack.ownerName, pack.note);
          thumbnailUrl = pack.thumbnailUrl ?? thumbnailUrl;
          exported = { title: sketch.title, folder, thumbnail: false };
          gallery.push(exported);
        } catch (cause) {
          if (signal.aborted || cause instanceof ExportCancelled) throw cause;
          for (const path of Object.keys(archive)) {
            if (path.startsWith(`${folder}/`)) delete archive[path];
          }
          row.setStatus("failed");
          row.showDetail(errorMessage(cause), "error");
        }
        if (exported) {
          try {
            exported.thumbnail = await packageSketchThumbnail(archive, thumbnailUrl, folder, signal);
          } catch (cause) {
            signal.throwIfAborted();
            row.showDetail(errorMessage(cause), "warning");
          }
          prepared.push(row);
          row.markExported();
        }
        currentRow = undefined;
        progress.value = index + 1;
      }
      signal.throwIfAborted();
      if (!gallery.length) {
        failed = true;
        status.textContent = "No shaders could be exported.";
        return;
      }
      status.textContent = `Creating ZIP file for ${gallery.length} of ${selected.length} shaders…`;
      progress.removeAttribute("value");
      await yieldToPage();
      signal.throwIfAborted();
      const first = gallery[0];
      archive["index.html"] = single
        ? sketchExportHtml(first.title, `${encodeExportPath(first.folder)}/shader.frag`)
        : galleryExportHtml(gallery);
      const zip = makeZip(archive);
      await yieldToPage();
      signal.throwIfAborted();
      const url = URL.createObjectURL(zip);
      const link = document.createElement("a");
      link.href = url;
      link.download = single ? `${single.title.replace(/[^a-z0-9._-]+/gi, "-") || "sketch"}.zip` : "my-shaders.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = `ZIP file ready. Exported ${gallery.length} of ${selected.length} shaders.`;
    } catch (cause) {
      for (const row of prepared) row.reset();
      if (signal.aborted || cause instanceof ExportCancelled) {
        currentRow?.reset();
        status.textContent = "Export canceled.";
      } else {
        failed = true;
        status.textContent = "Export failed.";
        error.textContent = errorMessage(cause);
        error.hidden = false;
      }
    } finally {
      window.removeEventListener("pagehide", cancelOnLeave);
      releaseNavigationGuard();
      progress.hidden = true;
      active = undefined;
      syncSelection();
      const reload = reloadWhenIdle;
      reloadWhenIdle = false;
      if (reload && dialog.open) loadRows();
      else if (single && failed && !dialog.open) dialog.showModal();
    }
  };
  initiate.onclick = runExport;
  const loadRows = (target?: ExportSketch) => {
    if (active) {
      if (!target) reloadWhenIdle = true;
      return;
    }
    loading?.abort();
    single = target;
    body.replaceChildren();
    error.hidden = true;
    if (target) {
      loading = undefined;
      rows = [createSketchRow(target, body)];
      void runExport();
      return;
    }
    const controller = new AbortController();
    loading = controller;
    rows = [];
    status.hidden = false;
    status.textContent = "Loading shader list…";
    syncSelection();
    void Online.listSketches("my", { signal: controller.signal }).then(sketches => {
      controller.signal.throwIfAborted();
      rows = sketches.map(sketch => createSketchRow(sketch, body));
      status.textContent = sketches.length ? "" : "No shaders to export.";
      status.hidden = Boolean(sketches.length);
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
let loadSketchRows: ((single?: ExportSketch) => void) | undefined;

export function openExportPopup({ single }: { single?: ExportSketch } = {}): void {
  const dialog = document.querySelector<HTMLDialogElement>("#export-popup")!;
  if (initializedDialog !== dialog) {
    loadSketchRows = setupExportPopup(dialog);
    initializedDialog = dialog;
  }
  if (dialog.open) return;
  if (!single) dialog.showModal();
  loadSketchRows?.(single);
}
