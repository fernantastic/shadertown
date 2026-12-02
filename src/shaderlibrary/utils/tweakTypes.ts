import site from "../../../site.config.json" with { type: "json" };
import { registerTypeGUI, TweakRegister } from "../thirdparty/tweaks/tweaks/tweaks";
import { GUI } from "../thirdparty/tweaks/tweaks/gui";
import {
  allKeys,
  categories,
  textureGroups,
  getTextureCategory,
  DEFAULT_TEXTURE_KEY,
  previewUrl,
  getTextureUrlFailure,
  getRecentTextureUrls,
  forgetRecentTextureUrl,
  requestTextureUrlRefresh,
  setTextureUrlFailure,
  setTexturePreviewOverride,
  UPLOAD_TEXTURE_KEY,
  WEBCAM_TEXTURE_KEY,
} from "./textures";
import { registerColorPicker } from "./colorPicker";
import { activateAudioSource, audioSourceStatus, audioSettings } from "./audioTextures";
import { openAudioSettingsPopup } from "./audioSettingsPopup";
import { createAudioSelector } from "./audioSelector";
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

function stepKeyFrom(keys: readonly string[], current: string, dir: number): string {
  if (keys.length === 0) return current;
  const i = keys.indexOf(current);
  if (i < 0) return dir < 0 ? keys[keys.length - 1] : keys[0];
  return keys[(i + dir + keys.length) % keys.length];
}

function stepKey(current: string, dir: number): string {
  return stepKeyFrom(allKeys, current, dir);
}

function textureUrlFilename(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const filename = pathname.split("/").filter(Boolean).pop();
    return filename ? decodeURIComponent(filename) : new URL(url).hostname;
  } catch {
    return url;
  }
}

const categoryByLabel = new Map<string, string>();
const categoryTargetByLabel = new Map<string, { category: string }>();
const textureUrlByLabel = new Map<string, { url: string }>();
const textureUrlCommitRequests = new Set<string>();
const textureLibrarySelectionRequests = new Map<string, string>();
const textureBrowserClosers = new Map<string, () => void>();
const libraryScrollInitialized = new Set<string>();
const libraryScrollRequests = new Set<string>();
const textureOptionLists = new Map<string, { keys: string[]; options: Record<string, string> }>();

function textureOptions(id: string, keys: readonly string[], label: (key: string) => string): Record<string, string> {
  let cached = textureOptionLists.get(id);
  if (!cached) {
    cached = { keys: [], options: {} };
    textureOptionLists.set(id, cached);
  }
  if (cached.keys.length !== keys.length || cached.keys.some((key, index) => key !== keys[index])) {
    for (const key of cached.keys) delete cached.options[key];
    for (const key of keys) cached.options[key] = label(key);
    cached.keys = [...keys];
  }
  return cached.options;
}

const categoryOptions = () => textureOptions("categories", ["all", "default", ...Object.keys(categories)], name => name);
const mousePreviewStorageKey = `${site.slug}:texture-mouse-preview`;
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

document.addEventListener("click", (event) => {
  const image = previewImage(event.target);
  const uniformName = image?.dataset.texturePreviewUniform;
  const key = image?.dataset.textureKey;
  if (uniformName && key) textureLibrarySelectionRequests.set(uniformName, key);
}, true);

function queueTextureUrlCommit(target: EventTarget | null): void {
  if (!(target instanceof HTMLInputElement) || !target.closest(".texture_url_controls")) return;
  const uniformName = target.closest(".texture_picker")?.querySelector<HTMLElement>("[data-texture-selector-uniform]")?.dataset.textureSelectorUniform;
  if (uniformName) textureUrlCommitRequests.add(uniformName);
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Enter") queueTextureUrlCommit(event.target);
});
document.addEventListener("focusout", (event) => queueTextureUrlCommit(event.target));

