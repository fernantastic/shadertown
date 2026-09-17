import * as Online from "../online";

export async function initHome(): Promise<void> {
  document.querySelectorAll<HTMLButtonElement>("#header button:not(#header-help)").forEach((button) => button.addEventListener("click", () => { const help = document.getElementById("help-panel"); if (help) help.hidden = true; }));
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent("/")}`);
    return;
  }
  initializeHeader(user);
}

function initializeHeader(user: Online.OnlineUser): void {
  const signin = document.getElementById("header-signin");
  if (signin) document.getElementById("header-signin-name")!.textContent = user.displayName;
  const admin = document.getElementById("header-admin");
  if (admin) admin.hidden = user.role !== "admin";
  document.getElementById("header-help")?.addEventListener("click", () => {
    const panel = document.getElementById("help-panel"); if (panel) panel.hidden = !panel.hidden;
  });
  document.getElementById("help-close")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = true; });
}
