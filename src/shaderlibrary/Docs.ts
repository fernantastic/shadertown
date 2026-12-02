import site from "../../site.config.json" with { type: "json" };
import { renderDocsMarkdown } from "./docsMarkdown";
import commonFragmentSource from "./includes/common.frag?raw";
import * as Online from "../online";

export function parseDocsSidebar(markdown: string): Array<{ slug: string; title: string }> {
  const topics: Array<{ slug: string; title: string }> = [];
  const seen = new Set<string>();
  for (const match of markdown.matchAll(/^\s*(?:[-*+]\s+)?\[([^\]]+)\]\((?:\.\/)?([a-z0-9-]+)(?:\.md)?\)\s*$/gm)) {
    if (seen.has(match[2])) continue;
    seen.add(match[2]);
    topics.push({ slug: match[2], title: match[1] });
  }
  return topics;
}

export async function initDocs(root: ParentNode): Promise<void> {
  void Online.me().then(user => {
    if (!user) return;
    root.querySelector<HTMLElement>("#header-signin-name")!.textContent = user.displayName;
    root.querySelector<HTMLElement>("#header-title-class")!.textContent = user.className;
    root.querySelector<HTMLElement>("#header-admin")!.hidden = user.role !== "admin";
    root.querySelector<HTMLElement>("#header-library")!.hidden = user.role !== "admin";
  }).catch(() => {});
  const article = root.querySelector<HTMLElement>("#docs-article")!;
  const nav = root.querySelector<HTMLElement>("#docs-nav")!;
  const search = root.querySelector<HTMLInputElement>("#docs-search")!;
  const status = root.querySelector<HTMLElement>("#docs-search-status")!;
  const toc = root.querySelector<HTMLElement>("#docs-toc")!;
  const tocSection = root.querySelector<HTMLElement>("#docs-toc-section")!;
  const scrollRoot = article.closest<HTMLElement>(".docs-page")!;
  let topics: ReturnType<typeof parseDocsSidebar>;
  try {
    const response = await fetch("/docs/_sidebar.md", { cache: "no-cache" });
    if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw new Error("Sidebar unavailable");
    topics = parseDocsSidebar(await response.text());
    if (!topics.length) throw new Error("Sidebar is empty");
  } catch {
    article.innerHTML = '<h1>Documentation could not load</h1><p>Please <a href="">reload this page</a> to try again.</p>';
    article.setAttribute("aria-busy", "false");
    return;
  }
  const topicUrl = (slug: string, section = "") => `/docs#${slug}${section ? "/" + section : ""}`;
  const legacySlug = window.location.pathname.replace(/^\/docs\/?/, "").replace(/\/$/, "");
  if (legacySlug) history.replaceState(history.state, "", topicUrl(legacySlug, window.location.hash.slice(1)));
  else if (window.location.pathname !== "/docs") history.replaceState(history.state, "", `/docs${window.location.search}${window.location.hash}`);
  let loadedSlug: string | null = null;
  let headings: HTMLElement[] = [];
  let tocLinks: HTMLAnchorElement[] = [];
  let pendingScrollUpdate = false;
  let request: AbortController | null = null;
  const cache = new Map<string, string>([
    ["common", "# common.frag\n\n```glsl\n" + commonFragmentSource + "\n```"],
  ]);

  for (const entry of topics) {
    const link = document.createElement("a");
    link.href = topicUrl(entry.slug);
    link.textContent = entry.title;
    link.dataset.slug = entry.slug;
    link.dataset.search = `${entry.title} ${entry.slug}`.toLowerCase();
    nav.append(link);
  }
  search.addEventListener("input", () => {
    const words = search.value.toLowerCase().trim().split(/\s+/);
    const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>("a"));
    links.forEach((link) => { link.hidden = !words.every((word) => link.dataset.search!.includes(word)); });
    status.hidden = links.some((link) => !link.hidden);
  });

  const updateCurrentSection = () => {
    pendingScrollUpdate = false;
    const top = scrollRoot.getBoundingClientRect().top + parseFloat(getComputedStyle(scrollRoot).paddingTop);
    let current = 0;
    for (let i = 0; i < headings.length; i++) {
      if (headings[i].getBoundingClientRect().top <= top + 1) current = i;
    }
    if (scrollRoot.scrollHeight > scrollRoot.clientHeight && scrollRoot.scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - 1) current = headings.length - 1;
    tocLinks.forEach((link, i) => {
      if (i === current) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  };
  const scheduleScrollUpdate = () => {
    if (pendingScrollUpdate) return;
    pendingScrollUpdate = true;
    requestAnimationFrame(updateCurrentSection);
  };
  const scrollToSection = (section: string) => {
    const heading = Array.from(article.querySelectorAll<HTMLElement>("[id]")).find(element => element.id === section);
    if (heading) heading.scrollIntoView();
    else scrollRoot.scrollTop = 0;
    scheduleScrollUpdate();
  };
  const loadLocation = async () => {
    let fragment = window.location.hash.slice(1);
    try { fragment = decodeURIComponent(fragment); } catch {}
    const [slug = topics[0].slug, ...parts] = (fragment || topics[0].slug).split("/");
    const section = parts.join("/");
    if (slug === loadedSlug) {
      scrollToSection(section);
      return;
    }
    request?.abort();
    const controller = new AbortController();
    request = controller;
    loadedSlug = null;
    article.setAttribute("aria-busy", "true");
    article.replaceChildren();
    toc.replaceChildren();
    headings = [];
    tocLinks = [];
    tocSection.hidden = true;
    scrollRoot.scrollTop = 0;
    nav.querySelectorAll<HTMLAnchorElement>("a").forEach(link => {
      if (link.dataset.slug === slug) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    const index = topics.findIndex(topic => topic.slug === slug);
    const topic = topics[index] ?? (slug === "common" ? { slug, title: "common.frag" } : undefined);
    for (const [id, adjacent, prefix] of [
      ["docs-previous", topics[index - 1], "\u2190 "],
      ["docs-next", index >= 0 ? topics[index + 1] : undefined, "Next: "],
    ] as const) {
      const link = root.querySelector<HTMLAnchorElement>(`#${id}`)!;
      link.hidden = !adjacent;
      if (!adjacent) continue;
      link.href = topicUrl(adjacent.slug);
      link.textContent = `${prefix}${adjacent.title}`;
    }
    if (!topic) {
      document.title = "Topic not found \u00b7 Documentation";
      article.innerHTML = '<h1>Topic not found</h1><p>Choose a topic from the documentation navigation or <a href="/docs">start here</a>.</p>';
      article.setAttribute("aria-busy", "false");
      return;
    }
    document.title = `${topic.title} \u00b7 ${site.title}`;
    const source = `/docs/${topic.slug}.md`;
    try {
      let markdown = cache.get(slug);
      if (markdown === undefined) {
        const response = await fetch(source, { signal: controller.signal });
        if (!response.ok || response.headers.get("content-type")?.includes("text/html")) throw new Error("Documentation unavailable");
        markdown = await response.text();
        if (controller.signal.aborted) return;
        cache.set(slug, markdown);
      }
      if (controller.signal.aborted) return;
      article.innerHTML = renderDocsMarkdown(markdown);
      article.querySelectorAll<HTMLAnchorElement>('a[href^="/"], a[href^="#"]').forEach(link => {
        link.removeAttribute("target");
        const href = link.getAttribute("href")!;
        if (href.startsWith("#")) link.href = topicUrl(slug, href.slice(1));
        const legacy = href.match(/^\/docs\/([a-z0-9-]+)\/?(?:#(.*))?$/);
        if (legacy) link.href = topicUrl(legacy[1], legacy[2]);
      });
      const headingIds = new Set<string>();
      article.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6").forEach(heading => {
        const base = heading.textContent?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "section";
        let id = base;
        let suffix = 2;
        while (headingIds.has(id)) id = `${base}-${suffix++}`;
        headingIds.add(id);
        heading.id = id;
        const anchor = document.createElement("a");
        anchor.href = topicUrl(slug, id);
        anchor.textContent = heading.textContent;
        heading.replaceChildren(anchor);
      });
      headings = Array.from(article.querySelectorAll<HTMLElement>("h2, h3, h4, h5, h6"));
      tocLinks = headings.map(heading => {
        const link = document.createElement("a");
        link.href = topicUrl(slug, heading.id);
        link.textContent = heading.textContent;
        link.dataset.level = heading.tagName.slice(1);
        toc.append(link);
        return link;
      });
      tocSection.hidden = !headings.length;
      loadedSlug = slug;
      scrollToSection(section);
    } catch {
      if (controller.signal.aborted) return;
      article.innerHTML = '<h1>Documentation could not load</h1><p>Please <a href="">reload this page</a> to try again.</p>';
    } finally {
      if (request === controller) article.setAttribute("aria-busy", "false");
    }
  };
  scrollRoot.addEventListener("scroll", scheduleScrollUpdate, { passive: true });
  window.addEventListener("resize", scheduleScrollUpdate);
  window.addEventListener("hashchange", () => { void loadLocation(); });
  root.addEventListener("click", event => {
    const click = event as MouseEvent;
    if (click.button !== 0 || click.ctrlKey || click.metaKey || click.shiftKey || click.altKey) return;
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target || link.hasAttribute("download")) return;
    const url = new URL(link.href);
    if (url.origin !== window.location.origin || url.pathname !== "/docs" || url.hash !== window.location.hash) return;
    event.preventDefault();
    void loadLocation();
  });
  await loadLocation();
}
