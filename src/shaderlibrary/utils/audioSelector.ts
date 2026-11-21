import { createIcon } from "../thirdparty/tweaks/tweaks/icons.js";
import { createAudioLibrary, createAudioLibraryRow, audioLibraryEntryName } from "./audioLibrary";
import { activateAudioSource, audioSettings, audioSourceStatus, audioSourceLoaded, recentAudioUrls, type AudioSettings } from "./audioTextures";
import { createAudioSettingsFields, openAudioSettingsPopup } from "./audioSettingsPopup";
import { getTextureUrlFailure, requestTextureUrlRefresh, setTextureUrlFailure } from "./textures";

interface AudioSelectorOptions {
  uniformName: string;
  read(): AudioSettings;
  change(settings: AudioSettings): void;
  disabled?: boolean;
  inlineSettings?: boolean;
  expanded?: boolean;
  collapsible?: boolean;
  allowMicrophone?: boolean;
  allowChannel?: boolean;
  advancedBeatSettings?: boolean;
  label?: string;
  hideSummary?: boolean;
  sourceHeading?: string;
  showSourceStatus?: boolean;
  sourceLoaded?: () => boolean;
  defaultSource?: "library" | "url";
}

export function createAudioSelector(initial: AudioSelectorOptions) {
  let options = initial;
  let open = initial.expanded ?? false;
  let source = options.read().source;
  let libraryItem = options.read().libraryItem;
  let recentOpen = true;
  const sourceTab = (settings: AudioSettings) => settings.source === "microphone" && options.allowMicrophone !== false ? "microphone" : settings.libraryItem ? "library" : "url";
  let tab = source ? sourceTab(options.read()) : initial.defaultSource ?? "library";
  const element = document.createElement("div");
  element.className = "texture_picker audio_picker shared-audio-control";
  const button = (text: string, action: () => void) => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "ui_item ui_button";
    control.textContent = text;
    control.onclick = action;
    return control;
  };
  const commit = (value: AudioSettings) => { if (value.source === "microphone" && options.allowMicrophone === false) return; options.change(value); update(); };
  const name = document.createElement("span");
  name.className = "texture_name";
  const toggleSource = () => { if (options.collapsible === false) return; open = !open; update(); };
  const menu = button("", toggleSource);
  menu.append(createIcon("menu"));
  menu.setAttribute("aria-label", "Choose audio source");
  const settings = button("", () => openAudioSettingsPopup(options.uniformName, () => options.read(), commit, options.allowChannel));
  const settingsIcon = document.createElement("span");
  settingsIcon.className = "icon";
  settingsIcon.dataset.icon = "symbol gear settings preferences";
  settings.append(settingsIcon);
  settings.setAttribute("aria-label", "Audio settings");
  const waveform = document.createElement("span");
  waveform.className = "icon";
  waveform.dataset.icon = "audio waveform";
  waveform.dataset.textureSelectorUniform = options.uniformName;
  waveform.setAttribute("role", "img");
  waveform.setAttribute("aria-label", "Audio waveform");
  const preview = initial.collapsible === false ? document.createElement("div") : button("", toggleSource);
  preview.className = "texture_preview";
  preview.append(waveform);
  const actions = document.createElement("div");
  actions.className = "row texture_actions";
  actions.append(menu, settings);
  const controls = document.createElement("div");
  controls.className = "col texture_controls";
  const heading = document.createElement("div");
  heading.className = "row texture_heading";
  const label = document.createElement("span");
  label.className = "label";
  heading.append(label, name);
  controls.append(heading, actions);
  const value = document.createElement("div");
  value.className = "row texture_value";
  value.append(controls, preview);
  const browser = document.createElement("div");
  browser.className = "col texture_browser";
  const tabs = document.createElement("div");
  tabs.className = "row texture_source_header";
  for (const [key, caption] of [["library", "Library"], ["microphone", "Microphone"], ["url", "URL"]]) {
    if (key === "microphone" && initial.allowMicrophone === false) continue;
    const control = button(caption, () => {
      tab = key;
      if (key === "microphone") commit({ ...options.read(), source: key, libraryItem: undefined });
      update();
      if (key === "url") { url.focus(); url.select(); }
    });
    control.className = "texture_source_button";
    control.dataset.source = key;
    tabs.append(control);
  }
  const urlArea = document.createElement("div");
  urlArea.className = "col texture_url_area";
  const urlControls = document.createElement("div");
  urlControls.className = "row texture_url_controls";
  const url = document.createElement("input");
  url.type = "url";
  url.setAttribute("aria-label", "Audio URL");
  url.onclick = () => url.select();
  url.oninput = () => url.setCustomValidity("");
  const commitUrl = (refresh = false) => {
    const next = url.value.trim();
    if (!next) {
      url.setCustomValidity("Enter an audio URL.");
      url.reportValidity();
      return;
    }
    url.setCustomValidity("");
    if (!/^(https?:|data:|blob:)/i.test(next)) { setTextureUrlFailure(options.uniformName, next); update(); return; }
    if (refresh) requestTextureUrlRefresh(options.uniformName);
    setTextureUrlFailure(options.uniformName);
    commit({ ...options.read(), source: next, libraryItem: undefined });
  };
  url.onkeydown = event => {
    if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); commitUrl(); }
  };
  url.onchange = () => commitUrl();
  const recent = button("recent", () => { recentOpen = !recentOpen; update(); });
  const recentList = document.createElement("div");
  recentList.className = "col texture_recent_list";
  urlControls.append(url, button("load", () => commitUrl(true)), recent);
  urlArea.append(urlControls, recentList);
  const audioLibrary = createAudioLibrary(entry => {
    setTextureUrlFailure(options.uniformName);
    commit({ ...options.read(), source: entry.url, libraryItem: entry.name });
  }, () => !!options.disabled);
  const library = audioLibrary.element;
  const microphone = button("Ask for microphone", () => activateAudioSource(options.uniformName));
  const status = document.createElement("div");
  status.className = "texture_source_prompt";
  if (initial.sourceHeading) {
    const sourceHeading = document.createElement("h3");
    sourceHeading.textContent = initial.sourceHeading;
    browser.append(sourceHeading);
  }
  browser.append(tabs, library, urlArea);
  if (initial.allowMicrophone !== false) browser.append(microphone);
  browser.append(status);
  const sourceIndicator = document.createElement("p");
  sourceIndicator.className = "audio-source-status";
  sourceIndicator.setAttribute("role", "status");
  let indicatorTimer = 0;
  const updateIndicator = () => {
    if (!options.showSourceStatus) return;
    const source = options.read().source;
    const failed = !!getTextureUrlFailure(options.uniformName);
    const loaded = !!source && (options.sourceLoaded?.() ?? audioSourceLoaded(options.uniformName)) && !failed;
    const label = !source ? "Set an audio URL" : loaded ? "Audio loaded" : failed ? "The audio source could not be loaded." : "Loading audio...";
    if (sourceIndicator.textContent !== label) sourceIndicator.textContent = label;
    sourceIndicator.classList.toggle("loaded", loaded);
    if (source && (options.sourceLoaded || !loaded && !failed) && !indicatorTimer) {
      indicatorTimer = window.setTimeout(() => { indicatorTimer = 0; if (element.isConnected) updateIndicator(); }, 200);
    }
  };
  if (initial.showSourceStatus) element.append(sourceIndicator);
  if (!initial.hideSummary) element.append(value);
  element.append(browser);
  if (initial.inlineSettings) element.append(createAudioSettingsFields(initial.uniformName, () => options.read(), commit, undefined, undefined, initial.advancedBeatSettings));
  function update(next = options) {
    options = next;
    const current = audioSettings(options.read());
    label.textContent = options.label ?? options.uniformName;
    if (current.source !== source || current.libraryItem !== libraryItem) {
      source = current.source;
      libraryItem = current.libraryItem;
      tab = sourceTab(current);
      if (source && source !== "microphone" && !libraryItem) url.value = source;
    } else if (!url.value && source !== "microphone" && !libraryItem) url.value = source;
    name.textContent = source === "microphone" ? "Microphone" : libraryItem || source.split("/").pop()?.split("?")[0] || "audio";
    name.title = name.textContent;
    browser.hidden = options.collapsible !== false && !open;
    menu.hidden = options.collapsible === false;
    actions.hidden = options.collapsible === false && !!options.inlineSettings;
    library.hidden = tab !== "library";
    if (!library.hidden && !browser.hidden) void audioLibrary.load();
    else audioLibrary.stop();
    urlArea.hidden = tab !== "url";
    microphone.hidden = tab !== "microphone";
    settings.hidden = !!options.inlineSettings;
    status.hidden = !!options.sourceLoaded;
    status.textContent = getTextureUrlFailure(options.uniformName) ? "The audio source could not be loaded." : audioSourceStatus(options.uniformName);
    updateIndicator();
    recent.setAttribute("aria-pressed", String(recentOpen));
    recentList.hidden = !recentOpen;
    recentList.replaceChildren();
    if (recentOpen) {
      if (!recentAudioUrls.get().length) {
        const empty = document.createElement("div");
        empty.className = "texture_recent_empty";
        empty.textContent = "No recent URLs";
        recentList.append(empty);
      }
      for (const savedUrl of recentAudioUrls.get()) {
        const name = audioLibraryEntryName(savedUrl);
        recentList.append(createAudioLibraryRow({ name, url: savedUrl }, selectedUrl => {
          url.value = selectedUrl;
          recentOpen = false;
          commitUrl(source === selectedUrl);
        }, () => !!options.disabled, () => { recentAudioUrls.forget(savedUrl); update(); }));
      }
    }
    for (const control of element.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input")) control.disabled = !!options.disabled;
    const loop = element.querySelector<HTMLInputElement>('[data-audio-setting="loop"] input');
    if (loop) loop.disabled = !!options.disabled || current.source === "microphone";
    element.querySelector(".popup-settings")?.dispatchEvent(new Event("audio-settings-update"));
    for (const control of tabs.querySelectorAll<HTMLButtonElement>("button")) control.setAttribute("aria-pressed", String(control.dataset.source === tab));
  }
  update();
  return { element, update };
}
