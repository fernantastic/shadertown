import * as Online from "../online";

export async function initLogin(): Promise<void> {
  if (window.location.protocol === "http:" && window.location.hostname === "localhost") {
    const loopbackUrl = new URL(window.location.href);
    loopbackUrl.hostname = "127.0.0.1";
    window.location.replace(loopbackUrl);
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const destination = params.get("return") || "/browse";
  const returnUrl = new URL(/^\/(?![\\/])/.test(destination) ? destination : "/browse", window.location.origin);
  const safeDestination = returnUrl.origin === window.location.origin && !returnUrl.pathname.startsWith("//") && returnUrl.pathname !== "/login"
    ? `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}` : "/browse";
  const form = document.getElementById("account-form") as HTMLFormElement;
  const handle = document.getElementById("account-handle") as HTMLInputElement;
  const error = document.getElementById("account-error")!;
  const buttons = form.querySelectorAll<HTMLButtonElement>('button[type="submit"]');
  const blueskyButton = document.getElementById("account-bluesky");
  let signingIn = false;
  if (params.get("atproto") === "failed") error.textContent = "Atproto sign-in failed. Try again.";
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (signingIn) return;
    signingIn = true;
    buttons.forEach(button => { button.disabled = true; });
    error.textContent = "Signing in…";
    try {
      const url = await Online.startAtprotoLogin(event.submitter === blueskyButton ? undefined : handle.value, safeDestination);
      window.location.assign(url);
    } catch (cause) {
      signingIn = false;
      buttons.forEach(button => { button.disabled = false; });
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  const existing = await Online.me().catch(() => null);
  if (existing && !signingIn) window.location.replace(safeDestination);
}
