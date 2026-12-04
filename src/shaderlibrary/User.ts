import { openExportPopup } from "./exportPopup";
import * as Online from "../online";
import { readUserSettings, writeUserSettings } from "./downsampling";

export async function populateUserPopup(dialog: HTMLDialogElement, signal: AbortSignal): Promise<boolean> {
  const user = await Online.me();
  if (signal.aborted || !dialog.open) return false;
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`);
    return false;
  }
  const form = document.getElementById("user-form") as HTMLFormElement;
  const name = document.getElementById("user-display-name") as HTMLInputElement;
  document.getElementById("user-username")!.textContent = user.username;
  document.getElementById("user-section")!.textContent = user.sectionName ?? "All sections";
  document.getElementById("user-class")!.textContent = user.className || "No class";
  const status = document.getElementById("user-status")!;
  status.textContent = "";
  status.hidden = true;
  name.value = user.displayName;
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
  document.getElementById("user-logout")!.onclick = async () => {
    status.hidden = false;
    status.textContent = "Logging out…";
    await Online.logout();
    window.location.href = user.studio ? "/login?mode=spaces" : "/login";
  };
  document.getElementById("user-export-all")!.onclick = () => openExportPopup();
  form.onsubmit = async (event) => {
    event.preventDefault();
    status.hidden = false;
    status.textContent = "Saving…";
    try {
      const updated = await Online.updateProfile(name.value.trim());
      document.getElementById("header-signin-name")!.textContent = updated.displayName;
      window.dispatchEvent(new CustomEvent("classroom-profile-change", { detail: updated }));
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  };
  dialog.querySelector<HTMLAnchorElement>("#user-configure-showcase")!.hidden = user.studio ? !user.spaceOwner : user.role !== "admin";
  return true;
}