function textureFilename(key: string): string {
  if (key.startsWith("data:")) return "URL";
  return key.split("/").at(-1)?.replace(/\.[^.]+$/, "") ?? key;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function isTextureUrl(key: string): boolean {
  return /^(https?:|data:|blob:)/i.test(key);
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

export function AudioTexture(defaultKey = ""): TweakRegister {
  return { type: "AudioTexture", defaultValue: defaultKey };
}

type MediaSelector = {
  audio: boolean;
  liveSource: string;
  liveLabel: string;
  liveIcon: string;
  preview: (uniformName: string, value: string) => string;
  activate: (uniformName: string) => void;
};

const textureSelector: MediaSelector = {
  audio: false,
  liveSource: WEBCAM_TEXTURE_KEY,
  liveLabel: "Webcam",
  liveIcon: "object camera photo picture film",
  preview: (uniformName, value) => value === WEBCAM_TEXTURE_KEY
    ? `<video data-webcam-preview data-texture-selector-uniform="${escapeAttribute(uniformName)}" autoplay muted playsinline poster="${previewUrl(value)}"></video>`
    : isTextureUrl(value)
      ? `<canvas data-url-texture-preview-uniform="${escapeAttribute(uniformName)}" data-texture-selector-uniform="${escapeAttribute(uniformName)}"></canvas>`
      : `<img src="${escapeAttribute(previewUrl(value))}" alt="${escapeAttribute(value)}" data-texture-selector-uniform="${escapeAttribute(uniformName)}">`,
  activate: askForWebcam,
};

const audioSelector: MediaSelector = {
  audio: true,
  liveSource: "microphone",
  liveLabel: "Microphone",
  liveIcon: "symbol audio sound volume music",
  preview: (uniformName) => `<span data-icon="audio waveform" role="img" aria-label="Audio waveform" data-texture-selector-uniform="${escapeAttribute(uniformName)}"></span>`,
  activate: activateAudioSource,
};

const audioSettingsChanges = new WeakSet<object>();
const sharedAudioSelectors = new WeakMap<HTMLElement, ReturnType<typeof createAudioSelector>>();

function registerMediaSelector(type: string, selector: MediaSelector): void {
  registerTypeGUI(type, (originalProp, labelKey) => {
    if (selector.audio) {
      const uniformName = textureUniformName(labelKey);
      GUI.PushId(String(labelKey));
      GUI.Html(`div.shared-audio-selector[data-audio-selector=${uniformName}]`, "");
      GUI.PopId();
      queueMicrotask(() => {
        const root = document.querySelector<HTMLElement>(`[data-audio-selector="${CSS.escape(uniformName)}"]`);
        if (!root) return;
        const options = {
          uniformName,
          allowChannel: true,
          read: () => audioSettings(originalProp.value),
          change: (settings: ReturnType<typeof audioSettings>) => {
            originalProp.value = settings;
            audioSettingsChanges.add(originalProp);
            GUI.requestRender();
          },
        };
        const current = sharedAudioSelectors.get(root);
        if (current) current.update(options);
        else {
          const control = createAudioSelector(options);
          root.append(control.element);
          sharedAudioSelectors.set(root, control);
        }
      });
      return audioSettingsChanges.delete(originalProp);
    }
    const prop = selector.audio ? {
      get value(): string { return audioSettings(originalProp.value).source; },
      set value(source: string) { originalProp.value = { ...audioSettings(originalProp.value), source }; },
    } : originalProp;
    const uniformName = textureUniformName(labelKey);
    const sourceForValue = () =>
      prop.value === selector.liveSource
        ? selector.liveSource
        : prop.value === UPLOAD_TEXTURE_KEY
          ? "upload"
          : isTextureUrl(prop.value)
            ? "url"
            : "library";
    GUI.PushId(typeof labelKey === "string" ? labelKey : String(labelKey));
    GUI.BeginGroup("texture_picker", selector.audio ? "div.col.texture_picker.audio_picker" : "div.col.texture_picker");
    const browserOpen = GUI.Ref("texture_browser_open", false);
    const textureSource = GUI.Ref(
      "texture_source",
      sourceForValue(),
    );
    const libraryTexture = GUI.Ref(
      "texture_library_value",
      prop.value !== selector.liveSource && prop.value !== UPLOAD_TEXTURE_KEY && !isTextureUrl(prop.value) ? prop.value : DEFAULT_TEXTURE_KEY,
    );
    const observedTexture = GUI.Ref("texture_library_observed_value", prop.value);
    const recentUrlsOpen = GUI.Ref("texture_recent_urls_open", false);
    if (
      prop.value !== observedTexture() &&
      prop.value !== selector.liveSource &&
      prop.value !== UPLOAD_TEXTURE_KEY &&
      !isTextureUrl(prop.value)
    ) {
      libraryTexture(prop.value);
      observedTexture(prop.value);
      const category = getTextureCategory(prop.value);
      categoryByLabel.set(uniformName, category);
      const categoryTarget = categoryTargetByLabel.get(uniformName);
      if (categoryTarget) categoryTarget.category = category;
    }
    const setBrowserOpen = (open: boolean, scrollToTexture = false) => {
      browserOpen(open);
      if (open) textureSource(sourceForValue());
      if (open && (scrollToTexture || !libraryScrollInitialized.has(uniformName))) {
        libraryScrollInitialized.add(uniformName);
        libraryScrollRequests.add(uniformName);
      }
      if (!open) {
        recentUrlsOpen(false);
        setTexturePreviewOverride(uniformName);
      }
    };
    if (browserOpen() && !libraryScrollInitialized.has(uniformName)) {
      libraryScrollInitialized.add(uniformName);
      libraryScrollRequests.add(uniformName);
    }
    if (!browserOpen() || textureSource() !== "library") {
      setTexturePreviewOverride(uniformName);
    }
    GUI.BeginGroup("texture_value", "div.row.texture_value");
    GUI.BeginGroup("texture_controls", "div.col.texture_controls");
    GUI.BeginGroup("texture_heading", "div.row.texture_heading");
    GUI.Label(labelKey);
    GUI.Html("span.texture_name", escapeAttribute(selector.audio ? (prop.value ? textureFilename(prop.value) : "audio") : textureFilename(prop.value)));
    GUI.EndGroup();
    const categoryKey = uniformName;
    const currentCategory = categoryByLabel.get(categoryKey) ?? getTextureCategory(libraryTexture());
    const categoryTarget = categoryTargetByLabel.get(categoryKey) ?? { category: currentCategory };
    categoryTargetByLabel.set(categoryKey, categoryTarget);
    const setLibraryTexture = (key: string) => {
      const category = getTextureCategory(key);
      prop.value = key;
      libraryTexture(key);
      observedTexture(key);
      categoryByLabel.set(categoryKey, category);
      categoryTarget.category = category;
      textureSource("library");
    };
    const setUrlTexture = (url: string) => {
      const target = textureUrlByLabel.get(uniformName) ?? { url };
      target.url = url;
      textureUrlByLabel.set(uniformName, target);
      prop.value = url;
      textureSource("url");
    };
    const setLibraryActionTexture = (key: string) => {
      if (key === WEBCAM_TEXTURE_KEY) {
        prop.value = key;
        textureSource("webcam");
      } else setLibraryTexture(key);
    };
    let changed = audioSettingsChanges.delete(originalProp);
    if (!selector.audio) {
      GUI.BeginGroup("category_file_row", "div.row.category_file_row");
      changed = GUI.SelectInput(categoryTarget, "category", categoryOptions());
      if (changed && categoryTarget.category !== currentCategory) {
        categoryByLabel.set(categoryKey, categoryTarget.category);
        const nextKeys = categoryTarget.category === "all" ? allKeys : categoryTarget.category === "default" ? [allKeys[0]] : categories[categoryTarget.category] ?? [];
        if (nextKeys.length && !nextKeys.includes(libraryTexture())) {
          libraryTexture(nextKeys[0]);
          changed = true;
        }
      }
      const fileKeys = categoryTarget.category === "all" ? allKeys : categoryTarget.category === "default" ? [allKeys[0]] : categories[categoryTarget.category] ?? [];
      const fileChanged = GUI.SelectInput(libraryTexture, labelKey, textureOptions(`files:${categoryTarget.category}`, fileKeys, textureFilename));
      if (fileChanged || changed) {
        textureSource("library");
        prop.value = libraryTexture();
        observedTexture(prop.value);
      }
      changed = fileChanged || changed;
      const requestedTexture = textureLibrarySelectionRequests.get(uniformName);
      if (requestedTexture) {
        textureLibrarySelectionRequests.delete(uniformName);
        setLibraryTexture(requestedTexture);
        setBrowserOpen(false);
        changed = true;
      }
      GUI.EndGroup();
    }
    GUI.BeginGroup("texture_actions", "div.row.texture_actions");
    if (GUI.ToggleButtonInput("<{menu}>", browserOpen)) setBrowserOpen(browserOpen());
    if (selector.audio && GUI.ButtonInput('<span class="icon-label" data-icon="symbol gear settings preferences"></span>::[title=Audio settings][aria-label=Audio settings]')) {
      setBrowserOpen(false);
      openAudioSettingsPopup(uniformName, () => audioSettings(originalProp.value), settings => {
        originalProp.value = settings;
        audioSettingsChanges.add(originalProp);
        GUI.requestRender();
      }, true);
    }
    if (!selector.audio) {
      const actionSource = textureSource();
      const recentUrls = getRecentTextureUrls();
      const actionsDisabled = actionSource === "webcam" || actionSource === "upload" || (actionSource === "url" && recentUrls.length === 0);
      if (GUI.ButtonInput(actionsDisabled ? '<{chevronLeft}>::[disabled]' : '<{chevronLeft}>')) {
        if (actionSource === "url") setUrlTexture(stepKeyFrom(recentUrls, prop.value, -1));
        else setLibraryActionTexture(stepKey(prop.value, -1));
        changed = true;
      }
      if (GUI.ButtonInput(actionsDisabled ? '<{chevronRight}>::[disabled]' : '<{chevronRight}>')) {
        if (actionSource === "url") setUrlTexture(stepKeyFrom(recentUrls, prop.value, 1));
        else setLibraryActionTexture(stepKey(prop.value, 1));
        changed = true;
      }
      if (GUI.ButtonInput(actionsDisabled ? "R::[disabled]" : "R")) {
        if (actionSource === "url") {
          setUrlTexture(recentUrls[(Math.random() * recentUrls.length) | 0]);
        } else {
          const key = allKeys[(Math.random() * allKeys.length) | 0];
          if (key) setLibraryActionTexture(key);
        }
        changed = true;
      }
    }
    GUI.EndGroup();
    GUI.EndGroup();
    GUI.BeginGroup("texture_preview", "div.texture_preview");
    if (GUI.ButtonInput(selector.preview(uniformName, prop.value))) {
      setBrowserOpen(!browserOpen(), true);
    }
    GUI.EndGroup();
    GUI.EndGroup();
    if (browserOpen()) {
      let selectUrlInput = false;
      GUI.BeginGroup("texture_browser", "div.col.texture_browser");
      GUI.BeginGroup("texture_source_header", "div.row.texture_source_header");
      GUI.BeginToggleGroup("texture_sources", textureSource);
      if (GUI.ToggleButtonInput('library::"<span class=\'texture-source-icon\' data-icon=\'symbol thumbnails\'></span>Library".texture_source_button')) {
        textureSource("library");
        recentUrlsOpen(false);
        prop.value = selector.audio ? "" : libraryTexture();
        observedTexture(prop.value);
        changed = true;
      }
      if (GUI.ToggleButtonInput(`${selector.liveSource}::"<span class='texture-source-icon' data-icon='${selector.liveIcon}'></span>${selector.liveLabel}".texture_source_button`)) {
        textureSource(selector.liveSource);
        recentUrlsOpen(false);
      }
      if (GUI.ToggleButtonInput('url::"<span class=\'texture-source-icon\' data-icon=\'symbol bang exclamation point punctuation\'></span>URL".texture_source_button')) {
        textureSource("url");
        recentUrlsOpen(false);
        selectUrlInput = true;
        const target = textureUrlByLabel.get(uniformName);
        if (target?.url.trim()) prop.value = target.url.trim();
        changed = true;
      }
      GUI.EndToggleGroup();
      GUI.EndGroup();
      if (selector.audio && textureSource() === "library") {
        GUI.Html("div.texture_source_prompt", "No audio files in the library yet.");
      } else if (textureSource() === "library") {
        const mousePreview = GUI.Ref("@texture_mouse_preview", mousePreviewEnabled);
        GUI.BeginGroup("texture_preview_setting", "div.row.texture_preview_setting");
        if (GUI.ToggleButtonInput('<span class="icon" data-icon="symbol eye"></span><span>mouse preview</span>', mousePreview)) {
          mousePreviewEnabled = mousePreview();
          localStorage.setItem(mousePreviewStorageKey, String(mousePreviewEnabled));
          if (!mousePreviewEnabled) updateTexturePreview(null);
        }
        GUI.EndGroup();
        GUI.BeginGroup("texture_library", "div.col.texture_library");
        for (const group of textureGroups) {
          GUI.BeginGroup(`texture_category_${group.category}`, "section.col.texture_category");
          GUI.Html("h3.texture_category_heading", group.category);
          GUI.BeginGroup(`texture_grid_${group.category}`, "div.texture_library_grid");
          for (const key of group.keys) {
            if (GUI.ButtonInput(`<img src="${previewUrl(key)}" alt="${textureFilename(key)}" data-texture-preview-uniform="${uniformName}" data-texture-key="${key}" data-selected="${key === prop.value}" loading="lazy" decoding="async">`)) {
              setLibraryTexture(key);
              setBrowserOpen(false);
              changed = true;
            }
          }
          GUI.EndGroup();
          GUI.EndGroup();
        }
        GUI.EndGroup();
      } else if (textureSource() === "url") {
        const urlTarget = textureUrlByLabel.get(uniformName) ?? { url: isTextureUrl(prop.value) && prop.value !== previewUrl(DEFAULT_TEXTURE_KEY) ? prop.value : "" };
        textureUrlByLabel.set(uniformName, urlTarget);
        GUI.BeginGroup("texture_url_area", "div.col.texture_url_area");
        GUI.BeginGroup("texture_url_controls", "div.row.texture_url_controls");
        GUI.TextInput(urlTarget, "url::.width_full");
        const texturePicker = document.querySelector<HTMLElement>(`[data-texture-selector-uniform="${CSS.escape(uniformName)}"]`)?.closest(".texture_picker");
        const urlInput = texturePicker?.querySelector<HTMLInputElement>(".texture_url_controls input");
        if (urlInput) urlInput.onclick = () => urlInput.select();
        if (selectUrlInput) requestAnimationFrame(() => {
          urlInput?.focus();
          urlInput?.select();
        });
        const commitUrl = textureUrlCommitRequests.delete(uniformName);
        const refreshUrl = GUI.ButtonInput('<{restart}>refresh');
        if (!selector.audio) GUI.ToggleButtonInput("recent", recentUrlsOpen);
        if ((commitUrl || refreshUrl) && urlTarget.url.trim()) {
          const url = urlTarget.url.trim();
          if (!isTextureUrl(url)) {
            setTextureUrlFailure(uniformName, url);
          } else {
            if (refreshUrl || (!selector.audio && prop.value === url)) requestTextureUrlRefresh(uniformName);
            prop.value = url;
            changed = true;
          }
        }
        GUI.EndGroup();
        if (selector.audio && audioSourceStatus(uniformName)) GUI.Html("div.texture_source_prompt", audioSourceStatus(uniformName));
        if (getTextureUrlFailure(uniformName) === urlTarget.url.trim()) {
          GUI.Html("div.texture_url_error", "The URL could not be loaded.");
        }
        if (!selector.audio && recentUrlsOpen()) {
          GUI.BeginGroup("texture_recent_list", "div.col.texture_recent_list");
          const recentUrls = getRecentTextureUrls();
          if (!recentUrls.length) GUI.Html("div.texture_recent_empty", "No recent URLs");
          for (const [index, url] of recentUrls.entries()) {
            GUI.BeginGroup(`texture_recent_row_${index}`, "div.row.texture_recent_row");
            const filename = textureUrlFilename(url);
            const selectedRecent = GUI.ButtonInput(`recent_${index}::"${escapeAttribute(filename)}".texture_recent_choice`);
            if (/\.gif(?:$|[?#])/i.test(url)) {
              const recentChoice = document.querySelectorAll<HTMLButtonElement>(".texture_recent_list .texture_recent_choice")[index];
              if (recentChoice && !recentChoice.querySelector("img")) {
                const thumbnail = document.createElement("img");
                thumbnail.src = url;
                thumbnail.alt = "";
                thumbnail.loading = "lazy";
                recentChoice.prepend(thumbnail);
              }
            }
            if (selectedRecent) {
              urlTarget.url = url;
              if (prop.value === url) requestTextureUrlRefresh(uniformName);
              prop.value = url;
              recentUrlsOpen(false);
              changed = true;
            }
            if (GUI.ButtonInput("<{close}>")) forgetRecentTextureUrl(url);
            GUI.EndGroup();
          }
          GUI.EndGroup();
        }
        GUI.EndGroup();
      } else if (textureSource() === "upload") {
        GUI.BeginGroup("texture_upload_area", "div.col.texture_upload_area");
        GUI.Html("div.texture_source_prompt", "drag an image here");
        GUI.ButtonInput("upload");
        GUI.EndGroup();
      } else if (textureSource() === selector.liveSource) {
        setTexturePreviewOverride(uniformName);
        if (prop.value !== selector.liveSource) {
          prop.value = selector.liveSource;
          changed = true;
        }
        GUI.BeginGroup("texture_webcam_area", "div.col.texture_webcam_area");
        GUI.Html("div.texture_source_prompt", "");
        if (GUI.ButtonInput(`Ask for ${selector.liveLabel.toLowerCase()}`)) selector.activate(uniformName);
        if (selector.audio && getTextureUrlFailure(uniformName) === selector.liveSource) GUI.Html("div.texture_url_error", "Microphone unavailable. Check browser permissions and try again.");
        GUI.EndGroup();
      }
      GUI.EndGroup();
      if (textureSource() === "library" && libraryScrollRequests.delete(uniformName)) {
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
    GUI.EndGroup();
    GUI.PopId();
    return changed;
  });
}

registerMediaSelector("Texture", textureSelector);
registerMediaSelector("AudioTexture", audioSelector);

registerColorPicker();
