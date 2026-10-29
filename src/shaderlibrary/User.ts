import * as Online from "../online";
import { galleryExportHtml, createSketchExporter } from "../exportHtml";
import { makeZip } from "../zip";
import { readUserSettings, writeUserSettings } from "./downsampling";

let exportPromise: Promise<void> | null = null;

async function exportAll(): Promise<void> {
  if (exportPromise) return exportPromise;
  const button = document.getElementById("user-export-all") as HTMLButtonElement;
  const status = document.getElementById("user-status")!;
  const label = button.innerHTML;
  button.disabled = true;
  button.textContent = "Preparing ZIP...";
  status.hidden = false;
  status.textContent = "Preparing ZIP file...";
  exportPromise = prepareExport().then(warnings => { status.textContent = ["ZIP file ready", ...warnings].join("\n"); }).catch(cause => {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
  }).finally(() => {
    button.disabled = false;
    button.innerHTML = label;
    exportPromise = null;
  });
  return exportPromise;
}

async function prepareExport(): Promise<string[]> {
  await new Promise<void>(resolve => window.setTimeout(resolve, 0));
  const sketches = await Online.listSketches("my");
  const archive: Record<string, string | Uint8Array> = {};
  const warnings: string[] = [];
  const addSketch = createSketchExporter(archive, false, warning => warnings.push(warning));
  const gallery: Array<{ title: string; folder: string; thumbnail: boolean }> = [];
  for (const sketch of sketches) {
    const pack = await Online.loadSketch(sketch.id);
    const folder = `${sketch.title.replace(/[^a-z0-9._-]+/gi, "-") || "sketch"}-${sketch.id}`;
    gallery.push({ title: sketch.title, folder, thumbnail: !!sketch.thumbnailUrl });
    await addSketch(sketch.title, pack.shader, pack.tweaks, `${folder}/`);
    if (sketch.thumbnailUrl) {
      const response = await fetch(sketch.thumbnailUrl);
      if (response.ok) archive[`${folder}/thumbnail.jpg`] = new Uint8Array(await response.arrayBuffer());
    }
  }
  archive["index.html"] = galleryExportHtml(gallery);
  const url = URL.createObjectURL(makeZip(archive));
  const link = document.createElement("a");
  link.href = url;
  link.download = "my-shaders.zip";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return warnings;
}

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
    window.location.href = "/login";
  };
  document.getElementById("user-export-all")!.onclick = () => void exportAll();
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
  dialog.showModal();
}
