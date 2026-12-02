import * as Online from "../online";

export async function initLogin(): Promise<void> {
  if (window.location.protocol === "http:" && window.location.hostname === "localhost") {
    const loopbackUrl = new URL(window.location.href);
    loopbackUrl.hostname = "127.0.0.1";
    window.location.replace(loopbackUrl);
    return;
  }
  const params = new URLSearchParams(window.location.search);
  const studio = params.get("mode") !== "legacy";
  const destination = params.get("return") || "/browse";
  const returnUrl = new URL(/^\/(?![\\/])/.test(destination) ? destination : "/browse", window.location.origin);
  const safeDestination = returnUrl.origin === window.location.origin && !returnUrl.pathname.startsWith("//") && returnUrl.pathname !== "/login"
    ? `${returnUrl.pathname}${returnUrl.search}${returnUrl.hash}` : "/browse";
  const form = document.getElementById("account-form") as HTMLFormElement;
  const handle = document.getElementById("account-handle") as HTMLInputElement;
  const error = document.getElementById("account-error")!;
  const buttons = form.querySelectorAll<HTMLButtonElement>('button[type="submit"]');
  const blueskyButton = document.getElementById("account-bluesky");
  const signupButton = document.getElementById("account-create")!;
  const tablist = document.getElementById("account-tabs")!;
  const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  tablist.hidden = !studio;
  function showTab(active: HTMLButtonElement) {
    for (const tab of tabs) {
      const current = tab === active;
      tab.setAttribute("aria-selected", String(current));
      tab.tabIndex = current ? 0 : -1;
      document.getElementById(tab.getAttribute("aria-controls")!)!.hidden = !current;
    }
    handle.disabled = active === tabs[1];
    error.textContent = "";
  }
  for (const tab of tabs) {
    tab.onclick = () => showTab(tab);
    tab.onkeydown = event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[1] : tabs[tab === tabs[0] ? 1 : 0];
      showTab(next);
      next.focus();
    };
  }
  const alternate = document.getElementById("account-spaces") as HTMLAnchorElement;
  alternate.href = studio ? "/login?mode=legacy" : "/login";
  alternate.textContent = studio ? "Open the legacy library" : "Log in to Spaces";
  let signingIn = false;
  if (params.get("atproto") === "failed") error.textContent = "Log in failed. Try again.";
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (signingIn) return;
    signingIn = true;
    buttons.forEach(button => { button.disabled = true; });
    const signup = event.submitter === signupButton;
    error.textContent = signup ? "Opening Bluesky…" : "Signing in…";
    try {
      const url = await Online.startAtprotoLogin(event.submitter === blueskyButton || signup ? undefined : handle.value, safeDestination, studio, signup);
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
