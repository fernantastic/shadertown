import * as Online from "../online";
import commonShaderSource from "./includes/common.frag?raw";
import { galleryExportHtml, sketchExportHtml } from "../exportHtml";
import { makeZip } from "../zip";
import { readUserSettings, writeUserSettings } from "./downsampling";

async function exportAll(): Promise<void> {
  const sketches = await Online.listSketches("my");
  const archive: Record<string, string | Uint8Array> = {};
  const gallery: Array<{ title: string; folder: string; thumbnail: boolean }> = [];
  for (const sketch of sketches) {
    const pack = await Online.loadSketch(sketch.id);
    const folder = `${sketch.title.replace(/[^a-z0-9._-]+/gi, "-") || sketch.id}`;
    gallery.push({ title: sketch.title, folder, thumbnail: !!sketch.thumbnailUrl });
    archive[`${folder}/shader.frag`] = pack.shader;
    archive[`${folder}/tweaks.json`] = JSON.stringify(pack.tweaks, null, 2);
    archive[`${folder}/index.html`] = sketchExportHtml(sketch.title, pack.shader, commonShaderSource, pack.tweaks, null);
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
}

export async function initUser(): Promise<void> {
  document.querySelectorAll<HTMLButtonElement>("#header button:not(#header-help)").forEach((button) => button.addEventListener("click", () => { const help = document.getElementById("help-panel"); if (help) help.hidden = true; }));
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent("/user")}`);
    return;
  }
  const signin = document.getElementById("header-signin");
  if (signin) document.getElementById("header-signin-name")!.textContent = user.displayName;
  const admin = document.getElementById("header-admin");
  if (admin) admin.hidden = user.role !== "admin";
  document.getElementById("header-help")?.addEventListener("click", () => {
    const panel = document.getElementById("help-panel"); if (panel) panel.hidden = !panel.hidden;
  });
  document.getElementById("help-close")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = true; });
  const form = document.getElementById("user-form") as HTMLFormElement;
  const name = document.getElementById("user-display-name") as HTMLInputElement;
  document.getElementById("user-username")!.textContent = user.username;
  document.getElementById("user-section")!.textContent = user.sectionName ?? "";
  document.getElementById("user-class")!.textContent = user.className ?? "";
  const status = document.getElementById("user-status")!;
  name.value = user.displayName;
  const downsample = document.getElementById("user-downsample") as HTMLInputElement;
  const downsampleEnabled = document.getElementById("user-downsample-enabled") as HTMLInputElement;
  const downsampleValue = document.getElementById("user-downsample-value")!;
  const storedDownsample = readUserSettings().downsampleOverride;
  downsample.value = String(storedDownsample ?? 0.7);
  downsampleEnabled.checked = storedDownsample != null;
  downsampleValue.textContent = storedDownsample == null ? "default" : `${Math.round(Number(downsample.value) * 100)}%`;
  downsample.addEventListener("input", () => {
    writeUserSettings({ downsampleOverride: downsampleEnabled.checked ? Number(downsample.value) : null });
    downsampleValue.textContent = `${Math.round(Number(downsample.value) * 100)}%`;
  });
  downsampleEnabled.addEventListener("change", () => {
    writeUserSettings({ downsampleOverride: downsampleEnabled.checked ? Number(downsample.value) : null });
    downsampleValue.textContent = downsampleEnabled.checked ? `${Math.round(Number(downsample.value) * 100)}%` : "default";
  });
  document.getElementById("user-logout")!.addEventListener("click", async () => {
    status.textContent = "Logging out…";
    await Online.logout();
    window.location.href = "/login";
  });
  document.getElementById("user-export-all")!.addEventListener("click", () => void exportAll());
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "Saving…";
    try {
      await Online.updateProfile(name.value.trim());
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
}
