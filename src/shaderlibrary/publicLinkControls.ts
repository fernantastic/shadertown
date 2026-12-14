export interface PublicLinkActions {
  create(): Promise<string>;
  revoke(): Promise<void>;
}

export function createPublicLinkControls(
  state: { publicLink?: string | null },
  publicLinkActions: PublicLinkActions,
  confirmAction: (title: string, message: string, confirmLabel: string) => Promise<boolean>,
  { kiosk = false, gallery = false, createLabel = gallery ? "PUBLISH TO GALLERY" : "MAKE PUBLIC LINK" } = {},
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
        if (!await confirmAction(gallery ? "Publish to gallery" : "Make public link", gallery
          ? "Your saved project and any included shaders will be public in the gallery under your GitHub username. Continue?"
          : "Anyone with the link can view. This will be visible to the internet. Continue?", gallery ? "Publish" : "Make public link")) return;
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
