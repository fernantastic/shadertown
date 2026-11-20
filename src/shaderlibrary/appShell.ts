import type { MainAppContext } from "./Main";

export function addDemoKioskPanel(root: HTMLElement, editorHtml: string): void {
  const editor = document.createElement("template");
  editor.innerHTML = editorHtml;
  const panel = editor.content.querySelector<HTMLElement>("#code-panel")!;
  panel.hidden = true;
  root.querySelector("#app-row")!.prepend(panel);
}

export function createMainAppContext(root: HTMLElement): MainAppContext {
  const element = <T extends HTMLElement>(id: string): T => {
    const found = root.querySelector<T>(`#${id}`);
    if (!found) throw new Error(`Missing required element #${id}`);
    return found;
  };
  const menuBtn = element<HTMLButtonElement>("menu-btn");
  return {
    canvasEl: element("canvas"),
    headerMenu: root.querySelector<HTMLButtonElement>("#header-menu") ?? menuBtn,
    menuBtn,
    menuScrim: element("menu-scrim"),
    menuFullscreen: element("menu-fullscreen"),
    menuFullscreenSquare: element("menu-fullscreen-square"),
    menuPanels: element("menu-panels"),
    menuTimeline: element("menu-timeline"),
    menuSketches: element("menu-sketches"),
    menuClose: element("menu-close"),
    pauseBtn: element("pause-btn"),
  };
}
