import site from "../../site.config.json" with { type: "json" };
import { isShowcasePlaybackSlug } from "../publicLinks";
import { addDemoKioskPanel, createMainAppContext } from "./appShell";
import "../page/css/style.css";
import editHtml from "../page/edit.html?raw";
import kioskHtml from "../page/kiosk.html?raw";
import showcaseHtml from "../page/showcase.html?raw";
import spacesHtml from "../page/spaces.html?raw";
import browseHtml from "../page/browse.html?raw";
import adminHtml from "../page/admin.html?raw";
import loginHtml from "../page/login.html?raw";
import unsavedChangesHtml from "../page/unsaved-changes.html?raw";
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
    if (/^\/showcase\/edit\/?$/.test(window.location.pathname)) {
      this.replaceChildren();
      return;
    }
    if (/^\/showcase\/?$/.test(window.location.pathname)) {
      this.innerHTML = showcaseHtml;
      this.querySelector("#showcase-brand-title")!.textContent = site.title;
      return;
    }
    const spaces = window.location.pathname === "/spaces";
    const administering = window.location.pathname === "/admin";
    const showingIcons = window.location.pathname === "/icons";
    const showingLibrary = window.location.pathname === "/library" || window.location.pathname === "/library-2";
    const loggingIn = window.location.pathname === "/login";
    const showingDocs = window.location.pathname === "/docs" || window.location.pathname.startsWith("/docs/");
    document.documentElement.classList.toggle("docs-view", showingDocs);
    const kiosk = new URLSearchParams(window.location.search).has("kiosk");
    const page = showingDocs ? docsHtml : loggingIn ? loginHtml : spaces ? spacesHtml : browsing ? browseHtml : administering ? adminHtml : showingIcons ? iconsHtml : showingLibrary ? library2Html : kiosk ? kioskHtml : editHtml;
    const pageWithPopups = `${page}${spaces || page === editHtml ? unsavedChangesHtml : ""}${helpHtml}${userHtml}${exportHtml}`;
    this.innerHTML = showingDocs ? `<div class="page-shell">${headerHtml}${pageWithPopups}</div>` : loggingIn || showingIcons ? page : kiosk ? pageWithPopups : `<div class="page-shell">${headerHtml}${pageWithPopups}</div>`;
    for (const title of this.querySelectorAll("[data-site-title]")) title.textContent = site.title;
    if (kiosk && window.parent !== window && isShowcasePlaybackSlug(new URLSearchParams(location.search).get("public"))) {
      for (const id of ["#kiosk-gui", "#timecontrols-panel"]) this.querySelector(id)?.setAttribute("hidden", "");
    }
    if (kiosk && /^\/demo\/[^/]+\/?$/.test(window.location.pathname)) {
      addDemoKioskPanel(this, editHtml);
    }
    if (browsing || spaces) document.body.classList.add("space-navigation");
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
    let userSettingsRequest: AbortController | undefined;
    this.querySelectorAll<HTMLButtonElement>("#header-signin, #browse-user-settings").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!userPopup || userPopup.open) return;
        userSettingsRequest?.abort();
        const request = new AbortController();
        userSettingsRequest = request;
        userPopup.addEventListener("close", () => request.abort(), { once: true });
        const controls = userPopup.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input, button:not(#user-close)");
        const status = userPopup.querySelector<HTMLElement>("#user-status")!;
        const form = userPopup.querySelector<HTMLFormElement>("#user-form")!;
        form.setAttribute("aria-busy", "true");
        for (const control of controls) control.disabled = true;
        for (const id of ["user-username", "user-section", "user-class", "user-downsample-value"]) {
          userPopup.querySelector<HTMLElement>(`#${id}`)!.textContent = "";
        }
        userPopup.querySelector<HTMLInputElement>("#user-display-name")!.value = "";
        userPopup.querySelector<HTMLAnchorElement>("#user-configure-showcase")!.hidden = true;
        status.hidden = true;
        userPopup.showModal();
        try {
          const { populateUserPopup } = await import("./User");
          if (request.signal.aborted || !userPopup.open) return;
          if (await populateUserPopup(userPopup, request.signal)) {
            for (const control of controls) control.disabled = false;
          }
        } catch (cause) {
          if (request.signal.aborted || !userPopup.open) return;
          status.textContent = cause instanceof Error ? cause.message : String(cause);
          status.hidden = false;
        } finally {
          if (userSettingsRequest === request) form.removeAttribute("aria-busy");
        }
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
    if (window.location.pathname === "/spaces") {
      const { initSpaces } = await import("./Spaces");
      await initSpaces();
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
    if (/^\/showcase\/edit\/?$/.test(window.location.pathname)) {
      const { initShowcaseEditor } = await import("./showcaseEditor");
      await initShowcaseEditor();
      return;
    }
    if (/^\/showcase\/?$/.test(window.location.pathname)) {
      const { initShowcase } = await import("./showcasePlayback");
      await initShowcase();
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
    const demo = /^\/demo\/([^/]+)\/?$/.exec(location.pathname);
    const params = new URLSearchParams(location.search);
    const token = params.get("public");
    const kiosk = params.has("kiosk");
    const standaloneVideo = token ? !isShowcasePlaybackSlug(token) && !token.startsWith("render.") : kiosk && !params.has("revision");
    if (demo && standaloneVideo && !params.has("realtime") && !params.has("showcaseExport")) {
      const { fetchDemoVideo, watchDemoVideo } = await import("./demoVideo");
      const video = await fetchDemoVideo(decodeURIComponent(demo[1]), token).catch(() => null);
      if (video) {
        const frame = document.createElement("iframe");
        frame.className = "demo-link-video demo-video-frame";
        frame.title = "Demo video";
        frame.allow = "autoplay; fullscreen; encrypted-media; picture-in-picture";
        frame.allowFullscreen = true;
        frame.src = video;
        this.replaceChildren(frame);
        watchDemoVideo(frame, video, () => {
          const realtime = new URL(location.href);
          realtime.searchParams.set("realtime", "");
          location.replace(realtime.href);
        });
        return;
      }
    }
    const { loadDepotTextures } = await import("./utils/textures");
    await loadDepotTextures();
    const ctx = createMainAppContext(this);
    const { initApp, initDemoPlayback } = await import("./Main");
    if (demo && (params.has("kiosk") || params.has("viewer") || document.body.classList.contains("demo-viewer"))) {
      await initDemoPlayback(ctx);
    } else {
      await initApp(ctx);
    }
  }
}

customElements.define("shader-library", ShaderLibrary);

declare global {
  interface HTMLElementTagNameMap {
    "shader-library": ShaderLibrary;
  }
}
