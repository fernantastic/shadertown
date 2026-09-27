import * as Online from "../online";
import shaderlibraryManifest from "./assets/shaderlibrary-assets.json";

interface PendingTexture {
  id: string;
  name: string;
  variants: Record<"preview" | "2048" | "4096", { width: number; height: number; blob: Blob }>;
  previewUrl: string;
  source: string;
  format: "webp" | "jpg" | "png";
  colorSpace: "srgb" | "data";
  tiling: boolean;
  error?: string;
}

interface SourceTexture {
  id: string;
  name: string;
  blob: Blob;
  source: string;
  previewUrl: string;
  format: "keep" | "webp" | "jpg" | "png";
  colorSpace: "srgb" | "data";
  tiling: boolean;
}

const webpQuality = 0.99;
let queue: PendingTexture[] = [];
let sourceQueue: SourceTexture[] = [];
const packs = new Map<string, Online.LibraryPack>(Object.entries(shaderlibraryManifest.packs).map(([id, pack]) => [id, { id, ...pack }]));
let packsInitialized = false;
let packMetadataDirty = false;

function hasUnsavedChanges(): boolean {
  const files = (document.getElementById("library-files") as HTMLInputElement | null)?.files?.length ?? 0;
  const urls = (document.getElementById("library-urls") as HTMLTextAreaElement | null)?.value.trim() ?? "";
  return packMetadataDirty || sourceQueue.length > 0 || queue.length > 0 || files > 0 || Boolean(urls);
}

