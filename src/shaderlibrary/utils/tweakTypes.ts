import { registerTypeGUI, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import {
  allKeys,
  categories,
  previewUrl,
  setTexturePreviewOverride,
  WEBCAM_TEXTURE_KEY,
} from "./textures";
import { registerColorPicker } from "./colorPicker";
import { askForWebcam } from "../Webcam";

export { Color } from "./colorPicker";

/**
 * Custom tweak types beyond the built-ins. Importing this module registers
 * their GUI constructors as a side effect (do not tree-shake it away).
 *
 * Colours use a custom HSV picker (colorPicker.ts) that replaces the built-in
 * `Color` type. The value is a vec4 `[r, g, b, a]` in 0..1 — read/written
 * directly. The picker assigns a fresh array on each change so tweaks'
 * reference-based dirty/save detection works.
 */

function stepKey(current: string, dir: number): string {
  if (allKeys.length === 0) return current;
  const i = allKeys.indexOf(current);
  const n = ((i < 0 ? 0 : i) + dir + allKeys.length) % allKeys.length;
  return allKeys[n];
}

const categoryByLabel = new Map<string, string>();
const categoryTargetByLabel = new Map<string, { category: string }>();
const browserOpenByLabel = new Map<string, boolean>();
const textureBrowserClosers = new Map<string, () => void>();
const categoryOptions = Object.fromEntries(["all", "default", ...Object.keys(categories)].map((name) => [name, name]));
const mousePreviewStorageKey = "restofus:texture-mouse-preview";
let mousePreviewEnabled = localStorage.getItem(mousePreviewStorageKey) !== "false";
let texturePointerX = 0;
let texturePointerY = 0;
let textureScrollFrame = 0;
let previewedTextureUniform: string | undefined;

function updateTexturePreview(target: EventTarget | null): void {
  if (!mousePreviewEnabled) {
    if (previewedTextureUniform) setTexturePreviewOverride(previewedTextureUniform);
    previewedTextureUniform = undefined;
    return;
  }
  const image = previewImage(target);
  const uniformName = image?.dataset.texturePreviewUniform;
  if (previewedTextureUniform && previewedTextureUniform !== uniformName) {
    setTexturePreviewOverride(previewedTextureUniform);
  }
  if (image && uniformName) {
    setTexturePreviewOverride(uniformName, image.dataset.textureKey);
    previewedTextureUniform = uniformName;
  } else {
    previewedTextureUniform = undefined;
  }
}

const updateTexturePointer = (event: MouseEvent | PointerEvent) => {
  texturePointerX = event.clientX;
  texturePointerY = event.clientY;
  updateTexturePreview(event.target);
};

document.addEventListener("pointermove", updateTexturePointer);
document.addEventListener("mousemove", updateTexturePointer);
document.addEventListener("pointerover", (event) => updateTexturePreview(event.target));
document.addEventListener("pointerout", (event) => updateTexturePreview(event.relatedTarget));

document.addEventListener("scroll", (event) => {
  if (!(event.target instanceof Element) || !event.target.matches(".texture_library")) return;
  cancelAnimationFrame(textureScrollFrame);
  textureScrollFrame = requestAnimationFrame(() => {
    updateTexturePreview(document.elementFromPoint(texturePointerX, texturePointerY));
  });
}, true);

document.addEventListener("pointerdown", (event) => {
  if (!(event.target instanceof Node)) return;
  for (const [uniformName, close] of textureBrowserClosers) {
    const marker = document.querySelector(
      `[data-texture-selector-uniform="${CSS.escape(uniformName)}"]`,
    );
    if (!marker?.closest(".texture_picker")?.contains(event.target)) close();
  }
});

function textureFilename(key: string): string {
  return key.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? key;
}

function textureUniformName(labelKey: string | number): string {
  const label = String(labelKey);
  const match = label.match(/::"([^"]+)"/);
  return match?.[1] ?? label.split("::", 1)[0];
}

function previewImage(target: EventTarget | null): HTMLImageElement | null {
  return target instanceof Element
    ? target.closest<HTMLImageElement>("img[data-texture-preview-uniform]")
    : null;
}

/** Build a Texture control descriptor for a schema. Value is a texture key. */
export function Texture(defaultKey: string): TweakRegister {
  return { type: "Texture", defaultValue: defaultKey, list: allKeys };
}

