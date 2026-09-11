import * as Main from "./Main";
import type { MainAppContext } from "./Main";

/**
 * ShaderLibrary — a self-contained Web Component that provides a complete
 * shader experiment viewer UI. Drop it into any page as <shader-library></shader-library>
 * and it handles everything: canvas, experiment list, tweaks panel, timeline, etc.
 */
class ShaderLibrary extends HTMLElement {
  connectedCallback(): void {
    // Build the entire DOM structure. Actual app initialization is deferred
    // to init() — the caller (e.g. src/main.ts) decides when to start it.
    this.innerHTML = `
      <div id="app-row">
        <div id="code-panel">
          <div id="code-tabs"></div>
          <div id="code-editor">
            <!-- Monaco mounts into its own element rather than #code-editor,
                 so the actions row can be a sibling below it: Monaco sizes
                 itself to its container and would otherwise lay the code out
                 underneath the buttons. -->
            <div id="code-editor-mount"></div>
            <div id="code-actions">
              <label id="code-auto" title="Recompile as you type">
                <input type="checkbox" id="code-auto-input" />
                <span>auto</span>
              </label>
              <button id="code-compile" title="Recompile now (Cmd/Ctrl+Enter)">compile</button>
              <button id="code-save" title="Write this file to disk (Cmd/Ctrl+S)">save</button>
              <button id="code-reset" title="Discard edits and reload this file from disk">reset</button>
              <div id="code-font">
                <button id="code-font-dec" title="Smaller editor font" aria-label="Smaller editor font">−</button>
                <button id="code-font-inc" title="Larger editor font" aria-label="Larger editor font">+</button>
              </div>
            </div>
          </div>
          <div id="code-status"></div>
        </div>
        <div id="code-panel-resize-handle"></div>
        <div id="viewport-column">
          <div id="canvas-container">
            <div id="canvas-parent">
              <canvas id="canvas"></canvas>
              <div id="loading-overlay" class="hidden"></div>
              <button id="touch-btn"></button>
              <button id="replay-btn">replay</button>
              <button id="pause-btn" class="hidden">⏸</button>
              <button id="menu-btn" class="icon-btn" title="Menu" aria-label="Menu"
                      aria-haspopup="menu" aria-expanded="false" aria-controls="menu-sidebar">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
              </button>
              <button id="info-btn" class="icon-btn" title="Notes" aria-label="Notes">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4h7l4 4v12H7z" /><path d="M14 4v4h4" /><path d="M10 12h5M10 15.5h5" /></svg>
              </button>
              <div id="preset-container">
                <button id="preset-prev">◀</button>
                <button id="preset-name">variation: default</button>
                <button id="preset-next">▶</button>
              </div>
              <div id="instructions"></div>
              <div id="info-modal" class="modal-overlay">
                <div class="modal-content">
                  <h3 class="modal-title" id="modal-title">Experiment Info</h3>
                  <div class="modal-body" id="modal-body"></div>
                  <button class="modal-close-btn" id="modal-close-btn">close</button>
                </div>
              </div>
              <div id="debug-error"><p>Error</p></div>
            </div>
          </div>
          <div id="timeline-panel-resize-handle"></div>
          <div id="timeline-panel"></div>
        </div>
        <div id="dev-panel-resize-handle"></div>
        <div id="dev-panel"></div>
      </div>
      <div id="menu-scrim" hidden>
        <nav id="menu-sidebar" aria-label="Sketch menu">
          <button class="menu-item" id="menu-close">Close</button>
          <button class="menu-item" id="menu-back">Gallery</button>
          <button class="menu-item" id="menu-new-sketch">New Sketch</button>
          <button class="menu-item" id="menu-fullscreen">Fullscreen</button>
          <button class="menu-item" id="menu-panels">Hide panels</button>
          <button class="menu-item" id="menu-timeline">Show timeline</button>
          <div class="menu-heading">Sketches</div>
          <div id="menu-sketches" role="list"></div>
        </nav>
        <button id="menu-fullscreen-square" aria-label="Fullscreen">Fullscreen</button>
      </div>
      <div id="loader">
        <div class="loader-footer">
          <button id="new-sketch-btn">+ new sketch</button>
          <button id="drafts-btn">see drafts</button>
        </div>
        <div class="loader-content">
          <div class="sort-dropdown">
            <button id="sort-trigger" class="sort-trigger">Sort</button>
            <div id="sort-menu" class="sort-menu">
              <button class="sort-option" data-value="date">Date</button>
              <button class="sort-option" data-value="name">Name</button>
              <button class="sort-option" data-value="category">✓ Category</button>
            </div>
          </div>
          <div id="exp-list"></div>
        </div>
      </div>
    `;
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
      loaderEl: getElementByIdOrThrow<HTMLDivElement>("loader"),
      expListEl: getElementByIdOrThrow<HTMLDivElement>("exp-list"),
      sortTrigger: getElementByIdOrThrow<HTMLButtonElement>("sort-trigger"),
      sortMenu: getElementByIdOrThrow<HTMLDivElement>("sort-menu"),
      sortOptions: this.querySelectorAll<HTMLButtonElement>(".sort-option"),
      menuBtn: getElementByIdOrThrow<HTMLButtonElement>("menu-btn"),
      menuScrim: getElementByIdOrThrow<HTMLDivElement>("menu-scrim"),
      menuBack: getElementByIdOrThrow<HTMLButtonElement>("menu-back"),
      menuFullscreen: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen"),
      menuFullscreenSquare: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen-square"),
      menuPanels: getElementByIdOrThrow<HTMLButtonElement>("menu-panels"),
      menuTimeline: getElementByIdOrThrow<HTMLButtonElement>("menu-timeline"),
      menuSketches: getElementByIdOrThrow<HTMLDivElement>("menu-sketches"),
      menuClose: getElementByIdOrThrow<HTMLButtonElement>("menu-close"),
      draftsBtn: getElementByIdOrThrow<HTMLButtonElement>("drafts-btn"),
      infoBtn: getElementByIdOrThrow<HTMLButtonElement>("info-btn"),
      infoModal: getElementByIdOrThrow<HTMLDivElement>("info-modal"),
      modalTitle: getElementByIdOrThrow<HTMLHeadingElement>("modal-title"),
      modalBody: getElementByIdOrThrow<HTMLDivElement>("modal-body"),
      modalCloseBtn: getElementByIdOrThrow<HTMLButtonElement>(
        "modal-close-btn",
      ),
      insEl: getElementByIdOrThrow<HTMLDivElement>("instructions"),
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