function normalizedName(value: string, fallback = "texture"): string {
  return value.toLowerCase().replace(/[?#].*$/, "").split("/").at(-1)?.replace(/\.[^.]+$/, "").replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || fallback;
}

function imageBlob(canvas: HTMLCanvasElement, format: "webp" | "jpg" | "png"): Promise<Blob> {
  const type = format === "jpg" ? "image/jpeg" : `image/${format}`;
  return new Promise((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error(`${format.toUpperCase()} conversion failed`)), type, format === "png" ? undefined : webpQuality));
}

async function createVariant(bitmap: ImageBitmap, maxDimension: number, format: "webp" | "jpg" | "png"): Promise<{ width: number; height: number; blob: Blob }> {
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw new Error("Canvas is unavailable");
  context.drawImage(bitmap, 0, 0, width, height);
  return { width, height, blob: await imageBlob(canvas, format) };
}

async function processBlob(blob: Blob, source: string, preferredName: string, requestedFormat: SourceTexture["format"], colorSpace: "srgb" | "data", tiling: boolean): Promise<PendingTexture> {
  const extension = preferredName.toLowerCase().match(/\.(jpe?g|png|webp)(?:[?#].*)?$/)?.[1]?.replace("jpeg", "jpg");
  const sourceFormat = blob.type === "image/jpeg" || blob.type === "image/jpg" ? "jpg" : blob.type === "image/png" ? "png" : blob.type === "image/webp" ? "webp" : extension ?? "";
  if (requestedFormat === "keep" && !sourceFormat) throw new Error(`Keeping ${blob.type || "this source format"} is not supported. Choose WebP, JPEG, or PNG.`);
  const format = (requestedFormat === "keep" ? sourceFormat : requestedFormat) as "webp" | "jpg" | "png";
  const bitmap = await createImageBitmap(blob);
  const variants = {
    preview: await createVariant(bitmap, 256, format),
    "2048": await createVariant(bitmap, 2048, format),
    "4096": await createVariant(bitmap, 4096, format),
  };
  bitmap.close();
  return {
    id: crypto.randomUUID(),
    name: normalizedName(preferredName),
    variants,
    previewUrl: URL.createObjectURL(variants.preview.blob),
    source,
    format,
    colorSpace,
    tiling,
  };
}

function setPackFields(pack?: Online.LibraryPack): void {
  (document.getElementById("library-pack-id") as HTMLInputElement).value = pack?.id ?? "";
  (document.getElementById("library-category") as HTMLInputElement).value = pack?.keyspace ?? "";
  (document.getElementById("library-pack-title") as HTMLInputElement).value = pack?.title ?? "";
  (document.getElementById("library-pack-author") as HTMLInputElement).value = pack?.author ?? "";
  (document.getElementById("library-pack-url") as HTMLInputElement).value = pack?.url ?? "";
  (document.getElementById("library-pack-license") as HTMLInputElement).value = pack?.license ?? "";
  (document.getElementById("library-pack-tags") as HTMLInputElement).value = pack?.tags.join(", ") ?? "";
  (document.getElementById("library-pack-notice") as HTMLTextAreaElement).value = pack?.requiresNotice ?? "";
  packMetadataDirty = false;
}

function selectedPack(): Online.LibraryPack | null {
  const id = normalizedName((document.getElementById("library-pack-id") as HTMLInputElement).value, "");
  const keyspace = normalizedName((document.getElementById("library-category") as HTMLInputElement).value, "");
  const title = (document.getElementById("library-pack-title") as HTMLInputElement).value.trim();
  if (!id || !keyspace || !title) return null;
  const notice = (document.getElementById("library-pack-notice") as HTMLTextAreaElement).value.trim();
  return {
    id,
    keyspace,
    title,
    author: (document.getElementById("library-pack-author") as HTMLInputElement).value.trim(),
    url: (document.getElementById("library-pack-url") as HTMLInputElement).value.trim(),
    license: (document.getElementById("library-pack-license") as HTMLInputElement).value.trim(),
    tags: (document.getElementById("library-pack-tags") as HTMLInputElement).value.split(",").map((tag) => tag.trim()).filter(Boolean),
    ...(notice ? { requiresNotice: notice } : {}),
  };
}

function renderPackOptions(): void {
  const select = document.getElementById("library-pack-select") as HTMLSelectElement;
  const copy = document.getElementById("library-pack-copy") as HTMLSelectElement;
  const selected = select.value;
  const sortedPacks = [...packs.values()].sort((a, b) => a.title.localeCompare(b.title));
  select.replaceChildren(new Option("New pack…", ""), ...sortedPacks.map((pack) => new Option(`${pack.title} (${pack.id})`, pack.id)));
  copy.replaceChildren(new Option("Choose a pack…", ""), ...sortedPacks.map((pack) => new Option(`${pack.title} (${pack.id})`, pack.id)));
  if (packs.has(selected)) select.value = selected;
  if (!packsInitialized) {
    packsInitialized = true;
    select.value = "";
    setPackFields();
  }
}

async function persistSelectedPack(): Promise<Online.LibraryPack> {
  const pack = selectedPack();
  if (!pack) throw new Error("Pack ID, keyspace, and title are required.");
  await Online.saveLibraryPack(pack);
  packs.set(pack.id, pack);
  renderPackOptions();
  (document.getElementById("library-pack-select") as HTMLSelectElement).value = pack.id;
  packMetadataDirty = false;
  return pack;
}

function renderSourceQueue(): void {
  const container = document.getElementById("library-source-queue")!;
  container.replaceChildren();
  for (const item of sourceQueue) {
    const card = document.createElement("article");
    card.className = "library-texture-card";
    const image = document.createElement("img");
    image.src = item.previewUrl;
    image.alt = item.name;
    const name = document.createElement("input");
    name.value = item.name;
    name.setAttribute("aria-label", "Texture name");
    name.oninput = () => { item.name = normalizedName(name.value); };
    const format = document.createElement("select");
    format.setAttribute("aria-label", "Output format");
    format.append(new Option("Keep source format", "keep"), new Option("Convert to WebP", "webp"), new Option("Convert to JPEG", "jpg"), new Option("Convert to PNG", "png"));
    format.value = item.format;
    format.onchange = () => { item.format = format.value as SourceTexture["format"]; };
    const colorSpace = document.createElement("select");
    colorSpace.setAttribute("aria-label", "Color space");
    colorSpace.append(new Option("sRGB color", "srgb"), new Option("Data / linear", "data"));
    colorSpace.value = item.colorSpace;
    colorSpace.onchange = () => { item.colorSpace = colorSpace.value as "srgb" | "data"; };
    const tilingLabel = document.createElement("label");
    tilingLabel.className = "library-checkbox";
    const tiling = document.createElement("input");
    tiling.type = "checkbox";
    tiling.checked = item.tiling;
    tiling.onchange = () => { item.tiling = tiling.checked; };
    tilingLabel.append(tiling, "Tileable");
    const source = document.createElement("small");
    source.textContent = item.source;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.onclick = () => {
      URL.revokeObjectURL(item.previewUrl);
      sourceQueue = sourceQueue.filter((candidate) => candidate.id !== item.id);
      renderSourceQueue();
    };
    card.append(image, name, source, format, colorSpace, tilingLabel, remove);
    container.appendChild(card);
  }
  (document.getElementById("library-process") as HTMLButtonElement).disabled = sourceQueue.length === 0;
}

function renderQueue(): void {
  const container = document.getElementById("library-queue")!;
  container.replaceChildren();
  for (const item of queue) {
    const card = document.createElement("article");
    card.className = "library-texture-card";
    const image = document.createElement("img");
    image.src = item.previewUrl;
    image.alt = item.name;
    const input = document.createElement("input");
    input.value = item.name;
    input.setAttribute("aria-label", "Texture name");
    input.oninput = () => { item.name = normalizedName(input.value); };
    const details = document.createElement("small");
    const totalSize = Object.values(item.variants).reduce((sum, variant) => sum + variant.blob.size, 0);
    details.textContent = `${item.format.toUpperCase()} · 256 / 2048 / 4096 · ${(totalSize / 1024 / 1024).toFixed(1)} MB`;
    const source = document.createElement("small");
    source.textContent = item.error ?? "Source / provenance";
    const sourceInput = document.createElement("input");
    sourceInput.value = item.source;
    sourceInput.setAttribute("aria-label", "Texture source");
    sourceInput.oninput = () => { item.source = sourceInput.value.trim(); };
    const colorSpace = document.createElement("select");
    colorSpace.setAttribute("aria-label", "Color space");
    colorSpace.append(new Option("sRGB color", "srgb"), new Option("Data / linear", "data"));
    colorSpace.value = item.colorSpace;
    colorSpace.onchange = () => { item.colorSpace = colorSpace.value as "srgb" | "data"; };
    const tilingLabel = document.createElement("label");
    tilingLabel.className = "library-checkbox";
    const tiling = document.createElement("input");
    tiling.type = "checkbox";
    tiling.checked = item.tiling;
    tiling.onchange = () => { item.tiling = tiling.checked; };
    tilingLabel.append(tiling, "Tileable");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.onclick = () => {
      URL.revokeObjectURL(item.previewUrl);
      queue = queue.filter((candidate) => candidate.id !== item.id);
      renderQueue();
    };
    card.append(image, input, details, source, sourceInput, colorSpace, tilingLabel, remove);
    container.appendChild(card);
  }
  (document.getElementById("library-upload") as HTMLButtonElement).disabled = queue.length === 0;
}

function parsedUrls(): string[] {
  const value = (document.getElementById("library-urls") as HTMLTextAreaElement).value;
  return [...new Set(value.split(/\s+/).map((part) => part.trim()).filter(Boolean))];
}

async function getTextures(): Promise<void> {
  const status = document.getElementById("library-import-status")!;
  const button = document.getElementById("library-get-textures") as HTMLButtonElement;
  const files = [...((document.getElementById("library-files") as HTMLInputElement).files ?? [])];
  const urls = parsedUrls();
  if (!files.length && !urls.length) {
    status.textContent = "Choose files or paste image URLs first.";
    return;
  }
  button.disabled = true;
  const inputs: Array<{ blob: Blob; source: string; name: string }> = files.map((file) => ({ blob: file, source: file.name, name: file.name }));
  let failures = 0;
  for (const url of urls) {
    status.textContent = `Downloading ${url}…`;
    try {
      const response = await fetch(`/api/admin/library/source?url=${encodeURIComponent(url)}`);
      if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error ?? response.statusText);
      inputs.push({ blob: await response.blob(), source: url, name: new URL(url).pathname });
    } catch {
      failures++;
    }
  }
  const defaultFormat = (document.getElementById("library-output-format") as HTMLSelectElement).value as SourceTexture["format"];
  const defaultColorSpace = (document.getElementById("library-color-space") as HTMLSelectElement).value as "srgb" | "data";
  const defaultTiling = (document.getElementById("library-tiling") as HTMLInputElement).checked;
  for (const input of inputs) {
    sourceQueue.push({ id: crypto.randomUUID(), name: normalizedName(input.name), blob: input.blob, source: input.source, previewUrl: URL.createObjectURL(input.blob), format: defaultFormat, colorSpace: defaultColorSpace, tiling: defaultTiling });
  }
  renderSourceQueue();
  (document.getElementById("library-files") as HTMLInputElement).value = "";
  (document.getElementById("library-urls") as HTMLTextAreaElement).value = "";
  button.disabled = false;
  status.textContent = `Got ${inputs.length} texture${inputs.length === 1 ? "" : "s"}${failures ? `; ${failures} failed` : ""}. Choose settings, then process.`;
}

async function processInputs(): Promise<void> {
  const status = document.getElementById("library-import-status")!;
  const button = document.getElementById("library-process") as HTMLButtonElement;
  button.disabled = true;
  let processed = 0;
  let failures = 0;
  let lastError = "";
  const total = sourceQueue.length;
  for (const item of [...sourceQueue]) {
    status.textContent = `Processing ${processed + failures + 1} of ${total}…`;
    try {
      queue.push(await processBlob(item.blob, item.source, item.name, item.format, item.colorSpace, item.tiling));
      URL.revokeObjectURL(item.previewUrl);
      sourceQueue = sourceQueue.filter((candidate) => candidate.id !== item.id);
      processed++;
    } catch (cause) {
      failures++;
      lastError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  renderSourceQueue();
  renderQueue();
  status.textContent = `Processed ${processed} texture${processed === 1 ? "" : "s"}${failures ? `; ${failures} failed${lastError ? `: ${lastError}` : ""}` : ""}.`;
}

async function loadDepot(): Promise<void> {
  const status = document.getElementById("library-depot-status")!;
  const container = document.getElementById("library-depot")!;
  status.textContent = "Loading…";
  let data: { textures: Online.LibraryTexture[]; packs: Online.LibraryPack[] };
  try {
    data = await Online.libraryData();
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
    return;
  }
  for (const pack of data.packs) packs.set(pack.id, pack);
  renderPackOptions();
  const textures = data.textures;
  container.replaceChildren();
  for (const texture of textures) {
    const card = document.createElement("article");
    card.className = "library-texture-card";
    const image = document.createElement("img");
    image.src = texture.previewUrl;
    image.alt = texture.name;
    image.loading = "lazy";
    const name = document.createElement("strong");
    name.textContent = texture.name;
    const category = document.createElement("small");
    const texturePack = packs.get(texture.packId);
    category.textContent = `${(texturePack?.title ?? texture.packId) || "No pack"} · ${texture.category} · ${texture.format.toUpperCase()} · ${texture.colorSpace} · ${texture.tiling ? "tileable" : "not tileable"} · ${(texture.size / 1024).toFixed(0)} KB`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete";
    remove.onclick = async () => {
      if (!window.confirm(`Delete ${texture.category}/${texture.name}?`)) return;
      remove.disabled = true;
      try {
        await Online.deleteLibraryTexture(texture.id);
        await loadDepot();
      } catch (cause) {
        status.textContent = cause instanceof Error ? cause.message : String(cause);
        remove.disabled = false;
      }
    };
    card.append(image, name, category, remove);
    container.appendChild(card);
  }
  status.textContent = `${textures.length} texture${textures.length === 1 ? "" : "s"}.`;
}

async function uploadQueue(): Promise<void> {
  const status = document.getElementById("library-import-status")!;
  const button = document.getElementById("library-upload") as HTMLButtonElement;
  button.disabled = true;
  let pack: Online.LibraryPack;
  try {
    pack = await persistSelectedPack();
  } catch (cause) {
    status.textContent = cause instanceof Error ? cause.message : String(cause);
    button.disabled = false;
    return;
  }
  const category = pack.keyspace;
  let uploaded = 0;
  let uploadedVariants = 0;
  const totalVariants = queue.length * 3;
  for (const item of [...queue]) {
    try {
      for (const variantName of ["preview", "2048", "4096"] as const) {
        const variant = item.variants[variantName];
        status.textContent = `Uploading variant ${uploadedVariants + 1} of ${totalVariants}…`;
        await Online.uploadLibraryTexture({ category, name: item.name, variant: variantName, format: item.format, width: variant.width, height: variant.height, blob: variant.blob, packId: pack.id, colorSpace: item.colorSpace, tiling: item.tiling, source: item.source });
        uploadedVariants++;
      }
      URL.revokeObjectURL(item.previewUrl);
      queue = queue.filter((candidate) => candidate.id !== item.id);
      uploaded++;
    } catch (cause) {
      item.error = cause instanceof Error ? cause.message : String(cause);
    }
    renderQueue();
  }
  status.textContent = `Uploaded ${uploaded} texture${uploaded === 1 ? "" : "s"}${queue.length ? `; ${queue.length} failed` : ""}.`;
  await loadDepot();
}

export async function initLibrary(): Promise<void> {
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent(window.location.pathname)}`);
    return;
  }
  if (user.role !== "admin") {
    window.location.replace("/browse");
    return;
  }
  document.getElementById("header-signin-name")!.textContent = user.displayName;
  document.getElementById("header-admin")!.hidden = false;
  document.getElementById("header-library")!.hidden = true;
  document.getElementById("library-get-textures")!.addEventListener("click", () => void getTextures());
  document.getElementById("library-process")!.addEventListener("click", () => void processInputs());
  document.getElementById("library-upload")!.addEventListener("click", () => void uploadQueue());
  document.getElementById("library-refresh")!.addEventListener("click", () => void loadDepot());
  document.getElementById("library-pack-save")!.addEventListener("click", async () => {
    const status = document.getElementById("library-import-status")!;
    try {
      const pack = await persistSelectedPack();
      status.textContent = `Saved pack ${pack.title}.`;
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  document.getElementById("library-pack-select")!.addEventListener("change", (event) => {
    const id = (event.currentTarget as HTMLSelectElement).value;
    setPackFields(packs.get(id));
  });
  document.getElementById("library-pack-copy")!.addEventListener("change", (event) => {
    const copy = event.currentTarget as HTMLSelectElement;
    const pack = packs.get(copy.value);
    if (!pack) return;
    setPackFields(pack);
    (document.getElementById("library-pack-select") as HTMLSelectElement).value = "";
    const id = document.getElementById("library-pack-id") as HTMLInputElement;
    id.value = "";
    id.focus();
    copy.value = "";
    packMetadataDirty = true;
  });
  for (const id of ["library-pack-id", "library-category", "library-pack-title", "library-pack-author", "library-pack-url", "library-pack-license", "library-pack-tags", "library-pack-notice"]) {
    document.getElementById(id)!.addEventListener("input", () => { packMetadataDirty = true; });
  }
  window.addEventListener("beforeunload", (event) => {
    if (!hasUnsavedChanges()) return;
    event.preventDefault();
    event.returnValue = "";
  });
  await loadDepot();
}
