import type { MainAppContext } from "./Main";
import "../page/css/style.css";
import editHtml from "../page/edit.html?raw";
import kioskHtml from "../page/kiosk.html?raw";
import browseHtml from "../page/browse.html?raw";
import adminHtml from "../page/admin.html?raw";
import loginHtml from "../page/login.html?raw";
import userHtml from "../page/user.html?raw";
import exportHtml from "../page/export.html?raw";
import headerHtml from "../page/header.html?raw";
import helpHtml from "../page/help.html?raw";
import docsHtml from "../page/docs.html?raw";
import recentMarkdown from "../page/markdown/recent.md?raw";
import docMarkdown from "../page/markdown/doc.md?raw";
import classMarkdown from "../page/markdown/class.md?raw";
import professorMarkdown from "../page/markdown/professor.md?raw";
import iconsHtml from "../page/icons.html?raw";
import library2Html from "../page/library-2.html?raw";
import { closePopupOnBackdrop } from "./popup";
import { renderHelpMarkdown } from "./helpMarkdown";

/**
 * ShaderLibrary — a self-contained Web Component that provides a complete
 * shader experiment viewer UI. Drop it into any page as <shader-library></shader-library>
 * and it handles everything: canvas, experiment list, tweaks panel, timeline, etc.
 */
