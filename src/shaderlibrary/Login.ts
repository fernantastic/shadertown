import * as Online from "../online";

export async function initLogin(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const destination = params.get("return") || "/browse";
  if (params.has("username") || params.has("password")) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("username");
    cleanUrl.searchParams.delete("password");
    history.replaceState(history.state, "", cleanUrl);
  }
  const form = document.getElementById("account-form") as HTMLFormElement;
  const error = document.getElementById("account-error")!;
  const username = document.getElementById("account-username") as HTMLInputElement;
  const password = document.getElementById("account-password") as HTMLInputElement;
  const safeDestination = destination.startsWith("/") && !destination.startsWith("//")
    ? destination
    : "/browse";
  let submitting = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submitting) return;
    submitting = true;
    error.textContent = "Signing in…";
    try {
      await Online.login(username.value, password.value);
      password.value = "";
      window.location.replace(safeDestination);
    } catch (cause) {
      submitting = false;
      password.value = "";
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  const existing = await Online.me().catch(() => null);
  if (existing && !submitting) window.location.replace(safeDestination);
}
