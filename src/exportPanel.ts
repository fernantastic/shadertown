import type { UniformMeta } from "./shaderlibrary/UniformParser";

export function createExportPanel(config: { controls: UniformMeta[]; saved: Record<string, unknown>; title: string }, resize: () => void): void {
  const { controls, saved, title } = config;
  if (!controls.length) return;
  const panel = document.createElement("aside");
  panel.id = "viewer-panel";
  panel.setAttribute("aria-label", "Shader tweaks");
  panel.innerHTML = `<header><button type="button" aria-label="Minimize tweaks" aria-expanded="true">&#9652;</button><button type="button" aria-label="Float tweaks" aria-pressed="false">&#10697;</button></header><section><div class="viewer-actions"><button type="button">&#10227; Randomize</button><button type="button">&#9776; Mutate</button></div><h2></h2><div class="viewer-folders"></div></section>`;
  panel.querySelector("h2")!.textContent = title;
  document.body.append(panel);
  const buttons = panel.querySelectorAll("button");
  buttons[0].onclick = () => {
    const collapsed = panel.classList.toggle("collapsed");
    buttons[0].textContent = collapsed ? "\u25be" : "\u25b4";
    buttons[0].setAttribute("aria-label", collapsed ? "Restore tweaks" : "Minimize tweaks");
    buttons[0].setAttribute("aria-expanded", String(!collapsed));
    resize();
  };
  buttons[1].onclick = () => {
    const floating = panel.classList.toggle("floating");
    buttons[1].setAttribute("aria-label", floating ? "Dock tweaks" : "Float tweaks");
    buttons[1].setAttribute("aria-pressed", String(floating));
    resize();
  };
  const folders = new Map<string, HTMLElement>();
  const sliders: Array<{ meta: UniformMeta; index: number; input: HTMLInputElement; output: HTMLInputElement; read: () => number; write: (value: number) => void }> = [];
  for (const meta of controls) {
    let folder = folders.get(meta.folder);
    if (!folder) {
      const details = document.createElement("details");
      details.open = true;
      const summary = document.createElement("summary");
      summary.textContent = meta.folder;
      details.append(summary);
      panel.querySelector(".viewer-folders")!.append(details);
      folder = details;
      folders.set(meta.folder, folder);
    }
    for (let index = 0; index < meta.components; index++) {
      const row = document.createElement("label");
      row.className = "viewer-uniform";
      const name = meta.name + (meta.components > 1 ? "." + "xyzw"[index] : "");
      const caption = document.createElement("span");
      caption.textContent = name;
      const input = document.createElement("input");
      input.type = "range";
      input.min = String(meta.min);
      input.max = String(meta.max);
      input.step = meta.type === "int" ? "1" : "any";
      input.setAttribute("aria-label", name);
      const output = document.createElement("input");
      output.type = "number";
      output.step = input.step;
      output.setAttribute("aria-label", name + " value");
      const read = () => Number(meta.components === 1 ? saved[meta.name] : (saved[meta.name] as number[])[index]);
      const sync = () => { input.value = String(read()); output.value = meta.type === "int" ? String(read()) : String(Number(read().toFixed(4))); };
      const write = (value: number) => {
        if (!Number.isFinite(value)) { sync(); return; }
        value = Math.max(meta.min, Math.min(meta.max, meta.type === "int" ? Math.round(value) : value));
        if (meta.components === 1) saved[meta.name] = value;
        else (saved[meta.name] as number[])[index] = value;
        sync();
      };
      input.oninput = () => write(input.valueAsNumber);
      output.onchange = () => write(output.valueAsNumber);
      sync();
      row.append(caption, input, output);
      folder.append(row);
      sliders.push({ meta, index, input, output, read, write });
    }
  }
  buttons[2].onclick = () => {
    for (const { meta, write } of sliders) write(meta.type === "int" ? meta.min + Math.floor(Math.random() * (meta.max - meta.min + 1)) : meta.min + Math.random() * (meta.max - meta.min));
  };
  buttons[3].onclick = () => {
    for (const { meta, read, write } of sliders) {
      const offset = (Math.random() * 2 - 1) * 0.12 * (meta.max - meta.min);
      write(read() + (meta.type === "int" ? offset >= 0 ? Math.ceil(offset) : Math.floor(offset) : offset));
    }
  };
}
