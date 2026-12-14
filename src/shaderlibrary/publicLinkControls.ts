import { confirmPopup } from "./popup";

export interface PublicLinkActions {
  create(): Promise<string>;
  revoke(): Promise<void>;
}

export function createPublicLinkControls(
  state: { publicLink?: string | null },
  publicLinkActions: PublicLinkActions,
  confirmAction: (title: string, message: string, confirmLabel: string) => Promise<boolean>,
  { kiosk = false, unlisted = false, createLabel = "MAKE PUBLIC LINK" } = {},
): HTMLDivElement {
  const controls = document.createElement("div");
  const renderPublicLink = () => {
    controls.replaceChildren();
    if (!state.publicLink) {
      const makePublic = document.createElement("button");
      makePublic.type = "button";
      makePublic.className = "code-sketch-save";
      makePublic.textContent = createLabel;
      makePublic.addEventListener("click", async () => {
        if (!await confirmAction("Make public link", unlisted
          ? "Anyone with this link can view the saved project and its shaders without signing in. It won't appear in the gallery."
          : "Anyone with the link can view. This will be visible to the internet. Continue?", "Make public link")) return;
        makePublic.disabled = true;
        makePublic.textContent = "CREATING…";
        try {
          state.publicLink = await publicLinkActions.create();
          renderPublicLink();
        } catch (cause) {
          makePublic.disabled = false;
          makePublic.textContent = cause instanceof Error ? cause.message : "CREATE FAILED";
        }
      });
      controls.appendChild(makePublic);
      return;
    }
    const publicUrl = new URL(state.publicLink, window.location.origin);
    if (kiosk) publicUrl.searchParams.set("kiosk", "");
    const link = publicUrl.toString();
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "code-sketch-save";
    copy.textContent = "COPY PUBLIC LINK";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = "LINK COPIED";
      } catch {
        copy.textContent = "COPY FAILED";
      }
      window.setTimeout(() => { copy.textContent = "COPY PUBLIC LINK"; }, 1800);
    });
    const revoke = document.createElement("button");
    revoke.type = "button";
    revoke.className = "code-sketch-save";
    revoke.textContent = "REMOVE PUBLIC LINK";
    revoke.addEventListener("click", async () => {
      if (!await confirmAction("Remove public link", "Remove this public link? Anyone using it will lose access.", "Remove public link")) return;
      revoke.disabled = true;
      try {
        await publicLinkActions.revoke();
        state.publicLink = null;
        renderPublicLink();
      } catch (cause) {
        revoke.disabled = false;
        revoke.textContent = cause instanceof Error ? cause.message : "REMOVE FAILED";
      }
    });
    controls.append(copy, revoke);
  };
  renderPublicLink();
  return controls;
}

export function createGalleryControls(id: string): HTMLDivElement {
  const controls = document.createElement("div");
  const publish = document.createElement("button");
  const remove = document.createElement("button");
  const status = document.createElement("small");
  status.setAttribute("role", "status");
  for (const button of [publish, remove]) {
    button.type = "button";
    button.className = "code-sketch-save";
  }
  remove.textContent = "UNPUBLISH";
  const render = (published: boolean) => {
    publish.textContent = published ? "UPDATE GALLERY" : "PUBLISH TO GALLERY";
    remove.hidden = !published;
  };
  render(false);
  let changed = false;
  void import("../githubSync").then(m => m.galleryAccess()).then(access => {
    if (!changed) render(access?.published.includes(id) ?? false);
  }).catch(() => { /* Keep local settings available when offline. */ });
  async function change(unpublish: boolean) {
    const confirmed = unpublish
      ? await confirmPopup("Unpublish from gallery", "Remove this project from the public feed? Your separate public link will keep working.", "Unpublish")
      : await confirmPopup("Publish to gallery", "Your saved project and any included shaders will be public in the gallery under your GitHub username. Continue?", "Publish");
    if (!confirmed) return;
    publish.disabled = remove.disabled = true;
    status.textContent = unpublish ? "Removing…" : "Publishing…";
    try {
      await (await import("../githubSync")).shareSnapshot(id, "gallery", unpublish);
      changed = true;
      render(!unpublish);
      status.textContent = unpublish ? "Removed from gallery." : "Published to gallery.";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : "Could not update gallery.";
    } finally {
      publish.disabled = remove.disabled = false;
    }
  }
  publish.onclick = () => void change(false);
  remove.onclick = () => void change(true);
  controls.append(publish, remove, status);
  return controls;
}
