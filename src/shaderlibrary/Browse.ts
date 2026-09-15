import * as Online from "../online";
import defaultShaderSource from "./assets/default/shader.frag?raw";
import defaultThumbnailUrl from "./assets/default/thumbnail.jpg?url";
import defaultTweaks from "./assets/default/tweaks.json";
import { hostProjects } from "./HostProjects";
import { experiments } from "./Registry";
import { makeZip } from "../zip";

const thumbnailLoaders: Record<string, () => Promise<string>> = {
  ...import.meta.glob<string>("../projects/*/**/thumbnail.jpg", {
    eager: false,
    query: "?url",
    import: "default",
  }),
  ...hostProjects().thumbnails,
};

async function bundledThumbnail(id: string): Promise<string | null> {
  const entry = Object.entries(thumbnailLoaders).find(([path]) => path.endsWith(`/${id}/thumbnail.jpg`));
  return entry ? entry[1]() : null;
}

async function requireUser(): Promise<Online.OnlineUser> {
  const existing = await Online.me().catch(() => null);
  const scrim = document.getElementById("account-scrim")!;
  if (existing) {
    return existing;
  }
  window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`);
  return new Promise(() => {});
  const form = document.getElementById("account-form") as HTMLFormElement;
  const error = document.getElementById("account-error")!;
  scrim.hidden = false;
  return new Promise((resolve) => {
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      error.textContent = "Signing in…";
      try {
        const user = await Online.login(
          (document.getElementById("account-username") as HTMLInputElement).value,
          (document.getElementById("account-password") as HTMLInputElement).value,
        );
        error.textContent = "";
        scrim.hidden = true;
        resolve(user);
      } catch (cause) {
        error.textContent = cause instanceof Error ? cause.message : String(cause);
      }
    });
  });
}

function card(
  title: string,
  detail: string,
  thumbnail: string | null,
  href: string,
  detailTitle = "",
  onDelete?: () => void,
  publicLabel = false,
): HTMLAnchorElement {
  const link = document.createElement("a");
  link.className = "library-card";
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
  name.textContent = title;
  const meta = document.createElement("small");
  meta.textContent = detail;
  if (detailTitle) meta.title = detailTitle;
  copy.append(name, meta);
  if (onDelete) {
    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "Delete shader";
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
  const id = crypto.randomUUID();
  const sketch = await Online.createSketch({
    id,
    title: id,
    shader: defaultShaderSource,
    tweaks: defaultTweaks,
  });
  await copyThumbnail(sketch.id);
  window.location.href = `/sketch/${encodeURIComponent(sketch.id)}`;
}

async function createMultiuserRoom(): Promise<void> {
  const status = document.getElementById("library-status")!;
  status.textContent = "Creating room…";
  try {
    const { sketch } = await Online.createRoom({
      type: "invite",
      shader: defaultShaderSource,
      tweaks: defaultTweaks,
    });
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
  for (const sketch of sketches) {
    const pack = await Online.loadSketch(sketch.id);
    const folder = `${sketch.title.replace(/[^a-z0-9._-]+/gi, "-") || sketch.id}/`;
    archive[`${folder}shader.frag`] = pack.shader;
    archive[`${folder}tweaks.json`] = JSON.stringify(pack.tweaks, null, 2);
    if (sketch.thumbnailUrl) {
      const response = await fetch(sketch.thumbnailUrl);
      if (response.ok) archive[`${folder}thumbnail.jpg`] = new Uint8Array(await response.arrayBuffer());
    }
  }
  const url = URL.createObjectURL(makeZip(archive));
  const link = document.createElement("a");
  link.href = url;
  link.download = "my-shaders.zip";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    const addGroupedCard = (sketch: Online.SketchSummary) => container.appendChild(card(
      sketch.title,
      [sketch.ownerName, sketch.sectionName, sketch.room ? `${sketch.room.memberCount} connected` : "", relativeTime(sketch.updatedAt)].filter(Boolean).join(" · "),
      sketch.thumbnailUrl,
      `/sketch/${encodeURIComponent(sketch.id)}`,
      new Date(sketch.updatedAt).toLocaleString(),
      list === "my" ? async () => { await Online.deleteSketch(sketch.id); await render("my", false); } : undefined,
      list === "my" && sketch.visibility !== "private",
    ));
    const recent = list === "my" ? sketches.slice(0, 5) : [];
    if (recent.length) {
      const heading = document.createElement("h3");
      heading.className = "library-category-heading";
      heading.textContent = "Recent";
      container.appendChild(heading);
      recent.forEach(addGroupedCard);
    }
    if (list === "my") {
      const heading = document.createElement("h3");
      heading.className = "library-category-heading";
      heading.textContent = "All Shaders";
      container.appendChild(heading);
    }
    const groups = new Map<string, Online.SketchSummary[]>();
    for (const sketch of sketches) {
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
      items.forEach(addGroupedCard);
    });
    status.textContent = container.childElementCount ? "" : "No sketches here yet.";
    return;
    let owner = "";
    for (const sketch of sketches) {
      if (list === "class" && sketch.ownerName !== owner) {
        owner = sketch.ownerName;
        const heading = document.createElement("h3");
        heading.className = "library-category-heading";
        heading.textContent = owner;
        container.appendChild(heading);
      }
      container.appendChild(card(
        sketch.title,
        [sketch.ownerName, sketch.sectionName, new Date(sketch.updatedAt).toLocaleString()].filter(Boolean).join(" · "),
        sketch.thumbnailUrl,
        `/sketch/${encodeURIComponent(sketch.id)}`,
        "",
        list === "my" ? async () => {
          await Online.deleteSketch(sketch.id);
          await render("my", false);
        } : undefined,
      ));
    }
    container.querySelectorAll(".library-card-copy small").forEach((meta, index) => {
      const sketch = sketches[index];
      if (!sketch) return;
      meta.textContent = [sketch.ownerName, sketch.sectionName, relativeTime(sketch.updatedAt)].filter(Boolean).join(" · ");
      meta.setAttribute("title", new Date(sketch.updatedAt).toLocaleString());
    });
    if (list === "professor") {
      let category = "";
      for (const definition of experiments.filter((item) => item.category)) {
        if (definition.category !== category) {
          category = definition.category;
          const heading = document.createElement("h3");
          heading.className = "library-category-heading";
          heading.textContent = category;
          container.appendChild(heading);
        }
        container.appendChild(card(
          `${definition.category} / ${definition.name}`,
          "Professor · built in",
          await bundledThumbnail(definition.id),
          `/sketch/${encodeURIComponent(definition.id)}`,
        ));
      }
    }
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
  const user = await requireUser();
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
  document.getElementById("header-signin")!.textContent = user.displayName;
  document.getElementById("header-signin")!.onclick = () => { window.location.href = "/user"; };
  document.getElementById("browse-user-name")!.textContent = user.displayName;
  document.getElementById("browse-user-settings")!.addEventListener("click", () => { window.location.href = "/user"; });
  document.getElementById("header-title-class")!.textContent = user.sectionName ? `Fall 2026: ${user.sectionName}` : "Fall 2026: All Sections";
  const exportAllButton = document.createElement("button");
  exportAllButton.id = "library-export-all";
  exportAllButton.type = "button";
  exportAllButton.textContent = "Export All…";
  exportAllButton.addEventListener("click", () => void exportAll());
  document.getElementById("library-header")!.appendChild(exportAllButton);
  document.getElementById("header-admin")!.hidden = user.role !== "admin";
  document.getElementById("browse-new-room")!.hidden = user.role !== "admin";
  document.getElementById("header-menu")!.addEventListener("click", () => void render("my"));
  document.getElementById("header-browse")!.addEventListener("click", () => void render("my"));
  document.getElementById("header-help")?.addEventListener("click", () => {
    const panel = document.getElementById("header-help-panel");
    if (panel) panel.hidden = !panel.hidden;
  });
  document.getElementById("header-new")!.addEventListener("click", () => void createSketch());
  document.getElementById("browse-new")!.addEventListener("click", () => void createSketch());
  document.getElementById("browse-new-room")!.addEventListener("click", () => void createMultiuserRoom());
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
