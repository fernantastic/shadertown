import { confirmPopup } from "./popup";
import { studioApi, studioQuery, type Studio } from "./studioNavigation";

type Medium = { owned: boolean; id: string; name: string; type: string; url: string };

export function setupSpaceMedia() {
  const panel = document.getElementById("spaces-media")!;
  const status = document.getElementById("spaces-media-status")!;
  const list = document.getElementById("spaces-media-list")!;
  const form = document.querySelector<HTMLFormElement>("#spaces-media-upload")!;
  const submit = form.querySelector("button")!;
  let active: Studio | undefined;
  const report = (error: unknown) => { status.textContent = error instanceof Error ? error.message : String(error); };

  async function load(space: Studio) {
    status.textContent = "Loading media…";
    try {
      const { media } = await studioApi<{ media: Medium[] }>(`/media?${studioQuery(space.uri)}`);
      if (active !== space) return;
      list.replaceChildren(...media.map(item => {
        const row = document.createElement("li");
        const link = document.createElement("a");
        link.href = item.url;
        link.textContent = item.name;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const copy = document.createElement("button");
        copy.textContent = "Copy URL";
        copy.onclick = async () => {
          try {
            await navigator.clipboard.writeText(new URL(item.url, location.origin).href);
            copy.textContent = "Copied";
          } catch (error) { report(error); }
        };
        row.append(link, " ", copy);
        if (item.owned) {
          const remove = document.createElement("button");
          remove.textContent = "Remove";
          remove.onclick = async () => {
            if (!await confirmPopup("Remove media?", `Remove ${item.name} from this Space?`, "Remove media")) return;
            remove.disabled = true;
            try {
              const response = await fetch(item.url, { method: "DELETE" });
              if (!response.ok) throw new Error("Could not remove media");
              if (active === space) await load(space);
            } catch (error) { if (active === space) report(error); }
            finally { remove.disabled = false; }
          };
          row.append(" ", remove);
        }
        return row;
      }));
      status.textContent = media.length ? "" : "No media uploaded yet.";
    } catch (error) { if (active === space) report(error); }
  }

  form.onsubmit = async event => {
    event.preventDefault();
    const space = active;
    const file = new FormData(form).get("file");
    if (!space || !(file instanceof File) || !file.size) return;
    if (file.size > 8_000_000) {
      status.textContent = "Media must fit within 8 MB.";
      return;
    }
    submit.disabled = true;
    status.textContent = "Uploading media…";
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      await studioApi("/media", "POST", { space: space.uri, name: file.name, type: file.type, data });
      if (active === space) {
        form.reset();
        await load(space);
      }
    } catch (error) { if (active === space) report(error); }
    finally { submit.disabled = false; }
  };

  const observer = new IntersectionObserver(entries => {
    if (active && entries.some(entry => entry.isIntersecting)) {
      observer.disconnect();
      void load(active);
    }
  }, { rootMargin: "160px" });

  return (space?: Studio) => {
    observer.disconnect();
    active = space;
    list.replaceChildren();
    panel.hidden = !space;
    form.reset();
    if (space) observer.observe(panel);
  };
}
