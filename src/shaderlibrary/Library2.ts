import * as Online from "../online";
import { FloatType } from "three";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";
import { inferTextureChannel, inferTextureColorSpace, inferTextureItemId, type TextureColorSpace } from "./utils/textureMetadata";

type Staged = { file: Blob; name: string; itemId: string; channel: string; colorSpace: TextureColorSpace; source: string; preview: string; hdrPreview?: { blob: Blob; width: number; height: number }; error?: string };

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const depotPacks = new Map<string, Online.LibraryPack>();
let textures: Online.LibraryTexture[] = [];
let selectedPack = "";
let staged: Staged[] = [];
let packDirty = false;
let busy = false;
let editingPack = "";

function slug(value: string): string { return value.toLowerCase().trim().replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100); }
function status(message: string): void { $<HTMLElement>("cms-status").textContent = message; }
function setDirty(): void { $<HTMLElement>("cms-dirty").hidden = !(packDirty || staged.length || busy); }
function guard(): boolean { return !packDirty && !staged.length || window.confirm("Discard unsaved changes?"); }
function clearStaged(): void { for (const item of staged) URL.revokeObjectURL(item.preview); staged = []; renderStaged(); }

function isHdr(file: Blob, source: string): boolean { return /\.hdr(?:$|[?#])/i.test(source) || file.type === "image/vnd.radiance"; }

async function hdrPreview(file: Blob): Promise<{ blob: Blob; width: number; height: number }> {
  const hdr = new HDRLoader().setDataType(FloatType).parse(await file.arrayBuffer());
  const scale = Math.min(1, 256 / Math.max(hdr.width, hdr.height));
  const width = Math.max(1, Math.round(hdr.width * scale)); const height = Math.max(1, Math.round(hdr.height * scale));
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d"); if (!context) throw new Error("Canvas unavailable");
  const pixels = context.createImageData(width, height); const source = hdr.data as Float32Array;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sourceOffset = (Math.min(hdr.height - 1, Math.floor(y / scale)) * hdr.width + Math.min(hdr.width - 1, Math.floor(x / scale))) * 4;
    const targetOffset = (y * width + x) * 4;
    for (let channel = 0; channel < 3; channel++) { const linear = Math.max(0, source[sourceOffset + channel]); pixels.data[targetOffset + channel] = Math.round(255 * Math.pow(linear / (1 + linear), 1 / 2.2)); }
    pixels.data[targetOffset + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("HDR preview conversion failed")), "image/webp", 0.9));
  return { blob, width, height };
}

async function stagedTexture(file: Blob, filename: string, source: string, chosenItem: string, fallback: TextureColorSpace): Promise<Staged> {
  const preview = isHdr(file, filename) ? await hdrPreview(file) : undefined;
  return { file, name: slug(filename), itemId: chosenItem || slug(inferTextureItemId(filename)), channel: slug(inferTextureChannel(filename)), colorSpace: isHdr(file, filename) ? "data" : inferTextureColorSpace(filename, fallback), source, preview: URL.createObjectURL(preview?.blob ?? file), hdrPreview: preview };
}

function textureCard(item: Online.LibraryTexture): HTMLElement {
  const card = document.createElement("article"); const img = document.createElement("img"); img.src = item.previewUrl; img.alt = ""; img.loading = "lazy";
  const body = document.createElement("div"); const name = document.createElement("strong"); name.textContent = item.channel || inferTextureChannel(item.name); name.title = item.key;
  const meta = document.createElement("small"); meta.textContent = `${item.name} / ${item.storage === "legacy" ? "v1" : "managed"}${item.size ? ` / ${(item.size / 1048576).toFixed(1)} MB` : ""}`;
  body.append(name, meta);
  if (item.storage === "managed") { const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Delete"; remove.onclick = async () => { if (!window.confirm(`Delete ${item.key} and all its variants?`)) return; remove.disabled = true; try { await Online.deleteLibraryTexture(item.id); $<HTMLDialogElement>("cms-item-dialog").close(); await refresh(); status(`Deleted ${item.key}.`); } catch (error) { remove.disabled = false; status(String(error)); } }; body.append(remove); }
  card.append(img, body);
  return card;
}

function openItem(maps: Online.LibraryTexture[]): void {
  $("cms-item-heading").textContent = maps[0].itemId || maps[0].name;
  $("cms-item-summary").textContent = `${depotPacks.get(maps[0].packId)?.title ?? maps[0].packId} · ${maps.length} map${maps.length === 1 ? "" : "s"}`;
  const grid = $("cms-item-grid"); grid.replaceChildren(...maps.sort((a, b) => (a.channel ?? a.name).localeCompare(b.channel ?? b.name)).map(textureCard));
  $<HTMLButtonElement>("cms-item-add").onclick = () => { $<HTMLDialogElement>("cms-item-dialog").close(); openImport(maps[0].packId, maps[0].itemId || maps[0].name); };
  $<HTMLDialogElement>("cms-item-dialog").showModal();
}

function renderImportItems(): void {
  const packId = $<HTMLSelectElement>("cms-import-pack").value;
  const select = $<HTMLSelectElement>("cms-import-item");
  const selected = select.value;
  const items = [...new Set(textures.filter((texture) => texture.packId === packId).map((texture) => texture.itemId || texture.name))].sort((a, b) => a.localeCompare(b));
  select.replaceChildren(new Option("Infer items from filenames", "infer"), new Option("Create a new item", "new"), ...items.map((item) => new Option(`Add to ${item}`, `existing:${item}`)));
  if (["infer", "new"].includes(selected) || items.some((item) => selected === `existing:${item}`)) select.value = selected;
  $<HTMLElement>("cms-new-item-field").hidden = select.value !== "new";
}

function openImport(packId = selectedPack, itemId = ""): void {
  const pack = $<HTMLSelectElement>("cms-import-pack");
  if (packId && depotPacks.has(packId)) pack.value = packId;
  renderImportItems();
  if (itemId) {
    const item = $<HTMLSelectElement>("cms-import-item");
    const value = `existing:${itemId}`;
    if ([...item.options].some((option) => option.value === value)) item.value = value;
  }
  $<HTMLDialogElement>("cms-import-dialog").showModal();
  $<HTMLInputElement>("cms-files").focus();
}

function render(): void {
  const packs = depotPacks;
  const items = textures;
  const packSearch = $<HTMLInputElement>("cms-pack-search").value.toLowerCase();
  const nav = $("cms-packs"); nav.replaceChildren();
  const itemCount = (list: Online.LibraryTexture[]) => new Set(list.map((item) => item.itemId || item.name)).size;
  const all = document.createElement("button"); all.type = "button"; all.textContent = `All · ${itemCount(items)} items · ${items.length} maps`; all.classList.toggle("active", !selectedPack); all.onclick = () => { selectedPack = ""; render(); }; nav.append(all);
  for (const pack of [...packs.values()].sort((a, b) => a.title.localeCompare(b.title))) {
    if (!`${pack.title} ${pack.id}`.toLowerCase().includes(packSearch)) continue;
    const packItems = items.filter((item) => item.packId === pack.id); const row = document.createElement("div"); const select = document.createElement("button"); select.type = "button"; select.textContent = `${pack.title} · ${itemCount(packItems)} items · ${packItems.length} maps`; select.classList.toggle("active", selectedPack === pack.id); select.onclick = () => { selectedPack = pack.id; render(); };
    row.append(select);
    const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "Edit"; edit.setAttribute("aria-label", `Edit ${pack.title}`); edit.onclick = () => openPack(pack.id); row.append(edit);
    nav.append(row);
  }
  const title = selectedPack ? packs.get(selectedPack)?.title ?? selectedPack : "All textures";
  $("cms-title").textContent = title;
  $("cms-subtitle").textContent = selectedPack ? selectedPack : "Live remote depot";
  const query = $<HTMLInputElement>("cms-search").value.toLowerCase().trim();
  const sort = $<HTMLSelectElement>("cms-sort").value;
  const filtered = items.filter((item) => (!selectedPack || item.packId === selectedPack) && (!query || `${item.key} ${item.name} ${item.itemId ?? ""} ${packs.get(item.packId)?.title ?? ""}`.toLowerCase().includes(query)));
  filtered.sort(sort === "newest" ? (a, b) => b.uploaded.localeCompare(a.uploaded) : sort === "size" ? (a, b) => b.size - a.size : (a, b) => a.key.localeCompare(b.key));
  const groups = new Map<string, Online.LibraryTexture[]>();
  for (const item of filtered) { const key = `${item.packId}/${item.itemId || item.name}`; const group = groups.get(key) ?? []; group.push(item); groups.set(key, group); }
  $("cms-results").textContent = `${groups.size} item${groups.size === 1 ? "" : "s"} · ${filtered.length} map${filtered.length === 1 ? "" : "s"}`;
  const container = $("cms-grid"); container.replaceChildren();
  for (const maps of groups.values()) {
    const card = document.createElement("article"); card.className = "texture-cms-item-card";
    const open = document.createElement("button"); open.type = "button"; open.className = "texture-cms-item-open"; open.addEventListener("click", () => openItem([...maps]));
    const preview = document.createElement("span"); preview.className = "texture-cms-item-preview"; if (maps.length > 1) preview.classList.add("stacked");
    const preferred = [...maps].sort((a, b) => (a.channel === "diffuse" ? -1 : 0) - (b.channel === "diffuse" ? -1 : 0));
    for (const item of preferred.slice(0, 3).reverse()) { const img = document.createElement("img"); img.src = item.previewUrl; img.alt = ""; img.loading = "lazy"; preview.append(img); }
    const body = document.createElement("span"); const title = document.createElement("strong"); title.textContent = maps[0].itemId || maps[0].name; const meta = document.createElement("small"); meta.textContent = maps.length === 1 ? maps[0].channel || inferTextureChannel(maps[0].name) : `${maps.length} maps · ${maps.map((item) => item.channel || inferTextureChannel(item.name)).join(", ")}`; body.append(title, meta); open.append(preview, body); card.append(open); container.append(card);
  }
}

async function refresh(): Promise<void> {
  try { const data = await Online.libraryData(); textures = data.textures; depotPacks.clear(); for (const pack of data.packs) depotPacks.set(pack.id, pack); const select = $<HTMLSelectElement>("cms-import-pack"); const selected = select.value; select.replaceChildren(...[...depotPacks.values()].sort((a, b) => a.title.localeCompare(b.title)).map((pack) => new Option(pack.title, pack.id))); if (depotPacks.has(selectedPack)) select.value = selectedPack; else if (depotPacks.has(selected)) select.value = selected; renderImportItems(); render(); status("Library is up to date."); }
  catch (error) { status(`Could not load R2 depot: ${String(error)}`); render(); }
}

function openPack(id = ""): void {
  if (!guard()) return;
  editingPack = id; packDirty = false; setDirty();
  const pack = depotPacks.get(id);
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
  for (const item of staged) { const row = document.createElement("div"); const img = document.createElement("img"); img.src = item.preview; img.alt = ""; const input = document.createElement("input"); input.value = item.name; input.setAttribute("aria-label", "Texture name"); input.oninput = () => { item.name = slug(input.value); }; const group = document.createElement("input"); group.value = item.itemId; group.setAttribute("aria-label", "Material item"); group.oninput = () => { item.itemId = slug(group.value); }; const channel = document.createElement("input"); channel.value = item.channel; channel.setAttribute("aria-label", "Texture channel"); channel.oninput = () => { item.channel = slug(channel.value); }; const color = document.createElement("select"); color.setAttribute("aria-label", "Color space"); color.append(new Option("sRGB color", "srgb"), new Option("Data / linear", "data")); color.value = item.colorSpace; color.onchange = () => { item.colorSpace = color.value as TextureColorSpace; }; const source = document.createElement("small"); source.textContent = item.error ?? item.source; const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "Remove"; remove.onclick = () => { URL.revokeObjectURL(item.preview); staged = staged.filter((entry) => entry !== item); renderStaged(); }; row.append(img, input, group, channel, color, source, remove); list.append(row); }
  $<HTMLButtonElement>("cms-upload").disabled = !staged.length || busy; setDirty();
}

async function stage(): Promise<void> {
  const files = [...($<HTMLInputElement>("cms-files").files ?? [])]; const urls = $<HTMLTextAreaElement>("cms-urls").value.split(/\s+/).filter(Boolean); let failures = 0;
  const fallback = $<HTMLSelectElement>("cms-color").value as TextureColorSpace;
  const itemChoice = $<HTMLSelectElement>("cms-import-item").value;
  const chosenItem = itemChoice === "new" ? slug($<HTMLInputElement>("cms-new-item").value) : itemChoice.startsWith("existing:") ? itemChoice.slice("existing:".length) : "";
  if (itemChoice === "new" && !chosenItem) { $("cms-import-progress").textContent = "Enter an item ID before reviewing images."; return; }
  for (const file of files) { try { staged.push(await stagedTexture(file, file.name, file.name, chosenItem, fallback)); } catch { failures++; } }
  for (const url of urls) { try { const parsed = new URL(url); const filename = parsed.pathname.split("/").at(-1) ?? "texture"; $("cms-import-progress").textContent = `Fetching ${url}`; const response = await fetch(`/api/admin/library/source?url=${encodeURIComponent(url)}`); if (!response.ok) throw new Error(response.statusText); staged.push(await stagedTexture(await response.blob(), filename, url, chosenItem, fallback)); } catch { failures++; } }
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
      if (isHdr(item.file, item.source)) {
        if (!item.hdrPreview) throw new Error("HDR preview is unavailable");
        $("cms-import-progress").textContent = `Uploading ${done + 1} of ${staged.length}: ${item.name}`;
        await Online.uploadLibraryTexture({ category: pack.keyspace, name: slug(item.name), itemId: slug(item.itemId), channel: slug(item.channel), variant: "preview", format: "webp", width: item.hdrPreview.width, height: item.hdrPreview.height, blob: item.hdrPreview.blob, packId: pack.id, colorSpace: "data", tiling: false, source: item.source });
        await Online.uploadLibraryTexture({ category: pack.keyspace, name: slug(item.name), itemId: slug(item.itemId), channel: slug(item.channel), variant: "hdr", format: "hdr", width: 0, height: 0, blob: new Blob([item.file], { type: "image/vnd.radiance" }), packId: pack.id, colorSpace: "data", tiling: false, source: item.source });
        URL.revokeObjectURL(item.preview); staged = staged.filter((entry) => entry !== item); done++; renderStaged(); continue;
      }
      const selectedFormat = $<HTMLSelectElement>("cms-format").value;
      const sourceFormat = item.file.type === "image/jpeg" ? "jpg" : item.file.type === "image/png" ? "png" : item.file.type === "image/webp" ? "webp" : "";
      const format = (selectedFormat === "keep" ? sourceFormat : selectedFormat) as "webp" | "jpg" | "png";
      if (!format) throw new Error("Choose a conversion format for this image");
      const bitmap = await createImageBitmap(item.file);
      try { for (const [label, dimension] of [["preview", 256], ["2048", 2048], ["4096", 4096]] as const) { $("cms-import-progress").textContent = `Uploading ${done + 1} of ${staged.length}: ${item.name} · ${label}`; const output = await variant(bitmap, dimension, format); await Online.uploadLibraryTexture({ category: pack.keyspace, name: slug(item.name), itemId: slug(item.itemId), channel: slug(item.channel), variant: label, format, width: output.width, height: output.height, blob: output.blob, packId: pack.id, colorSpace: item.colorSpace, tiling: $<HTMLInputElement>("cms-tiling").checked, source: item.source }); } }
      finally { bitmap.close(); }
      URL.revokeObjectURL(item.preview); staged = staged.filter((entry) => entry !== item); done++;
    } catch (error) { item.error = String(error); }
    renderStaged();
  }
  busy = false; renderStaged(); await refresh(); $("cms-import-progress").textContent = `Uploaded ${done} image${done === 1 ? "" : "s"}${staged.length ? `; ${staged.length} need attention` : ""}.`;
}

