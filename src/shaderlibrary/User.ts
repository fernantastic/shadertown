import { openExportPopup } from "./exportPopup";
import * as Online from "../online";
import { readUserSettings, writeUserSettings } from "./downsampling";

export async function openUserPopup(dialog: HTMLDialogElement): Promise<void> {
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`);
    return;
  }
  const form = document.getElementById("user-form") as HTMLFormElement;
  const name = document.getElementById("user-display-name") as HTMLInputElement;
  const username = document.getElementById("user-username")!;
  const galleryRole = document.getElementById("user-gallery-role")!;
  const showIdentity = () => {
    username.textContent = user.guest ? user.githubLogin ?? "Anonymous" : user.username;
    if (!dialog.open || name.value === name.defaultValue) name.value = user.displayName;
    name.defaultValue = user.displayName;
    galleryRole.hidden = true;
    const login = user.githubLogin;
    if (login) {
      void import("../githubSync").then(m => m.galleryAccess()).then(access => {
        if (user.githubLogin === login) galleryRole.hidden = !access?.admin;
      }).catch(() => { /* Settings also work offline. */ });
    }
  };
  showIdentity();
  // Previously linked browsers may still be fetching their GitHub login.
  window.addEventListener("shadertown:profile", showIdentity);
  dialog.addEventListener("close", () => window.removeEventListener("shadertown:profile", showIdentity), { once: true });
  document.getElementById("user-section")!.textContent = user.sectionName ?? "";
  document.getElementById("user-class")!.textContent = user.className ?? "";
  const status = document.getElementById("user-status")!;
  status.textContent = "";
  const downsample = document.getElementById("user-downsample") as HTMLInputElement;
  const downsampleEnabled = document.getElementById("user-downsample-enabled") as HTMLInputElement;
  const downsampleValue = document.getElementById("user-downsample-value")!;
  const storedDownsample = readUserSettings().downsampleOverride;
  downsample.value = String(storedDownsample ?? 0.7);
  downsampleEnabled.checked = storedDownsample != null;
  downsampleValue.textContent = storedDownsample == null ? "default" : `${Math.round(Number(downsample.value) * 100)}%`;
  downsample.oninput = () => {
    writeUserSettings({ downsampleOverride: downsampleEnabled.checked ? Number(downsample.value) : null });
    downsampleValue.textContent = `${Math.round(Number(downsample.value) * 100)}%`;
  };
  downsampleEnabled.onchange = () => {
    writeUserSettings({ downsampleOverride: downsampleEnabled.checked ? Number(downsample.value) : null });
    downsampleValue.textContent = downsampleEnabled.checked ? `${Math.round(Number(downsample.value) * 100)}%` : "default";
  };
  const signIn = document.getElementById("user-logout")!;
  if (user.guest) signIn.textContent = "Sign in";
  signIn.onclick = async () => {
    if (user.guest) {
      window.location.href = "/login";
      return;
    }
    status.textContent = "Logging out…";
    await Online.logout();
    window.location.href = "/login";
  };
  document.getElementById("user-export-all")!.onclick = () => openExportPopup();
  form.onsubmit = async (event) => {
    event.preventDefault();
    status.textContent = "Saving…";
    try {
      const updated = await Online.updateProfile(name.value.trim());
      document.getElementById("header-signin-name")!.textContent = updated.displayName;
      name.value = updated.displayName;
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  };
  dialog.querySelector<HTMLAnchorElement>("#user-configure-showcase")!.hidden = user.role !== "admin";
  if (!dialog.open) dialog.showModal();
}
