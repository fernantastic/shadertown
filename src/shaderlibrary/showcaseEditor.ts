import editorHtml from "../page/showcase-editor.html?raw";
import * as Online from "../online";
import { showcaseEntryKey, type ShowcaseQueueEntry } from "../showcaseConfig";
import { randomUUID } from "../uuid";
import { closePopupOnBackdrop, confirmPopup } from "./popup";
import { createPublicLinkControls } from "./publicLinkControls";
import { enableShowcaseQueueDrag } from "./showcaseQueueDrag";
import { createSelectionRow } from "./selectionTable";

export async function initShowcaseEditor(): Promise<void> {
  const user = await Online.me().catch(() => null);
  if (!user) {
    location.replace(`/login?return=${encodeURIComponent(location.pathname + location.search)}`);
    return;
  }
  if (user.role !== "admin") {
    location.replace("/browse");
    return;
  }
  document.title = `Configure Showcase - ${document.title}`;
  const template = document.createElement("template");
  template.innerHTML = editorHtml;
  const dialog = template.content.querySelector("dialog")!;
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
  document.body.append(dialog);
  dialog.showModal();

  try {
    const [config, publicLink] = await Promise.all([Online.loadShowcaseConfig(), Online.showcasePublicLink()]);
    if (!dialog.open) return;
    const link = dialog.querySelector<HTMLElement>("#showcase-editor-link")!;
    link.append(createPublicLinkControls({ publicLink }, {
      create: Online.createShowcasePublicLink,
      revoke: Online.revokeShowcasePublicLink,
    }, confirmPopup, { createLabel: "MAKE SHOWCASE PUBLIC LINK" }));

    const { moments } = config;
    const itemDuration = form.elements.namedItem("itemDuration") as HTMLInputElement;
    const momentDuration = form.elements.namedItem("momentDuration") as HTMLInputElement;
    itemDuration.value = String(config.settings.itemDuration);
    momentDuration.value = String(config.settings.momentDuration);
    itemDuration.oninput = changed;
    momentDuration.oninput = changed;
    const catalog = new Map(config.catalog.map(item => [showcaseEntryKey(item), item]));
    const momentById = new Map(moments.map(moment => [moment.id, moment]));
    const queue = config.queue.filter(entry => entry.kind === "moment" ? momentById.has(entry.id) : catalog.has(showcaseEntryKey(entry)));
    const queuedKeys = new Set(queue.map(showcaseEntryKey));
    for (const item of catalog.values()) {
      if (!queuedKeys.has(showcaseEntryKey(item))) queue.push({ kind: item.kind, id: item.id });
    }

    const momentList = dialog.querySelector<HTMLElement>("#showcase-moments")!;
    const momentSelect = dialog.querySelector<HTMLSelectElement>("#showcase-queue-moment")!;
    const insert = dialog.querySelector<HTMLButtonElement>("#showcase-queue-insert")!;
    const body = dialog.querySelector<HTMLTableSectionElement>("#showcase-queue")!;
    const skipAll = dialog.querySelector<HTMLInputElement>("#showcase-queue-skip-all")!;
    const selection = new Set<string>();
    const renderedRows = new Map<string, { row: HTMLTableRowElement; toggle: HTMLInputElement }>();
    let selectionAnchor: string | undefined;
    const momentTitles = new Map<string, HTMLTableCellElement>();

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

    function syncSkipToggles() {
      let items = 0;
      let skipped = 0;
      for (const entry of queue) {
        if (entry.kind === "moment") continue;
        items++;
        const isSkipped = entry.skipped === true;
        if (isSkipped) skipped++;
        const rendered = renderedRows.get(showcaseEntryKey(entry));
        if (rendered) rendered.toggle.checked = isSkipped;
      }
      skipAll.disabled = items === 0;
      skipAll.checked = items > 0 && skipped === items;
      skipAll.indeterminate = skipped > 0 && skipped < items;
    }

    function setSkipped(entries: ShowcaseQueueEntry[], skipped: boolean) {
      const affected = entries.filter(entry => entry.kind !== "moment" && (entry.skipped === true) !== skipped);
      if (!affected.length) return;
      for (const entry of affected) entry.skipped = skipped;
      changed();
      syncSkipToggles();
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

    function removeMarker(id: string) {
      const index = queue.findIndex(entry => entry.kind === "moment" && entry.id === id);
      if (index !== -1) queue.splice(index, 1);
      const key = showcaseEntryKey({ kind: "moment", id });
      selection.delete(key);
      if (selectionAnchor === key) selectionAnchor = undefined;
    }

    function renderQueue(focusKey?: string) {
      body.replaceChildren();
      renderedRows.clear();
      momentTitles.clear();
      for (const [index, entry] of queue.entries()) {
        const key = showcaseEntryKey(entry);
        const item = catalog.get(key);
        const moment = entry.kind === "moment" ? momentById.get(entry.id) : undefined;
        const title = item?.title ?? (moment?.title.trim() || "Untitled Moment");
        const { row, selected: toggle } = createSelectionRow(body, title, item ?? null, entry.skipped === true, false);
        row.className = "showcase-queue-row";
        row.dataset.queueKey = key;
        row.tabIndex = -1;
        toggle.hidden = entry.kind === "moment";
        toggle.setAttribute("aria-label", `Skip ${title}`);
        renderedRows.set(key, { row, toggle });
        row.classList.toggle("showcase-queue-moment", entry.kind === "moment");
        toggle.onchange = () => setSkipped([entry], toggle.checked);
        row.onmousedown = event => {
          if (event.shiftKey && event.target instanceof Element && !event.target.closest("input, button")) event.preventDefault();
        };
        row.onclick = event => {
          if (!(event.target instanceof Element) || event.target.closest("input, button, select, a")) return;
          selectRange(index, event.shiftKey);
          row.focus({ preventScroll: true });
        };
        const name = row.insertCell();
        name.textContent = title;
        if (moment) momentTitles.set(moment.id, name);
        row.insertCell().textContent = item?.sourceSketchTitle ?? "";
        row.insertCell().textContent = item?.ownerName ?? "";
        row.insertCell().textContent = entry.kind === "moment" ? "Moment" : entry.kind === "demo" ? "Demo" : "Sketch";
        row.insertCell().textContent = item?.category ?? "";
        const actions = row.insertCell(0);
        actions.className = "showcase-queue-actions";
        const handle = document.createElement("button");
        handle.type = "button";
        handle.className = "showcase-drag-handle";
        handle.textContent = "\u283f";
        handle.setAttribute("aria-label", `Reorder ${title}`);
        handle.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
        handle.onkeydown = event => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const keys = keysForRow(key);
          const direction = event.key === "ArrowUp" ? -1 : 1;
          const indexes = queue.flatMap((entry, position) => keys.has(showcaseEntryKey(entry)) ? [position] : []);
          const edge = direction < 0 ? indexes[0] : indexes[indexes.length - 1];
          const next = edge + direction;
          if (next >= 0 && next < queue.length) moveEntries(keys, next + Number(direction > 0), key);
        };
        actions.append(handle);
        if (moment) {
          const remove = document.createElement("button");
          remove.type = "button";
          remove.textContent = "Remove";
          remove.setAttribute("aria-label", `Remove ${title} from queue`);
          remove.onclick = () => {
            removeMarker(moment.id);
            changed();
            renderQueue();
          };
          actions.append(remove);
        }
        if (key === focusKey) handle.focus();
      }
      syncSelection();
      syncSkipToggles();
      updateMomentChoices();
    }

    function renderMoments(focusId?: string) {
      momentList.replaceChildren();
      for (const moment of moments) {
        const entry = document.createElement("div");
        entry.className = "showcase-editor-moment";
        const titleLabel = document.createElement("label");
        const title = document.createElement("input");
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
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Delete Moment";
        remove.onclick = () => {
          moments.splice(moments.indexOf(moment), 1);
          momentById.delete(moment.id);
          removeMarker(moment.id);
          changed();
          renderMoments();
          renderQueue();
        };
        entry.append(titleLabel, descriptionLabel, remove);
        momentList.append(entry);
        if (moment.id === focusId) title.focus();
      }
    }

    dialog.querySelector<HTMLButtonElement>("#showcase-add-moment")!.onclick = () => {
      const moment = { id: randomUUID(), title: "", description: "" };
      moments.push(moment);
      momentById.set(moment.id, moment);
      changed();
      renderMoments(moment.id);
      updateMomentChoices();
    };
    skipAll.onchange = () => setSkipped(queue, skipAll.checked);
    body.addEventListener("keydown", event => {
      if (event.key !== " " || saving || !(event.target instanceof Element)
        || event.target.closest("input, select, textarea, button:not(.showcase-drag-handle)")) return;
      const selectedItems = queue.filter(entry => entry.kind !== "moment" && selection.has(showcaseEntryKey(entry)));
      if (!selectedItems.length) return;
      event.preventDefault();
      if (!event.repeat) setSkipped(selectedItems, !selectedItems.every(entry => entry.skipped === true));
    });
    insert.onclick = () => {
      if (!momentSelect.value) return;
      const marker: ShowcaseQueueEntry = { kind: "moment", id: momentSelect.value };
      const before = queue.findIndex(entry => selection.has(showcaseEntryKey(entry)));
      queue.splice(before === -1 ? queue.length : before, 0, marker);
      changed();
      renderQueue(showcaseEntryKey(marker));
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (!dirty || saving) return;
      saving = true;
      save.disabled = true;
      fields.disabled = true;
      try {
        const settings = { itemDuration: itemDuration.valueAsNumber, momentDuration: momentDuration.valueAsNumber };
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
  }
}
