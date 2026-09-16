import * as Online from "../online";

export async function initUser(): Promise<void> {
  const user = await Online.me().catch(() => null);
  if (!user) {
    window.location.replace(`/login?return=${encodeURIComponent("/user")}`);
    return;
  }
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
  const form = document.getElementById("user-form") as HTMLFormElement;
  const name = document.getElementById("user-display-name") as HTMLInputElement;
  document.getElementById("user-username")!.textContent = user.username;
  document.getElementById("user-section")!.textContent = user.sectionName ?? "";
  document.getElementById("user-class")!.textContent = user.className ?? "";
  const status = document.getElementById("user-status")!;
  name.value = user.displayName;
  document.getElementById("user-logout")!.addEventListener("click", async () => {
    status.textContent = "Logging out…";
    await Online.logout();
    window.location.href = "/login";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "Saving…";
    try {
      await Online.updateProfile(name.value.trim());
      status.textContent = "Saved";
    } catch (cause) {
      status.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
}