registerTypeGUI("Texture", (prop, labelKey) => {
  const uniformName = textureUniformName(labelKey);
  GUI.PushId(typeof labelKey === "string" ? labelKey : String(labelKey));
  GUI.BeginGroup("texture_picker", "div.col.texture_picker");
  const browserOpen = GUI.Ref("texture_browser_open", false);
  const textureSource = GUI.Ref(
    "texture_source",
    prop.value === WEBCAM_TEXTURE_KEY ? "webcam" : "library",
  );
  const setBrowserOpen = (open: boolean) => {
    browserOpen(open);
    if (open) textureSource(prop.value === WEBCAM_TEXTURE_KEY ? "webcam" : "library");
    else setTexturePreviewOverride(uniformName);
  };
  if (!browserOpen() || textureSource() !== "library") {
    setTexturePreviewOverride(uniformName);
  }
  GUI.BeginGroup("texture_value", "div.row.texture_value");
  GUI.BeginGroup("texture_controls", "div.col.texture_controls");
  GUI.BeginGroup("texture_heading", "div.row.texture_heading");
  GUI.Label(labelKey);
  GUI.Html("span.texture_name", textureFilename(prop.value));
  GUI.EndGroup();
  const categoryKey = uniformName;
  const currentCategory = categoryByLabel.get(categoryKey) ?? prop.value.split("/")[0];
  const categoryTarget = categoryTargetByLabel.get(categoryKey) ?? { category: currentCategory };
  categoryTargetByLabel.set(categoryKey, categoryTarget);
  GUI.BeginGroup("category_file_row", "div.row.category_file_row");
  let changed = GUI.SelectInput(categoryTarget, "category", categoryOptions);
  if (categoryTarget.category !== currentCategory) {
    categoryByLabel.set(categoryKey, categoryTarget.category);
    const nextKeys = categoryTarget.category === "all" ? allKeys : categoryTarget.category === "default" ? [allKeys[0]] : categories[categoryTarget.category] ?? [];
    if (nextKeys.length && !nextKeys.includes(prop.value)) {
      prop.value = nextKeys[0];
      changed = true;
    }
  }
  const fileKeys = categoryTarget.category === "all" ? allKeys : categoryTarget.category === "default" ? [allKeys[0]] : categories[categoryTarget.category] ?? [];
  changed = GUI.SelectInput(prop, labelKey, Object.fromEntries(fileKeys.map((key) => [key, textureFilename(key)]))) || changed;
  GUI.EndGroup();
  GUI.BeginGroup("texture_actions", "div.row.texture_actions");
  if (GUI.ToggleButtonInput("<{menu}>", browserOpen)) setBrowserOpen(browserOpen());
  if (GUI.ButtonInput('<{chevronLeft}>')) {
    prop.value = stepKey(prop.value, -1);
    textureSource("library");
    changed = true;
  }
  if (GUI.ButtonInput('<{chevronRight}>')) {
    prop.value = stepKey(prop.value, 1);
    textureSource("library");
    changed = true;
  }
  if (GUI.ButtonInput("R")) {
    prop.value = allKeys.length
      ? allKeys[(Math.random() * allKeys.length) | 0]
      : prop.value;
    textureSource(prop.value === WEBCAM_TEXTURE_KEY ? "webcam" : "library");
    changed = true;
  }
  GUI.EndGroup();
  if (prop.value === WEBCAM_TEXTURE_KEY && GUI.Button("Ask for webcam")) {
    askForWebcam();
  }
  GUI.EndGroup();
  GUI.BeginGroup("texture_preview", "div.texture_preview");
  if (GUI.ButtonInput(
    prop.value === WEBCAM_TEXTURE_KEY
      ? `<video data-webcam-preview data-texture-selector-uniform="${uniformName}" autoplay muted playsinline poster="${previewUrl(prop.value)}"></video>`
      : `<img src="${previewUrl(prop.value)}" alt="${prop.value}" data-texture-selector-uniform="${uniformName}">`,
  )) {
    setBrowserOpen(!browserOpen());
  }
  GUI.EndGroup();
  GUI.EndGroup();
  const wasOpen = browserOpenByLabel.get(uniformName) ?? false;
  if (browserOpen()) {
    GUI.BeginGroup("texture_browser", "div.col.texture_browser");
    GUI.BeginGroup("texture_source_header", "div.row.texture_source_header");
    GUI.BeginToggleGroup("texture_sources", textureSource);
    GUI.ToggleButtonInput("library");
    GUI.ToggleButtonInput("webcam");
    GUI.EndToggleGroup();
    if (GUI.ButtonInput("<{close}>")) {
      setBrowserOpen(false);
    }
    GUI.EndGroup();
    if (textureSource() === "library") {
      const mousePreview = GUI.Ref("@texture_mouse_preview", mousePreviewEnabled);
      GUI.BeginGroup("texture_preview_setting", "div.row.texture_preview_setting");
      if (GUI.ToggleButtonInput('<span class="icon" data-icon="symbol eye"></span><span>mouse preview</span>', mousePreview)) {
        mousePreviewEnabled = mousePreview();
        localStorage.setItem(mousePreviewStorageKey, String(mousePreviewEnabled));
        if (!mousePreviewEnabled) updateTexturePreview(null);
      }
      GUI.EndGroup();
      GUI.BeginGroup("texture_library", "div.col.texture_library");
      for (const [category, keys] of Object.entries(categories)) {
        if (category === WEBCAM_TEXTURE_KEY) continue;
        GUI.BeginGroup(`texture_category_${category}`, "section.col.texture_category");
        GUI.Html("h3.texture_category_heading", category);
        GUI.BeginGroup(`texture_grid_${category}`, "div.texture_library_grid");
        for (const key of keys) {
          if (GUI.ButtonInput(`<img src="${previewUrl(key)}" alt="${textureFilename(key)}" data-texture-preview-uniform="${uniformName}" data-texture-key="${key}" data-selected="${key === prop.value}" loading="lazy" decoding="async">`)) {
            prop.value = key;
            setBrowserOpen(false);
            changed = true;
          }
        }
        GUI.EndGroup();
        GUI.EndGroup();
      }
      GUI.EndGroup();
    } else if (textureSource() === "webcam") {
      setTexturePreviewOverride(uniformName);
      if (prop.value !== WEBCAM_TEXTURE_KEY) {
        prop.value = WEBCAM_TEXTURE_KEY;
        changed = true;
      }
    }
    GUI.EndGroup();
    if (!wasOpen && textureSource() === "library") {
      requestAnimationFrame(() => {
        const selected = document.querySelector<HTMLImageElement>(
          `img[data-texture-preview-uniform="${CSS.escape(uniformName)}"][data-selected="true"]`,
        );
        selected?.scrollIntoView({ block: "center", inline: "nearest" });
      });
    }
  }
  if (browserOpen()) textureBrowserClosers.set(uniformName, () => setBrowserOpen(false));
  else textureBrowserClosers.delete(uniformName);
  browserOpenByLabel.set(uniformName, browserOpen());
  GUI.EndGroup();
  GUI.PopId();
  return changed;
});

registerColorPicker();
