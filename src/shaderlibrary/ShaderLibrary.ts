import * as Main from "./Main";
import type { MainAppContext } from "./Main";
import appHtml from "../page/app.html?raw";
import headerHtml from "../page/header.html?raw";

/**
 * ShaderLibrary — a self-contained Web Component that provides a complete
 * shader experiment viewer UI. Drop it into any page as <shader-library></shader-library>
 * and it handles everything: canvas, experiment list, tweaks panel, timeline, etc.
 */
class ShaderLibrary extends HTMLElement {
  connectedCallback(): void {
    // Build the entire DOM structure. Actual app initialization is deferred
    // to init() — the caller (e.g. src/main.ts) decides when to start it.
    this.innerHTML = `${headerHtml}${appHtml}`;


  }

  /** Wire up the library and start the app. Call once the element is in the
   *  DOM (e.g. from src/main.ts's initApp()). */
  async init(): Promise<void> {
    const getElementByIdOrThrow = <T extends HTMLElement>(
      id: string,
    ): T => {
      const el = this.querySelector(`#${id}`);
      if (!el) throw new Error(`Missing required element #${id} in <shader-library>`);
      return el as T;
    };

    const ctx: MainAppContext = {
      canvasEl: getElementByIdOrThrow<HTMLCanvasElement>("canvas"),
      headerMenu: getElementByIdOrThrow<HTMLButtonElement>("header-menu"),
      menuBtn: getElementByIdOrThrow<HTMLButtonElement>("menu-btn"),
      menuScrim: getElementByIdOrThrow<HTMLDivElement>("menu-scrim"),
      menuFullscreen: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen"),
      menuFullscreenSquare: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen-square"),
      menuPanels: getElementByIdOrThrow<HTMLButtonElement>("menu-panels"),
      menuTimeline: getElementByIdOrThrow<HTMLButtonElement>("menu-timeline"),
      menuSketches: getElementByIdOrThrow<HTMLDivElement>("menu-sketches"),
      menuClose: getElementByIdOrThrow<HTMLButtonElement>("menu-close"),
      pauseBtn: getElementByIdOrThrow<HTMLButtonElement>("pause-btn"),
      touchBtn: getElementByIdOrThrow<HTMLButtonElement>("touch-btn"),
    };

    await Main.initApp(ctx);
  }
}

customElements.define("shader-library", ShaderLibrary);

declare global {
  interface HTMLElementTagNameMap {
    "shader-library": ShaderLibrary;
  }
}
