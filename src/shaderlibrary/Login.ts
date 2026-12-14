import * as Online from "../online";
import * as Guest from "../guestLibrary";
import { demoDraft } from "./demoEditing";

async function offerImport(user: Online.OnlineUser) {
  const key = `shadertown:import:${user.username}`;
  if (localStorage.getItem(key) === "done") return;
  const projects = await Guest.projects();
  if (!projects.length) return;
  if (confirm(`Copy ${projects.length} local projects into ${user.username}? Originals will stay in this browser.`)) {
    // Checkpoint each successful copy so a failed import can resume on the next login.
    const copies = new Map<string, string>(JSON.parse(localStorage.getItem(key) ?? "[]"));
    for (const project of projects.sort((a, b) => Number(Guest.isSketch(b)) - Number(Guest.isSketch(a)))) {
      if (copies.has(project.id)) continue;
      const { title, note, category } = project;
      const copy = Guest.isSketch(project)
        ? await Online.createSketch({ title, note, category, shader: project.shader, tweaks: project.tweaks, visibility: "private" })
        : await Online.createDemo({
          ...demoDraft(project), visibility: "private",
          items: project.items.map(item => ({ ...item, sketchId: item.sketchId ? copies.get(item.sketchId) ?? item.sketchId : null })),
        });
      copies.set(project.id, copy.id);
      localStorage.setItem(key, JSON.stringify([...copies]));
    }
  }
  localStorage.setItem(key, "done");
}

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
      const user = await Online.login(username.value, password.value);
      await offerImport(user).catch(error => alert(`Import incomplete. Your local projects are safe. ${error}`));
      window.location.replace(safeDestination);
    } catch (cause) {
      signingIn = false;
      button.disabled = false;
      password.value = "";
      error.textContent = cause instanceof Error ? cause.message : String(cause);
    }
  });
  const existing = await Online.me().catch(() => null);
  if (existing && !existing.guest && !signingIn) window.location.replace(safeDestination);
}
