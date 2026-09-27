import * as Online from "../online";
import manifest from "./assets/shaderlibrary-assets.json";
import { buildExportManifest, filterAndSortEntries, librarySlug, manifestPacks, mergeEntries, mergePacks, type ManagerEntry, type ManagerManifest } from "./libraryManagerModel";

type Staged = { file: Blob; name: string; source: string; preview: string; error?: string };

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const managerManifest = manifest as ManagerManifest;
const bundledPacks = manifestPacks(managerManifest) as Map<string, Online.LibraryPack>;
const depotPacks = new Map<string, Online.LibraryPack>();
let textures: Online.LibraryTexture[] = [];
let selectedPack = "";
let staged: Staged[] = [];
let packDirty = false;
let busy = false;
let editingPack = "";
let generatedManifest = "";

function slug(value: string): string { return librarySlug(value); }
function status(message: string): void { $<HTMLElement>("cms-status").textContent = message; }
function setDirty(): void { $<HTMLElement>("cms-dirty").hidden = !(packDirty || staged.length || busy); }
function guard(): boolean { return !packDirty && !staged.length || window.confirm("Discard unsaved changes?"); }
function clearStaged(): void { for (const item of staged) URL.revokeObjectURL(item.preview); staged = []; renderStaged(); }
function allPacks(): Map<string, Online.LibraryPack> { return mergePacks(bundledPacks, depotPacks) as Map<string, Online.LibraryPack>; }

function entries(): ManagerEntry[] { return mergeEntries(managerManifest, textures); }

