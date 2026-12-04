import site from "../../site.config.json" with { type: "json" };
import features from "../../public/features.json";
import editorHtml from "../page/showcase-editor.html?raw";
import * as Online from "../online";
import { sharePath } from "../publicLinks";
import { interleaveShowcaseItemsBySection, showcaseEntryKey, showcaseQualityOptions, shuffleShowcaseItems, type ShowcaseAspect, type ShowcaseCatalogItem, type ShowcaseQueueEntry } from "../showcaseConfig";
import { randomUUID } from "../uuid";
import { closePopupOnBackdrop, confirmPopup } from "./popup";
import { createPublicLinkControls } from "./publicLinkControls";
import { openShowcasePicker } from "./showcasePicker";
import { enableShowcaseQueueDrag } from "./showcaseQueueDrag";
import { createSelectionRow } from "./selectionTable";
import { visualAspectOptions } from "./visualSettings";
import { checkVideoExportStorage, uploadVideoExport } from "./capture/videoUpload";
import { canEncode, DEFAULT_SETTINGS, downloadBlob, type CaptureSettings } from "./capture/capture";

export async function initShowcaseEditor(): Promise<void> {
  document.title = `Configure Showcase - ${document.title}`;
  const template = document.createElement("template");
  template.innerHTML = editorHtml;
  const dialog = template.content.querySelector("dialog")!;
  const previewDialog = template.content.querySelector<HTMLDialogElement>("#showcase-queue-preview")!;
  const exportDialog = template.content.querySelector<HTMLDialogElement>("#showcase-export-all-dialog")!;
  const form = dialog.querySelector<HTMLFormElement>("#showcase-editor-form")!;
  const fields = dialog.querySelector<HTMLFieldSetElement>("#showcase-editor-fields")!;
  const status = dialog.querySelector<HTMLElement>("#showcase-editor-status")!;
  const save = dialog.querySelector<HTMLButtonElement>("#showcase-editor-save")!;
  let dirty = false;
  let saving = false;

  const showStatus = (message: string) => {
    status.textContent = message;
    status.hidden = !message;
  };
  const changed = () => {
    dirty = true;
    save.disabled = false;
    showStatus("");
  };
  const close = async () => {
    if (saving) return;
    if (dirty && !await confirmPopup("Discard showcase changes?", "Your unsaved changes will be lost.", "Discard changes")) return;
    dialog.close();
  };

  dialog.querySelector<HTMLButtonElement>("#showcase-editor-close")!.onclick = () => void close();
  dialog.addEventListener("cancel", event => {
    event.preventDefault();
    void close();
  });
  const confirmNavigation = (event: BeforeUnloadEvent) => {
    if (dirty || saving) {
      event.preventDefault();
      event.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", confirmNavigation);
  dialog.addEventListener("close", () => {
    window.removeEventListener("beforeunload", confirmNavigation);
    const previous = document.referrer ? new URL(document.referrer) : null;
    if (previous?.origin === location.origin && previous.pathname !== "/login" &&
        !/^\/showcase\/edit\/?$/.test(previous.pathname) && history.length > 1) {
      history.back();
    } else {
      location.replace("/browse");
    }
  }, { once: true });
  closePopupOnBackdrop(dialog, () => void close());
  closePopupOnBackdrop(previewDialog);
  closePopupOnBackdrop(exportDialog, () => { if (!exportingAll) exportDialog.close(); });
  previewDialog.querySelector<HTMLButtonElement>("#showcase-queue-preview-close")!.onclick = () => previewDialog.close();
  const exportAllButton = dialog.querySelector<HTMLButtonElement>("#showcase-export-all-demo-videos")!;
  const exportTitle = exportDialog.querySelector<HTMLElement>("#showcase-export-all-title")!;
  const exportProgress = exportDialog.querySelector<HTMLProgressElement>("#showcase-export-all-progress")!;
  const exportStatus = exportDialog.querySelector<HTMLOutputElement>("#showcase-export-all-status")!;
  const exportStart = exportDialog.querySelector<HTMLButtonElement>("#showcase-export-all-start")!;
  const exportUpload = exportDialog.querySelector<HTMLButtonElement>("#showcase-export-all-upload")!;
  const exportCancel = exportDialog.querySelector<HTMLButtonElement>("#showcase-export-all-cancel")!;
  const exportClose = exportDialog.querySelector<HTMLButtonElement>("#showcase-export-all-close")!;
  let exportingAll = false;
  let cancelExport: (() => void) | null = null;
  let exportDemo: ShowcaseCatalogItem | null = null;
  const allVideosTitle = exportTitle.textContent;
  const openVideoExport = (demo: ShowcaseCatalogItem | null) => {
    exportDemo = demo;
    exportTitle.textContent = demo ? `Export All Videos for ${demo.title}` : allVideosTitle;
    exportProgress.value = 0;
    exportProgress.max = 1;
    exportStatus.textContent = "";
    exportStart.disabled = false;
    exportStart.hidden = false;
    exportDialog.showModal();
  };
  type ExportDemo = { videoUrl?: string | null; id: string; shortId: string; title: string; hasVideo: number };
  type ExportJob = ExportDemo & { version: number; published: number | null; paused: number; running: number; encoding: number; ready: number; error: string | null };
  let refreshVideoTicks = (_demos: ExportDemo[]) => {};
  if (features.useLegacyVideoExportAndPlay) {
    exportAllButton.onclick = () => openVideoExport(null);
  } else {
    exportAllButton.textContent = "Video export queue";
    exportDialog.classList.add("showcase-video-queue-popup");
    const actions = document.createElement("div");
    actions.className = "popup-settings-actions";
    const runnerStatus = document.createElement("output");
    runnerStatus.setAttribute("role", "status");
    const makeTable = (title: string, columns: string[], headerActions?: HTMLElement) => {
      const section = document.createElement("section");
      const heading = document.createElement("h3");
      heading.textContent = title;
      const scroll = document.createElement("div");
      scroll.className = "export-table-scroll";
      const table = document.createElement("table");
      table.className = "export-table";
      table.setAttribute("aria-label", title);
      const header = table.createTHead().insertRow();
      for (const column of columns) {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = column;
        header.append(cell);
      }
      scroll.append(table);
      if (headerActions) {
        const header = document.createElement("div");
        header.className = "revision-header";
        header.append(heading, headerActions);
        section.append(header, scroll);
      } else {
        section.append(heading, scroll);
      }
      exportDialog.insertBefore(section, exportProgress);
      return table.createTBody();
    };
    exportDialog.insertBefore(runnerStatus, exportProgress);
    exportDialog.insertBefore(actions, exportProgress);
    const queueTable = makeTable("Queue", ["Demo", "Revision", "Published", "Status", "Video", "Actions"]);
    const demoActions = document.createElement("div");
    const demoTable = makeTable("Demos", ["", "Demo", "Video"], demoActions);
    const selectedDemos = new Set<string>();
    let eligibleDemos: ExportDemo[] = [];
    let reexporting = false;
    const selectAllDemos = document.createElement("input");
    selectAllDemos.type = "checkbox";
    selectAllDemos.setAttribute("aria-label", "Select all eligible demos");
    demoTable.previousElementSibling?.querySelector("th")?.append(selectAllDemos);
    const updateDemoSelection = () => {
      selectAllDemos.disabled = !eligibleDemos.length;
      selectAllDemos.checked = eligibleDemos.length > 0 && selectedDemos.size === eligibleDemos.length;
      selectAllDemos.indeterminate = selectedDemos.size > 0 && !selectAllDemos.checked;
      reexportAll.disabled = reexporting || !eligibleDemos.length;
      reexportSelected.disabled = reexporting || !selectedDemos.size;
      for (const checkbox of demoTable.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) {
        checkbox.checked = selectedDemos.has(checkbox.value);
      }
    };
    selectAllDemos.onchange = () => {
      selectedDemos.clear();
      if (selectAllDemos.checked) {
        for (const demo of eligibleDemos) selectedDemos.add(demo.id);
      }
      updateDemoSelection();
    };
    const demoLink = (row: HTMLTableRowElement, demo: ExportDemo) => {
      const link = document.createElement("a");
      link.href = `/browse?demo=${encodeURIComponent(demo.shortId ?? demo.id)}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = demo.title;
      row.insertCell().append(link);
    };
    const videoLink = (row: HTMLTableRowElement, demo: ExportDemo) => {
      const cell = row.insertCell();
      if (!demo.hasVideo) {
        cell.textContent = "—";
        cell.setAttribute("aria-label", "No video");
        return;
      }
      const link = document.createElement("a");
      link.href = demo.videoUrl ?? `/api/demos/${encodeURIComponent(demo.shortId ?? demo.id)}/video?open`;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "✓";
      link.setAttribute("aria-label", `Open video for ${demo.title}`);
      cell.append(link);
    };
    let refreshing = false;
    const postAction = async (data: { action: string; id?: string; ids?: string[] }) => {
      const response = await fetch(await Online.showcaseEndpoint("exports"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
      if (!response.ok) throw new Error("Could not update export queue");
    };
    const actionButton = (parent: HTMLElement, label: string, action?: string, id?: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.onclick = async () => {
        button.disabled = true;
        try {
          if (action) await postAction({ action, id });
          await refresh();
        } catch (cause) {
          exportStatus.textContent = String(cause);
        } finally {
          button.disabled = false;
        }
      };
      parent.append(button);
      return button;
    };
    const refresh = async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const response = await fetch(await Online.showcaseEndpoint("exports"));
        if (!response.ok) throw new Error("Could not load export queue");
        const { queue, demos, runnerActive } = await response.json() as { queue: ExportJob[]; demos: ExportDemo[]; runnerActive: boolean };
        const statusText = runnerActive ? "Runner active" : "Runner inactive";
        if (runnerStatus.textContent !== statusText) runnerStatus.textContent = statusText;
        queueTable.replaceChildren();
        for (const job of queue) {
          const row = queueTable.insertRow();
          demoLink(row, job);
          row.insertCell().textContent = String(job.version);
          row.insertCell().textContent = job.published === null ? "" : String(job.published);
          row.insertCell().textContent = job.paused ? "Paused" : job.running ? "Rendering" : job.error ? "Failed" : job.encoding ? "Encoding" : job.ready ? "Ready" : "Waiting";
          videoLink(row, job);
          const controls = row.insertCell();
          if (job.ready) actionButton(controls, "Re-encode", "reencode", job.id);
          else if (job.error || job.paused) actionButton(controls, job.paused ? "Resume" : "Retry", "retry", job.id);
          else {
            if (!job.running) actionButton(controls, "Move up", "promote", job.id);
            actionButton(controls, "Pause", "pause", job.id);
          }
          if (job.error) {
            const error = queueTable.insertRow().insertCell();
            error.colSpan = 6;
            error.textContent = job.error;
          }
        }
        if (JSON.stringify(eligibleDemos) !== JSON.stringify(demos)) {
          eligibleDemos = demos;
          const eligibleIds = new Set(demos.map(demo => demo.id));
          for (const id of selectedDemos) if (!eligibleIds.has(id)) selectedDemos.delete(id);
          demoTable.replaceChildren();
          for (const demo of demos) {
            const row = demoTable.insertRow();
            const checkbox = document.createElement("input");
            checkbox.type = "checkbox";
            checkbox.value = demo.id;
            checkbox.setAttribute("aria-label", `Select ${demo.title}`);
            checkbox.onchange = () => {
              if (checkbox.checked) selectedDemos.add(demo.id);
              else selectedDemos.delete(demo.id);
              updateDemoSelection();
            };
            row.insertCell().append(checkbox);
            demoLink(row, demo);
            videoLink(row, demo);
          }
        }
        updateDemoSelection();
        refreshVideoTicks(demos);
        retryFailed.disabled = !queue.some(job => job.error && !job.paused);
        resumePaused.disabled = !queue.some(job => job.paused);
        exportStatus.textContent = queue.length ? "" : "No export jobs";
      } catch (cause) {
        runnerStatus.textContent = "Runner status unavailable";
        throw cause;
      } finally {
        refreshing = false;
      }
    };
    actionButton(actions, "Refresh");
    const retryFailed = actionButton(actions, "Retry failed", "retry-failed");
    const resumePaused = actionButton(actions, "Resume paused", "resume-paused");
    const reexportAll = actionButton(actions, "Re-export all");
    const reexportSelected = actionButton(demoActions, "Re-export");
    const reexport = async (all: boolean) => {
      reexporting = true;
      updateDemoSelection();
      try {
        await postAction(all ? { action: "reexport-all" } : { action: "reexport-selected", ids: [...selectedDemos] });
        if (!all) selectedDemos.clear();
        await refresh();
      } catch (cause) {
        exportStatus.textContent = String(cause);
      } finally {
        reexporting = false;
        updateDemoSelection();
      }
    };
    reexportAll.onclick = () => void reexport(true);
    reexportSelected.onclick = () => void reexport(false);
    updateDemoSelection();
    exportAllButton.onclick = () => {
      exportTitle.textContent = "Video export queue";
      runnerStatus.textContent = "Checking runner status…";
      exportDialog.querySelector("p")!.hidden = true;
      exportProgress.hidden = exportUpload.hidden = exportStart.hidden = true;
      exportDialog.showModal();
      const update = () => void refresh().catch(cause => { exportStatus.textContent = String(cause); });
      update();
      const timer = window.setInterval(update, 5000);
      exportDialog.addEventListener("close", () => clearInterval(timer), { once: true });
    };
  }
  exportClose.onclick = () => { if (!exportingAll) exportDialog.close(); };
  exportCancel.onclick = () => cancelExport?.();
  exportDialog.addEventListener("cancel", event => { if (exportingAll) { event.preventDefault(); cancelExport?.(); } });
  document.body.append(dialog, previewDialog, exportDialog);
  exportAllButton.disabled = true;
  form.setAttribute("aria-busy", "true");
  dialog.showModal();

  const user = await Online.me().catch(() => null);
  if (!dialog.open) return;
  if (!user) {
    location.replace(`/login?return=${encodeURIComponent(location.pathname + location.search)}`);
    return;
  }
  if (user.role !== "admin" || user.studio && !user.spaceOwner) {
    location.replace("/browse");
    return;
  }
  exportAllButton.disabled = false;
  try {
    const [config, publicLink] = await Promise.all([Online.loadShowcaseConfig(), Online.showcasePublicLink()]);
    if (!dialog.open) return;
    const link = dialog.querySelector<HTMLElement>("#showcase-editor-link")!;
    const previewShowcase = dialog.querySelector<HTMLButtonElement>("#showcase-editor-preview")!;
    let publicPath = publicLink;
    previewShowcase.disabled = !publicPath;
    previewShowcase.onclick = () => {
      if (publicPath) window.open(publicPath, "_blank", "noopener");
    };
    link.append(createPublicLinkControls({ publicLink }, {
      create: async () => {
        publicPath = await Online.createShowcasePublicLink();
        previewShowcase.disabled = false;
        return publicPath;
      },
      revoke: async () => {
        await Online.revokeShowcasePublicLink();
        publicPath = null;
        previewShowcase.disabled = true;
      },
    }, confirmPopup, { createLabel: "MAKE SHOWCASE PUBLIC LINK" }));

    const { moments } = config;
    const itemDuration = form.elements.namedItem("itemDuration") as HTMLInputElement;
    const momentDuration = form.elements.namedItem("momentDuration") as HTMLInputElement;
    const playDemoVideo = form.elements.namedItem("playDemoVideo") as HTMLInputElement;
    itemDuration.value = String(config.settings.itemDuration);
    momentDuration.value = String(config.settings.momentDuration);
    itemDuration.oninput = changed;
    momentDuration.oninput = changed;
    playDemoVideo.checked = config.settings.playDemoVideo === true;
    playDemoVideo.onchange = changed;
    const catalog = new Map(config.catalog.map(item => [showcaseEntryKey(item), item]));
    const momentById = new Map(moments.map(moment => [moment.id, moment]));
    const queue = config.queue.filter(entry => entry.kind === "moment" ? momentById.has(entry.id) : catalog.has(showcaseEntryKey(entry)));
    exportStart.onclick = () => void exportAllDemoVideos(false);
    exportUpload.onclick = () => void exportAllDemoVideos(true);
    async function exportAllDemoVideos(uploadToR2: boolean) {
      if (exportingAll) return;
      const abortController = new AbortController();
      let activeFrame: HTMLIFrameElement | null = null;
      cancelExport = () => {
        if (abortController.signal.aborted) return;
        abortController.abort();
        if (activeFrame) activeFrame.src = "about:blank";
        exportStatus.textContent = "Cancelling export…";
        exportCancel.disabled = true;
      };
      const demos = exportDemo ? [exportDemo] : queue.filter(entry => entry.kind === "demo")
        .map(entry => catalog.get(showcaseEntryKey(entry)))
        .filter((item): item is ShowcaseCatalogItem => item?.kind === "demo");
      if (!demos.length) { exportStatus.textContent = "There are no demos in the showcase queue."; return; }
      exportingAll = true;
      const picker = (window as Window & { showDirectoryPicker?: (options?: { mode?: "readwrite" }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
      let outputFolder: FileSystemDirectoryHandle | null = null;
      if (!uploadToR2 && picker) {
        try {
          outputFolder = await picker.call(window, { mode: "readwrite" });
        } catch (cause) {
            cancelExport = null;
            exportDialog.close();
          if (!(cause instanceof DOMException && cause.name === "AbortError")) exportStatus.textContent = cause instanceof Error ? cause.message : String(cause);
          exportingAll = false;
          return;
        }
      }
      const choices = [
        { width: 1920, height: 1080, fps: 60, videoFormat: "mp4", audioFormat: "aac", bitrate: 40_000_000 },
        { width: 1920, height: 1080, fps: 60, videoFormat: "mp4", audioFormat: "aac", bitrate: 10_000_000 },
        { width: 1280, height: 720, fps: 30, videoFormat: "mp4", audioFormat: "aac", bitrate: 5_000_000 },
        { width: 1920, height: 1080, fps: 60, videoFormat: "webm", audioFormat: "opus", bitrate: 40_000_000 },
        { width: 1920, height: 1080, fps: 60, videoFormat: "webm", audioFormat: "opus", bitrate: 10_000_000 },
      ] as const;
      const batch = uploadToR2 ? randomUUID() : null;
      exportStart.disabled = true;
      exportUpload.disabled = true;
      exportClose.disabled = true;
      exportClose.hidden = true;
      exportCancel.hidden = false;
      exportCancel.disabled = false;
      exportStart.hidden = true;
      exportUpload.hidden = true;
      exportProgress.max = demos.length * choices.length;
      exportProgress.value = 0;
      let processed = 0;
      let saved = 0;
      const skipped: string[] = [];
      const iframe = document.createElement("iframe");
      activeFrame = iframe;
      iframe.className = "showcase-export-frame";
      iframe.inert = true;
      iframe.setAttribute("aria-hidden", "true");
      iframe.title = "Showcase demo video export";
      iframe.allow = "camera 'none'; microphone 'none'";
      document.body.append(iframe);
      try {
        if (batch) {
          exportStatus.textContent = "Checking R2 storage…";
          await checkVideoExportStorage(abortController.signal);
        }
        for (let demoIndex = 0; demoIndex < demos.length; demoIndex++) {
          if (abortController.signal.aborted) break;
          const demo = demos[demoIndex];
          const loadDemo = (signal: AbortSignal) => new Promise<number>((resolve, reject) => {
            exportStatus.textContent = `${demoIndex + 1} / ${demos.length}: Preparing ${demo.title}…`;
            const run = randomUUID();
            const frameUrl = new URL(`/demo/${encodeURIComponent(demo.id)}`, location.origin);
            frameUrl.searchParams.set("kiosk", "");
            frameUrl.searchParams.set("showcaseExport", run);
            const onAbort = () => { cleanup(); reject(new DOMException("Export cancelled", "AbortError")); };
            const timeout = window.setTimeout(() => { cleanup(); reject(new Error(`Timed out loading ${demo.title}`)); }, 120_000);
            const cleanup = () => { window.clearTimeout(timeout); window.removeEventListener("message", onMessage); signal.removeEventListener("abort", onAbort); };
            const onMessage = (event: MessageEvent) => {
              if (event.source !== iframe.contentWindow || event.origin !== location.origin || event.data?.run !== run) return;
              if (event.data.type === "showcase-export-load-error") {
                cleanup();
                reject(new Error(event.data.message));
              } else if (event.data.type === "showcase-export-ready" && event.data.demoId === demo.id) {
                cleanup();
                const duration = event.data.length;
                if (Number.isFinite(duration) && duration > 0) resolve(duration);
                else reject(new Error(`Invalid duration for ${demo.title}`));
              }
            };
            window.addEventListener("message", onMessage);
            signal.addEventListener("abort", onAbort, { once: true });
            iframe.src = frameUrl.href;
          });
          let length: number | undefined;
          for (const [variantIndex, choice] of choices.entries()) {
            if (abortController.signal.aborted) break;
            const bitrateMbps = choice.bitrate / 1_000_000;
            const formatLabel = `${choice.height}p ${choice.videoFormat.toUpperCase()} ${bitrateMbps} Mbps`;
            const filename = `${demo.shortId ?? demo.id}-${choice.width}x${choice.height}-${bitrateMbps}.${choice.videoFormat}`;
            if (outputFolder) {
              try {
                await outputFolder.getFileHandle(filename);
                skipped.push(`${filename}: already exists`);
                processed++;
                exportProgress.value = processed;
                continue;
              } catch (cause) {
                if (!(cause instanceof DOMException && cause.name === "NotFoundError")) {
                  skipped.push(`${filename}: ${cause instanceof Error ? cause.message : String(cause)}`);
                  processed++;
                  exportProgress.value = processed;
                  continue;
                }
              }
            }
            try {
              length ??= await loadDemo(abortController.signal);
            } catch (cause) {
              if (abortController.signal.aborted) break;
              const message = cause instanceof Error ? cause.message : String(cause);
              for (const remaining of choices.slice(variantIndex)) {
                skipped.push(`${demo.title} (${remaining.height}p ${remaining.videoFormat.toUpperCase()} ${remaining.bitrate / 1_000_000} Mbps): ${message}`);
              }
              processed += choices.length - variantIndex;
              exportProgress.value = processed;
              break;
            }
            try {
              const settings: CaptureSettings = { ...DEFAULT_SETTINGS, ...choice, length, fullRes: true, overrideAspect: true, crop: "contain" };
              const support = await canEncode(settings);
              if (!support.ok) throw new Error(support.reason);
              if (abortController.signal.aborted) break;
              const label = `${demoIndex + 1} / ${demos.length}: ${demo.title} — ${formatLabel}`;
              exportStatus.textContent = label;
              const requestId = randomUUID();
              const blob = await new Promise<Blob>((resolve, reject) => {
                const onAbort = () => {
                  cleanup();
                  reject(new DOMException("Export cancelled", "AbortError"));
                };
                const timeout = window.setTimeout(() => {
                  cleanup();
                  iframe.src = "about:blank";
                  length = undefined;
                  reject(new Error(`Timed out exporting ${demo.title} (${formatLabel})`));
                }, 60 * 60 * 1000);
                const cleanup = () => { window.clearTimeout(timeout); window.removeEventListener("message", onMessage); abortController.signal.removeEventListener("abort", onAbort); };
                const onMessage = (event: MessageEvent) => {
                  if (event.source !== iframe.contentWindow || event.origin !== location.origin || event.data?.requestId !== requestId) return;
                  if (event.data.type === "showcase-export-progress") {
                    const fraction = event.data.frame / Math.max(1, event.data.total);
                    exportProgress.value = processed + fraction * (batch ? 0.5 : 1);
                    exportStatus.textContent = `${label} (${event.data.frame} / ${event.data.total})`;
                  } else if (event.data.type === "showcase-export-result") { cleanup(); resolve(event.data.blob as Blob); }
                  else if (event.data.type === "showcase-export-error") { cleanup(); reject(new Error(event.data.message)); }
                };
                window.addEventListener("message", onMessage);
                abortController.signal.addEventListener("abort", onAbort, { once: true });
                iframe.contentWindow?.postMessage({ type: "showcase-export-video", requestId, settings }, location.origin);
              });
              if (batch) {
                exportStatus.textContent = `${label} — Uploading`;
                await uploadVideoExport(blob, filename, batch, (bytes, total) => {
                  exportProgress.value = processed + 0.5 + 0.5 * bytes / total;
                }, abortController.signal);
              } else if (outputFolder) {
                try {
                  await outputFolder.getFileHandle(filename);
                  skipped.push(`${filename}: already exists`);
                  processed++;
                  exportProgress.value = processed;
                  continue;
                } catch (cause) {
                  if (!(cause instanceof DOMException && cause.name === "NotFoundError")) throw cause;
                }
                const file = await outputFolder.getFileHandle(filename, { create: true });
                const writable = await file.createWritable();
                await writable.write(blob);
                await writable.close();
              } else {
                downloadBlob(blob, filename, exportDialog);
              }
              saved++;
            } catch (cause) {
              if (abortController.signal.aborted) break;
              skipped.push(`${filename}: ${cause instanceof Error ? cause.message : String(cause)}`);
            }
            processed++;
            exportProgress.value = processed;
          }
        }
        const summary = batch ? `Uploaded ${saved} videos to ${site.slug}-exports (batch ${batch})` : `Saved ${saved} videos`;
        exportStatus.textContent = abortController.signal.aborted ? `Export cancelled. ${summary}; skipped ${skipped.length}. ${skipped.join("; ")}` : `${summary}; skipped ${skipped.length}. ${skipped.join("; ")}`;
      } catch (cause) {
        exportStatus.textContent = abortController.signal.aborted ? "Export cancelled." : cause instanceof Error ? cause.message : String(cause);
      } finally {
        iframe.remove();
        exportingAll = false;
        cancelExport = null;
        activeFrame = null;
        exportClose.disabled = false;
        exportClose.hidden = false;
        exportCancel.hidden = true;
        exportCancel.disabled = false;
        exportStart.hidden = false;
        exportStart.disabled = false;
        exportUpload.hidden = false;
        exportUpload.disabled = false;
      }
    }
    const addSketch = dialog.querySelector<HTMLButtonElement>("#showcase-add-sketch")!;
    const addNew = dialog.querySelector<HTMLButtonElement>("#showcase-add-new")!;
    const momentList = dialog.querySelector<HTMLElement>("#showcase-moments")!;
    const momentSelect = dialog.querySelector<HTMLSelectElement>("#showcase-queue-moment")!;
    const insert = dialog.querySelector<HTMLButtonElement>("#showcase-queue-insert")!;
    const body = dialog.querySelector<HTMLTableSectionElement>("#showcase-queue")!;
    const showAll = dialog.querySelector<HTMLInputElement>("#showcase-queue-show-all")!;
    const checkVideosButton = dialog.querySelector<HTMLButtonElement>("#showcase-check-videos")!;
    const previewButton = dialog.querySelector<HTMLButtonElement>("#showcase-preview-final-queue")!;
    const previewList = previewDialog.querySelector<HTMLElement>("#showcase-queue-preview-list")!;
    const selection = new Set<string>();
    const renderedRows = new Map<string, { row: HTMLTableRowElement; toggle: HTMLInputElement; videoCell: HTMLTableCellElement }>();
    const videoChecks = new Map<string, "ready" | "missing" | "invalid" | "error">();
    let selectionAnchor: string | undefined;
    const momentTitles = new Map<string, HTMLAnchorElement>();

    function updateVideoCell(cell: HTMLTableCellElement, item?: ShowcaseCatalogItem) {
      if (item?.kind !== "demo") return;
      const result = videoChecks.get(showcaseEntryKey(item));
      cell.textContent = result === "ready" || (result === undefined && item.hasVideo) ? "✓" : result === "invalid" ? "!" : result === "error" ? "?" : "";
      cell.title = result === "invalid" ? "Video export is invalid"
        : result === "missing" ? "10 Mbps MP4 missing"
        : result === "error" ? "Video check failed"
        : cell.textContent ? "Video available" : "";
    }

    refreshVideoTicks = demos => {
      for (const demo of demos) {
        const key = showcaseEntryKey({ kind: "demo", id: demo.id });
        const item = catalog.get(key);
        if (!item) continue;
        item.hasVideo = Boolean(demo.hasVideo);
        videoChecks.delete(key);
        const row = renderedRows.get(key);
        if (row) updateVideoCell(row.videoCell, item);
      }
    };

    checkVideosButton.onclick = async () => {
      const demos = queue.flatMap(entry => {
        const item = catalog.get(showcaseEntryKey(entry));
        return item?.kind === "demo" ? [item] : [];
      });
      if (!demos.length) {
        showStatus("There are no demos in the showcase queue.");
        return;
      }
      checkVideosButton.disabled = true;
      const counts = { ready: 0, missing: 0, invalid: 0, error: 0 };
      let firstError = "";
      try {
        showStatus(`Checking videos (0 / ${demos.length})…`);
        for (let start = 0; start < demos.length && dialog.open; start += 4) {
          const batch = demos.slice(start, start + 4);
          await Promise.all(batch.map(async item => {
            const key = showcaseEntryKey(item);
            let result: "ready" | "missing" | "invalid" | "error";
            try {
              result = (await Online.checkShowcaseVideo(item.shortId ?? item.id)).status;
            } catch (cause) {
              result = "error";
              firstError ||= cause instanceof Error ? cause.message : String(cause);
            }
            counts[result]++;
            videoChecks.set(key, result);
            const row = renderedRows.get(key);
            if (row) updateVideoCell(row.videoCell, item);
          }));
          showStatus(`Checking videos (${start + batch.length} / ${demos.length})…`);
        }
        if (dialog.open) {
          const summary = `${counts.ready} / ${demos.length} videos found. ${counts.missing} missing, ${counts.invalid} invalid, ${counts.error} could not be checked.`;
          showStatus(firstError ? `${summary} ${firstError}` : summary);
        }
      } finally {
        checkVideosButton.disabled = false;
      }
    };

    function renderFinalQueuePreview() {
      const groups: Array<{ title: string; moment: boolean; minimumPieces: number; items: ShowcaseCatalogItem[] }> = [
        { title: "No Moment", moment: false, minimumPieces: 0, items: [] },
      ];
      for (const entry of queue) {
        if (entry.kind === "moment") {
          const moment = momentById.get(entry.id);
          groups.push({ title: moment?.title.trim() || "Untitled Moment", moment: true, minimumPieces: moment?.minimumPieces ?? 0, items: [] });
        } else if (entry.skipped !== true) {
          const item = catalog.get(showcaseEntryKey(entry));
          if (item) groups.at(-1)!.items.push(item);
        }
      }
      const finalGroups = groups.filter(group => group.items.length).map(group => ({
        ...group,
        items: group.moment ? interleaveShowcaseItemsBySection(group.items) : shuffleShowcaseItems(group.items),
      }));
      previewList.replaceChildren();
      if (!finalGroups.length) {
        const empty = document.createElement("p");
        empty.textContent = "The queue has no visible items.";
        previewList.append(empty);
        return;
      }
      const configuredItemDuration = itemDuration.valueAsNumber;
      const configuredMomentDuration = momentDuration.valueAsNumber;
      const sketchDuration = Number.isFinite(configuredItemDuration) && configuredItemDuration > 0
        ? configuredItemDuration
        : config.settings.itemDuration;
      const momentSeconds = Number.isFinite(configuredMomentDuration) && configuredMomentDuration > 0
        ? configuredMomentDuration
        : config.settings.momentDuration;
      const fullRun: Array<{ moment: string; loop: number; item: ShowcaseCatalogItem }> = [];
      let fullRunTruncated = false;
      for (const group of finalGroups) {
        const section = document.createElement("section");
        section.className = "showcase-queue-preview-moment";
        const heading = document.createElement("h3");
        heading.textContent = group.title;
        const playCount = document.createElement("p");
        let plays = group.minimumPieces;
        if (plays === 0) {
          const durations = group.items.map(item => item.kind === "demo" && item.playbackDuration && item.playbackDuration > 0
            ? item.playbackDuration
            : sketchDuration);
          const cycleDuration = durations.reduce((sum, duration) => sum + duration, 0);
          const fullCycles = Math.floor(momentSeconds / cycleDuration);
          plays = fullCycles * group.items.length;
          let remaining = momentSeconds - fullCycles * cycleDuration;
          for (const duration of durations) {
            if (remaining <= 0.000001) break;
            remaining -= duration;
            plays++;
          }
        }
        playCount.className = "showcase-queue-preview-count";
        playCount.textContent = group.minimumPieces > 0
          ? `At least ${plays} ${plays === 1 ? "piece" : "pieces"}`
          : `${plays} ${plays === 1 ? "piece" : "pieces"} in a timed run`;
        const scroll = document.createElement("div");
        scroll.className = "export-table-scroll";
        const table = document.createElement("table");
        table.className = "export-table";
        table.innerHTML = "<thead><tr><th scope=\"col\">Loop</th><th scope=\"col\">Name</th><th scope=\"col\">User</th><th scope=\"col\">Type</th><th scope=\"col\">Section</th></tr></thead>";
        const rows = document.createElement("tbody");
        const queuePlays = group.minimumPieces > 0 ? Math.max(plays, group.items.length) : plays;
        const visiblePlays = Math.min(queuePlays, 2000);
        for (let index = 0; index < visiblePlays; index++) {
          const item = group.items[index % group.items.length];
          const loop = Math.floor(index / plays) + 1;
          const row = rows.insertRow();
          row.className = "showcase-queue-preview-row";
          row.dataset.loopColor = String((loop - 1) % 5 + 1);
          row.insertCell().textContent = String(loop);
          row.insertCell().textContent = item.title;
          row.insertCell().textContent = item.ownerName;
          row.insertCell().textContent = item.kind === "demo" ? "Demo" : "Sketch";
          row.insertCell().textContent = item.sectionName || "No section";
        }
        const fullRunCount = Math.min(plays, Math.max(0, 5000 - fullRun.length));
        for (let index = 0; index < fullRunCount; index++) {
          fullRun.push({ moment: group.title, loop: Math.floor(index / group.items.length) + 1, item: group.items[index % group.items.length] });
        }
        if (fullRunCount < plays) fullRunTruncated = true;
        table.append(rows);
        scroll.append(table);
        section.append(heading, playCount, scroll);
        if (queuePlays > visiblePlays) {
          const truncated = document.createElement("p");
          truncated.className = "showcase-queue-preview-count";
          truncated.textContent = `Showing the first ${visiblePlays.toLocaleString()} of ${queuePlays.toLocaleString()} queued plays`;
          section.append(truncated);
        }
        previewList.append(section);
      }
      const fullRunSection = document.createElement("section");
      fullRunSection.className = "showcase-queue-preview-moment";
      const fullRunHeading = document.createElement("h3");
      fullRunHeading.textContent = "Full Run";
      const fullRunScroll = document.createElement("div");
      fullRunScroll.className = "export-table-scroll";
      const fullRunTable = document.createElement("table");
      fullRunTable.className = "export-table";
      fullRunTable.innerHTML = "<thead><tr><th scope=\"col\">Moment</th><th scope=\"col\">Loop</th><th scope=\"col\">Name</th><th scope=\"col\">User</th><th scope=\"col\">Type</th><th scope=\"col\">Section</th></tr></thead>";
      const fullRunBody = document.createElement("tbody");
      for (const { moment, loop, item } of fullRun) {
        const row = fullRunBody.insertRow();
        row.className = "showcase-queue-preview-row";
        row.dataset.loopColor = String((loop - 1) % 5 + 1);
        row.insertCell().textContent = moment;
        row.insertCell().textContent = String(loop);
        row.insertCell().textContent = item.title;
        row.insertCell().textContent = item.ownerName;
        row.insertCell().textContent = item.kind === "demo" ? "Demo" : "Sketch";
        row.insertCell().textContent = item.sectionName || "No section";
      }
      fullRunTable.append(fullRunBody);
      fullRunScroll.append(fullRunTable);
      fullRunSection.append(fullRunHeading, fullRunScroll);
      if (fullRunTruncated) {
        const truncated = document.createElement("p");
        truncated.className = "showcase-queue-preview-count";
        truncated.textContent = "Showing the first 5,000 plays";
        fullRunSection.append(truncated);
      }
      previewList.append(fullRunSection);
    }

    previewButton.onclick = () => {
      renderFinalQueuePreview();
      previewDialog.showModal();
    };

    function updateMomentChoices() {
      const previous = momentSelect.value;
      const queuedMoments = new Set(queue.filter(entry => entry.kind === "moment").map(entry => entry.id));
      const options = moments.filter(moment => !queuedMoments.has(moment.id))
        .map(moment => new Option(moment.title.trim() || "Untitled Moment", moment.id));
      momentSelect.replaceChildren(...options);
      if (options.some(option => option.value === previous)) momentSelect.value = previous;
      momentSelect.disabled = !options.length;
      insert.disabled = !options.length;
    }

    function syncSelection() {
      for (const [key, { row }] of renderedRows) row.classList.toggle("showcase-queue-selected", selection.has(key));
    }

    function syncShowToggles() {
      let items = 0;
      let shown = 0;
      for (const entry of queue) {
        if (entry.kind === "moment") continue;
        items++;
        const isShown = entry.skipped !== true;
        if (isShown) shown++;
        const rendered = renderedRows.get(showcaseEntryKey(entry));
        if (rendered) rendered.toggle.checked = isShown;
      }
      showAll.disabled = items === 0;
      showAll.checked = items > 0 && shown === items;
      showAll.indeterminate = shown > 0 && shown < items;
    }

    function setShown(entries: ShowcaseQueueEntry[], shown: boolean) {
      const affected = entries.filter(entry => entry.kind !== "moment" && (entry.skipped !== true) !== shown);
      if (!affected.length) return;
      for (const entry of affected) entry.skipped = !shown;
      changed();
      syncShowToggles();
    }

    function selectRange(index: number, extend: boolean) {
      const anchor = extend ? queue.findIndex(entry => showcaseEntryKey(entry) === selectionAnchor) : -1;
      selection.clear();
      if (anchor === -1) {
        selectionAnchor = showcaseEntryKey(queue[index]);
        selection.add(selectionAnchor);
      } else {
        for (const entry of queue.slice(Math.min(anchor, index), Math.max(anchor, index) + 1)) {
          selection.add(showcaseEntryKey(entry));
        }
      }
      syncSelection();
    }

    function keysForRow(key: string): Set<string> {
      return selection.has(key) ? new Set(selection) : new Set([key]);
    }

    function moveEntries(keys: Set<string>, boundary: number, focusKey?: string) {
      const moving = queue.filter(entry => keys.has(showcaseEntryKey(entry)));
      const rest = queue.filter(entry => !keys.has(showcaseEntryKey(entry)));
      const index = queue.slice(0, boundary).filter(entry => !keys.has(showcaseEntryKey(entry))).length;
      rest.splice(index, 0, ...moving);
      if (rest.every((entry, position) => entry === queue[position])) return;
      queue.splice(0, queue.length, ...rest);
      changed();
      renderQueue(focusKey);
    }

    function removeEntries(keys: ReadonlySet<string>) {
      const remaining = queue.filter(entry => !keys.has(showcaseEntryKey(entry)));
      queue.splice(0, queue.length, ...remaining);
      for (const key of keys) selection.delete(key);
      if (selectionAnchor && keys.has(selectionAnchor)) selectionAnchor = undefined;
    }

    function shiftEntries(keys: ReadonlySet<string>, direction: -1 | 1): boolean {
      let moved = false;
      const start = direction === -1 ? 1 : queue.length - 2;
      for (let index = start; direction === -1 ? index < queue.length : index >= 0; index -= direction) {
        const adjacent = index + direction;
        if (!keys.has(showcaseEntryKey(queue[index])) || keys.has(showcaseEntryKey(queue[adjacent]))) continue;
        [queue[index], queue[adjacent]] = [queue[adjacent], queue[index]];
        moved = true;
      }
      return moved;
    }

    function renderOverride<T extends string | number>(
      cell: HTMLTableCellElement, label: string, value: T | undefined,
      options: ReadonlyArray<readonly [T, string]>, change: (selected: T | undefined) => void,
    ) {
      const select = document.createElement("select");
      select.setAttribute("aria-label", label);
      select.add(new Option("Unchanged", ""));
      for (const [option, text] of options) select.add(new Option(text, String(option)));
      select.value = value === undefined ? "" : String(value);
      select.onchange = () => {
        change(options[select.selectedIndex - 1]?.[0]);
        changed();
      };
      cell.append(select);
    }

    function renderQueue(focusKey?: string, focusRow = false) {
      body.replaceChildren();
      renderedRows.clear();
      momentTitles.clear();
      for (const [index, entry] of queue.entries()) {
        const key = showcaseEntryKey(entry);
        const item = catalog.get(key);
        const moment = entry.kind === "moment" ? momentById.get(entry.id) : undefined;
        const title = item?.title ?? (moment?.title.trim() || "Untitled Moment");
        const { row, selected: toggle } = createSelectionRow(body, title, item ?? null, entry.skipped !== true, false);
        row.className = "showcase-queue-row";
        row.dataset.queueKey = key;
        row.tabIndex = -1;
        toggle.hidden = entry.kind === "moment";
        toggle.setAttribute("aria-label", `Show ${title}`);
        row.classList.toggle("showcase-queue-moment", entry.kind === "moment");
        toggle.onchange = () => setShown([entry], toggle.checked);
        row.onmousedown = event => {
          if (event.shiftKey && event.target instanceof Element && !event.target.closest("input, button, a")) event.preventDefault();
        };
        row.onclick = event => {
          if (!(event.target instanceof Element) || event.target.closest("input, button, select, a")) return;
          selectRange(index, event.shiftKey);
          row.focus({ preventScroll: true });
        };
        const name = row.insertCell();
        const link = document.createElement("a");
        link.textContent = title;
        if (item) {
          const id = item.shortId ?? item.id;
          link.href = item.kind === "demo" ? `/browse?demo=${encodeURIComponent(id)}` : sharePath("sketch", id);
          link.target = "_blank";
          link.rel = "noopener";
          name.append(link);
        } else if (moment) {
          const fieldId = `showcase-moment-${moment.id}`;
          link.href = `#${encodeURIComponent(fieldId)}`;
          link.onclick = event => {
            event.preventDefault();
            document.getElementById(fieldId)?.focus();
          };
          momentTitles.set(moment.id, link);
          name.append(link);
        } else {
          name.textContent = title;
        }
        row.insertCell().textContent = entry.kind === "moment" ? "" : item?.shortId ?? entry.id;
        row.insertCell().textContent = item?.sourceSketchTitle ?? "";
        row.insertCell().textContent = item?.ownerName ?? "";
        row.insertCell().textContent = entry.kind === "moment" ? "Moment" : entry.kind === "demo" ? "Demo" : "Sketch";
        row.insertCell().textContent = item?.category ?? "";
        const aspectCell = row.insertCell();
        const qualityCell = row.insertCell();
        if (entry.kind !== "moment") {
          renderOverride<ShowcaseAspect>(aspectCell, `Aspect Ratio for ${title}`, entry.aspect,
            [["adapt", "none (adapt)"], ...visualAspectOptions], value => { entry.aspect = value; });
          renderOverride<number>(qualityCell, `Quality for ${title}`, entry.quality,
            showcaseQualityOptions.map(value => [value, String(value)]), value => { entry.quality = value; });
        }
        const videoCell = row.insertCell();
        updateVideoCell(videoCell, item);
        const exportCell = row.insertCell();
        if (features.useLegacyVideoExportAndPlay && item?.kind === "demo") {
          const exportButton = document.createElement("button");
          exportButton.type = "button";
          exportButton.className = "showcase-queue-export";
          exportButton.title = `Export all videos for ${title}`;
          exportButton.setAttribute("aria-label", exportButton.title);
          const icon = document.createElement("span");
          icon.className = "icon-label";
          icon.dataset.icon = "symbol download enter emergency";
          icon.setAttribute("aria-hidden", "true");
          exportButton.append(icon);
          exportButton.onclick = () => {
            openVideoExport(item);
            exportStart.click();
          };
          exportCell.append(exportButton);
        }
        renderedRows.set(key, { row, toggle, videoCell });
        const actions = row.insertCell(0);
        actions.className = "showcase-queue-actions";
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "showcase-drag-handle";
        handle.textContent = "\u283f";
        handle.setAttribute("aria-label", `Reorder ${title}`);
        handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
        actions.append(handle);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "\u2212";
        remove.setAttribute("aria-label", `Remove ${title} from queue`);
        remove.onclick = () => {
          removeEntries(new Set([key]));
          changed();
          focusQueueAfterRemoval(index);
        };
        row.insertCell(1).append(remove);
        if (key === focusKey) (focusRow ? row : handle).focus();
      }
      syncSelection();
      syncShowToggles();
      updateMomentChoices();
    }

    function focusQueueAfterRemoval(index: number) {
      const entry = queue[Math.min(index, queue.length - 1)];
      renderQueue(entry ? showcaseEntryKey(entry) : undefined, true);
      if (!entry) addSketch.focus();
    }

    function renderMoments(focusId?: string) {
      momentList.replaceChildren();
      for (const moment of moments) {
        const entry = document.createElement("div");
        entry.className = "showcase-editor-moment";
        const titleLabel = document.createElement("label");
        const title = document.createElement("input");
        title.id = `showcase-moment-${moment.id}`;
        title.value = moment.title;
        title.required = true;
        title.maxLength = 120;
        title.oninput = () => {
          title.setCustomValidity(title.value.trim() ? "" : "Enter a title.");
          moment.title = title.value;
          changed();
          updateMomentChoices();
          const queueTitle = momentTitles.get(moment.id);
          if (queueTitle) queueTitle.textContent = title.value.trim() || "Untitled Moment";
        };
        titleLabel.append("Title", title);
        const labelField = document.createElement("label");
        const label = document.createElement("input");
        label.value = moment.label ?? "";
        label.maxLength = 120;
        label.oninput = () => {
          moment.label = label.value;
          changed();
        };
        labelField.append("Label", label);
        const descriptionLabel = document.createElement("label");
        const description = document.createElement("textarea");
        description.rows = 2;
        description.maxLength = 4000;
        description.value = moment.description;
        description.oninput = () => {
          moment.description = description.value;
          changed();
        };
        descriptionLabel.append("Description", description);
        const minimumLabel = document.createElement("label");
        const minimum = document.createElement("input");
        minimum.type = "number";
        minimum.min = "0";
        minimum.step = "1";
        minimum.max = String(Number.MAX_SAFE_INTEGER);
        minimum.required = true;
        minimum.value = String(moment.minimumPieces ?? 0);
        minimum.oninput = () => {
          moment.minimumPieces = minimum.valueAsNumber;
          changed();
        };
        minimumLabel.append("Show at least this many pieces", minimum);
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Delete Moment";
        remove.onclick = () => {
          moments.splice(moments.indexOf(moment), 1);
          momentById.delete(moment.id);
          removeEntries(new Set([showcaseEntryKey({ kind: "moment", id: moment.id })]));
          changed();
          renderMoments();
          renderQueue();
        };
        entry.append(titleLabel, labelField, descriptionLabel, minimumLabel, remove);
        momentList.append(entry);
        if (moment.id === focusId) title.focus();
      }
    }

    function insertEntries(entries: ShowcaseQueueEntry[], focusKey?: string) {
      if (!entries.length) return;
      const lastSelected = queue.reduce((last, entry, index) =>
        selection.has(showcaseEntryKey(entry)) ? index : last, -1);
      queue.splice(lastSelected === -1 ? queue.length : lastSelected + 1, 0, ...entries);
      changed();
      renderQueue(focusKey);
    }

    function addItems(items: ShowcaseCatalogItem[]) {
      const queued = new Set(queue.map(showcaseEntryKey));
      const additions = items.filter(item => !queued.has(showcaseEntryKey(item)));
      insertEntries(additions.map(({ kind, id }) => ({ kind, id })));
    }

    async function loadAvailableItems(): Promise<ShowcaseCatalogItem[]> {
      const latest = await Online.loadShowcaseConfig();
      if (!dialog.open || saving) return [];
      for (const item of latest.catalog) catalog.set(showcaseEntryKey(item), item);
      const queued = new Set(queue.map(showcaseEntryKey));
      return latest.catalog.filter(item => !queued.has(showcaseEntryKey(item)));
    }

    addSketch.onclick = () => void openShowcasePicker(loadAvailableItems, addItems);
    addNew.onclick = async () => {
      addSketch.disabled = addNew.disabled = true;
      addNew.setAttribute("aria-busy", "true");
      try {
        const items = await loadAvailableItems();
        if (dialog.open && !saving) addItems(items.filter(item => item.visibility === "class"));
      } catch (cause) {
        if (dialog.open) showStatus(cause instanceof Error ? cause.message : String(cause));
      } finally {
        addNew.removeAttribute("aria-busy");
        addSketch.disabled = addNew.disabled = false;
      }
    };

    dialog.querySelector<HTMLButtonElement>("#showcase-add-moment")!.onclick = () => {
      const moment = { id: randomUUID(), title: "", label: "", description: "" };
      moments.push(moment);
      momentById.set(moment.id, moment);
      changed();
      renderMoments(moment.id);
      updateMomentChoices();
    };
    showAll.onchange = () => setShown(queue, showAll.checked);
    body.addEventListener("keydown", event => {
      if (saving || event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof Element)
        || event.target.closest("a, input, select, textarea, button:not(.showcase-drag-handle)")) return;
      const handle = event.target.closest(".showcase-drag-handle");
      const focusedKey = event.target.closest("tr")?.dataset.queueKey;
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        const keys = handle && focusedKey ? keysForRow(focusedKey) : selection;
        if (!keys.size) return;
        event.preventDefault();
        if (!shiftEntries(keys, event.key === "ArrowUp" ? -1 : 1)) return;
        changed();
        renderQueue(focusedKey, !handle);
      } else if (event.key === "Delete" && selection.size) {
        event.preventDefault();
        if (event.repeat) return;
        const index = queue.findIndex(entry => selection.has(showcaseEntryKey(entry)));
        removeEntries(selection);
        changed();
        focusQueueAfterRemoval(index);
      } else if (event.key === " ") {
        const selectedItems = queue.filter(entry => entry.kind !== "moment" && selection.has(showcaseEntryKey(entry)));
        if (!selectedItems.length) return;
        event.preventDefault();
        if (!event.repeat) setShown(selectedItems, !selectedItems.every(entry => entry.skipped !== true));
      }
    });
    insert.onclick = () => {
      if (!momentSelect.value) return;
      const marker: ShowcaseQueueEntry = { kind: "moment", id: momentSelect.value };
      insertEntries([marker], showcaseEntryKey(marker));
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!dirty || saving) return;
      saving = true;
      save.disabled = true;
      fields.disabled = true;
      try {
        const settings = { itemDuration: itemDuration.valueAsNumber, momentDuration: momentDuration.valueAsNumber, playDemoVideo: playDemoVideo.checked };
        const result = await Online.saveShowcaseConfig({ version: config.version, moments, queue, settings });
        config.version = result.version;
        dirty = false;
        showStatus("Showcase saved.");
      } catch (cause) {
        showStatus(cause instanceof Error ? cause.message : String(cause));
      } finally {
        saving = false;
        save.disabled = !dirty;
        fields.disabled = false;
      }
    };
    enableShowcaseQueueDrag(body, keysForRow, moveEntries);
    renderMoments();
    renderQueue();
    fields.disabled = false;
  } catch (cause) {
    showStatus(cause instanceof Error ? cause.message : String(cause));
  } finally {
    form.removeAttribute("aria-busy");
  }
}
