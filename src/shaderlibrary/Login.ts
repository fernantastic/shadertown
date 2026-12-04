import * as Online from "../online";

export async function initLogin(): Promise<void> {
  if (window.location.protocol === "http:" && window.location.hostname === "localhost") {
    const loopbackUrl = new URL(window.location.href);
    loopbackUrl.hostname = "127.0.0.1";
    window.location.replace(loopbackUrl);
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const invitation = params.get("join");
  const joining = invitation?.startsWith("at:space/") === true;
  const studio = joining || params.get("mode") !== "legacy";
  const destination = joining ? `/spaces?${new URLSearchParams({ join: invitation! })}` : params.get("return") || "/browse";
  const returnUrl = new URL(/^\/(?![\\/])/.test(destination) ? destination : "/browse", window.location.origin);
  const safeDestination = returnUrl.origin === window.location.origin && !returnUrl.pathname.startsWith("//") && returnUrl.pathname !== "/login"
    ? `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}` : "/browse";
  const form = document.getElementById("account-form") as HTMLFormElement;
  const handle = document.getElementById("account-handle") as HTMLInputElement;
  const error = document.getElementById("account-error")!;
  const buttons = form.querySelectorAll<HTMLButtonElement>('button[type="submit"]');
  const blueskyButton = document.getElementById("account-bluesky");
  const alternate = document.getElementById("account-spaces") as HTMLAnchorElement;
  alternate.href = studio ? "/login?mode=legacy" : "/login";
  alternate.textContent = studio ? "Open the legacy library" : "Log in to Spaces";
  if (joining) {
    document.getElementById("account-site-title")!.hidden = true;
    document.getElementById("account-invite")!.hidden = false;
    document.getElementById("account-invite-space")!.textContent = params.get("name")?.trim().slice(0, 120) || "a Space";
    document.getElementById("account-login-heading")!.textContent = "Log in with your Atmosphere account to join the Space.";
    alternate.hidden = true;
  }
  let signingIn = false;
  if (params.get("atproto") === "failed") error.textContent = "Log in failed. Try again.";
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (signingIn) return;
    signingIn = true;
    buttons.forEach(button => { button.disabled = true; });
    error.textContent = "Signing in…";
    try {
      const url = await Online.startAtprotoLogin(event.submitter === blueskyButton ? { provider: "bluesky" } : { handle: handle.value }, safeDestination, studio);
      window.location.assign(url);
    } catch (cause) {
      signingIn = false;
      buttons.forEach(button => { button.disabled = false; });
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  form.inert = false;
  const existing = await Online.me().catch(() => null);
  if (existing && Boolean(existing.studio) === studio && !signingIn) window.location.replace(safeDestination);
}
