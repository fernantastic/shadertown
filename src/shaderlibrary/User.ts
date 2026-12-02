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
  document.getElementById("user-username")!.textContent = user.username;
  document.getElementById("user-section")!.textContent = user.sectionName ?? "";
  document.getElementById("user-class")!.textContent = user.className ?? "";
  const status = document.getElementById("user-status")!;
  status.textContent = "";
  name.value = user.displayName;
  name.readOnly = user.studio === true;
  form.querySelector<HTMLButtonElement>('button[type="submit"]')!.hidden = user.studio === true;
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
    status.textContent = "Logging out…";
    await Online.logout();
    window.location.href = user.studio ? "/login?mode=spaces" : "/login";
  };
  document.getElementById("user-export-all")!.hidden = user.studio === true;
  document.getElementById("user-export-all")!.onclick = () => openExportPopup();
  form.onsubmit = async (event) => {
    event.preventDefault();
    status.textContent = "Saving…";
    try {
      await Online.updateProfile(name.value.trim());
      document.getElementById("header-signin-name")!.textContent = name.value.trim();
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  };
  dialog.querySelector<HTMLAnchorElement>("#user-configure-showcase")!.hidden = user.studio === true || user.role !== "admin";
  if (!dialog.open) dialog.showModal();
}
