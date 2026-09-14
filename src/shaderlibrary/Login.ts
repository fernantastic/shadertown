import * as Online from "../online";

export async function initLogin(): Promise<void> {
  const existing = await Online.me().catch(() => null);
  const params = new URLSearchParams(window.location.search);
  const destination = params.get("return") || "/browse";
  if (existing) {
    window.location.replace(destination.startsWith("/") ? destination : "/browse");
    return;
  }
  const form = document.getElementById("account-form") as HTMLFormElement;
  const error = document.getElementById("account-error")!;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "Signing in…";
    try {
      await Online.login(
        (document.getElementById("account-username") as HTMLInputElement).value,
        (document.getElementById("account-password") as HTMLInputElement).value,
      );
      window.location.replace(destination.startsWith("/") ? destination : "/browse");
    } catch (cause) {
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
}
