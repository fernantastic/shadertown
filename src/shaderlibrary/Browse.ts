import type { StudioGroup } from "../studioGroups";
import { chooseStudio, listStudioGallery, recentStudioSketches, resolveStudio, selectedStudio, selectedStudioTitle, showStudioTitle, studioApi, studioQuery, type Studio } from "./studioNavigation";
import site from "../../site.config.json" with { type: "json" };
import { fetchDemoPlayback, watchDemoVideo } from "./demoVideo";
import { openExportPopup } from "./exportPopup";
import * as Online from "../online";
import { randomUUID } from "../uuid";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import defaultTweaks from "./assets/default/tweaks.json";
import { createSketchMetadataSettings, type SketchMetadataChanges } from "./sketchSettings";
import { closePopupOnBackdrop, confirmPopup } from "./popup";
import { initBrowseSides } from "./browseSides";

async function openSketchSettings(sketch: Online.SketchSummary | Online.DemoRecord, onSaved: () => void, kind: "sketch" | "demo" = "sketch"): Promise<void> {
  const user = await Online.me();
  const [sections, categories, classes] = user?.studio ? [[], [], []] : await Promise.all([Online.sections(), Online.categories(), Online.classes()]);
  const dialog = document.createElement("dialog");
  dialog.className = "popup sketch-settings-popup";
  const heading = document.createElement("h2");
  heading.textContent = kind === "demo" ? "Demo settings" : "Sketch settings";
  const form = document.createElement("form");
  const content = document.createElement("div");
  content.className = "popup-content";
  const preview = document.createElement("div");
  preview.className = "popup-preview";
  const thumbnail = document.createElement("img");
  thumbnail.src = sketch.thumbnailUrl;
  thumbnail.alt = kind === "demo" ? "Demo thumbnail" : "Sketch thumbnail";
  const previewName = document.createElement("strong");
  previewName.textContent = sketch.title;
  preview.append(thumbnail, previewName);
  const settings = document.createElement("div");
  settings.className = "popup-settings";
  content.append(preview, settings);
  form.appendChild(content);
  let changes: SketchMetadataChanges = {};
  const save = document.createElement("button");
  save.type = "button";
  save.className = "button-accent";
  save.textContent = "SAVE SETTINGS";
  const revert = document.createElement("button");
  revert.type = "button";
  revert.textContent = "REVERT SETTINGS";
  const exportShader = document.createElement("button");
  exportShader.type = "button";
  exportShader.hidden = !sketch.owned && user?.role !== "admin";
  const exportIcon = document.createElement("span");
  exportIcon.className = "icon-label";
  exportIcon.dataset.icon = "symbol download enter emergency";
  exportShader.append(exportIcon, kind === "demo" ? "EXPORT DEMO" : "EXPORT SHADER");
  const exportStatus = document.createElement("p");
  exportStatus.setAttribute("role", "status");
  exportStatus.hidden = true;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "button-accent";
  const removeIcon = document.createElement("span");
  removeIcon.className = "icon-label";
  removeIcon.dataset.icon = "symbol cross delete remove multiply";
  remove.append(removeIcon, kind === "demo" ? "DELETE DEMO" : "DELETE SHADER");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "CLOSE";
  const headerActions = document.createElement("div");
  headerActions.className = "popup-header-actions";
  headerActions.append(exportShader, remove, close);
  const header = document.createElement("div");
  header.className = "popup-header";
  header.append(heading, headerActions);
  dialog.append(header, form, exportStatus);
  document.body.appendChild(dialog);
  closePopupOnBackdrop(dialog);
  const sync = () => {
    const dirty = Object.entries(changes).some(([key, value]) => value !== (sketch as unknown as Record<string, unknown>)[key]);
    save.disabled = !dirty;
    revert.disabled = !dirty;
    save.classList.toggle("dirty", dirty);
    revert.classList.toggle("dirty", dirty);
  };
  const renderFields = () => {
    const settingsActions = document.createElement("div");
    settingsActions.className = "popup-settings-actions";
    settingsActions.append(save, revert);
    settings.replaceChildren(createSketchMetadataSettings({
      ...sketch,
      kind,
      purpose: "purpose" in sketch ? sketch.purpose : null,
      publicLink: sketch.publicLink ?? null,
      id: sketch.id,
      editable: sketch.editable,
      historical: false,
      isAdmin: !user?.studio && user?.role === "admin",
      isVisitor: user?.role === "visitor",
      canSetEditableBy: !user?.studio,
      sections,
      categories,
      classes,
    }, changes, () => {
      previewName.textContent = String(changes.title ?? sketch.title);
      sync();
    }, undefined, {
      create: async () => {
        const link = await Online.createPublicLink(sketch.id, kind);
        sketch.publicLink = link;
        sketch.hasPublicLink = true;
        onSaved();
        return link;
      },
      revoke: async () => {
        await Online.revokePublicLink(sketch.id, kind);
        sketch.publicLink = null;
        sketch.hasPublicLink = false;
        onSaved();
      },
    }), settingsActions);
  };
  revert.addEventListener("click", () => {
    changes = {};
    previewName.textContent = sketch.title;
    renderFields();
    sync();
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const updated = kind === "demo" ? await Online.updateDemo(sketch.id, changes, "editVersion" in sketch ? sketch.editVersion : undefined) : await Online.updateSketch(sketch.id, changes);
      Object.assign(sketch, updated);
      onSaved();
      dialog.close();
    } catch (cause) {
      exportStatus.hidden = false;
      exportStatus.textContent = cause instanceof Error ? cause.message : String(cause);
      sync();
    }
  });
  exportShader.addEventListener("click", () => {
    if (sketch.owned || user?.role === "admin") {
      openExportPopup({ single: kind === "demo" ? { ...sketch, type: "demo" } : sketch });
    }
  });
  remove.addEventListener("click", async () => {
    if (!window.confirm(`Delete “${sketch.title}”? This cannot be undone.`)) return;
    remove.disabled = true;
    try {
      if (kind === "demo") await Online.deleteDemo(sketch.id);
      else await Online.deleteSketch(sketch.id);
      onSaved();
      dialog.close();
    } catch {
      remove.textContent = "DELETE FAILED";
      remove.disabled = false;
    }
  });
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => dialog.remove(), { once: true });
  renderFields();
  sync();
  dialog.showModal();
}

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me().catch(() => null);
  if (existing) {
    return existing;
  }
  window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`);
  return new Promise(() => {});
}

function sourceSketchHref(id: string, type: Online.SketchSummary["sourceSketchType"]): string {
  return type === "bundled" ? `/?exp=${encodeURIComponent(id)}` : `/sketch/${encodeURIComponent(id)}`;
}

function card(
  title: string,
  detail: string,
  thumbnail: string | null,
  href: string,
  detailTitle = "",
  source?: Pick<Online.SketchSummary, "sourceSketchId" | "sourceSketchTitle" | "sourceSketchType">,
  onSettings?: () => void,
  mineLabel = false,
  publicLabel = false,
  classLabel = false,
  smaller = false,
  note = "",
  owned = false,
  demo = false,
  author = "",
  editDemo = false,
  demoAspect = 16 / 9,
  showDemoLabel = true,
): HTMLElement {
  const card = document.createElement("div");
  card.className = smaller ? "library-card library-card-smaller" : "library-card";
  if (demo) {
    card.classList.add("library-card-demo");
    card.dataset.demoTitle = title;
    card.dataset.demoAuthor = author;
    card.dataset.demoEditor = String(editDemo);
    card.dataset.demoAspect = String(demoAspect);
  }
  if (owned) card.classList.add("library-card-owned");
  if (thumbnail) {
    const imageLink = document.createElement("a");
    imageLink.href = href;
    const image = document.createElement("img");
    image.src = thumbnail;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => image.replaceWith(Object.assign(document.createElement("div"), { className: "library-card-placeholder" })));
    imageLink.appendChild(image);
    card.appendChild(imageLink);
  } else {
    card.appendChild(Object.assign(document.createElement("div"), { className: "library-card-placeholder" }));
  }
  for (const [index, label] of [mineLabel && "MINE", publicLabel && "PUBLIC LINK", classLabel && "SHARED W CLASS"].filter(Boolean).entries()) {
    const badge = document.createElement("span");
    badge.className = `library-card-public${index === 1 ? " library-card-shared-below" : ""}`;
    badge.textContent = label as string;
    card.appendChild(badge);
  }
  if (demo && showDemoLabel) {
    const badge = document.createElement("span");
    badge.className = "library-card-public library-card-demo-label";
    badge.textContent = "DEMO";
    card.appendChild(badge);
  }
  const copy = document.createElement("span");
  copy.className = "library-card-copy";
  const name = document.createElement("strong");
  name.className = "library-card-title";
  const nameLink = document.createElement("a");
  nameLink.href = href;
  const titleLimit = demo ? 48 : 24;
  name.textContent = title.length > titleLimit ? `${title.slice(0, titleLimit)}...` : title;
  nameLink.appendChild(name);
  const meta = document.createElement("small");
  meta.className = "library-card-meta";
  const fork = document.createElement("small");
  fork.className = "library-card-fork";
  if (!source?.sourceSketchId || !source.sourceSketchTitle) copy.classList.add("library-card-copy-no-fork");
  if (source?.sourceSketchId && source.sourceSketchTitle) {
    fork.append("> Fork of: [");
    const sourceLink = document.createElement("a");
    sourceLink.href = sourceSketchHref(source.sourceSketchId, source.sourceSketchType);
    sourceLink.textContent = source.sourceSketchTitle.slice(0, 10);
    sourceLink.title = source.sourceSketchTitle;
    sourceLink.addEventListener("click", (event) => event.stopPropagation());
    fork.append(sourceLink, "]");
    meta.textContent = detail;
  } else {
    meta.textContent = detail;
  }
  if (detailTitle) meta.title = detailTitle;
  copy.append(nameLink, meta, fork);
  if (!smaller) {
    const noteEl = document.createElement("span");
    noteEl.className = demo ? "library-card-note library-card-demo" : "library-card-note";
    noteEl.textContent = note;
    copy.appendChild(noteEl);
  }
  if (!smaller) {
    const actions = document.createElement("div");
    actions.className = "library-card-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.hidden = true;
    const openIcon = document.createElement("span");
    openIcon.className = "icon-label";
    openIcon.dataset.icon = "symbol right chevron chevron right direction";
    open.append(openIcon, "Edit");
    open.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      window.location.href = href;
    });
    actions.appendChild(open);
    copy.appendChild(actions);
  }
  if (onSettings) {
    const settings = document.createElement("button");
    settings.type = "button";
    const settingsIcon = document.createElement("span");
    settingsIcon.className = "icon-label";
    settingsIcon.dataset.icon = "symbol gear settings preferences";
    settings.append(settingsIcon, "Settings");
    settings.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onSettings();
    });
    copy.querySelector<HTMLElement>(".library-card-actions")?.appendChild(settings);
  }
  if (demo && editDemo && !smaller) {
    const play = document.createElement("button");
    play.type = "button";
    play.className = "library-card-demo-play";
    const icon = document.createElement("span");
    icon.className = "icon-label";
    icon.dataset.icon = "symbol play";
    play.append(icon, "PLAY");
    play.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      openDemoPlayback(href, title, author, demoAspect, owned);
    };
    const playRow = document.createElement("div");
    playRow.className = "library-card-actions";
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "button-dark";
    const editIcon = document.createElement("span");
    editIcon.className = "icon-label";
    editIcon.dataset.icon = "pencil";
    edit.append(editIcon, "EDIT");
    edit.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      window.location.href = href;
    };
    playRow.append(edit);
    playRow.append(play);
    copy.insertBefore(playRow, copy.querySelector(".library-card-actions"));
  }
  card.appendChild(copy);
  return card;
}

let demoPlaybackDialog: HTMLDialogElement | null = null;
let browseIsAdmin = false;

async function syncDemoPlayback(): Promise<void> {
  const id = new URLSearchParams(location.search).get("demo");
  if (demoPlaybackDialog?.dataset.demoId === id) return;
  const previousDialog = demoPlaybackDialog;
  demoPlaybackDialog = null;
  previousDialog?.close();
  if (!id || new URLSearchParams(location.search).has("picker")) return;
  try {
    const demo = await Online.loadDemo(id);
    if (new URLSearchParams(location.search).get("demo") !== id || demoPlaybackDialog) return;
    openDemoPlayback(`/demo/${encodeURIComponent(demo.shortId ?? demo.id)}`, demo.title, demo.ownerName, demo.render?.aspect ?? 16 / 9, demo.owned, false);
  } catch (cause) {
    if (new URLSearchParams(location.search).get("demo") === id) document.getElementById("library-status")!.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

function openDemoPlayback(href: string, title: string, author: string, aspect = 16 / 9, owned = false, push = true): void {
  const previousDialog = demoPlaybackDialog;
  demoPlaybackDialog = null;
  previousDialog?.close();
  const demoId = decodeURIComponent(new URL(href, location.href).pathname.split("/").filter(Boolean).pop()!);
  const browseUrl = new URL(location.href);
  browseUrl.searchParams.set("demo", demoId);
  if (push) history.pushState({}, "", browseUrl);
  else history.replaceState(history.state, "", browseUrl);
  const dialog = document.createElement("dialog");
  dialog.className = "popup demo-playback-popup";
  dialog.dataset.demoId = demoId;
  demoPlaybackDialog = dialog;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "CLOSE";
  const heading = document.createElement("h2");
  heading.textContent = `${title} by ${author}`;
  const headerActions = document.createElement("div");
  headerActions.className = "popup-header-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "button-dark";
  const icon = document.createElement("span");
  icon.className = "icon-label";
  icon.dataset.icon = "pencil";
  edit.append(icon, owned ? "EDIT DEMO" : "SHOW IN EDITOR");
  edit.onclick = () => { window.location.href = href; };
  const realtime = document.createElement("button");
  const video = document.createElement("button");
  const best = document.createElement("button");
  realtime.type = video.type = best.type = "button";
  realtime.textContent = "REALTIME";
  video.textContent = "VIDEO";
  best.textContent = "VIDEO (BEST)";
  realtime.setAttribute("aria-pressed", "false");
  video.setAttribute("aria-pressed", "false");
  best.setAttribute("aria-pressed", "false");
  video.disabled = best.disabled = true;
  const separator = document.createElement("span");
  separator.className = "demo-playback-action-separator";
  separator.setAttribute("aria-hidden", "true");
  headerActions.append(realtime, video, best, separator, edit);
  if (owned || browseIsAdmin) {
    let publicLink: string | null = null;
    const share = document.createElement("button");
    share.type = "button";
    share.textContent = "MAKE PUBLIC LINK";
    share.disabled = true;
    const updateShareLabel = () => { share.textContent = publicLink ? "COPY PUBLIC LINK" : "MAKE PUBLIC LINK"; };
    void Online.loadDemo(demoId).then(demo => {
      publicLink = demo.publicLink ?? null;
      updateShareLabel();
      share.disabled = false;
    }).catch(cause => { share.title = cause instanceof Error ? cause.message : String(cause); });
    share.onclick = async () => {
      share.disabled = true;
      try {
        if (!publicLink) {
          if (!await confirmPopup("Make public link", "Anyone with the link can view. This will be visible to the internet. Continue?", "Make public link")) return;
          publicLink = await Online.createPublicLink(demoId, "demo");
          updateShareLabel();
        } else {
          const url = new URL(publicLink, location.origin);
          url.searchParams.set("kiosk", "");
          await navigator.clipboard.writeText(url.toString());
          share.textContent = "LINK COPIED";
          window.setTimeout(updateShareLabel, 1800);
        }
      } catch (cause) {
        share.title = cause instanceof Error ? cause.message : String(cause);
        share.textContent = publicLink ? "COPY FAILED" : "CREATE FAILED";
        window.setTimeout(updateShareLabel, 1800);
      } finally { share.disabled = false; }
    };
    headerActions.append(share);
  }
  headerActions.append(close);
  const header = document.createElement("div");
  header.className = "popup-header";
  header.append(heading, headerActions);
  close.onclick = () => dialog.close();
  const frame = document.createElement("iframe");
  frame.className = "demo-video-frame";
  frame.title = "Demo playback";
  frame.allowFullscreen = true;
  frame.allow = "autoplay; fullscreen";
  const masterPlayer = document.createElement("video");
  masterPlayer.className = "demo-playback-master";
  masterPlayer.controls = true;
  masterPlayer.autoplay = true;
  masterPlayer.playsInline = true;
  masterPlayer.hidden = true;
  masterPlayer.setAttribute("aria-label", title);
  const url = new URL(href, location.href);
  url.searchParams.set("kiosk", "");
  url.searchParams.set("realtime", "");
  const preference = `${site.slug}-demo-playback-mode`;
  const lookup = new AbortController();
  let videoUrl: string | null = null;
  let masterUrl: string | null = null;
  const clearMaster = () => {
    if (!masterPlayer.hasAttribute("src")) return;
    masterPlayer.removeAttribute("src");
    masterPlayer.load();
  };
  const setMode = (requested: "realtime" | "video" | "best", remember = false) => {
    const masterSource = requested === "best" ? masterUrl : null;
    const source = requested !== "realtime" ? videoUrl : null;
    const mode = masterSource ? "best" : source ? "video" : "realtime";
    if (remember) sessionStorage.setItem(preference, mode);
    video.disabled = !videoUrl;
    best.disabled = !masterUrl;
    realtime.setAttribute("aria-pressed", String(mode === "realtime"));
    video.setAttribute("aria-pressed", String(mode === "video"));
    best.setAttribute("aria-pressed", String(mode === "best"));
    frame.hidden = Boolean(masterSource);
    masterPlayer.hidden = !masterSource;
    if (masterSource) {
      frame.removeAttribute("src");
      if (masterPlayer.src !== masterSource) masterPlayer.src = masterSource;
      return;
    }
    clearMaster();
    const playbackUrl = source ?? url.href;
    if (frame.src === playbackUrl) return;
    frame.src = playbackUrl;
    if (source) watchDemoVideo(frame, source, () => {
      videoUrl = null;
      setMode("realtime");
    });
  };
  masterPlayer.addEventListener("error", () => {
    if (masterPlayer.hidden) return;
    masterUrl = null;
    setMode("video");
  });
  realtime.onclick = () => setMode("realtime", true);
  video.onclick = () => setMode("video", true);
  best.onclick = () => setMode("best", true);
  void fetchDemoPlayback(demoId, url.searchParams.get("public"), lookup.signal).catch(() => null).then(result => {
    if (lookup.signal.aborted) return;
    videoUrl = result?.url ?? null;
    masterUrl = result?.masterUrl ?? null;
    const savedMode = sessionStorage.getItem(preference);
    setMode(savedMode === "realtime" || savedMode === "best" ? savedMode : "video");
  });
  const fit = () => {
    if (!dialog.open) return;
    const style = getComputedStyle(dialog);
    const horizontal = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    const vertical = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth) + header.getBoundingClientRect().height + parseFloat(style.rowGap);
    const width = Math.max(horizontal + 1, Math.min(window.innerWidth * 0.95, parseFloat(style.maxWidth), Math.max(1, window.innerHeight * 0.95 - vertical) * aspect + horizontal));
    dialog.style.setProperty("--demo-playback-width", `${width}px`);
    dialog.style.setProperty("--demo-playback-height", `${(width - horizontal) / aspect + vertical}px`);
  };
  const observer = new ResizeObserver(fit);
  observer.observe(header);
  window.addEventListener("resize", fit);
  frame.addEventListener("load", () => {
    if (!frame.contentDocument) return;
    frame.contentWindow?.addEventListener("keydown", event => {
      if (event.key === "Escape" && !frame.contentDocument?.fullscreenElement) dialog.close();
    });
  });
  dialog.addEventListener("close", () => {
    if (demoPlaybackDialog === dialog) {
      demoPlaybackDialog = null;
      const browseUrl = new URL(location.href);
      if (browseUrl.searchParams.get("demo") === demoId) {
        browseUrl.searchParams.delete("demo");
        history.replaceState(history.state, "", browseUrl);
      }
    }
    lookup.abort();
    observer.disconnect();
    window.removeEventListener("resize", fit);
    clearMaster();
    frame.remove();
    dialog.remove();
  }, { once: true });
  dialog.append(header, frame, masterPlayer);
  document.body.append(dialog);
  closePopupOnBackdrop(dialog);
  dialog.showModal();
  fit();
}

function relativeTime(value: string): string {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(months / 12);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

async function copyThumbnail(toId: string): Promise<void> {
  const response = await fetch(defaultThumbnailUrl);
  const blob = await response.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  await Online.saveThumbnail(toId, { canonicalDataUrl: dataUrl });
}

async function createSketch(): Promise<void> {
  window.location.href = "/new-shader";
}

async function createPartySketch(): Promise<void> {
  const status = document.getElementById("library-status")!;
  status.textContent = "Creating room…";
  try {
    const id = randomUUID();
    const sketch = await Online.createSketch({
      id,
      title: id,
      shader: defaultShaderSource,
      tweaks: defaultTweaks,
      editableBy: "everyone",
      visibility: "professor",
    });
    await copyThumbnail(sketch.id);
    window.location.href = `/sketch/${encodeURIComponent(sketch.shortId ?? sketch.id)}`;
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

let browseRequest = 0;
let showDemoFeature = false;
let hidePickerClassShowcase = false;
let pickerListStorageKey: string | null = null;
const browseListStorageKey = "shaderlibrary-browse-list";
const browseFilterStorageKey = "shaderlibrary-browse-filter";
type BrowseFilter = "all" | "group" | "assignments";
type BrowseList = Online.SketchList | "recent" | "demos" | "demos-class" | "demos-professor";
type BrowseEntry = Online.SketchSummary & { demo?: Online.DemoRecord };
const isDemoList = (list: string) => list === "demos" || list === "demos-class" || list === "demos-professor";
const layoutList = (list: BrowseList) => list === "demos" ? "my" : list === "demos-class" ? "class" : list === "demos-professor" ? "professor" : list;

function assignmentNumber(value: string): number | null {
  const match = value.match(/(?:^|[^a-z0-9])(?:assignment|week|wk|w|hw)[\s_:#-]*0*(\d{1,2})(?!\d)/i);
  return match ? Number(match[1]) : null;
}

function sketchAssignmentNumber(sketch: Online.SketchSummary): number | null {
  if (sketch.category.trim().toLowerCase() === "inclass") return null;
  for (const value of [sketch.category, sketch.sourceSketchTitle ?? "", sketch.title]) {
    const number = assignmentNumber(value);
    if (number !== null) return number;
  }
  return null;
}

function isInClassSketch(sketch: Online.SketchSummary): boolean {
  return sketch.category.trim().toLowerCase() === "inclass";
}

async function render(list: BrowseList, push = true): Promise<void> {
  const picker = new URLSearchParams(location.search).has("picker");
  if (picker && list !== "my" && list !== "professor" && (list !== "class" || hidePickerClassShowcase)) {
    list = hidePickerClassShowcase ? "my" : "class";
  }
  if (isDemoList(list) && !showDemoFeature) list = "my";
  const layout = layoutList(list);
  const demosOnly = isDemoList(list);
  const requestId = ++browseRequest;
  const title = document.getElementById("library-title")!;
  const status = document.getElementById("library-status")!;
  const container = document.getElementById("library-sketches")!;
  const filter = selectedFilter(list);
  const labels: Record<Online.SketchList, string> = {
    my: "My Shaders",
    class: "Class Shaders",
    professor: "Teacher Shaders",
    rooms: "Party Shaders",
  };
  const browseLabels = { ...labels, recent: "Recent", demos: "My Demos", "demos-class": "Demos: Class Showcase", "demos-professor": "Teacher's Demos" };
  if (push) {
    const params = new URLSearchParams(window.location.search);
    params.set("list", list);
    history.pushState({}, "", `/browse?${params}`);
  }
  localStorage.setItem(pickerListStorageKey ?? browseListStorageKey, list);
  title.textContent = browseLabels[list];
  const exportAllButton = document.getElementById("library-export-all");
  const libraryHeader = document.getElementById("library-header");
  const libraryFilter = document.getElementById("library-filter");
  if (libraryHeader) libraryHeader.hidden = false;
  if (libraryFilter) libraryFilter.hidden = layout !== "my" && layout !== "class";
  document.querySelector<HTMLButtonElement>('#library-filter [data-library-filter="group"]')!.hidden = layout === "class";
  document.querySelector<HTMLButtonElement>('#library-filter [data-library-filter="assignments"]')!.hidden = layout !== "class";
  if (exportAllButton) exportAllButton.hidden = demosOnly || layout !== "my" || new URLSearchParams(location.search).has("picker");
  status.textContent = "Loading…";
  container.replaceChildren();
  document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]").forEach((button) => {
    button.classList.toggle("active", button.dataset.list === list);
  });
  document.querySelectorAll<HTMLButtonElement>("#library-filter [data-library-filter]").forEach((button) => {
    button.classList.toggle("active", button.dataset.libraryFilter === filter);
  });
  document.querySelectorAll<HTMLElement>("[data-list-description]").forEach((description) => {
    description.hidden = description.dataset.listDescription !== list;
  });
  try {
    let sketches: BrowseEntry[];
    let recentDemoIds: string[] = [];
    try {
      const stored: unknown = JSON.parse(localStorage.getItem("shaderlibrary-recent-demos") ?? "[]");
      if (Array.isArray(stored)) recentDemoIds = stored.filter((value): value is string => typeof value === "string");
    } catch {}
    const recentDemos = list === "recent" && showDemoFeature && !new URLSearchParams(location.search).has("picker")
      ? (await Online.listDemos()).filter(demo => recentDemoIds.includes(demo.id)).sort((a, b) => recentDemoIds.indexOf(a.id) - recentDemoIds.indexOf(b.id)).slice(0, 10)
      : [];
    if (demosOnly) {
      const demos = (await Online.listDemos()).filter(demo => layout === "my" ? demo.owned : layout === "class" ? demo.visibility === "class" : demo.visibility === "professor");
      sketches = demos.map(demo => ({ ...demo, demo, purpose: null, isDraft: false, sourceSketchId: null, sourceSketchTitle: null, sourceSketchType: null, savedRevisionId: "", publicLink: demo.publicLink ?? null, hasPublicLink: demo.hasPublicLink ?? false, room: null }));
    } else {
      sketches = picker && (list === "my" || list === "class" || list === "professor")
        ? await Online.listSelectableSketches(list)
        : await Online.listSketches(list === "recent" ? "my" : list as Online.SketchList);
    }
    const categories = list === "rooms" ? [] : await Online.categories();
    const categoryOrder = categories.map((category) => category.id);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    if (requestId !== browseRequest) return;
    sketches.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    if (list === "rooms") {
      const own = sketches.filter((sketch) => sketch.owned);
      const teacher = sketches.filter((sketch) => !sketch.owned && sketch.visibility === "professor");
      const appendPartyGroup = (headingText: string, items: BrowseEntry[]) => {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = headingText;
        container.appendChild(heading);
        for (const sketch of items) {
          container.appendChild(card(sketch.title, [`Created by ${sketch.ownerName}`, relativeTime(sketch.savedAt)].join(" · "), sketch.thumbnailUrl, `/${sketch.demo ? "demo" : "sketch"}/${encodeURIComponent(sketch.shortId ?? sketch.id)}`, new Date(sketch.savedAt).toLocaleString(), sketch, undefined, sketch.owned, false, false, false, sketch.note, sketch.owned, !!sketch.demo, sketch.ownerName));
        }
      };
      if (teacher.length) appendPartyGroup("Class Party shaders", teacher);
      appendPartyGroup("My own collaborative shaders", own);
      status.textContent = sketches.length ? "" : "No collaborative shaders yet.";
      return;
    }
    const addGroupedCard = (sketch: BrowseEntry, smaller = false) => card(
      sketch.title,
      [sketch.ownerName, sketch.sectionName, smaller ? "" : relativeTime(sketch.savedAt)].filter(Boolean).join(" · "),
      sketch.thumbnailUrl,
      `/${sketch.demo ? "demo" : "sketch"}/${encodeURIComponent(sketch.shortId ?? sketch.id)}`,
      new Date(sketch.savedAt).toLocaleString(),
      smaller ? undefined : sketch,
      !smaller && layout === "my" && sketch.manageable && !new URLSearchParams(location.search).has("picker") ? () => void openSketchSettings(sketch.demo ?? sketch, () => void render(list), sketch.demo ? "demo" : "sketch") : undefined,
      layout !== "my" && sketch.owned,
      layout === "my" && sketch.owned && sketch.hasPublicLink,
      layout === "my" && sketch.owned && sketch.visibility === "class",
      smaller,
      sketch.note,
      sketch.owned,
      !!sketch.demo,
      sketch.ownerName,
      demosOnly,
      sketch.demo?.render?.aspect ?? 16 / 9,
      !demosOnly,
    );
    if (list === "recent") {
      const recentCards = document.createElement("div");
      recentCards.className = "library-recent";
      container.appendChild(recentCards);
      sketches.slice(0, 10).forEach((sketch) => recentCards.appendChild(addGroupedCard(sketch, true)));
      if (recentDemos.length) {
        const label = document.createElement("p");
        label.className = "library-category-heading";
        label.textContent = "Recently viewed demos";
        const demoCards = document.createElement("div");
        demoCards.className = "library-recent";
        container.append(label, demoCards);
        for (const demo of recentDemos) {
          demoCards.appendChild(card(demo.title, demo.ownerName, demo.thumbnailUrl, `/demo/${encodeURIComponent(demo.shortId ?? demo.id)}`, new Date(demo.savedAt).toLocaleString(), undefined, undefined, demo.owned, false, false, true, demo.note, demo.owned, true, demo.ownerName, false, demo.render?.aspect ?? 16 / 9));
        }
      }
      status.textContent = container.childElementCount ? "" : "No recent shaders yet.";
      return;
    }
    const savedSketches = layout === "my" ? sketches.filter((sketch) => !sketch.isDraft) : sketches;
    if (filter === "all") {
      savedSketches.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
      status.textContent = container.childElementCount ? "" : demosOnly ? "No demos here yet." : "No sketches here yet.";
      return;
    }
    if (filter === "assignments") {
      const uncategorized: BrowseEntry[] = [];
      const assignmentGroups = new Map<string, { assignment: number; section: string; items: BrowseEntry[] }>();
      const unresolved = savedSketches.filter((sketch) => sketchAssignmentNumber(sketch) === null && !isInClassSketch(sketch));
      const sourceAssignments = new Map(await Promise.all(unresolved.map(async (sketch) => {
        if (demosOnly) return [sketch.id, null] as const;
        try {
          const pack = await Online.loadSketch(sketch.id);
          return [sketch.id, assignmentNumber(pack.shader)] as const;
        } catch {
          return [sketch.id, null] as const;
        }
      })));
      if (requestId !== browseRequest) return;
      for (const sketch of savedSketches) {
        const assignment = sketchAssignmentNumber(sketch) ?? sourceAssignments.get(sketch.id) ?? null;
        if (assignment === null) {
          uncategorized.push(sketch);
          continue;
        }
        const section = sketch.sectionName?.trim() || "No section";
        const key = `${assignment}\u0000${sketch.sectionId ?? section}`;
        const group = assignmentGroups.get(key) ?? { assignment, section, items: [] };
        group.items.push(sketch);
        assignmentGroups.set(key, group);
      }
      const appendAssignmentGroup = (headingText: string, items: BrowseEntry[]) => {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = headingText;
        container.appendChild(heading);
        items.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
      };
      uncategorized.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
      [...assignmentGroups.values()]
        .sort((a, b) => b.assignment - a.assignment || a.section.localeCompare(b.section))
        .forEach((group) => appendAssignmentGroup(`Assignment ${group.assignment} · ${group.section}`, group.items));
      status.textContent = container.childElementCount ? "" : demosOnly ? "No demos here yet." : "No sketches here yet.";
      return;
    }
    const forkGroups = new Map<string, { title: string; id: string; type: Online.SketchSummary["sourceSketchType"]; items: BrowseEntry[] }>();
    const groups = new Map<string, BrowseEntry[]>();
    for (const sketch of savedSketches) {
      if (layout === "class" && sketch.sourceSketchId && sketch.sourceSketchTitle) {
        const key = `${sketch.sourceSketchType}:${sketch.sourceSketchId}`;
        if (!forkGroups.has(key)) forkGroups.set(key, {
          title: sketch.sourceSketchTitle,
          id: sketch.sourceSketchId,
          type: sketch.sourceSketchType,
          items: [],
        });
        forkGroups.get(key)!.items.push(sketch);
        continue;
      }
      const category = sketch.category.trim();
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category)!.push(sketch);
    }
    for (const items of groups.values()) items.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const appendCategoryGroup = (category: string, items: BrowseEntry[]) => {
      if (category || layout === "my" || layout === "class") {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = category ? categoryNames.get(category) ?? category : "";
        container.appendChild(heading);
      }
      items.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
    };
    if (layout === "class" && groups.has("")) {
      appendCategoryGroup("", groups.get("")!);
      groups.delete("");
    }
    if (layout === "class") {
      for (const group of [...forkGroups.values()].sort((a, b) => a.title.localeCompare(b.title))) {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        const sourceLink = document.createElement("a");
        sourceLink.href = sourceSketchHref(group.id, group.type);
        sourceLink.textContent = group.title;
        heading.append("Forks of ", sourceLink);
        container.appendChild(heading);
        group.items.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
      }
    }
    [...groups.entries()].sort(([a], [b]) => {
      if (!a) return -1;
      if (!b) return 1;
      const ai = categoryOrder.indexOf(a);
      const bi = categoryOrder.indexOf(b);
      return (ai < 0 ? categoryOrder.length : ai) - (bi < 0 ? categoryOrder.length : bi) || a.localeCompare(b);
    }).forEach(([category, items]) => appendCategoryGroup(category, items));
    status.textContent = container.childElementCount ? "" : demosOnly ? "No demos here yet." : "No sketches here yet.";
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

function selectedList(): BrowseList {
  const value = new URLSearchParams(window.location.search).get("list");
  if (pickerListStorageKey) {
    const list = value ?? localStorage.getItem(pickerListStorageKey);
    if (list === "professor" || (list === "class" && !hidePickerClassShowcase)) return list;
    return "my";
  }
  if (value && isDemoList(value) && !showDemoFeature) return "my";
  if (value === "recent" || value === "my" || value === "class" || value === "professor" || value === "rooms" || value === "demos" || value === "demos-class" || value === "demos-professor") return value;
  const stored = localStorage.getItem(browseListStorageKey);
  if (stored && isDemoList(stored) && !showDemoFeature) return "my";
  return stored === "recent" || stored === "my" || stored === "class" || stored === "professor" || stored === "rooms" || stored === "demos" || stored === "demos-class" || stored === "demos-professor" ? stored : "my";
}

function filterStorageKey(list: BrowseList): string {
  return list === "my" ? browseFilterStorageKey : `${browseFilterStorageKey}-${list}`;
}

function selectedFilter(list: BrowseList): BrowseFilter {
  const layout = layoutList(list);
  if (layout === "professor") return "group";
  const value = localStorage.getItem(filterStorageKey(list));
  if (layout === "class" && value === "group") return "all";
  if (value === "assignments" && layout !== "class") return layout === "my" ? "all" : "group";
  return value === "all" || value === "group" || value === "assignments" ? value : layout === "my" || layout === "class" ? "all" : "group";
}

type StudioBrowseList = "space" | "my" | "recent" | "demos" | "rooms" | `group:${string}`;

function studioBrowseList(): StudioBrowseList {
  const list = new URLSearchParams(location.search).get("list");
  if (list?.startsWith("group:")) return `group:${list.slice(6)}`;
  return list === "my" || list === "recent" || list === "demos" || list === "rooms" ? list : "space";
}

async function initStudioBrowse(user: Online.OnlineUser) {
  const did = user.did!;
  document.body.classList.add("studio-browse");
  document.getElementById("header-space")!.hidden = false;
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  const requested = new URLSearchParams(location.search).get("space");
  const cachedTitle = selectedStudioTitle(did, requested ?? undefined);
  if (cachedTitle) showStudioTitle(cachedTitle);
  const picker = new URLSearchParams(location.search).get("picker");
  const inPicker = !!picker && window.parent !== window;
  for (const id of ["browse-new-room", "library-export-all"]) document.getElementById(id)!.hidden = true;
  if (user.role === "admin" && !inPicker) document.getElementById("header-library")!.hidden = false;
  if (inPicker) {
    for (const id of ["browse-create-actions", "header-new", "header-space"]) document.getElementById(id)!.hidden = true;
    document.addEventListener("click", event => {
      const link = (event.target as Element).closest<HTMLAnchorElement>("#library-sketches a");
      const match = link && new URL(link.href).pathname.match(/^\/sketch\/([^/]+)$/);
      if (!match) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.parent.postMessage({ type: "demo-sketch-selection", picker, sketchId: decodeURIComponent(match[1]) }, location.origin);
    }, true);
  }
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]"));
  for (const tab of tabs) tab.hidden = !(inPicker ? ["space", "my"] : ["space", "my", "recent", "demos", "rooms"]).includes(tab.dataset.list!);
  const demoTab = tabs.find(tab => tab.dataset.list === "demos");
  if (demoTab?.lastChild) demoTab.lastChild.textContent = "Space Demos";
  document.getElementById("browse-page")!.removeAttribute("data-loading");
  const action = document.querySelector<HTMLButtonElement>("#browse-new")!;
  const headerAction = document.querySelector<HTMLAnchorElement>("#header-new")!;
  const status = document.getElementById("library-status")!;
  const container = document.getElementById("library-sketches")!;
  let selected: Studio | undefined;
  let sketches: Online.SketchSummary[] | undefined;
  let groups: StudioGroup[] = [];
  let demos: Online.DemoRecord[] = [];
  let galleryComplete = false;
  let demosLoaded = false;
  let demosStarted = false;
  let demoError = "";
  let groupError = "";
  let displayed: Online.SketchSummary[] = [];
  const exportButton = document.querySelector<HTMLButtonElement>("#library-export-all")!;
  exportButton.textContent = "Export Shaders…";
  exportButton.onclick = () => openExportPopup(studioBrowseList() === "demos" ? { demos } : { sketches: displayed });
  const descriptions = document.querySelectorAll<HTMLElement>("[data-list-description]");

  function render(list: StudioBrowseList) {
    if (list === "demos" && selected && !demosStarted && !inPicker) {
      demosStarted = true;
      void Online.listDemos(undefined, selected.uri).then(result => { demos = result ?? []; demosLoaded = true; })
        .catch(error => { demoError = error instanceof Error ? error.message : String(error); })
        .finally(() => { if (studioBrowseList() === "demos") render("demos"); });
    }
    const group = groups.find(item => list === `group:${item.id}`);
    if (sketches && list.startsWith("group:") && !group) list = "space";
    for (const tab of tabs) {
      const active = tab.dataset.list === list;
      tab.classList.toggle("active", active);
      if (!tab.hidden) tab.setAttribute("aria-pressed", String(active));
    }
    for (const description of descriptions) description.hidden = description.dataset.listDescription !== list;
    if (!selected || !sketches) return;
    const recent = recentStudioSketches(did, selected.uri);
    const rows = list === "my" ? sketches.filter(sketch => sketch.owned)
      : list === "recent" ? sketches.filter(sketch => recent.includes(sketch.id)).sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id))
      : list === "rooms" ? sketches.filter(sketch => sketch.purpose === "party")
      : group ? sketches.filter(sketch => group.sketches.includes(sketch.id)) : sketches;
    displayed = rows;
    document.getElementById("library-header")!.hidden = false;
    exportButton.textContent = list === "demos" ? "Export Demos…" : "Export Shaders…";
    exportButton.hidden = inPicker || (list === "demos" ? !demos.length : !galleryComplete || !rows.length);
    if (list === "demos" && !inPicker) {
      container.replaceChildren(...demos.map(demo => card(
        demo.title, [demo.ownerName, relativeTime(demo.savedAt)].join(" · "), demo.thumbnailUrl,
        `/demo/${encodeURIComponent(demo.id)}`, new Date(demo.savedAt).toLocaleString(), undefined,
        demo.manageable ? () => void openSketchSettings(demo, () => location.reload(), "demo") : undefined,
        demo.owned, false, false, true, demo.note, demo.owned, true, demo.ownerName, demo.editable, demo.render?.aspect ?? 16 / 9,
      )));
      status.textContent = demoError || (!demosLoaded ? "Loading demos…" : demos.length ? "" : "No demos in this Space yet.");
      return;
    }
    container.replaceChildren(...rows.map(sketch => card(
      sketch.title, [sketch.ownerName, relativeTime(sketch.savedAt)].join(" · "), sketch.thumbnailUrl,
      `/sketch/${encodeURIComponent(sketch.id)}`, new Date(sketch.savedAt).toLocaleString(), sketch,
      sketch.manageable ? () => void openSketchSettings(sketch, () => location.reload()) : undefined,
      sketch.owned, false, false, false, sketch.note, sketch.owned,
    )));
    status.textContent = groupError || (rows.length ? "" : group ? "No shaders in this Group yet." : list === "recent" ? "No recently viewed shaders in this Space."
      : list === "my" ? "You haven’t created any shaders in this Space." : "No shaders in this Space yet.");
  }

  function wireTab(tab: HTMLButtonElement) {
    tab.onclick = () => {
      const list = tab.dataset.list as StudioBrowseList;
      const url = new URL(location.href);
      if (list === "space") url.searchParams.delete("list");
      else url.searchParams.set("list", list);
      if (url.href !== location.href) history.pushState(null, "", url);
      render(list);
    };
  }
  for (const tab of tabs) if (!tab.hidden) wireTab(tab);
  window.addEventListener("popstate", () => render(studioBrowseList()));
  render(studioBrowseList());

  try {
    type FirstPage = { studio: Studio; sketches: Online.SketchSummary[]; cursor?: string };
    const loadPage = (uri: string) => studioApi<FirstPage>(`/browse?${studioQuery(uri)}`);
    const remembered = requested ?? selectedStudio(did);
    let first = remembered ? await loadPage(remembered).catch(() => undefined) : undefined;
    if (!first) {
      const { spaces } = await studioApi<{ spaces: Studio[] }>();
      const fallback = resolveStudio(spaces, did, requested);
      if (fallback) first = await loadPage(fallback.uri);
    }
    const studio = first?.studio;
    if (!studio || !first) {
      const link = document.createElement("a");
      link.href = "/spaces";
      link.textContent = "Create a Space or open an invitation";
      status.replaceChildren(link);
      container.replaceChildren();
      return;
    }

    selected = studio;
    chooseStudio(did, selected);
    const space = selected.uri;
    if (!inPicker) {
      const newDemo = document.querySelector<HTMLButtonElement>("#browse-new-demo")!;
      newDemo.hidden = false;
      newDemo.onclick = () => location.assign(`/new-demo?${studioQuery(space)}`);
      const party = document.querySelector<HTMLButtonElement>("#browse-new-room")!;
      party.hidden = !selected.owned;
      party.onclick = () => void newShader(true);
    }
    const newShader = async (party = false) => {
      action.disabled = true;
      try {
        const { sketch } = await studioApi<{ sketch: Online.SketchSummary }>("/sketches", "POST", {
          space, title: party ? "Untitled Party Shader" : "Untitled Shader", shader: defaultShaderSource, tweaks: defaultTweaks,
          ...(party ? { purpose: "party" } : {}),
        });
        location.assign(`/sketch/${encodeURIComponent(sketch.id)}`);
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : String(error);
        action.disabled = false;
      }
    };
    action.disabled = false;
    action.onclick = () => void newShader();
    headerAction.href = `/browse?${studioQuery(space, { new: "1" })}`;
    headerAction.onclick = event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (!action.disabled) void newShader();
    };
    if (new URLSearchParams(location.search).get("new") === "1") {
      const url = new URL(location.href);
      url.searchParams.delete("new");
      history.replaceState(null, "", url);
      await newShader();
      if (action.disabled) return;
    }

    sketches = first.sketches;
    render(studioBrowseList());
    const [, groupData] = await Promise.all([
      listStudioGallery(space, did, first).then(result => {
        galleryComplete = true;
        sketches = result;
        render(studioBrowseList());
      }),
      studioApi<{ groups: StudioGroup[] }>(`/groups?${studioQuery(space)}`).catch(error => {
        groupError = `Groups could not load. ${error instanceof Error ? error.message : String(error)}`;
        return { groups: [] };
      }),
    ]);
    groups = groupData.groups ?? [];
    for (const group of groups) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.dataset.list = `group:${group.id}`;
      tab.textContent = group.title;
      wireTab(tab);
      tabs.push(tab);
      document.getElementById("library-tabs")!.append(tab);
    }
    render(studioBrowseList());
  } catch (error) {
    container.replaceChildren();
    status.textContent = error instanceof Error ? error.message : String(error);
  } finally {
    container.removeAttribute("aria-busy");
  }
}

export async function initBrowse(): Promise<void> {
  initBrowseSides();
  document.getElementById("library-sketches")!.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>(".library-card-demo a");
    if (!link || !new URL(link.href).pathname.match(/^\/demo\/[^/]+\/?$/)) return;
    const card = link.closest<HTMLElement>(".library-card-demo")!;
    if (card.dataset.demoEditor === "true" && selectedList() === "demos") return;
    event.preventDefault();
    openDemoPlayback(link.href, card.dataset.demoTitle ?? "", card.dataset.demoAuthor ?? "", Number(card.dataset.demoAspect) || 16 / 9, card.classList.contains("library-card-owned"));
  });
  const user = await requireUser();
  if (user.studio) {
    await initStudioBrowse(user);
    return;
  }
  document.getElementById("browse-page")!.removeAttribute("data-loading");
  document.getElementById("library-sketches")!.removeAttribute("aria-busy");
  document.querySelector<HTMLButtonElement>("#browse-new")!.disabled = false;
  browseIsAdmin = user.role === "admin";
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}features.json`);
    showDemoFeature = response.ok && (await response.json()).showDemoFeature === true;
  } catch {
    showDemoFeature = false;
  }
  document.querySelector("shader-library")?.removeAttribute("hidden");
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("browse-user-name")!.textContent = user.displayName;
  document.getElementById("library-export-all")!.addEventListener("click", () => openExportPopup());
  document.getElementById("header-admin")!.hidden = user.role !== "admin";
  document.getElementById("header-library")!.hidden = user.role !== "admin";
  document.getElementById("browse-new-room")!.hidden = user.role !== "admin";
  const picker = new URLSearchParams(window.location.search).get("picker");
  pickerListStorageKey = picker ? `shaderlibrary-demo-picker-list:${user.username}` : null;
  hidePickerClassShowcase = !!picker && user.role === "visitor";
  if (hidePickerClassShowcase) document.querySelector<HTMLButtonElement>('#library-tabs [data-list="class"]')!.hidden = true;
  for (const element of document.querySelectorAll<HTMLElement>("#library-tabs [data-demo-navigation]")) element.hidden = !showDemoFeature || !!picker;
  if (picker && window.parent !== window) {
    document.getElementById("browse-create-actions")!.hidden = true;
    for (const id of ["header-new", "header-admin", "header-library"]) document.getElementById(id)!.hidden = true;
    for (const list of ["rooms", "recent"]) document.querySelector<HTMLButtonElement>(`#library-tabs [data-list="${list}"]`)!.hidden = true;
    document.querySelector<HTMLButtonElement>('[data-list="demos"]')!.hidden = true;
    document.addEventListener("click", event => {
      const link = (event.target as Element).closest<HTMLAnchorElement>("#library-sketches a");
      const match = link && new URL(link.href).pathname.match(/^\/sketch\/([^/]+)$/);
      if (!match) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.parent.postMessage({ type: "demo-sketch-selection", picker, sketchId: decodeURIComponent(match[1]) }, window.location.origin);
    }, true);
  }
  document.getElementById("browse-new-demo")!.hidden = !showDemoFeature || !!picker;
  document.getElementById("browse-new-demo")!.addEventListener("click", () => {
    if (showDemoFeature) window.location.href = "/new-demo";
  });
  document.getElementById("header-menu")!.addEventListener("click", () => void render("my"));
  document.getElementById("header-browse")!.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void render("my");
  });
  document.getElementById("header-new")!.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void createSketch();
  });
  document.getElementById("browse-new")!.addEventListener("click", () => void createSketch());
  document.getElementById("browse-new-room")!.addEventListener("click", () => void createPartySketch());
  document.getElementById("header-admin")!.addEventListener("click", () => {
    window.location.href = "/admin";
  });
  document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]").forEach((button) => {
    button.addEventListener("click", () => void render(button.dataset.list as BrowseList));
  });
  document.querySelectorAll<HTMLButtonElement>("#library-filter [data-library-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      const filter = button.dataset.libraryFilter as BrowseFilter;
      const list = selectedList();
      localStorage.setItem(filterStorageKey(list), filter);
      void render(list);
    });
  });
  window.addEventListener("popstate", () => {
    void render(selectedList(), false);
    void syncDemoPlayback();
  });
  await render(selectedList(), window.location.pathname === "/");
  await syncDemoPlayback();
  if (new URLSearchParams(window.location.search).get("new") === "1") void createSketch();
}
