import type { StudioGroup } from "../studioGroups";
import { applyStudioHeader, recentStudioSketches, studioApi, studioQuery, type Studio } from "./studioNavigation";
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
import { createBrowseManage } from "./browseManage";
import { initBrowseSides } from "./browseSides";

async function openSketchSettings(sketch: Online.SketchSummary | Online.DemoRecord, onSaved: () => void, kind: "sketch" | "demo" = "sketch"): Promise<void> {
  let user = browseUser;
  let { sections, categories, classes } = browseSettings;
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
  settings.inert = true;
  form.setAttribute("aria-busy", "true");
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
  exportShader.hidden = !sketch.owned && user.role !== "admin";
  exportShader.disabled = true;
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
  remove.disabled = true;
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
      studio: user?.studio,
      purpose: "purpose" in sketch ? sketch.purpose : null,
      publicLink: sketch.publicLink ?? null,
      id: sketch.id,
      editable: sketch.editable,
      historical: false,
      isAdmin: user?.role === "admin",
      isVisitor: user?.role === "visitor",
      canSetEditableBy: sketch.manageable && (!user?.studio || kind === "sketch"),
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
  try {
    if (browseSpace) {
      ({ user, sections, categories, classes } = await Online.classroomContext(browseSpace.uri));
    } else {
      const [currentUser, currentSections, currentCategories, currentClasses] = await Promise.all([
        Online.me(), Online.sections(), Online.categories(), Online.classes(),
      ]);
      if (!currentUser) {
        dialog.close();
        return;
      }
      user = currentUser;
      sections = currentSections;
      categories = currentCategories;
      classes = currentClasses;
    }
    if (!dialog.open) return;
    browseSettings = { sections, categories, classes };
    renderFields();
    sync();
    settings.inert = false;
    exportShader.hidden = !sketch.owned && user.role !== "admin";
    exportShader.disabled = false;
    remove.disabled = false;
  } catch (cause) {
    if (!dialog.open) return;
    exportStatus.textContent = cause instanceof Error ? cause.message : String(cause);
    exportStatus.hidden = false;
  } finally {
    form.removeAttribute("aria-busy");
  }
}

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me(false).catch(() => null);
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
  source?: Pick<Online.SketchSummary, "sourceSketchId" | "sourceSketchTitle" | "sourceSketchType" | "provenance">,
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
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.src = thumbnail;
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
  nameLink.title = title;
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
    sourceLink.title = [source.sourceSketchTitle, source.provenance?.[0]?.ownerName].filter(Boolean).join(" · ");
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

function syncDemoPlayback(): void {
  const id = new URLSearchParams(location.search).get("demo");
  if (demoPlaybackDialog?.dataset.demoId === id) return;
  const previousDialog = demoPlaybackDialog;
  demoPlaybackDialog = null;
  previousDialog?.close();
  if (!id || new URLSearchParams(location.search).has("picker")) return;
  openDemoPlayback(`/demo/${encodeURIComponent(id)}`);
}