function render(): void {
  const packs = allPacks();
  const items = entries();
  const r2Count = items.filter((item) => item.origin === "r2").length;
  const packSearch = $<HTMLInputElement>("cms-pack-search").value.toLowerCase();
  const nav = $("cms-packs"); nav.replaceChildren();
  const all = document.createElement("button"); all.type = "button"; all.textContent = `All textures · ${items.length}`; all.classList.toggle("active", !selectedPack); all.onclick = () => { selectedPack = ""; render(); }; nav.append(all);
  for (const pack of [...packs.values()].sort((a, b) => a.title.localeCompare(b.title))) {
    if (!`${pack.title} ${pack.id}`.toLowerCase().includes(packSearch)) continue;
    const row = document.createElement("div"); const select = document.createElement("button"); select.type = "button"; select.textContent = `${pack.title} · ${items.filter((item) => item.packId === pack.id).length}`; select.classList.toggle("active", selectedPack === pack.id); select.onclick = () => { selectedPack = pack.id; render(); };
    row.append(select);
    if (depotPacks.has(pack.id)) { const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Edit"; edit.setAttribute("aria-label", `Edit ${pack.title}`); edit.onclick = () => openPack(pack.id); row.append(edit); }
    nav.append(row);
  }
  const title = selectedPack ? packs.get(selectedPack)?.title ?? selectedPack : "All textures";
  $("cms-title").textContent = title;
  $("cms-subtitle").textContent = selectedPack ? `${selectedPack} · ${depotPacks.has(selectedPack) ? "R2 pack" : "Bundled pack"}` : "Your complete texture catalog";
  const query = $<HTMLInputElement>("cms-search").value;
  const origin = $<HTMLSelectElement>("cms-origin").value;
  const sort = $<HTMLSelectElement>("cms-sort").value;
  const filtered = filterAndSortEntries(items, packs, { packId: selectedPack, origin: origin as "all" | "bundled" | "r2", query, sort: sort as "name" | "newest" | "size" });
  $("cms-results").textContent = `${filtered.length} texture${filtered.length === 1 ? "" : "s"}`;
  const grid = $("cms-grid"); grid.replaceChildren();
  for (const item of filtered) {
    const card = document.createElement("article"); const img = document.createElement("img"); img.src = item.preview; img.alt = ""; img.loading = "lazy";
    const body = document.createElement("div"); const name = document.createElement("strong"); name.textContent = item.name; name.title = item.key;
    const meta = document.createElement("small"); meta.textContent = `${item.category} / ${item.origin === "r2" ? "R2" : "JSON"}${item.size ? ` / ${(item.size / 1048576).toFixed(1)} MB` : ""}`;
    body.append(name, meta);
    if (item.texture) { const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Delete"; remove.onclick = async () => { if (!window.confirm(`Delete ${item.key} and all its R2 variants?`)) return; remove.disabled = true; try { await Online.deleteLibraryTexture(item.texture!.id); await refresh(); status(`Deleted ${item.key}.`); } catch (error) { remove.disabled = false; status(String(error)); } }; body.append(remove); }
    card.append(img, body); grid.append(card);
  }
}

async function refresh(): Promise<void> {
  try { const data = await Online.libraryData(); textures = data.textures; depotPacks.clear(); for (const pack of data.packs) depotPacks.set(pack.id, pack); const select = $<HTMLSelectElement>("cms-import-pack"); const selected = select.value; select.replaceChildren(...[...depotPacks.values()].sort((a, b) => a.title.localeCompare(b.title)).map((pack) => new Option(pack.title, pack.id))); if (depotPacks.has(selectedPack)) select.value = selectedPack; else if (depotPacks.has(selected)) select.value = selected; render(); status("Library is up to date."); }
  catch (error) { status(`Could not load R2 depot: ${String(error)}`); render(); }
}

function openPack(id = ""): void {
  if (!guard()) return;
  editingPack = id; packDirty = false; setDirty();
  const pack = allPacks().get(id);
  const form = $<HTMLFormElement>("cms-pack-form"); form.reset();
  for (const field of ["id", "keyspace", "title", "author", "license", "url", "requiresNotice"] as const) (form.elements.namedItem(field) as HTMLInputElement).value = String(pack?.[field] ?? "");
  (form.elements.namedItem("tags") as HTMLInputElement).value = pack?.tags.join(", ") ?? "";
  (form.elements.namedItem("id") as HTMLInputElement).readOnly = Boolean(id);
  $("cms-pack-heading").textContent = id ? `Edit ${pack?.title ?? id}` : "New pack";
  $<HTMLButtonElement>("cms-delete-pack").hidden = !id || !depotPacks.has(id);
  $<HTMLDialogElement>("cms-pack-dialog").showModal();
}

async function savePack(event: SubmitEvent): Promise<void> {
  event.preventDefault(); const form = $<HTMLFormElement>("cms-pack-form");
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim();
  const pack: Online.LibraryPack = { id: slug(value("id")), keyspace: slug(value("keyspace")), title: value("title"), author: value("author"), license: value("license"), url: value("url"), tags: value("tags").split(",").map((tag) => tag.trim()).filter(Boolean), ...(value("requiresNotice") ? { requiresNotice: value("requiresNotice") } : {}) };
  if (!pack.id || !pack.keyspace || !pack.title) { status("Pack ID, category, and title are required."); return; }
  try { await Online.saveLibraryPack(pack); packDirty = false; setDirty(); selectedPack = pack.id; $<HTMLDialogElement>("cms-pack-dialog").close(); await refresh(); status(`Saved ${pack.title}.`); }
  catch (error) { status(`Could not save pack: ${String(error)}`); }
}

async function deletePack(): Promise<void> {
  if (!editingPack || !window.confirm(`Delete pack ${editingPack}? The pack must have no R2 textures.`)) return;
  try { const response = await fetch(`/api/admin/library/pack/${encodeURIComponent(editingPack)}`, { method: "DELETE" }); const data = await response.json() as { error?: string }; if (!response.ok) throw new Error(data.error ?? response.statusText); packDirty = false; selectedPack = ""; $<HTMLDialogElement>("cms-pack-dialog").close(); await refresh(); status(`Deleted pack ${editingPack}.`); }
  catch (error) { status(`Could not delete pack: ${String(error)}`); }
}

function renderStaged(): void {
  const list = $("cms-import-list"); list.replaceChildren();
  for (const item of staged) { const row = document.createElement("div"); const img = document.createElement("img"); img.src = item.preview; img.alt = ""; const input = document.createElement("input"); input.value = item.name; input.setAttribute("aria-label", "Texture name"); input.oninput = () => { item.name = slug(input.value); }; const source = document.createElement("small"); source.textContent = item.error ?? item.source; const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove"; remove.onclick = () => { URL.revokeObjectURL(item.preview); staged = staged.filter((entry) => entry !== item); renderStaged(); }; row.append(img, input, source, remove); list.append(row); }
  $<HTMLButtonElement>("cms-upload").disabled = !staged.length || busy; setDirty();
}

async function stage(): Promise<void> {
  const files = [...($<HTMLInputElement>("cms-files").files ?? [])]; const urls = $<HTMLTextAreaElement>("cms-urls").value.split(/\s+/).filter(Boolean); let failures = 0;
  for (const file of files) staged.push({ file, name: slug(file.name), source: file.name, preview: URL.createObjectURL(file) });
  for (const url of urls) { try { const parsed = new URL(url); $("cms-import-progress").textContent = `Fetching ${url}`; const response = await fetch(`/api/admin/library/source?url=${encodeURIComponent(url)}`); if (!response.ok) throw new Error(response.statusText); const file = await response.blob(); staged.push({ file, name: slug(parsed.pathname.split("/").at(-1) ?? "texture"), source: url, preview: URL.createObjectURL(file) }); } catch { failures++; } }
  $<HTMLInputElement>("cms-files").value = ""; $<HTMLTextAreaElement>("cms-urls").value = "";
  $("cms-import-progress").textContent = `Ready to upload ${staged.length} image${staged.length === 1 ? "" : "s"}${failures ? `; ${failures} URL${failures === 1 ? "" : "s"} failed` : ""}.`;
  renderStaged();
}

async function variant(bitmap: ImageBitmap, dimension: number, format: "webp" | "jpg" | "png"): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, dimension / Math.max(bitmap.width, bitmap.height)); const width = Math.max(1, Math.round(bitmap.width * scale)); const height = Math.max(1, Math.round(bitmap.height * scale)); const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height; const context = canvas.getContext("2d"); if (!context) throw new Error("Canvas unavailable"); context.drawImage(bitmap, 0, 0, width, height); const type = format === "jpg" ? "image/jpeg" : `image/${format}`; const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Image conversion failed")), type, 0.95)); return { blob, width, height };
}

async function upload(event: SubmitEvent): Promise<void> {
  event.preventDefault(); const pack = depotPacks.get($<HTMLSelectElement>("cms-import-pack").value); if (!pack) { status("Save an R2 pack before uploading."); return; }
  busy = true; renderStaged(); let done = 0;
  for (const item of [...staged]) {
    try {
      const selectedFormat = $<HTMLSelectElement>("cms-format").value;
      const sourceFormat = item.file.type === "image/jpeg" ? "jpg" : item.file.type === "image/png" ? "png" : item.file.type === "image/webp" ? "webp" : "";
      const format = (selectedFormat === "keep" ? sourceFormat : selectedFormat) as "webp" | "jpg" | "png";
      if (!format) throw new Error("Choose a conversion format for this image");
      const bitmap = await createImageBitmap(item.file);
      try { for (const [label, dimension] of [["preview", 256], ["2048", 2048], ["4096", 4096]] as const) { $("cms-import-progress").textContent = `Uploading ${done + 1} of ${staged.length}: ${item.name} · ${label}`; const output = await variant(bitmap, dimension, format); await Online.uploadLibraryTexture({ category: pack.keyspace, name: slug(item.name), variant: label, format, width: output.width, height: output.height, blob: output.blob, packId: pack.id, colorSpace: $<HTMLSelectElement>("cms-color").value as "srgb" | "data", tiling: $<HTMLInputElement>("cms-tiling").checked, source: item.source }); } }
      finally { bitmap.close(); }
      URL.revokeObjectURL(item.preview); staged = staged.filter((entry) => entry !== item); done++;
    } catch (error) { item.error = String(error); }
    renderStaged();
  }
  busy = false; renderStaged(); await refresh(); $("cms-import-progress").textContent = `Uploaded ${done} image${done === 1 ? "" : "s"}${staged.length ? `; ${staged.length} need attention` : ""}.`;
}

function exportManifest(): void {
  const output = buildExportManifest(managerManifest, depotPacks, textures, new Date().toISOString());
  generatedManifest = JSON.stringify(output, null, 2) + "\n";
  $("cms-local-json").textContent = generatedManifest;
  const url = URL.createObjectURL(new Blob([generatedManifest], { type: "application/json" })); const link = document.createElement("a"); link.href = url; link.download = "shaderlibrary-assets.json"; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  status("Local library JSON saved. Replace src/shaderlibrary/assets/shaderlibrary-assets.json with the downloaded file.");
}

export async function initLibrary2(): Promise<void> {
  const user = await Online.me().catch(() => null); if (!user) { location.replace(`/login?return=${encodeURIComponent(location.pathname)}`); return; } if (user.role !== "admin") { location.replace("/browse"); return; }
  $("header-signin-name").textContent = user.displayName; $("header-admin").hidden = false; $("header-library").hidden = true;
  document.querySelectorAll<HTMLButtonElement>("[data-cms-tab]").forEach((button) => button.addEventListener("click", () => {
    const local = button.dataset.cmsTab === "local";
    document.querySelectorAll<HTMLButtonElement>("[data-cms-tab]").forEach((tab) => tab.classList.toggle("active", tab === button));
    $("cms-local").hidden = !local;
    $("cms-local-json").textContent = generatedManifest;
    $("cms-workspace")?.toggleAttribute("hidden", local);
  }));
  for (const id of ["cms-search", "cms-origin", "cms-sort", "cms-pack-search"]) $(id).addEventListener("input", render);
  $("cms-refresh").addEventListener("click", () => void refresh()); $("cms-export").addEventListener("click", exportManifest); $("cms-new-pack").addEventListener("click", () => openPack());
  $("cms-add").addEventListener("click", () => { $("cms-import-dialog").scrollIntoView({ behavior: "smooth", block: "start" }); $("cms-files").focus(); });
  const importDialog = $<HTMLDialogElement>("cms-import-dialog"); importDialog.show();
  document.querySelectorAll<HTMLElement>('[data-close="cms-import-dialog"]').forEach((button) => { button.hidden = true; });
  const importPack = $<HTMLSelectElement>("cms-import-pack"); importPack.replaceChildren(...[...depotPacks.values()].sort((a, b) => a.title.localeCompare(b.title)).map((pack) => new Option(pack.title, pack.id)));
  $("cms-pack-form").addEventListener("submit", (event) => void savePack(event as SubmitEvent)); $("cms-pack-form").addEventListener("input", () => { packDirty = true; setDirty(); }); $("cms-delete-pack").addEventListener("click", () => void deletePack());
  $("cms-stage").addEventListener("click", () => void stage()); $("cms-import-form").addEventListener("submit", (event) => void upload(event as SubmitEvent));
  document.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((button) => button.addEventListener("click", () => { if (!guard()) return; if (button.dataset.close === "cms-import-dialog") clearStaged(); $<HTMLDialogElement>(button.dataset.close!).close(); packDirty = false; setDirty(); }));
  for (const id of ["cms-pack-dialog", "cms-import-dialog"]) $(id).addEventListener("cancel", (event) => { if (!guard()) { event.preventDefault(); return; } if (id === "cms-import-dialog") clearStaged(); packDirty = false; setDirty(); });
  window.addEventListener("beforeunload", (event) => { if (!packDirty && !staged.length && !busy) return; event.preventDefault(); event.returnValue = ""; });
  await refresh();
}
