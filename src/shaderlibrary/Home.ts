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
  if (signin) document.getElementById("header-signin-name")!.textContent = user.displayName;
  const admin = document.getElementById("header-admin");
  if (admin) admin.hidden = user.role !== "admin";
  const library = document.getElementById("header-library");
  if (library) library.hidden = user.role !== "admin";
}
