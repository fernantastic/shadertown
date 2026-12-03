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
  const username = document.getElementById("account-username") as HTMLInputElement;
  const password = document.getElementById("account-password") as HTMLInputElement;
  const error = document.getElementById("account-error")!;
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  let signingIn = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (signingIn) return;
    signingIn = true;
    button.disabled = true;
    error.textContent = "Signing in…";
    try {
      await Online.login(username.value, password.value);
      window.location.replace(safeDestination);
    } catch (cause) {
      signingIn = false;
      button.disabled = false;
      password.value = "";
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  const existing = await Online.me().catch(() => null);
  if (existing && !signingIn) window.location.replace(safeDestination);
}
