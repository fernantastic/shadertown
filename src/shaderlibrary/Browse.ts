import * as Online from "../online";
import { randomUUID } from "../uuid";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import defaultTweaks from "./assets/default/tweaks.json";
import commonShaderSource from "./includes/common.frag?raw";
import { makeZip } from "../zip";
import { galleryExportHtml, sketchExportHtml } from "../exportHtml";

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me().catch(() => null);
  if (existing) {
    return existing;
  }
  window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`);
  return new Promise(() => {});
}

function card(
  title: string,
  detail: string,
  thumbnail: string | null,
  href: string,
  detailTitle = "",
  onDelete?: () => void,
  publicLabel = false,
  smaller = false,
  note = "",
): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = smaller ? "library-card library-card-smaller" : "library-card";
  link.href = href;
  if (thumbnail) {
    const image = document.createElement("img");
    image.src = thumbnail;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => image.replaceWith(Object.assign(document.createElement("div"), { className: "library-card-placeholder" })));
    link.appendChild(image);
  } else {
    link.appendChild(Object.assign(document.createElement("div"), { className: "library-card-placeholder" }));
  }
  if (publicLabel) {
    const badge = document.createElement("span");
    badge.className = "library-card-public";
    badge.textContent = "PUBLIC";
    link.appendChild(badge);
  }
  const copy = document.createElement("span");
  copy.className = "library-card-copy";
  const name = document.createElement("strong");
  name.textContent = title.length > 24 ? `${title.slice(0, 24)}...` : title;
  const meta = document.createElement("small");
  meta.textContent = detail;
  if (detailTitle) meta.title = detailTitle;
  copy.append(name, meta);
  if (note && !smaller) {
    const noteEl = document.createElement("span");
    noteEl.className = "library-card-note";
    noteEl.textContent = note;
    copy.appendChild(noteEl);
  }
  if (onDelete) {
    const del = document.createElement("button");
    del.type = "button";
    const deleteIcon = document.createElement("span");
    deleteIcon.className = "icon";
    deleteIcon.dataset.icon = "symbol cross delete remove multiply";
    del.append(deleteIcon, "delete");
    del.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (window.confirm(`Delete “${title}”? This cannot be undone.`)) void onDelete();
    });
    copy.appendChild(del);
  }
  link.appendChild(copy);
  return link;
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
  await Online.saveThumbnail(toId, dataUrl);
}

async function createSketch(): Promise<void> {
  const id = randomUUID();
  const sketch = await Online.createSketch({
    id,
    title: id,
    shader: defaultShaderSource,
    tweaks: defaultTweaks,
  });
  await copyThumbnail(sketch.id);
  window.location.href = `/sketch/${encodeURIComponent(sketch.id)}`;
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
    });
    await copyThumbnail(sketch.id);
    window.location.href = `/sketch/${encodeURIComponent(sketch.id)}`;
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

async function copyRoomInvite(sketch: Online.SketchSummary, button: HTMLButtonElement): Promise<void> {
  if (!sketch.room) return;
  try {
    const token = await Online.newRoomInvite(sketch.room.id);
    const url = `${window.location.origin}/browse#join=${encodeURIComponent(sketch.room.id)}.${encodeURIComponent(token)}`;
    await navigator.clipboard.writeText(url);
    button.textContent = "Invite link copied";
    window.setTimeout(() => { button.textContent = "Copy new invite link"; }, 1800);
  } catch (cause) {
    button.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

async function exportAll(): Promise<void> {
  const sketches = await Online.listSketches("my");
  const archive: Record<string, string | Uint8Array> = {};
  const gallery: Array<{ title: string; folder: string; thumbnail: boolean }> = [];
  for (const sketch of sketches) {
    const pack = await Online.loadSketch(sketch.id);
    const folder = `${sketch.title.replace(/[^a-z0-9._-]+/gi, "-") || sketch.id}/`;
    gallery.push({ title: sketch.title, folder: folder.slice(0, -1), thumbnail: !!sketch.thumbnailUrl });
    archive[`${folder}shader.frag`] = pack.shader;
    archive[`${folder}tweaks.json`] = JSON.stringify(pack.tweaks, null, 2);
    archive[`${folder}index.html`] = sketchExportHtml(sketch.title, pack.shader, commonShaderSource, pack.tweaks, null);
    if (sketch.thumbnailUrl) {
      const response = await fetch(sketch.thumbnailUrl);
      if (response.ok) archive[`${folder}thumbnail.jpg`] = new Uint8Array(await response.arrayBuffer());
    }
  }
  archive["index.html"] = galleryExportHtml(gallery);
  const url = URL.createObjectURL(makeZip(archive));
  const link = document.createElement("a");
  link.href = url;
  link.download = "my-shaders.zip";
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 1000);
}

