import { registerTypeGUI, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import {
  allKeys,
  categories,
  previewUrl,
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
const categoryOptions = Object.fromEntries(["all", "default", ...Object.keys(categories)].map((name) => [name, name]));

function textureFilename(key: string): string {
  return key.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? key;
}

/** Build a Texture control descriptor for a schema. Value is a texture key. */
export function Texture(defaultKey: string): TweakRegister {
  return { type: "Texture", defaultValue: defaultKey, list: allKeys };
}

registerTypeGUI("Texture", (prop, labelKey) => {
  GUI.PushId(typeof labelKey === "string" ? labelKey : String(labelKey));
  GUI.BeginGroup("texture_picker", "div.col.texture_picker");
  GUI.BeginGroup("texture_value", "div.row");
  GUI.BeginGroup("texture_controls", "div.col.texture_controls");
  GUI.BeginGroup("texture_label", "div.row");
  GUI.Label(labelKey);
  GUI.EndGroup();
  const categoryKey = String(labelKey);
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
  GUI.BeginGroup("tex_nav", "div.row.tex_nav");
  if (GUI.Button('<{chevronLeft}>')) {
    prop.value = stepKey(prop.value, -1);
    changed = true;
  }
  if (GUI.Button('<{chevronRight}>')) {
    prop.value = stepKey(prop.value, 1);
    changed = true;
  }
  if (GUI.Button("R")) {
    prop.value = allKeys.length
      ? allKeys[(Math.random() * allKeys.length) | 0]
      : prop.value;
    changed = true;
  }
  GUI.EndGroup();
  if (prop.value === WEBCAM_TEXTURE_KEY && GUI.Button("Ask for webcam")) {
    askForWebcam();
  }
  GUI.EndGroup();
  GUI.Html(
    "div.texture_preview",
    prop.value === WEBCAM_TEXTURE_KEY
      ? `<video data-webcam-preview autoplay muted playsinline poster="${previewUrl(prop.value)}"></video>`
      : `<img src="${previewUrl(prop.value)}" alt="${prop.value}">`,
  );
  GUI.EndGroup();
  GUI.EndGroup();
  GUI.PopId();
  return changed;
});

registerColorPicker();
