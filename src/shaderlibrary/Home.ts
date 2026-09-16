import * as Online from "../online";

export async function initHome(): Promise<void> {
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent("/")}`);
    return;
  }
  initializeHeader(user);
}

function initializeHeader(user: Online.OnlineUser): void {
  const signin = document.getElementById("header-signin");
  if (signin) { document.getElementById("header-signin-name")!.textContent = user.displayName; signin.onclick = () => { window.location.href = "/user"; }; }
  document.getElementById("header-browse")?.addEventListener("click", () => { window.location.href = "/browse"; });
  document.getElementById("header-new")?.addEventListener("click", () => { window.location.href = "/browse?new=1"; });
  const admin = document.getElementById("header-admin");
  if (admin) { admin.hidden = user.role !== "admin"; admin.onclick = () => { window.location.href = "/admin"; }; }
  document.getElementById("header-help")?.addEventListener("click", () => {
    const panel = document.getElementById("help-panel"); if (panel) panel.hidden = !panel.hidden;
  });
  document.getElementById("help-close")?.addEventListener("click", () => { document.getElementById("help-panel")!.hidden = true; });
}