function openDemoPlayback(href: string, title?: string, author = "", aspect = 16 / 9, owned = false): void {
  const previousDialog = demoPlaybackDialog;
  demoPlaybackDialog = null;
  previousDialog?.close();
  const demoId = decodeURIComponent(new URL(href, location.href).pathname.split("/").filter(Boolean).pop()!);
  const browseUrl = new URL(location.href);
  browseUrl.searchParams.set("demo", demoId);
  if (title !== undefined) history.pushState({}, "", browseUrl);
  const dialog = document.createElement("dialog");
  dialog.className = "popup demo-playback-popup";
  dialog.dataset.demoId = demoId;
  demoPlaybackDialog = dialog;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "CLOSE";
  const heading = document.createElement("h2");
  heading.textContent = title === undefined ? "" : `${title} by ${author}`;
  const headerActions = document.createElement("div");
  headerActions.className = "popup-header-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "button-dark";
  const icon = document.createElement("span");
  icon.className = "icon-label";
  icon.dataset.icon = "pencil";
  const editLabel = document.createTextNode(owned ? "EDIT DEMO" : "SHOW IN EDITOR");
  edit.append(icon, editLabel);
  edit.disabled = title === undefined;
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
  const lookup = new AbortController();
  const loadDemo = () => Online.loadDemo(demoId, null, null, { signal: lookup.signal });
  const addShare = (demoRequest: Promise<Online.DemoRecord>) => {
    let publicLink: string | null = null;
    const share = document.createElement("button");
    share.type = "button";
    share.textContent = "MAKE PUBLIC LINK";
    share.disabled = true;
    const updateShareLabel = () => { share.textContent = publicLink ? "COPY PUBLIC LINK" : "MAKE PUBLIC LINK"; };
    void demoRequest.then(demo => {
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
    headerActions.insertBefore(share, close);
  };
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
  masterPlayer.setAttribute("aria-label", title ?? frame.title);
  const preference = `${site.slug}-demo-playback-mode`;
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
    const url = new URL(href, location.href);
    url.searchParams.set("kiosk", "");
    url.searchParams.set("realtime", "");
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
  const loadPlayback = async (id: string) => {
    const token = new URL(href, location.href).searchParams.get("public");
    const result = await fetchDemoPlayback(id, token, lookup.signal).catch(() => null);
    if (!dialog.open || lookup.signal.aborted) return;
    videoUrl = result?.url ?? null;
    masterUrl = result?.masterUrl ?? null;
    const savedMode = sessionStorage.getItem(preference);
    setMode(savedMode === "realtime" || savedMode === "best" ? savedMode : "video");
  };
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
      if (browseUrl.searchParams.get("demo") === dialog.dataset.demoId) {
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
  if (title === undefined) {
    realtime.disabled = true;
    const demoRequest = loadDemo();
    void demoRequest.then(demo => {
      if (!dialog.open || lookup.signal.aborted) return;
      const canonicalId = demo.shortId ?? demo.id;
      href = `/demo/${encodeURIComponent(canonicalId)}`;
      const currentUrl = new URL(location.href);
      if (currentUrl.searchParams.get("demo") === demoId && canonicalId !== demoId) {
        currentUrl.searchParams.set("demo", canonicalId);
        history.replaceState(history.state, "", currentUrl);
        dialog.dataset.demoId = canonicalId;
      }
      heading.textContent = `${demo.title} by ${demo.ownerName}`;
      masterPlayer.setAttribute("aria-label", demo.title);
      aspect = demo.render?.aspect ?? 16 / 9;
      editLabel.data = demo.owned ? "EDIT DEMO" : "SHOW IN EDITOR";
      edit.disabled = realtime.disabled = false;
      if (demo.owned || browseIsAdmin) addShare(demoRequest);
      fit();
      void loadPlayback(canonicalId);
    }).catch(cause => {
      if (!dialog.open || lookup.signal.aborted) return;
      heading.textContent = cause instanceof Error ? cause.message : String(cause);
    });
  } else {
    if (owned || browseIsAdmin) addShare(loadDemo());
    void loadPlayback(demoId);
  }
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
  window.location.href = browseSpace ? `/new-shader?${studioQuery(browseSpace.uri)}` : "/new-shader";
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
      ...(browseSpace ? { purpose: "party" as const } : {}),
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
type BrowseFilter = "all" | "group" | "list" | "assignments";
type BrowseList = Online.SketchList | "recent" | "demos" | "demos-class" | "demos-professor" | `group:${string}`;
let browseSpace: Studio | undefined;
let initialCategories: Online.CategoryRecord[] | undefined;
let browseUser: Online.OnlineUser;
let browseSettings: Pick<Online.ClassroomContext, "sections" | "categories" | "classes"> = {
  sections: [], categories: [], classes: [],
};
let browseGroups: StudioGroup[] = [];
type BrowseEntry = Online.SketchSummary & { demo?: Online.DemoRecord };
const isDemoList = (list: string) => list === "demos" || list === "demos-class" || list === "demos-professor";
const layoutList = (list: BrowseList) => list === "demos" ? "my" : list === "demos-class" ? "class" : list === "demos-professor" ? "professor" : list;

function assignmentNumber(value: string): number | null {
  const match = value.match(/(?:^|[^a-z0-9])(?:assignment|week|wk|w|hw)[\s_:#-]*0*(\d{1,2})(?!\d)/i);
  return match ? Number(match[1]) : null;
}

function sketchAssignmentNumber(sketch: Online.SketchSummary): number | null {
  if (sketch.category.trim().toLowerCase() === "inclass") return null;
  for (const value of [...(sketch.provenance ?? []).slice().reverse().map(source => source.title), sketch.category, sketch.sourceSketchTitle ?? "", sketch.title]) {
    const number = assignmentNumber(value);
    if (number !== null) return number;
  }
  return null;
}

function isInClassSketch(sketch: Online.SketchSummary): boolean {
  return sketch.category.trim().toLowerCase() === "inclass";
}

type ManageList = "my" | "demos";
const manageViews = new Map<ManageList, ReturnType<typeof createBrowseManage>>();
let activeManageList: ManageList | undefined;

function currentManageView() {
  return activeManageList ? manageViews.get(activeManageList) : undefined;
}

function syncManageView() {
  const view = currentManageView();
  const save = document.querySelector<HTMLButtonElement>("#library-manage-save")!;
  const reset = document.querySelector<HTMLButtonElement>("#library-manage-reset")!;
  const mount = document.getElementById("library-manage-list")!;
  const showingList = activeManageList !== undefined;
  save.disabled = reset.disabled = !view?.dirty || view.busy;
  document.getElementById("library-manage-actions")!.hidden = !showingList;
  mount.hidden = !showingList;
  if (mount.firstElementChild !== (view?.element ?? null)) {
    if (view) mount.replaceChildren(view.element);
    else mount.replaceChildren();
    mount.scrollTop = 0;
  }
  document.getElementById("library-sketches")!.hidden = showingList;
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
  const browseLabels = { ...labels, recent: "Recently Viewed", demos: "My Demos", "demos-class": "Demos: Class Showcase", "demos-professor": "Teacher's Demos" };
  if (push) {
    const params = new URLSearchParams(window.location.search);
    if (browseSpace) params.set("space", browseSpace.uri);
    params.delete("new");
    params.set("list", list);
    history.pushState({}, "", `/browse?${params}`);
  }
  localStorage.setItem(pickerListStorageKey ?? browseListStorageKey, list);
  const group = list.startsWith("group:") ? browseGroups.find(item => list === `group:${item.id}`) : undefined;
  const groupControl = document.querySelector<HTMLSelectElement>("#browse-custom-groups");
  if (groupControl) groupControl.value = group ? list : "";
  title.textContent = group?.title ?? browseLabels[list as keyof typeof browseLabels] ?? "Custom group";
  const exportAllButton = document.getElementById("library-export-all");
  const libraryHeader = document.getElementById("library-header");
  const libraryFilter = document.getElementById("library-filter");
  if (libraryHeader) libraryHeader.hidden = false;
  const availableManageList = !picker && (list === "my" || list === "demos") ? list : undefined;
  activeManageList = filter === "list" ? availableManageList : undefined;
  syncManageView();
  if (libraryFilter) libraryFilter.hidden = layout !== "my" && layout !== "class";
  document.querySelector<HTMLButtonElement>('#library-filter [data-library-filter="list"]')!.hidden = !availableManageList;
  document.querySelector<HTMLButtonElement>('#library-filter [data-library-filter="group"]')!.hidden = layout === "class" && !browseSpace;
  document.querySelector<HTMLButtonElement>('#library-filter [data-library-filter="assignments"]')!.hidden = layout !== "class";
  if (exportAllButton) exportAllButton.hidden = layout !== "my" || picker;
  status.textContent = "Loading…";
  container.replaceChildren();
  document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]").forEach((button) => {
    button.classList.toggle("active", button.dataset.list === list);
  });
  document.querySelectorAll<HTMLButtonElement>("#library-filter [data-library-filter]").forEach((button) => {
    const active = button.dataset.libraryFilter === filter;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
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
    const recentDemos = list === "recent" && recentDemoIds.length > 0 && showDemoFeature && !new URLSearchParams(location.search).has("picker")
      ? (await Online.listDemos()).filter(demo => recentDemoIds.includes(demo.id)).sort((a, b) => recentDemoIds.indexOf(a.id) - recentDemoIds.indexOf(b.id)).slice(0, 10)
      : [];
    if (demosOnly) {
      const demos = (await Online.listDemos()).filter(demo => layout === "my" ? demo.owned : layout === "class" ? demo.visibility === "class" : demo.visibility === "professor");
      sketches = demos.map(demo => ({ ...demo, demo, purpose: null, isDraft: false, sourceSketchId: null, sourceSketchTitle: null, sourceSketchType: null, savedRevisionId: "", publicLink: demo.publicLink ?? null, hasPublicLink: demo.hasPublicLink ?? false, room: null }));
    } else {
      if (browseSpace && (list === "recent" || group)) {
        const ids = group ? group.sketches : recentStudioSketches(browseUser.did!, browseSpace.uri);
        const rows = await Promise.all(ids.slice(0, group ? ids.length : 10).map(id => Online.loadSketch(id).catch(() => null)));
        sketches = rows.filter(row => row !== null).filter(row => !group || row.owned || row.visibility !== "private");
      } else {
        sketches = picker && (list === "my" || list === "class" || list === "professor")
          ? await Online.listSelectableSketches(list)
          : await Online.listSketches(list === "recent" ? "my" : list as Online.SketchList);
      }
    }
    const [categories, classes] = await Promise.all([
      list === "rooms" ? [] : initialCategories ?? Online.categories(),
      filter === "list" && availableManageList && browseUser.role === "admin"
        ? (browseSpace ? browseSettings.classes : Online.classes())
        : [],
    ]);
    initialCategories = undefined;
    if (list !== "rooms" && requestId === browseRequest) browseSettings.categories = categories;
    const categoryOrder = categories.map((category) => category.id);
    const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
    if (requestId !== browseRequest) return;
    if (!browseSpace || list !== "recent" && !group) sketches.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    if (activeManageList) {
      const owned = sketches.filter(sketch => sketch.owned).map(sketch => sketch.demo ?? sketch);
      const view = currentManageView();
      if (!view?.dirty && !view?.busy) {
        manageViews.set(activeManageList, createBrowseManage(owned, demosOnly ? "demo" : "sketch", categories, classes, browseUser, syncManageView));
      }
      status.textContent = owned.length ? "" : demosOnly ? "No demos here yet." : "No sketches here yet.";
      syncManageView();
      return;
    }
    if (list === "rooms") {
      const own = sketches.filter((sketch) => sketch.owned);
      const teacher = sketches.filter((sketch) => !sketch.owned);
      const appendPartyGroup = (headingText: string, items: BrowseEntry[]) => {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = headingText;
        container.appendChild(heading);
        for (const sketch of items) {
          container.appendChild(card(sketch.title, [`Created by ${sketch.ownerName}`, relativeTime(sketch.savedAt)].join(" · "), sketch.thumbnailUrl, `/${sketch.demo ? "demo" : "sketch"}/${encodeURIComponent(sketch.shortId ?? sketch.id)}`, new Date(sketch.savedAt).toLocaleString(), sketch,
            sketch.manageable ? () => void openSketchSettings(sketch, () => void render(list)) : undefined,
            sketch.owned, sketch.hasPublicLink, sketch.visibility === "class", false, sketch.note, sketch.owned, !!sketch.demo, sketch.ownerName));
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
      !smaller && sketch.manageable && !new URLSearchParams(location.search).has("picker") ? () => void openSketchSettings(sketch.demo ?? sketch, () => void render(list), sketch.demo ? "demo" : "sketch") : undefined,
      layout !== "my" && sketch.owned,
      sketch.hasPublicLink,
      sketch.visibility === "class",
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
      status.textContent = sketches.length || recentDemos.length ? "" : "No recent shaders yet.";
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
  if (value?.startsWith("group:") && browseGroups.some(group => value === `group:${group.id}`)) return `group:${value.slice(6)}`;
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
  if (value === "list" && (list === "my" || list === "demos") && !pickerListStorageKey) return "list";
  if (!browseSpace && layout === "class" && value === "group") return "all";
  if (browseSpace && !value && (layout === "my" || layout === "class")) return "group";
  if (value === "assignments" && layout !== "class") return layout === "my" ? "all" : "group";
  return value === "all" || value === "group" || value === "assignments" ? value : layout === "my" || layout === "class" ? "all" : "group";
}

export async function initBrowse(): Promise<void> {
  document.getElementById("library-sketches")!.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>(".library-card-demo a");
    if (!link || !new URL(link.href).pathname.match(/^\/demo\/[^/]+\/?$/)) return;
    const card = link.closest<HTMLElement>(".library-card-demo")!;
    if (card.dataset.demoEditor === "true" && selectedList() === "demos") return;
    event.preventDefault();
    openDemoPlayback(link.href, card.dataset.demoTitle ?? "", card.dataset.demoAuthor ?? "", Number(card.dataset.demoAspect) || 16 / 9, card.classList.contains("library-card-owned"));
  });
  let user = await requireUser();
  const params = new URLSearchParams(location.search);
  const groupsTab = document.querySelector<HTMLSelectElement>("#browse-custom-groups");
  let loadGroups: Promise<void> | undefined;
  if (user.studio && user.did) {
    document.getElementById("header-space")!.hidden = false;
    try {
      const context = await Online.selectedClassroom(user.did, params.get("space"));
      if (!context) {
        location.replace("/spaces");
        return;
      }
      user = context.user;
      browseSpace = context.studio;
      initialCategories = context.categories;
      browseSettings = { sections: context.sections, categories: context.categories, classes: context.classes };
      applyStudioHeader(user, browseSpace);
      if (!params.has("picker")) {
        loadGroups = (async () => {
          const result = await studioApi<{ groups: StudioGroup[] }>(`/groups?${studioQuery(browseSpace.uri)}`).catch(() => ({ groups: [] }));
          browseGroups = result.groups;
          if (groupsTab && browseGroups.length) {
            groupsTab.hidden = false;
            for (const group of browseGroups) {
              const option = new Option(group.title, `group:${group.id}`);
              groupsTab.appendChild(option);
            }
            groupsTab.addEventListener("change", () => {
              if (groupsTab.value.startsWith("group:")) void render(groupsTab.value as BrowseList);
            });
          }
        })();
      }
    } catch (error) {
      document.getElementById("browse-page")!.removeAttribute("data-loading");
      document.getElementById("library-sketches")!.removeAttribute("aria-busy");
      document.getElementById("library-sketches")!.replaceChildren();
      document.getElementById("library-status")!.textContent = error instanceof Error ? error.message : String(error);
      return;
    }
  }
  browseUser = user;
  window.addEventListener("classroom-profile-change", event => {
    browseUser = (event as CustomEvent<Online.OnlineUser>).detail;
    document.getElementById("browse-user-name")!.textContent = browseUser.displayName;
    void render(selectedList(), false);
  });
  document.getElementById("browse-page")!.removeAttribute("data-loading");
  document.getElementById("library-sketches")!.removeAttribute("aria-busy");
  document.querySelector<HTMLButtonElement>("#browse-new")!.disabled = user.studio === true && user.role === "visitor";
  browseIsAdmin = user.role === "admin";
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}features.json`);
    showDemoFeature = response.ok && (await response.json()).showDemoFeature === true;
  } catch {
    showDemoFeature = false;
  }
  if (browseSpace) showDemoFeature = true;
  document.querySelector("shader-library")?.removeAttribute("hidden");
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("browse-user-name")!.textContent = user.displayName;
  document.getElementById("library-manage-save")!.onclick = () => void currentManageView()?.save();
  document.getElementById("library-manage-reset")!.onclick = () => currentManageView()?.reset();
  document.getElementById("library-export-all")!.addEventListener("click", () => openExportPopup());
  document.getElementById("header-admin")!.hidden = user.role !== "admin" || (!!browseSpace && !user.spaceOwner);
  document.getElementById("header-library")!.hidden = user.role !== "admin";
  document.getElementById("browse-new-room")!.hidden = user.role !== "admin" || (!!browseSpace && !user.spaceOwner);
  const picker = new URLSearchParams(window.location.search).get("picker");
  pickerListStorageKey = picker ? `shaderlibrary-demo-picker-list:${user.username}` : null;
  hidePickerClassShowcase = !!picker && user.role === "visitor";
  if (hidePickerClassShowcase) document.querySelector<HTMLButtonElement>('#library-tabs [data-list="class"]')!.hidden = true;
  for (const element of document.querySelectorAll<HTMLElement>("#library-tabs [data-demo-navigation]")) element.hidden = !showDemoFeature || !!picker;
  if (picker && window.parent !== window) {
    document.getElementById("browse-create-actions")!.hidden = true;
    for (const id of ["header-new", "header-admin", "header-library", "header-showcase", "header-space"]) document.getElementById(id)!.hidden = true;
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
  document.getElementById("browse-new-demo")!.hidden = !showDemoFeature || !!picker || user.studio === true && user.role === "visitor";
  document.getElementById("browse-new-demo")!.addEventListener("click", () => {
    if (showDemoFeature) window.location.href = browseSpace ? `/new-demo?${studioQuery(browseSpace.uri)}` : "/new-demo";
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
    window.location.href = browseSpace ? `/admin?${studioQuery(browseSpace.uri)}` : "/admin";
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
    syncDemoPlayback();
  });
  syncDemoPlayback();
  if (params.get("list")?.startsWith("group:")) await loadGroups;
  await render(selectedList(), window.location.pathname === "/");
  if (typeof requestIdleCallback === "function") requestIdleCallback(initBrowseSides);
  else requestAnimationFrame(initBrowseSides);
  if (new URLSearchParams(window.location.search).get("new") === "1") void createSketch();
}