let browseRequest = 0;
async function render(list: Online.SketchList, push = true): Promise<void> {
  const requestId = ++browseRequest;
  const title = document.getElementById("library-title")!;
  const status = document.getElementById("library-status")!;
  const container = document.getElementById("library-sketches")!;
  const labels: Record<Online.SketchList, string> = {
    my: "My Shaders",
    class: "Class Shaders",
    professor: "Teacher Shaders",
    rooms: "Party Shaders",
  };
  if (push) history.pushState({}, "", `/browse?list=${encodeURIComponent(list)}`);
  title.textContent = labels[list];
  const exportAllButton = document.getElementById("library-export-all");
  const libraryHeader = document.getElementById("library-header");
  if (libraryHeader) libraryHeader.hidden = false;
  if (exportAllButton) exportAllButton.hidden = list !== "my";
  status.textContent = "Loading…";
  container.replaceChildren();
  document.querySelectorAll<HTMLButtonElement>("#library-tabs [data-list]").forEach((button) => {
    button.classList.toggle("active", button.dataset.list === list);
  });
  document.querySelectorAll<HTMLElement>("[data-list-description]").forEach((description) => {
    description.hidden = description.dataset.listDescription !== list;
  });
  try {
    const sketches = await Online.listSketches(list);
    const categoryOrder = list === "rooms" ? [] : await Online.categories();
    if (requestId !== browseRequest) return;
    sketches.sort((a, b) => list === "class" ? a.ownerName.localeCompare(b.ownerName) || b.updatedAt.localeCompare(a.updatedAt) : b.updatedAt.localeCompare(a.updatedAt));
    sketches.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (list === "rooms") {
      const shared = sketches.filter((sketch) => sketch.visibility === "private" && !sketch.manageable);
      const visible = sketches.filter((sketch) => !shared.includes(sketch));
      const addRoomCard = (sketch: Online.SketchSummary) => {
        const entry = card(
          sketch.title,
          [sketch.room?.type === "section" ? sketch.sectionName : `Created by ${sketch.ownerName}`, `${sketch.room?.memberCount ?? 0} members`, relativeTime(sketch.updatedAt)].filter(Boolean).join(" · "),
          sketch.thumbnailUrl,
          `/sketch/${encodeURIComponent(sketch.id)}`,
          new Date(sketch.updatedAt).toLocaleString(),
          sketch.manageable ? async () => { await Online.deleteSketch(sketch.id); await render("rooms", false); } : undefined,
        );
        if (sketch.room?.canInvite) {
          const inviteButton = document.createElement("button");
          inviteButton.type = "button";
          inviteButton.textContent = "Copy new invite link";
          inviteButton.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            void copyRoomInvite(sketch, inviteButton);
          });
          entry.querySelector(".library-card-copy")?.appendChild(inviteButton);
        }
        container.appendChild(entry);
      };
      if (shared.length) {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = "Shared with me";
        container.appendChild(heading);
        shared.forEach(addRoomCard);
      }
      if (visible.length) {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = shared.length ? "Party Shaders" : "";
        if (heading.textContent) container.appendChild(heading);
        visible.forEach(addRoomCard);
      }
      status.textContent = sketches.length ? "" : "No multiuser rooms yet.";
      return;
    }
    const addGroupedCard = (sketch: Online.SketchSummary, smaller = false) => card(
      sketch.title,
      [sketch.ownerName, sketch.sectionName, sketch.room ? `${sketch.room.memberCount} connected` : "", relativeTime(sketch.updatedAt)].filter(Boolean).join(" · "),
      sketch.thumbnailUrl,
      `/sketch/${encodeURIComponent(sketch.id)}`,
      new Date(sketch.updatedAt).toLocaleString(),
      !smaller && list === "my" ? async () => { await Online.deleteSketch(sketch.id); await render("my", false); } : undefined,
      list === "my" && sketch.visibility !== "private",
      smaller,
      sketch.note,
    );
    const drafts = list === "my" ? sketches.filter((sketch) => sketch.isDraft) : [];
    const savedSketches = list === "my" ? sketches.filter((sketch) => !sketch.isDraft) : sketches;
    if (drafts.length) {
      const heading = document.createElement("h3");
      heading.className = "library-category-heading";
      heading.textContent = "Drafts";
      container.appendChild(heading);
      const draftCards = document.createElement("div");
      draftCards.className = "library-recent";
      container.appendChild(draftCards);
      drafts.forEach((sketch) => draftCards.appendChild(addGroupedCard(sketch, true)));
    }
    const recent = list === "my" ? sketches.slice(0, 10) : [];
    if (recent.length) {
      const heading = document.createElement("h3");
      heading.className = "library-category-heading";
      heading.textContent = "Recent";
      container.appendChild(heading);
      const recentCards = document.createElement("div");
      recentCards.className = "library-recent";
      container.appendChild(recentCards);
      recent.forEach((sketch) => recentCards.appendChild(addGroupedCard(sketch, true)));
    }
    if (list === "my") {
      const heading = document.createElement("h3");
      heading.className = "library-category-heading";
      heading.textContent = "All Shaders";
      container.appendChild(heading);
    }
    const groups = new Map<string, Online.SketchSummary[]>();
    for (const sketch of savedSketches) {
      const category = sketch.category.trim();
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category)!.push(sketch);
    }
    for (const items of groups.values()) items.sort((a, b) => a.title.localeCompare(b.title));
    [...groups.entries()].sort(([a], [b]) => {
      if (!a) return -1;
      if (!b) return 1;
      const ai = categoryOrder.indexOf(a);
      const bi = categoryOrder.indexOf(b);
      return (ai < 0 ? categoryOrder.length : ai) - (bi < 0 ? categoryOrder.length : bi) || a.localeCompare(b);
    }).forEach(([category, items]) => {
      if (category) {
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = category;
        container.appendChild(heading);
      }
      items.forEach((sketch) => container.appendChild(addGroupedCard(sketch)));
    });
    status.textContent = container.childElementCount ? "" : "No sketches here yet.";
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }
}

