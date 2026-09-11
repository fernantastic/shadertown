import { registerTypeGUI, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import { allKeys } from "./textures";
import { registerColorPicker } from "./colorPicker";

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

/** Texture options as a `{ key: key }` map so the <select> value stays the key
 *  string (an array list would store the option index instead). Rebuilt
 *  lazily whenever allKeys grows (e.g. a project's textures are registered
 *  after this module first loads — see registerProjectTextures in textures.ts). */
let textureOptionsCache: Record<string, string> | null = null;
let textureOptionsCacheLength = -1;
function textureOptions(): Record<string, string> {
  if (!textureOptionsCache || textureOptionsCacheLength !== allKeys.length) {
    textureOptionsCache = Object.fromEntries(allKeys.map((k) => [k, k]));
    textureOptionsCacheLength = allKeys.length;
  }
  return textureOptionsCache;
}

function stepKey(current: string, dir: number): string {
  if (allKeys.length === 0) return current;
  const i = allKeys.indexOf(current);
  const n = ((i < 0 ? 0 : i) + dir + allKeys.length) % allKeys.length;
  return allKeys[n];
}

/** Build a Texture control descriptor for a schema. Value is a texture key. */
export function Texture(defaultKey: string): TweakRegister {
  return { type: "Texture", defaultValue: defaultKey, list: allKeys };
}

// A texture picker: a key dropdown plus prev / random / next buttons.
registerTypeGUI("Texture", (prop, labelKey) => {
  // Push the control's label as the id scope BEFORE opening the row, so each
  // texture control gets its own `tex_nav` group (the widget identity keys on the
  // active id) instead of all of them collapsing into one shared row.
  GUI.PushId(typeof labelKey === "string" ? labelKey : String(labelKey));
  GUI.BeginGroup("tex_nav", "div.row");
  let changed = GUI.Select(prop, labelKey, textureOptions());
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
  GUI.PopId();
  return changed;
});

registerColorPicker();
