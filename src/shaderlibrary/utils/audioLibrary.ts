import { audioSourceUrl } from "./audioSourceUrl";

interface AudioLibraryEntry {
  name: string;
  url: string;
  author: string;
  tags: string[];
  license: string;
}

let entries: Promise<AudioLibraryEntry[]> | undefined;
let stopPreview: (() => void) | undefined;

export function createAudioLibrary(select: (url: string) => void, disabled: () => boolean) {
  const element = document.createElement("div");
  element.className = "audio-library";
  let loaded = false;
  let loading = false;
  let stop: (() => void) | undefined;
  let activePlay: HTMLButtonElement | undefined;
  const load = async () => {
    if (loaded || loading) return;
    loading = true;
    try {
      entries ??= fetch("/audio-library.json").then(response => {
        if (!response.ok) throw new Error("Unable to load audio library");
        return response.json() as Promise<AudioLibraryEntry[]>;
      }).catch(error => { entries = undefined; throw error; });
      for (const entry of await entries) {
        const row = document.createElement("div");
        row.className = "audio-library-row";
        const play = document.createElement("button");
        play.type = "button";
        play.className = "ui_item ui_button audio-library-play";
        play.textContent = "▶";
        play.setAttribute("aria-label", `Play ${entry.name}`);
        play.onclick = () => {
          if (disabled()) return;
          if (activePlay === play) { stop?.(); return; }
          stopPreview?.();
          activePlay = play;
          const audio = new Audio(audioSourceUrl(entry.url));
          play.textContent = "Ⅱ";
          play.setAttribute("aria-label", `Pause ${entry.name}`);
          const timer = window.setInterval(() => {
            if (!element.isConnected || element.hidden || element.closest("[hidden]") || disabled()) stop?.();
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
            if (stopPreview === finish) stopPreview = undefined;
            stop = undefined;
            activePlay = undefined;
          };
          stop = finish;
          stopPreview = finish;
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
        choice.onclick = () => { if (!disabled()) { stop?.(); select(entry.url); } };
        play.disabled = choice.disabled = disabled();
        row.append(play, name, choice);
        element.append(row);
      }
      loaded = true;
    } catch (error) {
      console.error(error);
    } finally {
      loading = false;
    }
  };
  return { element, load, stop: () => stop?.() };
}