function selectedList(): Online.SketchList {
  const value = new URLSearchParams(window.location.search).get("list");
  return value === "class" || value === "professor" || value === "rooms" ? value : "my";
}

export async function initBrowse(): Promise<void> {
  document.querySelectorAll<HTMLButtonElement>("#header button:not(#header-help)").forEach((button) => button.addEventListener("click", () => { const help = document.getElementById("help-panel"); if (help) help.hidden = true; }));
  const user = await requireUser();
  document.querySelector("shader-library")?.removeAttribute("hidden");
  let invitationError = "";
  const invitation = window.location.hash.match(/^#join=([^.]+)\.(.+)$/);
  if (invitation) {
    try {
      const sketch = await Online.joinRoom(decodeURIComponent(invitation[1]), decodeURIComponent(invitation[2]));
      window.location.replace(`/sketch/${encodeURIComponent(sketch.id)}`);
      return;
    } catch (cause) {
      history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}`);
      invitationError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("header-signin")!.onclick = () => { window.location.href = "/user"; };
  document.getElementById("browse-user-name")!.textContent = user.displayName;
  document.getElementById("library-export-all")!.addEventListener("click", () => void exportAll());
  document.getElementById("header-admin")!.hidden = user.role !== "admin";
  document.getElementById("browse-new-room")!.hidden = user.role !== "admin";
  document.getElementById("header-menu")!.addEventListener("click", () => void render("my"));
  document.getElementById("header-browse")!.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void render("my");
  });
  document.getElementById("header-help")?.addEventListener("click", () => {
    const panel = document.getElementById("help-panel");
    if (panel) panel.hidden = !panel.hidden;
  });
  document.getElementById("help-close")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = true; });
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
    button.addEventListener("click", () => void render(button.dataset.list as Online.SketchList));
  });
  window.addEventListener("popstate", () => void render(selectedList(), false));
  await render(selectedList(), window.location.pathname === "/");
  if (invitationError) document.getElementById("library-status")!.textContent = invitationError;
  if (new URLSearchParams(window.location.search).get("new") === "1") void createSketch();
}