class ShaderLibrary extends HTMLElement {
  connectedCallback(): void {
    // Build the entire DOM structure. Actual app initialization is deferred
    // to init() — the caller (e.g. src/main.ts) decides when to start it.
    const browsing = window.location.pathname === "/browse" || window.location.pathname === "/";
    document.documentElement.classList.toggle("browse-picker", browsing && new URLSearchParams(window.location.search).has("picker") && window.parent !== window);
    const administering = window.location.pathname === "/admin";
    const showingIcons = window.location.pathname === "/icons";
    const showingLibrary = window.location.pathname === "/library" || window.location.pathname === "/library-2";
    const loggingIn = window.location.pathname === "/login";
    const showingDocs = window.location.pathname === "/docs" || window.location.pathname.startsWith("/docs/");
    document.documentElement.classList.toggle("docs-view", showingDocs);
    const kiosk = new URLSearchParams(window.location.search).has("kiosk");
    const page = showingDocs ? docsHtml : loggingIn ? loginHtml : browsing ? browseHtml : administering ? adminHtml : showingIcons ? iconsHtml : showingLibrary ? library2Html : kiosk ? kioskHtml : editHtml;
    const pageWithPopups = `${page}${helpHtml}${userHtml}${exportHtml}`;
    this.innerHTML = showingDocs ? `<div class="page-shell">${headerHtml}${pageWithPopups}</div>` : loggingIn || showingIcons ? page : kiosk ? pageWithPopups : `<div class="page-shell">${headerHtml}${pageWithPopups}</div>`;
    if (kiosk && /^\/demo\/[^/]+\/?$/.test(window.location.pathname)) {
      const template = document.createElement("template");
      template.innerHTML = editHtml;
      const panel = template.content.querySelector<HTMLElement>("#code-panel")!;
      panel.hidden = true;
      this.querySelector("#app-row")!.prepend(panel);
    }
    this.hidden = browsing;
    const helpSections: Record<string, string> = {
      recent: renderHelpMarkdown(recentMarkdown),
      doc: renderHelpMarkdown(docMarkdown),
      class: renderHelpMarkdown(classMarkdown),
      professor: renderHelpMarkdown(professorMarkdown),
    };
    this.querySelectorAll<HTMLElement>("[data-help-section]").forEach((section) => {
      section.innerHTML = helpSections[section.dataset.helpSection ?? ""] ?? "";
    });
    const helpPopup = this.querySelector<HTMLDialogElement>("#help-popup");
    this.querySelector<HTMLButtonElement>("#header-help")?.addEventListener("click", () => {
      if (helpPopup && !helpPopup.open) helpPopup.showModal();
    });
    this.querySelector<HTMLButtonElement>("#help-close")?.addEventListener("click", () => helpPopup?.close());
    this.querySelectorAll<HTMLButtonElement>("#help-tabs button").forEach((button) => {
      button.addEventListener("click", () => {
        this.querySelectorAll<HTMLButtonElement>("#help-tabs button").forEach((tab) => tab.classList.toggle("active", tab === button));
        this.querySelectorAll<HTMLElement>("[data-help-section]").forEach((section) => {
          section.hidden = section.dataset.helpSection !== button.dataset.list;
        });
      });
    });
    if (helpPopup) closePopupOnBackdrop(helpPopup);
    const userPopup = this.querySelector<HTMLDialogElement>("#user-popup");
    this.querySelectorAll<HTMLButtonElement>("#header-signin, #browse-user-settings").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!userPopup || userPopup.open) return;
        const { openUserPopup } = await import("./User");
        await openUserPopup(userPopup);
      });
    });
    this.querySelector<HTMLButtonElement>("#user-close")?.addEventListener("click", () => userPopup?.close());
    if (userPopup) closePopupOnBackdrop(userPopup);
  }

  /** Wire up the library and start the app. Call once the element is in the
   *  DOM (e.g. from src/main.ts's initApp()). */
  async init(): Promise<void> {
    if (window.location.pathname === "/docs" || window.location.pathname.startsWith("/docs/")) {
      const { initDocs } = await import("./Docs");
      await initDocs(this);
      return;
    }
    if (window.location.pathname === "/login") {
      const { initLogin } = await import("./Login");
      await initLogin();
      return;
    }
    if (window.location.pathname === "/browse" || window.location.pathname === "/") {
      const { initBrowse } = await import("./Browse");
      await initBrowse();
      return;
    }
    if (window.location.pathname === "/admin") {
      const { initAdmin } = await import("./Admin");
      await initAdmin();
      return;
    }
    if (window.location.pathname === "/icons") {
      const { initIcons } = await import("./Icons");
      initIcons(this);
      return;
    }
    if (window.location.pathname === "/library" || window.location.pathname === "/library-2") {
      const { initLibrary2 } = await import("./Library2");
      await initLibrary2();
      return;
    }
    const { loadDepotTextures } = await import("./utils/textures");
    await loadDepotTextures();
    const getElementByIdOrThrow = <T extends HTMLElement>(
      id: string,
    ): T => {
      const el = this.querySelector(`#${id}`);
      if (!el) throw new Error(`Missing required element #${id} in <shader-library>`);
      return el as T;
    };

    const ctx: MainAppContext = {
      canvasEl: getElementByIdOrThrow<HTMLCanvasElement>("canvas"),
      menuBtn: getElementByIdOrThrow<HTMLButtonElement>("menu-btn"),
      menuScrim: getElementByIdOrThrow<HTMLDivElement>("menu-scrim"),
      menuFullscreen: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen"),
      menuFullscreenSquare: getElementByIdOrThrow<HTMLButtonElement>("menu-fullscreen-square"),
      menuPanels: getElementByIdOrThrow<HTMLButtonElement>("menu-panels"),
      menuTimeline: getElementByIdOrThrow<HTMLButtonElement>("menu-timeline"),
      menuSketches: getElementByIdOrThrow<HTMLDivElement>("menu-sketches"),
      menuClose: getElementByIdOrThrow<HTMLButtonElement>("menu-close"),
      pauseBtn: getElementByIdOrThrow<HTMLButtonElement>("pause-btn"),
      headerMenu: this.querySelector<HTMLButtonElement>("#header-menu") ?? getElementByIdOrThrow<HTMLButtonElement>("menu-btn"),
    };

    const { initApp } = await import("./Main");
    await initApp(ctx);
  }
}

customElements.define("shader-library", ShaderLibrary);

declare global {
  interface HTMLElementTagNameMap {
    "shader-library": ShaderLibrary;
  }
}
