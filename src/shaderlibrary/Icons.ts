export function initIcons(root: ParentNode): void {
  const grid = root.querySelector<HTMLElement>("#icons-grid");
  const status = root.querySelector<HTMLElement>("#icons-status");
  if (!grid || !status) return;

  const names = Array.from(document.styleSheets)
    .flatMap((sheet) => {
      try {
        return Array.from(sheet.cssRules);
      } catch {
        return [];
      }
    })
    .flatMap((rule) => rule instanceof CSSStyleRule ? [rule.selectorText] : [])
    .flatMap((selector) => Array.from(selector.matchAll(/\[data-icon="([^"]+)"\]/g), (match) => match[1]))
    .filter((name, index, all) => all.indexOf(name) === index)
    .sort((a, b) => a.localeCompare(b));

  for (const name of names) {
    const button = document.createElement("button");
    button.className = "icon-card";
    button.type = "button";
    button.title = `Copy ${name}`;
    button.setAttribute("aria-label", `Copy ${name}`);
    button.innerHTML = `<span data-icon="${name}"></span>`;
    button.addEventListener("click", async () => {
      await navigator.clipboard.writeText(name);
      status.textContent = `Copied: ${name}`;
    });
    grid.append(button);
  }
}