export async function initLibrary2(): Promise<void> {
  const user = await Online.me().catch(() => null); if (!user) { location.replace(`/login?return=${encodeURIComponent(location.pathname)}`); return; } if (user.role !== "admin") { location.replace("/browse"); return; }
  $("header-signin-name").textContent = user.displayName; $("header-admin").hidden = user.studio === true; $("header-library").hidden = true;
  for (const id of ["cms-search", "cms-sort", "cms-pack-search"]) $(id).addEventListener("input", render);
  $("cms-refresh").addEventListener("click", () => void refresh()); $("cms-new-pack").addEventListener("click", () => openPack());
  $("cms-rebuild").addEventListener("click", async () => { if (!window.confirm("Rebuild the library index by scanning the R2 depot?")) return; status("Rebuilding the library index…"); try { const result = await Online.rebuildLibraryIndex(); await refresh(); status(`Rebuilt the index with ${result.textures} textures and ${result.packs} packs.`); } catch (error) { status(`Could not rebuild the index: ${String(error)}`); } });
  $("cms-migrate").addEventListener("click", async () => { if (!window.confirm("Add the complete v1 catalog and its pack metadata to the managed index?")) return; status("Migrating the v1 catalog…"); try { const result = await Online.migrateLegacyLibrary(); await refresh(); status(`Migrated ${result.textures} v1 textures and ${result.packs} packs.`); } catch (error) { status(`Could not migrate the v1 catalog: ${String(error)}`); } });
  $("cms-add").addEventListener("click", () => openImport());
  const importPack = $<HTMLSelectElement>("cms-import-pack"); importPack.replaceChildren(...[...depotPacks.values()].sort((a, b) => a.title.localeCompare(b.title)).map((pack) => new Option(pack.title, pack.id)));
  importPack.addEventListener("change", renderImportItems);
  $<HTMLSelectElement>("cms-import-item").addEventListener("change", renderImportItems);
  $("cms-pack-form").addEventListener("submit", (event) => void savePack(event as SubmitEvent)); $("cms-pack-form").addEventListener("input", () => { packDirty = true; setDirty(); }); $("cms-delete-pack").addEventListener("click", () => void deletePack());
  $("cms-stage").addEventListener("click", () => void stage()); $("cms-import-form").addEventListener("submit", (event) => void upload(event as SubmitEvent));
  document.querySelectorAll<HTMLButtonElement>("[data-close]").forEach((button) => button.addEventListener("click", () => { if (!guard()) return; if (button.dataset.close === "cms-import-dialog") clearStaged(); $<HTMLDialogElement>(button.dataset.close!).close(); packDirty = false; setDirty(); }));
  for (const id of ["cms-pack-dialog", "cms-import-dialog"]) $(id).addEventListener("cancel", (event) => { if (!guard()) { event.preventDefault(); return; } if (id === "cms-import-dialog") clearStaged(); packDirty = false; setDirty(); });
  window.addEventListener("beforeunload", (event) => { if (!packDirty && !staged.length && !busy) return; event.preventDefault(); event.returnValue = ""; });
  await refresh();
}
