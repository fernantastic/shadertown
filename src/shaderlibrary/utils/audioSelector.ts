import { createAudioLibrary } from "./audioLibrary";
import { activateAudioSource, audioSettings, audioSourceStatus, audioSourceLoaded, type AudioSettings } from "./audioTextures";
import { createAudioSettingsFields, openAudioSettingsPopup } from "./audioSettingsPopup";
import { getTextureUrlFailure, requestTextureUrlRefresh, setTextureUrlFailure } from "./textures";
import { createRecentUrls } from "./recentUrls";

const recentAudioUrls = createRecentUrls("restofus:recent-audio-urls");

interface AudioSelectorOptions {
  uniformName: string;
  read(): AudioSettings;
  change(settings: AudioSettings): void;
  disabled?: boolean;
  inlineSettings?: boolean;
  expanded?: boolean;
  collapsible?: boolean;
  allowMicrophone?: boolean;
  advancedBeatSettings?: boolean;
  label?: string;
  hideSummary?: boolean;
  sourceHeading?: string;
  showSourceStatus?: boolean;
  defaultSource?: "library" | "url";
}

export function createAudioSelector(initial: AudioSelectorOptions) {
  let options = initial;
  let open = initial.expanded ?? false;
  let source = options.read().source;
  let recentOpen = false;
  const sourceTab = (source: string) => source === "microphone" && options.allowMicrophone !== false ? "microphone" : "url";
  let tab = source ? sourceTab(source) : initial.defaultSource ?? "library";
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
  const menu = button("☰", toggleSource);
  menu.setAttribute("aria-label", "Choose audio source");
  const settings = button("⚙", () => openAudioSettingsPopup(options.uniformName, () => options.read(), commit));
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
      if (key === "microphone") commit({ ...options.read(), source: key });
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
    recentAudioUrls.remember(next);
    commit({ ...options.read(), source: next });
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
  const audioLibrary = createAudioLibrary(source => {
    recentAudioUrls.remember(source);
    setTextureUrlFailure(options.uniformName);
    commit({ ...options.read(), source });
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
    const loaded = !!source && audioSourceLoaded(options.uniformName) && !failed;
    sourceIndicator.textContent = !source ? "Set an audio URL" : loaded ? "Audio loaded" : failed ? "The audio source could not be loaded." : "Loading audio...";
    sourceIndicator.classList.toggle("loaded", loaded);
    if (source && !loaded && !failed && !indicatorTimer) {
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
    if (current.source !== source) {
      source = current.source;
      tab = sourceTab(source);
      if (source && source !== "microphone") url.value = source;
    } else if (!url.value && source !== "microphone") url.value = source;
    name.textContent = source === "microphone" ? "Microphone" : source.split("/").pop()?.split("?")[0] || "audio";
    browser.hidden = options.collapsible !== false && !open;
    menu.hidden = options.collapsible === false;
    actions.hidden = options.collapsible === false && !!options.inlineSettings;
    library.hidden = tab !== "library";
    if (!library.hidden && !browser.hidden) void audioLibrary.load();
    else audioLibrary.stop();
    urlArea.hidden = tab !== "url";
    microphone.hidden = tab !== "microphone";
    settings.hidden = !!options.inlineSettings;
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
        const row = document.createElement("div");
        row.className = "row texture_recent_row";
        const choice = button("", () => { url.value = savedUrl; recentOpen = false; commitUrl(source === savedUrl); });
        choice.classList.add("texture_recent_choice");
        choice.title = savedUrl;
        const caption = document.createElement("span");
        caption.textContent = savedUrl.split("/").pop()?.split(/[?#]/)[0] || savedUrl;
        choice.append(caption);
        const remove = button("×", () => { recentAudioUrls.forget(savedUrl); update(); });
        remove.setAttribute("aria-label", `Forget ${savedUrl}`);
        row.append(choice, remove);
        recentList.append(row);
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
