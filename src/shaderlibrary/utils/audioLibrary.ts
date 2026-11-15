import { audioSourceUrl } from "./audioSourceUrl";

interface AudioLibraryEntry {
  name: string;
  url: string;
  author: string;
  tags: string[];
  license: string;
}

let entries: Promise<AudioLibraryEntry[]> | undefined;
let knownEntries: AudioLibraryEntry[] = [];
let stopPreview: (() => void) | undefined;
let previewRow: HTMLElement | undefined;

export function audioLibraryEntryName(url: string): string {
  return knownEntries.find(entry => entry.url === url)?.name ?? (url.split("/").pop()?.split(/[?#]/)[0] || url);
}

export function createAudioLibraryRow(entry: Pick<AudioLibraryEntry, "name" | "url">, select: (url: string) => void, disabled: () => boolean, remove?: () => void) {
  let stop: (() => void) | undefined;
  const row = document.createElement("div");
  row.className = "audio-library-row";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "ui_item ui_button audio-library-play";
  play.textContent = "▶";
  play.setAttribute("aria-label", `Play ${entry.name}`);
  play.onclick = () => {
    if (disabled()) return;
    if (stop) { stop(); return; }
    stopPreview?.();
    const audio = new Audio(audioSourceUrl(entry.url));
    play.textContent = "Ⅱ";
    play.setAttribute("aria-label", `Pause ${entry.name}`);
    const timer = window.setInterval(() => {
      if (!row.isConnected || row.hidden || row.closest("[hidden]") || disabled()) stop?.();
    }, 250);
    const finish = () => {
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      window.clearInterval(timer);
      play.textContent = "▶";
      play.setAttribute("aria-label", `Play ${entry.name}`);
      if (stopPreview === finish) { stopPreview = undefined; previewRow = undefined; }
      stop = undefined;
    };
    stop = finish;
    stopPreview = finish;
    previewRow = row;
    audio.onended = finish;
    audio.onerror = finish;
    void audio.play().catch(finish);
  };
  const name = document.createElement("span");
  name.textContent = entry.name;
  name.title = entry.name;
  const choice = document.createElement("button");
  choice.type = "button";
  choice.className = "ui_item ui_button";
  choice.textContent = "Select";
  choice.onclick = () => { if (!disabled()) { stopPreview?.(); select(entry.url); } };
  play.disabled = choice.disabled = disabled();
  row.append(play, name, choice);
  if (remove) {
    const forget = document.createElement("button");
    forget.type = "button";
    forget.className = "ui_item ui_button audio-library-remove";
    forget.textContent = "×";
    forget.setAttribute("aria-label", `Forget ${entry.name}`);
    forget.disabled = disabled();
    forget.onclick = () => { if (!disabled()) { stop?.(); remove(); } };
    row.append(forget);
  }
  return row;
}

export function createAudioLibrary(select: (entry: AudioLibraryEntry) => void, disabled: () => boolean) {
  const element = document.createElement("div");
  element.className = "audio-library";
  let loaded = false;
  let loading = false;
  const load = async () => {
    if (loaded || loading) return;
    loading = true;
    try {
      entries ??= fetch("/audio-library.json").then(response => {
        if (!response.ok) throw new Error("Unable to load audio library");
        return response.json() as Promise<AudioLibraryEntry[]>;
      }).catch(error => { entries = undefined; throw error; });
      knownEntries = await entries;
      for (const entry of knownEntries) {
        element.append(createAudioLibraryRow(entry, () => select(entry), disabled));
      }
      loaded = true;
    } catch (error) {
      console.error(error);
    } finally {
      loading = false;
    }
  };
  return { element, load, stop: () => { if (previewRow && element.contains(previewRow)) stopPreview?.(); } };
}
